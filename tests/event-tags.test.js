const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { tagEvent } = require("../js/event-tags.js");
const le = require("../js/local-events.js");
const LUMA = require("./fixtures/luma-nyc-page.json");
const KT = require("./fixtures/killing-tonight-sample.json");
const PARKS = require("./fixtures/nyc-parks-sample.json");
const VOLO = require("./fixtures/volo-sample.json");
const EB = require("./fixtures/eventbrite-events.json");
const MAHJ = le.mahjParseEvents(fs.readFileSync(path.join(__dirname, "fixtures/mahjmahj-page.html"), "utf8"));
const NOW = new Date("2026-12-05T12:00:00Z");
const EMPTY = { category: null, energy: null, format: null, setting: null, cost: null,
  recurrence: null, entry: null, crowd_size: null, tag_evidence: {} };
const fields = Object.keys(EMPTY).filter(k => k !== "tag_evidence");

 test("no evidence means all eight tags null and empty evidence; cost uses only row price fields", () => {
  for (const source of ["luma", "killingtonight", "nycparks", "volo", "mahjmahj"]) {
    assert.deepEqual(tagEvent({ title: "An evening", venue: "Somewhere" }, {}, source), EMPTY);
  }
  assert.deepEqual(tagEvent({ is_free: true }, {}, "luma"), { ...EMPTY, cost: "free", tag_evidence: { cost: "row.is_free is true" } });
  assert.deepEqual(tagEvent({ min_price_cents: 1500 }, {}, "volo"), { ...EMPTY, cost: "paid", tag_evidence: { cost: "row.min_price_cents > 0" } });
  assert.equal(tagEvent({ is_free: true, min_price_cents: 1500 }, {}, "volo").cost, "free");
  for (const price of [0, -1, null, "1500", NaN, Infinity]) assert.equal(tagEvent({ min_price_cents: price }, {}, "luma").cost, null);
  assert.deepEqual(tagEvent({ title: "Free admission" }, { ticket_info: { is_free: true } }, "luma"), EMPTY);
});

test("keywords match whole words, not parkour, and an address on Park Avenue is not a park", () => {
  assert.deepEqual(tagEvent({ title: "parkour artistry socialite", venue: "400 Park Ave S" }, {}, "luma"), EMPTY);
  assert.equal(tagEvent({ venue: "Prospect Park" }, {}, "volo").setting, "outdoor");
  assert.equal(tagEvent({ venue: "Park Slope Library" }, {}, "luma").setting, null);
  assert.equal(tagEvent({ venue: "Battery Park City Gallery" }, {}, "luma").setting, "indoor");
});

test("Luma guest_count and registration evidence come from the fixture, not host biographies", () => {
  const raw = LUMA.entries[0];
  const tags = tagEvent(le.lumaEntryToRow(raw, NOW), raw, "luma");
  assert.equal(tags.crowd_size, "large");
  assert.match(tags.tag_evidence.crowd_size, /guest_count.*356/);
  assert.equal(tags.entry, "ticketed");
  assert.equal(tags.category, null, "host and guest biographies are not event evidence");
});

test("Luma guest_count 0 does not establish crowd size", () => {
  const tags = tagEvent({}, { guest_count: 0 }, "luma");
  assert.equal(tags.crowd_size, null);
  assert.equal(Object.hasOwn(tags.tag_evidence, "crowd_size"), false);
});

test("Luma guest_count 40 does not establish crowd size", () => {
  const tags = tagEvent({}, { guest_count: 40 }, "luma");
  assert.equal(tags.crowd_size, null);
  assert.equal(Object.hasOwn(tags.tag_evidence, "crowd_size"), false);
});

test("Luma guest_count 150 establishes a large crowd lower bound", () => {
  const tags = tagEvent({}, { guest_count: 150 }, "luma");
  assert.equal(tags.crowd_size, "large");
  assert.match(tags.tag_evidence.crowd_size, /guest_count.*150/);
});

test("Rudolph Runs Wild is not evidence of an activity format", () => {
  const tags = tagEvent({ title: "Rudolph Runs Wild" }, {}, "luma");
  assert.equal(tags.format, null);
  assert.equal(Object.hasOwn(tags.tag_evidence, "format"), false);
});

test("Killing Tonight comedy is explicit in the venue, never assumed from the source", () => {
  const raw = KT.shows[0];
  const tags = tagEvent(le.ktShowToRow(raw, NOW), raw, "killingtonight");
  assert.equal(tags.category, "comedy");
  assert.match(tags.tag_evidence.category, /venue.*Comedy/i);
  assert.equal(tags.entry, null, "a listing URL or price is not an advance-ticket requirement");
});

