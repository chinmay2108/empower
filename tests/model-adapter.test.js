/* model-adapter.test.js: the one streaming model call the Nova harness makes
   (supabase/functions/nova/model-adapter.js) and the script that prints the
   request body for recording fixtures (scripts/model_request.js).

   stream({ messages }, deps) is an async generator, deps = { env, fetch,
   setTimeout, clearTimeout }. Here fetch is a stub that serves small inline
   SSE strings, and setTimeout is a fake the test fires by hand, so the
   20-second first-token wait costs nothing. No network, no real keys: fake
   keys are built at runtime from parts. Two real recorded Gaetway streams are
   replayed: a good reply (tests/fixtures/model-stream-gaetway.txt) and one that
   spent its whole budget thinking and wrote no text, finish_reason "length"
   (tests/fixtures/model-stream-gaetway-length-empty.txt). */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

global.window = global;
require("../supabase/functions/nova/model-adapter.js");
const model = global.window.Empower.novaModel;

const ROOT = path.join(__dirname, "..");
const FIXTURE = path.join(__dirname, "fixtures", "model-stream-gaetway.txt");
const LENGTH_EMPTY = fs.readFileSync(path.join(__dirname, "fixtures", "model-stream-gaetway-length-empty.txt"), "utf8");

// Fake key values, built at runtime so no key-shaped literal sits in this file.
const GK = "gae" + "tway-" + "k".repeat(30);
const OK = "sk" + "-or-v1-" + "o".repeat(40);
const KEYS = [GK, OK];
const BOTH = { GAETWAY_AUTHORIZATION: GK, OPENROUTER_API_KEY: OK };
const MESSAGES = [
  { role: "system", content: "rules" },
  { role: "user", content: "FACT SHEET\nFacts about Rick" },
  { role: "user", content: "What's on this week?" }
];

/* ---------- helpers ---------- */

const chunk = (delta, extra) => "data: " + JSON.stringify({ choices: [{ index: 0, delta, ...(extra || {}) }] }) + "\n\n";
const DONE = "data: [DONE]\n\n";
const sse = (...parts) => parts.join("");
const GOOD = sse(
  chunk({ role: "assistant", content: "" }),
  chunk({ reasoning_content: "Looking at " }), chunk({ reasoning_content: "your week. " }),
  chunk({ content: "You have " }), chunk({ content: "game night." }),
  chunk({}, { finish_reason: "stop" }), DONE
);

const respond = (status, body) => new Response(body, { status, headers: { "content-type": "text/event-stream" } });
const ok = (body) => () => respond(200, body === undefined ? GOOD : body);

/* A stream that has sent `head` and then never sends or ends. */
function stalled(head) {
  return new Response(new ReadableStream({ start(c) { if (head) c.enqueue(new TextEncoder().encode(head)); } }), { status: 200 });
}
/* A stream that sends `head`, then fails. */
function breaking(head) {
  return new Response(new ReadableStream({
    start(c) { c.enqueue(new TextEncoder().encode(head)); },
    pull(c) { c.error(new Error("socket reset")); }
  }), { status: 200 });
}

/* routes: [fn, fn]: the 1st fetch answers with routes[0](url, init), and so on. */
function makeDeps(env, routes) {
  const calls = [];
  const timers = [];
  const deps = {
    env,
    calls,
    timers,
    fetch: async (url, init) => {
      calls.push({ url, init, body: JSON.parse(init.body) });
      const route = routes[calls.length - 1];
      if (!route) throw new Error("unexpected fetch " + calls.length);
      return route(url, init);
    },
    setTimeout: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t; },
    clearTimeout: (t) => { if (t) t.cleared = true; }
  };
  return deps;
}

async function collect(gen) {
  const events = [];
  try { for await (const e of gen) events.push(e); } catch (error) { return { events, error }; }
  return { events, error: null };
}
const run = (deps) => collect(model.stream({ messages: MESSAGES }, deps));

const tick = () => new Promise((r) => setImmediate(r));
/* Fire the nth fake timer as soon as the adapter has set it. */
async function fire(deps, n) {
  for (let i = 0; i < 50 && deps.timers.length <= n; i++) await tick();
  assert.ok(deps.timers.length > n, "the adapter never set timer " + n);
  deps.timers[n].fn();
}

