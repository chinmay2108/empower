/* ==========================================================================
   model-adapter.js: the one streaming model call the Nova harness makes

   stream({ messages }, deps) is an async generator, deps = { env, fetch,
   setTimeout, clearTimeout }: env is a plain object of the function's secrets,
   fetch is the global fetch (or a stub), the timers are the globals (or fakes).
   No Deno here, so tests/model-adapter.test.js runs it in Node. It yields, in
   order:
     { kind: "thinking", text }   reasoning_content / reasoning deltas
     { kind: "text", text }       content deltas
     { kind: "done", provider: "qwen" | "deepseek", model, finish }
   finish is the stream's finish_reason ("stop", "length", ...), null when it
   gave none, "other" when it is not a plain lowercase word. When the backup
   answered because the primary failed, done also carries primary_failed: a short
   fixed phrase for what the primary did ("status 429", "connection error", "no
   first token within 20 s", "its model thought but wrote no reply"), never a
   server's text. Otherwise the field is absent.

   Both models are on OpenRouter, one url and one key (OPENROUTER_API_KEY): the
   primary is Qwen 4 Max, the backup DeepSeek V4 Flash. The backup is asked
   ONCE when the primary fails before its first delta: the fetch throws, any
   non-2xx status (400, 401, 403, 429, 5xx), or no first delta within
   FIRST_TOKEN_MS. A reply that finishes with thinking and no text is not a reply:
   the primary's done is held back, one thinking line (BACKUP_LINE) says why the
   wait goes on, and the backup is asked the same way. Otherwise nothing is
   retried once a delta has been yielded. There is no canned reply: every failure
   is a NovaModelError { code, message, next_step }:
     not_configured          OPENROUTER_API_KEY is not set
     no_reply                both models finished with only thinking
     upstream_failed         both models failed (what each did is in the message),
                             or a break after the first delta
     bad_stream              unparseable or unfinished SSE
   Keys go only in request headers. Nothing a server or a thrown error says is
   copied into a message, so no key can reach an error, a log or an event.
   ========================================================================== */

var Empower = typeof window !== "undefined" ? (window.Empower = window.Empower || {}) : {};

