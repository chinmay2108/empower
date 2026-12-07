process.env.TZ = "America/New_York";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const guardModule = require("../supabase/functions/nova/guard.js");
const memory = require("../supabase/functions/nova/memory.js");
const factSheet = require("../js/fact-sheet.js");
const GROUPS = require("../data/groups.js");
const POPULATION = require("../data/population.js");
const { sampleUser } = require("./contract/sample-user.js");
const NOW = new Date("2026-12-05T15:00:00-05:00");
const A = "owner-a", B = "owner-b", SECRET = "B_PRIVATE_MARKER";
const names = ["get_signed_up", "get_past_events", "get_suggested", "get_local_events", "get_person", "get_conversation", "get_progress", "get_profile", "get_transcript"];
function moduleUnderTest() {
  const sandbox = { window: { Empower: { factSheet, nova: require("../js/nova.js"), schedule: require("../js/schedule.js"), people: require("../js/people.js"), logic: require("../js/logic.js") } }, URLSearchParams, Date, Intl };
  vm.runInNewContext(fs.readFileSync(require.resolve("../supabase/functions/nova/tools.js"), "utf8"), sandbox);
  return sandbox.window.Empower.novaTools;
}
function fixture() {
  const snap = JSON.parse(JSON.stringify(sampleUser("rick", NOW)));
  delete snap.messages; delete snap.threadPosts;
  snap.passes = []; snap.hostedEvents = [];
  const friend = POPULATION.find(p => p.id === snap.connections[0].personId);
  const ownNames = snap.connections.map(c => POPULATION.find(p => p.id === c.personId)?.name.split(/\s+/)[0]);
  const outsider = POPULATION.find(p => !snap.connections.some(c => c.personId === p.id) && !ownNames.includes(p.name.split(/\s+/)[0]));
  const db = {
    records: [
      ...Array.from({ length: 25 }, (_, i) => ({ user_id: A, kind: "messages", id: "m" + i, body: { personId: friend.id, from: i % 2 ? "them" : "me", text: "A-message-" + i, at: new Date(NOW.getTime() + i * 1000).toISOString() } })),
      { user_id: A, kind: "messages", body: { personId: outsider.id, from: "them", text: "wrong-friend" } },
      { user_id: A, kind: "messages", body: { personId: friend.id, from: "app", text: "app-notice" } },
      { user_id: B, kind: "connections", body: { personId: outsider.id, note: SECRET } },
      { user_id: B, kind: "messages", body: { personId: friend.id, from: "them", text: SECRET } }
    ],
    nova_sessions: [{ user_id: A, id: "current", closed_at: null, last_active_at: NOW.toISOString() }, { user_id: A, id: "previous", closed_at: "2026-12-04T20:00:00Z", summary: "A-summary", summarized_at: "2026-12-04T21:00:00Z" }, { user_id: B, id: SECRET, closed_at: null, summary: SECRET }],
    nova_messages: [...Array.from({ length: 45 }, (_, i) => ({ user_id: A, id: i, session_id: "current", role: i % 2 ? "assistant" : "user", text: "A-turn-" + i })), { user_id: A, id: 50, session_id: "previous", role: "user", text: "previous-turn" }, { user_id: B, id: 51, session_id: "current", role: "user", text: SECRET }],
    user_profile: [{ user_id: A, profile: "A-profile" }, { user_id: B, profile: SECRET }]
  };
  const calls = [], logs = [];
  const fault = { table: null };
  const guard = guardModule.scoped({ url: "https://invalid", caller: {} }, {
    log: (name, detail) => logs.push({ name, detail }),
    fetch: async url => {
      const u = new URL(url), table = u.pathname.split("/").pop(), q = u.searchParams;
      calls.push({ table, q });
      let rows = db[table].filter(r => "eq." + r.user_id === q.get("user_id"));
      for (const [key, val] of q) {
        if (["user_id", "select", "order", "limit", "offset"].includes(key)) continue;
        if (val.startsWith("eq.")) rows = rows.filter(r => String(r[key]) === val.slice(3));
        if (val === "is.null") rows = rows.filter(r => r[key] == null);
        if (val === "not.is.null") rows = rows.filter(r => r[key] != null);
      }
      if (q.has("order")) {
        const [key, direction] = q.get("order").split(".");
        rows.sort((a, b) => (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0) * (direction === "desc" ? -1 : 1));
      }
      rows = rows.slice(Number(q.get("offset") || 0), Number(q.get("offset") || 0) + Number(q.get("limit") || 1000));
      if (fault.table === table) rows.push({ user_id: B, text: SECRET, body: { text: SECRET } });
      return Response.json(rows);
    }
  }, A);
  const facts = { snap, groups: GROUPS, population: POPULATION, localEvents: [{ source: "luma", source_id: "local-a", title: "A-local", starts_at: "2026-12-06T18:00:00Z", ends_at: "2026-12-06T20:00:00Z", energy: "low", category: "social", url: "https://example.invalid/local", is_free: true }], now: NOW, records: [{ user_id: A, kind: "profile", body: snap.profile }] };
  const sheet = factSheet.build(facts);
  const ctx = { snap, facts, guard, memory, now: NOW, kinds: sheet.kinds };
  const tools = moduleUnderTest().create(ctx);
  const args = name => name === "get_person" || name === "get_conversation" ? { name: friend.id } : name === "get_transcript" ? { which: "current" } : name === "get_signed_up" ? { window: "all" } : {};
  return { ...ctx, sheet, tools, args, friend, outsider, calls, logs, fault, db };
}
async function run(w, name, args = w.args(name)) { const raw = await w.tools.run(name, args); assert.equal(typeof raw, "string"); assert.ok(raw.length <= 6000); return JSON.parse(raw); }

