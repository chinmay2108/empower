/* ==========================================================================
   model-adapter.js: the one streaming model call the Nova harness makes

   stream({ messages }, deps) is an async generator, deps = { env, fetch,
   setTimeout, clearTimeout }: env is a plain object of the function's secrets,
   fetch is the global fetch (or a stub), the timers are the globals (or fakes).
   No Deno here, so tests/model-adapter.test.js runs it in Node. It yields, in
   order:
     { kind: "thinking", text }   reasoning_content / reasoning deltas
     { kind: "text", text }       content deltas
     { kind: "done", provider: "gaetway" | "openrouter", model }

   The Gaetway is tried first (GAETWAY_AUTHORIZATION). It is retried ONCE on
   OpenRouter (OPENROUTER_API_KEY) when the fetch throws, the Gaetway answers
   5xx, or no first delta arrives within FIRST_TOKEN_MS. Never after the first
   delta has been yielded. A 401 from the Gaetway is not retried: the identity
   was rotated. There is no canned reply: every failure is a NovaModelError
   { code, message, next_step }:
     gaetway_unauthorized    a 401 from the Gaetway
     gaetway_not_configured  no GAETWAY_AUTHORIZATION and no OpenRouter key
     backup_not_configured   a retry is needed and OPENROUTER_API_KEY is missing
     upstream_failed         both providers failed (statuses in the message), a
                             Gaetway 4xx other than 401, or a break after the
                             first delta
     bad_stream              unparseable or unfinished SSE
   Keys go only in request headers. Nothing a server or a thrown error says is
   copied into a message, so no key can reach an error, a log or an event.
   ========================================================================== */

var Empower = typeof window !== "undefined" ? (window.Empower = window.Empower || {}) : {};

