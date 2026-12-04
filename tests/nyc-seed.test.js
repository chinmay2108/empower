/* nyc-seed.test.js: the New York seed data. This file holds the group half; the people half is added by the people task. */
const test = require("node:test");
const assert = require("node:assert");
const GROUPS = require("../data/groups.js");

const NYC_ADDRESS = /(Manhattan|New York|Brooklyn|Queens|Bronx|Staten Island), NY( \d{5})?$/;

test("Given the seed groups, Then the ids are exactly g01 to g15", () => {
  const want = Array.from({ length: 15 }, (_, i) => "g" + String(i + 1).padStart(2, "0"));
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
