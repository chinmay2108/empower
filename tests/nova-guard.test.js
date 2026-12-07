const test = require("node:test");
const assert = require("node:assert/strict");

const USER = "00000000-0000-4000-8000-000000000001";
const cfg = { url: "https://example.invalid", caller: { Authorization: "Bearer caller-token", apikey: "caller-apikey" }, serverKey: "never-send" };
function world(answer = () => [{ user_id: USER }]) {
  const calls = [], logs = [];
  const guard = require("../supabase/functions/nova/guard.js").scoped(cfg, {
    fetch: async (url, init) => { calls.push({ url: new URL(url), ...init }); return Response.json(answer(calls.length, init)); },
    log: (name, details) => logs.push({ name, details })
  }, USER);
  return { guard, calls, logs };
}

test("guard exposes verified ownership as a read-only property", () => {
  const w = world();
  assert.equal(w.guard.userId, USER);
  assert.equal(Object.getOwnPropertyDescriptor(w.guard, "userId").writable, false);
  assert.equal(Reflect.set(w.guard, "userId", "foreign"), false);
  assert.equal(w.guard.userId, USER);
});

test("guard scopes every operation and forces user_id into selected rows", async () => {
  const w = world();
  await w.guard.read("records", "select=kind,body&order=id.asc");
  await w.guard.insert("nova_messages", [{ text: "hello", user_id: "smuggled" }]);
  await w.guard.update("nova_sessions", "id=eq.session", { last_active_at: "now" });
  for (const call of w.calls) assert.equal(call.url.searchParams.get("user_id"), "eq." + USER);
  assert.ok(w.calls[0].url.searchParams.get("select").split(",").includes("user_id"));
});

test("guard refuses caller-supplied user_id including encoded and nested filters", async () => {
  const w = world();
  for (const query of ["user_id=eq.foreign", "%75ser_id=eq.foreign", "or=(user_id.eq.foreign,id.eq.x)", "select=user_id,text"]) {
    await assert.rejects(async () => w.guard.read("records", query), /user_id/);
    await assert.rejects(async () => w.guard.update("records", query, {}), /user_id/);
  }
  assert.equal(w.calls.length, 0);
});

test("guard fails closed on a foreign read row and logs only counts", async () => {
  const w = world(() => [{ user_id: USER }, { user_id: "foreign", text: "private content" }]);
  await assert.rejects(w.guard.read("records", "select=body"), { name: "IsolationError" });
  assert.deepEqual(w.logs, [{ name: "nova.isolation_breach", details: { table: "records", op: "read", foreign: 1 } }]);
});

test("guard insert overwrites smuggled ownership without mutating input and requests returned rows", async () => {
  const w = world();
  const rows = [{ user_id: "foreign", text: "hello" }, { text: "reply" }];
  await w.guard.insert("nova_messages", rows);
  assert.deepEqual(JSON.parse(w.calls[0].body).map(r => r.user_id), [USER, USER]);
  assert.equal(rows[0].user_id, "foreign");
  assert.equal(new Headers(w.calls[0].headers).get("prefer"), "return=representation");
});

test("guard sends only caller credentials on reads and writes", async () => {
  const w = world();
  await w.guard.read("records", "select=body");
  await w.guard.insert("nova_messages", [{ text: "hello" }]);
  await w.guard.update("nova_sessions", "id=eq.session", {});
  for (const call of w.calls) {
    const headers = new Headers(call.headers);
    assert.equal(headers.get("authorization"), cfg.caller.Authorization);
    assert.equal(headers.get("apikey"), cfg.caller.apikey);
    assert.ok(!JSON.stringify(call).includes(cfg.serverKey));
    assert.deepEqual([...headers.keys()].filter(k => !["content-type", "prefer"].includes(k)).sort(), ["apikey", "authorization"]);
  }
});

test("guard checks all pages and all write responses, including missing ownership", async () => {
  const w = world(n => n === 1 ? Array.from({ length: 1000 }, () => ({ user_id: USER })) : [{ text: "private" }]);
  await assert.rejects(w.guard.read("records", "select=body"), { name: "IsolationError" });
  assert.deepEqual(w.calls.map(c => c.url.searchParams.get("offset")), ["0", "1000"]);
  for (const op of ["insert", "update"]) {
    const bad = world(() => [{ user_id: "foreign" }]);
    await assert.rejects(op === "insert" ? bad.guard.insert("nova_messages", [{}]) : bad.guard.update("nova_sessions", "id=eq.x", {}), { name: "IsolationError" });
    assert.equal(bad.logs[0].details.op, op);
  }
});

test("guard respects bounded reads and reports safe HTTP and transport failures", async () => {
  const w = world(() => Array.from({ length: 20 }, () => ({ user_id: USER })));
  assert.equal((await w.guard.read("nova_messages", "select=text&limit=20")).length, 20);
  assert.equal(w.calls.length, 1);
  for (const failure of [() => new Response("private", { status: 503 }), () => { throw new Error("private"); }]) {
    const guard = require("../supabase/functions/nova/guard.js").scoped(cfg, { fetch: failure, log: () => {} }, USER);
    for (const run of [() => guard.read("records", ""), () => guard.insert("nova_messages", [{}]), () => guard.update("nova_sessions", "id=eq.x", {})]) {
      await assert.rejects(run(), e => e.what && (e.status === 503 || e.status === null) && !e.message.includes("private"));
    }
  }
});
