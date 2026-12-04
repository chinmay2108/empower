/* local-events.test.js: the Luma keep rule, shape check and duplicate key
   (js/local-events.js). The page fixture is a real capture of the Luma New
   York feed, saved as is. */

const test = require("node:test");
const assert = require("node:assert/strict");

const le = require("../js/local-events.js");
const PAGE = require("./fixtures/luma-nyc-page.json");
const DEDUPE = require("./fixtures/dedupe-titles.json");

const NOW = new Date("2026-12-05T12:00:00Z");

// A real entry from the page, with only the named parts changed.
function entry(over) {
  const base = JSON.parse(JSON.stringify(PAGE.entries[0]));
  return Object.assign(base, over || {});
}
function withTicket(t) {
  const e = entry();
  e.ticket_info = Object.assign({}, e.ticket_info, t);
  return e;
}

test("the real entry 0 is a kept free event", () => {
  const e = entry();
  assert.equal(e.registration_availability, "open");
  assert.deepEqual(le.lumaVerdict(withTicket({ is_free: true, price: null })), { keep: true });
});

test("a paid event at 4000 cents is kept, at 4001 it is dropped as over_cap", () => {
  assert.deepEqual(le.lumaVerdict(withTicket({ is_free: false, price: { cents: 4000, currency: "usd" } })), { keep: true });
  assert.deepEqual(le.lumaVerdict(withTicket({ is_free: false, price: { cents: 4001, currency: "usd" } })), { keep: false, reason: "over_cap" });
});

test("a paid event with no price is dropped, never guessed free", () => {
  assert.deepEqual(le.lumaVerdict(withTicket({ is_free: false, price: null })), { keep: false, reason: "over_cap" });
});

test("each sold-out signal gives sold_out on its own", () => {
  const flag = withTicket({ is_sold_out: true });
  assert.equal(flag.registration_availability, "open");
  assert.deepEqual(le.lumaVerdict(flag), { keep: false, reason: "sold_out" });
  const avail = entry({ registration_availability: "sold-out" });
  assert.equal(avail.ticket_info.is_sold_out, false);
  assert.deepEqual(le.lumaVerdict(avail), { keep: false, reason: "sold_out" });
});

test("any other availability than open is not_open", () => {
  assert.deepEqual(le.lumaVerdict(entry({ registration_availability: "waitlist" })), { keep: false, reason: "not_open" });
  assert.deepEqual(le.lumaVerdict(entry({ registration_availability: "past" })), { keep: false, reason: "not_open" });
});

test("an online event is dropped as online", () => {
  const e = entry();
  e.event.location_type = "online";
  assert.deepEqual(le.lumaVerdict(e), { keep: false, reason: "online" });
});

test("the first failing test wins, in the order sold_out, not_open, over_cap, online", () => {
  const e = withTicket({ is_sold_out: true, is_free: false, price: { cents: 9000 } });
  e.event.location_type = "online";
  e.registration_availability = "waitlist";
  assert.equal(le.lumaVerdict(e).reason, "sold_out");
  e.ticket_info.is_sold_out = false;
  assert.equal(le.lumaVerdict(e).reason, "not_open");
  e.registration_availability = "open";
  assert.equal(le.lumaVerdict(e).reason, "over_cap");
  e.ticket_info.price = { cents: 100 };
  assert.equal(le.lumaVerdict(e).reason, "online");
});

test("checkLumaPage accepts the real page and names each failure", () => {
  assert.equal(le.checkLumaPage(PAGE), undefined);
  assert.throws(() => le.checkLumaPage({ entries: [] }), /no entries/);
  assert.throws(() => le.checkLumaPage({}), /no entries/);
  assert.throws(() => le.checkLumaPage(null), /no entries/);
  const noTicket = entry();
  delete noTicket.ticket_info;
  assert.throws(() => le.checkLumaPage({ entries: [entry(), noTicket] }), /ticket_info/);
  const noAvail = entry();
  delete noAvail.registration_availability;
  assert.throws(() => le.checkLumaPage({ entries: [entry(), noAvail] }), /registration_availability/);
});

test("lumaPageToRows refuses a changed page instead of returning zero rows", () => {
  assert.throws(() => le.lumaPageToRows({ entries: [] }, NOW), /no entries/);
});

test("normaliseText and floorTo15 follow the rule", () => {
  assert.equal(le.normaliseText("  Café — Night!! "), "café night");
  assert.equal(le.floorTo15("2026-12-05T19:14:59.999Z"), "2026-12-05T19:00:00.000Z");
  assert.equal(le.floorTo15("2026-12-05T19:15:00Z"), "2026-12-05T19:15:00.000Z");
  assert.equal(le.floorTo15("2026-12-05T19:47:30Z"), "2026-12-05T19:45:00.000Z");
  assert.equal(le.floorTo15("2026-12-05T15:14:00-04:00"), "2026-12-05T19:00:00.000Z");
});

