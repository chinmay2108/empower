/* model-adapter.test.js: the one streaming model call the Nova harness makes
   (supabase/functions/nova/model-adapter.js) and the script that prints the
   request body for recording fixtures (scripts/model_request.js).

   stream({ messages }, deps) is an async generator, deps = { env, fetch,
   setTimeout, clearTimeout }. Here fetch is a stub that serves small inline
   SSE strings, and setTimeout is a fake the test fires by hand, so the
   20-second first-token wait costs nothing. No network, no real keys: fake
   keys are built at runtime from parts. Two real recorded streams are
   replayed as Qwen Cloud's response: a good reply (tests/fixtures/model-stream-qwen.txt) and one that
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
const FIXTURE = path.join(__dirname, "fixtures", "model-stream-qwen.txt");
const LENGTH_EMPTY = fs.readFileSync(path.join(__dirname, "fixtures", "model-stream-gaetway-length-empty.txt"), "utf8");

// Fake key values, built at runtime so no key-shaped literal sits in this file.
const GK = "qw" + "en-" + "k".repeat(30);
const OK = "sk" + "-or-v1-" + "o".repeat(40);
const KEYS = [GK, OK];
const BOTH = { QWEN_API_KEY: GK, OPENROUTER_API_KEY: OK };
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
  assert.equal(model.QWEN_URL, "https://token-plan.maas.qwencloudapi.com/compatible-mode/v1/chat/completions");
  assert.equal(model.QWEN_MODEL, "qwen4-max");
  assert.equal(model.OPENROUTER_URL, "https://openrouter.ai/api/v1/chat/completions");
  assert.equal(typeof model.OPENROUTER_MODEL, "string");
  assert.ok(model.OPENROUTER_MODEL.length > 0 && model.OPENROUTER_MODEL !== model.QWEN_MODEL);
  assert.ok(model.MAX_TOKENS >= 1500);
  assert.equal(model.FIRST_TOKEN_MS, 20000);
  assert.equal(model.GAETWAY_URL, undefined, "the Gaetway is gone");
});

test("the qwen body turns thinking off with enable_thinking and has no reasoning field; the openrouter body has reasoning { enabled: false } and no enable_thinking", () => {
  const q = model.requestBody("qwen", MESSAGES);
  assert.equal(q.enable_thinking, false);
  assert.ok(!("reasoning" in q), "qwen must not get reasoning");
  const o = model.requestBody("openrouter", MESSAGES);
  assert.deepEqual(o.reasoning, { enabled: false });
  assert.ok(!("enable_thinking" in o), "openrouter must not get enable_thinking");
});

test("requestBody: the model of the provider, the messages, stream true, max_tokens", () => {
  assert.deepEqual(model.requestBody("qwen", MESSAGES), { model: "qwen4-max", messages: MESSAGES, stream: true, max_tokens: model.MAX_TOKENS, enable_thinking: false });
  assert.deepEqual(model.requestBody("openrouter", MESSAGES), { model: model.OPENROUTER_MODEL, messages: MESSAGES, stream: true, max_tokens: model.MAX_TOKENS, reasoning: { enabled: false } });
  assert.throws(() => model.requestBody("gaetway", MESSAGES), /provider/);
  assert.throws(() => model.requestBody("nobody", MESSAGES), /provider/);
});

test("the Qwen call: POST to the Token Plan url with the bearer key, model qwen4-max, enable_thinking false, no reasoning, and no Gaetway header", async () => {
  const deps = makeDeps(BOTH, [ok()]);
  await run(deps);
  assert.equal(deps.calls.length, 1);
  const { url, init, body } = deps.calls[0];
  assert.equal(url, "https://token-plan.maas.qwencloudapi.com/compatible-mode/v1/chat/completions");
  assert.equal(init.method, "POST");
  assert.equal(init.headers.Authorization, "Bearer " + GK);
  assert.equal(init.headers["X-Gaetway-Agent"], undefined);
  assert.equal(init.headers["Content-Type"], "application/json");
  assert.equal(body.model, "qwen4-max");
  assert.equal(body.enable_thinking, false);
  assert.ok(!("reasoning" in body));
  assert.deepEqual(body, model.requestBody("qwen", MESSAGES));
});

/* ---------- streaming ---------- */

