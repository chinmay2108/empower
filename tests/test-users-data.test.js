/* test-users-data.test.js: the data scripts/seed_test_users.js writes for the
   two New York test users, built offline (no network, no key) at several
   "now" values. Checks the shape the live checks and the four-kinds test
   depend on: A's four kinds stay apart by group, A has a past and an
   upcoming committed session, every group and person id is real, and B has a
   record that points at a New York group. Times are New York times, so the
   zone is set before any date is made. */

process.env.TZ = "America/New_York";

const test = require("node:test");
const assert = require("node:assert/strict");

const { buildUserData, assertDisjoint } = require("../scripts/seed_test_users.js");
const GROUPS = require("../data/groups.js");
const POPULATION = require("../data/population.js");
const sync = require("../js/sync.js");

const GROUP_IDS = new Set(GROUPS.map((g) => g.id));
const PERSON_IDS = new Set(POPULATION.map((p) => p.id));

/* A Saturday morning, a Monday evening, a Thursday just after a session
   starts, a Sunday just before midnight, and a summer day (daylight time). */
const NOWS = [
  new Date("2026-12-05T10:00:00-05:00"),
  new Date("2026-12-07T20:00:00-05:00"),
  new Date("2026-12-03T19:15:00-05:00"),
  new Date("2026-12-06T23:59:00-05:00"),
  new Date("2026-07-15T12:00:00-04:00")
];

const kindList = (user, kind) => user.records.filter((r) => r.kind === kind).map((r) => r.body);
const label = (now) => now.toISOString();

for (const now of NOWS) {
  test("users built at " + label(now), async (t) => {
    const data = buildUserData(now);
    const a = data.a;
    const b = data.b;

    await t.test("two users, each with a profile and records", () => {
      assert.ok(a.profile && a.profile.name && b.profile && b.profile.name);
      assert.ok(a.records.length > 0 && b.records.length > 0);
      for (const user of [a, b]) {
        const profiles = user.records.filter((r) => r.kind === "profile");
        assert.equal(profiles.length, 1);
        assert.equal(profiles[0].id, "me");
        assert.deepEqual(profiles[0].body, user.profile);
      }
    });

    await t.test("the demo names: A is Maya Chen and B is Sam Okafor", () => {
      assert.equal(a.profile.name, "Maya Chen");
      assert.equal(b.profile.name, "Sam Okafor");
    });

    await t.test("every record has a kind, an id the app would give it, and a body", () => {
      for (const user of [a, b]) {
        const seen = new Set();
        for (const r of user.records) {
          assert.ok(sync.KINDS.includes(r.kind), "unknown kind " + r.kind);
          assert.equal(typeof r.id, "string");
          assert.equal(r.id, sync.idOf(r.kind, r.kind === "favorites" ? r.body.personId : r.body));
          assert.ok(r.body && typeof r.body === "object");
          const key = r.kind + "/" + r.id;
          assert.ok(!seen.has(key), "duplicate record " + key);
          seen.add(key);
        }
      }
    });

    await t.test("the four kinds are disjoint by group, and suggested is not empty", () => {
      const kinds = data.kindsA;
      assert.ok(kinds.suggested.length > 0, "suggested is empty");
      assert.doesNotThrow(() => assertDisjoint(kinds, GROUPS));
      const seen = new Map();
      for (const name of ["past", "suggested", "signedUp", "local"]) {
        for (const item of kinds[name]) {
          if (!item.groupId) continue;
          assert.ok(!seen.has(item.groupId) || seen.get(item.groupId) === name,
            item.groupId + " is in both " + seen.get(item.groupId) + " and " + name);
          seen.set(item.groupId, name);
        }
      }
    });

    await t.test("A has a past commitment and an upcoming committed one", () => {
      const commitments = kindList(a, "commitments");
      const past = commitments.filter((c) => new Date(c.startsAt) <= now);
      const upcoming = commitments.filter((c) => new Date(c.startsAt) > now);
      assert.ok(past.length >= 1);
      assert.ok(past.every((c) => c.status === "attended" || c.status === "missed"));
      assert.ok(upcoming.length >= 1);
      assert.ok(upcoming.every((c) => c.status === "committed"));
      for (const c of commitments) assert.equal(c.sessionId, c.groupId + "@" + c.sessionId.split("@")[1]);
    });

    await t.test("A has two connections and at most two passes", () => {
      assert.ok(kindList(a, "connections").length >= 2);
      assert.ok(kindList(a, "passes").length <= 2);
    });

    await t.test("every groupId is a group in data/groups.js, for both users", () => {
      for (const user of [a, b]) {
        const withGroup = user.records.filter((r) => r.body.groupId !== undefined);
        assert.ok(withGroup.length > 0);
        for (const r of withGroup) assert.ok(GROUP_IDS.has(r.body.groupId), r.body.groupId + " is not a group");
        for (const r of user.records) {
          if (typeof r.body.sessionId === "string") {
            assert.ok(GROUP_IDS.has(r.body.sessionId.split("@")[0]), r.body.sessionId + " is not a group's session");
          }
        }
      }
    });

    await t.test("every personId (and withPersonId) is a person in data/population.js", () => {
      for (const user of [a, b]) {
        for (const r of user.records) {
          for (const field of ["personId", "withPersonId"]) {
            if (r.body[field] !== undefined) assert.ok(PERSON_IDS.has(r.body[field]), r.body[field] + " is not a person");
          }
        }
      }
    });

    await t.test("B has at least one record that points at a New York group", () => {
      assert.ok(b.records.some((r) => GROUP_IDS.has(r.body.groupId)));
    });

    await t.test("the same now gives the same data", () => {
      assert.deepEqual(buildUserData(now), data);
    });
  });
}

test("assertDisjoint names the group that sits in two kinds", () => {
  const kinds = {
    past: [{ groupId: "g01" }], suggested: [], signedUp: [{ groupId: "g01" }], local: []
  };
  assert.throws(() => assertDisjoint(kinds, GROUPS), (err) => /Thursday Trivia at Farm\.One/.test(err.message) && /g01/.test(err.message));
});
