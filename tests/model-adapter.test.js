/* model-adapter.test.js: the one streaming model call the Nova harness makes
   (supabase/functions/nova/model-adapter.js) and the script that prints the
   request body for recording fixtures (scripts/model_request.js).

   stream({ messages }, deps) is an async generator, deps = { env, fetch,
   setTimeout, clearTimeout }. Here fetch is a stub that serves small inline
   SSE strings, and setTimeout is a fake the test fires by hand, so the
   20-second first-token wait costs nothing. No network, no real keys: fake
   keys are built at runtime from parts. Two real recorded streams are
   replayed as the primary's response: a good reply (tests/fixtures/model-stream-deepseek.txt) and one that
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
const FIXTURE = path.join(__dirname, "fixtures", "model-stream-deepseek.txt");
const LENGTH_EMPTY = fs.readFileSync(path.join(__dirname, "fixtures", "model-stream-gaetway-length-empty.txt"), "utf8");

// Fake key values, built at runtime so no key-shaped literal sits in this file.
const OK = "sk" + "-or-v1-" + "o".repeat(40);
const KEYS = [OK];
const BOTH = { OPENROUTER_API_KEY: OK };
const DEEPSEEK = "deepseek/deepseek-v4-flash";
const QWEN = "qwen/qwen4-max";
/* Both providers share one url and one key, so a call is told apart by its model. */
const models = (deps) => deps.calls.map((c) => c.body.model);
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

test("the constants: one endpoint, the Qwen 4 primary and the DeepSeek backup, a token budget big enough for reasoning, 20 s first-token wait", () => {
  assert.equal(model.OPENROUTER_URL, "https://openrouter.ai/api/v1/chat/completions");
  assert.equal(model.DEEPSEEK_MODEL, DEEPSEEK);
  assert.equal(model.QWEN_MODEL, QWEN);
  assert.ok(model.MAX_TOKENS >= 1500);
  assert.equal(model.FIRST_TOKEN_MS, 20000);
  assert.equal(model.QWEN_URL, undefined, "Qwen Cloud is gone");
  assert.equal(model.GAETWAY_URL, undefined, "the Gaetway is gone");
});

test("both bodies carry reasoning { enabled: false } and no enable_thinking", () => {
  for (const provider of ["qwen", "deepseek"]) {
    const b = model.requestBody(provider, MESSAGES);
    assert.deepEqual(b.reasoning, { enabled: false }, provider);
    assert.ok(!("enable_thinking" in b), provider);
  }
});

test("both model requests send temperature 0.7 for conversational coaching", () => {
  for (const provider of ["qwen", "deepseek"]) assert.equal(model.requestBody(provider, MESSAGES).temperature, 0.7, provider);
});

test("requestBody: the model of the provider, the messages, stream true, max_tokens, temperature", () => {
  assert.deepEqual(model.requestBody("deepseek", MESSAGES), { model: DEEPSEEK, messages: MESSAGES, stream: true, max_tokens: model.MAX_TOKENS, temperature: 0.7, reasoning: { enabled: false } });
  assert.deepEqual(model.requestBody("qwen", MESSAGES), { model: QWEN, messages: MESSAGES, stream: true, max_tokens: model.MAX_TOKENS, temperature: 0.7, reasoning: { enabled: false } });
  assert.throws(() => model.requestBody("openrouter", MESSAGES), /provider/);
  assert.throws(() => model.requestBody("gaetway", MESSAGES), /provider/);
});

