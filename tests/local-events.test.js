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
    category: null,
    energy: null,
    format: null,
    setting: null,
    cost: "free",
    recurrence: null,
    entry: "ticketed",
    crowd_size: "large",
    tag_evidence: {
      cost: "row.is_free is true",
      entry: "raw.registration_availability is open with ticket_info",
      crowd_size: "raw.guest_count = 356"
    },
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

/* ---------- Killing Tonight and NYC Parks ----------
   Real captures of both feeds (tests/fixtures/killing-tonight-sample.json,
   nyc-parks-sample.json), 2026-12-06, trimmed to the fields the rules read.
   The clock for these tests is 17:00 New York time on the capture day. */

const KT = require("./fixtures/killing-tonight-sample.json");
const PARKS = require("./fixtures/nyc-parks-sample.json");
const NOW2 = new Date("2026-12-06T22:00:00Z");

function ktShow(pred, over) {
  const s = JSON.parse(JSON.stringify(KT.shows.find(pred)));
  return Object.assign(s, over || {});
}
const ktInWindow = (s) => s.start_local.length === 16 && s.start_local >= "2026-12-07" && s.start_local < "2026-12-20" && s.venue.region === "NY";
const ktPriced = (s) => ktInWindow(s) && s.price && s.price.min > 0 && s.price.min <= 40;
function parksEvent(pred, over) {
  const e = JSON.parse(JSON.stringify(PARKS.find(pred)));
  return Object.assign(e, over || {});
}
const parksPlain = (e) =>
  e.starttime && e.starttime >= "2026-12-07" && e.coordinates && !/virtual|online/i.test(e.categories || "") &&
  !/admission|ticket|\$|fee|cost/i.test(e.title + " " + e.description);

test("Killing Tonight: a priced show at $40 or under, in New York state, in the window, is kept", () => {
  assert.deepEqual(le.ktVerdict(ktShow(ktPriced), NOW2), { keep: true });
});

test("Killing Tonight: a show with no price is no_price, never assumed cheap", () => {
  const s = ktShow(ktInWindow, { price: null });
  assert.deepEqual(le.ktVerdict(s, NOW2), { keep: false, reason: "no_price" });
  assert.deepEqual(le.ktVerdict(ktShow(ktInWindow, { price: { min: null, max: null, currency: "USD" } }), NOW2), { keep: false, reason: "no_price" });
  assert.deepEqual(le.ktVerdict(ktShow(ktInWindow, { price: { min: 20, max: null, currency: "EUR" } }), NOW2), { keep: false, reason: "no_price" });
});

test("Killing Tonight: the cap is on the lowest listed price: $40 kept, $40.01 over_cap, min $35 / max $60 kept", () => {
  const at = (p) => le.ktVerdict(ktShow(ktInWindow, { price: p }), NOW2);
  assert.deepEqual(at({ min: 40, max: null, currency: "USD" }), { keep: true });
  assert.deepEqual(at({ min: 40.01, max: null, currency: "USD" }), { keep: false, reason: "over_cap" });
  assert.deepEqual(at({ min: 35, max: 60, currency: "USD" }), { keep: true });
  assert.deepEqual(at({ min: null, max: 30, currency: "USD" }), { keep: true });
  assert.deepEqual(at({ min: 0, max: 0, currency: "USD" }), { keep: true });
});

test("Killing Tonight: a real show listed above $40 is over_cap", () => {
  const s = ktShow((x) => ktInWindow(x) && x.price && x.price.min > 40);
  assert.deepEqual(le.ktVerdict(s, NOW2), { keep: false, reason: "over_cap" });
});

test("Killing Tonight: a show outside New York state is out_of_area", () => {
  const s = ktShow((x) => x.venue.region !== "NY" && x.start_local < "2026-12-20" && x.start_local >= "2026-12-07");
  assert.notEqual(s.venue.region, "NY");
  assert.deepEqual(le.ktVerdict(s, NOW2), { keep: false, reason: "out_of_area" });
});

test("Killing Tonight: a show in West Nyack, NY (Rockland County) is out_of_area; Brooklyn and Long Island City shows are kept", () => {
  const s = ktShow((x) => ktPriced(x));
  const at = (city) => { const x = JSON.parse(JSON.stringify(s)); x.venue.city = city; x.venue.region = "NY"; return le.ktVerdict(x, NOW2); };
  assert.deepEqual(at("West Nyack"), { keep: false, reason: "out_of_area" });
  assert.deepEqual(at("Brooklyn"), { keep: true });
  assert.deepEqual(at("Long Island City"), { keep: true });
  assert.deepEqual(at("  NEW YORK "), { keep: true });
  ["Manhattan", "Queens", "Bronx", "The Bronx", "Staten Island", "Astoria", "Far Rockaway"].forEach((c) => assert.deepEqual(at(c), { keep: true }, c));
  assert.deepEqual(at("Yonkers"), { keep: false, reason: "out_of_area" });
  assert.deepEqual(at(null), { keep: false, reason: "out_of_area" });
});

