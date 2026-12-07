/* nova-function.test.js: the nova Edge Function. Its logic is
   handle(request, deps) in supabase/functions/nova/handler.js, with
   deps = { env, fetch, now, log, model }; index.js only wires Deno to it.
   Here fetch is a stub that answers the auth service and the database API
   with the sample user Rick's saved data, and replays the real recorded
   stream (tests/fixtures/model-stream-gaetway.txt, recorded for Rick at
   2026-12-05 3 PM New York) as the primary model's answer, through the real model
   adapter; one test replays the real deepseek-v4-flash stream (tests/fixtures/model-stream-deepseek.txt). The last test
   loads index.js the way Deno does: strict ES modules, under UTC.
   No network and no real keys: the fake ones are built at runtime. */

process.env.TZ = "America/New_York";   // the fact sheet is New York time; the UTC case is the last test's

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

global.window = global;
const GROUPS = require("../data/groups.js");
const POPULATION = require("../data/population.js");
require("../js/schedule.js");
require("../js/logic.js");
require("../js/people.js");
const sync = require("../js/sync.js");
require("../js/nova.js");
const factSheet = require("../js/fact-sheet.js");
const novaReply = require("../js/nova-reply.js");
require("../supabase/functions/nova/prompt.js");
require("../supabase/functions/nova/skills.js");
require("../supabase/functions/nova/model-adapter.js");
require("../supabase/functions/nova/guard.js");
require("../supabase/functions/nova/memory.js");
require("../supabase/functions/nova/tools.js");
require("../supabase/functions/nova/handler.js");
const { novaPrompt: prompt, novaModel: model, novaHandler: handler, novaSkills: skills } = global.window.Empower;
const { sampleUser } = require("./contract/sample-user.js");

const ROOT = path.join(__dirname, "..");
const FIXTURE = fs.readFileSync(path.join(__dirname, "fixtures", "model-stream-gaetway.txt"), "utf8");
const DEEPSEEK_FIXTURE = fs.readFileSync(path.join(__dirname, "fixtures", "model-stream-deepseek.txt"), "utf8");
const LENGTH_EMPTY = fs.readFileSync(path.join(__dirname, "fixtures", "model-stream-gaetway-length-empty.txt"), "utf8");
const NOW = new Date("2026-12-05T15:00:00-05:00");
const SB = "https://example-project.supabase.co";
const FN_URL = SB + "/functions/v1/nova";
const USER_ID = "00000000-0000-4000-8000-00000000a11c";
const QUESTION = "What's coming up for me this week?";   // routes to the whats-coming-up skill, as the live check will

// Fake credentials, built at runtime: never real, never a key-shaped literal.
const TOKEN = "user-" + "session-" + "t".repeat(40);   // the caller's access token
const APIKEY = "anon-" + "caller-" + "a".repeat(40);    // the apikey the browser sends
const SECRET = "sb_" + "secret_" + "f".repeat(31);
const PUBLISHABLE = "sb_" + "publishable_" + "p".repeat(29);
const SERVICE_ROLE = "service-" + "role-" + "s".repeat(40);
const OPENROUTER = "sk" + "-or-v1-" + "o".repeat(40);
const KEYS = { TOKEN, APIKEY, SECRET, PUBLISHABLE, SERVICE_ROLE, OPENROUTER };

// More than index.js passes: the function must leave the server keys alone even when it has them.
const ENV = {
  SUPABASE_URL: SB, SUPABASE_ANON_KEY: PUBLISHABLE, SUPABASE_SERVICE_ROLE_KEY: SERVICE_ROLE,
  SUPABASE_SECRET_KEYS: JSON.stringify({ default: SECRET }), OPENROUTER_API_KEY: OPENROUTER
};
const NO_MODEL_ENV = { SUPABASE_URL: SB, SUPABASE_ANON_KEY: PUBLISHABLE };

const READ_KINDS = ["profile", "commitments", "reflections", "connections", "favorites", "meetups", "hostedEvents", "passes", "answers", "messages"];

/* Rick's saved data, with one favourite so the favourites row shape is used. */
const RICK = sampleUser("rick", NOW);
RICK.favorites = [RICK.connections[RICK.connections.length - 1].personId];

/* The records table as the app writes it (sync.diff gives each item's row),
   including answers and messages, read only into privacy-safe chat aggregates. */
const ROWS = sync.KINDS.flatMap((kind) => sync.diff(kind, kind === "profile" ? null : [], RICK[kind]))
  .map((op) => ({ user_id: USER_ID, kind: op.kind, id: op.id, body: op.body }));