const kinds = (events) => events.map((e) => e.kind);
const joined = (events, kind) => events.filter((e) => e.kind === kind).map((e) => e.text).join("");
const assertNoKeys = (value, label) => {
  const s = typeof value === "string" ? value : JSON.stringify(value);
  KEYS.forEach((k) => assert.ok(!s.includes(k), (label || "value") + " holds a key"));
};
const assertModelError = (error, code) => {
  assert.ok(error instanceof model.NovaModelError, "not a NovaModelError: " + error);
  assert.ok(error instanceof Error);
  assert.equal(error.code, code);
  assert.equal(typeof error.message, "string");
  assert.ok(error.message.length > 10);
  assert.equal(typeof error.next_step, "string");
  assert.ok(error.next_step.length > 10);
  assertNoKeys({ m: error.message, n: error.next_step, c: error.code }, "error");
};

/* ---------- constants and request ---------- */

test("the constants: both endpoints, both models, a token budget big enough for reasoning, 20 s first-token wait", () => {
  assert.equal(model.GAETWAY_URL, "https://gaetway-mcp-production.up.railway.app/v1/chat/completions");
  assert.equal(model.GAETWAY_MODEL, "Ornith-1.5-9B-MLX-4bit");
  assert.equal(model.OPENROUTER_URL, "https://openrouter.ai/api/v1/chat/completions");
  assert.equal(typeof model.OPENROUTER_MODEL, "string");
  assert.ok(model.OPENROUTER_MODEL.length > 0 && model.OPENROUTER_MODEL !== model.GAETWAY_MODEL);
  assert.ok(model.MAX_TOKENS >= 1500);
  assert.equal(model.FIRST_TOKEN_MS, 20000);
});

test("both bodies carry reasoning { enabled: false }", () => {
  assert.deepEqual(model.requestBody("gaetway", MESSAGES).reasoning, { enabled: false });
  assert.deepEqual(model.requestBody("openrouter", MESSAGES).reasoning, { enabled: false });
});

test("requestBody: the model of the provider, the messages, stream true, max_tokens", () => {
  assert.deepEqual(model.requestBody("gaetway", MESSAGES), { model: model.GAETWAY_MODEL, messages: MESSAGES, stream: true, max_tokens: model.MAX_TOKENS, reasoning: { enabled: false } });
  assert.deepEqual(model.requestBody("openrouter", MESSAGES), { model: model.OPENROUTER_MODEL, messages: MESSAGES, stream: true, max_tokens: model.MAX_TOKENS, reasoning: { enabled: false } });
  assert.throws(() => model.requestBody("nobody", MESSAGES), /provider/);
});

test("the Gaetway call: POST to the Gaetway url with the bearer key and the harness identity, body is the request body", async () => {
  const deps = makeDeps(BOTH, [ok()]);
  await run(deps);
  assert.equal(deps.calls.length, 1);
  const { url, init, body } = deps.calls[0];
  assert.equal(url, model.GAETWAY_URL);
  assert.equal(init.method, "POST");
  assert.equal(init.headers.Authorization, "Bearer " + GK);
  assert.equal(init.headers["X-Gaetway-Agent"], "empower-nova-harness");
  assert.equal(init.headers["Content-Type"], "application/json");
  assert.deepEqual(body, model.requestBody("gaetway", MESSAGES));
});

/* ---------- streaming ---------- */

test("streams thinking from reasoning_content and text from content, then done naming the Gaetway", async () => {
  const deps = makeDeps(BOTH, [ok()]);
  const { events, error } = await run(deps);
  assert.equal(error, null);
  assert.deepEqual(events, [
    { kind: "thinking", text: "Looking at " }, { kind: "thinking", text: "your week. " },
    { kind: "text", text: "You have " }, { kind: "text", text: "game night." },
    { kind: "done", provider: "gaetway", model: model.GAETWAY_MODEL, finish: "stop" }
  ]);
  assert.equal(deps.calls.length, 1);
});

test("delta.reasoning is thinking too, and a chunk can carry both", async () => {
  const body = sse(chunk({ reasoning: "hmm " }), chunk({ reasoning: "ok", content: "Hi" }), chunk({ content: "!" }, { finish_reason: "stop" }), DONE);
  const { events, error } = await run(makeDeps(BOTH, [ok(body)]));
  assert.equal(error, null);
  assert.equal(joined(events, "thinking"), "hmm ok");
  assert.equal(joined(events, "text"), "Hi!");
  assert.deepEqual(kinds(events), ["thinking", "thinking", "text", "text", "done"]);
});

