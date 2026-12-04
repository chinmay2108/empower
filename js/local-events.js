/* ==========================================================================
   local-events.js: turn a public Luma feed page into local_events rows

   Pure functions, no network, no DOM, no clock ("now" is passed in). The
   sync function fetches the page and imports this file (tests/local-events.test.js
   runs it in Node on a real captured page). Standard JavaScript only, so it
   also loads in the Edge runtime behind a `globalThis.window = globalThis` shim.

   The keep rule: open on both sold-out signals, registration open, free or
   a ticket of $40 or less, in person.
   ========================================================================== */

var Empower = typeof window !== "undefined" ? (window.Empower = window.Empower || {}) : {};

Empower.localEvents = (function () {
  var PRICE_CAP_CENTS = 4000;
  var LUMA_BASE = "https://lu.ma/";
  var NYC_BOX = { latMin: 40.49, latMax: 40.92, lngMin: -74.27, lngMax: -73.68 };
  var BUCKET_MS = 15 * 60 * 1000;

  /* ---------- Text and time ---------- */

  // Lowercase; every run of non-letters and non-digits becomes one space; trim.
  function normaliseText(s) {
    return String(s == null ? "" : s).toLowerCase().replace(/[^\p{L}\p{Nd}]+/gu, " ").trim();
  }

  // The UTC time with minutes cut down to 0, 15, 30 or 45 and seconds to 0, as ISO.
  function floorTo15(iso) {
    var ms = new Date(iso).getTime();
    if (isNaN(ms)) throw new Error("floorTo15: not a date: " + iso);
    return new Date(Math.floor(ms / BUCKET_MS) * BUCKET_MS).toISOString();
  }

  // One event arriving from two sources gets one key.
  function dedupeKey(venue, startsAt, title) {
    return normaliseText(venue) + "|" + floorTo15(startsAt) + "|" + normaliseText(title);
  }

  function inNycBox(lat, lng) {
    if (typeof lat !== "number" || typeof lng !== "number") return false;
    return lat >= NYC_BOX.latMin && lat <= NYC_BOX.latMax && lng >= NYC_BOX.lngMin && lng <= NYC_BOX.lngMax;
  }

  /* ---------- The page ---------- */

  // A changed page is a failure with a message, never zero events.
  function checkLumaPage(page) {
    if (!page || !Array.isArray(page.entries) || page.entries.length === 0) {
      throw new Error("Luma page has no entries: the feed shape changed or the feed is empty. Check the feed by hand.");
    }
    page.entries.forEach(function (e, i) {
      if (!e || !e.ticket_info) {
        throw new Error("Luma entry " + i + " is missing ticket_info: the feed shape changed. Check the feed by hand.");
      }
      if (e.registration_availability === undefined || e.registration_availability === null) {
        throw new Error("Luma entry " + i + " is missing registration_availability: the feed shape changed. Check the feed by hand.");
      }
    });
  }

  /*
   * lumaVerdict(entry): { keep: true } or { keep: false, reason }, reason the
   * first failing test of sold_out, not_open, over_cap, online. Both sold-out
   * signals count: the feed has shown them disagreeing. A paid event with no
   * price is over_cap, because the cap cannot be checked.
   */
  function lumaVerdict(entry) {
    var t = entry.ticket_info || {};
    var event = entry.event || {};
    if (t.is_sold_out === true || entry.registration_availability === "sold-out") return { keep: false, reason: "sold_out" };
    if (entry.registration_availability !== "open") return { keep: false, reason: "not_open" };
    var affordable = t.is_free === true || (t.price && typeof t.price.cents === "number" && t.price.cents <= PRICE_CAP_CENTS);
    if (!affordable) return { keep: false, reason: "over_cap" };
    if (event.location_type !== "offline") return { keep: false, reason: "online" };
    return { keep: true };
  }

  function absoluteUrl(url) {
    return /^https?:\/\//.test(url) ? url : LUMA_BASE + url;
  }

  // One kept entry as a local_events row. Hidden-address events fall back to the area.
  function lumaEntryToRow(entry, now) {
    var ev = entry.event;
    var geo = ev.geo_address_info || {};
    var t = entry.ticket_info || {};
    var venue = geo.address || geo.sublocality || geo.city_state || "";
    var coord = ev.coordinate || geo.place_coordinate || {};
    return {
      source: "luma",
      source_id: ev.api_id || entry.api_id,
      title: ev.name,
      venue: venue,
      address: geo.full_address || geo.city_state || "",
      url: absoluteUrl(ev.url),
      availability: "open",
      starts_at: new Date(ev.start_at).toISOString(),
      ends_at: ev.end_at ? new Date(ev.end_at).toISOString() : null,
      lat: typeof coord.latitude === "number" ? coord.latitude : null,
      lng: typeof coord.longitude === "number" ? coord.longitude : null,
      min_price_cents: t.is_free === true ? 0 : (t.price && typeof t.price.cents === "number" ? Math.round(t.price.cents) : null),
      is_free: t.is_free === true,
      dedupe_key: dedupeKey(venue, ev.start_at, ev.name),
      last_seen_at: new Date(now).toISOString()
    };
  }

  // A whole page: check it, keep what passes, count what was dropped and why.
  function lumaPageToRows(page, now) {
    checkLumaPage(page);
    var dropped = { sold_out: 0, not_open: 0, over_cap: 0, online: 0 };
    var rows = [];
    var missingCoords = 0;
    page.entries.forEach(function (entry) {
      var v = lumaVerdict(entry);
      if (!v.keep) { dropped[v.reason] += 1; return; }
      var row = lumaEntryToRow(entry, now);
      if (row.lat === null || row.lng === null) missingCoords += 1;
      rows.push(row);
    });
    return { rows: rows, fetched: page.entries.length, kept: rows.length, dropped: dropped, missingCoords: missingCoords };
  }

  return {
    checkLumaPage: checkLumaPage,
    lumaVerdict: lumaVerdict,
    lumaEntryToRow: lumaEntryToRow,
    lumaPageToRows: lumaPageToRows,
    normaliseText: normaliseText,
    floorTo15: floorTo15,
    dedupeKey: dedupeKey,
    inNycBox: inNycBox
  };
})();

if (typeof module !== "undefined") { module.exports = Empower.localEvents; }
