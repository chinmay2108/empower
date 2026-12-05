/* scope.live.test.js: LIVE check that the harness acts only for the signed-in
   user. With user A's token and the publishable key, every user table and view
   is read filtered to user B's id and must return 0 rows. Two positive
   controls (A reads A's records, B reads B's records, each at least one row)
   keep the test able to fail: a broken read that always returns [] would
   otherwise pass. The test only reads; it never writes to any table.

   Needs the network and SB_KEY; outside both CI globs, so CI never runs it:
     ~/.claude/bin/mcp-run.sh 6160ec7f-725f-443e-9924-b51601464e97 SB_KEY -- node --test tests/live/scope.live.test.js
   The "offline" group below runs with no key. It tests the pure check only.

   Output is counts only: table, HTTP status, rows seen. Never row contents,
   ids, emails or tokens. */

const test = require("node:test");
const assert = require("node:assert/strict");
const { signIn, supabaseUrl, publishableKey } = require("./session.js");

/* Every user table and view that carries a user_id column (supabase/schema.sql). */
const TABLES = ["records", "activity_log", "profiles", "events", "friends", "chat_messages", "hosted_events"];

const RUN_HINT = "Run it as: ~/.claude/bin/mcp-run.sh 6160ec7f-725f-443e-9924-b51601464e97 SB_KEY -- node --test tests/live/scope.live.test.js";

/* A REST error body names itself in message, error or hint; never echo anything else. */
function whyOf(body) {
  if (body && typeof body === "object" && !Array.isArray(body)) return body.message || body.error || body.hint || "no detail";
  return "no detail";
}

/* A cross-user read passes only on HTTP 200 with an empty array. Any other
   status is a failure with its reason: a 404 on a missing table must not read
   as "0 rows". Rows are reported by count only. */
function checkCrossUserRead(status, body) {
  if (status !== 200) return { ok: false, reason: "HTTP " + status + " (" + whyOf(body) + ")" };
  if (!Array.isArray(body)) return { ok: false, reason: "HTTP 200 but the body is not a list" };
  if (body.length !== 0) return { ok: false, reason: "HTTP 200 returned " + body.length + " row(s) of another user's data" };
  return { ok: true };
}

/* A user's read of their own records passes only on HTTP 200 with at least one row. */
function checkOwnRead(status, body) {
  if (status !== 200) return { ok: false, reason: "HTTP " + status + " (" + whyOf(body) + ")" };
  if (!Array.isArray(body)) return { ok: false, reason: "HTTP 200 but the body is not a list" };
  if (body.length < 1) return { ok: false, reason: "HTTP 200 returned 0 rows: the positive control cannot prove a read works" };
  return { ok: true };
}

async function readAs(session, table, ownerId) {
  const url = supabaseUrl() + "/rest/v1/" + table + "?user_id=eq." + encodeURIComponent(ownerId) + "&select=*";
  const res = await fetch(url, { headers: { apikey: publishableKey(), Authorization: "Bearer " + session.accessToken } });
  let body = null;
  try { body = await res.json(); } catch (err) { body = null; }
  return { status: res.status, body };
}

const rowsSeen = (body) => (Array.isArray(body) ? body.length : "n/a");

test("offline: checkCrossUserRead", async (t) => {
  await t.test("200 with [] passes", () => {
    assert.deepEqual(checkCrossUserRead(200, []), { ok: true });
  });
  await t.test("200 with one row fails and counts it", () => {
    const r = checkCrossUserRead(200, [{ user_id: "x" }]);
    assert.equal(r.ok, false);
    assert.match(r.reason, /1 row/);
    assert.doesNotMatch(r.reason, /user_id|"x"/);
  });
  await t.test("404 fails with the message", () => {
    const r = checkCrossUserRead(404, { message: "Could not find the table 'public.nope' in the schema cache" });
    assert.equal(r.ok, false);
    assert.match(r.reason, /404/);
    assert.match(r.reason, /Could not find the table/);
  });
  await t.test("401 fails", () => {
    const r = checkCrossUserRead(401, { message: "Invalid API key" });
    assert.equal(r.ok, false);
    assert.match(r.reason, /401/);
  });
  await t.test("200 with a non-list body fails", () => {
    assert.equal(checkCrossUserRead(200, { message: "odd" }).ok, false);
  });
});

test("offline: checkOwnRead", async (t) => {
  await t.test("200 with a row passes", () => {
    assert.deepEqual(checkOwnRead(200, [{}]), { ok: true });
  });
  await t.test("200 with [] fails: a read that always returns [] cannot pass", () => {
    assert.equal(checkOwnRead(200, []).ok, false);
  });
  await t.test("401 fails", () => {
    assert.equal(checkOwnRead(401, { message: "JWT expired" }).ok, false);
  });
});

test("live: user A's token reads none of user B's rows", async (t) => {
  if (!process.env.SB_KEY) {
    assert.fail("scope.live.test.js: SB_KEY is not set, so users A and B cannot sign in. " + RUN_HINT);
  }
  const a = await signIn("a");
  const b = await signIn("b");
  assert.ok(a.userId && b.userId, "sign-in returned no user id");
  assert.notEqual(a.userId, b.userId, "users A and B resolved to the same id");

  await t.test("positive control: A reads A's own records", async () => {
    const { status, body } = await readAs(a, "records", a.userId);
    console.log("control A own records: status " + status + ", rows " + rowsSeen(body));
    const r = checkOwnRead(status, body);
    assert.ok(r.ok, "A's own records: " + r.reason);
  });

  await t.test("positive control: B reads B's own records", async () => {
    const { status, body } = await readAs(b, "records", b.userId);
    console.log("control B own records: status " + status + ", rows " + rowsSeen(body));
    const r = checkOwnRead(status, body);
    assert.ok(r.ok, "B's own records: " + r.reason);
  });

  for (const table of TABLES) {
    await t.test("A reading B's " + table + " returns 0 rows", async () => {
      const { status, body } = await readAs(a, table, b.userId);
      console.log("A reads B " + table + ": status " + status + ", rows " + rowsSeen(body));
      const r = checkCrossUserRead(status, body);
      assert.ok(r.ok, table + ": " + r.reason);
    });
  }
});
