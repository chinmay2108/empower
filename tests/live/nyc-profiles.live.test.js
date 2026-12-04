/* nyc-profiles.live.test.js: LIVE check that both New York test users exist
   in the hosted project with the data scripts/seed_test_users.js writes.
   Each user is signed in through tests/live/session.js and reads their own
   `records` rows with their own token. Needs the network and SB_KEY; outside
   both CI globs, so CI never runs it:
     mcp-run.sh <bws-id> SB_KEY -- npm run test:live */

process.env.TZ = "America/New_York";

const test = require("node:test");
const assert = require("node:assert/strict");
const { signIn, supabaseUrl, publishableKey } = require("./session.js");
const GROUPS = require("../../data/groups.js");

const GROUP_IDS = new Set(GROUPS.map((g) => g.id));

async function recordsFor(session) {
  const res = await fetch(supabaseUrl() + "/rest/v1/records?select=user_id,kind,id,body&order=seq.asc&limit=1000", {
    headers: { apikey: publishableKey(), Authorization: "Bearer " + session.accessToken }
  });
  assert.equal(res.status, 200, "reading records failed: HTTP " + res.status);
  return res.json();
}

const bodies = (rows, kind) => rows.filter((r) => r.kind === kind).map((r) => r.body);

for (const which of ["a", "b"]) {
  test("test user " + which.toUpperCase() + " is a New York user", async (t) => {
    const session = await signIn(which);
    const rows = await recordsFor(session);

    await t.test("has a profile", () => {
      assert.equal(bodies(rows, "profile").length, 1);
      assert.ok(bodies(rows, "profile")[0].name);
    });

    await t.test("sees only their own rows", () => {
      assert.ok(rows.length > 0);
      assert.ok(rows.every((r) => r.user_id === session.userId));
    });

    await t.test("every groupId is a New York group", () => {
      const withGroup = rows.filter((r) => r.body.groupId !== undefined);
      assert.ok(withGroup.length > 0, "no record points at a group");
      for (const r of withGroup) assert.ok(GROUP_IDS.has(r.body.groupId), r.body.groupId + " is not a New York group");
    });

    if (which === "a") {
      await t.test("A has a past and an upcoming committed session", () => {
        const now = Date.now();
        const commitments = bodies(rows, "commitments");
        assert.ok(commitments.some((c) => new Date(c.startsAt).getTime() <= now && (c.status === "attended" || c.status === "missed")), "no past session");
        assert.ok(commitments.some((c) => new Date(c.startsAt).getTime() > now && c.status === "committed"),
          "no upcoming committed session: re-run scripts/seed_test_users.js");
      });
    }
  });
}
