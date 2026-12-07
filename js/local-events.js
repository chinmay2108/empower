/* ==========================================================================
   local-events.js: turn public event feeds (Luma, Killing Tonight, NYC Parks, Volo, MahjMahj)
   into local_events rows

   Pure functions, no network, no DOM, no clock ("now" is passed in). The
   sync function fetches the page and imports this file (tests/local-events.test.js
   runs it in Node on a real captured page). Standard JavaScript only, so it
   also loads in the Edge runtime behind a `globalThis.window = globalThis` shim.

   The keep rule, all four feeds: in person in New York, starting in the next
   14 days, free or $40 or less, not sold out. Luma has sold-out and
   registration signals. Killing Tonight lists no availability, so a show is kept
   only when its lowest listed price can be read; a show with no price is dropped,
   never assumed cheap. NYC Parks lists no price, so an event is free unless its
   title or description mentions a fee, admission, tickets, a cost or a $ amount.
   Volo (pickup games, drop-ins, leagues' classes and events) lists price in
   cents and open spots: a row with no spots left, or no readable price, is
   dropped. MahjMahj (mahjong events) lists the events but gets their times,
   place, status and price from the Eventbrite API, never from its own
   (wrong) times. Nothing is filtered by category.
   ========================================================================== */

var Empower = typeof window !== "undefined" ? (window.Empower = window.Empower || {}) : {};