test("the SSE parser copes with comments, CRLF, no space after data:, and a stream cut mid-line", async () => {
  const text = ": keep-alive\r\n\r\n" + "data:" + JSON.stringify({ choices: [{ delta: { content: "Hello" } }] }) + "\r\n\r\n" +
    "data: " + JSON.stringify({ choices: [{ delta: { content: " there" }, finish_reason: "stop" }] }) + "\n\n" + DONE;
  const bytes = new TextEncoder().encode(text);
  const pieces = new ReadableStream({
    start(c) { for (let i = 0; i < bytes.length; i += 7) c.enqueue(bytes.slice(i, i + 7)); c.close(); }
  });
  const { events, error } = await run(makeDeps(BOTH, [() => new Response(pieces, { status: 200 })]));
  assert.equal(error, null);
  assert.equal(joined(events, "text"), "Hello there");
  assert.equal(events[events.length - 1].kind, "done");
});

test("empty and role-only chunks add no events; done is the last event and comes once", async () => {
  const { events } = await run(makeDeps(BOTH, [ok()]));
  assert.equal(events.filter((e) => e.kind === "done").length, 1);
  assert.equal(events[events.length - 1].kind, "done");
  events.forEach((e) => { if (e.kind !== "done") assert.ok(e.text.length > 0); });
});

test("the first-token timer is set for 20 s and cleared once the first delta arrives", async () => {
  const deps = makeDeps(BOTH, [ok()]);
  await run(deps);
  assert.equal(deps.timers[0].ms, model.FIRST_TOKEN_MS);
  assert.equal(deps.timers[0].cleared, true);
});

/* ---------- retry on OpenRouter ---------- */

const GOOD_OR = sse(chunk({ content: "From the backup." }, { finish_reason: "stop" }), DONE);

test("a thrown Gaetway fetch retries once on OpenRouter, with the OpenRouter key and model, and done names openrouter", async () => {
  const deps = makeDeps(BOTH, [() => { throw new Error("connect ECONNREFUSED " + GK); }, ok(GOOD_OR)]);
  const { events, error } = await run(deps);
  assert.equal(error, null);
  assert.deepEqual(deps.calls.map((c) => c.url), [model.GAETWAY_URL, model.OPENROUTER_URL]);
  assert.equal(deps.calls[1].init.headers.Authorization, "Bearer " + OK);
  assert.equal(deps.calls[1].init.headers["X-Gaetway-Agent"], undefined);
  assert.deepEqual(deps.calls[1].body, model.requestBody("openrouter", MESSAGES));
  assert.deepEqual(events, [{ kind: "text", text: "From the backup." }, { kind: "done", provider: "openrouter", model: model.OPENROUTER_MODEL, finish: "stop" }]);
  assertNoKeys(events);
});

test("a 503 from the Gaetway retries once on OpenRouter (any 5xx does)", async () => {
  for (const status of [500, 502, 503, 504]) {
    const deps = makeDeps(BOTH, [() => respond(status, "upstream down"), ok(GOOD_OR)]);
    const { events, error } = await run(deps);
    assert.equal(error, null, String(status));
    assert.equal(deps.calls.length, 2, String(status));
    assert.equal(events[events.length - 1].provider, "openrouter");
  }
});

test("no first delta within the first-token wait retries on OpenRouter, for a stalled stream and for a fetch that never answers", async () => {
  for (const first of [() => stalled(chunk({ role: "assistant", content: "" })), () => new Promise(() => {})]) {
    const deps = makeDeps(BOTH, [first, ok(GOOD_OR)]);
    const pending = run(deps);
    await fire(deps, 0);
    const { events, error } = await pending;
    assert.equal(error, null);
    assert.equal(deps.calls.length, 2);
    assert.equal(events[events.length - 1].provider, "openrouter");
  }
});

test("no retry after the first delta: a stream that breaks later is an error, OpenRouter is not called", async () => {
  const deps = makeDeps(BOTH, [() => breaking(chunk({ reasoning_content: "thinking..." })), ok(GOOD_OR)]);
  const { events, error } = await run(deps);
  assert.deepEqual(events, [{ kind: "thinking", text: "thinking..." }]);
  assertModelError(error, "upstream_failed");
  assert.equal(deps.calls.length, 1);
});

