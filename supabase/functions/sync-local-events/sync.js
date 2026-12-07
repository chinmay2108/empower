/* ==========================================================================
   sync.js: the logic of the sync-local-events Edge Function

   handle(request, deps) -> { status, body }, with deps = { env, fetch, now }:
   env is a plain object of the settings the platform gives the function,
   fetch is the global fetch (or a stub), now is a Date. No Deno here, so
   tests/sync-local-events.test.js runs it in Node. Every keep rule comes from
   Empower.localEvents (js/local-events.js); this file only moves data.

   Who may call: an apikey equal to the anon key or a publishable key is the
   public route and is throttled (429 while the newest last_seen_at is under
   30 minutes old); an apikey equal to a secret key is unthrottled; anything
   else is asked of Supabase's gateway (GET /auth/v1/settings, 5 s): a 200 makes
   it a public caller (the legacy anon token is in no env var), any other status
   is 401, an unreachable gateway is 502. Writes always use the "default" secret key, sent on the apikey
   header only (Supabase: secret keys are not JWTs, never send them as Bearer).
   No key value is ever returned or logged.

   Five sources, synced one after the other, each on its own: Luma, Killing
   Tonight (comedy and whatever else its feed lists), NYC Parks public
   events, Volo (pickup games, drop-ins, classes) and MahjMahj (mahjong
   events, timed by the Eventbrite API with the EVENTBRITE_PRIVATE_TOKEN secret). Volo's feed is the
   Discover page's own endpoint on volosports.com, not a published API: it
   needs no key, may change without notice, and a changed answer is a failure. A source that fails (non-200, changed shape, nothing kept, failed
   write) is an error under sources.<name>.error and a 502 for the run, never
   zero events, and never stops the others. After a good fetch the source's rows
   missing from this run are deleted; after a failed one only its rows not seen
   for 24 hours are. A source only ever deletes its own rows. The first source
   to own a dedupe_key keeps it.
   ========================================================================== */

var Empower = typeof window !== "undefined" ? (window.Empower = window.Empower || {}) : {};

