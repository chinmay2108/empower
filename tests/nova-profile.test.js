const test = require("node:test");
const assert = require("node:assert/strict");
const memory = require("../supabase/functions/nova/memory.js");
const { scoped } = require("../supabase/functions/nova/guard.js");
const NOW = new Date("2026-12-07T18:00:00Z");
const MARKER = "PRIVATE-PROFILE-TRANSCRIPT-SUMMARY-729";
const closed = (id, at) => ({ user_id: "me", id, closed_at: at, summary: null, summary_attempts: 0 });

// Exercise the real ownership guard; the fetch stub applies the requested filters.
function world({ sessions = [], messages = [], profile = [], reply, foreignProfile = false } = {}) {
  const calls = [], logs = [], completions = [];
  const tables = { nova_sessions: structuredClone(sessions), nova_messages: structuredClone(messages), user_profile: structuredClone(profile) };
  const deps = {
    log: (name, details) => logs.push({ name, details }),
    fetch: async (url, init) => {
      const u = new URL(url), table = u.pathname.split("/").at(-1), q = u.searchParams;
      const body = init.body && JSON.parse(init.body);
      calls.push({ table, method: init.method, q, body });
      let rows = tables[table];
      if (table === "user_profile" && foreignProfile && init.method === "GET") return Response.json([{ user_id: "foreign", profile: MARKER }]);
      rows = rows.filter(r => r.user_id === "me");
      for (const [key, value] of q) {
        if (["select", "order", "offset", "limit", "user_id"].includes(key)) continue;
        rows = rows.filter(r => value === "is.null" ? r[key] == null : value === "not.is.null" ? r[key] != null
          : value.startsWith("eq.") ? String(r[key]) === value.slice(3)
          : value.startsWith("neq.") ? r[key] != null && String(r[key]) !== value.slice(4)
          : value.startsWith("lt.") ? r[key] < (key === "summary_attempts" ? Number(value.slice(3)) : value.slice(3)) : true);
      }
      if (init.method === "POST") { const added = Array.isArray(body) ? body : [body]; tables[table].push(...added); return Response.json(added); }
      if (init.method === "PATCH") { rows.forEach(r => Object.assign(r, body)); return Response.json(rows); }
      const order = q.get("order");
      if (order) { const [key, direction] = order.split("."); rows.sort((a, b) => (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0) * (direction === "desc" ? -1 : 1)); }
      return Response.json(rows.slice(Number(q.get("offset")), Number(q.get("offset")) + Number(q.get("limit"))));
    }
  };
  const guard = scoped({ url: "https://example.invalid", caller: { Authorization: "Bearer fake", apikey: "fake" } }, deps, "me");
  const model = { complete: async (request, passedDeps) => {
    completions.push(request);
    assert.equal(passedDeps, deps);
    assert.equal(tables.nova_sessions.find(s => s.id === messages.find(m => request.messages[1].content.includes(m.text))?.session_id)?.summary_attempts, 1);
    return { text: reply === undefined ? JSON.stringify({ summary: MARKER, profile: "- " + MARKER }) : reply };
  } };
  return { guard, deps, model, calls, logs, completions, tables };
}
const sessionMessages = id => [{ user_id: "me", id: 1, session_id: id, role: "user", text: MARKER + id }, { user_id: "me", id: 2, session_id: id, role: "assistant", text: "Next time?" }];

test("closeOut catches up idle sessions with the exact 12-hour cutoff query", async () => {
  const w = world();
  await memory.closeOut(w.guard, w.model, w.deps, NOW);
  const first = w.calls[0];
  assert.equal(first.method, "PATCH");
  assert.equal(first.q.get("closed_at"), "is.null");
  assert.equal(first.q.get("last_active_at"), "lt.2026-12-07T06:00:00.000Z");
  assert.equal(first.body.closed_at, NOW.toISOString());
});