test("Killing Tonight: a show that started before now is past, one 14 days out or later is past_horizon, a date with no time is no_start", () => {
  const early = ktShow((x) => x.start_local < "2026-12-06T17:00" && x.start_local.length === 16);
  assert.deepEqual(le.ktVerdict(early, NOW2), { keep: false, reason: "past" });
  const far = ktShow((x) => x.start_local >= "2027-01-01");
  assert.deepEqual(le.ktVerdict(far, NOW2), { keep: false, reason: "past_horizon" });
  const dateOnly = ktShow((x) => x.start_local.length === 10);
  assert.deepEqual(le.ktVerdict(dateOnly, NOW2), { keep: false, reason: "no_start" });
  // exactly now + 14 days is past the horizon; one minute before it is not
  const edge = (iso) => le.ktVerdict(ktShow(ktPriced, { start_local: iso }), NOW2);
  assert.deepEqual(edge("2026-12-20T17:00"), { keep: false, reason: "past_horizon" });
  assert.deepEqual(edge("2026-12-20T16:59"), { keep: true });
  assert.deepEqual(edge("2026-12-06T17:00"), { keep: true });
  assert.deepEqual(edge("2026-12-06T16:59"), { keep: false, reason: "past" });
});

test("Killing Tonight: no category filter, a figure-drawing salon at a priced slot is kept", () => {
  // The live feed carried no non-comedy show on capture day, so the real show's name and venue are replaced.
  const salon = ktShow(ktPriced, { name: "Figure Drawing Salon", venue: { name: "Studio 54 Arts", address: null, city: "Brooklyn", region: "NY" } });
  assert.deepEqual(le.ktVerdict(salon, NOW2), { keep: true });
  assert.equal(le.ktShowToRow(salon, NOW2).title, "Figure Drawing Salon");
});

test("Killing Tonight: the first failing test wins, in the order out_of_area, no_start, past, past_horizon, no_price, over_cap", () => {
  const s = ktShow(ktPriced, { price: { min: 90, max: null, currency: "USD" }, start_local: "2026-12-01T20:00" });
  s.venue.region = "NJ";
  assert.equal(le.ktVerdict(s, NOW2).reason, "out_of_area");
  s.venue.region = "NY";
  assert.equal(le.ktVerdict(s, NOW2).reason, "past");
  s.start_local = "2027-03-01T20:00";
  assert.equal(le.ktVerdict(s, NOW2).reason, "past_horizon");
  s.start_local = "2026-12-08T20:00";
  assert.equal(le.ktVerdict(s, NOW2).reason, "over_cap");
  s.price = null;
  assert.equal(le.ktVerdict(s, NOW2).reason, "no_price");
});