Empower.novaModel = (function () {
  var GAETWAY_URL = "https://gaetway-mcp-production.up.railway.app/v1/chat/completions";
  var GAETWAY_MODEL = "Ornith-1.5-9B-MLX-4bit";
  var OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
  var OPENROUTER_MODEL = "qwen/qwen3.7-flash";
  var MAX_TOKENS = 2000;        // the Gaetway's model reasons first; 80 tokens were all spent on reasoning
  var FIRST_TOKEN_MS = 20000;   // the Gaetway's own upstream timeout
  var AGENT = "empower-nova-harness";

  var PROVIDERS = {
    gaetway: { url: GAETWAY_URL, model: GAETWAY_MODEL, label: "The Gaetway", secret: "GAETWAY_AUTHORIZATION" },
    openrouter: { url: OPENROUTER_URL, model: OPENROUTER_MODEL, label: "OpenRouter", secret: "OPENROUTER_API_KEY" }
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

  function present(v) { return typeof v === "string" && v.length > 0; }

  function requestBody(provider, messages) {
    var p = PROVIDERS[provider];
    if (!p) throw new Error("novaModel.requestBody: provider must be \"gaetway\" or \"openrouter\".");
    var body = { model: p.model, messages: messages, stream: true, max_tokens: MAX_TOKENS };
    // Both models spend most of the budget on reasoning without this. Gaetway probe 2026-12-04: 0 content, finish "length";
    // with it, a short thinking stream and a full reply. OpenRouter probe 2026-12-05 (qwen/qwen3.7-flash): 3441 reasoning
    // chars and 10.7 s for a one-line answer; with it, 0 reasoning and 1.2 s. The harness's fixed thinking lines still lead.
    body.reasoning = { enabled: false };
    return body;
  }

  function headers(provider, key) {
    var h = { "Authorization": "Bearer " + key, "Content-Type": "application/json", "Accept": "text/event-stream" };
    if (provider === "gaetway") h["X-Gaetway-Agent"] = AGENT;
    return h;
  }

  function badStream(provider, what) {
    return new NovaModelError("bad_stream", PROVIDERS[provider].label + " sent a stream that could not be read (" + what + ").",
      "Run it again. If it keeps happening, record the raw stream and compare it to the OpenAI streaming format.");
  }

  /* One SSE data payload: { events: [{kind, text}], finished }. */
  function readChunk(provider, payload) {
    var obj;
    try { obj = JSON.parse(payload); } catch (e) { throw badStream(provider, "a data line that is not JSON"); }
    if (!obj || typeof obj !== "object" || !Array.isArray(obj.choices)) throw badStream(provider, "a data line with no choices");
    var out = { events: [], finished: false };
    obj.choices.forEach(function (c) {
      var d = c && c.delta;
      if (d && typeof d === "object") {
        var thought = typeof d.reasoning_content === "string" && d.reasoning_content ? d.reasoning_content : d.reasoning;
        if (typeof thought === "string" && thought) out.events.push({ kind: "thinking", text: thought });
        if (typeof d.content === "string" && d.content) out.events.push({ kind: "text", text: d.content });
      }
      if (c && c.finish_reason) out.finished = true;
    });
    return out;
  }

  /* One provider's try. Yields its events; throws a Miss when it failed before
     any delta, or a NovaModelError when it failed after one or must not be retried. */
  async function* attempt(provider, messages, deps) {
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
        var init = { method: "POST", headers: headers(provider, deps.env[p.secret]), body: JSON.stringify(requestBody(provider, messages)) };
        if (controller) init.signal = controller.signal;
        response = await within(Promise.resolve().then(function () { return deps.fetch(p.url, init); }));
      } catch (e) {
        if (e instanceof Miss) throw e;
        throw new Miss(null, "connection error");   // what fetch said is never repeated: it can quote a header
      }
      if (response.status === 401 && provider === "gaetway") {
        throw new NovaModelError("gaetway_unauthorized", "The Gaetway refused the harness key (401): the identity was rotated or the key is wrong.",
          "Set the function secret GAETWAY_AUTHORIZATION again with the harness identity's current key, then retry.");
      }
      if (response.status >= 500) throw new Miss(response.status);
      if (response.status < 200 || response.status > 299 || !response.body) {
        if (provider === "openrouter") throw new Miss(response.status || null, "no body");
        throw new NovaModelError("upstream_failed", "The Gaetway answered status " + response.status + ". It was not retried: only a connection error, a 5xx or no first token is.",
          "Check the request body and the harness identity's grant.");
      }

      reader = response.body.getReader();
      var decoder = new TextDecoder();
      var buffer = "";
      var gotDelta = false;
      var finished = false;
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
          var chunk = readChunk(provider, payload);
          if (chunk.finished) finished = true;
          for (var k = 0; k < chunk.events.length; k++) {
            if (!gotDelta) { gotDelta = true; deps.clearTimeout(timer); }
            yield chunk.events[k];
          }
        }
        if (step.done || (finished && gotDelta)) break;   // the reply is over; do not wait for the server to hang up
      }
      if (!gotDelta) throw badStream(provider, "it ended with no reply");
      if (!finished) throw badStream(provider, "it ended before the reply was finished");
      yield { kind: "done", provider: provider, model: p.model };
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

  async function* stream(request, deps) {
    checkCall(request, deps);
    var messages = request.messages;
    var hasBackup = present(deps.env.OPENROUTER_API_KEY);

    var first;   // how the Gaetway failed
    if (!present(deps.env.GAETWAY_AUTHORIZATION)) {
      if (!hasBackup) {
        throw new NovaModelError("gaetway_not_configured", "GAETWAY_AUTHORIZATION is not set, and neither is OPENROUTER_API_KEY, so there is no model to call.",
          "Set the function secret GAETWAY_AUTHORIZATION (and OPENROUTER_API_KEY for the backup), then retry.");
      }
      first = new Miss(null, "not configured");
    } else {
      try {
        yield* attempt("gaetway", messages, deps);
        return;
      } catch (e) {
        if (!(e instanceof Miss)) throw e;
        first = e;
      }
    }

    if (!hasBackup) {
      throw new NovaModelError("backup_not_configured", "The Gaetway failed (" + first.describe() + ") and the OpenRouter backup is not configured, so nothing was retried.",
        "Set the function secret OPENROUTER_API_KEY so a Gaetway failure can fall back to OpenRouter, and check the Gaetway.");
    }
    try {
      yield* attempt("openrouter", messages, deps);
    } catch (e) {
      if (!(e instanceof Miss)) throw e;
      throw new NovaModelError("upstream_failed", "Both model providers failed. Gaetway: " + first.describe() + ". OpenRouter: " + e.describe() + ".",
        "Try again in a minute. If it keeps failing, check the Gaetway and the OpenRouter key's credit.");
    }
  }

  return {
    GAETWAY_URL: GAETWAY_URL, GAETWAY_MODEL: GAETWAY_MODEL,
    OPENROUTER_URL: OPENROUTER_URL, OPENROUTER_MODEL: OPENROUTER_MODEL,
    MAX_TOKENS: MAX_TOKENS, FIRST_TOKEN_MS: FIRST_TOKEN_MS,
    NovaModelError: NovaModelError, requestBody: requestBody, stream: stream
  };
})();

if (typeof module !== "undefined") { module.exports = Empower.novaModel; }
