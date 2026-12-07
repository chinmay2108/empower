/* ==========================================================================
   handler.js: the logic of the nova Edge Function (Nova answers as the user)

   handle(request, deps) -> Promise<Response>, deps = { env, fetch, now, log, model }:
     env    the settings the platform gives the function (SUPABASE_URL and the
            model key OPENROUTER_API_KEY)
     fetch  the global fetch (or a stub)
     now    a Date: the moment the fact sheet is "as of"
     log    log(name, details): details hold codes, statuses and counts (and
            the reply parser's dropped markers), never text from a server, an
            error or the user, so no key can reach a log
     model  Empower.novaModel (model-adapter.js)
   No Deno here, so tests/nova-function.test.js runs it in Node.

   The browser sends POST { text, history: [{ from: "me" | "agent", text }] }
   with the signed-in user's own headers: Authorization: Bearer <access token>
   and the apikey it always sends (js/cloud.js).
   1. The token is checked with GET /auth/v1/user. A missing or refused token
      is 401 { message: "Sign in again", next_step }.
   2. The user's saved records and Nova conversations pass through guard.js:
      the caller's token, an account filter and a returned-row ownership check.
      No server key is held. records: the ten kinds the sheet needs (never
      threadPosts or chat_messages); saved messages become counts and waiting
      person/day metadata before any sheet helper sees them. local_events is
      public to signed-in users and read separately, page by page.
      memory.js reuses an active session and supplies its stored transcript,
      falling back to browser history when empty. Completed replies are saved
      before done. Memory outages do not break replies; isolation breaches do.
   3. The question picks a skill (skills.js route, no model call): the sheet
      is built once to read its friends, and built again only when the skill
      adds match terms (plan-with-friend: the friend's shared interests).
      nova.skill logs the skill's id, or "none", never text. The skill's
      playbook goes after the rules in the prompt for this call only.
      The fact sheet (js/fact-sheet.js), the prompt (prompt.js), the model
      (model-adapter.js), the reply parser and toSse (js/nova-reply.js) make
      the reply as server-sent events: three fixed thinking lines from the
      sheet's counts, the model's thinking, text and cards, then done. A
      failure once the stream has started is one error event
      { message, next_step }, and the stream closes. A reply with no text and
      no card is a failure too: never a bare done after thinking. It is one
      error event, and nova.empty_reply is logged with the model's provider,
      model and finish reason.
      nova.reply_done also logs primary_failed (a short fixed phrase) when
      the backup answered because the first model failed.
   Errors before the stream are JSON { message, next_step }: 400 a bad
   request, 401 sign in again, 405 not POST, 500 not configured or the sheet
   failed, 502 the auth service or the database could not be read.
   Every response is open to any origin.
   ========================================================================== */

var Empower = typeof window !== "undefined" ? (window.Empower = window.Empower || {}) : {};