test("Killing Tonight: the row carries the show's own page as url, source, price and is_free", () => {
  const s = ktShow(ktPriced);
  const row = le.ktShowToRow(s, NOW2);
  assert.equal(row.source, "killingtonight");
  assert.equal(row.source_id, s.id);
  assert.equal(row.url, s.url);
  assert.match(row.url, /^https:\/\/killingtonight\.com\//);
  assert.equal(row.title, s.name);
  assert.equal(row.venue, s.venue.name);
  assert.equal(row.min_price_cents, Math.round(s.price.min * 100));
  assert.equal(row.is_free, false);
  assert.equal(row.availability, "unknown");
  assert.equal(row.ends_at, null);
  assert.equal(row.lat, null);
  assert.equal(row.lng, null);
  assert.equal(row.last_seen_at, "2026-12-06T22:00:00.000Z");
  assert.equal(row.dedupe_key, le.dedupeKey(s.venue.name, row.starts_at, s.name));
  const free = le.ktShowToRow(ktShow(ktPriced, { price: { min: 0, max: 0, currency: "USD" } }), NOW2);
  assert.equal(free.min_price_cents, 0);
  assert.equal(free.is_free, true);
  assert.equal(le.ktShowToRow(ktShow(ktPriced, { price: { min: 37.15, max: 37.15, currency: "USD" } }), NOW2).min_price_cents, 3715);
});

test("Killing Tonight: start_local is New York wall-clock time, in winter and in summer", () => {
  const at = (iso) => le.ktShowToRow(ktShow(ktPriced, { start_local: iso }), NOW2).starts_at;
  assert.equal(at("2026-12-07T19:00"), "2026-12-08T00:00:00.000Z");
  assert.equal(at("2027-07-01T20:00"), "2027-07-02T00:00:00.000Z");
});

test("nyLocalToIso reads New York wall-clock text across the spring and autumn changes; null for anything else", () => {
  assert.equal(le.nyLocalToIso("2026-03-08T01:30:00.000"), "2026-03-08T06:30:00.000Z");
  assert.equal(le.nyLocalToIso("2026-03-08T03:30"), "2026-03-08T07:30:00.000Z");
  assert.equal(le.nyLocalToIso("2026-11-01T00:30"), "2026-11-01T04:30:00.000Z");
  assert.equal(le.nyLocalToIso("2026-11-01T03:30"), "2026-11-01T08:30:00.000Z");
  assert.equal(le.nyLocalToIso("2026-12-18"), null);
  assert.equal(le.nyLocalToIso(undefined), null);
  assert.equal(le.nyLocalToIso("soon"), null);
});

test("Killing Tonight: the fixture's counts add up and every kept row is capped, in New York state, in the window", () => {
  const out = le.ktFeedToRows(KT, NOW2);
  const d = out.dropped;
  assert.equal(out.fetched, KT.shows.length);
  assert.equal(out.kept, out.rows.length);
  assert.equal(out.fetched, out.kept + out.past_horizon + d.out_of_area + d.no_start + d.past + d.no_price + d.over_cap);
  assert.ok(out.kept > 0 && d.no_price > 0 && d.over_cap > 0 && d.out_of_area > 0 && d.past > 0 && d.no_start > 0 && out.past_horizon > 0);
  assert.deepEqual(Object.keys(d).sort(), ["no_price", "no_start", "out_of_area", "over_cap", "past"]);
  out.rows.forEach((r) => {
    assert.equal(r.source, "killingtonight");
    assert.ok(r.min_price_cents >= 0 && r.min_price_cents <= 4000);
    assert.ok(new Date(r.starts_at) >= NOW2 && new Date(r.starts_at) < new Date(NOW2.getTime() + 14 * 86400000));
  });
  assert.equal(new Set(out.rows.map((r) => r.source_id)).size, out.rows.length);
});

test("ktFeedToRows refuses a changed feed instead of returning zero rows", () => {
  assert.throws(() => le.ktFeedToRows({ shows: [] }, NOW2), /no shows/);
  assert.throws(() => le.ktFeedToRows({}, NOW2), /no shows/);
  assert.throws(() => le.ktFeedToRows(null, NOW2), /no shows/);
  const noVenue = JSON.parse(JSON.stringify(KT));
  delete noVenue.shows[3].venue;
  assert.throws(() => le.ktFeedToRows(noVenue, NOW2), /venue/);
  const noStart = JSON.parse(JSON.stringify(KT));
  delete noStart.shows[3].start_local;
  assert.throws(() => le.ktFeedToRows(noStart, NOW2), /start_local/);
});

test("NYC Parks: a plain free event is kept, as a free event", () => {
  const e = parksEvent(parksPlain);
  assert.deepEqual(le.parksVerdict(e, NOW2), { keep: true });
  const row = le.parksEventToRow(e, NOW2);
  assert.equal(row.source, "nycparks");
  assert.equal(row.source_id, e.guid);
  assert.equal(row.url, e.link.url);
  assert.equal(row.is_free, true);
  assert.equal(row.min_price_cents, 0);
  assert.equal(row.availability, "open");
  assert.equal(row.title, e.title);
  assert.equal(row.starts_at, le.nyLocalToIso(e.starttime));
  assert.equal(row.ends_at, le.nyLocalToIso(e.endtime));
  assert.equal(typeof row.lat, "number");
  assert.equal(typeof row.lng, "number");
  assert.ok(le.inNycBox(row.lat, row.lng));
  assert.equal(row.dedupe_key, le.dedupeKey(row.venue, row.starts_at, row.title));
  assert.equal(row.last_seen_at, "2026-12-06T22:00:00.000Z");
});

test("NYC Parks: 'admission' in the description is fee_mentioned", () => {
  const e = parksEvent((x) => /admission/i.test(x.description) && x.starttime && x.starttime >= "2026-12-06T18:00");
  assert.deepEqual(le.parksVerdict(e, NOW2), { keep: false, reason: "fee_mentioned" });
});

test("NYC Parks: each fee word, a $ amount and the title count; explicit free admission does not", () => {
  const v = (over) => le.parksVerdict(parksEvent(parksPlain, over), NOW2);
  ["Tickets are $12", "A small fee applies", "Cost: see the desk", "General admission", "Price of entry", "Suggested donation $3"].forEach((d) => {
    assert.equal(v({ description: d }).reason, "fee_mentioned", d);
  });
  assert.equal(v({ title: "Ticketed Holiday Show" }).reason, undefined, "a word that only contains 'ticket' is not the word");
  assert.equal(v({ title: "Tickets Needed Workshop" }).reason, "fee_mentioned");
  assert.equal(v({ description: "Come as you are. Admission: Free&nbsp;All welcome." }).keep, true);
  assert.equal(v({ description: "Free admission for everyone." }).keep, true);
  assert.equal(v({ description: "No cost to join, no fee." }).keep, true);
  assert.equal(v({ description: "Admission:&nbsp;General Admission: $10.00" }).reason, "fee_mentioned");
});

test("NYC Parks: a virtual event is online; an event with no start time is no_start", () => {
  const virtual = parksEvent((x) => /virtual\/online/i.test(x.categories) && x.starttime);
  assert.deepEqual(le.parksVerdict(virtual, NOW2), { keep: false, reason: "online" });
  const noStart = parksEvent((x) => !x.starttime);
  assert.deepEqual(le.parksVerdict(noStart, NOW2), { keep: false, reason: "no_start" });
});

test("NYC Parks: coordinates outside the New York box are out_of_area; no coordinates is kept with null lat and lng", () => {
  assert.deepEqual(le.parksVerdict(parksEvent(parksPlain, { coordinates: "39.95, -75.16" }), NOW2), { keep: false, reason: "out_of_area" });
  const none = parksEvent((x) => !x.coordinates && x.starttime && !/admission|\$|ticket|fee|cost/i.test(x.title + x.description), { starttime: "2026-12-08T10:00:00.000" });
  assert.equal(none.coordinates, undefined);
  assert.deepEqual(le.parksVerdict(none, NOW2), { keep: true });
  const row = le.parksEventToRow(none, NOW2);
  assert.equal(row.lat, null);
  assert.equal(row.lng, null);
});

test("NYC Parks: a past event is past, one 14 days out or later is past_horizon", () => {
  const past = parksEvent((x) => x.starttime && x.starttime < "2026-12-06T17:00");
  assert.deepEqual(le.parksVerdict(past, NOW2), { keep: false, reason: "past" });
  assert.deepEqual(le.parksVerdict(parksEvent(parksPlain, { starttime: "2026-12-20T17:00:00.000" }), NOW2), { keep: false, reason: "past_horizon" });
  assert.deepEqual(le.parksVerdict(parksEvent(parksPlain, { starttime: "2026-12-20T16:59:00.000" }), NOW2), { keep: true });
});

test("NYC Parks: the first failing test wins, in the order online, out_of_area, no_start, past, past_horizon, fee_mentioned", () => {
  const e = parksEvent(parksPlain, { categories: "Fitness | Virtual/Online Events", coordinates: "39.95, -75.16", starttime: "2026-12-01T10:00:00.000", description: "Admission $5" });
  assert.equal(le.parksVerdict(e, NOW2).reason, "online");
  e.categories = "Fitness";
  assert.equal(le.parksVerdict(e, NOW2).reason, "out_of_area");
  e.coordinates = "40.7, -74.0";
  assert.equal(le.parksVerdict(e, NOW2).reason, "past");
  e.starttime = "2027-02-01T10:00:00.000";
  assert.equal(le.parksVerdict(e, NOW2).reason, "past_horizon");
  e.starttime = "2026-12-08T10:00:00.000";
  assert.equal(le.parksVerdict(e, NOW2).reason, "fee_mentioned");
});

test("NYC Parks: HTML entities in a title are read as text, in the row and in its dedupe key", () => {
  const row = le.parksEventToRow(parksEvent(parksPlain, { title: "Scholar&#8217;s Garden &amp; Tour" }), NOW2);
  assert.equal(row.title, "Scholar’s Garden & Tour");
  assert.match(row.dedupe_key, /scholar s garden tour$/);
});

test("NYC Parks: the fixture's counts add up and every kept row is free, in the box or without coordinates", () => {
  const out = le.parksFeedToRows(PARKS, NOW2);
  const d = out.dropped;
  assert.equal(out.fetched, PARKS.length);
  assert.equal(out.kept, out.rows.length);
  assert.equal(out.fetched, out.kept + out.past_horizon + d.online + d.out_of_area + d.no_start + d.past + d.fee_mentioned);
  assert.ok(out.kept > 0 && d.online > 0 && d.no_start > 0 && d.past > 0 && d.fee_mentioned > 0);
  assert.deepEqual(Object.keys(d).sort(), ["fee_mentioned", "no_start", "online", "out_of_area", "past"]);
  out.rows.forEach((r) => {
    assert.equal(r.source, "nycparks");
    assert.equal(r.is_free, true);
    assert.equal(r.min_price_cents, 0);
    assert.ok(r.lat === null || le.inNycBox(r.lat, r.lng));
  });
  assert.equal(new Set(out.rows.map((r) => r.source_id)).size, out.rows.length);
});

test("parksFeedToRows refuses a changed feed instead of returning zero rows", () => {
  assert.throws(() => le.parksFeedToRows([], NOW2), /no events/);
  assert.throws(() => le.parksFeedToRows({ error: true }, NOW2), /no events/);
  assert.throws(() => le.parksFeedToRows([{ title: "x" }], NOW2), /guid/);
  assert.throws(() => le.parksFeedToRows([Object.assign({}, PARKS[3], { link: undefined })], NOW2), /link/);
});

test("parksWindow gives the New York wall-clock window for the Socrata query: now to now + 14 days", () => {
  assert.deepEqual(le.parksWindow(NOW2), { from: "2026-12-06T17:00:00", to: "2026-12-20T17:00:00" });
  assert.deepEqual(le.parksWindow(new Date("2027-07-01T03:30:00Z")), { from: "2027-06-30T23:30:00", to: "2027-07-14T23:30:00" });
});

/* ---------- Volo (pickup games, drop-ins, classes) ---------- */

const VOLO = require("./fixtures/volo-sample.json");
const VOLO_ITEMS = VOLO.data.discover_daily;
const voloById = (prefix) => VOLO_ITEMS.find((i) => i._id.startsWith(prefix));
const clone = (x) => JSON.parse(JSON.stringify(x));

test("Volo: the Jersey City rows are out_of_area, though their coordinates sit inside the box", () => {
  const jc = VOLO_ITEMS.filter((i) => /Jersey City/.test((i.league || i.game).venueByVenue.formatted_address));
  assert.equal(jc.length, 2);
  jc.forEach((i) => {
    const v = (i.league || i.game).venueByVenue;
    assert.ok(le.inNycBox(v.latitude, v.longitude), "the coordinates alone would keep it");
    assert.deepEqual(le.voloVerdict(i, NOW), { keep: false, reason: "out_of_area" });
  });
});

test("Volo: coordinates outside the New York box are out_of_area even with a NY address", () => {
  const item = clone(voloById("7154e959"));
  item.league.venueByVenue.latitude = 41.5;
  assert.deepEqual(le.voloVerdict(item, NOW), { keep: false, reason: "out_of_area" });
});

test("Volo: the $75 tournament is over_cap and starts at 10:00 New York time, not at local midnight", () => {
  const t = voloById("3339ff1a");
  assert.equal(t.event_start_date, "2026-12-13T05:00:00+00:00");
  assert.deepEqual(le.voloVerdict(t, NOW), { keep: false, reason: "over_cap" });
  const row = le.voloItemToRow(t, NOW);
  assert.equal(row.starts_at, "2026-12-13T15:00:00.000Z");
  assert.equal(row.ends_at, "2026-12-13T21:30:00.000Z");
  assert.equal(row.min_price_cents, 7500);
});

test("Volo: a pickup starts at its date plus the time string, and links to /d/<league_id>", () => {
  const p = voloById("7154e959");
  assert.deepEqual(le.voloVerdict(p, NOW), { keep: true });
  const row = le.voloItemToRow(p, NOW);
  assert.equal(row.source, "volo");
  assert.equal(row.source_id, p._id);
  assert.equal(row.title, p.league.display_name);
  assert.equal(row.venue, p.league.venueByVenue.shorthand_name);
  assert.equal(row.address, p.league.venueByVenue.formatted_address);
  assert.equal(row.lat, p.league.venueByVenue.latitude);
  assert.equal(row.lng, p.league.venueByVenue.longitude);
  assert.equal(row.url, "https://www.volosports.com/d/" + p.league_id);
  assert.equal(row.starts_at, "2026-12-06T15:30:00.000Z");
  assert.equal(row.ends_at, "2026-12-06T17:30:00.000Z");
  assert.equal(row.availability, "open");
  assert.equal(row.min_price_cents, 1500);
  assert.equal(row.is_free, false);
  assert.equal(row.dedupe_key, le.dedupeKey(row.venue, row.starts_at, row.title));
  assert.equal(row.last_seen_at, NOW.toISOString());
});

test("Volo: an evening event takes its New York date from event_start_date", () => {
  const row = le.voloItemToRow(voloById("a818745b"), NOW);
  assert.equal(row.starts_at, "2026-12-09T00:00:00.000Z");
});

test("Volo: a game row links to /game/<game_id> and takes its price from the drop-in field", () => {
  const g = voloById("57637cbc");
  assert.equal(g.league, null);
  assert.deepEqual(le.voloVerdict(g, NOW), { keep: true });
  const row = le.voloItemToRow(g, NOW);
  assert.equal(row.url, "https://www.volosports.com/game/" + g.game_id);
  assert.equal(row.min_price_cents, g.game.leagueByLeague.discover_dropin_non_member_price_cents);
  assert.equal(row.title, g.game.leagueByLeague.display_name);
  assert.equal(row.venue, g.game.venueByVenue.shorthand_name);
  const dear = clone(g);
  dear.game.leagueByLeague.discover_dropin_non_member_price_cents = 4001;
  assert.deepEqual(le.voloVerdict(dear, NOW), { keep: false, reason: "over_cap" });
});

test("Volo: no spots left, or no spots figure, is full", () => {
  [voloById("7154e959"), voloById("57637cbc")].forEach((item) => {
    const none = clone(item);
    if (none.league) none.league.registrationByRegistration.available_spots = 0;
    else none.game_drop_in_capacity.total_available_spots = 0;
    assert.deepEqual(le.voloVerdict(none, NOW), { keep: false, reason: "full" });
    const missing = clone(item);
    if (missing.league) missing.league.registrationByRegistration = null;
    else missing.game_drop_in_capacity = null;
    assert.deepEqual(le.voloVerdict(missing, NOW), { keep: false, reason: "full" });
  });
});

test("Volo: a $0 row is free, and $40 is kept while $40.01 is over_cap", () => {
  const f = voloById("7b803fd3");
  assert.deepEqual(le.voloVerdict(f, NOW), { keep: true });
  const row = le.voloItemToRow(f, NOW);
  assert.equal(row.is_free, true);
  assert.equal(row.min_price_cents, 0);
  const edge = clone(voloById("7154e959"));
  edge.league.discover_current_phase_non_member_price_cents = 4000;
  assert.deepEqual(le.voloVerdict(edge, NOW), { keep: true });
  edge.league.discover_current_phase_non_member_price_cents = 4001;
  assert.deepEqual(le.voloVerdict(edge, NOW), { keep: false, reason: "over_cap" });
  edge.league.discover_current_phase_non_member_price_cents = null;
  assert.deepEqual(le.voloVerdict(edge, NOW), { keep: false, reason: "over_cap" });
});

test("Volo: no readable start time is no_start; before now is past; 14 days or more out is past_horizon", () => {
  const base = voloById("7154e959");
  const noTime = clone(base);
  noTime.event_start_time_str = null;
  assert.deepEqual(le.voloVerdict(noTime, NOW), { keep: false, reason: "no_start" });
  assert.deepEqual(le.voloVerdict(base, new Date("2026-12-06T16:00:00Z")), { keep: false, reason: "past" });
  assert.deepEqual(le.voloVerdict(base, new Date("2026-11-22T15:30:00Z")), { keep: false, reason: "past_horizon" });
  const endBeforeStart = clone(base);
  endBeforeStart.event_end_time_str = "09:00";
  assert.equal(le.voloItemToRow(endBeforeStart, NOW).ends_at, "2026-12-06T15:30:00.000Z");
});

test("Volo: the fixture's counts add up", () => {
  const out = le.voloFeedToRows(VOLO, NOW);
  const d = out.dropped;
  assert.equal(out.fetched, 20);
  assert.equal(out.kept, out.rows.length);
  assert.equal(out.fetched, out.kept + out.past_horizon + d.out_of_area + d.no_start + d.past + d.full + d.over_cap);
  assert.deepEqual(Object.keys(d).sort(), ["full", "no_start", "out_of_area", "over_cap", "past"]);
  assert.deepEqual(d, { out_of_area: 2, no_start: 0, past: 0, full: 0, over_cap: 1 });
  assert.equal(out.kept, 17);
  out.rows.forEach((r) => {
    assert.equal(r.source, "volo");
    assert.ok(le.inNycBox(r.lat, r.lng));
    assert.ok(r.min_price_cents <= 4000);
  });
  assert.equal(new Set(out.rows.map((r) => r.source_id)).size, out.rows.length);
});

test("voloFeedToRows refuses a changed answer instead of returning zero rows", () => {
  assert.throws(() => le.voloFeedToRows({ errors: [{ message: "field 'x' not found" }] }, NOW), /field 'x' not found/);
  assert.throws(() => le.voloFeedToRows({ errors: [{ message: "boom" }], data: VOLO.data }, NOW), /boom/);
  assert.throws(() => le.voloFeedToRows({ data: {} }, NOW), /discover_daily/);
  assert.throws(() => le.voloFeedToRows({ data: { discover_daily: null } }, NOW), /discover_daily/);
  assert.throws(() => le.voloFeedToRows(null, NOW), /discover_daily/);
  assert.throws(() => le.voloFeedToRows({ data: { discover_daily: [] } }, NOW), /no events/);
  assert.throws(() => le.voloFeedToRows({ data: { discover_daily: [{ event_start_date: "2026-12-06T15:30:00Z" }] } }, NOW), /_id/);
});

/* ---------- MahjMahj (mahjong events; times from the Eventbrite API) ---------- */

const fs = require("node:fs");
const path = require("node:path");
const MAHJ_HTML = fs.readFileSync(path.join(__dirname, "fixtures", "mahjmahj-page.html"), "utf8");
const EB = require("./fixtures/eventbrite-events.json");
let MAHJ_CACHE = null;
const mahjAll = () => (MAHJ_CACHE = MAHJ_CACHE || le.mahjParseEvents(MAHJ_HTML));
const mahjById = (id) => mahjAll().find((l) => l.eventbriteId === id);
const MAHJ_NOW = NOW; // 2026-12-05T12:00Z; the window ends 2026-12-19T12:00Z

test("MahjMahj: the page's 20 ld+json events are parsed, with the Eventbrite id taken from the url", () => {
  assert.equal(mahjAll().length, 20);
  const m = mahjById("2005043484035");
  assert.equal(m.name, "Monday Mahjong");
  assert.equal(m.url, "https://www.eventbrite.com/e/monday-mahjong-tickets-2005043484035");
  assert.equal(m.venueName, "The Living Room (45 W 8th)");
  assert.equal(m.address, "45 West 8th Street, New York, NY");
  mahjAll().forEach((l) => assert.match(l.eventbriteId, /^\d{9,}$/));
});

test("MahjMahj: a page with no Event record is a failure, never zero listings", () => {
  assert.throws(() => le.mahjParseEvents("<html><body>nothing</body></html>"), /no events/i);
  assert.throws(() => le.mahjParseEvents('<script type="application/ld+json">{"@type":"Organization"}</script>'), /no events/i);
  assert.throws(() => le.mahjParseEvents(null), /no events/i);
});

test("MahjMahj: the listing's own startDate (16:00, no zone) is never used: the start is Eventbrite's start.utc", () => {
  const m = mahjById("2005043484035");
  assert.match(m.startDate, /T16:00:00$/); // kept only to pick the day to ask about
  const row = le.mahjToRow(m, EB["2005043484035"], MAHJ_NOW);
  assert.equal(row.starts_at, "2026-12-07T23:30:00.000Z"); // 18:30 New York, start.local
  assert.equal(row.ends_at, "2026-12-08T01:30:00.000Z");
});

test("MahjMahj: verdicts over the real 20, at 2026-12-05 12:00Z", () => {
  const reason = (id) => le.mahjVerdict(mahjById(id), EB[id], MAHJ_NOW);
  assert.deepEqual(reason("2005043484035"), { keep: false, reason: "sold_out" }); // no tickets available
  assert.deepEqual(reason("2005206045260"), { keep: false, reason: "over_cap" }); // $65.87
  assert.deepEqual(reason("2004810563363"), { keep: false, reason: "out_of_area" }); // Hoboken, NJ
  assert.deepEqual(reason("2005086832692"), { keep: false, reason: "sold_out" });
  assert.deepEqual(reason("1802295497349"), { keep: true }); // $12.51
  assert.deepEqual(reason("1986451699507"), { keep: true }); // $0
  assert.deepEqual(reason("2005494245274"), { keep: true }); // exactly $40.00
  assert.deepEqual(reason("2005657589842"), { keep: false, reason: "past_horizon" }); // Dec 21
});

test("MahjMahj: the whole feed counts kept and dropped by reason", () => {
  const f = le.mahjFeedToRows(mahjAll(), EB, MAHJ_NOW);
  assert.equal(f.fetched, 20);
  assert.equal(f.kept, 6);
  assert.equal(f.rows.length, 6);
  assert.deepEqual(f.dropped, { out_of_area: 4, no_start: 0, online: 0, cancelled: 0, past: 0, sold_out: 3, over_cap: 2 }); // 4 New Jersey listings, 2 of them inside the window
  assert.equal(f.past_horizon, 5);
});

test("MahjMahj: a listing Eventbrite could not time (no answer, or no start.utc) is no_start", () => {
  const m = mahjById("1802295497349");
  assert.deepEqual(le.mahjVerdict(m, null, MAHJ_NOW), { keep: false, reason: "no_start" });
  const noUtc = clone(EB["1802295497349"]);
  delete noUtc.start.utc;
  assert.deepEqual(le.mahjVerdict(m, noUtc, MAHJ_NOW), { keep: false, reason: "no_start" });
});

test("MahjMahj: online, cancelled, past, sold out and over the cap are each dropped on their own", () => {
  const m = mahjById("1802295497349");
  const v = (edit) => { const eb = clone(EB["1802295497349"]); edit(eb); return le.mahjVerdict(m, eb, MAHJ_NOW); };
  assert.deepEqual(v(() => {}), { keep: true });
  assert.deepEqual(v((e) => { e.online_event = true; }), { keep: false, reason: "online" });
  assert.deepEqual(v((e) => { e.status = "canceled"; }), { keep: false, reason: "cancelled" });
  assert.deepEqual(v((e) => { e.status = "started"; }), { keep: true });
  assert.deepEqual(v((e) => { e.start.utc = "2026-12-05T11:00:00Z"; }), { keep: false, reason: "past" });
  assert.deepEqual(v((e) => { e.ticket_availability.is_sold_out = true; }), { keep: false, reason: "sold_out" });
  assert.deepEqual(v((e) => { e.ticket_availability.has_available_tickets = false; }), { keep: false, reason: "sold_out" });
  assert.deepEqual(v((e) => { e.ticket_availability.minimum_ticket_price.value = 4000; }), { keep: true });
  assert.deepEqual(v((e) => { e.ticket_availability.minimum_ticket_price.value = 4001; }), { keep: false, reason: "over_cap" });
  assert.deepEqual(v((e) => { e.ticket_availability.minimum_ticket_price = null; }), { keep: false, reason: "over_cap" }); // no price: never assumed cheap
});

test("MahjMahj: a New York address with coordinates outside the box is out_of_area", () => {
  const m = mahjById("1802295497349");
  const eb = clone(EB["1802295497349"]);
  eb.venue.latitude = "41.5";
  assert.deepEqual(le.mahjVerdict(m, eb, MAHJ_NOW), { keep: false, reason: "out_of_area" });
  const none = clone(EB["1802295497349"]);
  none.venue = null;
  assert.deepEqual(le.mahjVerdict(m, none, MAHJ_NOW), { keep: false, reason: "out_of_area" });
});

test("MahjMahj: a kept event becomes a row linked to the MahjMahj listing's url, with Eventbrite's start", () => {
  const m = mahjById("1802295497349");
  const eb = EB["1802295497349"];
  const row = le.mahjToRow(m, eb, MAHJ_NOW);
  assert.equal(row.source, "mahjmahj");
  assert.equal(row.source_id, "1802295497349");
  assert.equal(row.title, m.name);
  assert.equal(row.venue, eb.venue.name);
  assert.equal(row.address, eb.venue.address.localized_address_display);
  assert.equal(row.lat, parseFloat(eb.venue.latitude));
  assert.equal(row.lng, parseFloat(eb.venue.longitude));
  assert.equal(row.url, m.url);
  assert.equal(row.starts_at, "2026-12-08T22:00:00.000Z"); // 17:00 New York
  assert.equal(row.availability, "open");
  assert.equal(row.min_price_cents, 1251);
  assert.equal(row.is_free, false);
  assert.equal(row.dedupe_key, le.dedupeKey(row.venue, row.starts_at, row.title));
  assert.equal(row.last_seen_at, MAHJ_NOW.toISOString());
  assert.equal(le.mahjToRow(mahjById("1986451699507"), EB["1986451699507"], MAHJ_NOW).is_free, true);
});

test("MahjMahj: only listings dated inside the window (a day of slack each side) are asked about", () => {
  const inside = le.mahjListingsInWindow(mahjAll(), MAHJ_NOW);
  assert.equal(inside.length, 13); // Dec 7 .. Dec 17; Dec 21 and later are out
  assert.equal(le.mahjListingsInWindow(mahjAll(), new Date("2026-12-30T12:00:00Z")).length, 3); // Jan 5, Jan 6 and Jan 14
  assert.equal(le.mahjListingsInWindow([{ eventbriteId: "1" }], MAHJ_NOW).length, 1, "no date: ask anyway");
});

test("all five row converters preserve the original event fields and include evidence-backed tags", () => {
  const rows = [le.lumaEntryToRow(PAGE.entries[0], NOW), le.ktShowToRow(KT.shows[0], NOW),
    le.parksEventToRow(PARKS[0], NOW), le.voloItemToRow(VOLO_ITEMS[0], NOW),
    le.mahjToRow(mahjAll()[0], EB[mahjAll()[0].eventbriteId], NOW)];
  for (const row of rows) {
    assert.equal(row.dedupe_key, le.dedupeKey(row.venue, row.starts_at, row.title));
    assert.ok(row.url);
    assert.equal(row.last_seen_at, NOW.toISOString());
    assert.equal(row.cost, row.is_free ? "free" : row.min_price_cents > 0 ? "paid" : null);
    assert.ok(row.tag_evidence.cost || row.cost === null);
  }
  assert.equal(rows[0].crowd_size, "large");
  assert.equal(rows[1].category, "comedy");
  assert.equal(rows[2].recurrence, "routine");
  assert.equal(rows[3].format, "activity");
  assert.equal(rows[4].category, "games");
});