test("closeOut summarizes at most two sessions oldest first, increments attempts before the model, inserts then updates the profile and carries it forward", async () => {
  const w = world({ sessions: [closed("c", "2026-12-06"), closed("b", "2026-12-05"), closed("a", "2026-12-04")], messages: [...sessionMessages("a"), ...sessionMessages("b"), ...sessionMessages("c")] });
  await memory.closeOut(w.guard, w.model, w.deps, NOW);
  assert.equal(w.completions.length, 2);
  assert.match(w.completions[0].messages[1].content, new RegExp(MARKER + "a"));
  assert.match(w.completions[1].messages[1].content, /CURRENT PROFILE:\n- PRIVATE/);
  assert.equal(w.tables.nova_sessions.find(s => s.id === "c").summary, null);
  assert.deepEqual(w.calls.filter(c => c.table === "user_profile" && c.method !== "GET").map(c => c.method), ["POST", "PATCH"]);
  assert.equal(w.tables.user_profile[0].sessions_summarized, 2);
  assert.equal(w.tables.user_profile[0].updated_at, NOW.toISOString());
  assert.deepEqual(w.logs.at(-1), { name: "nova.closeout", details: { sessions: 2, summarized: 2 } });
  assert.ok(!JSON.stringify(w.logs).includes(MARKER));
});

test("closeOut parses fenced JSON, caps both fields and updates an existing profile", async () => {
  const w = world({ sessions: [closed("a", "2026-12-04")], messages: sessionMessages("a"), profile: [{ user_id: "me", profile: MARKER, sessions_summarized: 7 }], reply: '```json\n' + JSON.stringify({ summary: "s".repeat(1300), profile: "p".repeat(4100) }) + '\n```' });
  await memory.closeOut(w.guard, w.model, w.deps, NOW);
  assert.equal(w.tables.nova_sessions[0].summary.length, 1200);
  assert.equal(w.tables.nova_sessions[0].summarized_at, NOW.toISOString());
  assert.equal(w.tables.user_profile[0].profile.length, 4000);
  assert.equal(w.tables.user_profile[0].sessions_summarized, 8);
  assert.ok(!w.calls.some(c => c.table === "user_profile" && c.method === "POST"));
});

test("closeOut bad JSON and non-string fields leave summary null, stop after three attempts and log no private text", async () => {
  for (const reply of [MARKER, JSON.stringify({ summary: 4, profile: MARKER }), JSON.stringify({ summary: MARKER, profile: null })]) {
    const w = world({ sessions: [closed("a", "2026-12-04")], messages: sessionMessages("a"), reply });
    // The model assertion above checks the first attempt; later attempts must still run.
    w.model.complete = async () => ({ text: reply });
    for (let i = 0; i < 4; i++) await memory.closeOut(w.guard, w.model, w.deps, NOW);
    assert.equal(w.tables.nova_sessions[0].summary, null);
    assert.equal(w.tables.nova_sessions[0].summary_attempts, 3);
    assert.equal(w.logs.filter(l => l.name === "nova.memory_failed" && l.details.stage === "summary").length, 3);
    assert.ok(!JSON.stringify(w.logs).includes(MARKER));
  }
});

test("closeOut an empty session saves an empty summary without calling the model", async () => {
  const w = world({ sessions: [closed("a", "2026-12-04")] });
  await memory.closeOut(w.guard, w.model, w.deps, NOW);
  assert.equal(w.completions.length, 0);
  assert.equal(w.tables.nova_sessions[0].summary, "");
  assert.equal(w.tables.nova_sessions[0].summarized_at, NOW.toISOString());
  assert.equal(w.tables.user_profile.length, 0);
});

test("closeOut and recall reject a foreign user_profile row with IsolationError", async () => {
  for (const run of [w => memory.closeOut(w.guard, w.model, w.deps, NOW), w => memory.recall(w.guard)]) {
    const w = world({ foreignProfile: true });
    await assert.rejects(run(w), { name: "IsolationError" });
    assert.ok(!JSON.stringify(w.logs).includes(MARKER));
  }
});

test("recall returns the profile and three newest non-empty summarized chats in descending order", async () => {
  const w = world({ profile: [{ user_id: "me", profile: "- " + MARKER }], sessions: [1, 2, 3, 4, 5].map(i => ({ ...closed(String(i), "2026-12-0" + i), summary: i === 5 ? "" : "chat " + i, summarized_at: NOW.toISOString() })) });
  assert.deepEqual(await memory.recall(w.guard), { profile: "- " + MARKER, summaries: [4, 3, 2].map(i => ({ closedAt: "2026-12-0" + i, summary: "chat " + i })) });
  assert.equal(w.calls[1].q.get("summary"), "neq.");
  assert.equal(w.calls[1].q.get("summarized_at"), "not.is.null");
  assert.deepEqual(await memory.recall(world().guard), { profile: "", summaries: [] });
});
