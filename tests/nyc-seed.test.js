/* nyc-seed.test.js: the New York seed data. This file holds the group half; the people half is added by the people task. */
const test = require("node:test");
const assert = require("node:assert");
const GROUPS = require("../data/groups.js");

const NYC_ADDRESS = /(Manhattan|New York|Brooklyn|Queens|Bronx|Staten Island), NY( \d{5})?$/;

test("Given the seed groups, Then the ids are exactly g01 to g16", () => {
  const want = Array.from({ length: 16 }, (_, i) => "g" + String(i + 1).padStart(2, "0"));
  assert.deepEqual(GROUPS.map((g) => g.id), want);
});

test("Given the seed groups, Then every group has a New York address, a source link, a checked date and a verify note", () => {
  GROUPS.forEach((g) => {
    assert.match(g.address || "", NYC_ADDRESS, g.id + " address must end in a New York borough and NY");
    assert.match(g.source || "", /^https:\/\/\S+$/, g.id + " source link");
    assert.match(g.checked || "", /^\d{4}-\d{2}-\d{2}$/, g.id + " checked date");
    assert.ok(typeof g.verify === "string" && g.verify.trim().length > 0, g.id + " verify note must not be empty");
  });
});

test("Given the seed groups, Then no group text names Charlottesville", () => {
  GROUPS.forEach((g) => {
    assert.ok(!/charlottesville|cville/i.test(JSON.stringify(g)), g.id + " still names Charlottesville");
  });
});

/* The people half: the 500 synthetic people live in New York. */
const PEOPLE = require("../data/population.js");
const NEIGHBORHOODS = require("../data/nyc-neighborhoods.js");

const OLD_NEIGHBORHOODS = ["Downtown", "Belmont", "Fry's Spring", "Rugby", "Fifeville", "North Downtown",
  "Locust Grove", "Woolen Mills", "The Corner", "Barracks Road", "Pantops", "Greenbrier"];

test("Given the synthetic people, Then the ids are exactly u001 to u500", () => {
  const want = Array.from({ length: 500 }, (_, i) => "u" + String(i + 1).padStart(3, "0"));
  assert.deepEqual(PEOPLE.map((p) => p.id), want);
});

test("Given the synthetic people, Then every neighborhood is in data/nyc-neighborhoods.js", () => {
  assert.ok(NEIGHBORHOODS.length > 100, "the neighborhood list must be the real NTA list, not a stub");
  const known = new Set(NEIGHBORHOODS);
  PEOPLE.forEach((p) => assert.ok(known.has(p.neighborhood), p.id + " neighborhood not in the list: " + p.neighborhood));
});

test("Given the synthetic people, Then no person's text names Charlottesville or an old Charlottesville neighborhood", () => {
  PEOPLE.forEach((p) => {
    const text = JSON.stringify(p);
    assert.ok(!/charlottesville|cville/i.test(text), p.id + " still names Charlottesville");
    OLD_NEIGHBORHOODS.forEach((n) => assert.ok(!text.includes(n), p.id + " still names the old neighborhood " + n));
  });
});

test("Given the synthetic people, Then no bio says the person moved from New York", () => {
  PEOPLE.forEach((p) => assert.ok(!/from New York/i.test(p.bio), p.id + " bio: " + p.bio));
});