test("no retry after the first delta: a stream that ends unfinished is bad_stream, OpenRouter is not called", async () => {
  const deps = makeDeps(BOTH, [ok(chunk({ content: "Half an ans" })), ok(GOOD_OR)]);
  const { events, error } = await run(deps);
  assert.equal(joined(events, "text"), "Half an ans");
  assertModelError(error, "bad_stream");
  assert.equal(deps.calls.length, 1);
});

test("a timer that fires after the first delta does nothing", async () => {
  const deps = makeDeps(BOTH, [ok()]);
  const { events, error } = await run(deps);
  deps.timers[0].fn();
  assert.equal(error, null);
  assert.equal(events[events.length - 1].kind, "done");
  assert.equal(deps.calls.length, 1);
});

/* ---------- typed errors ---------- */

test("a 401 from the Gaetway is gaetway_unauthorized, is not retried, and says to set GAETWAY_AUTHORIZATION again", async () => {
  const deps = makeDeps(BOTH, [() => respond(401, '{"error":"bad key ' + GK + '"}'), ok(GOOD_OR)]);
  const { events, error } = await run(deps);
  assert.deepEqual(events, []);
  assertModelError(error, "gaetway_unauthorized");
  assert.match(error.next_step, /GAETWAY_AUTHORIZATION/);
  assert.equal(deps.calls.length, 1);
});

test("another 4xx from the Gaetway is upstream_failed and is not retried", async () => {
  const deps = makeDeps(BOTH, [() => respond(400, "bad request"), ok(GOOD_OR)]);
  const { error } = await run(deps);
  assertModelError(error, "upstream_failed");
  assert.match(error.message, /400/);
  assert.equal(deps.calls.length, 1);
});

test("a missing GAETWAY_AUTHORIZATION makes no Gaetway call and goes straight to OpenRouter when that is set", async () => {
  for (const env of [{ OPENROUTER_API_KEY: OK }, { OPENROUTER_API_KEY: OK, GAETWAY_AUTHORIZATION: "" }]) {
    const deps = makeDeps(env, [ok(GOOD_OR)]);
    const { events, error } = await run(deps);
    assert.equal(error, null);
    assert.deepEqual(deps.calls.map((c) => c.url), [model.OPENROUTER_URL]);
    assert.equal(events[events.length - 1].provider, "openrouter");
  }
});

test("a missing GAETWAY_AUTHORIZATION with no OpenRouter key is gaetway_not_configured, with no call at all", async () => {
  for (const env of [{}, { GAETWAY_AUTHORIZATION: "", OPENROUTER_API_KEY: "" }]) {
    const deps = makeDeps(env, []);
    const { events, error } = await run(deps);
    assert.deepEqual(events, []);
    assertModelError(error, "gaetway_not_configured");
    assert.match(error.next_step, /GAETWAY_AUTHORIZATION/);
    assert.equal(deps.calls.length, 0);
  }
});

test("a retry is needed and OPENROUTER_API_KEY is missing: backup_not_configured, naming the Gaetway failure", async () => {
  const env = { GAETWAY_AUTHORIZATION: GK };
  for (const route of [() => { throw new Error("down"); }, () => respond(503, "x")]) {
    const deps = makeDeps(env, [route]);
    const { error } = await run(deps);
    assertModelError(error, "backup_not_configured");
    assert.match(error.next_step, /OPENROUTER_API_KEY/);
    assert.equal(deps.calls.length, 1);
  }
});

test("the first-token wait with no backup key is backup_not_configured too", async () => {
  const deps = makeDeps({ GAETWAY_AUTHORIZATION: GK }, [() => stalled("")]);
  const pending = run(deps);
  await fire(deps, 0);
  assertModelError((await pending).error, "backup_not_configured");
});

test("both providers failing is upstream_failed with both statuses, once each, and no key", async () => {
  const deps = makeDeps(BOTH, [() => respond(503, "down " + GK), () => respond(500, "down " + OK)]);
  const { events, error } = await run(deps);
  assert.deepEqual(events, []);
  assertModelError(error, "upstream_failed");
  assert.match(error.message, /503/);
  assert.match(error.message, /500/);
  assert.match(error.message, /gaetway/i);
  assert.match(error.message, /openrouter/i);
  assert.equal(deps.calls.length, 2);
});