test("Parks categories and event description provide fitness, high energy, activity and routine", () => {
  const raw = PARKS.find(x => x.title.includes("Bodyweight Blast"));
  const tags = tagEvent(le.parksEventToRow(raw, NOW), raw, "nycparks");
  assert.equal(tags.category, "fitness");
  assert.equal(tags.energy, "high");
  assert.equal(tags.format, "activity");
  assert.equal(tags.setting, "indoor", "Field House is not outdoors just because it is in a park");
  const run = PARKS[0];
  assert.equal(tagEvent(le.parksEventToRow(run, NOW), run, "nycparks").recurrence, "routine");
});

test("Volo program and registration evidence do not turn remaining spots into crowd size", () => {
  const raw = VOLO.data.discover_daily[0];
  const tags = tagEvent(le.voloItemToRow(raw, NOW), raw, "volo");
  assert.equal(tags.category, "sports");
  assert.equal(tags.format, "activity");
  assert.equal(tags.entry, "ticketed");
  assert.equal(tags.crowd_size, null);
  assert.equal(tags.recurrence, null, "Sunday does not mean weekly");
  const game = VOLO.data.discover_daily.find(x => x.game);
  assert.equal(tagEvent(le.voloItemToRow(game, NOW), game, "volo").recurrence, null, "a league's individual game is not a recurring event");
});

test("MahjMahj event title and Eventbrite ticket availability evidence games and entry", () => {
  const listing = MAHJ.find(x => x.name.startsWith("Weekly Tuesday"));
  const eb = EB[listing.eventbriteId];
  const tags = tagEvent(le.mahjToRow(listing, eb, NOW), { listing, eb }, "mahjmahj");
  assert.equal(tags.category, "games");
  assert.equal(tags.format, "activity");
  assert.equal(tags.recurrence, "routine");
  assert.equal(tags.entry, "ticketed");
  assert.equal(tags.crowd_size, null, "the captured Eventbrite records have no capacity");
});

test("every non-null tag in every fixture-derived kept row has its own evidence", () => {
  const feeds = [le.lumaPageToRows(LUMA, NOW), le.ktFeedToRows(KT, NOW), le.parksFeedToRows(PARKS, NOW),
    le.voloFeedToRows(VOLO, NOW), le.mahjFeedToRows(MAHJ, EB, NOW)];
  for (const feed of feeds) {
    assert.ok(feed.rows.length);
    for (const row of feed.rows) {
      for (const field of fields) {
        assert.ok(Object.hasOwn(row, field), row.source + " missing " + field);
        if (row[field] !== null) assert.ok(row.tag_evidence[field], row.source + " unexplained " + field);
        else assert.ok(!Object.hasOwn(row.tag_evidence, field));
      }
      assert.deepEqual(Object.keys(row.tag_evidence).sort(), fields.filter(k => row[k] !== null).sort());
    }
  }
});

test("explicit energy, recurrence, entry and crowd words; ambiguous or negated evidence stays null", () => {
  assert.equal(tagEvent({ title: "Low-energy one-time workshop, no RSVP required, capacity 19" }, {}, "luma").crowd_size, "small");
  for (const [n, size] of [[0,null],[19,null],[20,null],[100,null],[101,"large"]]) {
    assert.equal(tagEvent({}, { guest_count: n }, "luma").crowd_size, size);
  }
  const tags = tagEvent({ title: "Medium energy one-off workshop, no registration required" }, {}, "luma");
  assert.equal(tags.energy, "medium");
  assert.equal(tags.recurrence, "one-time");
  assert.equal(tags.entry, "walk-in");
  assert.equal(tagEvent({ title: "Indoor and outdoor gathering" }, {}, "luma").setting, null);
  assert.equal(tagEvent({ title: "Not outdoors" }, {}, "luma").setting, null);
  assert.equal(tagEvent({ title: "No tickets required" }, {}, "luma").entry, "walk-in");
});

test("tagging is deterministic and does not mutate row or raw event", () => {
  const row = { title: "Weekly Mahjong game", is_free: true };
  const raw = LUMA.entries[0];
  const before = JSON.stringify({ row, raw });
  assert.deepEqual(tagEvent(row, raw, "luma"), tagEvent(row, raw, "luma"));
  assert.equal(JSON.stringify({ row, raw }), before);
});