test("nine strict function schemas reject ownership and arbitrary keys, invalid types/ranges", async () => {
  const w = fixture();
  assert.deepEqual(Array.from(w.tools.definitions, d => d.function.name).sort(), names.slice().sort());
  for (const d of w.tools.definitions) {
    assert.equal(d.type, "function"); assert.equal(d.function.parameters.additionalProperties, false);
    assert.ok(!("user_id" in d.function.parameters.properties));
    for (const key of ["user_id", "unexpected"]) assert.ok((await run(w, d.function.name, { ...w.args(d.function.name), [key]: B })).error);
  }
  for (const [name, args] of [["get_signed_up", { window: "month" }], ["get_past_events", { limit: 21 }], ["get_past_events", { limit: 1.5 }], ["get_local_events", { limit: 0 }], ["get_local_events", { day: "2026-02-30" }], ["get_local_events", { energy: "extreme" }], ["get_transcript", { which: "current", limit: 41 }], ["get_person", { name: 5 }]]) assert.ok((await run(w, name, args)).error);
  assert.ok((await run(w, "unknown", {})).error);
});

for (const name of names) {
  test("two-user isolation: " + name, async () => {
    const w = fixture();
    assert.ok(!JSON.stringify(await run(w, name)).includes(SECRET));
    for (const source of ["records", "snap", "local"]) {
      const bad = fixture();
      if (source === "records") bad.facts.records.push({ user_id: B, body: SECRET });
      if (source === "snap") bad.snap.profile.nested = { user_id: B };
      if (source === "local") bad.facts.localEvents.push({ user_id: B, title: SECRET });
      await assert.rejects(bad.tools.run(name, bad.args(name)), { name: "IsolationError" });
    }
  });
}

test("read tools reject foreign returned rows with the real scoped guard", async () => {
  for (const [name, tables] of [["get_conversation", ["records"]], ["get_profile", ["user_profile", "nova_sessions"]], ["get_transcript", ["nova_sessions", "nova_messages"]]]) {
    for (const table of tables) { const w = fixture(); w.fault.table = table; await assert.rejects(w.tools.run(name, w.args(name)), { name: "IsolationError" }); assert.equal(w.logs[0].name, "nova.isolation_breach"); }
  }
});

test("sheet tools retain exact sheet lines and signed-up structured details", async () => {
  const w = fixture();
  for (const [name, heading] of [["get_signed_up", "SIGNED UP"], ["get_past_events", "PAST EVENTS"], ["get_suggested", "SUGGESTED THIS WEEK"], ["get_progress", "PROGRESS"]]) {
    const result = await run(w, name);
    assert.equal(typeof result.text, "string");
    const source = w.sheet.text.split(heading + "\n")[1].split("\n\n")[0];
    for (const line of result.text.split("\n").filter(Boolean)) assert.ok(source.includes(line));
  }
  const signed = await run(w, "get_signed_up");
  for (const e of signed.events) { const c = w.snap.commitments.find(c => c.id === e.id); assert.equal(e.leaveAt, c.leaveAt); assert.equal(e.startsAt, c.startsAt); assert.equal(e.marker, "[[event:" + c.id + "]]"); }
  const local = await run(w, "get_local_events", { day: "2026-12-06", energy: "low", category: "social", limit: 1 });
  assert.equal(local.events.length, 1); assert.equal(local.events[0].url, "https://example.invalid/local");
  assert.equal((await run(w, "get_local_events", { day: "2026-12-07" })).events.length, 0);
});