test("the primary call: POST to OpenRouter with the bearer key and model qwen/qwen4-max, no Gaetway header", async () => {
  const deps = makeDeps(BOTH, [ok()]);
  await run(deps);
  assert.equal(deps.calls.length, 1);
  const { url, init, body } = deps.calls[0];
  assert.equal(url, "https://openrouter.ai/api/v1/chat/completions");
  assert.equal(init.method, "POST");
  assert.equal(init.headers.Authorization, "Bearer " + OK);
  assert.equal(init.headers["X-Gaetway-Agent"], undefined);
  assert.equal(init.headers["Content-Type"], "application/json");
  assert.equal(body.model, QWEN);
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
    { kind: "done", provider: "qwen", model: QWEN, finish: "stop" }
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

test("a thrown primary fetch retries once on the backup model, with the OpenRouter key and model, and done names deepseek and why", async () => {
  const deps = makeDeps(BOTH, [() => { throw new Error("connect ECONNREFUSED " + OK); }, ok(GOOD_OR)]);
  const { events, error } = await run(deps);
  assert.equal(error, null);
  assert.deepEqual(models(deps), [QWEN, DEEPSEEK]);
  assert.equal(deps.calls[1].init.headers.Authorization, "Bearer " + OK);
  assert.deepEqual(deps.calls[1].body, model.requestBody("deepseek", MESSAGES));
    assert.deepEqual(events, [{ kind: "text", text: "From the backup." },
    { kind: "done", provider: "deepseek", model: DEEPSEEK, finish: "stop", primary_failed: "connection error" }]);
  assertNoKeys(events);
});

test("any non-2xx or 5xx from the primary before a delta (400, 401, 403, 429, 5xx) goes to DeepSeek, and done says which status", async () => {
  for (const status of [400, 401, 403, 429, 500, 502, 503, 504]) {
    const deps = makeDeps(BOTH, [() => respond(status, "server text " + OK), ok(GOOD_OR)]);
    const { events, error } = await run(deps);
    assert.equal(error, null, String(status));
    assert.equal(deps.calls.length, 2, String(status));
    assert.equal(joined(events, "text"), "From the backup.", String(status));
    assert.equal(events.filter((e) => e.kind === "done").length, 1, String(status));
    const done = events[events.length - 1];
    assert.equal(done.provider, "deepseek");
    assert.equal(done.primary_failed, "status " + status);
    assertNoKeys(events, String(status));
  }
});

test("no first delta within the first-token wait retries on DeepSeek, for a stalled stream and for a fetch that never answers", async () => {
  for (const first of [() => stalled(chunk({ role: "assistant", content: "" })), () => new Promise(() => {})]) {
    const deps = makeDeps(BOTH, [first, ok(GOOD_OR)]);
    const pending = run(deps);
    await fire(deps, 0);
    const { events, error } = await pending;
    assert.equal(error, null);
    assert.equal(deps.calls.length, 2);
    const done = events[events.length - 1];
    assert.equal(done.provider, "deepseek");
    assert.equal(done.primary_failed, "no first token within 20 s");
  }
});

test("no retry after the first delta: a stream that breaks later is an error, DeepSeek is not called", async () => {
  const deps = makeDeps(BOTH, [() => breaking(chunk({ reasoning_content: "thinking..." })), ok(GOOD_OR)]);
  const { events, error } = await run(deps);
  assert.deepEqual(events, [{ kind: "thinking", text: "thinking..." }]);
  assertModelError(error, "upstream_failed");
  assert.equal(deps.calls.length, 1);
});

test("no retry after the first delta: a stream that ends unfinished is bad_stream, DeepSeek is not called", async () => {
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

test("no OPENROUTER_API_KEY is not_configured, with no call at all", async () => {
  for (const env of [{}, { OPENROUTER_API_KEY: "" }]) {
    const deps = makeDeps(env, []);
    const { events, error } = await run(deps);
    assert.deepEqual(events, []);
    assertModelError(error, "not_configured");
    assert.match(error.next_step, /OPENROUTER_API_KEY/);
    assert.equal(deps.calls.length, 0);
  }
});

test("both providers failing is upstream_failed with both statuses, once each, and no key", async () => {
  const deps = makeDeps(BOTH, [() => respond(503, "down " + OK), () => respond(500, "down " + OK)]);
  const { events, error } = await run(deps);
  assert.deepEqual(events, []);
  assertModelError(error, "upstream_failed");
  assert.match(error.message, /503/);
  assert.match(error.message, /500/);
  assert.match(error.message, /deepseek/i);
  assert.match(error.message, /qwen/i);
  assert.ok(!/gaetway|qwen cloud/i.test(error.message));
  assert.equal(deps.calls.length, 2);
});

test("upstream_failed says what each side did when there is no status: a connection error, a timeout, a 401", async () => {
  let deps = makeDeps(BOTH, [() => { throw new Error("x " + OK); }, () => { throw new Error("y " + OK); }]);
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
    [BOTH, [() => respond(401, OK)]],
    [BOTH, [() => { throw new Error(OK); }, () => { throw new Error(OK); }]],
    [BOTH, [() => respond(503, OK), () => respond(500, OK)]],
    [BOTH, [ok(GOOD)]],
    [BOTH, [ok("data: " + OK + "\n\n")]],
    [BOTH, [() => respond(500, OK), () => respond(503, OK)]],
    [BOTH, [ok(sse(chunk({ content: "Hi" }, { finish_reason: OK }), DONE))]],
    [BOTH, [ok(sse(chunk({ reasoning_content: "hmm" }, { finish_reason: OK }), DONE)), ok(sse(chunk({ reasoning_content: "hm" }, { finish_reason: OK }), DONE))]],
    [BOTH, [ok(sse(chunk({ reasoning_content: "hmm" }, { finish_reason: OK }), DONE)), ok(sse(chunk({ content: "Hi" }, { finish_reason: "stop" }), DONE))]]
  ];
  for (const [env, routes] of paths) {
    const { events, error } = await run(makeDeps(env, routes));
    assertNoKeys(events);
    if (error) assertNoKeys({ name: error.name, message: error.message, next_step: error.next_step, stack: String(error.stack).split("\n")[0] });
  }
});

/* ---------- the recorded fixture ---------- */

test("the recorded deepseek-v4-flash stream replayed as Qwen: text equals the fixture's content, no thinking, one done from qwen without primary_failed, any chunk with no choices is harmless", async () => {
  const raw = fs.readFileSync(FIXTURE, "utf8");
  const lines = raw.split("\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6)));
  const expected = lines.map((o) => (o.choices[0] && o.choices[0].delta && o.choices[0].delta.content) || "").join("");
  assert.ok(expected.trim().length > 0, "the fixture has text");
  const deps = makeDeps(BOTH, [ok(raw)]);
  const { events, error } = await run(deps);
  assert.equal(error, null);
  assert.equal(joined(events, "text"), expected);
  assert.ok(!events.some((e) => e.kind === "thinking"), "reasoning disabled: no thinking in the real stream");
  assert.equal(events.filter((e) => e.kind === "done").length, 1);
  assert.deepEqual(events[events.length - 1], { kind: "done", provider: "qwen", model: QWEN, finish: "stop" });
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

test("the real length-empty reply as the primary's falls back to the backup model: its thinking, one backup line, DeepSeek's text, one done from deepseek", async () => {
  const deps = makeDeps(BOTH, [ok(LENGTH_EMPTY), ok(GOOD_OR)]);
  const { events, error } = await run(deps);
  assert.equal(error, null);
  assert.deepEqual(models(deps), [QWEN, DEEPSEEK]);
  assert.deepEqual(deps.calls[1].body, model.requestBody("deepseek", MESSAGES));

  const n = thinkingDeltas(LENGTH_EMPTY);
  assert.ok(n > 300, "the fixture is the long thinking-only reply: " + n);
  assert.deepEqual(kinds(events), [...Array(n + 1).fill("thinking"), "text", "done"]);
  assert.match(events[n].text, /backup model/i, "the line before the backup's reply says why the wait goes on");
  assert.equal(events.filter((e) => /backup model/i.test(e.text || "")).length, 1);
  assert.equal(joined(events, "text"), "From the backup.");
  const done = events[events.length - 1];
  assert.deepEqual({ ...done, primary_failed: undefined }, { kind: "done", provider: "deepseek", model: DEEPSEEK, finish: "stop", primary_failed: undefined });
  assert.match(done.primary_failed, /thought/);
  assert.match(done.primary_failed, /length/);
  assert.ok(!events.some((e) => e.kind === "done" && e.provider === "qwen"), "the primary's done never appears");
  assertNoKeys(events);
});

test("DeepSeek also thinking-only: no_reply, naming both, after one call each and no done", async () => {
  const deps = makeDeps(BOTH, [ok(LENGTH_EMPTY), ok(THINKING_ONLY_OR)]);
  const { events, error } = await run(deps);
  assertModelError(error, "no_reply");
  assert.match(error.message, /deepseek/i);
  assert.match(error.message, /qwen/i);
  assert.match(error.message, /length/);
  assert.equal(deps.calls.length, 2);
  assert.ok(!events.some((e) => e.kind === "text" || e.kind === "done"));
});

test("a thinking-only primary reply whatever the finish reason (stop, or none at all) falls back too", async () => {
  for (const tail of [chunk({}, { finish_reason: "stop" }) + DONE, DONE]) {
    const deps = makeDeps(BOTH, [ok(chunk({ reasoning_content: "Thinking it over." }) + tail), ok(GOOD_OR)]);
    const { events, error } = await run(deps);
    assert.equal(error, null);
    assert.equal(deps.calls.length, 2);
    assert.equal(joined(events, "text"), "From the backup.");
    assert.equal(events[events.length - 1].provider, "deepseek");
    assert.match(events[events.length - 1].primary_failed, /thought/);
  }
});

test("a thinking-only primary reply, then the backup fails: upstream_failed naming what the primary did and DeepSeek's status", async () => {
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
  assert.deepEqual(events[events.length - 1], { kind: "done", provider: "qwen", model: QWEN, finish: null });
  ({ events } = await run(makeDeps(BOTH, [ok(chunk({ content: "Hi" }, { finish_reason: "length" }) + DONE)])));
  assert.equal(events[events.length - 1].finish, "length");
  ({ events } = await run(makeDeps(BOTH, [ok(chunk({ content: "Hi" }, { finish_reason: "Stop: " + OK }) + DONE)])));
  assert.equal(events[events.length - 1].finish, "other");
});

/* ---------- scripts/model_request.js ---------- */

const SCRIPT = path.join(ROOT, "scripts", "model_request.js");
const requestFor = (args, tz) => JSON.parse(execFileSync(process.execPath, [SCRIPT, ...args], {
  cwd: ROOT, encoding: "utf8", env: { ...process.env, TZ: tz || "UTC", OPENROUTER_API_KEY: "" }
}));

test("model_request.js deepseek prints only the request body: model, messages, stream true, max_tokens, temperature 0.7, reasoning off, and the sheet inside", () => {
  const body = requestFor(["deepseek"]);
  assert.deepEqual(Object.keys(body).sort(), ["max_tokens", "messages", "model", "reasoning", "stream", "temperature"]);
  assert.equal(body.temperature, 0.7);
  assert.deepEqual(body.reasoning, { enabled: false });
  assert.equal(body.stream, true);
  assert.equal(body.model, DEEPSEEK);
  assert.equal(body.max_tokens, model.MAX_TOKENS);
  assert.deepEqual(body.messages.map((m) => m.role), ["system", "user", "user"]);
  const sheet = body.messages[1].content;
  assert.match(sheet, /Facts about Rick, as of Sat, Dec 5, 3:00 PM\./);
  ["PAST EVENTS", "SUGGESTED THIS WEEK", "SIGNED UP", "FRIENDS", "PROGRESS"].forEach((h) => assert.ok(sheet.includes(h), h));
  assert.equal(body.messages[2].content, "What's coming up for me this week?");
});

test("model_request.js qwen uses the Qwen model, and a question can be passed", () => {
  const body = requestFor(["qwen", "Who should I say hi to?"]);
  assert.equal(body.model, QWEN);
  assert.deepEqual(body.reasoning, { enabled: false });
  assert.equal(body.stream, true);
  assert.equal(body.messages[body.messages.length - 1].content, "Who should I say hi to?");
});

test("model_request.js gives the same sheet in any machine time zone: it pins New York time itself", () => {
  const utc = requestFor(["deepseek"], "UTC");
  const tokyo = requestFor(["deepseek"], "Asia/Tokyo");
  assert.deepEqual(tokyo, utc);
  assert.match(utc.messages[1].content, /Thu, Dec 3, 7:00 PM/);
});

test("model_request.js with no or an unknown provider fails loudly, and reads no key and makes no network call", () => {
  assert.throws(() => execFileSync(process.execPath, [SCRIPT], { cwd: ROOT, stdio: "pipe" }), /qwen|deepseek/);
  assert.throws(() => execFileSync(process.execPath, [SCRIPT, "nobody"], { cwd: ROOT, stdio: "pipe" }), /qwen|deepseek/);
  const src = fs.readFileSync(SCRIPT, "utf8");
  assert.ok(!/fetch\s*\(|require\(["'](node:)?(https?|net)["']\)/.test(src), "the script must not touch the network");
  assert.ok(!/process\.env\.(?!TZ\b)/.test(src), "the script must not read any env value but TZ");
});

/* Background completion reuses the same providers, without SSE. */
const completed = (text) => () => Response.json({ choices: [{ message: { content: text } }] });
test("complete sends stream false, low temperature, reasoning off and its token budget", async () => {
  const deps = makeDeps(BOTH, [completed("notes"), completed("more notes")]);
  assert.deepEqual(await model.complete({ messages: MESSAGES }, deps), { text: "notes", provider: "qwen", model: QWEN });
  await model.complete({ messages: MESSAGES, maxTokens: 123 }, deps);
  assert.deepEqual(deps.calls.map(c => [c.body.stream, c.body.max_tokens, c.body.temperature, c.body.reasoning]), [
    [false, 900, 0.2, { enabled: false }], [false, 123, 0.2, { enabled: false }]
  ]);
  assert.ok(deps.timers.every(t => t.ms === 20000 && t.cleared));
});

test("complete falls back to deepseek on a qwen 500", async () => {
  const deps = makeDeps(BOTH, [() => respond(500, "private"), completed("backup notes")]);
  assert.deepEqual(await model.complete({ messages: MESSAGES }, deps), { text: "backup notes", provider: "deepseek", model: DEEPSEEK });
  assert.deepEqual(models(deps), [QWEN, DEEPSEEK]);
});

test("complete both providers failing throws upstream_failed", async () => {
  const deps = makeDeps(BOTH, [() => respond(500, "private"), () => respond(503, "private")]);
  await assert.rejects(model.complete({ messages: MESSAGES }, deps), e => { assertModelError(e, "upstream_failed"); return true; });
});

test("complete empty or whitespace text counts as a provider failure", async () => {
  for (const text of ["", "  "]) {
    const deps = makeDeps(BOTH, [completed(text), completed("backup")]);
    assert.equal((await model.complete({ messages: MESSAGES }, deps)).provider, "deepseek");
    const empty = makeDeps(BOTH, [completed(text), completed(text)]);
    await assert.rejects(model.complete({ messages: MESSAGES }, empty), { code: "upstream_failed" });
  }
});

test("complete times out fetch and JSON parsing per provider using fake timers", async () => {
  for (const route of [() => new Promise(() => {}), () => ({ ok: true, json: () => new Promise(() => {}) })]) {
    const deps = makeDeps(BOTH, [route, completed("backup")]);
    const pending = model.complete({ messages: MESSAGES }, deps);
    await fire(deps, 0);
    assert.equal((await pending).provider, "deepseek");
    assert.ok(deps.timers.every(t => t.cleared));
  }
});

const TOOL_DEFS = [{ type: "function", function: { name: "get_past_events",
  parameters: { type: "object", properties: {}, additionalProperties: false } } }];
const TOOL_STREAM = sse(
  chunk({ content: "Let me check. " }),
  chunk({ tool_calls: [{ index: 1, id: "call_b", function: { name: "get_pro", arguments: "{" } },
    { index: 0, id: "call_a", function: { name: "get_past_", arguments: '{"lim' } }] }),
  chunk({ tool_calls: [{ index: 0, function: { name: "events", arguments: 'it":2}' } },
    { index: 1, function: { name: "gress", arguments: "}" } }] }),
  chunk({}, { finish_reason: "tool_calls" }), DONE);

test("tools: streamed calls accumulate by index, keep text and precede done", async () => {
  const deps = makeDeps(BOTH, [ok(TOOL_STREAM)]);
  const result = await collect(model.stream({ messages: MESSAGES, tools: TOOL_DEFS }, deps));
  assert.equal(result.error, null);
  assert.deepEqual(result.events, [
    { kind: "text", text: "Let me check. " },
    { kind: "tool_calls", calls: [
      { id: "call_a", name: "get_past_events", arguments: '{"limit":2}' },
      { id: "call_b", name: "get_progress", arguments: "{}" }
    ] },
    { kind: "done", provider: "qwen", model: QWEN, finish: "tool_calls" }
  ]);
  assert.deepEqual(deps.calls[0].body.tools, TOOL_DEFS);
  assert.equal(deps.calls[0].body.tool_choice, "auto");
});

test("tools: a tool-only backup is a valid reply, and forced none reaches both providers", async () => {
  const raw = sse(chunk({ tool_calls: [{ index: 0, id: "c", function: { name: "get_progress", arguments: "{}" } }] }),
    chunk({}, { finish_reason: "tool_calls" }), DONE);
  for (const tool_choice of [undefined, "none"]) {
    const deps = makeDeps(BOTH, [() => respond(429, "busy"), ok(raw)]);
    const result = await collect(model.stream({ messages: MESSAGES, tools: TOOL_DEFS, tool_choice }, deps));
    assert.equal(result.error, null);
    assert.deepEqual(result.events[0], { kind: "tool_calls", calls: [{ id: "c", name: "get_progress", arguments: "{}" }] });
    assert.equal(result.events.at(-1).provider, "deepseek");
    assert.equal(result.events.at(-1).primary_failed, "status 429");
    for (const call of deps.calls) {
      assert.deepEqual(call.body.tools, TOOL_DEFS);
      assert.equal(call.body.tool_choice, tool_choice || "auto");
    }
  }
});

test("adapter calls injected runtime functions unbound for both streaming and completion", async () => {
  const unbound = real => function () {
    "use strict";
    assert.equal(this, undefined);
    return real(...arguments);
  };
  for (const complete of [false, true]) {
    const deps = makeDeps(BOTH, [complete ? completed("notes") : ok(TOOL_STREAM)]);
    for (const key of ["fetch", "setTimeout", "clearTimeout"]) deps[key] = unbound(deps[key]);
    if (complete) assert.equal((await model.complete({ messages: MESSAGES }, deps)).text, "notes");
    else assert.equal((await collect(model.stream({ messages: MESSAGES, tools: TOOL_DEFS }, deps))).error, null);
  }
});

test("web search: OpenRouter's search count on the usage chunk rides on done; no count, no field", async () => {
  const usage = "data: " + JSON.stringify({ choices: [], usage: { server_tool_use_details: { web_search_requests: 2, tool_calls_requested: 2, tool_calls_executed: 2 } } }) + "\n\n";
  const searched = sse(chunk({ content: "Open till midnight." }), chunk({}, { finish_reason: "stop" }), usage, DONE);
  const { events, error } = await run(makeDeps(BOTH, [ok(searched)]));
  assert.equal(error, null);
  assert.deepEqual(events[events.length - 1], { kind: "done", provider: "qwen", model: QWEN, finish: "stop", searches: 2 });
  const plain = await run(makeDeps(BOTH, [ok()]));
  assert.equal("searches" in plain.events[plain.events.length - 1], false);
});