test("upstream_failed says what each side did when there is no status: a connection error, a timeout, not configured", async () => {
  let deps = makeDeps(BOTH, [() => { throw new Error("x " + GK); }, () => { throw new Error("y " + OK); }]);
  let { error } = await run(deps);
  assertModelError(error, "upstream_failed");
  assert.match(error.message, /connection/i);

  deps = makeDeps(BOTH, [() => stalled(""), () => stalled("")]);
  const pending = run(deps);
  await fire(deps, 0);
  await fire(deps, 1);
  error = (await pending).error;
  assertModelError(error, "upstream_failed");
  assert.match(error.message, /first token|timed out|no reply/i);

  deps = makeDeps({ OPENROUTER_API_KEY: OK }, [() => respond(401, "no")]);
  error = (await run(deps)).error;
  assertModelError(error, "upstream_failed");
  assert.match(error.message, /not configured/i);
  assert.match(error.message, /401/);
});

test("unparseable SSE is bad_stream, and is not retried", async () => {
  const deps = makeDeps(BOTH, [ok("data: {this is not json\n\n"), ok(GOOD_OR)]);
  const { events, error } = await run(deps);
  assert.deepEqual(events, []);
  assertModelError(error, "bad_stream");
  assert.equal(deps.calls.length, 1);
});

test("an error object inside the stream, and a stream that ends with nothing, are bad_stream", async () => {
  for (const body of [chunk({}).replace("choices", "nope") + DONE, "", DONE, 'data: {"error":{"message":"overloaded","code":529}}\n\n']) {
    const deps = makeDeps(BOTH, [ok(body)]);
    const { events, error } = await run(deps);
    assert.deepEqual(events, [], JSON.stringify(body));
    assertModelError(error, "bad_stream");
  }
});

test("a bad call is an Error, not a canned reply", async () => {
  for (const arg of [undefined, null, {}, { messages: [] }, { messages: "hi" }]) {
    const { events, error } = await collect(model.stream(arg, makeDeps(BOTH, [])));
    assert.deepEqual(events, []);
    assert.ok(error instanceof Error && error.message.length > 10);
  }
  const { error } = await collect(model.stream({ messages: MESSAGES }, { env: BOTH }));
  assert.ok(error instanceof Error && /deps/.test(error.message));
});

test("no key appears in any error, any yielded event, or any thrown message, on any path", async () => {
  const paths = [
    [BOTH, [() => respond(401, GK)]],
    [BOTH, [() => { throw new Error(GK); }, () => { throw new Error(OK); }]],
    [BOTH, [() => respond(503, GK), () => respond(500, OK)]],
    [BOTH, [ok(GOOD)]],
    [BOTH, [ok("data: " + GK + "\n\n")]],
    [{ GAETWAY_AUTHORIZATION: GK }, [() => respond(503, GK)]],
    [{ OPENROUTER_API_KEY: OK }, [() => respond(500, OK)]],
    [BOTH, [ok(sse(chunk({ content: "Hi" }, { finish_reason: GK }), DONE))]],
    [BOTH, [ok(sse(chunk({ reasoning_content: "hmm" }, { finish_reason: GK }), DONE)), ok(sse(chunk({ reasoning_content: "hm" }, { finish_reason: OK }), DONE))]],
    [{ GAETWAY_AUTHORIZATION: GK }, [ok(sse(chunk({ reasoning_content: "hmm" }, { finish_reason: GK }), DONE))]]
  ];
  for (const [env, routes] of paths) {
    const { events, error } = await run(makeDeps(env, routes));
    assertNoKeys(events);
    if (error) assertNoKeys({ name: error.name, message: error.message, next_step: error.next_step, stack: String(error.stack).split("\n")[0] });
  }
});

/* ---------- the recorded fixture ---------- */

test("the recorded Gaetway stream: thinking, non-empty text, done naming the Gaetway", { skip: !fs.existsSync(FIXTURE) }, async () => {
  const raw = fs.readFileSync(FIXTURE, "utf8");
  const deps = makeDeps(BOTH, [ok(raw)]);
  const { events, error } = await run(deps);
  assert.equal(error, null);
  assert.ok(events.some((e) => e.kind === "thinking"), "no thinking event");
  assert.ok(joined(events, "text").trim().length > 0, "no text");
  const done = events[events.length - 1];
  assert.equal(done.kind, "done");
  assert.equal(done.provider, "gaetway");
  assert.equal(done.finish, "stop");
  assert.equal(events.filter((e) => e.kind === "done").length, 1);
  assert.equal(deps.calls.length, 1, "a reply with text is not retried");
});

