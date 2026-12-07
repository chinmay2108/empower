/* Unit tests for the rules behind the Events tab: what the user is booked
   for, their own record, the friends going, and why an event is recommended.
   Run from the repo root:  node --test tests/*.test.js */

const test = require("node:test");
const assert = require("node:assert/strict");
const logic = require("../js/logic.js");
const people = require("../js/people.js");
const schedule = require("../js/schedule.js");
const GROUPS = require("../data/groups.js");
const POP = require("../data/population.js");

const at = (y, m, d, h = 0) => new Date(y, m - 1, d, h);
const NOW = at(2026, 11, 4, 12); // Wednesday Nov 4, noon
const went = (id, groupId, startsAt, status = "attended") => ({ id, sessionId: groupId + "@" + id, groupId, startsAt: startsAt.toISOString(), status });
const rated = (commitmentId, enjoyed) => ({ commitmentId, enjoyed, wouldReturn: true });

/* ---------- upcomingCommitments ---------- */

test("Given commitments ahead, Then upcomingCommitments lists the ones in the next two weeks, soonest first", () => {
  const list = [
    went("late", "g01", at(2026, 11, 12, 19), "committed"),
    went("soon", "g02", at(2026, 11, 5, 19), "committed"),
    went("far", "g01", at(2026, 11, 26, 19), "committed"),
    went("past", "g01", at(2026, 10, 29, 19), "committed"),
    went("off", "g03", at(2026, 11, 6, 19), "cancelled"),
    went("done", "g03", at(2026, 11, 7, 19), "attended")
  ];
  assert.deepEqual(logic.upcomingCommitments(list, NOW).map((c) => c.id), ["soon", "late"]);
  assert.deepEqual(logic.upcomingCommitments(list, NOW, 30).map((c) => c.id), ["soon", "late", "far"]);
});

test("Given nothing booked, Then upcomingCommitments is empty, not an error", () => {
  assert.deepEqual(logic.upcomingCommitments([], NOW), []);
  assert.deepEqual(logic.upcomingCommitments(undefined, NOW), []);
});

/* ---------- eventStats ---------- */

test("Given a brand-new user, Then eventStats has nothing to say", () => {
  assert.deepEqual(logic.eventStats([], [], [], GROUPS), { attended: 0, favourite: null, mostMet: null, wentBack: null });
  assert.deepEqual(logic.eventStats(undefined, undefined, undefined, GROUPS), { attended: 0, favourite: null, mostMet: null, wentBack: null });
});

test("Given ratings, Then the favourite is the group rated highest on average, with its Greats", () => {
  const cs = [went("a", "g01", at(2026, 10, 1, 19)), went("b", "g01", at(2026, 10, 8, 19)), went("c", "g02", at(2026, 10, 3, 10)), went("d", "g02", at(2026, 10, 10, 10))];
  const stats = logic.eventStats(cs, [rated("a", 3), rated("b", 3), rated("c", 3), rated("d", 2)], [], GROUPS);
  assert.equal(stats.favourite.group.id, "g01");
  assert.equal(stats.favourite.great, 2);
  assert.equal(stats.favourite.rated, 2);
});

test("Given only poor ratings, a missed session or an unknown group, Then there is no favourite", () => {
  const cs = [went("a", "g01", at(2026, 10, 1, 19)), went("m", "g02", at(2026, 10, 3, 10), "missed"), went("x", "gone", at(2026, 10, 4, 10))];
  const stats = logic.eventStats(cs, [rated("a", 1), rated("m", 3), rated("x", 3), rated("nobody", 3)], [], GROUPS);
  assert.equal(stats.favourite, null);
  assert.equal(stats.attended, 1);
});

