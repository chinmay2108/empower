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

   A source that fails (non-200, changed shape, nothing kept, failed write) is
   an error in the response and a 502, never zero events. After a good fetch the
   source's rows missing from this run are deleted; after a failed one only its
   rows not seen for 24 hours are.
   ========================================================================== */

var Empower = typeof window !== "undefined" ? (window.Empower = window.Empower || {}) : {};

Empower.syncLocalEvents = (function () {
  var DAY_MS = 24 * 60 * 60 * 1000;
  var HORIZON_MS = 14 * DAY_MS;
  var THROTTLE_MS = 30 * 60 * 1000;
  var MAX_PAGES = 10;
  var LUMA_URL = "https://api.lu.ma/discover/get-paginated-events?discover_place_api_id=discplace-Izx1rQVSh8njYpP&pagination_limit=50";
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

  async function writeKept(deps, cfg, rows) {
    await dbCall(deps, cfg, "POST", "?on_conflict=source,source_id",
      { "content-type": "application/json", Prefer: "resolution=merge-duplicates,return=minimal" },
      JSON.stringify(rows), "upsert");
    var keep = "not.in.(" + rows.map(function (r) { return quoteId(r.source_id); }).join(",") + ")";
    await dbCall(deps, cfg, "DELETE", "?source=eq.luma&source_id=" + encodeURIComponent(keep),
      { Prefer: "return=minimal" }, undefined, "delete of dropped events");
  }

  async function deleteStale(deps, cfg, now) {
    var cutoff = new Date(now.getTime() - DAY_MS).toISOString();
    await dbCall(deps, cfg, "DELETE", "?source=eq.luma&last_seen_at=" + encodeURIComponent("lt." + cutoff),
      { Prefer: "return=minimal" }, undefined, "delete of stale events");
  }

  /* ---------- The Luma feed ---------- */

  // Pages the feed; returns the kept rows and counts, or throws with the reason.
  async function readLuma(deps, now) {
    var L = Empower.localEvents;
    var send = deps.fetch;
    var horizon = now.getTime() + HORIZON_MS;
    var out = { rows: [], fetched: 0, past_horizon: 0, duplicates: 0, dropped: { sold_out: 0, not_open: 0, over_cap: 0, online: 0 } };
    var seenKeys = {};
    var seenIds = {};
    var cursor = null;

    for (var pages = 0; pages < MAX_PAGES; pages++) {
      var url = LUMA_URL + (cursor ? "&pagination_cursor=" + encodeURIComponent(cursor) : "");
      var res;
      try { res = await send(url, { headers: { accept: "application/json" } }); }
      catch (e) { throw new Error("Luma could not be reached: " + e.message); }
      if (!res.ok) throw new Error("Luma answered HTTP " + res.status + ": the feed is down or changed. Check the feed by hand.");
      var page;
      try { page = await res.json(); }
      catch (e) { throw new Error("Luma answered something that is not JSON: the feed changed. Check the feed by hand."); }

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

  async function syncLuma(deps, cfg, now, tick) {
    var started = tick();
    var res = { fetched: 0, kept: 0, dropped: { sold_out: 0, not_open: 0, over_cap: 0, online: 0 }, past_horizon: 0, duplicates: 0, error: null, duration_ms: 0, in_box_next_14d: 0 };
    try {
      var got = await readLuma(deps, now);
      res.fetched = got.fetched;
      res.dropped = got.dropped;
      res.past_horizon = got.past_horizon;
      res.duplicates = got.duplicates;
      var taken = await keysOfOtherSources(deps, cfg, "luma", got.rows.map(function (r) { return r.dedupe_key; }));
      var rows = got.rows.filter(function (r) { return !taken[r.dedupe_key]; });
      res.duplicates += got.rows.length - rows.length;
      if (rows.length === 0) throw new Error("Every kept Luma event already belongs to another source: refusing to treat that as zero events. Check the sources by hand.");
      await writeKept(deps, cfg, rows);
      res.kept = rows.length;
      res.in_box_next_14d = rows.filter(function (r) { return Empower.localEvents.inNycBox(r.lat, r.lng); }).length;
    } catch (e) {
      res.error = e.message;
      res.dropped = { sold_out: 0, not_open: 0, over_cap: 0, online: 0 };
      try { await deleteStale(deps, cfg, now); }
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

    var luma = await syncLuma(deps, cfg, now, tick);
    var seatgeek = { skipped: present(deps.env.SEATGEEK_CLIENT_ID) ? "SeatGeek source is not built yet" : "SEATGEEK_CLIENT_ID not set" };
    var body = { sources: { luma: luma, seatgeek: seatgeek }, duration_ms: tick() - started };
    return finish(luma.error ? 502 : 200, body);
  }

  return { handle: handle };
})();

if (typeof module !== "undefined") { module.exports = Empower.syncLocalEvents; }