Empower.localEvents = (function () {
  var PRICE_CAP_CENTS = 4000;
  var LUMA_BASE = "https://lu.ma/";
  var NYC_BOX = { latMin: 40.49, latMax: 40.92, lngMin: -74.27, lngMax: -73.68 };
  var BUCKET_MS = 15 * 60 * 1000;
  var HORIZON_MS = 14 * 24 * 60 * 60 * 1000;
  var NY_TIME_ZONE = "America/New_York";
  var eventTags = Empower.eventTags || (typeof require !== "undefined" ? require("./event-tags.js") : null);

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
    var row = {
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
    return Object.assign(row, eventTags.tagEvent(row, entry, "luma"));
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

  /* ---------- New York wall-clock time ---------- */

  var nyFormat = null;

  // The New York wall-clock parts of an instant, as text: { year, month, day, hour, minute, second }.
  function nyParts(ms) {
    if (!nyFormat) {
      nyFormat = new Intl.DateTimeFormat("en-US", {
        timeZone: NY_TIME_ZONE, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", second: "2-digit"
      });
    }
    var o = {};
    nyFormat.formatToParts(new Date(ms)).forEach(function (p) { o[p.type] = p.value; });
    if (o.hour === "24") o.hour = "00";
    return o;
  }

  // New York's offset from UTC at an instant, in ms (negative: -5 h in winter, -4 h in summer).
  function nyOffsetMs(ms) {
    var p = nyParts(ms);
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000;
  }

  // "2026-12-06T13:30" or "2026-12-06T13:30:00.000", read as New York wall-clock time, as a UTC ISO string; null for anything else.
  function nyLocalToIso(local) {
    var m = typeof local === "string" ? /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)(?::(\d\d)(?:\.\d+)?)?$/.exec(local) : null;
    if (!m) return null;
    var guess = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
    if (isNaN(guess)) return null;
    var first = nyOffsetMs(guess);
    var t = guess - first;
    var second = nyOffsetMs(t);
    if (second !== first) t = guess - second;
    return new Date(t).toISOString();
  }

  function nyLocalString(ms) {
    var p = nyParts(ms);
    return p.year + "-" + p.month + "-" + p.day + "T" + p.hour + ":" + p.minute + ":" + p.second;
  }

  // The window the sync asks NYC Parks for, as New York wall-clock text: now to now + 14 days.
  function parksWindow(now) {
    return { from: nyLocalString(now.getTime()), to: nyLocalString(now.getTime() + HORIZON_MS) };
  }

  // "past", "past_horizon" or null for a start time against the 14-day window.
  function windowReason(startsAtIso, now) {
    var ms = Date.parse(startsAtIso);
    if (ms < now.getTime()) return "past";
    if (ms >= now.getTime() + HORIZON_MS) return "past_horizon";
    return null;
  }

  /* ---------- Killing Tonight ---------- */

  // The lowest price the show lists, in whole cents; null when none can be read (no price, no number, not US dollars).
  function ktLowestCents(price) {
    if (!price || typeof price !== "object") return null;
    if (price.currency && String(price.currency).toUpperCase() !== "USD") return null;
    var nums = [price.min, price.max].filter(function (n) { return typeof n === "number" && isFinite(n) && n >= 0; });
    if (!nums.length) return null;
    return Math.round(Math.min.apply(null, nums) * 100);
  }

  // A changed feed is a failure with a message, never zero events.
  function checkKtFeed(feed) {
    if (!feed || !Array.isArray(feed.shows) || feed.shows.length === 0) {
      throw new Error("Killing Tonight has no shows: the feed shape changed or the feed is empty. Check the feed by hand.");
    }
    feed.shows.forEach(function (s, i) {
      if (!s || typeof s !== "object" || !s.id || !s.name || !s.url) {
        throw new Error("Killing Tonight show " + i + " is missing id, name or url: the feed shape changed. Check the feed by hand.");
      }
      if (typeof s.start_local !== "string") {
        throw new Error("Killing Tonight show " + i + " is missing start_local: the feed shape changed. Check the feed by hand.");
      }
      if (!s.venue || typeof s.venue !== "object") {
        throw new Error("Killing Tonight show " + i + " is missing venue: the feed shape changed. Check the feed by hand.");
      }
    });
  }

  // Killing Tonight venue cities kept: the five boroughs and the Queens neighbourhoods a venue lists as its city.
  var NYC_CITIES = ["new york", "manhattan", "brooklyn", "queens", "bronx", "the bronx", "staten island",
    "long island city", "astoria", "flushing", "jamaica", "forest hills", "ridgewood", "sunnyside", "jackson heights",
    "woodside", "elmhurst", "corona", "bayside", "far rockaway", "rockaway beach", "howard beach"];

  /*
   * ktVerdict(show, now): { keep: true } or { keep: false, reason }, reason the
   * first failing test of out_of_area (venue city is not in New York City: see
   * NYC_CITIES; West Nyack, NY is Rockland County), no_start (no
   * time of day), past, past_horizon, no_price (the lowest price cannot be
   * read: never assumed cheap), over_cap (more than $40).
   */
  function ktVerdict(show, now) {
    var v = show.venue || {};
    if (v.region !== "NY" || NYC_CITIES.indexOf(String(v.city || "").trim().toLowerCase()) === -1) return { keep: false, reason: "out_of_area" };
    var iso = nyLocalToIso(show.start_local);
    if (!iso) return { keep: false, reason: "no_start" };
    var when = windowReason(iso, now);
    if (when) return { keep: false, reason: when };
    var cents = ktLowestCents(show.price);
    if (cents === null) return { keep: false, reason: "no_price" };
    if (cents > PRICE_CAP_CENTS) return { keep: false, reason: "over_cap" };
    return { keep: true };
  }

  // One kept show as a local_events row. The row's url is the show's Killing Tonight page, which its developer page asks for.
  function ktShowToRow(show, now) {
    var v = show.venue || {};
    var startsAt = nyLocalToIso(show.start_local);
    var cents = ktLowestCents(show.price);
    var row = {
      source: "killingtonight",
      source_id: show.id,
      title: show.name,
      venue: v.name || "",
      address: [v.address, v.city, v.region].filter(Boolean).join(", "),
      url: show.url,
      availability: "unknown",
      starts_at: startsAt,
      ends_at: null,
      lat: null,
      lng: null,
      min_price_cents: cents,
      is_free: cents === 0,
      dedupe_key: dedupeKey(v.name || "", startsAt, show.name),
      last_seen_at: new Date(now).toISOString()
    };
    return Object.assign(row, eventTags.tagEvent(row, show, "killingtonight"));
  }

  // Runs every item through a verdict: keeps the passing ones as rows, counts the rest by reason. past_horizon is counted apart, as for Luma.
  function tally(items, now, verdict, toRow, dropped) {
    var rows = [];
    var pastHorizon = 0;
    items.forEach(function (item) {
      var v = verdict(item, now);
      if (v.keep) { rows.push(toRow(item, now)); return; }
      if (v.reason === "past_horizon") pastHorizon += 1; else dropped[v.reason] += 1;
    });
    return { rows: rows, fetched: items.length, kept: rows.length, dropped: dropped, past_horizon: pastHorizon };
  }

  // A whole feed: check it, keep what passes, count what was dropped and why.
  function ktFeedToRows(feed, now) {
    checkKtFeed(feed);
    return tally(feed.shows, now, ktVerdict, ktShowToRow, { out_of_area: 0, no_start: 0, past: 0, no_price: 0, over_cap: 0 });
  }

  /* ---------- NYC Parks public events ---------- */

  var ENTITIES = { nbsp: " ", amp: "&", quot: "\"", apos: "'", lt: "<", gt: ">" };
  var FEE_WORDS = /\b(?:admission|tickets?|fees?|costs?|prices?|pricing)\b|\$\s?\d/i;
  var SAYS_FREE = [
    /\badmission\s*(?:is|:|-)?\s*free\b/gi,
    /\bfree\s+admission\b/gi,
    /\b(?:no|zero|without)\s+(?:cost|fee|charge|admission|tickets?)\b/gi
  ];

  // Entities as the feed writes them (&nbsp; &#8217; &amp;) turned into the characters.
  function decodeEntities(s) {
    return String(s == null ? "" : s)
      .replace(/&#x([0-9a-f]+);/gi, function (m, h) { return String.fromCodePoint(parseInt(h, 16)); })
      .replace(/&#(\d+);/g, function (m, d) { return String.fromCodePoint(+d); })
      .replace(/&([a-z]+);/gi, function (m, n) { return Object.prototype.hasOwnProperty.call(ENTITIES, n.toLowerCase()) ? ENTITIES[n.toLowerCase()] : m; });
  }

  // "40.64, -74.10" as [lat, lng], or null.
  function parseCoordinates(text) {
    var m = typeof text === "string" ? /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(text) : null;
    return m ? [parseFloat(m[1]), parseFloat(m[2])] : null;
  }

  function mentionsFee(event) {
    var text = decodeEntities(event.title) + " " + decodeEntities(event.description);
    SAYS_FREE.forEach(function (re) { text = text.replace(re, " "); });
    return FEE_WORDS.test(text);
  }

  // A changed feed is a failure with a message, never zero events.
  function checkParksFeed(events) {
    if (!Array.isArray(events) || events.length === 0) {
      throw new Error("NYC Parks answered with no events: the feed shape changed or the window is empty. Check the feed by hand.");
    }
    events.forEach(function (e, i) {
      if (!e || typeof e !== "object" || !e.guid) throw new Error("NYC Parks event " + i + " is missing guid: the feed shape changed. Check the feed by hand.");
      if (!e.title) throw new Error("NYC Parks event " + i + " is missing title: the feed shape changed. Check the feed by hand.");
      if (!e.link || !e.link.url) throw new Error("NYC Parks event " + i + " is missing link.url: the feed shape changed. Check the feed by hand.");
    });
  }

  /*
   * parksVerdict(event, now): { keep: true } or { keep: false, reason }, reason
   * the first failing test of online (virtual events), out_of_area (coordinates
   * outside the New York box; none at all is kept), no_start, past,
   * past_horizon, fee_mentioned. The data has no price field: an event is free
   * unless its title or description mentions a fee, admission, tickets, a cost
   * or a $ amount ("admission is free" and "no cost" do not count).
   */
  function parksVerdict(event, now) {
    var where = decodeEntities(event.title) + " " + decodeEntities(event.location) + " " + decodeEntities(event.categories);
    if (/\b(?:virtual|online)\b/i.test(where)) return { keep: false, reason: "online" };
    var coord = parseCoordinates(event.coordinates);
    if (coord && !inNycBox(coord[0], coord[1])) return { keep: false, reason: "out_of_area" };
    var iso = nyLocalToIso(event.starttime);
    if (!iso) return { keep: false, reason: "no_start" };
    var when = windowReason(iso, now);
    if (when) return { keep: false, reason: when };
    if (mentionsFee(event)) return { keep: false, reason: "fee_mentioned" };
    return { keep: true };
  }

  // One kept event as a local_events row: free, open, linked to its nycgovparks.org page.
  function parksEventToRow(event, now) {
    var coord = parseCoordinates(event.coordinates);
    var title = decodeEntities(event.title);
    var venue = decodeEntities(event.parknames || event.location);
    var startsAt = nyLocalToIso(event.starttime);
    var row = {
      source: "nycparks",
      source_id: String(event.guid),
      title: title,
      venue: venue,
      address: decodeEntities(event.location || event.parknames),
      url: event.link.url,
      availability: "open",
      starts_at: startsAt,
      ends_at: nyLocalToIso(event.endtime),
      lat: coord ? coord[0] : null,
      lng: coord ? coord[1] : null,
      min_price_cents: 0,
      is_free: true,
      dedupe_key: dedupeKey(venue, startsAt, title),
      last_seen_at: new Date(now).toISOString()
    };
    return Object.assign(row, eventTags.tagEvent(row, event, "nycparks"));
  }

  function parksFeedToRows(events, now) {
    checkParksFeed(events);
    return tally(events, now, parksVerdict, parksEventToRow, { online: 0, out_of_area: 0, no_start: 0, past: 0, fee_mentioned: 0 });
  }

  /* ---------- Volo ---------- */

  var VOLO_BASE = "https://www.volosports.com/";

  // The program (league) an item belongs to: its own league, else the league of its game.
  function voloProgram(item) {
    return item.league || (item.game && item.game.leagueByLeague) || null;
  }

  // A game (a drop-in on a program) is an item with no league of its own.
  function voloIsGame(item) {
    return !item.league && !!item.game;
  }

  function voloVenue(item) {
    var p = item.league || {};
    var g = item.game || {};
    return p.venueByVenue || g.venueByVenue || {};
  }

  // Price in cents, non-member, before fees: the drop-in price for a game, the current phase's price otherwise; null when absent.
  function voloPriceCents(item) {
    var p = voloProgram(item) || {};
    var c = voloIsGame(item) ? p.discover_dropin_non_member_price_cents : p.discover_current_phase_non_member_price_cents;
    return typeof c === "number" && isFinite(c) && c >= 0 ? Math.round(c) : null;
  }

  // Open spots; null when the feed gives none.
  function voloSpots(item) {
    var n = voloIsGame(item)
      ? (item.game_drop_in_capacity || {}).total_available_spots
      : ((item.league.registrationByRegistration) || {}).available_spots;
    return typeof n === "number" && isFinite(n) ? n : null;
  }

  // "10:30" or "9:00" as "HH:MM"; null for anything else.
  function voloClock(text) {
    var m = typeof text === "string" ? /^(\d{1,2}):(\d\d)(?::\d\d)?$/.exec(text.trim()) : null;
    return m ? (m[1].length === 1 ? "0" : "") + m[1] + ":" + m[2] : null;
  }

  // Start and end as UTC ISO strings. event_start_date is sometimes local midnight with the real time only in the time strings, so the day is event_start_date's New York day and the time is the string, read as New York time. The end is never before the start.
  function voloTimes(item) {
    var ms = Date.parse(item.event_start_date);
    var start = clockOn(ms, item.event_start_time_str);
    if (!start) return { start: null, end: null };
    var end = clockOn(ms, item.event_end_time_str);
    return { start: start, end: end && end > start ? end : (end ? start : null) };
  }

  function clockOn(ms, clock) {
    var hhmm = voloClock(clock);
    return isNaN(ms) || !hhmm ? null : nyLocalToIso(nyLocalString(ms).slice(0, 10) + "T" + hhmm);
  }

  /*
   * voloVerdict(item, now): { keep: true } or { keep: false, reason }, reason
   * the first failing test of out_of_area (the address is not in NY, or the
   * coordinates are outside the New York box: Jersey City is out), no_start,
   * past, past_horizon, full (no spots left, or no spots figure), over_cap
   * (more than $40; no readable price is over_cap too, never assumed cheap).
   */
  function voloVerdict(item, now) {
    var v = voloVenue(item);
    if (!/, NY /.test(String(v.formatted_address || "")) || !inNycBox(v.latitude, v.longitude)) return { keep: false, reason: "out_of_area" };
    var t = voloTimes(item);
    if (!t.start) return { keep: false, reason: "no_start" };
    var when = windowReason(t.start, now);
    if (when) return { keep: false, reason: when };
    var spots = voloSpots(item);
    if (spots === null || spots <= 0) return { keep: false, reason: "full" };
    var cents = voloPriceCents(item);
    if (cents === null || cents > PRICE_CAP_CENTS) return { keep: false, reason: "over_cap" };
    return { keep: true };
  }

  // One kept item as a local_events row, linked to its page on volosports.com (a program, or a single game).
  function voloItemToRow(item, now) {
    var p = voloProgram(item);
    var v = voloVenue(item);
    var t = voloTimes(item);
    var cents = voloPriceCents(item);
    var row = {
      source: "volo",
      source_id: String(item._id),
      title: p.display_name,
      venue: v.shorthand_name || "",
      address: v.formatted_address || "",
      url: VOLO_BASE + (voloIsGame(item) ? "game/" + item.game_id : "d/" + item.league_id),
      availability: "open",
      starts_at: t.start,
      ends_at: t.end,
      lat: typeof v.latitude === "number" ? v.latitude : null,
      lng: typeof v.longitude === "number" ? v.longitude : null,
      min_price_cents: cents,
      is_free: cents === 0,
      dedupe_key: dedupeKey(v.shorthand_name || "", t.start, p.display_name),
      last_seen_at: new Date(now).toISOString()
    };
    return Object.assign(row, eventTags.tagEvent(row, item, "volo"));
  }

  // A changed answer is a failure with a message, never zero events.
  function checkVoloBody(body) {
    if (body && Array.isArray(body.errors) && body.errors.length) {
      throw new Error("Volo answered errors: " + body.errors.map(function (e) { return e && e.message ? e.message : "unknown"; }).join("; ") + ". The feed shape changed. Check the feed by hand.");
    }
    var items = body && body.data && body.data.discover_daily;
    if (!Array.isArray(items)) throw new Error("Volo's answer has no data.discover_daily list: the feed shape changed. Check the feed by hand.");
    if (items.length === 0) throw new Error("Volo answered with no events: the feed shape changed or the window is empty. Check the feed by hand.");
    items.forEach(function (it, i) {
      if (!it || typeof it !== "object" || !it._id) throw new Error("Volo item " + i + " is missing _id: the feed shape changed. Check the feed by hand.");
      var p = voloProgram(it);
      if (!p || !p.display_name) throw new Error("Volo item " + i + " has no program name: the feed shape changed. Check the feed by hand.");
      if (!it.league && !it.game_id) throw new Error("Volo item " + i + " has no league or game id: the feed shape changed. Check the feed by hand.");
    });
    return items;
  }

  function voloFeedToRows(body, now) {
    var items = checkVoloBody(body);
    return tally(items, now, voloVerdict, voloItemToRow, { out_of_area: 0, no_start: 0, past: 0, full: 0, over_cap: 0 });
  }

  /* ---------- MahjMahj (mahjong events; the times come from the Eventbrite API) ---------- */

  var DAY_MS = 24 * 60 * 60 * 1000;
  var MAHJ_ID = /-(\d{9,})(?:[/?#].*)?$/;

  // Every schema.org Event in the page's ld+json blocks, as { eventbriteId, name, url, venueName, address, startDate }. The listing's startDate has the right day and the wrong time, so it is kept only to pick the day: never as a start. A page with no event is a failure, never zero listings.
  function mahjParseEvents(html) {
    var out = [];
    var re = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
    var m;
    var text = typeof html === "string" ? html : "";
    while ((m = re.exec(text))) {
      var data;
      try { data = JSON.parse(m[1]); } catch (e) { continue; }
      [].concat(data, data && data["@graph"] ? data["@graph"] : []).forEach(function (ev) {
        if (!ev || ev["@type"] !== "Event" || typeof ev.url !== "string") return;
        var id = MAHJ_ID.exec(ev.url);
        if (!id) return;
        var loc = ev.location || {};
        var a = loc.address || {};
        out.push({
          eventbriteId: id[1],
          name: String(ev.name || ""),
          url: ev.url,
          venueName: String(loc.name || ""),
          address: [a.streetAddress, a.addressLocality, a.addressRegion].filter(Boolean).join(", "),
          startDate: typeof ev.startDate === "string" ? ev.startDate : null
        });
      });
    }
    if (!out.length) throw new Error("MahjMahj's page has no events: the page shape changed or the list is empty. Check the page by hand.");
    return out;
  }

  // The listings worth an Eventbrite call: dated from a day before now to a day after the 14-day window (the date is right, the hour is not), plus any with no readable date.
  function mahjListingsInWindow(listings, now) {
    return listings.filter(function (l) {
      var day = Date.parse(String(l.startDate || "").slice(0, 10) + "T00:00:00Z");
      return isNaN(day) || (day >= now.getTime() - DAY_MS && day < now.getTime() + HORIZON_MS + DAY_MS);
    });
  }

  function mahjVenue(eb) {
    return (eb && eb.venue) || {};
  }

  // Eventbrite writes coordinates as strings.
  function mahjCoord(v) {
    var n = typeof v === "string" ? parseFloat(v) : v;
    return typeof n === "number" && isFinite(n) ? n : null;
  }

  function mahjAddress(eb) {
    return String(((mahjVenue(eb).address) || {}).localized_address_display || "");
  }

  // Lowest ticket price in cents, US dollars only; null when none is listed.
  function mahjPriceCents(eb) {
    var p = ((eb && eb.ticket_availability) || {}).minimum_ticket_price;
    if (!p || typeof p.value !== "number" || !isFinite(p.value) || p.value < 0) return null;
    if (p.currency && String(p.currency).toUpperCase() !== "USD") return null;
    return Math.round(p.value);
  }

  function mahjStart(eb) {
    var ms = Date.parse(eb && eb.start && eb.start.utc);
    return isNaN(ms) ? null : new Date(ms).toISOString();
  }

  /*
   * mahjVerdict(listing, eb, now): { keep: true } or { keep: false, reason },
   * eb being Eventbrite's answer for the listing's event (null when it has
   * none: no_start). reason is the first failing test of out_of_area (the venue is not in
   * NY, or its coordinates are outside the New York box: Hoboken is out),
   * no_start (no start.utc), online, cancelled (status neither live nor
   * started), past, past_horizon, sold_out (sold out, or no tickets on sale),
   * over_cap (more than $40; no readable price is over_cap too).
   */
  function mahjVerdict(listing, eb, now) {
    if (!eb) return { keep: false, reason: "no_start" };
    var v = mahjVenue(eb);
    var inNy = (v.address && v.address.region === "NY") || /, NY(?: |$)/.test(mahjAddress(eb));
    if (!inNy || !inNycBox(mahjCoord(v.latitude), mahjCoord(v.longitude))) return { keep: false, reason: "out_of_area" };
    var start = mahjStart(eb);
    if (!start) return { keep: false, reason: "no_start" };
    if (eb.online_event) return { keep: false, reason: "online" };
    if (eb.status !== "live" && eb.status !== "started") return { keep: false, reason: "cancelled" };
    var when = windowReason(start, now);
    if (when) return { keep: false, reason: when };
    var t = eb.ticket_availability || {};
    if (t.is_sold_out === true || t.has_available_tickets === false) return { keep: false, reason: "sold_out" };
    var cents = mahjPriceCents(eb);
    if (cents === null || cents > PRICE_CAP_CENTS) return { keep: false, reason: "over_cap" };
    return { keep: true };
  }

  // One kept event as a local_events row. MahjMahj has no page per event, so the link is the listing's own url (the Eventbrite page MahjMahj links to); the time is Eventbrite's, never the listing's.
  function mahjToRow(listing, eb, now) {
    var v = mahjVenue(eb);
    var start = mahjStart(eb);
    var endMs = Date.parse(eb.end && eb.end.utc);
    var cents = mahjPriceCents(eb);
    var venue = v.name || listing.venueName || "";
    var row = {
      source: "mahjmahj",
      source_id: String(listing.eventbriteId),
      title: listing.name,
      venue: venue,
      address: mahjAddress(eb),
      url: listing.url,
      availability: "open",
      starts_at: start,
      ends_at: isNaN(endMs) ? null : new Date(Math.max(endMs, Date.parse(start))).toISOString(),
      lat: mahjCoord(v.latitude),
      lng: mahjCoord(v.longitude),
      min_price_cents: cents,
      is_free: cents === 0,
      dedupe_key: dedupeKey(venue, start, listing.name),
      last_seen_at: new Date(now).toISOString()
    };
    return Object.assign(row, eventTags.tagEvent(row, { listing: listing, eb: eb }, "mahjmahj"));
  }

  // The listings with Eventbrite's answer for each (ebById, keyed by event id; a missing one is no_start), counted like every feed.
  function mahjFeedToRows(listings, ebById, now) {
    var pairs = listings.map(function (l) { return { listing: l, eb: (ebById && ebById[l.eventbriteId]) || null }; });
    return tally(pairs, now,
      function (p, n) { return mahjVerdict(p.listing, p.eb, n); },
      function (p, n) { return mahjToRow(p.listing, p.eb, n); },
      { out_of_area: 0, no_start: 0, online: 0, cancelled: 0, past: 0, sold_out: 0, over_cap: 0 });
  }

  return {
    checkLumaPage: checkLumaPage,
    lumaVerdict: lumaVerdict,
    lumaEntryToRow: lumaEntryToRow,
    lumaPageToRows: lumaPageToRows,
    ktVerdict: ktVerdict,
    ktShowToRow: ktShowToRow,
    ktFeedToRows: ktFeedToRows,
    parksVerdict: parksVerdict,
    parksEventToRow: parksEventToRow,
    parksFeedToRows: parksFeedToRows,
    voloVerdict: voloVerdict,
    voloItemToRow: voloItemToRow,
    voloFeedToRows: voloFeedToRows,
    mahjParseEvents: mahjParseEvents,
    mahjListingsInWindow: mahjListingsInWindow,
    mahjVerdict: mahjVerdict,
    mahjToRow: mahjToRow,
    mahjFeedToRows: mahjFeedToRows,
    parksWindow: parksWindow,
    nyLocalToIso: nyLocalToIso,
    normaliseText: normaliseText,
    floorTo15: floorTo15,
    dedupeKey: dedupeKey,
    inNycBox: inNycBox
  };
})();

if (typeof module !== "undefined") { module.exports = Empower.localEvents; }
