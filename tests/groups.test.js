/* groups.test.js: every seed group is a real, checkable weekly group with valid fields. */
const test = require("node:test");
const assert = require("node:assert");
const GROUPS = require("../data/groups.js");

test("Given the seed groups, Then ids are unique and every field the rules read is valid", () => {
  const ids = new Set();
  GROUPS.forEach((g) => {
    assert.ok(!ids.has(g.id), "duplicate id " + g.id);
    ids.add(g.id);
    assert.ok(Number.isInteger(g.weekday) && g.weekday >= 0 && g.weekday <= 6, g.id + " weekday");
    assert.match(g.time, /^([01]\d|2[0-3]):[0-5]\d$/, g.id + " time");
    assert.ok(g.durationMin > 0, g.id + " durationMin");
    assert.ok(["high", "medium", "low"].includes(g.structure), g.id + " structure");
    assert.ok(["doing", "talking"].includes(g.mode), g.id + " mode");
    assert.ok(g.typicalSize > 0, g.id + " typicalSize");
    assert.ok(Array.isArray(g.interests) && g.interests.length > 0, g.id + " interests");
    ["name", "category", "venue", "description"].forEach((k) => assert.ok(g[k], g.id + " " + k));
  });
});

test("Given the seed groups, Then each one is real: a public https source and the date someone checked it", () => {
  GROUPS.forEach((g) => {
    assert.match(g.source, /^https:\/\//, g.id + " source");
    assert.match(g.checked, /^\d{4}-\d{2}-\d{2}$/, g.id + " checked");
    assert.equal(typeof g.verify, "string", g.id + " verify");
    assert.ok(!/sample/i.test(g.venue), g.id + " still has a sample venue");
  });
});

test("Given a group with `weekdays`, Then it meets on each of those days, one session a day, and `weekday` is one of them", () => {
  const schedule = require("../js/schedule.js");
  const daily = GROUPS.filter((g) => g.weekdays);
  assert.ok(daily.length >= 1, "no group lists weekdays");
  daily.forEach((g) => {
    assert.ok(Array.isArray(g.weekdays) && g.weekdays.every((d) => Number.isInteger(d) && d >= 0 && d <= 6), g.id + " weekdays");
    assert.ok(g.weekdays.includes(g.weekday), g.id + " weekday is not in weekdays");
    const sessions = schedule.upcomingSessions([g], new Date(2026, 11, 7), 7);
    assert.equal(sessions.length, g.weekdays.length, g.id);
    assert.deepEqual(sessions.map((s) => new Date(s.startsAt).getDay()).sort(), g.weekdays.slice().sort(), g.id);
  });
  const weekly = { id: "gx", weekday: 2, time: "18:30", durationMin: 60 };
  assert.equal(schedule.upcomingSessions([weekly], new Date(2026, 11, 7), 14).length, 2);
});

test("Given a synthetic seed group, Then it says so and still has a source, a checked date and a verify note", () => {
  const synthetic = GROUPS.filter((g) => g.synthetic);
  assert.deepEqual(synthetic.map((g) => g.name), ["Hot Pot Tasting Night"]);
  synthetic.forEach((g) => assert.match(g.verify, /^SYNTHETIC/, g.id));
});