test("friend facts and conversations refuse nonconnections and exclude app/other-person rows", async () => {
  const w = fixture();
  const person = await run(w, "get_person");
  assert.equal(person.name, w.friend.name); assert.equal(person.marker, "[[friend:" + w.friend.id + "]]"); assert.ok("metAt" in person && "sharedInterests" in person && "nextSession" in person);
  for (const name of ["get_person", "get_conversation"]) {
    for (const who of [w.outsider.id, w.outsider.name.split(/\s+/)[0]]) {
      assert.match((await run(w, name, { name: who })).error, /not one of your friends/i);
    }
  }
  const chat = await run(w, "get_conversation");
  assert.equal(chat.messages.length, 20); assert.equal(chat.messages[0].text, "A-message-5"); assert.equal(chat.messages[19].text, "A-message-24");
  assert.ok(chat.messages.every(m => ["you", w.friend.name.split(/\s+/)[0]].includes(m.from)));
  assert.ok(!JSON.stringify(chat).includes("app-notice")); assert.ok(!JSON.stringify(chat).includes("wrong-friend"));
});

test("profile recall rechecks raw rows even when a wrapper bypasses the real guard", async () => {
  const w = fixture(); assert.equal((await run(w, "get_profile")).profile, "A-profile");
  w.guard.read = async () => [{ user_id: B, profile: SECRET }];
  await assert.rejects(w.tools.run("get_profile", {}), { name: "IsolationError" });
});

test("transcript chooses open/current and newest closed/previous, returns latest turns oldest first", async () => {
  const w = fixture();
  const current = await run(w, "get_transcript", { which: "current", limit: 3 });
  assert.deepEqual(current.messages.map(m => m.text), ["A-turn-42", "A-turn-43", "A-turn-44"]);
  assert.equal((await run(w, "get_transcript", { which: "previous", limit: 1 })).messages[0].text, "previous-turn");
});

test("every tool bounds long data with valid JSON, useful data and explicit truncation", async () => {
  for (const name of names) {
    const w = fixture(), huge = "long-data ".repeat(4000);
    w.snap.profile.name = huge;
    w.facts.population = w.facts.population.map(p => ({ ...p, name: p.id === w.friend.id ? huge : p.name }));
    w.facts.groups = w.facts.groups.map(g => ({ ...g, name: huge, venue: huge }));
    w.facts.localEvents[0].title = huge;
    w.db.records.forEach(r => { if (r.user_id === A) r.body.text = huge; });
    w.db.user_profile[0].profile = huge;
    w.db.nova_messages.forEach(r => { if (r.user_id === A) r.text = huge; });
    const result = await run(w, name);
    assert.equal(result.truncated, true, name); assert.ok(JSON.stringify(result).includes("long-data"), name);
  }
});

test("unexpected read errors are safe JSON, never raw exception content", async () => {
  const w = fixture(); w.guard.read = async () => { throw new Error(SECRET); };
  for (const name of ["get_conversation", "get_profile", "get_transcript"]) { const r = await run(w, name); assert.ok(r.error); assert.ok(!JSON.stringify(r).includes(SECRET)); }
});

test("local filters search all already-read rows, not just the sheet's first forty", async () => {
  const w = fixture();
  w.facts.localEvents = Array.from({ length: 45 }, (_, i) => ({
    source: "luma", source_id: "busy-" + i, title: "Morning walk " + i,
    starts_at: "2026-12-06T18:00:00Z", venue: "Park", energy: "high"
  })).concat({ source: "luma", source_id: "quiet", title: "Quiet games",
    starts_at: "2026-12-07T18:00:00Z", venue: "Cafe", energy: "low" });
  const result = await run(w, "get_local_events", { day: "2026-12-07", energy: "low" });
  assert.deepEqual(result.events.map(e => e.id), ["luma:quiet"]);
});

test("current transcript never substitutes a closed conversation", async () => {
  const w = fixture();
  w.db.nova_sessions = w.db.nova_sessions.filter(s => s.closed_at !== null);
  assert.deepEqual((await run(w, "get_transcript", { which: "current" })).messages, []);
});

test("WEB_SEARCH is OpenRouter's server tool, Exa with 3 results, and is not a run() tool", () => {
  const W = moduleUnderTest().WEB_SEARCH;
  assert.deepEqual(JSON.parse(JSON.stringify(W)), { type: "openrouter:web_search", parameters: { engine: "exa", max_results: 3 } });
  assert.equal(names.includes("web_search"), false);
});