test("Given a tie on average rating, Then the group rated more often wins, then the lower id", () => {
  const cs = [went("a", "g02", at(2026, 10, 1, 19)), went("b", "g01", at(2026, 10, 2, 19)), went("c", "g01", at(2026, 10, 9, 19)), went("d", "g03", at(2026, 10, 3, 19)), went("e", "g03", at(2026, 10, 10, 19))];
  const stats = logic.eventStats(cs, [rated("a", 3), rated("b", 3), rated("c", 3), rated("d", 3), rated("e", 3)], [], GROUPS);
  assert.equal(stats.favourite.group.id, "g01");
});

test("Given people added at two groups, Then mostMet is the group with more people, each counted once", () => {
  const ks = [{ personId: "u1", groupId: "g02" }, { personId: "u2", groupId: "g01" }, { personId: "u3", groupId: "g01" },
    { personId: "u3", groupId: "g01" }, { personId: "u4", groupId: "gone" }, { groupId: "g02" }];
  const stats = logic.eventStats([], [], ks, GROUPS);
  assert.equal(stats.mostMet.group.id, "g01");
  assert.equal(stats.mostMet.people, 2);
});

test("Given one visit each, Then wentBack is empty; given returns, it names the most-visited group and counts every return", () => {
  const once = [went("a", "g01", at(2026, 10, 1, 19)), went("b", "g02", at(2026, 10, 3, 10))];
  assert.equal(logic.eventStats(once, [], [], GROUPS).wentBack, null);
  const back = once.concat([went("c", "g01", at(2026, 10, 8, 19)), went("d", "g01", at(2026, 10, 15, 19)), went("e", "g02", at(2026, 10, 10, 10))]);
  const stats = logic.eventStats(back, [], [], GROUPS);
  assert.equal(stats.wentBack.group.id, "g01");
  assert.equal(stats.wentBack.visits, 3);
  assert.equal(stats.wentBack.times, 3); // two returns to g01, one to g02
  assert.equal(stats.attended, 5);
});

/* ---------- whyRecommended ---------- */

test("Given a pick with reasons, Then whyRecommended gives its top two as one sentence", () => {
  const why = logic.whyRecommended({ reasons: ["Maya's going", "it fits a time you're free", "you like trivia"] });
  assert.equal(why, "Recommended because Maya's going, and it fits a time you're free.");
});

test("Given a pick with no reasons, or no pick, Then whyRecommended still gives a plain line", () => {
  assert.match(logic.whyRecommended({ reasons: [] }), /new to try/);
  assert.match(logic.whyRecommended(null), /new to try/);
});

test("Given real picks, Then every one has a why that ends as a sentence", () => {
  const sessions = schedule.upcomingSessions(GROUPS, NOW, 14);
  const picks = logic.rankPicks(sessions, GROUPS, { interests: ["trivia", "games"], freeSlots: ["thu-eve"], step: "social" }, [], NOW, 6);
  assert.ok(picks.length >= 3);
  picks.forEach((p) => assert.match(logic.whyRecommended(p), /^[A-Z].*\.$/));
});

/* ---------- friendsGoing ---------- */

test("Given people the user added, Then friendsGoing lists who is going to each session, and only them", () => {
  const sessions = schedule.upcomingSessions(GROUPS, NOW, 14);
  const s = sessions.find((x) => people.attendeesOf(POP, x).length >= 3);
  const going = people.attendeesOf(POP, s);
  const out = people.friendsGoing(POP, sessions, [{ personId: going[0].id }, { personId: going[2].id }, { personId: "nobody" }]);
  assert.deepEqual(out[s.id].map((p) => p.id), [going[0].id, going[2].id]);
  Object.keys(out).forEach((id) => assert.ok(out[id].length > 0));
});

test("Given no one added yet, Then friendsGoing is empty", () => {
  const sessions = schedule.upcomingSessions(GROUPS, NOW, 14);
  assert.deepEqual(people.friendsGoing(POP, sessions, []), {});
  assert.deepEqual(people.friendsGoing(POP, sessions, undefined), {});
  assert.deepEqual(people.friendsGoing(POP, undefined, [{ personId: "u001" }]), {});
});