test("streams thinking from reasoning_content and text from content, then done naming qwen", async () => {
  const deps = makeDeps(BOTH, [ok()]);
  const { events, error } = await run(deps);
  assert.equal(error, null);
  assert.deepEqual(events, [
    { kind: "thinking", text: "Looking at " }, { kind: "thinking", text: "your week. " },
    { kind: "text", text: "You have " }, { kind: "text", text: "game night." },
    { kind: "done", provider: "qwen", model: model.QWEN_MODEL, finish: "stop" }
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

test("a thrown Qwen fetch retries once on OpenRouter, with the OpenRouter key and model, and done names openrouter and why", async () => {
  const deps = makeDeps(BOTH, [() => { throw new Error("connect ECONNREFUSED " + GK); }, ok(GOOD_OR)]);
  const { events, error } = await run(deps);
  assert.equal(error, null);
  assert.deepEqual(deps.calls.map((c) => c.url), [model.QWEN_URL, model.OPENROUTER_URL]);
  assert.equal(deps.calls[1].init.headers.Authorization, "Bearer " + OK);
  assert.deepEqual(deps.calls[1].body, model.requestBody("openrouter", MESSAGES));
  assert.ok(!("enable_thinking" in deps.calls[1].body));
  assert.deepEqual(events, [{ kind: "text", text: "From the backup." },
    { kind: "done", provider: "openrouter", model: model.OPENROUTER_MODEL, finish: "stop", primary_failed: "connection error" }]);
  assertNoKeys(events);
});

test("any non-2xx or 5xx from Qwen before a delta (400, 401, 403, 429, 5xx) goes to OpenRouter, and done says which status", async () => {
  for (const status of [400, 401, 403, 429, 500, 502, 503, 504]) {
    const deps = makeDeps(BOTH, [() => respond(status, "server text " + GK), ok(GOOD_OR)]);
    const { events, error } = await run(deps);
    assert.equal(error, null, String(status));
    assert.equal(deps.calls.length, 2, String(status));
    assert.equal(joined(events, "text"), "From the backup.", String(status));
    assert.equal(events.filter((e) => e.kind === "done").length, 1, String(status));
    const done = events[events.length - 1];
    assert.equal(done.provider, "openrouter");
    assert.equal(done.primary_failed, "status " + status);
    assertNoKeys(events, String(status));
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
    const done = events[events.length - 1];
    assert.equal(done.provider, "openrouter");
    assert.equal(done.primary_failed, "no first token within 20 s");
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

test("a missing QWEN_API_KEY makes no Qwen call and goes straight to OpenRouter when that is set, with no primary_failed", async () => {
  for (const env of [{ OPENROUTER_API_KEY: OK }, { OPENROUTER_API_KEY: OK, QWEN_API_KEY: "" }]) {
    const deps = makeDeps(env, [ok(GOOD_OR)]);
    const { events, error } = await run(deps);
    assert.equal(error, null);
    assert.deepEqual(deps.calls.map((c) => c.url), [model.OPENROUTER_URL]);
    const done = events[events.length - 1];
    assert.equal(done.provider, "openrouter");
    assert.ok(!("primary_failed" in done), "qwen did not fail; it was never asked");
  }
});

test("neither key is qwen_not_configured, with no call at all", async () => {
  for (const env of [{}, { QWEN_API_KEY: "", OPENROUTER_API_KEY: "" }]) {
    const deps = makeDeps(env, []);
    const { events, error } = await run(deps);
    assert.deepEqual(events, []);
    assertModelError(error, "qwen_not_configured");
    assert.match(error.next_step, /QWEN_API_KEY/);
    assert.equal(deps.calls.length, 0);
  }
});

test("Qwen failed and OPENROUTER_API_KEY is missing: backup_not_configured, whose message names what Qwen did", async () => {
  const env = { QWEN_API_KEY: GK };
  for (const [route, what] of [[() => { throw new Error("down"); }, /connection error/], [() => respond(503, "x"), /status 503/],
    [() => respond(400, "x"), /status 400/], [() => respond(401, "x"), /status 401/], [() => respond(403, "x"), /status 403/], [() => respond(429, "x"), /status 429/]]) {
    const deps = makeDeps(env, [route]);
    const { error } = await run(deps);
    assertModelError(error, "backup_not_configured");
    assert.match(error.message, what);
    assert.match(error.message, /Qwen Cloud/);
    assert.match(error.next_step, /OPENROUTER_API_KEY/);
    assert.equal(deps.calls.length, 1);
  }
});

test("the first-token wait with no backup key is backup_not_configured too", async () => {
  const deps = makeDeps({ QWEN_API_KEY: GK }, [() => stalled("")]);
  const pending = run(deps);
  await fire(deps, 0);
  const { error } = await pending;
  assertModelError(error, "backup_not_configured");
  assert.match(error.message, /no first token/);
});

test("both providers failing is upstream_failed with both statuses, once each, and no key", async () => {
  const deps = makeDeps(BOTH, [() => respond(503, "down " + GK), () => respond(500, "down " + OK)]);
  const { events, error } = await run(deps);
  assert.deepEqual(events, []);
  assertModelError(error, "upstream_failed");
  assert.match(error.message, /503/);
  assert.match(error.message, /500/);
  assert.match(error.message, /qwen/i);
  assert.match(error.message, /openrouter/i);
  assert.ok(!/gaetway/i.test(error.message));
  assert.equal(deps.calls.length, 2);
});

test("upstream_failed says what each side did when there is no status: a connection error, a timeout, a 401", async () => {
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

  deps = makeDeps(BOTH, [() => respond(429, "slow down"), () => respond(401, "no")]);
  error = (await run(deps)).error;
  assertModelError(error, "upstream_failed");
  assert.match(error.message, /429/);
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
    [{ QWEN_API_KEY: GK }, [() => respond(503, GK)]],
    [{ OPENROUTER_API_KEY: OK }, [() => respond(500, OK)]],
    [BOTH, [ok(sse(chunk({ content: "Hi" }, { finish_reason: GK }), DONE))]],
    [BOTH, [ok(sse(chunk({ reasoning_content: "hmm" }, { finish_reason: GK }), DONE)), ok(sse(chunk({ reasoning_content: "hm" }, { finish_reason: OK }), DONE))]],
    [{ QWEN_API_KEY: GK }, [ok(sse(chunk({ reasoning_content: "hmm" }, { finish_reason: GK }), DONE))]]
  ];
  for (const [env, routes] of paths) {
    const { events, error } = await run(makeDeps(env, routes));
    assertNoKeys(events);
    if (error) assertNoKeys({ name: error.name, message: error.message, next_step: error.next_step, stack: String(error.stack).split("\n")[0] });
  }
});

/* ---------- the recorded fixture ---------- */

test("the real qwen4-max stream: text equals the fixture's content, no thinking, one done from qwen without primary_failed, the usage chunk with no choices is harmless", async () => {
  const raw = fs.readFileSync(FIXTURE, "utf8");
  const lines = raw.split("\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6)));
  const expected = lines.map((o) => (o.choices[0] && o.choices[0].delta && o.choices[0].delta.content) || "").join("");
  assert.ok(expected.trim().length > 0, "the fixture has text");
  assert.ok(lines.some((o) => Array.isArray(o.choices) && o.choices.length === 0 && o.usage), "the fixture ends with a usage chunk with choices: []");
  const deps = makeDeps(BOTH, [ok(raw)]);
  const { events, error } = await run(deps);
  assert.equal(error, null);
  assert.equal(joined(events, "text"), expected);
  assert.ok(!events.some((e) => e.kind === "thinking"), "enable_thinking false: no thinking in the real stream");
  assert.equal(events.filter((e) => e.kind === "done").length, 1);
  assert.deepEqual(events[events.length - 1], { kind: "done", provider: "qwen", model: "qwen4-max", finish: "stop" });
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

test("the real length-empty reply as Qwen's falls back to OpenRouter: its thinking, one backup line, OpenRouter's text, one done from openrouter", async () => {
  const deps = makeDeps(BOTH, [ok(LENGTH_EMPTY), ok(GOOD_OR)]);
  const { events, error } = await run(deps);
  assert.equal(error, null);
  assert.deepEqual(deps.calls.map((c) => c.url), [model.QWEN_URL, model.OPENROUTER_URL]);
  assert.deepEqual(deps.calls[1].body, model.requestBody("openrouter", MESSAGES));

  const n = thinkingDeltas(LENGTH_EMPTY);
  assert.ok(n > 300, "the fixture is the long thinking-only reply: " + n);
  assert.deepEqual(kinds(events), [...Array(n + 1).fill("thinking"), "text", "done"]);
  assert.match(events[n].text, /backup model/i, "the line before the backup's reply says why the wait goes on");
  assert.equal(events.filter((e) => /backup model/i.test(e.text || "")).length, 1);
  assert.equal(joined(events, "text"), "From the backup.");
  const done = events[events.length - 1];
  assert.deepEqual({ ...done, primary_failed: undefined }, { kind: "done", provider: "openrouter", model: model.OPENROUTER_MODEL, finish: "stop", primary_failed: undefined });
  assert.match(done.primary_failed, /thought/);
  assert.match(done.primary_failed, /length/);
  assert.ok(!events.some((e) => e.kind === "done" && e.provider === "qwen"), "Qwen's done never appears");
  assertNoKeys(events);
});

test("the length-empty reply as Qwen's with no OpenRouter key: no_reply naming length, with a next step, after the thinking", async () => {
  const deps = makeDeps({ QWEN_API_KEY: GK }, [ok(LENGTH_EMPTY)]);
  const { events, error } = await run(deps);
  assertModelError(error, "no_reply");
  assert.match(error.message, /length/);
  assert.match(error.message, /Qwen Cloud/);
  assert.ok(!/gaetway/i.test(error.message));
  assert.ok(error.next_step.trim().length > 0);
  assert.equal(events.length, thinkingDeltas(LENGTH_EMPTY));
  assert.ok(events.every((e) => e.kind === "thinking"), "no text and no done");
  assert.equal(deps.calls.length, 1);
});

test("OpenRouter also thinking-only: no_reply, naming both, after one call each and no done", async () => {
  const deps = makeDeps(BOTH, [ok(LENGTH_EMPTY), ok(THINKING_ONLY_OR)]);
  const { events, error } = await run(deps);
  assertModelError(error, "no_reply");
  assert.match(error.message, /qwen/i);
  assert.match(error.message, /openrouter/i);
  assert.match(error.message, /length/);
  assert.equal(deps.calls.length, 2);
  assert.ok(!events.some((e) => e.kind === "text" || e.kind === "done"));
});

test("OpenRouter alone (no Qwen key) thinking-only: no_reply too", async () => {
  const deps = makeDeps({ OPENROUTER_API_KEY: OK }, [ok(THINKING_ONLY_OR)]);
  const { events, error } = await run(deps);
  assertModelError(error, "no_reply");
  assert.match(error.message, /openrouter/i);
  assert.deepEqual(kinds(events), ["thinking", "thinking"], "no backup line: there was no fallback");
});

test("a thinking-only Qwen reply whatever the finish reason (stop, or none at all) falls back too", async () => {
  for (const tail of [chunk({}, { finish_reason: "stop" }) + DONE, DONE]) {
    const deps = makeDeps(BOTH, [ok(chunk({ reasoning_content: "Thinking it over." }) + tail), ok(GOOD_OR)]);
    const { events, error } = await run(deps);
    assert.equal(error, null);
    assert.equal(deps.calls.length, 2);
    assert.equal(joined(events, "text"), "From the backup.");
    assert.equal(events[events.length - 1].provider, "openrouter");
    assert.match(events[events.length - 1].primary_failed, /thought/);
  }
});

test("a thinking-only Qwen reply, then OpenRouter fails: upstream_failed naming what Qwen did and OpenRouter's status", async () => {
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
  assert.deepEqual(events[events.length - 1], { kind: "done", provider: "qwen", model: "qwen4-max", finish: null });
  ({ events } = await run(makeDeps(BOTH, [ok(chunk({ content: "Hi" }, { finish_reason: "length" }) + DONE)])));
  assert.equal(events[events.length - 1].finish, "length");
  ({ events } = await run(makeDeps(BOTH, [ok(chunk({ content: "Hi" }, { finish_reason: "Stop: " + GK }) + DONE)])));
  assert.equal(events[events.length - 1].finish, "other");
});

/* ---------- scripts/model_request.js ---------- */

const SCRIPT = path.join(ROOT, "scripts", "model_request.js");
const requestFor = (args, tz) => JSON.parse(execFileSync(process.execPath, [SCRIPT, ...args], {
  cwd: ROOT, encoding: "utf8", env: { ...process.env, TZ: tz || "UTC", QWEN_API_KEY: "", OPENROUTER_API_KEY: "" }
}));

test("model_request.js qwen prints only the request body: model, messages, stream true, max_tokens, enable_thinking false, and the sheet inside", () => {
  const body = requestFor(["qwen"]);
  assert.deepEqual(Object.keys(body).sort(), ["enable_thinking", "max_tokens", "messages", "model", "stream"]);
  assert.equal(body.enable_thinking, false);
  assert.equal(body.stream, true);
  assert.equal(body.model, "qwen4-max");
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
  const utc = requestFor(["qwen"], "UTC");
  const tokyo = requestFor(["qwen"], "Asia/Tokyo");
  assert.deepEqual(tokyo, utc);
  assert.match(utc.messages[1].content, /Thu, Dec 3, 7:00 PM/);
});

test("model_request.js with no or an unknown provider fails loudly, and reads no key and makes no network call", () => {
  assert.throws(() => execFileSync(process.execPath, [SCRIPT], { cwd: ROOT, stdio: "pipe" }), /qwen|openrouter/);
  assert.throws(() => execFileSync(process.execPath, [SCRIPT, "nobody"], { cwd: ROOT, stdio: "pipe" }), /qwen|openrouter/);
  const src = fs.readFileSync(SCRIPT, "utf8");
  assert.ok(!/fetch\s*\(|require\(["'](node:)?(https?|net)["']\)/.test(src), "the script must not touch the network");
  assert.ok(!/process\.env\.(?!TZ\b)/.test(src), "the script must not read any env value but TZ");
});