/* ---------- a reply that is only thinking ---------- */

/* How many thinking events a recorded stream holds: one per non-empty reasoning delta. */
function thinkingDeltas(raw) {
  return raw.split("\n").filter((l) => l.startsWith("data: {")).reduce((n, l) => {
    const d = JSON.parse(l.slice(6)).choices[0].delta || {};
    return n + ((d.reasoning_content || d.reasoning) ? 1 : 0);
  }, 0);
}
const THINKING_ONLY_OR = sse(chunk({ reasoning: "Let me see. " }), chunk({ reasoning: "Hmm." }, { finish_reason: "length" }), DONE);

test("the real length-empty Gaetway reply falls back to OpenRouter: its thinking, one backup line, OpenRouter's text, one done from openrouter", async () => {
  const deps = makeDeps(BOTH, [ok(LENGTH_EMPTY), ok(GOOD_OR)]);
  const { events, error } = await run(deps);
  assert.equal(error, null);
  assert.deepEqual(deps.calls.map((c) => c.url), [model.GAETWAY_URL, model.OPENROUTER_URL]);
  assert.deepEqual(deps.calls[1].body, model.requestBody("openrouter", MESSAGES));

  const n = thinkingDeltas(LENGTH_EMPTY);
  assert.ok(n > 300, "the fixture is the long thinking-only reply: " + n);
  assert.deepEqual(kinds(events), [...Array(n + 1).fill("thinking"), "text", "done"]);
  assert.match(events[n].text, /backup model/i, "the line before the backup's reply says why the wait goes on");
  assert.equal(events.filter((e) => /backup model/i.test(e.text || "")).length, 1);
  assert.equal(joined(events, "text"), "From the backup.");
  assert.deepEqual(events[events.length - 1], { kind: "done", provider: "openrouter", model: model.OPENROUTER_MODEL, finish: "stop" });
  assert.ok(!events.some((e) => e.kind === "done" && e.provider === "gaetway"), "the Gaetway's done never appears");
  assertNoKeys(events);
});

test("the length-empty Gaetway reply with no OpenRouter key: no_reply naming length, with a next step, after the thinking", async () => {
  const deps = makeDeps({ GAETWAY_AUTHORIZATION: GK }, [ok(LENGTH_EMPTY)]);
  const { events, error } = await run(deps);
  assertModelError(error, "no_reply");
  assert.match(error.message, /length/);
  assert.match(error.message, /gaetway/i);
  assert.ok(error.next_step.trim().length > 0);
  assert.equal(events.length, thinkingDeltas(LENGTH_EMPTY));
  assert.ok(events.every((e) => e.kind === "thinking"), "no text and no done");
  assert.equal(deps.calls.length, 1);
});

test("OpenRouter also thinking-only: no_reply, naming both, after one call each and no done", async () => {
  const deps = makeDeps(BOTH, [ok(LENGTH_EMPTY), ok(THINKING_ONLY_OR)]);
  const { events, error } = await run(deps);
  assertModelError(error, "no_reply");
  assert.match(error.message, /gaetway/i);
  assert.match(error.message, /openrouter/i);
  assert.match(error.message, /length/);
  assert.equal(deps.calls.length, 2);
  assert.ok(!events.some((e) => e.kind === "text" || e.kind === "done"));
});

test("OpenRouter alone (no Gaetway key) thinking-only: no_reply too", async () => {
  const deps = makeDeps({ OPENROUTER_API_KEY: OK }, [ok(THINKING_ONLY_OR)]);
  const { events, error } = await run(deps);
  assertModelError(error, "no_reply");
  assert.match(error.message, /openrouter/i);
  assert.deepEqual(kinds(events), ["thinking", "thinking"], "no backup line: there was no fallback");
});

test("a thinking-only Gaetway reply whatever the finish reason (stop, or none at all) falls back too", async () => {
  for (const tail of [chunk({}, { finish_reason: "stop" }) + DONE, DONE]) {
    const deps = makeDeps(BOTH, [ok(chunk({ reasoning_content: "Thinking it over." }) + tail), ok(GOOD_OR)]);
    const { events, error } = await run(deps);
    assert.equal(error, null);
    assert.equal(deps.calls.length, 2);
    assert.equal(joined(events, "text"), "From the backup.");
    assert.equal(events[events.length - 1].provider, "openrouter");
  }
});

