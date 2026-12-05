/* Empower.agent, the stub in js/agent.js: the contract tests every agent must
   pass (tests/contract/agent-contract.js), plus what is specific to the stub:
   which question gets which card, what a new user is told, and "/error".
   The scripts run in a vm with a localStorage shim, like tests/cloud.test.js. */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { runAgentContract } = require("./contract/agent-contract.js");
const { sampleUser } = require("./contract/sample-user.js");

const ROOT = path.resolve(__dirname, "..");
const NOW = new Date("2026-12-02T15:00:00Z");
const SCRIPTS = ["data/groups.js", "js/ui.js", "js/store.js", "js/schedule.js", "js/logic.js",
  "data/population.js", "js/people.js", "js/agent.js"];

/* The app's scripts in a fake browser holding this user's saved data (none: a new user). */
function browserWith(user) {
  const data = {};
  Object.keys(user || {}).forEach((kind) => { data["empower." + kind] = JSON.stringify(user[kind]); });
  const ctx = {
    console: { info() {}, log() {}, error() {} }, setTimeout, clearTimeout, Date, JSON, URLSearchParams,
    localStorage: { getItem: (k) => (k in data ? data[k] : null), setItem: (k, v) => { data[k] = String(v); }, removeItem: (k) => { delete data[k]; } },
    document: { addEventListener() {}, body: { getAttribute: () => "" } },
    navigator: {}, location: { protocol: "http:", hostname: "localhost", search: "" }
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  SCRIPTS.forEach((f) => vm.runInContext(fs.readFileSync(path.join(ROOT, f), "utf8"), ctx));
  ctx.Empower.clock = { now: () => NOW }; // the app asks the clock each time, so this fixes "now"
  ctx.Empower.agent._setDelays({ thinkingMs: 2, wordMs: 0 });
  return ctx.Empower;
}

/* Asks the agent one thing and returns everything it said back. */
function ask(agent, text) {
  return new Promise((resolve) => {
    const out = { thinking: [], text: "", cards: [], done: 0, error: null };
    agent.send({ text, history: [] }, {
      onThinking: (c) => out.thinking.push(c), onText: (c) => { out.text += c; }, onCard: (c) => out.cards.push(JSON.parse(JSON.stringify(c))),
      onDone: () => { out.done++; resolve(out); }, onError: (m) => { out.error = m; resolve(out); }
    });
  });
}

const maya = browserWith(sampleUser("maya", NOW));
const PROMPTS = ["What's on this week?", "Who have I met?", "How am I doing?", "What can you do?"];

runAgentContract(test, () => maya.agent, {
  store: maya.store, prompts: PROMPTS, history: [{ from: "me", text: "hi" }, { from: "agent", text: "Hello" }],
  expectCards: ["event", "friend", "progress"]
});

test("stub: each kind of question gets its card, built from the user's own saved data", async () => {
  const next = maya.logic.nextCommitment(maya.store.getCommitments(), NOW);
  const event = await ask(maya.agent, "What's on this week?");
  assert.deepEqual(event.cards, [{ kind: "event", commitmentId: next.id }]);
  assert.ok(event.text.includes(maya.store.getGroup(next.groupId).name), event.text);
  assert.ok(event.thinking.length >= 1 && event.thinking.length <= 2);

  const friends = maya.store.getConnections();
  const latest = friends[friends.length - 1]; // the demo adds both on the same day: the later one wins
  const friend = await ask(maya.agent, "who have I met");
  assert.deepEqual(friend.cards, [{ kind: "friend", personId: latest.personId }]);
  assert.ok(friend.text.includes(maya.store.getPerson(latest.personId).name), friend.text);

  const progress = await ask(maya.agent, "How am I doing?");
  assert.deepEqual(progress.cards, [{ kind: "progress" }]);
  const score = maya.logic.showUpScore(maya.store.getCommitments(), maya.store.getGroups(), NOW);
  assert.ok(progress.text.includes("shown up to " + score.attended + " of your last " + score.total + " sessions"), progress.text);
});

test("stub: anything else gets a short reply listing what it can answer, and no card", async () => {
  const other = await ask(maya.agent, "tell me a joke");
  assert.deepEqual(other.cards, []);
  assert.match(other.text, /week/i);
  assert.match(other.text, /friend|met/i);
  assert.match(other.text, /progress|doing/i);
});

test("stub: a new user is told the truth, with no card", async () => {
  const fresh = browserWith(null);
  for (const text of PROMPTS.slice(0, 3)) {
    const reply = await ask(fresh.agent, text);
    assert.deepEqual(reply.cards, [], text);
    assert.equal(reply.error, null, text);
    assert.match(reply.text, /haven't|no |not yet|nothing/i, text);
  }
  assert.match((await ask(fresh.agent, "What's on this week?")).text, /haven't committed to anything yet/i);
});

test("stub: /error answers with a plain error", async () => {
  const reply = await ask(maya.agent, "  /error ");
  assert.equal(reply.error, "The agent couldn't answer just now. Try again.");
  assert.equal(reply.done, 0);
  assert.equal(reply.text, "");
});

test("stub: the user's saved data is only read, and the stub reads nothing else", async () => {
  const before = JSON.stringify([maya.store.getCommitments(), maya.store.getConnections(), maya.store.getProfile()]);
  for (const text of PROMPTS) await ask(maya.agent, text);
  assert.equal(JSON.stringify([maya.store.getCommitments(), maya.store.getConnections(), maya.store.getProfile()]), before);
  const src = fs.readFileSync(path.join(ROOT, "js/agent.js"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(src, /localStorage|new Date\(\s*\)|fetch\(|XMLHttpRequest|WebSocket|apikey|api_key/i);
});

/* ==========================================================================
   The harness client: js/agent.js streaming from the nova function.

   The scripts pages/agent.html loads, js/sync.js and js/cloud.js included, in
   a fake browser signed in as test user A, holding A's saved data
   (tests/fixtures/nova-user-a.json, restored the way js/cloud.js restores it)
   with the clock at the moment it was recorded. fetch replays the real stream
   the deployed nova function sent A (tests/fixtures/nova-stream-user-a.txt) in
   uneven byte chunks, so events, a blank line and a two-byte character split
   across reads. The 401 comes from the function's own handler.js; the error
   event is written by its toSse, with the message its model adapter gives when
   no model is set. The project URL and key are swapped for fakes, as
   tests/cloud.test.js does; nothing reaches the network.
   ========================================================================== */

const sync = require("../js/sync.js");
const novaReply = require("../js/nova-reply.js");
const novaHandler = require("../supabase/functions/nova/handler.js");
const novaModel = require("../supabase/functions/nova/model-adapter.js");

const STREAM = fs.readFileSync(path.join(ROOT, "tests/fixtures/nova-stream-user-a.txt"));
const USER_A = JSON.parse(fs.readFileSync(path.join(ROOT, "tests/fixtures/nova-user-a.json"), "utf8"));
const A_NOW = new Date(USER_A.recordedAt);
const FAKE_URL = "https://fake.supabase.co";
const FAKE_KEY = "anon-" + "key";
const NOVA_URL = FAKE_URL + "/functions/v1/nova";
const A_TOKEN = "test-" + "access-" + "a".repeat(24);   // built at runtime; not a real token
const QUESTION = "What's coming up for me this week?";  // what A asked when the stream was recorded
const HISTORY = [{ from: "me", text: "Hi Nova" }, { from: "agent", text: "Hi! Ask me about your week." }];
const HARNESS_SCRIPTS = ["data/groups.js", "js/ui.js", "js/store.js", "js/schedule.js", "js/logic.js",
  "data/population.js", "js/people.js", "js/sync.js", "js/cloud.js", "js/agent.js"];

/* The recorded stream's events, read here without the client: [{ type, data }]. */
const RECORDED = STREAM.toString("utf8").split("\n\n").filter(Boolean).map((block) => {
  const [event, data] = block.split("\n");
  return { type: event.replace(/^event: /, ""), data: JSON.parse(data.replace(/^data: /, "")) };
});
const recordedOf = (type) => RECORDED.filter((e) => e.type === type).map((e) => e.data);

/* Byte cuts for replaying a body: every 97 bytes, plus one inside the first "·"
   (two bytes in UTF-8) and one between the two newlines that end an event. */
function chunksOf(bytes) {
  const cuts = new Set();
  for (let i = 97; i < bytes.length; i += 97) cuts.add(i);
  const dot = bytes.indexOf("·");
  if (dot !== -1) cuts.add(dot + 1);
  cuts.add(bytes.indexOf("\n\n") + 1);
  const at = [0, ...[...cuts].filter((c) => c > 0 && c < bytes.length).sort((a, b) => a - b), bytes.length];
  return at.slice(1).map((end, i) => bytes.subarray(at[i], end));
}

/* A streamed Response that gives `bytes` chunk by chunk, each on its own tick.
   `hold`, if given, is a byte count: delivery pauses once that many bytes are
   out, until call.release() is called. Aborting the request's signal errors the
   body the way a real fetch does and is noted on the call. */
function streamed(bytes, call, hold) {
  const chunks = chunksOf(bytes);
  let timer = null;
  let open = true;
  let sent = 0;
  let paused = false;
  const body = new ReadableStream({
    start(controller) {
      const next = () => {
        if (!open) return;
        if (hold !== undefined && sent >= hold && !call.released) { paused = true; return; }
        if (!chunks.length) { open = false; controller.close(); return; }
        const chunk = chunks.shift();
        sent += chunk.length;
        controller.enqueue(new Uint8Array(chunk));
        timer = setTimeout(next, 0);
      };
      call.release = () => { call.released = true; if (paused) { paused = false; next(); } };
      if (call.signal) {
        call.signal.addEventListener("abort", () => {
          call.aborted = true;
          clearTimeout(timer);
          if (open) { open = false; controller.error(new DOMException("The operation was aborted.", "AbortError")); }
        });
      }
      timer = setTimeout(next, 0);
    },
    cancel() { open = false; clearTimeout(timer); }
  });
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream; charset=utf-8" } });
}

/* The fake project. Every nova request is noted in `calls` and answered by
   reply(call): by default, the recorded stream. activity_log accepts; anything
   else is a 404. */
function harnessServer(reply) {
  const calls = [];
  const answer = reply || ((call) => streamed(STREAM, call));
  function fetch(url, opts = {}) {
    if (url === NOVA_URL) {
      const call = { url, method: opts.method, headers: Object.assign({}, opts.headers), body: JSON.parse(opts.body),
        signal: opts.signal, aborted: false, status: null };
      calls.push(call);
      if (call.signal && call.signal.aborted) return Promise.reject(new DOMException("The operation was aborted.", "AbortError"));
      return Promise.resolve(answer(call)).then((res) => { call.status = res.status; return res; });
    }
    if (url === FAKE_URL + "/rest/v1/activity_log") return Promise.resolve(new Response(null, { status: 201 }));
    return Promise.resolve(new Response(JSON.stringify({ message: "not found" }), { status: 404 }));
  }
  return { fetch, calls };
}

/* The agent page's scripts in a fake browser holding A's saved data. Signed in
   (the default) means a session is saved after the scripts load, so cloud.js's
   start-up sync does not run. */
function harnessBrowser({ server, signedIn = true, online = true, configured = true } = {}) {
  const data = {};
  const saved = sync.fromRows(USER_A.records);   // what cloud.js writes when it restores A's records
  Object.keys(saved).forEach((kind) => { if (saved[kind] !== null) data["empower." + kind] = JSON.stringify(saved[kind]); });
  const logs = [];
  const ctx = {
    console: { info: (tag, name, details) => logs.push({ name, details: JSON.parse(JSON.stringify(details || {})) }), log() {}, error() {} },
    setTimeout, clearTimeout, Date, JSON, Promise, URL, URLSearchParams, atob, AbortController, TextDecoder,
    fetch: (server || harnessServer()).fetch,
    localStorage: { getItem: (k) => (k in data ? data[k] : null), setItem: (k, v) => { data[k] = String(v); }, removeItem: (k) => { delete data[k]; } },
    document: { addEventListener() {}, body: { getAttribute: () => "../" } },
    navigator: { onLine: online },
    location: { protocol: "http:", hostname: "localhost", search: "", hash: "", pathname: "/empower/pages/agent.html",
      href: "http://localhost/empower/pages/agent.html", reload() {} },
    history: { replaceState() {} },
    addEventListener() {}
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  HARNESS_SCRIPTS.forEach((f) => {
    let src = fs.readFileSync(path.join(ROOT, f), "utf8");
    if (f === "js/cloud.js") {
      src = src.replace(/url: "[^"]*",/, 'url: "' + (configured ? FAKE_URL : "") + '",').replace(/anonKey: "[^"]*"/, 'anonKey: "' + FAKE_KEY + '"');
    }
    vm.runInContext(src, ctx);
  });
  ctx.Empower.clock = { now: () => A_NOW };
  ctx.Empower.agent._setDelays({ thinkingMs: 2, wordMs: 0 });
  if (signedIn) {
    ctx.Empower.store.saveSession({ accessToken: A_TOKEN, refreshToken: "test-refresh", expiresAt: Date.now() + 3600000,
      userId: "test-user-a", email: "empower-nova-a@example.com" });
  }
  return { Empower: ctx.Empower, logs };
}

/* Sends one request and notes every handler call, in order, and whether it came inside send(). */
function listen(agent, text, history) {
  const events = [];
  let inSend = true;
  let finished;
  const ended = new Promise((resolve) => { finished = resolve; });
  const note = (type, arg) => events.push({ type, arg: arg === undefined ? undefined : JSON.parse(JSON.stringify(arg)), inSend });
  const handle = agent.send({ text, history: history || [] }, {
    onThinking: (c) => note("thinking", c), onText: (c) => note("text", c), onCard: (c) => note("card", c),
    onDone: () => { note("done"); finished(); }, onError: (m) => { note("error", m); finished(); }
  });
  inSend = false;
  return { events, handle, ended };
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(condition) {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > 2000) throw new Error("the awaited call never came");
    await wait(1);
  }
}
const of = (run, type) => run.events.filter((e) => e.type === type);

test("harness: the recorded real stream from the nova function, through send(), in order", async () => {
  const server = harnessServer();
  const a = harnessBrowser({ server });
  const run = listen(a.Empower.agent, QUESTION, HISTORY);
  await run.ended;
  await wait(25);
  const types = run.events.map((e) => e.type);

  assert.ok(chunksOf(STREAM).length > 50 && chunksOf(STREAM).some((c) => !c.toString("latin1").endsWith("\n\n")),
    "the replay must split events across reads");
  assert.deepEqual(run.events.filter((e) => e.inSend).map((e) => e.type), [], "a handler was called inside send()");
  assert.ok(types.indexOf("text") > 0 && !types.slice(types.indexOf("text")).includes("thinking"), "every onThinking comes before the first onText");
  assert.deepEqual(of(run, "thinking").map((e) => e.arg), recordedOf("thinking").map((d) => d.text));
  assert.deepEqual(of(run, "thinking").slice(0, 3).map((e) => e.arg), [
    "Read your 2 past events and 1 upcoming event.\n",
    "Looked at 2 suggestions for this week and 30 local events.\n",
    "Checked your 2 friends and your time at 1 group.\n"
  ], "the function's three fixed lines come first, in order");
  assert.equal(of(run, "text").map((e) => e.arg).join(""), recordedOf("text").map((d) => d.text).join(""));
  assert.deepEqual(of(run, "card").map((e) => e.arg), [{ kind: "event", commitmentId: "nova-a-next" }]);
  assert.equal(a.Empower.store.getCommitment("nova-a-next").groupId, "g03", "the card resolves to A's saved commitment");
  assert.equal(of(run, "done").length, 1);
  assert.equal(of(run, "error").length, 0);
  assert.equal(types[types.length - 1], "done");

  assert.equal(server.calls.length, 1);
  const call = server.calls[0];
  assert.equal(call.url, NOVA_URL);
  assert.equal(call.method, "POST");
  assert.equal(call.headers.Authorization, "Bearer " + A_TOKEN);
  assert.equal(call.headers.apikey, FAKE_KEY);
  assert.deepEqual(call.body, { text: QUESTION, history: HISTORY });
  assert.deepEqual(a.logs.filter((l) => l.name === "agent.fallback"), []);
});

/* Contract rules 1 to 8 on the harness: every prompt is answered by the replayed stream. */
const contractServer = harnessServer();
const contractBrowser = harnessBrowser({ server: contractServer });
runAgentContract((name, fn) => test("harness " + name, fn), () => contractBrowser.Empower.agent, {
  store: contractBrowser.Empower.store, prompts: [QUESTION, "Who have I met?", "How am I doing?"], history: HISTORY,
  expectCards: ["event"]
});

test("harness: the contract runs above went through the nova function, never the stand-in", () => {
  assert.ok(contractServer.calls.length >= 3, "nova calls: " + contractServer.calls.length);
  assert.deepEqual(contractBrowser.logs.filter((l) => l.name === "agent.fallback"), []);
});

test("harness: no handler is called inside send(), on the stream, on a bad request or on the fallback", async () => {
  const server = harnessServer();
  const runs = [
    listen(harnessBrowser({ server }).Empower.agent, QUESTION),
    listen(harnessBrowser({ server }).Empower.agent, "   "),
    listen(harnessBrowser({ server, signedIn: false }).Empower.agent, QUESTION)
  ];
  await Promise.all(runs.map((r) => r.ended));
  runs.forEach((run) => assert.deepEqual(run.events.filter((e) => e.inSend).map((e) => e.type), []));
  assert.equal(server.calls.length, 1, "only the signed-in, valid request reaches the function");
});

test("harness: stop() mid-stream aborts the request, is idempotent and ends with one onDone", async () => {
  const firstText = STREAM.indexOf("\n\n", STREAM.indexOf("event: text")) + 2;
  const server = harnessServer((call) => streamed(STREAM, call, firstText));
  const a = harnessBrowser({ server });
  const run = listen(a.Empower.agent, QUESTION);
  await until(() => of(run, "text").length > 0);
  const seen = run.events.length;
  run.handle.stop();
  run.handle.stop();
  const call = server.calls[0];
  assert.ok(call.signal, "the request carries an abort signal");
  assert.equal(call.signal.aborted, true);
  assert.equal(call.aborted, true, "the stub saw the abort");
  call.release();
  await wait(25);
  run.handle.stop();
  assert.deepEqual(run.events.slice(seen).map((e) => e.type), ["done"]);
  assert.equal(of(run, "done").length, 1);
  assert.equal(of(run, "error").length, 0);
  assert.ok(of(run, "text").length < recordedOf("text").length, "the reply was cut short");
});

/* The error event the deployed function sends when it has no model to call. */
async function noModelError() {
  try {
    for await (const e of novaModel.stream({ messages: [{ role: "user", content: QUESTION }] },
      { env: {}, fetch: () => Promise.reject(new Error("no network in this test")), setTimeout, clearTimeout })) void e;
  } catch (e) { return e; }
  throw new Error("the adapter answered with no model set");
}

test("harness: an error event in the stream ends the reply in one onError, and nothing follows", async () => {
  const err = await noModelError();
  const blocks = STREAM.toString("utf8").split("\n\n").filter(Boolean).map((b) => b + "\n\n");
  // The function's three fixed lines, its error event, then (as if the server misbehaved) the rest of the recording.
  const body = Buffer.from(blocks.slice(0, 3).join("") + novaReply.toSse({ type: "error", message: err.message, next_step: err.next_step }) +
    blocks.slice(3).join(""), "utf8");
  const server = harnessServer((call) => streamed(body, call));
  const a = harnessBrowser({ server });
  const run = listen(a.Empower.agent, QUESTION);
  await run.ended;
  await wait(50);
  assert.deepEqual(run.events.map((e) => e.type), ["thinking", "thinking", "thinking", "error"]);
  assert.equal(of(run, "error")[0].arg, err.message + " " + err.next_step);
});

test("harness: an HTTP 401 from the function ends in onError with \"Sign in again\"", async () => {
  const authCalls = [];
  const server = harnessServer((call) => novaHandler.handle(
    new Request(call.url, { method: call.method, headers: call.headers, body: JSON.stringify(call.body) }),
    { env: { SUPABASE_URL: FAKE_URL }, now: A_NOW, log() {}, model: novaModel,
      fetch: (url, opts) => { authCalls.push({ url, auth: opts.headers.Authorization }); return Promise.resolve(new Response("{}", { status: 401 })); } }));
  const a = harnessBrowser({ server });
  const run = listen(a.Empower.agent, QUESTION);
  await run.ended;
  await wait(25);
  assert.equal(server.calls[0].status, 401);
  assert.deepEqual(authCalls, [{ url: FAKE_URL + "/auth/v1/user", auth: "Bearer " + A_TOKEN }], "the function checked A's token and refused it");
  assert.deepEqual(run.events.map((e) => e.type), ["error"]);
  assert.match(of(run, "error")[0].arg, /^Sign in again\. /);
  assert.match(of(run, "error")[0].arg, /Sign in again from Me > Account/);
});

[["Supabase is not configured", { configured: false }, "not_configured"],
  ["the user is signed out", { signedIn: false }, "signed_out"],
  ["the browser is offline", { online: false }, "offline"]].forEach(([when, opts, reason]) => {
  test("harness: falls back to the stand-in when " + when + ", and logs agent.fallback", async () => {
    const server = harnessServer();
    const a = harnessBrowser(Object.assign({ server }, opts));
    const reply = await ask(a.Empower.agent, "What's on this week?");
    assert.equal(reply.error, null);
    assert.deepEqual(reply.cards, [{ kind: "event", commitmentId: "nova-a-next" }], "the stand-in answered from A's saved data");
    assert.match(reply.text, /^Your next session is Everybody Sing Community Choir/);
    assert.equal(server.calls.length, 0, "nothing was sent to the nova function");
    assert.deepEqual(a.logs.filter((l) => l.name === "agent.fallback").map((l) => l.details), [{ reason }]);
  });
});