Empower.novaModel = (function () {
  var OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
  var QWEN_MODEL = "qwen/qwen4-max";
  var DEEPSEEK_MODEL = "deepseek/deepseek-v4-flash";   // the backup
  var MAX_TOKENS = 2000;
  var TEMPERATURE = 0.7;
  var FIRST_TOKEN_MS = 20000;   // no first delta by then: ask the backup
  var BACKUP_LINE = "\nAsking the backup model.\n";   // its own line in the thinking the user is watching

  var PROVIDERS = {
    qwen: { url: OPENROUTER_URL, model: QWEN_MODEL, label: "Qwen 4 Max on OpenRouter", secret: "OPENROUTER_API_KEY" },
    deepseek: { url: OPENROUTER_URL, model: DEEPSEEK_MODEL, label: "DeepSeek on OpenRouter", secret: "OPENROUTER_API_KEY" }
  };

  class NovaModelError extends Error {
    constructor(code, message, next_step) {
      super(message);
      this.name = "NovaModelError";
      this.code = code;
      this.next_step = next_step;
    }
  }

  /* A provider that failed before it sent any delta: the caller may retry. */
  class Miss {
    constructor(status, how) { this.status = status; this.how = how; }
    describe() { return this.status ? "status " + this.status : this.how; }
  }

  /* A provider whose reply finished with thinking and no text: the caller may retry too. */
  class Empty extends Miss {
    constructor(provider, finish) { super(null, "no reply"); this.provider = provider; this.finish = finish; }
    what() {
      return (this.finish === "length" ? "thought until it ran out of room and wrote no reply" : "thought but wrote no reply") +
        (this.finish ? " (finish reason: " + this.finish + ")" : "");
    }
    said() { return PROVIDERS[this.provider].label + "'s model " + this.what(); }
    describe() { return "its model " + this.what(); }
  }

  /* The finish reason as a log may name it: never a server's free text. */
  function finishReason(v) {
    if (typeof v !== "string" || !v) return null;
    return /^[a-z_]{1,20}$/.test(v) ? v : "other";
  }

  function present(v) { return typeof v === "string" && v.length > 0; }

  function requestBody(provider, messages, options) {
    var p = PROVIDERS[provider];
    if (!p) throw new Error("novaModel.requestBody: provider must be \"qwen\" or \"deepseek\".");
    // OpenRouter streaming probe 2026-12-07, reasoning off, three runs each:
    // Qwen 4 Max (Daniel's choice) plain-chat first text at 1647, 1627 and 1365 ms; needed tool
    // called 3/3, no tool on small talk 3/3; tool round trip first text at 1515 ms.
    // DeepSeek V4 Flash also passed the tool cases. The harness's fixed thinking lines still lead.
    // Temperature 0.7 gives the coaching voice more conversational variety.
    var body = { model: p.model, messages: messages, stream: true, max_tokens: MAX_TOKENS, temperature: TEMPERATURE, reasoning: { enabled: false } };
    if (options && options.tools) {
      body.tools = options.tools;
      body.tool_choice = options.tool_choice || "auto";
    }
    return body;
  }

  function headers(key) {
    return { "Authorization": "Bearer " + key, "Content-Type": "application/json", "Accept": "text/event-stream" };
  }

  function badStream(provider, what) {
    return new NovaModelError("bad_stream", PROVIDERS[provider].label + " sent a stream that could not be read (" + what + ").",
      "Run it again. If it keeps happening, record the raw stream and compare it to the OpenAI streaming format.");
  }

  /* One SSE data payload: { events: [{kind, text}], finished, finish }. */
  function readChunk(provider, payload, tools) {
    var obj;
    try { obj = JSON.parse(payload); } catch (e) { throw badStream(provider, "a data line that is not JSON"); }
    if (!obj || typeof obj !== "object" || !Array.isArray(obj.choices)) throw badStream(provider, "a data line with no choices");
    var out = { events: [], finished: false, finish: null, searches: 0 };
    var used = obj.usage && obj.usage.server_tool_use_details;
    if (used && Number.isInteger(used.web_search_requests)) out.searches = used.web_search_requests;   // OpenRouter's web search count
    obj.choices.forEach(function (c) {
      var d = c && c.delta;
      if (d && typeof d === "object") {
        var thought = typeof d.reasoning_content === "string" && d.reasoning_content ? d.reasoning_content : d.reasoning;
        if (typeof thought === "string" && thought) out.events.push({ kind: "thinking", text: thought });
        if (typeof d.content === "string" && d.content) out.events.push({ kind: "text", text: d.content });
        if (tools && Array.isArray(d.tool_calls)) out.events.push({ kind: "tool_delta", calls: d.tool_calls });
      }
      if (c && c.finish_reason) { out.finished = true; out.finish = finishReason(c.finish_reason); }
    });
    return out;
  }

  /* One provider's try. Yields its events; throws a Miss when it failed before
     any delta, an Empty when it finished with thinking and no text, or a
     NovaModelError when it failed after a delta or must not be retried. */
  async function* attempt(provider, messages, deps, options) {
    var p = PROVIDERS[provider];
    var timer = null;
    var expired = false;
    var timeUp = new Promise(function (resolve) {
      timer = deps.setTimeout(function () { expired = true; resolve(); }, FIRST_TOKEN_MS);
    });
    // Waits for the promise, but gives up with a Miss once the first-token wait is over.
    function within(promise) {
      return Promise.race([promise, timeUp]).then(function (v) {
        if (expired) throw new Miss(null, "no first token within " + FIRST_TOKEN_MS / 1000 + " s");
        return v;
      });
    }
    var controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    var reader = null;
    try {
      var response;
      try {
        var init = { method: "POST", headers: headers(deps.env[p.secret]), body: JSON.stringify(requestBody(provider, messages, options)) };
        if (controller) init.signal = controller.signal;
        response = await within(Promise.resolve().then(function () { return deps.fetch(p.url, init); }));
      } catch (e) {
        if (e instanceof Miss) throw e;
        throw new Miss(null, "connection error");   // what fetch said is never repeated: it can quote a header
      }
      if (response.status < 200 || response.status > 299 || !response.body) throw new Miss(response.status || null, "no body");

      reader = response.body.getReader();
      var decoder = new TextDecoder();
      var buffer = "";
      var gotDelta = false;
      var gotText = false;
      var finished = false;
      var finish = null;
      var calls = [];
      var searches = 0;
      for (;;) {
        var step;
        try {
          step = gotDelta ? await reader.read() : await within(reader.read());
        } catch (e) {
          if (e instanceof Miss) throw e;
          if (!gotDelta) throw new Miss(null, "connection error");
          throw new NovaModelError("upstream_failed", p.label + " dropped the connection after it had started to reply.",
            "Ask again. Nothing was retried, because part of the reply had already been sent.");
        }
        buffer += step.done ? decoder.decode() : decoder.decode(step.value, { stream: true });
        var lines = buffer.split(/\r\n|\n|\r/);
        buffer = step.done ? "" : lines.pop();
        for (var i = 0; i < lines.length; i++) {
          if (lines[i].indexOf("data:") !== 0) continue;   // blank lines, comments, other SSE fields
          var payload = lines[i].slice(5).trim();
          if (payload === "[DONE]") { finished = true; continue; }
          if (!payload) continue;
          var chunk = readChunk(provider, payload, options && options.tools);
          if (chunk.finished) finished = true;
          if (chunk.finish) finish = chunk.finish;
          if (chunk.searches) searches = chunk.searches;
          for (var k = 0; k < chunk.events.length; k++) {
            if (!gotDelta) { gotDelta = true; deps.clearTimeout(timer); }
            if (chunk.events[k].kind === "tool_delta") {
              chunk.events[k].calls.forEach(function (part) {
                if (!Number.isInteger(part.index) || part.index < 0) throw badStream(provider, "a tool call without an index");
                var call = calls[part.index] || (calls[part.index] = { id: "", name: "", arguments: "" });
                if (typeof part.id === "string") call.id += part.id;
                if (part.function) {
                  if (typeof part.function.name === "string") call.name += part.function.name;
                  if (typeof part.function.arguments === "string") call.arguments += part.function.arguments;
                }
              });
              continue;
            }
            if (chunk.events[k].kind === "text") gotText = true;
            yield chunk.events[k];
          }
        }
        if (step.done || (finished && gotDelta)) break;   // the reply is over; do not wait for the server to hang up
      }
      if (!gotDelta) throw badStream(provider, "it ended with no reply");
      if (!finished) throw badStream(provider, "it ended before the reply was finished");
      if (finish === "tool_calls" && options && options.tools) {
        var completeCalls = calls.filter(Boolean);
        if (!completeCalls.length || completeCalls.some(function (call) { return !call.id || !call.name; })) {
          throw badStream(provider, "an incomplete tool call");
        }
        yield { kind: "tool_calls", calls: completeCalls };
      } else if (!gotText) throw new Empty(provider, finish);
      var done = { kind: "done", provider: provider, model: p.model, finish: finish };
      if (searches) done.searches = searches;   // only when the model searched the web
      yield done;
    } finally {
      deps.clearTimeout(timer);
      if (reader) { try { await reader.cancel(); } catch (e) { /* already closed */ } }
      if (controller) { try { controller.abort(); } catch (e) { /* already finished */ } }
    }
  }

  function checkCall(request, deps) {
    if (!request || typeof request !== "object" || !Array.isArray(request.messages) || request.messages.length === 0) {
      throw new Error("novaModel.stream: expected { messages: [...] } with at least one message.");
    }
    if (!deps || typeof deps !== "object" || !deps.env || typeof deps.fetch !== "function" ||
        typeof deps.setTimeout !== "function" || typeof deps.clearTimeout !== "function") {
      throw new Error("novaModel.stream: deps must be { env, fetch, setTimeout, clearTimeout }.");
    }
  }

  /* Neither model wrote a reply. last: the Empty of the backup; first: how the primary went. */
  function noReply(last, first) {
    var message = first instanceof Empty ? "Neither model wrote a reply. " + first.said() + "; " + last.said() + "."
      : last.said() + ". The primary model was not available (" + first.describe() + ").";
    return new NovaModelError("no_reply", message, "Ask again, or ask a shorter question.");
  }
  // Native Deno functions cannot be called as properties of a dependency object.
  function runtimeDeps(deps) {
    var fetcher = deps.fetch, setT = deps.setTimeout, clearT = deps.clearTimeout;
    return Object.assign({}, deps, {
      fetch: function (url, init) { return fetcher.call(undefined, url, init); },
      setTimeout: function (fn, ms) { return setT.call(undefined, fn, ms); },
      clearTimeout: function (timer) { return clearT.call(undefined, timer); }
    });
  }


  async function* stream(request, deps) {
    checkCall(request, deps);
    deps = runtimeDeps(deps);
    var messages = request.messages;
    if (!present(deps.env.OPENROUTER_API_KEY)) {
      throw new NovaModelError("not_configured", "OPENROUTER_API_KEY is not set, so there is no model to call.",
        "Set the function secret OPENROUTER_API_KEY, then retry.");
    }

    var first;   // how the primary failed
    try {
      yield* attempt("qwen", messages, deps, request);
      return;
    } catch (e) {
      if (!(e instanceof Miss)) throw e;
      first = e;
    }
    var primaryFailed = first.describe();

    if (first instanceof Empty) yield { kind: "thinking", text: BACKUP_LINE };
    try {
      for await (var event of attempt("deepseek", messages, deps, request)) {
        if (event.kind === "done") event = { kind: "done", provider: event.provider, model: event.model, finish: event.finish, primary_failed: primaryFailed };
        yield event;
      }
    } catch (e) {
      if (!(e instanceof Miss)) throw e;
      if (e instanceof Empty) throw noReply(e, first);
      throw new NovaModelError("upstream_failed", "Both models failed. " + PROVIDERS.qwen.label + ": " + first.describe() + ". " + PROVIDERS.deepseek.label + ": " + e.describe() + ".",
        "Try again in a minute. If it keeps failing, check the OpenRouter key's credit.");
    }
  }

  /* Background notes need one bounded JSON response, not a token stream. */
  async function complete(request, deps) {
    checkCall(request, deps);
    deps = runtimeDeps(deps);
    if (!present(deps.env.OPENROUTER_API_KEY)) {
      throw new NovaModelError("not_configured", "OPENROUTER_API_KEY is not set, so there is no model to call.",
        "Set the function secret OPENROUTER_API_KEY, then retry.");
    }
    for (var provider of ["qwen", "deepseek"]) {
      var p = PROVIDERS[provider];
      var controller = new AbortController();
      var timer;
      try {
        var timeout = new Promise(function (_, reject) {
          timer = deps.setTimeout(function () { reject(new Error("Completion timed out")); controller.abort(); }, 20000);
        });
        var work = (async function () {
          var response = await deps.fetch(p.url, {
            method: "POST",
            headers: Object.assign(headers(deps.env[p.secret]), { Accept: "application/json" }),
            signal: controller.signal,
            body: JSON.stringify({ model: p.model, messages: request.messages, stream: false,
              max_tokens: request.maxTokens || 900, temperature: 0.2, reasoning: { enabled: false } })
          });
          if (!response.ok) throw new Error("Completion provider failed");
          var body = await response.json();
          var text = body && body.choices && body.choices[0] && body.choices[0].message && body.choices[0].message.content;
          if (typeof text !== "string" || !text.trim()) throw new Error("Completion was empty");
          return text;
        })();
        return { text: await Promise.race([work, timeout]), provider: provider, model: p.model };
      } catch (e) {
        // Never repeat a provider's response or error: it can contain private text.
      } finally {
        deps.clearTimeout(timer);
        controller.abort();
      }
    }
    throw new NovaModelError("upstream_failed", "Both models failed to complete the background notes.",
      "Try again in a minute. If it keeps failing, check the OpenRouter key's credit.");
  }

  return {
    OPENROUTER_URL: OPENROUTER_URL, QWEN_MODEL: QWEN_MODEL, DEEPSEEK_MODEL: DEEPSEEK_MODEL,
    MAX_TOKENS: MAX_TOKENS, FIRST_TOKEN_MS: FIRST_TOKEN_MS, BACKUP_LINE: BACKUP_LINE,
    NovaModelError: NovaModelError, requestBody: requestBody, stream: stream, complete: complete
  };
})();

if (typeof module !== "undefined") { module.exports = Empower.novaModel; }