test("a thinking-only Gaetway reply, then OpenRouter fails: upstream_failed naming what the Gaetway did and OpenRouter's status", async () => {
  const deps = makeDeps(BOTH, [ok(LENGTH_EMPTY), () => respond(503, "down " + OK)]);
  const { events, error } = await run(deps);
  assertModelError(error, "upstream_failed");
  assert.match(error.message, /no reply/i);
  assert.match(error.message, /length/);
  assert.match(error.message, /503/);
  assert.equal(deps.calls.length, 2);
  assert.ok(!events.some((e) => e.kind === "text" || e.kind === "done"));
});

test("done carries the finish reason: null when the stream gave none, and an unexpected value never as given", async () => {
  let { events } = await run(makeDeps(BOTH, [ok(chunk({ content: "Hi" }) + DONE)]));
  assert.deepEqual(events[events.length - 1], { kind: "done", provider: "gaetway", model: model.GAETWAY_MODEL, finish: null });
  ({ events } = await run(makeDeps(BOTH, [ok(chunk({ content: "Hi" }, { finish_reason: "length" }) + DONE)])));
  assert.equal(events[events.length - 1].finish, "length");
  ({ events } = await run(makeDeps(BOTH, [ok(chunk({ content: "Hi" }, { finish_reason: "Stop: " + GK }) + DONE)])));
  assert.equal(events[events.length - 1].finish, "other");
});

/* ---------- scripts/model_request.js ---------- */

const SCRIPT = path.join(ROOT, "scripts", "model_request.js");
const requestFor = (args, tz) => JSON.parse(execFileSync(process.execPath, [SCRIPT, ...args], {
  cwd: ROOT, encoding: "utf8", env: { ...process.env, TZ: tz || "UTC", GAETWAY_AUTHORIZATION: "", OPENROUTER_API_KEY: "" }
}));

test("model_request.js gaetway prints only the request body: model, messages, stream true, max_tokens, and the sheet inside", () => {
  const body = requestFor(["gaetway"]);
  assert.deepEqual(Object.keys(body).sort(), ["max_tokens", "messages", "model", "reasoning", "stream"]);
  assert.deepEqual(body.reasoning, { enabled: false });
  assert.equal(body.stream, true);
  assert.equal(body.model, model.GAETWAY_MODEL);
  assert.equal(body.max_tokens, model.MAX_TOKENS);
  assert.deepEqual(body.messages.map((m) => m.role), ["system", "user", "user"]);
  const sheet = body.messages[1].content;
  assert.match(sheet, /Facts about Rick, as of Sat, Dec 5, 3:00 PM\./);
  ["PAST EVENTS", "SUGGESTED THIS WEEK", "SIGNED UP", "FRIENDS", "PROGRESS"].forEach((h) => assert.ok(sheet.includes(h), h));
  assert.equal(body.messages[2].content, "What's coming up for me this week?");
});

test("model_request.js openrouter uses the OpenRouter model, and a question can be passed", () => {
  const body = requestFor(["openrouter", "Who should I say hi to?"]);
  assert.equal(body.model, model.OPENROUTER_MODEL);
  assert.deepEqual(body.reasoning, { enabled: false });
  assert.equal(body.stream, true);
  assert.equal(body.messages[body.messages.length - 1].content, "Who should I say hi to?");
});

test("model_request.js gives the same sheet in any machine time zone: it pins New York time itself", () => {
  const utc = requestFor(["gaetway"], "UTC");
  const tokyo = requestFor(["gaetway"], "Asia/Tokyo");
  assert.deepEqual(tokyo, utc);
  assert.match(utc.messages[1].content, /Thu, Dec 3, 7:00 PM/);
});

test("model_request.js with no or an unknown provider fails loudly, and reads no key and makes no network call", () => {
  assert.throws(() => execFileSync(process.execPath, [SCRIPT], { cwd: ROOT, stdio: "pipe" }), /gaetway|openrouter/);
  assert.throws(() => execFileSync(process.execPath, [SCRIPT, "nobody"], { cwd: ROOT, stdio: "pipe" }), /gaetway|openrouter/);
  const src = fs.readFileSync(SCRIPT, "utf8");
  assert.ok(!/fetch\s*\(|require\(["'](node:)?(https?|net)["']\)/.test(src), "the script must not touch the network");
  assert.ok(!/process\.env\.(?!TZ\b)/.test(src), "the script must not read any env value but TZ");
});