test("two titles that differ only in punctuation, 12 minutes apart in one bucket, give one key", () => {
  const a = le.dedupeKey("Newlab", "2026-12-05T19:02:00.000Z", "Print Is Dead. Long Live Print!");
  const b = le.dedupeKey("NEWLAB", "2026-12-05T19:14:00.000Z", "print is dead -- long live print");
  assert.equal(a, b);
  assert.equal(a, "newlab|2026-12-05T19:00:00.000Z|print is dead long live print");
  assert.notEqual(a, le.dedupeKey("Newlab", "2026-12-05T19:15:00.000Z", "Print Is Dead. Long Live Print!"));
});

test("the 5 real titles in dedupe-titles.json normalise and floor as recorded", () => {
  assert.equal(DEDUPE.cases.length, 5);
  DEDUPE.cases.forEach((c) => {
    assert.ok(PAGE.entries.some((e) => e.event.name === c.title && e.event.start_at === c.start), `${c.title} is on the captured page`);
    assert.equal(le.normaliseText(c.title), c.normalised);
    assert.equal(le.floorTo15(c.start), c.floored);
  });
});

test("inNycBox uses the New York box and refuses null", () => {
  assert.equal(le.inNycBox(40.7128, -74.006), true);
  assert.equal(le.inNycBox(40.49, -74.27), true);
  assert.equal(le.inNycBox(40.92, -73.68), true);
  assert.equal(le.inNycBox(40.48, -74.0), false);
  assert.equal(le.inNycBox(40.7, -73.67), false);
  assert.equal(le.inNycBox(null, -74), false);
  assert.equal(le.inNycBox(40.7, null), false);
});

test("lumaEntryToRow fills every column from the real entry", () => {
  const row = le.lumaEntryToRow(PAGE.entries[0], NOW);
  assert.deepEqual(row, {
    source: "luma",
    source_id: "evt-EiTem5hEXMIlE9r",
    title: "PRINT IS DEAD. LONG LIVE PRINT.",
    venue: "Newlab",
    address: "Newlab, 19 Morris Ave, Brooklyn, NY 11205, USA",
    url: "https://lu.ma/0h48ud0y",
    availability: "open",
    starts_at: "2026-12-04T22:00:00.000Z",
    ends_at: "2026-12-05T01:00:00.000Z",
    lat: 40.6988592,
    lng: -73.9747271,
    min_price_cents: row.min_price_cents,
    is_free: PAGE.entries[0].ticket_info.is_free,
    dedupe_key: "newlab|2026-12-04T22:00:00.000Z|print is dead long live print",
    last_seen_at: "2026-12-05T12:00:00.000Z"
  });
  assert.ok(row.min_price_cents === null || Number.isInteger(row.min_price_cents));
});

test("a hidden address falls back to the area, and coordinates may be null", () => {
  const hidden = PAGE.entries[1];
  assert.equal(hidden.event.geo_address_info.mode, "obfuscated");
  const row = le.lumaEntryToRow(hidden, NOW);
  assert.equal(row.venue, "Little Italy");
  assert.equal(row.address, "New York, NY");
  const noCoord = JSON.parse(JSON.stringify(PAGE.entries[0]));
  delete noCoord.event.coordinate;
  delete noCoord.event.geo_address_info.place_coordinate;
  const r2 = le.lumaEntryToRow(noCoord, NOW);
  assert.equal(r2.lat, null);
  assert.equal(r2.lng, null);
});

test("free events have 0 cents, paid events their price, an absolute url is kept", () => {
  const free = PAGE.entries.find((e) => e.ticket_info.is_free);
  assert.equal(le.lumaEntryToRow(free, NOW).min_price_cents, 0);
  const paid = PAGE.entries.find((e) => e.ticket_info.price && !e.ticket_info.is_free);
  assert.equal(le.lumaEntryToRow(paid, NOW).min_price_cents, paid.ticket_info.price.cents);
  const abs = JSON.parse(JSON.stringify(free));
  abs.event.url = "https://luma.com/abc";
  assert.equal(le.lumaEntryToRow(abs, NOW).url, "https://luma.com/abc");
});

test("the captured page: counts add up, every kept row is open, in person and capped", () => {
  const out = le.lumaPageToRows(PAGE, NOW);
  const d = out.dropped;
  assert.equal(out.fetched, PAGE.entries.length);
  assert.equal(out.kept, out.rows.length);
  assert.equal(out.fetched, out.kept + d.sold_out + d.not_open + d.over_cap + d.online);
  assert.ok(out.kept > 0, "the captured page keeps some events");
  out.rows.forEach((r) => {
    assert.equal(r.source, "luma");
    assert.equal(r.availability, "open");
    assert.ok(r.is_free || r.min_price_cents <= 4000);
    assert.match(r.url, /^https:\/\//);
  });
  assert.equal(new Set(out.rows.map((r) => r.source_id)).size, out.rows.length);
});

test("every kept row from the captured page carries lat and lng, or the count that do not is named", () => {
  const out = le.lumaPageToRows(PAGE, NOW);
  const without = out.rows.filter((r) => typeof r.lat !== "number" || typeof r.lng !== "number").length;
  assert.equal(out.missingCoords, without);
  assert.equal(without, 0, `${without} of ${out.kept} kept rows have no lat/lng`);
  const inBox = out.rows.filter((r) => le.inNycBox(r.lat, r.lng)).length;
  assert.ok(inBox > 0, "some kept rows fall inside the New York box");
});
