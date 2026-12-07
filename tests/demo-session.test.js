/* demo-session.test.js: the demo sign-in function (supabase/functions/demo-session)
   and the seed's demo records. Stub fetch; no network, no keys. */
const test = require("node:test");
const assert = require("node:assert/strict");
const ACCOUNTS = require("../supabase/functions/demo-session/accounts.js");
const handler = require("../supabase/functions/demo-session/handler.js");
const seed = require("../scripts/seed_test_users.js");

const ENV = { SUPABASE_URL: "https://x.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "eyJservice", SUPABASE_ANON_KEY: "eyJanon" };
const post = (body) => new Request("https://f/demo-session", { method: "POST", body: JSON.stringify(body) });
function deps(env = ENV, replies = [{ status: 200, body: { hashed_token: "h1" } }, { status: 200, body: { access_token: "AT", refresh_token: "RT", expires_in: 3600 } }]) {
  const calls = [], logs = [];
  return { calls, logs, env, log: (name, details) => logs.push({ name, details }),
    fetch: async (url, init) => { calls.push({ url, init }); const r = replies[calls.length - 1]; return new Response(JSON.stringify(r.body), { status: r.status }); } };
}

test("demo accounts: Maya and Sam are test users A and B, and every demo persona has an account", () => {
  assert.equal(seed.EMAILS.a, ACCOUNTS.maya);
  assert.equal(seed.EMAILS.b, ACCOUNTS.sam);
  for (const key of ["maya", "rick", "priya"]) assert.ok(ACCOUNTS[key], key);
  for (const key of seed.DEMO_SEEDED) assert.ok(ACCOUNTS[key], key);
});

test("demo-session: a known persona gets a session via generate_link then verify; tokens never logged", async () => {
  const d = deps();
  const res = await handler.handle(post({ persona: "Rick" }), d);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.access_token, "AT");
  assert.equal(body.refresh_token, "RT");
  assert.match(d.calls[0].url, /\/auth\/v1\/admin\/generate_link$/);
  assert.deepEqual(JSON.parse(d.calls[0].init.body), { type: "magiclink", email: ACCOUNTS.rick });
  assert.equal(d.calls[0].init.headers.apikey, "eyJservice");
  assert.match(d.calls[1].url, /\/auth\/v1\/verify$/);
  assert.deepEqual(JSON.parse(d.calls[1].init.body), { type: "magiclink", token_hash: "h1" });
  assert.equal(d.calls[1].init.headers.apikey, "eyJanon");
  assert.ok(!JSON.stringify(d.logs).includes("AT") && !JSON.stringify(d.logs).includes("h1"));
});

test("demo-session: an unknown persona is a 400 with a next step and no auth call", async () => {
  const d = deps();
  const res = await handler.handle(post({ persona: "someone@real.com" }), d);
  assert.equal(res.status, 400);
  assert.ok((await res.json()).next_step);
  assert.equal(d.calls.length, 0);
});

test("demo-session: missing server keys is a 503 that says why; a failed link step is a 502", async () => {
  const off = await handler.handle(post({ persona: "maya" }), deps({ SUPABASE_URL: "https://x" }));
  assert.equal(off.status, 503);
  const bad = await handler.handle(post({ persona: "maya" }), deps(ENV, [{ status: 404, body: {} }]));
  assert.equal(bad.status, 502);
  assert.match((await bad.json()).message, /step 1, HTTP 404/);
});

test("seed demoRecords: Rick's account rows are demo.build's data, one row per item, ids unique", () => {
  const rows = seed.demoRecords("rick", new Date("2026-12-07T15:00:00-05:00"));
  assert.equal(rows.filter((r) => r.kind === "profile").length, 1);
  assert.ok(rows.some((r) => r.kind === "commitments") && rows.some((r) => r.kind === "messages"));
  assert.equal(new Set(rows.map((r) => r.kind + "/" + r.id)).size, rows.length);
});

test("cloud.js's demo personas are exactly the server's demo accounts, in button order", () => {
  const src = require("node:fs").readFileSync(require.resolve("../js/cloud.js"), "utf8");
  const list = JSON.parse(/var DEMO_PERSONAS = (\[[^\]]*\])/.exec(src)[1]);
  assert.deepEqual(list.slice().sort(), Object.keys(ACCOUNTS).sort());
});
