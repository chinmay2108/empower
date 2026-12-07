/* Unit tests for js/demo.js: sample users for class demos. */

const test = require("node:test");
const assert = require("node:assert/strict");
const demo = require("../js/demo.js");
const logic = require("../js/logic.js");
const people = require("../js/people.js");
const GROUPS = require("../data/groups.js");
const POP = require("../data/population.js");
const QUESTIONS = require("../data/questions.js");

const NOW = new Date(2026, 10, 6, 12);

test("there are three sample users with different starting steps", () => {
  assert.deepEqual(demo.list().map((d) => d.key), ["maya", "rick", "priya"]);
  const steps = demo.list().map((d) => demo.build(d.key, NOW, GROUPS, POP, QUESTIONS).profile.step);
  assert.deepEqual(steps, ["cozy", "social", "open"]);
});

test("Given a sample user, Then six weeks of history show stages, tags and a score", () => {
  demo.list().forEach(({ key }) => {
    const d = demo.build(key, NOW, GROUPS, POP, QUESTIONS);
    assert.ok(d.commitments.length >= 8, key + " sessions");
    assert.ok(d.commitments.every((c) => new Date(c.startsAt) < NOW), key + " all in the past");
    assert.equal(d.commitments.filter((c) => c.status === "missed").length, 1, key + " one miss");
    assert.ok(d.connections.length >= 1, key + " has a match");
    const friend = POP.find((p) => p.id === d.connections[0].personId);
    const time = people.timeTogether(friend, d.commitments, GROUPS);
    assert.ok(people.stageRank(people.warmthStage(time, true)) >= people.stageRank("kindling"), key + " stage");
    assert.ok(people.pairTags(friend, d.commitments, GROUPS).includes("Plan makers"), key + " tag");
    const waiting = key === "priya" ? 1 : 0; // only Priya has a question older than 48 hours
    assert.equal(logic.waitingOn(d.messages, NOW).length, waiting, key + " waiting");
    assert.equal(logic.empowerScore(d.meetups, d.answers, d.messages, NOW), 10 + 13 + 2 - 2 * waiting, key + " score"); // 1 meetup, 8 + 5 answers, 2 chat days, minus 2 per waiting thread
  });
});

test("build is repeatable: same inputs, same history", () => {
  assert.deepEqual(demo.build("rick", NOW, GROUPS, POP, QUESTIONS), demo.build("rick", NOW, GROUPS, POP, QUESTIONS));
});

/* What Home's action inbox shows for one saved user: the same three rules js/home.js reads. */
function inboxOf(d, now) {
  const due = d.commitments.filter((c) => new Date(c.startsAt) <= now && logic.canCheckIn(c, GROUPS.find((g) => g.id === c.groupId), now));
  return {
    picks: logic.picksPending(d.commitments, d.passes || [], now),
    messages: logic.awaitingReply(d.messages, now).length,
    checkIns: new Set(due.concat(logic.awaitingReflection(d.commitments, d.reflections)).map((c) => c.id)).size
  };
}

test("each sample user opens Home on a different action inbox", () => {
  const inboxes = Object.fromEntries(demo.list().map(({ key }) => [key, inboxOf(demo.build(key, NOW, GROUPS, POP, QUESTIONS), NOW)]));
  assert.deepEqual(inboxes, {
    maya: { picks: true, messages: 1, checkIns: 1 },    // all three
    rick: { picks: true, messages: 0, checkIns: 0 },    // picks to select only
    priya: { picks: false, messages: 1, checkIns: 1 }   // picks selected; a friend waiting and a check-in due
  });
  assert.equal(new Set(Object.values(inboxes).map((i) => JSON.stringify(i))).size, 3);
});

test("the friend waiting on a sample user is a match whose thread opens, and only Priya's question is overdue", () => {
  ["maya", "priya"].forEach((key) => {
    const d = demo.build(key, NOW, GROUPS, POP, QUESTIONS);
    const [w] = logic.awaitingReply(d.messages, NOW);
    assert.ok(d.connections.some((k) => k.personId === w.personId), key + " friend is a connection");
    assert.equal(w.overdue, key === "priya", key + " overdue");
  });
});

module.exports = { inboxOf };