const RICK_CHAT_DAYS = new Set(RICK.messages.filter((m) => m.from === "me" &&
  Date.parse(m.at) > NOW.getTime() - 14 * 86400000 && Date.parse(m.at) <= NOW.getTime())
  .map((m) => JSON.stringify([m.personId, new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York" }).format(new Date(m.at))]))).size;
const RICK_SNAP = { ...RICK, chat: { chatDays14: RICK_CHAT_DAYS, waiting: [] } };
delete RICK_SNAP.messages;
delete RICK_SNAP.threadPosts;
const RICK_SHEET = factSheet.build({ snap: RICK_SNAP, groups: GROUPS, population: POPULATION, localEvents: [], now: NOW, lastSeenAt: null, core: true });
const SKILL_OF = (text, friends = RICK_SHEET.friends) => skills.route(text, friends);
const LEAD = [
  "Read your 12 past events and 1 upcoming event.\n",
  "Looked at 3 suggestions for this week and 0 local events.\n",
  "Checked your 2 friends and your time at 2 groups.\n"
];

/* ---------- the stub world ---------- */

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const sseResponse = (body) => new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });

/* PostgREST's paging: limit and offset from the query. */
function paged(u, rows) {
  const limit = Number(u.searchParams.get("limit") || rows.length);
  const offset = Number(u.searchParams.get("offset") || 0);
  return json(200, rows.slice(offset, offset + limit));
}

/* PostgREST's kind=in.(a,b) filter; with no filter every row comes back. */
function byKind(u, rows) {
  const f = u.searchParams.get("kind");
  if (f && f.startsWith("eq.")) return rows.filter((r) => r.kind === f.slice(3));
  if (!f) return rows;
  const kinds = f.replace(/^in\.\(|\)$/g, "").split(",");
  return rows.filter((r) => kinds.includes(r.kind));
}

function stub(opts = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const headers = Object.fromEntries(new Headers(init.headers || {}).entries());
    calls.push({ url: String(url), method: init.method || "GET", headers, body: init.body });
    const u = new URL(url);
    if (u.origin === SB && u.pathname === "/auth/v1/user") return opts.auth ? opts.auth() : json(200, { id: USER_ID, aud: "authenticated" });
    if (u.origin === SB && u.pathname === "/rest/v1/records") return opts.records ? opts.records(u) : paged(u, byKind(u, ROWS));
    if (u.origin === SB && u.pathname === "/rest/v1/local_events") return opts.local ? opts.local(u) : paged(u, opts.localRows || []);
    if (u.origin === SB && u.pathname === "/rest/v1/user_profile") return opts.profile ? opts.profile(u, init) : json(200, []);
    if (u.origin === SB && /\/rest\/v1\/nova_(sessions|messages)$/.test(u.pathname)) {
      if (opts.memory) return opts.memory(u, init);
      if (init.method === "POST") {
        const rows = JSON.parse(init.body);
        return json(201, (Array.isArray(rows) ? rows : [rows]).map(r => ({ id: "nova-session", ...r })));
      }
      if (init.method === "PATCH") return json(200, [{ user_id: USER_ID, ...JSON.parse(init.body) }]);
      if (u.pathname.endsWith("/nova_messages")) return json(200, opts.memoryRows || []);
      return json(200, []);
    }
    if (String(url) === model.OPENROUTER_URL) {   // one url for both models: the body says which is asked
      if (JSON.parse(init.body).model === model.DEEPSEEK_MODEL) { if (opts.deepseek) return opts.deepseek(init); }
      else return opts.primary ? opts.primary(init) : sseResponse(FIXTURE);
    }
    throw new Error("unexpected fetch: " + url);
  };
  return { fetch, calls };
}

function post(body, headers) {
  return new Request(FN_URL, {
    method: "POST",
    headers: { authorization: "Bearer " + TOKEN, apikey: APIKEY, "content-type": "application/json", ...(headers || {}) },
    body: typeof body === "string" ? body : JSON.stringify(body === undefined ? { text: QUESTION, history: [] } : body)
  });
}

async function call({ request, env = ENV, fetchOpts, model: m = model, overrides = {} } = {}) {
  const s = stub(fetchOpts);
  const logs = [];
  const deps = { env, fetch: s.fetch, now: NOW, log: (name, details) => logs.push({ name, details }), model: m, ...overrides };
  const res = await handler.handle(request || post(), deps);
  const text = await res.text();
  return { res, text, calls: s.calls, logs };
}

function assertCors(res) {
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  const allowed = (res.headers.get("access-control-allow-headers") || "").toLowerCase();
  ["authorization", "apikey", "content-type", "x-client-info"].forEach((h) => assert.ok(allowed.includes(h), "allow-headers lacks " + h));
  const methods = res.headers.get("access-control-allow-methods") || "";
  ["POST", "OPTIONS"].forEach((m) => assert.ok(methods.includes(m), "allow-methods lacks " + m));
}

function assertJsonError(r, status) {
  assert.equal(r.res.status, status, r.text);
  assertCors(r.res);
  assert.match(r.res.headers.get("content-type"), /^application\/json/);
  const body = JSON.parse(r.text);
  assert.deepEqual(Object.keys(body).sort(), ["message", "next_step"]);
  assert.ok(body.message.trim() && body.next_step.trim(), r.text);
  return body;
}

/* The response as server-sent events: [{ event, data }]. Fails on any other shape. */
function events(text) {
  assert.match(text, /^(event: (thinking|text|card|done|error)\ndata: [^\n]*\n\n)+$/, "not server-sent events: " + text.slice(0, 300));
  return text.split("\n\n").filter(Boolean).map((block) => {
    const [e, d] = block.split("\n");
    return { event: e.slice("event: ".length), data: JSON.parse(d.slice("data: ".length)) };
  });
}

const dbCalls = (r) => r.calls.filter((c) => c.url.startsWith(SB + "/rest/v1/"));
const authCalls = (r) => r.calls.filter((c) => c.url === SB + "/auth/v1/user");
const modelCalls = (r) => r.calls.filter((c) => c.url === model.OPENROUTER_URL);
const askedModels = (r) => modelCalls(r).map((c) => JSON.parse(c.body).model);

/* The real adapter's events for a recorded stream, for the expected wire. */
async function adapterEvents(raw) {
  const out = [];
  const deps = { env: ENV, fetch: async () => sseResponse(raw), setTimeout: () => ({}), clearTimeout: () => {} };
  for await (const e of model.stream({ messages: [{ role: "user", content: QUESTION }] }, deps)) out.push(e);
  return out;
}

/* ---------- toSse, the wire formatter ---------- */

test("toSse writes one server-sent event per contract event: thinking and text carry {text}, a card its object, done {}, error {message, next_step}", () => {
  assert.equal(novaReply.toSse({ type: "thinking", text: "Read your sheet.\n" }), 'event: thinking\ndata: {"text":"Read your sheet.\\n"}\n\n');
  assert.equal(novaReply.toSse({ type: "text", text: "Hi\n\nthere" }), 'event: text\ndata: {"text":"Hi\\n\\nthere"}\n\n');
  assert.equal(novaReply.toSse({ type: "card", card: { kind: "event", commitmentId: "c1" } }), 'event: card\ndata: {"kind":"event","commitmentId":"c1"}\n\n');
  assert.equal(novaReply.toSse({ type: "done" }), "event: done\ndata: {}\n\n");
  assert.equal(novaReply.toSse({ type: "error", message: "No model.", next_step: "Set it." }), 'event: error\ndata: {"message":"No model.","next_step":"Set it."}\n\n');
  assert.throws(() => novaReply.toSse({ type: "chunk", text: "x" }), /toSse/);
  assert.throws(() => novaReply.toSse({ type: "text", text: 3 }), /toSse/);
  assert.throws(() => novaReply.toSse({ type: "error", message: "No next step." }), /toSse/);
});

/* ---------- before any data is read ---------- */

test("OPTIONS preflight: 204 with open cross-origin headers, and nothing is fetched", async () => {
  const r = await call({ request: new Request(FN_URL, { method: "OPTIONS", headers: {
    origin: "https://chinmay2108.github.io", "access-control-request-method": "POST", "access-control-request-headers": "authorization, apikey, content-type"
  } }) });
  assert.equal(r.res.status, 204);
  assertCors(r.res);
  assert.equal(r.text, "");
  assert.equal(r.calls.length, 0);
});

test("a method other than POST: 405 with {message, next_step}", async () => {
  const r = await call({ request: new Request(FN_URL, { method: "GET", headers: { authorization: "Bearer " + TOKEN, apikey: APIKEY } }) });
  assertJsonError(r, 405);
  assert.equal(r.calls.length, 0);
});

test("no token, or not a Bearer token: 401 \"Sign in again\" with a next step, and nothing is fetched", async () => {
  for (const authorization of [undefined, "", "Bearer", "Bearer   ", "Basic " + TOKEN]) {
    const headers = { apikey: APIKEY, "content-type": "application/json" };
    if (authorization !== undefined) headers.authorization = authorization;
    const r = await call({ request: new Request(FN_URL, { method: "POST", headers, body: JSON.stringify({ text: QUESTION, history: [] }) }) });
    assert.equal(assertJsonError(r, 401).message, "Sign in again", String(authorization));
    assert.equal(r.calls.length, 0, String(authorization));
  }
});

test("a bad or expired token (the auth service answers 401, 403, 400, or 200 with no user id): 401 \"Sign in again\", and no database read", async () => {
  const answers = { 401: () => json(401, { msg: "invalid JWT" }), 403: () => json(403, { code: "bad_jwt" }), 400: () => json(400, { msg: "bad" }), "200 without id": () => json(200, { aud: "authenticated" }) };
  for (const [name, auth] of Object.entries(answers)) {
    const r = await call({ fetchOpts: { auth } });
    assert.equal(assertJsonError(r, 401).message, "Sign in again", name);
    assert.equal(authCalls(r).length, 1, name);
    assert.equal(dbCalls(r).length + modelCalls(r).length, 0, name);
  }
});

test("the auth service down (5xx, or the fetch throws, quoting the token): 502 with a next step, and the token is nowhere in it", async () => {
  for (const auth of [() => json(503, { msg: "down" }), () => { throw new Error("connect failed for Authorization: Bearer " + TOKEN); }]) {
    const r = await call({ fetchOpts: { auth } });
    assertJsonError(r, 502);
    assert.equal(dbCalls(r).length, 0);
    assert.ok(!r.text.includes(TOKEN) && !JSON.stringify(r.logs).includes(TOKEN));
  }
});

test("a token but no apikey header: 400 naming the header, and nothing is fetched", async () => {
  const r = await call({ request: new Request(FN_URL, { method: "POST", headers: { authorization: "Bearer " + TOKEN }, body: JSON.stringify({ text: QUESTION, history: [] }) }) });
  assert.match(assertJsonError(r, 400).message, /apikey/);
  assert.equal(r.calls.length, 0);
});

test("a bad body: 400 with {message, next_step}, after the token check, and no database read", async () => {
  const bodies = [
    "not json", "[]", JSON.stringify({ history: [] }), JSON.stringify({ text: "   ", history: [] }), JSON.stringify({ text: QUESTION }),
    JSON.stringify({ text: QUESTION, history: [{ from: "bot", text: "hi" }] }), JSON.stringify({ text: QUESTION, history: [{ from: "me" }] })
  ];
  for (const body of bodies) {
    const r = await call({ request: post(body) });
    assertJsonError(r, 400);
    assert.equal(authCalls(r).length, 1, body);
    assert.equal(dbCalls(r).length + modelCalls(r).length, 0, body);
  }
});

test("missing SUPABASE_URL: 500 with a next step, and nothing is fetched", async () => {
  const r = await call({ env: { OPENROUTER_API_KEY: OPENROUTER } });
  assertJsonError(r, 500);
  assert.equal(r.calls.length, 0);
});

/* ---------- the reads ---------- */

test("reads: records asks for exactly the ten sheet kinds for this user, local_events likewise, each with the caller's own Authorization and apikey", async () => {
  const r = await call();
  const db = dbCalls(r);
  const records = db.filter((c) => new URL(c.url).pathname === "/rest/v1/records");
  const local = db.filter((c) => new URL(c.url).pathname === "/rest/v1/local_events");
  assert.equal(records.length, 1);
  assert.equal(local.length, 1);
  assert.ok(db.every(c => /\/rest\/v1\/(records|local_events|nova_sessions|nova_messages|user_profile)$/.test(new URL(c.url).pathname)));

  const q = new URL(records[0].url).searchParams;
  assert.deepEqual(q.get("kind").replace(/^in\.\(|\)$/g, "").split(",").sort(), READ_KINDS.slice().sort());
  assert.equal(q.get("user_id"), "eq." + USER_ID);
  r.calls.forEach((c) => assert.ok(!/threadPosts|chat_messages/i.test(c.url), "asked for an excluded message kind: " + c.url));

  [...authCalls(r), ...db].forEach((c) => {
    if (c.url.includes("/records?") || c.url.includes("/local_events?") || c.url.endsWith("/auth/v1/user")) assert.equal(c.method, "GET", c.url);
    assert.equal(c.headers.authorization, "Bearer " + TOKEN, c.url);
    assert.equal(c.headers.apikey, APIKEY, c.url);
  });
});

test("chat text stays absent from the sheet and first model request; only counts and waiting metadata enter the sheet", async () => {
  const [a, b, c, d] = POPULATION;
  const raw = [
    [a.id, "me", "2026-12-01T04:59:00Z"],
    [a.id, "me", "2026-12-01T05:01:00Z"],
    [a.id, "me", "2026-12-01T06:00:00Z"],
    [b.id, "me", "2026-12-01T05:01:00Z"],
    [b.id, "me", NOW.toISOString()],
    [c.id, "me", new Date(NOW.getTime() - 14 * 86400000).toISOString()],
    [d.id, "me", new Date(NOW.getTime() - 15 * 86400000).toISOString()],
    [d.id, "me", new Date(NOW.getTime() + 1).toISOString()],
    [a.id, "them", "2026-12-02T19:00:00Z"],
    [b.id, "them", "2026-12-01T19:00:00Z"],
    [c.id, "them", "2026-11-30T19:00:00Z"],
    [c.id, "app", "2026-12-01T19:00:00Z"]
  ].map(([personId, from, at], i) => ({
    id: "privacy-" + i, personId, from, at, text: "UNIQUE_PRIVATE_MESSAGE_" + i + "?"
  })).reverse();   // the literal last message is chronological, not the last array item
  const markers = raw.map((m) => m.text);
  const rows = ROWS.filter((r) => r.kind !== "messages").concat(raw.map((m) => ({ user_id: USER_ID, kind: "messages", id: m.id, body: m })));
  const expectedChat = { chatDays14: 4, waiting: [{ personId: a.id, days: 3 }] };
  const seen = [];
  const originalBuild = factSheet.build;
  let r;
  factSheet.build = function (args) {
    assert.equal(Object.hasOwn(args.snap, "messages"), false, "raw messages must be removed before build");
    assert.equal(Object.hasOwn(args.snap, "threadPosts"), false, "thread posts must be removed before build");
    assert.deepEqual(args.snap.chat, expectedChat);
    markers.forEach((marker) => assert.ok(!JSON.stringify(args).includes(marker), "private text entered fact-sheet build"));
    seen.push(args.snap.chat);
    return originalBuild(args);
  };
  try {
    r = await call({ fetchOpts: {
      records: (u) => paged(u, byKind(u, rows)),
      primary: () => json(429, { error: "busy" }),
      deepseek: () => sseResponse(FIXTURE)
    } });
  } finally {
    factSheet.build = originalBuild;
  }
  assert.equal(r.res.status, 200, r.text);
  assert.ok(seen.length > 0, "the real fact sheet consumed the safe snapshot");
  assert.deepEqual(global.window.Empower.logic.waitingOn(raw, NOW), expectedChat.waiting);
  assert.ok(dbCalls(r).some((call) => new URL(call.url).searchParams.get("kind")?.includes("messages")), "messages were actually read");
  assert.equal(modelCalls(r).length, 2, "privacy holds for both primary and backup requests");
  for (const request of modelCalls(r)) {
    const messages = JSON.parse(request.body).messages;
    const sheet = messages.map((m) => m.content).join("\n");
    assert.match(sheet, /- Connection record: \d+ confirmed meetups, \d+ daily questions answered, chatted with people on 4 days in the last 2 weeks\./);
    assert.ok(sheet.includes("- Waiting on a reply from you: " + a.name + " (3 days)."), sheet);
    markers.forEach((marker) => assert.ok(!request.body.includes(marker), "private message entered model request"));
  }
  markers.forEach((marker) => assert.ok(!JSON.stringify(r.logs).includes(marker), "private message entered logs"));
  assert.deepEqual(events(r.text).filter((e) => e.event === "done" || e.event === "error").map((e) => e.event), ["done"]);
});

test("no request ever carries a key it should not: the caller's token and apikey go only to Supabase, the OpenRouter key only to OpenRouter, the server keys nowhere", async () => {
  const r = await call();
  assert.equal(modelCalls(r).length, 1);
  r.calls.forEach((c) => {
    const sent = JSON.stringify([c.url, c.headers, c.body || ""]);
    const toSupabase = c.url.startsWith(SB + "/");
    const toOpenRouter = c.url === model.OPENROUTER_URL;
    for (const [name, value] of Object.entries(KEYS)) {
      const allowed = ((name === "TOKEN" || name === "APIKEY") && toSupabase) || (name === "OPENROUTER" && toOpenRouter);
      if (!allowed) assert.ok(!sent.includes(value), name + " was sent to " + c.url);
    }
  });
});

test("local_events is read page by page, and the newest last_seen_at on any page is the sheet's refresh time", async () => {
  const rows = Array.from({ length: 1001 }, (_, i) => ({
    source: "luma", source_id: "old-" + i, title: "Past event " + i, starts_at: "2026-12-01T00:00:00+00:00", ends_at: null,
    venue: "Somewhere", url: "https://lu.ma/" + i, is_free: true, min_price_cents: 0,
    last_seen_at: i === 1000 ? "2026-12-05T19:30:00+00:00" : "2026-12-05T10:00:00+00:00"
  }));
  const r = await call({ request: post({ text: "Find me something fun", history: [] }), fetchOpts: { localRows: rows } });
  const offsets = dbCalls(r).filter((c) => new URL(c.url).pathname === "/rest/v1/local_events").map((c) => new URL(c.url).searchParams.get("offset"));
  assert.deepEqual(offsets, ["0", "1000"]);
  const sheet = JSON.parse(modelCalls(r)[0].body).messages[1].content;
  assert.match(sheet, /\nLocal events last refreshed: Sat, Dec 5, 2:30 PM\.$/);
});

test("the user's question reaches the fact sheet: a matching local event behind 45 sooner ones is listed first, and is not listed with no match", async () => {
  const row = (id, title, hours) => ({ source: "nycparks", source_id: id, title, starts_at: new Date(NOW.getTime() + hours * 3600000).toISOString(),
    ends_at: null, venue: "A park", url: "https://example.org/" + id, is_free: true, min_price_cents: 0, last_seen_at: "2026-12-05T10:00:00+00:00" });
  const rows = [];
  for (let i = 1; i <= 45; i++) rows.push(row("p" + i, "Park walk " + i, i));
  rows.push(row("late", "Comedy in the park", 120));
  const ask = async (text) => {
    const r = await call({ request: post({ text, history: [] }), fetchOpts: { localRows: rows } });
    const sheet = JSON.parse(modelCalls(r)[0].body).messages[1].content;
    return sheet.split("\n").filter((l) => l.startsWith("- nycparks:")).map((l) => l.split(" · ")[0]);
  };
  const asked = await ask("any comedy shows this week?");   // "this weekend" also sets a window now, and Thursday is outside it
  assert.equal(asked[0], "- nycparks:late");
  assert.equal(asked.length, 40);
  const other = await ask("Find me something outside");
  assert.ok(!other.includes("- nycparks:late"));
  assert.equal(other[0], "- nycparks:p1");
});

test("skills: every playbook rides along, the question's keyword match is a one-line hint; nova.skill logs the id only", async () => {
  const sys = async (text) => {
    const r = await call({ request: post({ text, history: [] }) });
    return { r, system: JSON.parse(modelCalls(r)[0].body).messages[0].content, skill: r.logs.filter((l) => l.name === "nova.skill") };
  };
  const coming = await sys("What's coming up for me this week?");
  assert.ok(coming.system.startsWith(prompt.SYSTEM + "\n\nYOUR SKILLS."));
  skills.SKILLS.forEach((k) => assert.ok(coming.system.includes("SKILL: " + k.name + "\n" + k.playbook), k.id));
  assert.ok(coming.system.endsWith("match the skill \"" + skills.SKILLS.find((s) => s.id === "whats-coming-up").name + "\". Use it if it fits the conversation; a skill already in progress comes first."));
  assert.deepEqual(coming.skill, [{ name: "nova.skill", details: { id: "whats-coming-up" } }]);

  const friend = RICK_SHEET.friends[0];
  const plan = await sys("I want to see " + friend.firstName + " \u2014 what should we go to together?");
  assert.ok(plan.system.includes("match the skill \"" + skills.SKILLS.find((s) => s.id === "plan-with-friend").name + "\""));
  assert.deepEqual(plan.skill, [{ name: "nova.skill", details: { id: "plan-with-friend" } }]);

  const find = await sys("Find me something fun and cheap to do this weekend.");
  assert.deepEqual(find.skill, [{ name: "nova.skill", details: { id: "find-something" } }]);

  // No match: every skill, no hint, and the log says "none" (no text in it).
  const none = await sys("Tell me a joke");
  assert.ok(none.system.startsWith(prompt.SYSTEM + "\n\nYOUR SKILLS."));
  assert.ok(!none.system.includes("match the skill"));
  assert.deepEqual(none.skill, [{ name: "nova.skill", details: { id: "none" } }]);
  assert.deepEqual(JSON.parse(modelCalls(none.r)[0].body).messages, prompt.buildMessages({ sheet: RICK_SHEET.text, history: [], text: "Tell me a joke", skills: skills.SKILLS }));
  assert.ok(!JSON.stringify(none.skill).includes("joke"));
});

test("skills: plan-with-friend adds the friend's shared interests to the local-event match, so a matching event behind 45 sooner ones reaches the top of the sheet", async () => {
  const row = (id, title, hours) => ({ source: "nycparks", source_id: id, title, starts_at: new Date(NOW.getTime() + hours * 3600000).toISOString(),
    ends_at: null, venue: "A park", url: "https://example.org/" + id, is_free: true, min_price_cents: 0, last_seen_at: "2026-12-05T10:00:00+00:00" });
  const rows = [];
  for (let i = 1; i <= 45; i++) rows.push(row("p" + i, "Park walk " + i, i));
  rows.push(row("late", "Rooftop trivia night", 120));
  const friend = RICK_SHEET.friends.find((f) => f.sharedInterests.includes("trivia"));
  assert.ok(friend, "Rick has a friend who shares trivia");
  const firstLocal = async (text) => {
    const r = await call({ request: post({ text, history: [] }), fetchOpts: { localRows: rows } });
    const sheet = JSON.parse(modelCalls(r)[0].body).messages[1].content;
    return sheet.split("\n").filter((l) => l.startsWith("- nycparks:"))[0].split(" \u00b7 ")[0];
  };
  assert.equal(await firstLocal("I want to see " + friend.firstName + " \u2014 what should we go to together?"), "- nycparks:late");
  assert.equal(await firstLocal("Find me something outside"), "- nycparks:p1");
});

test("skills: a question with a time word puts the asked window on the sheet's local heading; one without leaves the heading as it was", async () => {
  const headOf = async (text) => {
    const r = await call({ request: post({ text, history: [] }) });
    return JSON.parse(modelCalls(r)[0].body).messages[1].content.split("\n").find((l) => l.startsWith("OTHER LOCAL EVENTS"));
  };
  assert.equal(await headOf("Find me something fun"), "OTHER LOCAL EVENTS (not in the app)");
  assert.equal(await headOf("Find me something fun and cheap to do this weekend."),
    "OTHER LOCAL EVENTS (not in the app) (asked about this weekend: Sat, Dec 5, 3:00 PM to Mon, Dec 7, 12:00 AM)");
});

test("a database read that fails (an error status, a body that is not a list, or a fetch that throws quoting the token): 502, and no model call", async () => {
  const failures = [
    { records: () => json(500, { message: "boom" }) },
    { local: () => json(200, { not: "a list" }) },
    { records: () => { throw new Error("socket hang up, Bearer " + TOKEN + " apikey " + APIKEY); } }
  ];
  for (const fetchOpts of failures) {
    const r = await call({ fetchOpts });
    assertJsonError(r, 502);
    assert.equal(modelCalls(r).length, 0);
    assert.ok(!r.text.includes(TOKEN) && !r.text.includes(APIKEY) && !JSON.stringify(r.logs).includes(TOKEN));
  }
});

test("memory stores both turns after a full reply, before done", async () => {
  const r = await call();
  const writes = dbCalls(r).filter(c => c.method === "POST" && new URL(c.url).pathname.endsWith("/nova_messages"));
  assert.equal(writes.length, 1);
  const rows = JSON.parse(writes[0].body);
  const reply = events(r.text).filter(e => e.event === "text").map(e => e.data.text).join("");
  assert.deepEqual(rows.map(row => [row.role, row.text, row.user_id]), [["user", QUESTION, USER_ID], ["assistant", reply, USER_ID]]);
  assert.equal(events(r.text).at(-1).event, "done");
  assert.ok(dbCalls(r).some(c => c.method === "PATCH" && JSON.parse(c.body).last_active_at === NOW.toISOString()));
});

test("memory stored transcript replaces body.history when present", async () => {
  const history = [{ from: "me", text: "stored question" }, { from: "agent", text: "stored reply" }];
  const r = await call({ request: post({ text: QUESTION, history: [{ from: "me", text: "browser history" }] }), fetchOpts: {
    memoryRows: history.slice().reverse().map((r, i) => ({ id: 2 - i, user_id: USER_ID, role: r.from === "me" ? "user" : "assistant", text: r.text }))
  } });
  assert.deepEqual(JSON.parse(modelCalls(r)[0].body).messages, prompt.buildMessages({ sheet: RICK_SHEET.text, history, text: QUESTION, skill: SKILL_OF(QUESTION), skills: skills.SKILLS }));
});

test("memory write failure preserves the full reply and logs only stage and status", async () => {
  const r = await call({ fetchOpts: { memory: (u, init) => {
    if (u.pathname.endsWith("/nova_messages") && init.method === "POST") return json(503, { message: "private failure" });
    if (init.method === "POST") return json(201, [{ id: "nova-session", user_id: USER_ID }]);
    return json(200, []);
  } } });
  assert.equal(events(r.text).at(-1).event, "done");
  assert.equal(r.text, (await call()).text);
  assert.deepEqual(r.logs.filter(l => l.name === "nova.memory_failed"), [{ name: "nova.memory_failed", details: { stage: "record", status: 503 } }]);
});

test("a foreign records row stops Nova with 500 and a content-free breach log", async () => {
  const r = await call({ fetchOpts: { records: () => json(200, [{ user_id: "foreign-user", kind: "profile", id: "me", body: { name: "private name" } }]) } });
  assert.deepEqual(assertJsonError(r, 500), { message: "Nova stopped to protect your data.", next_step: "Try again; if it repeats, report it." });
  assert.equal(modelCalls(r).length, 0);
  assert.deepEqual(r.logs.filter(l => l.name === "nova.isolation_breach"), [{ name: "nova.isolation_breach", details: { table: "records", op: "read", foreign: 1 } }]);
  assert.ok(!JSON.stringify([r.text, r.logs]).includes("private name"));
});

test("memory isolation breaches stop before streaming and replace done with one error during recording", async () => {
  for (const stage of ["session", "transcript", "record"]) {
    const r = await call({ fetchOpts: { memory: (u, init) => {
      const target = stage === "session" ? u.pathname.endsWith("/nova_sessions") && init.method === "GET" && u.searchParams.get("closed_at") === "is.null"
        : u.pathname.endsWith("/nova_messages") && init.method === (stage === "record" ? "POST" : "GET");
      if (target) return json(200, [{ user_id: "foreign", text: "private" }]);
      if (init.method === "POST") return json(201, [{ id: "nova-session", user_id: USER_ID }]);
      return json(200, []);
    } } });
    if (stage === "record") {
      assert.equal(r.res.status, 200);
      assert.deepEqual(events(r.text).filter(e => ["done", "error"].includes(e.event)), [{ event: "error", data: { message: "Nova stopped to protect your data.", next_step: "Try again; if it repeats, report it." } }]);
    } else assertJsonError(r, 500);
    assert.equal(r.logs.filter(l => l.name === "nova.isolation_breach").length, 1);
    assert.equal(r.logs.filter(l => l.name === "nova.memory_failed").length, 0);
  }
});

test("memory session and transcript failures fall back to browser history without breaking the reply", async () => {
  for (const stage of ["session", "transcript"]) {
    const history = [{ from: "me", text: "browser context" }];
    const r = await call({ request: post({ text: QUESTION, history }), fetchOpts: { memory: (u, init) => {
      if (stage === "session" ? u.pathname.endsWith("/nova_sessions") : u.pathname.endsWith("/nova_messages")) return json(503, {});
      if (init.method === "POST") return json(201, [{ id: "nova-session", user_id: USER_ID }]);
      return json(200, []);
    } } });
    assert.equal(events(r.text).at(-1).event, "done");
    assert.deepEqual(JSON.parse(modelCalls(r)[0].body).messages, prompt.buildMessages({ sheet: RICK_SHEET.text, history, text: QUESTION, skill: SKILL_OF(QUESTION), skills: skills.SKILLS }));
    assert.ok(r.logs.some(l => l.name === "nova.memory_failed" && l.details.stage === stage && l.details.status === 503));
  }
});

/* ---------- the stream ---------- */

test("Rick end to end: his rows through the fact sheet, the recorded stream through the real adapter, the parser and toSse, in the exact wire format", async () => {
  const r = await call();
  assert.equal(r.res.status, 200);
  assertCors(r.res);
  assert.match(r.res.headers.get("content-type"), /^text\/event-stream/);

  // The model was sent Rick's own sheet: rows to saved data to sheet loses nothing.
  assert.deepEqual(JSON.parse(modelCalls(r)[0].body).messages, prompt.buildMessages({ sheet: RICK_SHEET.text, history: [], text: QUESTION, skill: SKILL_OF(QUESTION), skills: skills.SKILLS }));

  // The fixed thinking lines from the sheet's counts come first, exactly.
  assert.ok(r.text.startsWith(LEAD.map((text) => "event: thinking\ndata: " + JSON.stringify({ text }) + "\n\n").join("")), r.text.slice(0, 400));

  const ev = events(r.text);
  const kinds = ev.map((e) => e.event);
  const firstText = kinds.indexOf("text");
  assert.ok(firstText > LEAD.length, "the model's own thinking follows the fixed lines");
  assert.ok(kinds.lastIndexOf("thinking") < firstText, "all thinking before the first text");
  ev.filter((e) => e.event === "thinking" || e.event === "text").forEach((e) => {
    assert.deepEqual(Object.keys(e.data), ["text"]);
    assert.ok(e.data.text.length > 0 && !/\[\[|\]\]/.test(e.data.text), JSON.stringify(e.data));
  });
  assert.deepEqual(ev.filter((e) => e.event === "card").map((e) => e.data), [{ kind: "progress" }, { kind: "event", commitmentId: "sample-next" }]);
  assert.ok(kinds.lastIndexOf("card") > kinds.lastIndexOf("text"), "the backfilled event card comes after the text");
  assert.deepEqual(kinds.filter((k) => k === "done" || k === "error"), ["done"]);
  assert.ok(r.text.endsWith("event: done\ndata: {}\n\n"));

  // The whole wire is the parser's events, in order, through toSse, then done.
  const expected = novaReply.parseAll(await adapterEvents(FIXTURE), { kinds: RICK_SHEET.kinds, leadingThinking: LEAD })
    .map(novaReply.toSse).join("") + novaReply.toSse({ type: "done" });
  assert.equal(r.text, expected);
});

test("a new user with no saved rows: 200, the fixed lines say 0, and the reply ends in done", async () => {
  const r = await call({ fetchOpts: { records: () => json(200, []) } });
  assert.equal(r.res.status, 200, r.text);
  const ev = events(r.text);
  assert.deepEqual(ev.slice(0, 3).map((e) => e.data.text), [
    "Read your 0 past events and 0 upcoming events.\n",
    "Looked at 0 suggestions for this week and 0 local events.\n",
    "Checked your 0 friends and your time at 0 groups.\n"
  ]);
  assert.equal(ev[ev.length - 1].event, "done");
});

test("no model configured (OPENROUTER_API_KEY missing): the stream ends with one error event from the adapter, and no text", async () => {
  let expected;
  try { for await (const e of model.stream({ messages: [{ role: "user", content: "x" }] }, { env: {}, fetch: () => {}, setTimeout, clearTimeout })) void e; }
  catch (e) { expected = { message: e.message, next_step: e.next_step, code: e.code }; }
  assert.equal(expected.code, "not_configured");

  const r = await call({ env: NO_MODEL_ENV });
  assert.equal(r.res.status, 200);
  assertCors(r.res);
  const ev = events(r.text);
  assert.deepEqual(ev.slice(0, LEAD.length).map((e) => e.data.text), LEAD);
  assert.deepEqual(ev.filter((e) => e.event === "error").map((e) => e.data), [{ message: expected.message, next_step: expected.next_step }]);
  assert.equal(ev[ev.length - 1].event, "error");
  assert.equal(ev.filter((e) => e.event === "text" || e.event === "done").length, 0);
  assert.equal(modelCalls(r).length, 0);
});

test("a model failure after the first byte: one error event, then the stream closes", async () => {
  const blocks = FIXTURE.split("\n\n");
  const firstText = blocks.findIndex((b) => /"content":"[^"]+"/.test(b));
  const head = blocks.slice(0, firstText + 3).join("\n\n") + "\n\n";
  const primary = () => {
    let sent = false;   // the head is read first; the next read fails (an errored stream drops what is queued)
    return new Response(new ReadableStream({
      pull(c) {
        if (!sent) { sent = true; c.enqueue(new TextEncoder().encode(head)); }
        else c.error(new Error("connection reset by peer"));
      }
    }), { status: 200, headers: { "content-type": "text/event-stream" } });
  };

  const r = await call({ fetchOpts: { primary } });
  const ev = events(r.text);
  assert.ok(ev.some((e) => e.event === "text"), "the failure came after the reply had started");
  const errors = ev.filter((e) => e.event === "error");
  assert.equal(errors.length, 1);
  assert.deepEqual(Object.keys(errors[0].data).sort(), ["message", "next_step"]);
  assert.match(errors[0].data.message, /dropped the connection/);
  assert.equal(ev[ev.length - 1].event, "error");
  assert.equal(ev.filter((e) => e.event === "done").length, 0);
  assert.ok(r.logs.some((l) => l.name === "nova.reply_failed" && l.details.code === "upstream_failed"), JSON.stringify(r.logs));
});

test("the real deepseek-v4-flash stream through handle: the wire carries the text and exactly one done", async () => {
  const r = await call({ fetchOpts: { primary: () => sseResponse(DEEPSEEK_FIXTURE) } });
  assert.equal(r.res.status, 200);
  const ev = events(r.text);
  assert.ok(ev.filter((e) => e.event === "text").map((e) => e.data.text).join("").trim().length > 0);
  assert.equal(ev.filter((e) => e.event === "error").length, 0);
  assert.equal(ev.filter((e) => e.event === "done").length, 1);
  assert.equal(ev[ev.length - 1].event, "done");
  assert.deepEqual(askedModels(r), [model.QWEN_MODEL]);
  assert.ok(r.logs.some((l) => l.name === "nova.reply_done" && l.details.provider === "qwen" && !("primary_failed" in l.details)), JSON.stringify(r.logs));
});

test("the primary answers 429 and the backup is up: the text arrives, one done, and nova.reply_done logs primary_failed", async () => {
  const backup = 'data: {"choices":[{"delta":{"content":"Choir practice is on Tuesday."},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
  const r = await call({ fetchOpts: { primary: () => json(429, { error: "slow down " + OPENROUTER }), deepseek: () => sseResponse(backup) } });
  const ev = events(r.text);
  assert.deepEqual(askedModels(r), [model.QWEN_MODEL, model.DEEPSEEK_MODEL]);
  assert.equal(ev.filter((e) => e.event === "text").map((e) => e.data.text).join(""), "Choir practice is on Tuesday.");
  assert.deepEqual(ev.filter((e) => e.event === "done" || e.event === "error").map((e) => e.event), ["done"]);
  const done = r.logs.filter((l) => l.name === "nova.reply_done");
  assert.equal(done.length, 1);
  assert.equal(done[0].details.provider, "deepseek");
  assert.equal(done[0].details.primary_failed, "status 429");
});

test("a card id that is not on the sheet reaches deps.log and makes no card", async () => {
  assert.equal(FIXTURE.split("progress]]").length, 2, "the recording carries [[progress]] once");
  const raw = FIXTURE.replace("progress]]", "event:not-on-ricks-sheet]]");
  const r = await call({ fetchOpts: { primary: () => sseResponse(raw) } });
  assert.ok(r.logs.some((l) => l.name === "nova_reply.unknown_id" && l.details.kind === "event" && l.details.id === "not-on-ricks-sheet"), JSON.stringify(r.logs));
  assert.deepEqual(events(r.text).filter((e) => e.event === "card").map((e) => e.data), [{ kind: "event", commitmentId: "sample-next" }]);
});

/* ---------- a reply with no text ---------- */

test("the real length-empty reply as the primary's with the backup also thinking-only: the wire ends in exactly one error {message, next_step}, no done and no text", async () => {
  const r = await call({ fetchOpts: { primary: () => sseResponse(LENGTH_EMPTY), deepseek: () => sseResponse(LENGTH_EMPTY) } });
  assert.equal(r.res.status, 200);
  const ev = events(r.text);
  const errors = ev.filter((e) => e.event === "error");
  assert.equal(errors.length, 1);
  assert.deepEqual(Object.keys(errors[0].data).sort(), ["message", "next_step"]);
  assert.match(errors[0].data.message, /length/);
  assert.ok(errors[0].data.next_step.trim().length > 0);
  assert.equal(ev[ev.length - 1].event, "error");
  assert.equal(ev.filter((e) => e.event === "done" || e.event === "text" || e.event === "card").length, 0);
  assert.ok(ev.filter((e) => e.event === "thinking").length > LEAD.length, "the model's thinking was streamed first");
  assert.deepEqual(askedModels(r), [model.QWEN_MODEL, model.DEEPSEEK_MODEL]);
  assert.ok(r.logs.some((l) => l.name === "nova.reply_failed" && l.details.code === "no_reply"), JSON.stringify(r.logs));
});

test("the real length-empty reply as the primary's with the backup: one line says the backup is being asked, then its text and one done", async () => {
  const backup = 'data: {"choices":[{"delta":{"content":"Choir practice is on Tuesday."},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
  const r = await call({ fetchOpts: { primary: () => sseResponse(LENGTH_EMPTY), deepseek: () => sseResponse(backup) } });
  const ev = events(r.text);
  assert.deepEqual(askedModels(r), [model.QWEN_MODEL, model.DEEPSEEK_MODEL]);
  assert.equal(ev.filter((e) => e.event === "text").map((e) => e.data.text).join(""), "Choir practice is on Tuesday.");
  assert.deepEqual(ev.filter((e) => e.event === "done" || e.event === "error").map((e) => e.event), ["done"]);
  assert.equal(ev[ev.length - 1].event, "done");
  const thinking = ev.filter((e) => e.event === "thinking").map((e) => e.data.text).join("");
  assert.match(thinking, /\nAsking the backup model\.$/, "the backup line stands on its own line, last in the thinking");
  assert.ok(r.logs.some((l) => l.name === "nova.reply_done" && l.details.provider === "deepseek" && l.details.finish === "stop"), JSON.stringify(r.logs));
});

/* A stand-in model: yields the given adapter events. */
const fakeModel = (list) => ({ stream: async function* () { for (const e of list) yield e; } });

test("the handler guard: a model that yields only thinking and then done ends in one error event and logs nova.empty_reply, names only", async () => {
  const r = await call({ model: fakeModel([{ kind: "thinking", text: "Hmm, let me think." }, { kind: "done", provider: "qwen", model: "test-model", finish: "length" }]) });
  const ev = events(r.text);
  const errors = ev.filter((e) => e.event === "error");
  assert.equal(errors.length, 1);
  assert.deepEqual(Object.keys(errors[0].data).sort(), ["message", "next_step"]);
  assert.ok(errors[0].data.message.trim() && errors[0].data.next_step.trim());
  assert.equal(ev[ev.length - 1].event, "error");
  assert.equal(ev.filter((e) => e.event === "done" || e.event === "text").length, 0);
  const logged = r.logs.filter((l) => l.name === "nova.empty_reply");
  assert.deepEqual(logged.map((l) => l.details), [{ provider: "qwen", model: "test-model", finish: "length" }]);
  assert.ok(!JSON.stringify(r.logs).includes("let me think"), "no text in the log");
  assert.ok(!r.logs.some((l) => l.name === "nova.reply_done"));
});

test("the handler guard leaves alone a reply that is only a marker making a card: done, no error", async () => {
  const r = await call({ model: fakeModel([{ kind: "text", text: "[[progress]]" }, { kind: "done", provider: "qwen", model: "test-model", finish: "stop" }]) });
  const ev = events(r.text);
  assert.deepEqual(ev.filter((e) => e.event === "card").map((e) => e.data), [{ kind: "progress" }]);
  assert.deepEqual(ev.filter((e) => e.event === "done" || e.event === "error").map((e) => e.event), ["done"]);
  assert.ok(!r.logs.some((l) => l.name === "nova.empty_reply"));
});

test("stopping: when the browser cancels the response, the model stream is cancelled too", async () => {
  let cancelled = false;
  const blocks = FIXTURE.split("\n\n").map((b) => b + "\n\n");
  const primary = () => {
    let i = 0;
    return new Response(new ReadableStream({
      pull(c) { if (i < blocks.length) c.enqueue(new TextEncoder().encode(blocks[i++])); else c.close(); },
      cancel() { cancelled = true; }
    }), { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  const s = stub({ primary });
  const res = await handler.handle(post(), { env: ENV, fetch: s.fetch, now: NOW, log: () => {}, model });
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let seen = "";
  while (!/event: text\n/.test(seen)) {   // the model has started to answer
    const chunk = await reader.read();
    assert.ok(!chunk.done, "the reply ended before any text");
    seen += decoder.decode(chunk.value);
  }
  assert.match(seen, /^event: thinking/);
  assert.ok(!cancelled);
  await reader.cancel();
  for (let i = 0; i < 20 && !cancelled; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(cancelled, "the primary stream was left running");
});

test("no key appears in any response, event or log line, on any path", async () => {
  const runs = [
    await call(),
    await call({ env: NO_MODEL_ENV }),
    await call({ fetchOpts: { auth: () => json(401, { msg: "invalid JWT " + TOKEN }) } }),
    await call({ fetchOpts: { auth: () => { throw new Error("tls error, Bearer " + TOKEN); } } }),
    await call({ fetchOpts: { records: () => json(500, { hint: APIKEY }) } }),
    await call({ fetchOpts: { primary: () => json(500, { error: "bad key " + OPENROUTER }) } }),
    await call({ request: post("{not json " + TOKEN) })
  ];
  runs.forEach((r, i) => {
    const seen = r.text + JSON.stringify([...r.res.headers.entries()]) + JSON.stringify(r.logs);
    for (const [name, value] of Object.entries(KEYS)) assert.ok(!seen.includes(value), name + " leaked in run " + i);
  });
});

/* ---------- index.js, loaded the way Deno loads it ---------- */

const BOOT = `
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const input = JSON.parse(readFileSync(0, "utf8"));
const RealDate = Date;
const FIXED = RealDate.parse(input.now);
globalThis.Date = class extends RealDate {          // the clock reads the recording's moment
  constructor(...a) { if (a.length === 0) super(FIXED); else super(...a); }
  static now() { return FIXED; }
};
const logs = [];
console.log = (line) => logs.push(line);
let served = null;
globalThis.Deno = { env: { get: (name) => input.env[name] }, serve: (fn) => { served = fn; } };
const sent = [];
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(url);
  if (u.pathname === "/auth/v1/user") return Response.json({ id: input.userId });
  if (u.pathname === "/rest/v1/records") return Response.json(Number(u.searchParams.get("offset")) ? [] : input.rows);
  if (u.pathname === "/rest/v1/local_events") return Response.json([]);
  if (u.pathname === "/rest/v1/user_profile") return Response.json([]);
  if (u.pathname.startsWith("/rest/v1/nova_")) {
    if (init.method === "POST") {
      const rows = JSON.parse(init.body);
      return Response.json((Array.isArray(rows) ? rows : [rows]).map(r => ({ id: "nova-session", ...r })));
    }
    if (init.method === "PATCH") return Response.json([{ user_id: input.userId, ...JSON.parse(init.body) }]);
    return Response.json([]);
  }
  if (String(url) === input.openrouterUrl) { sent.push(JSON.parse(init.body)); return new Response(input.fixture, { status: 200 }); }
  throw new Error("unexpected fetch " + url);
};
await import(pathToFileURL(join(process.env.NOVA_DIR, "supabase", "functions", "nova", "index.js")).href);
const preflight = await served(new Request(input.fnUrl, { method: "OPTIONS" }));
const res = await served(new Request(input.fnUrl, { method: "POST", headers: input.headers, body: JSON.stringify(input.body) }));
const sse = await res.text();
process.stdout.write(JSON.stringify({ zone: Intl.DateTimeFormat().resolvedOptions().timeZone, preflight: preflight.status, status: res.status, sse, sent, logs }));
`;

test("index.js boots as Deno loads it (strict ES modules, under UTC, the shim first) and sends the model Rick's sheet in New York time", () => {
  const fnDir = path.join("supabase", "functions", "nova");
  const index = fs.readFileSync(path.join(ROOT, fnDir, "index.js"), "utf8");
  const specs = [...index.matchAll(/^import\s+"([^"]+)";/gm)].map((m) => m[1]);
  assert.deepEqual(specs.slice(0, 2), ["./shim.js", "./ny-date.js"], "the window shim, then the New York clock, before any shared file");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nova-esm-"));
  try {
    for (const rel of [path.join(fnDir, "index.js"), ...specs.map((s) => path.join(fnDir, s))]) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.copyFileSync(path.join(ROOT, rel), path.join(dir, rel));
    }
    fs.writeFileSync(path.join(dir, "package.json"), '{ "type": "module" }\n');   // every .js is a strict ES module, as in Deno
    const input = {
      now: NOW.toISOString(), userId: USER_ID, fnUrl: FN_URL, openrouterUrl: model.OPENROUTER_URL, fixture: FIXTURE,
      rows: ROWS.filter((r) => READ_KINDS.includes(r.kind)), env: { SUPABASE_URL: SB, OPENROUTER_API_KEY: OPENROUTER },
      headers: { authorization: "Bearer " + TOKEN, apikey: APIKEY, "content-type": "application/json" },
      body: { text: QUESTION, history: [] }
    };
    const out = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", BOOT], {
      input: JSON.stringify(input), env: { ...process.env, TZ: "UTC", NOVA_DIR: dir }, encoding: "utf8"
    }));
    assert.equal(out.zone, "UTC");
    assert.equal(out.preflight, 204);
    assert.equal(out.status, 200);
    assert.equal(out.sent.length, 1);
    assert.deepEqual(out.sent[0].messages, prompt.buildMessages({ sheet: RICK_SHEET.text, history: [], text: QUESTION, skill: SKILL_OF(QUESTION), skills: skills.SKILLS }));
    assert.ok(out.sse.startsWith(novaReply.toSse({ type: "thinking", text: LEAD[0] })));
    assert.ok(out.sse.endsWith("event: done\ndata: {}\n\n"));
    out.logs.forEach((line) => { JSON.parse(line); for (const value of Object.values(KEYS)) assert.ok(!line.includes(value), line); });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("handler recalls a profile into WHAT YOU REMEMBER without logging private text", async () => {
  const marker = "PRIVATE-RECALL-PROFILE-193";
  const r = await call({ fetchOpts: { profile: () => json(200, [{ user_id: USER_ID, profile: "- " + marker, sessions_summarized: 2 }]) } });
  const messages = JSON.parse(modelCalls(r)[0].body).messages;
  assert.match(messages[2].content, /WHAT YOU REMEMBER/);
  assert.ok(messages[2].content.includes(marker));
  assert.equal(events(r.text).at(-1).event, "done");
  assert.ok(!JSON.stringify(r.logs).includes(marker));
});

test("handler a never-resolving closeOut starts the reply after a fake six-second deadline and hands off the promise", async () => {
  const background = [], timers = [];
  const r = await call({ fetchOpts: { memory: (u, init) => {
    if (init.method === "PATCH" && u.searchParams.get("closed_at") === "is.null") return new Promise(() => {});
    if (init.method === "POST") return json(201, [{ user_id: USER_ID, id: "session" }]);
    return json(200, []);
  } }, overrides: {
    setTimeout: (fn, ms) => { timers.push(ms); if (ms === 6000) queueMicrotask(fn); return 1; },
    clearTimeout: () => {}, background: p => background.push(p)
  } });
  assert.ok(timers.includes(6000));
  assert.equal(background.length, 1);
  assert.ok(background[0] instanceof Promise);
  assert.equal(events(r.text).at(-1).event, "done");
});

test("handler a model failure inside closeOut does not fail the reply or log transcript text", async () => {
  const marker = "PRIVATE-SUMMARY-TRANSCRIPT-374";
  const r = await call({ model: { stream: model.stream, complete: async () => { throw new Error(marker); } }, fetchOpts: {
    memory: (u, init) => {
      if (init.method === "GET" && u.pathname.endsWith("/nova_sessions") && u.searchParams.get("summary") === "is.null") return json(200, [{ user_id: USER_ID, id: "closed", summary_attempts: 0 }]);
      if (init.method === "GET" && u.pathname.endsWith("/nova_messages") && u.searchParams.get("session_id") === "eq.closed") return json(200, [{ user_id: USER_ID, role: "user", text: marker }]);
      if (init.method === "POST") return json(201, [{ user_id: USER_ID, id: "session" }]);
      return json(200, []);
    }
  } });
  assert.equal(events(r.text).at(-1).event, "done");
  assert.ok(r.logs.some(l => l.name === "nova.memory_failed" && l.details.stage === "summary"));
  assert.ok(!JSON.stringify(r.logs).includes(marker));
});

test("handler recall outage gives empty memory and logs the recall stage", async () => {
  const r = await call({ fetchOpts: { profile: () => json(503, {}) } });
  assert.equal(events(r.text).at(-1).event, "done");
  assert.ok(r.logs.some(l => l.name === "nova.memory_failed" && l.details.stage === "recall"));
  assert.ok(!JSON.parse(modelCalls(r)[0].body).messages.slice(1).some(m => m.content.includes("WHAT YOU REMEMBER")));
});

test("handler closeOut and recall isolation breaches return PROTECT instead of memory fallback", async () => {
  for (const at of [1, 2]) {
    let reads = 0;
    const r = await call({ fetchOpts: { profile: () => json(200, ++reads === at ? [{ user_id: "foreign", profile: "private" }] : []) } });
    assert.equal(r.res.status, 500);
    assert.equal(JSON.parse(r.text).message, "Nova stopped to protect your data.");
    assert.ok(r.logs.some(l => l.name === "nova.isolation_breach"));
  }
});

test("handler background closeOut isolation breach emits one PROTECT error while streaming, without a background hook", async () => {
  const s = stub();
  let release, profileReads = 0;
  const logs = [];
  const res = await handler.handle(post(), {
    env: ENV, now: NOW, model, log: (name, details) => logs.push({ name, details }),
    setTimeout: (fn, ms) => { if (ms === 6000) queueMicrotask(fn); return 1; }, clearTimeout: () => {},
    fetch: (url, init) => {
      if (new URL(url).pathname.endsWith("/user_profile") && ++profileReads === 1) {
        return new Promise(resolve => { release = () => resolve(json(200, [{ user_id: "foreign", profile: "private" }])); });
      }
      return s.fetch(url, init);
    }
  });
  assert.equal(res.status, 200);
  assert.equal(typeof release, "function");
  release();
  await new Promise(resolve => setImmediate(resolve));
  const wire = events(await res.text());
  assert.deepEqual(wire.filter(e => ["done", "error"].includes(e.event)), [{ event: "error", data: { message: "Nova stopped to protect your data.", next_step: "Try again; if it repeats, report it." } }]);
  assert.ok(logs.some(l => l.name === "nova.isolation_breach"));
  assert.ok(!logs.some(l => l.name === "nova.memory_failed"));
});

test("handler calls timers unbound, as Deno requires (a timer called as deps.setTimeout throws Illegal invocation)", async () => {
  "use strict";
  const strictTimer = (real) => function (...args) {
    if (this !== undefined && this !== globalThis) throw new TypeError("Illegal invocation");
    return real(...args);
  };
  const r = await call({ overrides: { setTimeout: strictTimer(setTimeout), clearTimeout: strictTimer(clearTimeout) } });
  assert.equal(r.res.status, 200);
  assert.equal(events(r.text).at(-1).event, "done");
});

test("handler selects core for advice and small talk, full for playbooks that need local events", async () => {
  for (const [text, full] of [["how do I make friends?", false], ["hello there", false],
    ["What's coming up for me this week?", false], ["I'm too tired for choir tonight", true],
    ["Find me something fun", true], ["I want to see " + RICK_SHEET.friends[0].firstName, true]]) {
    const r = await call({ request: post({ text, history: [] }) });
    const sheet = JSON.parse(modelCalls(r)[0].body).messages[1].content;
    assert.equal(sheet.includes("OTHER LOCAL EVENTS"), full, text);
    if (!full) assert.ok(Buffer.byteLength(sheet.split("\n\n").slice(1).join("\n\n")) <= 2048, text);
  }
});

test("handler keeps the full sheet mid-conversation when a recent user turn routed to a full-sheet skill (PR 111 sticky skills)", async () => {
  const bail = [{ from: "me", text: "I'm too tired for choir tonight" }, { from: "agent", text: "You rated it great last time." }];
  const advice = [{ from: "me", text: "how do I make friends?" }, { from: "agent", text: "Start small." }];
  for (const [history, full] of [[bail, true], [advice, false]]) {
    const r = await call({ request: post({ text: "no, I really can't", history }) });
    const sheet = JSON.parse(modelCalls(r)[0].body).messages[1].content;
    assert.equal(sheet.includes("OTHER LOCAL EVENTS"), full, JSON.stringify(history[0].text));
  }
});

const toolCall = (name, args = {}, id = "c1") => ({ id, name, arguments: JSON.stringify(args) });
function loopingModel(turn) {
  const requests = [];
  return { requests, stream: async function* (request) {
    requests.push(structuredClone(request));
    yield* turn(requests.length, request);
    yield { kind: "done", provider: "qwen", model: "test-model", finish: "stop" };
  } };
}

test("tool loop sends results to the next turn, emits safe thinking and keeps earlier text and tool markers", async () => {
  const m = loopingModel(function* (n, request) {
    if (n === 1) {
      yield { kind: "text", text: "Let me check. " };
      yield { kind: "tool_calls", calls: [toolCall("get_past_events", { limit: 2 })] };
    } else {
      assert.ok(request.messages.some(x => x.role === "assistant" && x.tool_calls[0].function.name === "get_past_events"));
      const result = request.messages.find(x => x.role === "tool");
      assert.equal(result.tool_call_id, "c1");
      assert.ok(result.content.includes("[[event:"));
      const marker = result.content.match(/\[\[event:[^\]]+\]\]/)[0];
      yield { kind: "text", text: "You went. " + marker };
    }
  });
  const r = await call({ model: m });
  assert.equal(m.requests.length, 2);
  const ev = events(r.text);
  assert.equal(ev.filter(e => e.event === "text").map(e => e.data.text).join(""), "Let me check. You went.");
  assert.ok(ev.some(e => e.event === "thinking" && e.data.text.includes("Checking your past events")));
  assert.ok(ev.some(e => e.event === "card" && e.data.kind === "event"));
  assert.equal(ev.at(-1).event, "done");
  const logged = r.logs.filter(x => x.name === "nova.tool");
  assert.equal(logged.length, 1);
  assert.deepEqual(Object.keys(logged[0].details).sort(), ["ms", "name", "ok"]);
  assert.equal(logged[0].details.name, "get_past_events");
  assert.equal(logged[0].details.ok, true);
});

test("tool loop allows three rounds then forces none and does not execute a fourth tool request", async () => {
  const m = loopingModel(function* (n, request) {
    if (n <= 3) yield { kind: "tool_calls", calls: [toolCall("get_progress", {}, "c" + n)] };
    else {
      assert.equal(request.tool_choice, "none");
      assert.equal(request.messages.filter(x => x.role === "tool").length, 3);
      yield { kind: "text", text: "You are making progress." };
    }
  });
  const r = await call({ model: m });
  assert.equal(m.requests.length, 4);
  assert.equal(r.logs.filter(x => x.name === "nova.tool").length, 3);
  assert.equal(events(r.text).at(-1).event, "done");
});

test("tool errors, malformed JSON and unknown tools return safe error content to the model", async () => {
  const m = loopingModel(function* (n, request) {
    if (n === 1) yield { kind: "tool_calls", calls: [
      toolCall("get_past_events", { user_id: "PRIVATE-ARG" }),
      { id: "c2", name: "get_progress", arguments: "PRIVATE-BAD-JSON" },
      toolCall("PRIVATE-UNKNOWN-NAME", {}, "c3")
    ] };
    else {
      const results = request.messages.filter(x => x.role === "tool");
      assert.equal(results.length, 3);
      for (const result of results) assert.equal(typeof JSON.parse(result.content).error, "string");
      yield { kind: "text", text: "Could you clarify?" };
    }
  });
  const r = await call({ model: m });
  assert.equal(m.requests.length, 2);
  assert.equal(events(r.text).at(-1).event, "done");
  assert.ok(r.logs.filter(x => x.name === "nova.tool").every(x => x.details.ok === false));
  assert.doesNotMatch(JSON.stringify(r.logs), /PRIVATE-/);
  assert.doesNotMatch(r.text, /PRIVATE-/);
});

test("private 1:1 text appears only in get_conversation tool content, never sheet or logs", async () => {
  const friend = RICK_SHEET.friends[0];
  const marker = "PRIVATE-CONVERSATION-RECALL-802";
  const rows = ROWS.concat([{ user_id: USER_ID, kind: "messages", id: "private", body: {
    id: "private", personId: friend.id, from: "them", text: marker, at: NOW.toISOString()
  } }]);
  const m = loopingModel(function* (n, request) {
    if (n === 1) {
      assert.ok(!JSON.stringify(request).includes(marker));
      yield { kind: "tool_calls", calls: [toolCall("get_conversation", { name: friend.id })] };
    } else {
      const containing = request.messages.filter(x => JSON.stringify(x).includes(marker));
      assert.equal(containing.length, 1);
      assert.equal(containing[0].role, "tool");
      yield { kind: "text", text: "Would you like help replying?" };
    }
  });
  const r = await call({ model: m, fetchOpts: { records: u => paged(u, byKind(u, rows)) } });
  assert.equal(m.requests.length, 2);
  assert.equal(events(r.text).at(-1).event, "done");
  assert.ok(!JSON.stringify(r.logs).includes(marker));
});

for (const name of ["get_signed_up", "get_past_events", "get_suggested", "get_local_events",
  "get_person", "get_conversation", "get_progress", "get_profile", "get_transcript"]) {
  test("handler PROTECT and breach log for tool isolation: " + name, async () => {
    const original = Empower.novaTools.create;
    Empower.novaTools.create = ctx => {
      const tool = original(ctx);
      return { definitions: tool.definitions, run: async function (toolName, args) {
        ctx.facts.records.push({ user_id: "foreign", kind: "profile", id: "me", body: { name: "PRIVATE-FOREIGN" } });
        return tool.run(toolName, args);
      } };
    };
    try {
      const args = name === "get_signed_up" ? { window: "all" }
        : name === "get_transcript" ? { which: "current" }
        : name === "get_person" || name === "get_conversation" ? { name: RICK_SHEET.friends[0].id } : {};
      const m = loopingModel(function* () { yield { kind: "tool_calls", calls: [toolCall(name, args)] }; });
      const r = await call({ model: m });
      assert.equal(m.requests.length, 1);
      const ev = events(r.text);
      assert.deepEqual(ev.filter(e => ["done", "error"].includes(e.event)), [{ event: "error", data: {
        message: "Nova stopped to protect your data.", next_step: "Try again; if it repeats, report it."
      } }]);
      assert.ok(r.logs.some(x => x.name === "nova.isolation_breach"));
      assert.ok(!JSON.stringify(r.logs).includes("PRIVATE-FOREIGN"));
    } finally { Empower.novaTools.create = original; }
  });
}

test("tool profile and transcript retrieval never log private content", async () => {
  const marker = "PRIVATE-ALL-MEMORY-TOOLS-814";
  const m = loopingModel(function* (n, request) {
    if (n === 1) yield { kind: "tool_calls", calls: [
      toolCall("get_profile"), toolCall("get_transcript", { which: "current", limit: 2 }, "c2")
    ] };
    else {
      const results = request.messages.filter(x => x.role === "tool");
      assert.equal(results.length, 2);
      assert.ok(results.every(x => x.content.includes(marker)));
      yield { kind: "text", text: "What would help today?" };
    }
  });
  const r = await call({ model: m, fetchOpts: {
    profile: () => json(200, [{ user_id: USER_ID, profile: marker }]),
    memory: (u, init) => {
      if (init.method === "GET" && u.pathname.endsWith("/nova_sessions") && u.searchParams.get("closed_at") === "is.null")
        return json(200, [{ user_id: USER_ID, id: "nova-session", last_active_at: NOW.toISOString() }]);
      if (init.method === "GET" && u.pathname.endsWith("/nova_messages"))
        return json(200, [{ user_id: USER_ID, role: "user", text: marker, created_at: NOW.toISOString() }]);
      if (init.method === "POST") return json(201, [{ user_id: USER_ID, id: "nova-session" }]);
      return json(200, []);
    }
  } });
  assert.equal(m.requests.length, 2);
  assert.equal(events(r.text).at(-1).event, "done");
  assert.ok(!JSON.stringify(r.logs).includes(marker));
});

test("web search: every model request offers OpenRouter's web search beside Nova's tools, and a search is logged by count only", async () => {
  const requests = [];
  const m = { requests, stream: async function* (request) {
    requests.push(structuredClone(request));
    yield { kind: "text", text: "Their site says midnight." };
    yield { kind: "done", provider: "qwen", model: "test-model", finish: "stop", searches: 1 };
  } };
  const r = await call({ model: m });
  const offered = requests[0].tools;
  assert.deepEqual(offered.at(-1), { type: "openrouter:web_search", parameters: { engine: "exa", max_results: 3 } });
  assert.ok(offered.slice(0, -1).every(t => t.type === "function"));
  const logged = r.logs.filter(x => x.name === "nova.web_search");
  assert.deepEqual(logged, [{ name: "nova.web_search", details: { count: 1, round: 0 } }]);
});
