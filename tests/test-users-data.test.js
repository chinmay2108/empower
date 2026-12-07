/* test-users-data.test.js: the data scripts/seed_test_users.js writes for the
   two New York test users, built offline (no network, no key) at several
   "now" values. Checks the shape the live checks and the four-kinds test
   depend on: A's four kinds stay apart by group, A has a past and an
   upcoming committed session, every group and person id is real, and B has a
   record that points at a New York group. Chat activity and closed Nova
   transcripts are rebuilt relative to now, without authored summaries or a
   user_profile. Times are New York times, so the zone is set first. */

process.env.TZ = "America/New_York";

const test = require("node:test");
const assert = require("node:assert/strict");

const { buildUserData, assertDisjoint, factSheetFor } = require("../scripts/seed_test_users.js");
const GROUPS = require("../data/groups.js");
const POPULATION = require("../data/population.js");
const sync = require("../js/sync.js");
const logic = require("../js/logic.js");

const DAY = 86400000;
const HOUR = 3600000;
const NY_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" });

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

    await t.test("A has one waiting question from three days ago; B has none", () => {
      const messages = kindList(a, "messages");
      const waiting = logic.waitingOn(messages, now);
      assert.equal(waiting.length, 1);
      assert.equal(logic.waitingOn(kindList(b, "messages"), now).length, 0);
      const last = messages.filter((m) => m.personId === waiting[0].personId)
        .sort((x, y) => new Date(x.at) - new Date(y.at)).at(-1);
      assert.equal(last.from, "them");
      assert.ok(last.text.endsWith("?"));
      assert.equal(now - new Date(last.at), 3 * DAY);
    });

    await t.test("A chats on four recent New York days; B chats on two", () => {
      for (const [user, minimum] of [[a, 4], [b, 2]]) {
        const sent = kindList(user, "messages").filter((m) =>
          m.from === "me" && new Date(m.at) >= now - 14 * DAY && new Date(m.at) <= now);
        const calendarDays = new Set(sent.map((m) => NY_DAY.format(new Date(m.at))));
        const personDays = new Set(sent.map((m) => JSON.stringify([m.personId, NY_DAY.format(new Date(m.at))])));
        assert.ok(calendarDays.size >= minimum);
        assert.ok(personDays.size >= minimum);
      }
    });

    await t.test("A's scoreParts includes chat days and the waiting thread", () => {
      const parts = logic.scoreParts(kindList(a, "meetups"), kindList(a, "answers"), kindList(a, "messages"), now);
      assert.ok(parts.chatDays >= 4);
      assert.equal(parts.waiting, 1);
    });

    await t.test("chat threads use only connections and mention their group and next session", () => {
      for (const user of [a, b]) {
        const connections = kindList(user, "connections");
        const messages = kindList(user, "messages");
        assert.deepEqual(new Set(messages.map((m) => m.personId)), new Set(connections.map((c) => c.personId)));
        for (const m of messages) {
          assert.ok(connections.some((c) => c.personId === m.personId));
          assert.ok(["me", "them"].includes(m.from));
          assert.ok(new Date(m.at) <= now);
        }
        for (const c of connections) {
          const thread = messages.filter((m) => m.personId === c.personId);
          assert.ok(thread.some((m) => m.from === "me"));
          assert.ok(thread.some((m) => m.from === "them"));
          assert.ok(thread.some((m) => m.text.includes(GROUPS.find((g) => g.id === c.groupId).name)));
          assert.ok(thread.some((m) => /next|see you/i.test(m.text)));
          const last = thread.slice().sort((x, y) => new Date(x.at) - new Date(y.at)).at(-1);
          if (last.from === "them" && last.text.endsWith("?")) {
            assert.equal(user, a);
            assert.equal(now - new Date(last.at), 3 * DAY);
          }
        }
      }
    });

    await t.test("A has two closed Nova sessions; B has one, all idle over twelve hours", () => {
      assert.equal(a.nova.sessions.length, 2);
      assert.equal(b.nova.sessions.length, 1);
      for (const user of [a, b]) {
        for (const s of user.nova.sessions) {
          assert.ok(new Date(s.closedAt) < now);
          assert.ok(new Date(s.closedAt) - new Date(s.lastActiveAt) >= 12 * HOUR);
          assert.equal(new Date(s.closedAt) - new Date(s.lastActiveAt), 12 * HOUR + 17 * 60000);
          assert.equal(s.openedAt, s.messages[0].at);
          assert.equal(s.lastActiveAt, s.messages.at(-1).at);
          assert.equal(Object.hasOwn(s, "summary"), false);
        }
        assert.equal(Object.hasOwn(user.nova, "user_profile"), false);
      }
    });

    await t.test("Nova transcripts alternate user and assistant in one-to-two-minute order", () => {
      for (const user of [a, b]) {
        for (const s of user.nova.sessions) {
          s.messages.forEach((m, i) => {
            assert.equal(m.role, i % 2 ? "assistant" : "user");
            assert.ok(m.text.trim());
            if (i) {
              const gap = new Date(m.at) - new Date(s.messages[i - 1].at);
              assert.ok(gap >= 60000 && gap <= 120000);
            }
          });
        }
      }
    });

    await t.test("Nova session ids are UUID-shaped, unique and stable across run dates", () => {
      const ids = (d) => [d.a, d.b].flatMap((u) => u.nova.sessions.map((s) => s.id));
      const current = ids(data);
      assert.equal(new Set(current).size, 3);
      for (const id of current) assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      assert.deepEqual(ids(buildUserData(now)), current);
      assert.deepEqual(ids(buildUserData(new Date(now.getTime() + DAY))), current);
    });

    await t.test("Nova histories describe A's group and friend, and B's move and running", () => {
      const [first, second] = a.nova.sessions;
      const [weekend] = b.nova.sessions;
      assert.ok(first.messages.length >= 6 && first.messages.length <= 8);
      for (const s of [second, weekend]) assert.ok(s.messages.length >= 4 && s.messages.length <= 6);
      const pastGroup = GROUPS.find((g) => g.id === kindList(a, "connections")[0].groupId);
      const friendNames = kindList(a, "connections").map((c) => POPULATION.find((p) => p.id === c.personId).name.split(" ")[0]);
      const words = (s) => s.messages.filter((m) => m.role === "user").map((m) => m.text).join(" ");
      assert.ok(words(first).includes(pastGroup.name));
      assert.match(words(first), /nervous|don't really know anyone/i);
      assert.match(words(first), /mornings.*hard.*work.*late/i);
      assert.match(words(first), /friend.*same thing/i);
      assert.ok(words(second).includes(pastGroup.name));
      assert.ok(friendNames.some((name) => words(second).includes(name)));
      assert.match(words(second), /keep going/i);
      assert.match(words(weekend), /new to New York/i);
      assert.match(words(weekend), /running/i);
      assert.match(words(weekend), /weekend/i);
      for (const [s, days] of [[first, 6], [second, 2], [weekend, 4]]) {
        assert.ok(Math.abs(now - new Date(s.openedAt) - days * DAY) < HOUR);
      }
    });

    await t.test("chat and Nova texts contain no email marker or phone number", () => {
      for (const user of [a, b]) {
        const texts = kindList(user, "messages").map((m) => m.text)
          .concat(user.nova.sessions.flatMap((s) => s.messages.map((m) => m.text)));
        assert.ok(texts.length > 0);
        for (const text of texts) assert.doesNotMatch(text, /@|\d{3}[-.\s]\d{3}[-.\s]\d{4}/);
      }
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

    await t.test("A is signed up for tonight's Hot Pot Tasting Night with Jada, and nothing else", () => {
      const hotpot = GROUPS.find((g) => g.name === "Hot Pot Tasting Night");
      const mine = kindList(a, "commitments").filter((c) => c.groupId === hotpot.id);
      assert.equal(mine.length, 1);
      assert.equal(mine[0].status, "committed");
      assert.ok(new Date(mine[0].startsAt) > now);
      /* the next 7:30 PM New York evening after now: today's, or tomorrow's once it has passed */
      const gap = new Date(mine[0].startsAt) - now;
      assert.ok(gap > 0 && gap <= 24 * 3600000, "not the next session: " + mine[0].startsAt);
      assert.equal(new Date(mine[0].startsAt).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit" }), "07:30 PM");
      assert.equal(mine[0].withPersonId, "u001");
      assert.equal(POPULATION.find((p) => p.id === "u001").name, "Jada M.");
      assert.deepEqual(kindList(a, "commitments").filter((c) => c.status === "committed").map((c) => c.groupId), [hotpot.id], "hot pot is the only sign-up");
      assert.equal(mine[0].id, "nova-a-next");
    });

    await t.test("the fact sheet for A lists Hot Pot Tasting Night under SIGNED UP", () => {
      const sheet = factSheetFor(a, now);
      const lines = sheet.text.split("\n");
      const start = lines.indexOf("SIGNED UP");
      assert.ok(start >= 0);
      const next = lines.findIndex((l, i) => i > start && /^[A-Z][A-Z ()a-z]*$/.test(l) && l === l.toUpperCase() && l.length > 0);
      const section = lines.slice(start + 1, next === -1 ? lines.length : next);
      const hit = section.filter((l) => l.includes("Hot Pot Tasting Night"));
      assert.equal(hit.length, 1, section.join("\n"));
      assert.match(hit[0], /The Dolar Shop/);
      assert.match(hit[0], /going with Jada M\./);
    });

    await t.test("Home's action inbox differs: A has only Jada's message to answer, B has only a check-in due", () => {
      /* The same three rules js/home.js reads. Neither has picks to select: both are signed up for something ahead. */
      const inbox = (user) => {
        const commitments = kindList(user, "commitments");
        const due = commitments.filter((c) => new Date(c.startsAt) <= now && logic.canCheckIn(c, GROUPS.find((g) => g.id === c.groupId), now));
        return {
          picks: logic.picksPending(commitments, kindList(user, "passes"), now),
          messages: logic.awaitingReply(kindList(user, "messages"), now).map((w) => w.personId),
          checkIns: new Set(due.concat(logic.awaitingReflection(commitments, kindList(user, "reflections"))).map((c) => c.id)).size
        };
      };
      assert.deepEqual(inbox(a), { picks: false, messages: ["u001"], checkIns: 0 });
      assert.deepEqual(inbox(b), { picks: false, messages: [], checkIns: 1 });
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

test("Hot Pot Tasting Night is a synthetic weekly group at The Dolar Shop, 7:30 PM every evening, with exactly 5 members", () => {
  const group = GROUPS.find((g) => g.name === "Hot Pot Tasting Night");
  assert.ok(group, "the group is missing");
  assert.equal(group.synthetic, true);
  assert.match(group.venue, /The Dolar Shop, 55 3rd Ave/);
  assert.match(group.address, /55 3rd Ave, New York, NY 10003/);
  assert.equal(group.time, "19:30");
  assert.equal(group.durationMin, 90);
  assert.deepEqual(group.weekdays, [0, 1, 2, 3, 4, 5, 6]);
  for (const interest of ["food", "community", "games"]) assert.ok(group.interests.includes(interest), interest);
  const members = POPULATION.filter((p) => p.memberships.some((m) => m.groupId === group.id));
  assert.equal(members.length, 5);
  const names = members.map((p) => p.name);
  assert.ok(names.includes("Jada M.") && names.includes("Aaron B."), names.join(", "));
});

test("Hot Pot Tasting Night: Jada and Aaron are Maya's two friends and the other three are not", () => {
  const group = GROUPS.find((g) => g.name === "Hot Pot Tasting Night");
  const members = POPULATION.filter((p) => p.memberships.some((m) => m.groupId === group.id));
  const friends = kindList(buildUserData(NOWS[0]).a, "connections").map((c) => c.personId);
  const inTable = members.filter((p) => friends.includes(p.id)).map((p) => p.name).sort();
  assert.deepEqual(inTable, ["Aaron B.", "Jada M."]);
});

test("Hot Pot Tasting Night: everyone at the table knows at least two others, through a group they share outside it", () => {
  const group = GROUPS.find((g) => g.name === "Hot Pot Tasting Night");
  const members = POPULATION.filter((p) => p.memberships.some((m) => m.groupId === group.id));
  const elsewhere = (p) => p.memberships.map((m) => m.groupId).filter((id) => id !== group.id);
  for (const p of members) {
    const known = members.filter((q) => q.id !== p.id && elsewhere(q).some((id) => elsewhere(p).includes(id)));
    assert.ok(known.length >= 2, p.name + " knows only " + known.map((q) => q.name).join(", "));
  }
});