Empower.novaHandler = (function () {
  var KINDS = ["profile", "commitments", "reflections", "connections", "favorites", "meetups", "hostedEvents", "passes", "answers", "messages"];
  var FULL_SHEET_SKILLS = ["check-in", "plan-with-friend", "find-something"];
  var TOOL_THINKING = {
    get_signed_up: "Checking your signed-up sessions…",
    get_past_events: "Checking your past events…",
    get_suggested: "Checking this week's suggestions…",
    get_local_events: "Checking local events…",
    get_person: "Checking your friend…",
    get_conversation: "Checking your conversation…",
    get_progress: "Checking your progress…",
    get_profile: "Checking what I remember…",
    get_transcript: "Checking our chat…"
  };
  var LOCAL_COLUMNS = "source,source_id,title,starts_at,ends_at,venue,url,is_free,min_price_cents,last_seen_at,category,energy,format,setting,cost,recurrence,entry,crowd_size,tag_evidence";
  var PAGE = 1000;       // the most rows the database API returns per request
  var MAX_PAGES = 10;
  var CORS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS"
  };
  var SIGN_IN = { message: "Sign in again", next_step: "Your session has ended. Sign in again from Me > Account, then ask Nova again." };
  var PROTECT = { message: "Nova stopped to protect your data.", next_step: "Try again; if it repeats, report it." };

  function isolation(e) { return e && e.name === "IsolationError"; }
  function memoryFailed(deps, stage, e) {
    deps.log("nova.memory_failed", { stage: stage, status: e.status === undefined ? null : e.status });
  }

  /* Start the deadline with close-out, not after the foreground reads. Keep
     isolation as a separate signal so a late breach also stops an open stream. */
  var CLOSEOUT_WAIT_MS = 1500;

  function startCloseOut(guard, deps) {
    var state = { done: false, error: null };
    var signal;
    state.breach = new Promise(function (resolve) { signal = resolve; });
    var timer;
    // Wait at most 1.5 s for the close-out, then let it finish in the background:
    // waiting 6 s made the first reply after a pause take ~11 s (2026-12-07).
    var deadline = new Promise(function (resolve) { timer = deps.setTimeout(resolve, CLOSEOUT_WAIT_MS); });
    state.promise = Empower.novaMemory.closeOut(guard, deps.model, deps, deps.now).catch(function (e) {
      if (isolation(e)) {
        // The guard already logged the breach without any private row data.
        state.error = e;
        signal();
      } else memoryFailed(deps, "closeout", e);
    }).finally(function () { state.done = true; deps.clearTimeout(timer); });
    state.wait = Promise.race([state.promise, deadline]);
    return state;
  }

  function present(v) { return typeof v === "string" && v.trim().length > 0; }

  function json(status, body) {
    return new Response(JSON.stringify(body), { status: status, headers: Object.assign({ "Content-Type": "application/json; charset=utf-8" }, CORS) });
  }

  function problem(status, message, next_step) { return json(status, { message: message, next_step: next_step }); }

  /* A failed read that is safe to report: what was read and the status, never the server's text. */
  function readError(what, status) {
    var e = new Error(what + " could not be read");
    e.what = what;
    e.status = status;
    return e;
  }

  /* GET /auth/v1/user with the caller's headers: { id } or { fail: Response }. */
  async function signedInUser(cfg, deps) {
    var res;
    try { res = await deps.fetch(cfg.url + "/auth/v1/user", { method: "GET", headers: cfg.caller }); }
    catch (e) { res = null; }
    if (!res || res.status >= 500) {
      deps.log("nova.auth_failed", { status: res ? res.status : null });
      return { fail: problem(502, "The sign-in service could not be reached.", "Try again in a minute.") };
    }
    var user = res.status === 200 ? await res.json().catch(function () { return null; }) : null;
    if (!user || !present(user.id)) {
      deps.log("nova.auth_failed", { status: res.status });
      return { fail: json(401, SIGN_IN) };
    }
    return { id: user.id };
  }

  /* Every row of a database API query, PAGE rows at a time. */
  async function readAll(cfg, deps, what, query) {
    var rows = [];
    for (var page = 0; page < MAX_PAGES; page++) {
      var url = cfg.url + "/rest/v1/" + what + "?" + query + "&limit=" + PAGE + "&offset=" + page * PAGE;
      var res;
      try { res = await deps.fetch(url, { method: "GET", headers: cfg.caller }); }
      catch (e) { throw readError(what, null); }
      if (!res.ok) throw readError(what, res.status);
      var list = await res.json().catch(function () { return null; });
      if (!Array.isArray(list)) throw readError(what, res.status);
      rows = rows.concat(list);
      if (list.length < PAGE) return rows;
    }
    throw readError(what, "more than " + PAGE * MAX_PAGES + " rows");
  }

  /* The prompt's own rules check the body, before any data is read: what is wrong, or null. */
  function bodyProblem(body) {
    if (body === undefined) return "The request body is not JSON.";
    try { Empower.novaPrompt.buildMessages({ sheet: "-", history: body && body.history, text: body && body.text }); return null; }
    catch (e) { return "The request body is not { text, history }: " + e.message.replace(/^novaPrompt: /, ""); }
  }

  function newest(rows) {
    var best = null;
    rows.forEach(function (r) {
      if (r.last_seen_at && (best === null || Date.parse(r.last_seen_at) > Date.parse(best))) best = r.last_seen_at;
    });
    return best;
  }

  function count(n, one, many) { return n + " " + (n === 1 ? one : many); }

  /* The fixed thinking lines: what Nova read, from the sheet's counts. */
  function leadLines(c) {
    return [
      "Read your " + count(c.past, "past event", "past events") + " and " + count(c.signedUp, "upcoming event", "upcoming events") + ".\n",
      "Looked at " + count(c.suggested, "suggestion", "suggestions") + " for this week and " + count(c.local, "local event", "local events") + ".\n",
      "Checked your " + count(c.friends, "friend", "friends") + " and your time at " + count(c.progressGroups, "group", "groups") + ".\n"
    ];
  }

  /* The reply's contract events, ending in done, or in one error event. */
  async function* replyEvents(deps, sheet, messages, memory, tools, kinds) {
    var parser = Empower.novaReply.createParser({ kinds: kinds, log: deps.log, leadingThinking: leadLines(sheet.counts) });
    yield* parser.start();
    var finished = null;
    var answered = false;   // a text or a card has gone out
    var replyText = "";
    function* send(list) {
      list.forEach(function (e) {
        if (e.type === "text" || e.type === "card") answered = true;
        if (e.type === "text") replyText += e.text;
      });
      yield* list;
    }
    try {
      var modelDeps = { env: deps.env, fetch: deps.fetch, setTimeout: deps.setTimeout, clearTimeout: deps.clearTimeout };
      for (var round = 0; round <= 3; round++) {
        var calls = [], roundText = "";
        var request = { messages: messages, tools: tools.definitions.concat([Empower.novaTools.WEB_SEARCH]) };
        if (round === 3) request.tool_choice = "none";
        for await (var event of deps.model.stream(request, modelDeps)) {
          if (event.kind === "tool_calls") { calls = calls.concat(event.calls); continue; }
          if (event.kind === "done") finished = event;
          if (event.kind === "done" && event.searches) deps.log("nova.web_search", { count: event.searches, round: round });
          if (event.kind === "text") roundText += event.text;
          yield* send(parser.push(event));
        }
        if (!calls.length) break;
        if (round === 3) throw new Error("Tool rounds exhausted");
        messages.push({ role: "assistant", content: roundText || null, tool_calls: calls.map(function (call) {
          return { id: call.id, type: "function", function: { name: call.name, arguments: call.arguments } };
        }) });
        for (var call of calls) {
          var knownTool = Object.prototype.hasOwnProperty.call(TOOL_THINKING, call.name);
          yield { type: "thinking", text: knownTool ? TOOL_THINKING[call.name] : "Checking your information…" };
          var started = performance.now(), result = undefined;
          try {
            var args;
            try { args = JSON.parse(call.arguments); }
            catch (e) { result = JSON.stringify({ error: "Tool arguments must be valid JSON." }); }
            if (result === undefined) result = await tools.run(call.name, args);
          } catch (e) {
            if (isolation(e)) {
              if (e.isolationLogged !== true) deps.log("nova.isolation_breach", { table: "nova_tools", op: "read", foreign: 1 });
              deps.log("nova.tool", { name: knownTool ? call.name : "unknown", ok: false, ms: Math.round(performance.now() - started) });
              throw e;
            }
            result = JSON.stringify({ error: "This information could not be read." });
          }
          var ok = !Object.prototype.hasOwnProperty.call(JSON.parse(result), "error");
          deps.log("nova.tool", { name: knownTool ? call.name : "unknown", ok: ok, ms: Math.round(performance.now() - started) });
          messages.push({ role: "tool", tool_call_id: call.id, content: result });
        }
      }
      yield* send(parser.end());
    } catch (e) {
      if (isolation(e)) { yield Object.assign({ type: "error" }, PROTECT); return; }
      var known = e && e.name === "NovaModelError";
      deps.log("nova.reply_failed", { code: known ? e.code : "unexpected" });
      yield known ? { type: "error", message: e.message, next_step: e.next_step }
        : { type: "error", message: "Nova stopped before finishing the reply.", next_step: "Ask again. If it keeps happening, check the nova function's logs." };
      return;
    }
    var said = { provider: finished && finished.provider, model: finished && finished.model, finish: finished && finished.finish };
    if (finished && finished.primary_failed) said.primary_failed = finished.primary_failed;   // the backup answered: say why
    if (!answered) {
      deps.log("nova.empty_reply", said);
      yield { type: "error", message: "Nova's model finished without writing a reply.", next_step: "Ask again, or ask a shorter question." };
      return;
    }
    if (memory.session) {
      try { await Empower.novaMemory.record(memory.guard, memory.session.id, memory.text, replyText, deps.now); }
      catch (e) {
        if (isolation(e)) { yield Object.assign({ type: "error" }, PROTECT); return; }
        memoryFailed(deps, "record", e);
      }
    }
    said.counts = sheet.counts;
    deps.log("nova.reply_done", said);
    yield { type: "done" };
  }

  function sse(events, closeout) {
    var encoder = new TextEncoder();
    return new Response(new ReadableStream({
      async pull(controller) {
        var next = closeout.error ? null : closeout.done ? await events.next()
          : await Promise.race([events.next(), closeout.breach.then(function () { return { breach: true }; })]);
        if (closeout.error || next.breach) {
          controller.enqueue(encoder.encode(Empower.novaReply.toSse(Object.assign({ type: "error" }, PROTECT))));
          controller.close();
          void events.return();
          return;
        }
        if (next.done) controller.close();
        else controller.enqueue(encoder.encode(Empower.novaReply.toSse(next.value)));
      },
      async cancel() { await events.return(); }   // the browser stopped: stop the model too
    }), { status: 200, headers: Object.assign({ "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" }, CORS) });
  }

  async function handle(request, deps) {
    // Timers are always called unbound. Deno's setTimeout throws "Illegal invocation" when called as a
    // method of another object (deps.setTimeout(...)); live 2026-12-07 that made every request a 503.
    var setT = deps.setTimeout || setTimeout, clearT = deps.clearTimeout || clearTimeout, fetcher = deps.fetch;
    deps = Object.assign({}, deps, {
      fetch: function (url, init) { return fetcher.call(undefined, url, init); },
      setTimeout: function (fn, ms) { return setT.call(undefined, fn, ms); },
      clearTimeout: function (t) { return clearT.call(undefined, t); }
    });
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: Object.assign({ "Access-Control-Max-Age": "86400" }, CORS) });
    }
    if (request.method !== "POST") return problem(405, "Nova only answers POST requests.", "Send POST { text, history }.");
    if (!present(deps.env.SUPABASE_URL)) {
      return problem(500, "The nova function is not configured: SUPABASE_URL is not set.", "Set SUPABASE_URL for the function, then retry.");
    }

    var match = /^Bearer\s+(\S+)\s*$/i.exec(request.headers.get("authorization") || "");
    if (!match) return json(401, SIGN_IN);
    var apikey = request.headers.get("apikey");
    if (!present(apikey)) return problem(400, "The request has no apikey header.", "Send the project's anon key as the apikey header, as js/cloud.js does.");
    var cfg = { url: deps.env.SUPABASE_URL.replace(/\/+$/, ""), caller: { apikey: apikey, Authorization: "Bearer " + match[1] } };

    var user = await signedInUser(cfg, deps);
    if (user.fail) return user.fail;

    var body;
    try { body = JSON.parse(await request.text()); } catch (e) { body = undefined; }
    var bad = bodyProblem(body);
    if (bad) return problem(400, bad, "Send { \"text\": \"your question\", \"history\": [{ \"from\": \"me\" or \"agent\", \"text\": \"...\" }] }.");

    var guard = Empower.novaGuard.scoped(cfg, deps, user.id);
    var closeout = startCloseOut(guard, deps);
    var session = null;
    var history = body.history;
    try { session = await Empower.novaMemory.session(guard, deps.now); }
    catch (e) {
      if (isolation(e)) return json(500, PROTECT);
      memoryFailed(deps, "session", e);
    }
    if (session) {
      try {
        var transcript = await Empower.novaMemory.transcript(guard, session.id);
        if (transcript.length) history = transcript;
      } catch (e) {
        if (isolation(e)) return json(500, PROTECT);
        memoryFailed(deps, "transcript", e);
      }
    }

    await closeout.wait;
    if (!closeout.done && typeof deps.background === "function") deps.background(closeout.promise);
    if (closeout.error) return json(500, PROTECT);
    var remembered = { profile: "", summaries: [] };
    try { remembered = await Empower.novaMemory.recall(guard); }
    catch (e) {
      if (isolation(e)) return json(500, PROTECT);
      memoryFailed(deps, "recall", e);
    }

    var rows, local;
    try {
      [rows, local] = await Promise.all([
        guard.read("records", "select=kind,id,body&kind=in.(" + KINDS.join(",") + ")&order=seq.asc"),
        readAll(cfg, deps, "local_events", "select=" + LOCAL_COLUMNS + "&order=source.asc,source_id.asc")
      ]);
    } catch (e) {
      if (isolation(e)) return json(500, PROTECT);
      deps.log("nova.read_failed", { what: e.what, status: e.status });
      return problem(502, "Nova could not read your saved data.", "Try again in a minute. If it keeps failing, check the database.");
    }

    var sheet, messages, tools, kinds;
    try {
      var snap = Empower.sync.fromRows(rows);
      var savedMessages = snap.messages || [];
      var nowMs = deps.now.getTime();
      var recentMessages = savedMessages.filter(function (m) {
        var at = Date.parse(m.at);
        return m.from === "me" && at > nowMs - 14 * 86400000 && at <= nowMs;
      });
      snap.chat = { chatDays14: Empower.logic.scoreParts([], [], recentMessages, deps.now).chatDays,
        waiting: Empower.logic.waitingOn(savedMessages, deps.now) };
      delete snap.messages;
      delete snap.threadPosts;
      var facts = { snap: snap, groups: Empower.SEED_GROUPS, population: Empower.POPULATION,
        localEvents: local, now: deps.now, lastSeenAt: newest(local), question: body.text,
        window: Empower.novaSkills.timeWindow(body.text, deps.now) };
      var full = Empower.factSheet.build(facts);
      var skill = Empower.novaSkills.route(body.text, full.friends, deps.now);
      if (skill && skill.terms.length) facts = Object.assign({}, facts, { extraTerms: skill.terms });
      // Nova follows the skill that fits the whole conversation (empower PR 111), so a bail triage begun two turns
      // ago is still in force on a plain "no". Its playbook needs OTHER LOCAL EVENTS: send the full sheet
      // when this question or any of the user's last 3 messages routes to a full-sheet skill.
      var recent = [body.text].concat(history.filter(function (h) { return h.from === "me"; }).slice(-3).map(function (h) { return h.text; }));
      var needsFull = recent.some(function (t) {
        var k = Empower.novaSkills.route(t, full.friends, deps.now);
        return k && FULL_SHEET_SKILLS.indexOf(k.id) !== -1;
      });
      sheet = needsFull
        ? (skill && skill.terms.length ? Empower.factSheet.build(facts) : full)
        : Empower.factSheet.build(Object.assign({}, facts, { core: true }));
      kinds = full.kinds;
      tools = Empower.novaTools.create({ snap: snap, facts: Object.assign({}, facts, { records: rows }),
        guard: guard, memory: Empower.novaMemory, now: deps.now, kinds: kinds });
      deps.log("nova.skill", { id: skill ? skill.id : "none" });
      messages = Empower.novaPrompt.buildMessages({ sheet: sheet.text, history: history, text: body.text, skill: skill, memory: remembered, skills: Empower.novaSkills.SKILLS });
    } catch (e) {
      if (isolation(e)) return json(500, PROTECT);
      deps.log("nova.sheet_failed", {});
      return problem(500, "Nova could not build your fact sheet.", "Check the nova function's logs; this is a bug, not your data.");
    }
    if (closeout.error) return json(500, PROTECT);
    return sse(replyEvents(deps, sheet, messages, { guard: guard, session: session, text: body.text }, tools, kinds), closeout);
  }

  return { KINDS: KINDS, handle: handle };
})();

if (typeof module !== "undefined") { module.exports = Empower.novaHandler; }