Empower.syncLocalEvents = (function () {
  var DAY_MS = 24 * 60 * 60 * 1000;
  var HORIZON_MS = 14 * DAY_MS;
  var THROTTLE_MS = 30 * 60 * 1000;
  var MAX_PAGES = 10;
  var LUMA_URL = "https://api.lu.ma/discover/get-paginated-events?discover_place_api_id=discplace-Izx1rQVSh8njYpP&pagination_limit=50";
  var KT_URL = "https://killingtonight.com/api/v1/cities/new-york";
  var PARKS_URL = "https://data.cityofnewyork.us/resource/w3wp-dpdi.json";
  var PARKS_LIMIT = 2000;
  var MAHJ_URL = "https://mahjmahj.co/events/new-york";
  var EB_API = "https://www.eventbriteapi.com/v3/events/";
  var MAHJ_MAX_CALLS = 30;
  var MAHJ_BATCH = 5;
  var VOLO_URL = "https://www.volosports.com/hapi/v1/graphql";
  var VOLO_ORG = "ff4d79f6-bba5-45dc-8532-46b8cf05f6e2";
  var VOLO_LIMIT = 500; // the query's own limit: an answer this long may be cut short
  var VOLO_QUERY = `query EmpowerVoloDaily($where: discover_daily_bool_exp!) {
  discover_daily(where: $where, limit: 500, order_by: [{ event_start_date: asc }, { _id: asc }]) {
    _id
    event_start_date
    event_start_time_str
    event_end_time_str
    game_id
    league_id
    game_drop_in_capacity { total_available_spots }
    game {
      _id
      start_time
      end_time
      venueByVenue { shorthand_name formatted_address latitude longitude }
      leagueByLeague { _id display_name program_type discover_dropin_non_member_price_cents }
    }
    league {
      _id
      display_name
      program_type
      discover_current_phase_non_member_price_cents
      registrationByRegistration { available_spots }
      venueByVenue { shorthand_name formatted_address latitude longitude }
    }
  }
}`;
  var TABLE = "/rest/v1/local_events";
  var URL_BUDGET = 6000;
  var GATEWAY_TIMEOUT_MS = 5000;

  /* ---------- Settings ---------- */

  function present(v) { return typeof v === "string" && v.length > 0; }

  // A JSON object of name -> key. The parse error is never passed on: it can quote the text.
  function parseKeyMap(name, text) {
    var obj;
    try { obj = JSON.parse(text); } catch (e) { obj = null; }
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
      throw new Error(name + " is not a JSON object of name to key");
    }
    return obj;
  }

  function values(map) {
    return Object.keys(map).map(function (k) { return map[k]; }).filter(present);
  }

  // Returns { fail: {status, body} } or { cfg }.
  function readConfig(env) {
    var missing = [];
    if (!present(env.SUPABASE_URL)) missing.push("SUPABASE_URL");
    if (!present(env.SUPABASE_SECRET_KEYS)) missing.push("SUPABASE_SECRET_KEYS");
    if (!present(env.SUPABASE_ANON_KEY) && !present(env.SUPABASE_PUBLISHABLE_KEYS)) {
      missing.push("SUPABASE_ANON_KEY", "SUPABASE_PUBLISHABLE_KEYS");
    }
    if (missing.length) {
      return { fail: { status: 500, body: {
        error: "The function is missing settings it needs: " + missing.join(", "),
        missing: missing,
        next_step: "Check the project's Edge Function secrets; the platform sets these names for every function."
      } } };
    }
    try {
      var secrets = parseKeyMap("SUPABASE_SECRET_KEYS", env.SUPABASE_SECRET_KEYS);
      if (!present(secrets["default"])) throw new Error("SUPABASE_SECRET_KEYS has no default entry");
      var pub = present(env.SUPABASE_PUBLISHABLE_KEYS) ? values(parseKeyMap("SUPABASE_PUBLISHABLE_KEYS", env.SUPABASE_PUBLISHABLE_KEYS)) : [];
      if (present(env.SUPABASE_ANON_KEY)) pub.push(env.SUPABASE_ANON_KEY);
      return { cfg: {
        url: env.SUPABASE_URL.replace(/\/+$/, ""),
        writeKey: secrets["default"],
        secretKeys: values(secrets),
        publicKeys: pub
      } };
    } catch (e) {
      return { fail: { status: 500, body: {
        error: e.message,
        next_step: "Read the variable in the dashboard's Edge Function secrets: it should be a JSON object of name to key, with a default entry for the secret keys."
      } } };
    }
  }

  /* ---------- Caller ---------- */

  function sameKey(a, b) {
    if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
    var diff = 0;
    for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
  }

  function matchesAny(key, list) {
    var hit = false;
    list.forEach(function (k) { if (sameKey(key, k)) hit = true; });
    return hit;
  }

  /* ---------- Database ---------- */

  function dbHeaders(cfg, extra) {
    var h = { apikey: cfg.writeKey };
    Object.keys(extra || {}).forEach(function (k) { h[k] = extra[k]; });
    return h;
  }

  async function dbCall(deps, cfg, method, query, extra, body, what) {
    var send = deps.fetch;
    var init = { method: method, headers: dbHeaders(cfg, extra) };
    if (body !== undefined) init.body = body;
    var res;
    try { res = await send(cfg.url + TABLE + query, init); }
    catch (e) { throw new Error("The database " + what + " could not be sent: " + e.message); }
    if (!res.ok) throw new Error("The database " + what + " answered HTTP " + res.status);
    return res;
  }

  // Newest last_seen_at in the table as a time in ms, or null when the table is empty.
  async function newestSeen(deps, cfg) {
    var res = await dbCall(deps, cfg, "GET", "?select=last_seen_at&order=last_seen_at.desc&limit=1", {}, undefined, "throttle read");
    var rows = await res.json();
    if (!Array.isArray(rows) || rows.length === 0) return null;
    var ms = Date.parse(rows[0].last_seen_at);
    if (isNaN(ms)) throw new Error("The database throttle read returned an unreadable last_seen_at");
    return ms;
  }

  function quoteId(id) {
    return '"' + String(id).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
  }

  // Which of these dedupe_keys already belong to another source. Chunked so a URL stays near 6 KB.
  async function keysOfOtherSources(deps, cfg, source, keys) {
    var found = {};
    var i = 0;
    while (i < keys.length) {
      var list = [];
      var size = 0;
      while (i < keys.length && (list.length === 0 || size + encodeURIComponent(quoteId(keys[i])).length + 3 < URL_BUDGET)) {
        var q = quoteId(keys[i++]);
        list.push(q);
        size += encodeURIComponent(q).length + 3;
      }
      var res = await dbCall(deps, cfg, "GET",
        "?select=dedupe_key&source=neq." + encodeURIComponent(source) + "&dedupe_key=" + encodeURIComponent("in.(" + list.join(",") + ")"),
        {}, undefined, "duplicate check");
      var rows = await res.json();
      if (!Array.isArray(rows)) throw new Error("The database duplicate check returned something unreadable");
      rows.forEach(function (r) { found[r.dedupe_key] = true; });
    }
    return found;
  }

  // Dropped events are deleted BEFORE the upsert. A source can reissue an event under a new id with the same
  // venue, start and title (Volo, 2026-12-07); the old row still holds that dedupe_key, so upserting first
  // fails the whole source with HTTP 409. Rows deleted here are ones the source no longer lists, so deleting
  // them is right even if the upsert then fails.
  async function writeKept(deps, cfg, source, rows) {
    var keep = "not.in.(" + rows.map(function (r) { return quoteId(r.source_id); }).join(",") + ")";
    await dbCall(deps, cfg, "DELETE", "?source=eq." + encodeURIComponent(source) + "&source_id=" + encodeURIComponent(keep),
      { Prefer: "return=minimal" }, undefined, "delete of dropped events");
    await dbCall(deps, cfg, "POST", "?on_conflict=source,source_id",
      { "content-type": "application/json", Prefer: "resolution=merge-duplicates,return=minimal" },
      JSON.stringify(rows), "upsert");
  }

  async function deleteStale(deps, cfg, source, now) {
    var cutoff = new Date(now.getTime() - DAY_MS).toISOString();
    await dbCall(deps, cfg, "DELETE", "?source=eq." + encodeURIComponent(source) + "&last_seen_at=" + encodeURIComponent("lt." + cutoff),
      { Prefer: "return=minimal" }, undefined, "delete of stale events");
  }

  /* ---------- The feeds ---------- */

  // GETs a feed (POSTs `post` as JSON when given) and returns its JSON, or throws naming the feed and what went wrong.
  async function fetchJson(deps, url, label, post) {
    var res;
    var init = { headers: { accept: "application/json" } };
    if (post) {
      init.method = "POST";
      init.headers["content-type"] = "application/json";
      init.body = JSON.stringify(post);
    }
    try { res = await deps.fetch(url, init); }
    catch (e) { throw new Error(label + " could not be reached: " + e.message); }
    if (!res.ok) throw new Error(label + " answered HTTP " + res.status + ": the feed is down or changed. Check the feed by hand.");
    try { return await res.json(); }
    catch (e) { throw new Error(label + " answered something that is not JSON: the feed changed. Check the feed by hand."); }
  }

  // One feed read as rows: repeats inside the feed are counted, and a feed that keeps nothing is a failure.
  function feedResult(label, part) {
    var seenKeys = {};
    var seenIds = {};
    var rows = [];
    var duplicates = 0;
    part.rows.forEach(function (row) {
      if (seenKeys[row.dedupe_key] || seenIds[row.source_id]) { duplicates += 1; return; }
      seenKeys[row.dedupe_key] = true;
      seenIds[row.source_id] = true;
      rows.push(row);
    });
    if (rows.length === 0) {
      throw new Error(label + " answered but kept no events out of " + part.fetched + ": refusing to treat that as zero events. Check the feed and the keep rule by hand.");
    }
    return { rows: rows, fetched: part.fetched, past_horizon: part.past_horizon, duplicates: duplicates, dropped: part.dropped };
  }

  // The whole New York feed in one call; the rules keep the next 14 days.
  async function readKillingTonight(deps, now) {
    var feed = await fetchJson(deps, KT_URL, "Killing Tonight");
    return feedResult("Killing Tonight", Empower.localEvents.ktFeedToRows(feed, now));
  }

  // Only the window, asked of Socrata: events starting from now to now + 14 days, soonest first.
  async function readParks(deps, now) {
    var win = Empower.localEvents.parksWindow(now);
    var where = "starttime >= '" + win.from + "' AND starttime < '" + win.to + "'";
    var url = PARKS_URL + "?$where=" + encodeURIComponent(where) + "&$order=starttime&$limit=" + PARKS_LIMIT;
    var events = await fetchJson(deps, url, "NYC Parks");
    if (Array.isArray(events) && events.length >= PARKS_LIMIT) {
      throw new Error("NYC Parks returned " + events.length + " events, the limit asked for: the window is cut short. Check the feed by hand.");
    }
    return feedResult("NYC Parks", Empower.localEvents.parksFeedToRows(events, now));
  }

  // Volo's Discover feed: one POST for the window, now to now + 14 days, soonest first.
  async function readVolo(deps, now) {
    var variables = { where: {
      organization_id: { _eq: VOLO_ORG },
      event_start_date: { _gte: now.toISOString(), _lt: new Date(now.getTime() + HORIZON_MS).toISOString() }
    } };
    var body = await fetchJson(deps, VOLO_URL, "Volo", { query: VOLO_QUERY, variables: variables });
    var items = body && body.data && body.data.discover_daily;
    if (Array.isArray(items) && items.length >= VOLO_LIMIT) {
      throw new Error("Volo returned " + items.length + " items, the limit asked for: the window is cut short. Check the feed by hand.");
    }
    return feedResult("Volo", Empower.localEvents.voloFeedToRows(body, now));
  }

  // MahjMahj's New York page lists mahjong events with the wrong times, so each listing in the window is asked of the Eventbrite API (never its pages) for its real time, place, status and price. The token is the function's EVENTBRITE_PRIVATE_TOKEN; without it this source alone fails.
  async function readMahjMahj(deps, now) {
    var token = deps.env && deps.env.EVENTBRITE_PRIVATE_TOKEN;
    if (!present(token)) throw new Error("MahjMahj is not configured: EVENTBRITE_PRIVATE_TOKEN is not set in the function's secrets.");
    var L = Empower.localEvents;
    var page;
    try {
      var res = await deps.fetch(MAHJ_URL, { headers: { accept: "text/html" } });
      if (!res.ok) throw new Error("answered HTTP " + res.status);
      page = await res.text();
    } catch (e) { throw new Error("MahjMahj's page could not be read (" + e.message + "): the page is down or changed. Check the page by hand."); }
    var listings = L.mahjParseEvents(page);
    var asked = L.mahjListingsInWindow(listings, now);
    if (asked.length > MAHJ_MAX_CALLS) throw new Error("MahjMahj has " + asked.length + " listings in the window, more than the " + MAHJ_MAX_CALLS + " Eventbrite calls allowed: the page changed. Check the page by hand.");
    var byId = {};
    for (var i = 0; i < asked.length; i += MAHJ_BATCH) {
      await Promise.all(asked.slice(i, i + MAHJ_BATCH).map(async function (l) {
        var res;
        try {
          res = await deps.fetch(EB_API + l.eventbriteId + "/?expand=ticket_availability,venue", { headers: { accept: "application/json", Authorization: "Bearer " + token } });
        } catch (e) { throw new Error("Eventbrite could not be reached: " + e.message); }
        if (res.status === 404 || res.status === 410) return; // gone from Eventbrite: dropped as no_start
        if (!res.ok) throw new Error("Eventbrite answered HTTP " + res.status + " for a MahjMahj event: the token or the API changed. Check by hand.");
        try { byId[l.eventbriteId] = await res.json(); }
        catch (e) { throw new Error("Eventbrite answered something that is not JSON for a MahjMahj event: the API changed. Check by hand."); }
      }));
    }
    return feedResult("MahjMahj", L.mahjFeedToRows(asked, byId, now));
  }

  /* ---------- The Luma feed ---------- */

  // Pages the feed; returns the kept rows and counts, or throws with the reason.
  async function readLuma(deps, now) {
    var L = Empower.localEvents;
    var horizon = now.getTime() + HORIZON_MS;
    var out = { rows: [], fetched: 0, past_horizon: 0, duplicates: 0, dropped: { sold_out: 0, not_open: 0, over_cap: 0, online: 0 } };
    var seenKeys = {};
    var seenIds = {};
    var cursor = null;

    for (var pages = 0; pages < MAX_PAGES; pages++) {
      var url = LUMA_URL + (cursor ? "&pagination_cursor=" + encodeURIComponent(cursor) : "");
      var page = await fetchJson(deps, url, "Luma");

      L.checkLumaPage(page);
      out.fetched += page.entries.length;

      var inside = [];
      var sawBeyond = false;
      page.entries.forEach(function (entry, i) {
        var ms = Date.parse(entry.event && entry.event.start_at);
        if (isNaN(ms)) throw new Error("Luma entry " + i + " has no readable start time: the feed shape changed. Check the feed by hand.");
        if (ms >= horizon) { out.past_horizon += 1; sawBeyond = true; } else inside.push(entry);
      });

      if (inside.length) {
        var part = L.lumaPageToRows({ entries: inside }, now);
        Object.keys(part.dropped).forEach(function (k) { out.dropped[k] += part.dropped[k]; });
        part.rows.forEach(function (row) {
          if (seenKeys[row.dedupe_key] || seenIds[row.source_id]) { out.duplicates += 1; return; }
          seenKeys[row.dedupe_key] = true;
          seenIds[row.source_id] = true;
          out.rows.push(row);
        });
      }

      if (sawBeyond || !page.has_more) break;
      if (!page.next_cursor) throw new Error("Luma says has_more but gives no next_cursor: the feed shape changed. Check the feed by hand.");
      cursor = page.next_cursor;
    }

    if (out.rows.length === 0) {
      throw new Error("Luma answered but kept no events out of " + out.fetched + ": refusing to treat that as zero events. Check the feed and the keep rule by hand.");
    }
    return out;
  }

  /* ---------- The run ---------- */

  var SOURCES = [
    { name: "luma", label: "Luma", read: readLuma, drops: ["sold_out", "not_open", "over_cap", "online"] },
    { name: "killingtonight", label: "Killing Tonight", read: readKillingTonight, drops: ["out_of_area", "no_start", "past", "no_price", "over_cap"] },
    { name: "nycparks", label: "NYC Parks", read: readParks, drops: ["online", "out_of_area", "no_start", "past", "fee_mentioned"] },
    { name: "volo", label: "Volo", read: readVolo, drops: ["out_of_area", "no_start", "past", "full", "over_cap"] },
    { name: "mahjmahj", label: "MahjMahj", read: readMahjMahj, drops: ["out_of_area", "no_start", "online", "cancelled", "past", "sold_out", "over_cap"] }
  ];

  function zeroed(keys) {
    var o = {};
    keys.forEach(function (k) { o[k] = 0; });
    return o;
  }

  // One source, start to finish. It never throws: its failure is its error, and its old rows older than 24 hours are removed.
  async function syncSource(src, deps, cfg, now, tick) {
    var started = tick();
    var res = { fetched: 0, kept: 0, dropped: zeroed(src.drops), past_horizon: 0, duplicates: 0, error: null, duration_ms: 0, in_box_next_14d: 0 };
    try {
      var got = await src.read(deps, now);
      res.fetched = got.fetched;
      res.dropped = got.dropped;
      res.past_horizon = got.past_horizon;
      res.duplicates = got.duplicates;
      var taken = await keysOfOtherSources(deps, cfg, src.name, got.rows.map(function (r) { return r.dedupe_key; }));
      var rows = got.rows.filter(function (r) { return !taken[r.dedupe_key]; });
      res.duplicates += got.rows.length - rows.length;
      if (rows.length === 0) throw new Error("Every kept " + src.label + " event already belongs to another source: refusing to treat that as zero events. Check the sources by hand.");
      await writeKept(deps, cfg, src.name, rows);
      res.kept = rows.length;
      res.in_box_next_14d = rows.filter(function (r) { return Empower.localEvents.inNycBox(r.lat, r.lng); }).length;
    } catch (e) {
      res.error = e.message;
      res.dropped = zeroed(src.drops);
      try { await deleteStale(deps, cfg, src.name, now); }
      catch (e2) { res.error += "; the clean-up of stale events also failed: " + e2.message; }
    }
    res.duration_ms = tick() - started;
    return res;
  }

  // "yes" when Supabase's gateway accepts the key, "no" for any other status, "unreachable" on a network error or timeout.
  async function gatewayAccepts(deps, cfg, key) {
    var send = deps.fetch;
    var init = { headers: { apikey: key } };
    if (typeof AbortSignal !== "undefined" && AbortSignal.timeout) init.signal = AbortSignal.timeout(GATEWAY_TIMEOUT_MS);
    try {
      var res = await send(cfg.url + "/auth/v1/settings", init);
      return res.status === 200 ? "yes" : "no";
    } catch (e) {
      return "unreachable";
    }
  }

  async function handle(request, deps) {
    var tick = deps.tick || Date.now;
    var started = tick();
    var now = deps.now;

    function finish(status, body) {
      console.log(JSON.stringify(body));
      return { status: status, body: body };
    }

    var conf = readConfig(deps.env || {});
    if (conf.fail) return finish(conf.fail.status, conf.fail.body);
    var cfg = conf.cfg;

    var key = request.headers.get("apikey");
    var isSecret = matchesAny(key, cfg.secretKeys);
    var isPublic = !isSecret && matchesAny(key, cfg.publicKeys);
    if (!isSecret && !isPublic && present(key)) {
      // In no env var (the legacy anon token is not): ask the gateway whether it is a real project key.
      var verdict = await gatewayAccepts(deps, cfg, key);
      if (verdict === "unreachable") {
        return finish(502, {
          error: "The key check could not reach the auth service.",
          next_step: "Call again in a minute; if it keeps failing, check the project's auth service status."
        });
      }
      isPublic = verdict === "yes";
    }
    if (!isSecret && !isPublic) {
      return finish(401, {
        error: "Unknown or missing apikey.",
        next_step: "Send the project's publishable or anon key, or a secret key, in the apikey header."
      });
    }

    if (isPublic) {
      var newest;
      try { newest = await newestSeen(deps, cfg); }
      catch (e) {
        return finish(502, { error: "Could not check the throttle: " + e.message, next_step: "Check that the local_events table exists and the secret key is valid, then call again." });
      }
      if (newest !== null && now.getTime() - newest < THROTTLE_MS) {
        return finish(429, {
          error: "throttled",
          next_step: "The events were refreshed under 30 minutes ago. Try again after " + new Date(newest + THROTTLE_MS).toISOString() + ".",
          retry_after_s: Math.ceil((newest + THROTTLE_MS - now.getTime()) / 1000)
        });
      }
    }

    // One after the other: a later source sees what an earlier one just wrote when it checks for duplicates.
    var sources = {};
    var failed = false;
    for (var i = 0; i < SOURCES.length; i++) {
      var got = await syncSource(SOURCES[i], deps, cfg, now, tick);
      sources[SOURCES[i].name] = got;
      if (got.error) failed = true;
    }
    sources.seatgeek = { skipped: present(deps.env.SEATGEEK_CLIENT_ID) ? "SeatGeek source is not built yet" : "SEATGEEK_CLIENT_ID not set" };
    return finish(failed ? 502 : 200, { sources: sources, duration_ms: tick() - started });
  }

  return { handle: handle };
})();

if (typeof module !== "undefined") { module.exports = Empower.syncLocalEvents; }
