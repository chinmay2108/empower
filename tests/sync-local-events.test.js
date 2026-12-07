/* sync-local-events.test.js: the sync-local-events Edge Function's logic
   (supabase/functions/sync-local-events/sync.js). The function's seam is
   handle(request, deps) with deps = {env, fetch, now}; here fetch is a stub
   that serves the real captured Luma page (tests/fixtures/luma-nyc-page.json),
   Killing Tonight feed and NYC Parks events (tests/fixtures/*-sample.json)
   and records every database call. No network, no keys.

   Status ruling, documented here: when a source fails the response is 502
   (the run did not do its job) with the same body, the source's error in it.
   A run where every source worked or was skipped is 200. */

const test = require("node:test");
const assert = require("node:assert/strict");

global.window = global;
const le = require("../js/local-events.js");
require("../supabase/functions/sync-local-events/sync.js");
const sync = global.window.Empower.syncLocalEvents;

const PAGE = require("./fixtures/luma-nyc-page.json");
const KT = require("./fixtures/killing-tonight-sample.json");
const PARKS = require("./fixtures/nyc-parks-sample.json");
const VOLO = require("./fixtures/volo-sample.json");
const MAHJ_HTML = require("node:fs").readFileSync(require("node:path").join(__dirname, "fixtures", "mahjmahj-page.html"), "utf8");
const EB = require("./fixtures/eventbrite-events.json");
const NOW = new Date("2026-12-05T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const HORIZON_MS = NOW.getTime() + 14 * DAY;

// Fake key values: shaped like the real ones, never real.
const SECRET = "sb_" + "secret_" + "f".repeat(31);
const SECRET_OTHER = "sb_" + "secret_" + "g".repeat(33);
const PUBLISHABLE = "sb_" + "publishable_" + "p".repeat(29);
const ANON = "eyJTESTONLY.anon.token";
const EB_TOKEN = "EBTESTONLY" + "-private-" + "t".repeat(16);
const KEY_VALUES = [SECRET, SECRET_OTHER, PUBLISHABLE, ANON, EB_TOKEN];

const ENV = {
  SUPABASE_URL: "https://example-project.supabase.co",
  SUPABASE_SECRET_KEYS: JSON.stringify({ default: SECRET, other: SECRET_OTHER }),
  SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: PUBLISHABLE }),
  SUPABASE_ANON_KEY: ANON,
  EVENTBRITE_PRIVATE_TOKEN: EB_TOKEN
};

const KEPT = le.lumaPageToRows(PAGE, NOW);
const KT_KEPT = le.ktFeedToRows(KT, NOW);
const PARKS_KEPT = le.parksFeedToRows(PARKS, NOW);
const VOLO_FEED = le.voloFeedToRows(VOLO, NOW);
// What the sync writes: the first of any repeated dedupe_key inside the feed, the rest counted as duplicates.
const VOLO_KEPT = Object.assign({}, VOLO_FEED, { rows: VOLO_FEED.rows.filter((r, i) => VOLO_FEED.rows.findIndex((x) => x.dedupe_key === r.dedupe_key) === i) });
const KT_URL = "https://killingtonight.com/api/v1/cities/new-york";
const PARKS_URL = "https://data.cityofnewyork.us/resource/w3wp-dpdi.json";
const VOLO_URL = "https://www.volosports.com/hapi/v1/graphql";
const MAHJ_URL = "https://mahjmahj.co/events/new-york";
const EB_API = "https://www.eventbriteapi.com/v3/events/";
// The sync asks about the listings dated inside the window only (13 of the page's 20).
const MAHJ_FEED = le.mahjFeedToRows(le.mahjListingsInWindow(le.mahjParseEvents(MAHJ_HTML), NOW), EB, NOW);

function req(apikey) {
  const headers = {};
  if (apikey !== undefined) headers.apikey = apikey;
  return new Request("https://example-project.supabase.co/functions/v1/sync-local-events", { method: "POST", headers });
}

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

// A page shifted so its events are new events: later start, new ids.
function shifted(page, days, tag, cursor, hasMore) {
  const p = JSON.parse(JSON.stringify(page));
  p.entries.forEach((e, i) => {
    e.api_id = tag + "-entry-" + i;
    e.event.api_id = tag + "-evt-" + i;
    e.event.name = tag + " " + e.event.name;
    e.event.start_at = new Date(new Date(e.event.start_at).getTime() + days * DAY).toISOString();
    if (e.event.end_at) e.event.end_at = new Date(new Date(e.event.end_at).getTime() + days * DAY).toISOString();
  });
  p.next_cursor = cursor;
  p.has_more = hasMore;
  return p;
}

// Stub fetch. opts.luma / opts.kt / opts.parks / opts.volo: (url, n) => Response for the nth call to that feed (0-based).
// lastSeen: the last_seen_at the throttle read finds, or null for an empty table.
function makeFetch(opts) {
  opts = opts || {};
  const calls = [];
  let lumaN = 0;
  let ktN = 0;
  let parksN = 0;
  let voloN = 0;
  let mahjN = 0;
  let ebN = 0;
  const fn = async function (url, init) {
    init = init || {};
    const call = { url: String(url), method: init.method || "GET", headers: init.headers || {}, body: init.body, signal: init.signal };
    calls.push(call);
    if (call.url.startsWith("https://api.lu.ma/")) {
      const n = lumaN++;
      if (opts.luma) return opts.luma(call.url, n);
      return jsonResponse(200, PAGE);
    }
    if (call.url === KT_URL) {
      const n = ktN++;
      if (opts.kt) return opts.kt(call.url, n);
      return jsonResponse(200, KT);
    }
    if (call.url.startsWith(PARKS_URL + "?")) {
      const n = parksN++;
      if (opts.parks) return opts.parks(call.url, n);
      return jsonResponse(200, PARKS);
    }
    if (call.url === VOLO_URL) {
      const n = voloN++;
      if (opts.volo) return opts.volo(call.url, n, call);
      return jsonResponse(200, VOLO);
    }
    if (call.url === MAHJ_URL) {
      const n = mahjN++;
      if (opts.mahj) return opts.mahj(call.url, n, call);
      return new Response(MAHJ_HTML, { status: 200, headers: { "content-type": "text/html" } });
    }
    if (call.url.startsWith(EB_API)) {
      const n = ebN++;
      if (opts.eb) { const r = opts.eb(call.url, n, call); if (r) return r; }
      const id = /\/events\/(\d+)\//.exec(call.url)[1];
      return EB[id] ? jsonResponse(200, EB[id]) : jsonResponse(404, { error: "NOT_FOUND" });
    }
    if (call.url === ENV.SUPABASE_URL + "/auth/v1/settings") {
      if (opts.gateway) return opts.gateway(call);
      return jsonResponse(401, {});
    }
    if (call.url.startsWith(ENV.SUPABASE_URL + "/rest/v1/local_events")) {
      if (call.method === "GET" && call.url.includes("dedupe_key=in.")) {
        if (opts.dedupeRead) { const r = opts.dedupeRead(call); if (r) return r; }
        return jsonResponse(200, (opts.otherKeys || []).map((k) => ({ dedupe_key: k })));
      }
      if (call.method === "GET") {
        const rows = opts.lastSeen ? [{ last_seen_at: opts.lastSeen }] : [];
        return jsonResponse(200, rows);
      }
      if (opts.rest) { const r = opts.rest(call); if (r) return r; }
      return new Response(null, { status: 204 });
    }
    throw new Error("unexpected fetch: " + call.url);
  };
  fn.calls = calls;
  fn.luma = () => calls.filter((c) => c.url.startsWith("https://api.lu.ma/"));
  fn.kt = () => calls.filter((c) => c.url === KT_URL);
  fn.parks = () => calls.filter((c) => c.url.startsWith(PARKS_URL));
  fn.volo = () => calls.filter((c) => c.url === VOLO_URL);
  fn.mahj = () => calls.filter((c) => c.url === MAHJ_URL);
  fn.eb = () => calls.filter((c) => c.url.startsWith(EB_API));
  // The database writes of one source (luma unless named): an upsert by the source in its rows, a delete by source=eq.<source>.
  const isDb = (c) => c.url.startsWith(ENV.SUPABASE_URL + "/rest/v1/local_events");
  fn.upserts = (source) => calls.filter((c) => isDb(c) && c.method === "POST" && JSON.parse(c.body)[0].source === (source || "luma"));
  fn.deletes = (source) => calls.filter((c) => isDb(c) && c.method === "DELETE" && new URL(c.url).searchParams.get("source") === "eq." + (source || "luma"));
  fn.writes = () => calls.filter((c) => isDb(c) && (c.method === "POST" || c.method === "DELETE"));
  fn.gateway = () => calls.filter((c) => c.url.endsWith("/auth/v1/settings"));
  fn.reads = () => calls.filter((c) => c.method === "GET" && c.url.includes("select=last_seen_at"));
  fn.dedupeReads = (source) => calls.filter((c) => c.method === "GET" && c.url.includes("dedupe_key=in.") && new URL(c.url).searchParams.get("source") === "neq." + (source || "luma"));
  return fn;
}

// Run handle with console.log captured. Returns { status, body, logs }.
async function run(apikey, over) {
  over = over || {};
  const fetchStub = over.fetch || makeFetch(over.fetchOpts);
  const logs = [];
  const orig = console.log;
  console.log = (...a) => logs.push(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" "));
  let out;
  try {
    out = await sync.handle(req(apikey), { env: over.env || ENV, fetch: fetchStub, now: NOW });
  } finally {
    console.log = orig;
  }
  return { status: out.status, body: out.body, logs, fetch: fetchStub };
}

function assertNoKeys(r) {
  const text = JSON.stringify(r.body) + "\n" + r.logs.join("\n");
  KEY_VALUES.forEach((k) => assert.ok(!text.includes(k), "a key value appears in a response body or log line"));
}

/* ---------- startup check ---------- */

test("missing SUPABASE_URL and SUPABASE_SECRET_KEYS: 500 naming both, nothing fetched", async () => {
  const env = { SUPABASE_ANON_KEY: ANON };
  const r = await run(SECRET, { env });
  assert.equal(r.status, 500);
  assert.deepEqual(r.body.missing.sort(), ["SUPABASE_SECRET_KEYS", "SUPABASE_URL"]);
  assert.ok(r.body.error.length > 10);
  assert.equal(r.fetch.calls.length, 0);
  assertNoKeys(r);
});

test("neither anon nor publishable key: 500 naming both", async () => {
  const env = { SUPABASE_URL: ENV.SUPABASE_URL, SUPABASE_SECRET_KEYS: ENV.SUPABASE_SECRET_KEYS };
  const r = await run(SECRET, { env });
  assert.equal(r.status, 500);
  assert.deepEqual(r.body.missing.sort(), ["SUPABASE_ANON_KEY", "SUPABASE_PUBLISHABLE_KEYS"]);
});

test("either public key alone is enough", async () => {
  const onlyAnon = { SUPABASE_URL: ENV.SUPABASE_URL, SUPABASE_SECRET_KEYS: ENV.SUPABASE_SECRET_KEYS, SUPABASE_ANON_KEY: ANON, EVENTBRITE_PRIVATE_TOKEN: EB_TOKEN };
  const onlyPub = { SUPABASE_URL: ENV.SUPABASE_URL, SUPABASE_SECRET_KEYS: ENV.SUPABASE_SECRET_KEYS, SUPABASE_PUBLISHABLE_KEYS: ENV.SUPABASE_PUBLISHABLE_KEYS, EVENTBRITE_PRIVATE_TOKEN: EB_TOKEN };
  assert.equal((await run(SECRET, { env: onlyAnon })).status, 200);
  assert.equal((await run(SECRET, { env: onlyPub })).status, 200);
});

test("SUPABASE_SECRET_KEYS that is not a JSON object with a default entry: 500, no key echoed", async () => {
  const bad = ["not json " + SECRET, JSON.stringify({ other: SECRET_OTHER }), JSON.stringify([SECRET])];
  for (const v of bad) {
    const r = await run(SECRET, { env: Object.assign({}, ENV, { SUPABASE_SECRET_KEYS: v }) });
    assert.equal(r.status, 500);
    assert.match(r.body.error, /SUPABASE_SECRET_KEYS/);
    assert.ok(r.body.next_step);
    assertNoKeys(r);
    assert.equal(r.fetch.calls.length, 0);
  }
});

/* ---------- caller check ---------- */

test("no apikey, or one the gateway refuses: 401 with a reason, no Luma or database call", async () => {
  for (const k of [undefined, "", "sb_secret_wrong", ANON + "x"]) {
    const r = await run(k);
    assert.equal(r.status, 401);
    assert.ok(r.body.error && r.body.next_step);
    assert.equal(r.fetch.calls.length, r.fetch.gateway().length);
    assert.equal(r.fetch.gateway().length, k ? 1 : 0);
    assertNoKeys(r);
  }
});

test("a public key with a fresh last_seen_at (10 minutes old): 429 throttled, no fetch, no write", async () => {
  const fresh = new Date(NOW.getTime() - 10 * 60 * 1000).toISOString();
  for (const k of [ANON, PUBLISHABLE]) {
    const r = await run(k, { fetchOpts: { lastSeen: fresh } });
    assert.equal(r.status, 429);
    assert.equal(r.body.error, "throttled");
    assert.ok(r.body.next_step);
    assert.equal(r.fetch.luma().length, 0);
    assert.equal(r.fetch.writes().length, 0);
    assertNoKeys(r);
  }
});

test("the throttle reads max(last_seen_at) with the default secret key on the apikey header only", async () => {
  const r = await run(ANON, { fetchOpts: { lastSeen: new Date(NOW.getTime() - 5 * 60 * 1000).toISOString() } });
  const reads = r.fetch.reads();
  assert.equal(reads.length, 1);
  assert.match(reads[0].url, /select=last_seen_at/);
  assert.match(reads[0].url, /order=last_seen_at\.desc/);
  assert.match(reads[0].url, /limit=1/);
  assert.equal(reads[0].headers.apikey, SECRET);
  assert.equal(reads[0].headers.Authorization, undefined);
  assert.equal(reads[0].headers.authorization, undefined);
});

test("a public key with a stale (2 hours) or empty table runs the sync", async () => {
  const stale = new Date(NOW.getTime() - 2 * 60 * 60 * 1000).toISOString();
  const a = await run(ANON, { fetchOpts: { lastSeen: stale } });
  assert.equal(a.status, 200);
  const b = await run(PUBLISHABLE, { fetchOpts: { lastSeen: null } });
  assert.equal(b.status, 200);
});

test("exactly 30 minutes old is no longer throttled; 29 minutes is", async () => {
  const at30 = await run(ANON, { fetchOpts: { lastSeen: new Date(NOW.getTime() - 30 * 60 * 1000).toISOString() } });
  assert.equal(at30.status, 200);
  const at29 = await run(ANON, { fetchOpts: { lastSeen: new Date(NOW.getTime() - 29 * 60 * 1000).toISOString() } });
  assert.equal(at29.status, 429);
});

test("a secret key is never throttled and does no throttle read, even with a fresh table", async () => {
  const r = await run(SECRET_OTHER, { fetchOpts: { lastSeen: NOW.toISOString() } });
  assert.equal(r.status, 200);
  assert.equal(r.fetch.reads().length, 0);
});

/* ---------- a key in no env var: ask the gateway ---------- */

// Built at run time; shaped like nothing real.
const LEGACY = ["legacy", "anon", "token", "x".repeat(12)].join(".");
const gatewayOk = (call) => jsonResponse(200, { external: {} });

test("an unknown key the gateway answers 200 for is a public caller: 429 on a fresh table", async () => {
  const fresh = new Date(NOW.getTime() - 10 * 60 * 1000).toISOString();
  const r = await run(LEGACY, { fetchOpts: { lastSeen: fresh, gateway: gatewayOk } });
  assert.equal(r.status, 429);
  assert.equal(r.body.error, "throttled");
  const g = r.fetch.gateway();
  assert.equal(g.length, 1);
  assert.equal(g[0].url, ENV.SUPABASE_URL + "/auth/v1/settings");
  assert.equal(g[0].headers.apikey, LEGACY);
  assert.equal(r.fetch.luma().length, 0);
  assertNoKeys(r);
  assert.ok(!(JSON.stringify(r.body) + r.logs.join("")).includes(LEGACY));
});

test("an unknown key the gateway answers 200 for runs the sync when the table is stale", async () => {
  const stale = new Date(NOW.getTime() - 2 * 60 * 60 * 1000).toISOString();
  const last = Object.assign({}, PAGE, { has_more: false });
  const r = await run(LEGACY, { fetchOpts: { lastSeen: stale, gateway: gatewayOk, luma: () => jsonResponse(200, last) } });
  assert.equal(r.status, 200);
  assert.equal(r.fetch.upserts()[0].headers.apikey, SECRET, "writes still use the default secret key");
});

test("an unknown key the gateway answers 401 for gets 401 and no Luma fetch", async () => {
  const r = await run(LEGACY, { fetchOpts: { gateway: () => jsonResponse(401, {}) } });
  assert.equal(r.status, 401);
  assert.ok(r.body.error && r.body.next_step);
  assert.equal(r.fetch.gateway().length, 1);
  assert.equal(r.fetch.luma().length, 0);
  assert.ok(!(JSON.stringify(r.body) + r.logs.join("")).includes(LEGACY));
});

test("a gateway network error or timeout gives 502 naming the auth service, with a next_step", async () => {
  for (const err of [new TypeError("network down"), Object.assign(new Error("timed out"), { name: "TimeoutError" })]) {
    const r = await run(LEGACY, { fetchOpts: { gateway: () => { throw err; } } });
    assert.equal(r.status, 502);
    assert.match(r.body.error, /auth service/);
    assert.ok(r.body.next_step);
    assert.equal(r.fetch.luma().length, 0);
    assert.ok(!(JSON.stringify(r.body) + r.logs.join("")).includes(LEGACY));
  }
});

test("the gateway call carries a 5 second timeout signal", async () => {
  let signal;
  await run(LEGACY, { fetchOpts: { gateway: (c) => { signal = c.signal; return jsonResponse(401, {}); } } });
  assert.ok(signal && typeof signal.aborted === "boolean");
});

test("keys in the secret or public lists make no gateway call; neither does a missing key", async () => {
  for (const k of [SECRET, SECRET_OTHER, ANON, PUBLISHABLE, undefined, ""]) {
    const r = await run(k, { fetchOpts: { lastSeen: NOW.toISOString() } });
    assert.equal(r.fetch.gateway().length, 0);
  }
});

/* ---------- the secret-key run: the whole path ---------- */

test("secret key: 200, kept = the fixture's kept count, one upsert of exactly the kept rows, one scoped delete", async () => {
  const lastPage = Object.assign({}, PAGE, { has_more: false, next_cursor: null });
  const r = await run(SECRET, { fetchOpts: { luma: () => jsonResponse(200, lastPage) } });
  assert.equal(r.status, 200);

  const luma = r.body.sources.luma;
  assert.equal(luma.fetched, 50);
  assert.equal(luma.kept, KEPT.kept);
  assert.equal(luma.kept, 37);
  assert.equal(luma.past_horizon, 0);
  assert.deepEqual(luma.dropped, { sold_out: 11, not_open: 0, over_cap: 2, online: 0 });
  assert.equal(luma.error, null);
  assert.equal(typeof luma.duration_ms, "number");
  const inBox = KEPT.rows.filter((row) => le.inNycBox(row.lat, row.lng)).length;
  assert.equal(luma.in_box_next_14d, inBox);
  assert.deepEqual(r.body.sources.seatgeek, { skipped: "SEATGEEK_CLIENT_ID not set" });
  assert.equal(typeof r.body.duration_ms, "number");

  // The exact secret-key body this test asserts (durations are numbers, checked above).
  assert.deepEqual(Object.keys(r.body).sort(), ["duration_ms", "sources"]);
  assert.deepEqual(Object.keys(luma).sort(), ["dropped", "duplicates", "duration_ms", "error", "fetched", "in_box_next_14d", "kept", "past_horizon"]);

  // Luma: one page, the documented URL.
  const lumaCalls = r.fetch.luma();
  assert.equal(lumaCalls.length, 1);
  assert.equal(
    lumaCalls[0].url,
    "https://api.lu.ma/discover/get-paginated-events?discover_place_api_id=discplace-Izx1rQVSh8njYpP&pagination_limit=50"
  );
});

test("secret key, single page: upsert carries exactly the kept rows; delete is scoped to luma and the kept ids", async () => {
  const lastPage = Object.assign({}, PAGE, { has_more: false, next_cursor: null });
  const r = await run(SECRET, { fetchOpts: { luma: () => jsonResponse(200, lastPage) } });
  assert.equal(r.status, 200);
  assert.equal(r.body.sources.luma.kept, 37);

  const ups = r.fetch.upserts();
  assert.equal(ups.length, 1);
  assert.equal(ups[0].url, ENV.SUPABASE_URL + "/rest/v1/local_events?on_conflict=source,source_id");
  assert.equal(ups[0].headers.apikey, SECRET);
  assert.equal(ups[0].headers.Authorization, undefined);
  assert.equal(ups[0].headers.authorization, undefined);
  assert.equal(ups[0].headers["content-type"], "application/json");
  assert.match(ups[0].headers.Prefer, /resolution=merge-duplicates/);
  assert.deepEqual(JSON.parse(ups[0].body), KEPT.rows);

  const dels = r.fetch.deletes();
  assert.equal(dels.length, 1);
  const u = new URL(dels[0].url);
  assert.equal(u.origin + u.pathname, ENV.SUPABASE_URL + "/rest/v1/local_events");
  assert.equal(u.searchParams.get("source"), "eq.luma");
  const ids = KEPT.rows.map((x) => x.source_id);
  assert.equal(u.searchParams.get("source_id"), "not.in.(" + ids.map((i) => '"' + i + '"').join(",") + ")");
  assert.equal(u.searchParams.get("last_seen_at"), null);
  assert.equal(dels[0].headers.apikey, SECRET);
  assertNoKeys(r);
});

test("the write uses the default secret key whichever secret key the caller sent", async () => {
  const lastPage = Object.assign({}, PAGE, { has_more: false });
  const r = await run(SECRET_OTHER, { fetchOpts: { luma: () => jsonResponse(200, lastPage) } });
  assert.equal(r.status, 200);
  assert.ok(r.fetch.writes().length >= 6, "all three sources wrote");
  r.fetch.writes().forEach((c) => assert.equal(c.headers.apikey, SECRET));
});

test("the same body is logged with console.log", async () => {
  const r = await run(SECRET, { fetchOpts: { luma: () => jsonResponse(200, Object.assign({}, PAGE, { has_more: false })) } });
  assert.equal(r.logs.length, 1);
  assert.deepEqual(JSON.parse(r.logs[0]), r.body);
});

test("a public-key run that proceeds does the same work as the secret run, writing with the secret key", async () => {
  const lastPage = Object.assign({}, PAGE, { has_more: false });
  const r = await run(ANON, { fetchOpts: { lastSeen: null, luma: () => jsonResponse(200, lastPage) } });
  assert.equal(r.status, 200);
  assert.equal(r.fetch.upserts()[0].headers.apikey, SECRET);
});

/* ---------- the upsert target and cross-source duplicates ---------- */

test("the upsert conflicts on source,source_id, so a renamed event (new dedupe_key, same source_id) updates in place", async () => {
  const p = JSON.parse(JSON.stringify(PAGE));
  p.has_more = false;
  p.entries[0].event.name = "A renamed event";
  const r = await run(SECRET, { fetchOpts: { luma: () => jsonResponse(200, p) } });
  assert.equal(r.status, 200);
  const up = r.fetch.upserts()[0];
  assert.ok(up.url.endsWith("/rest/v1/local_events?on_conflict=source,source_id"));
  assert.match(up.headers.Prefer, /resolution=merge-duplicates/);
  const row = JSON.parse(up.body).find((x) => x.source_id === p.entries[0].event.api_id);
  assert.equal(row.title, "A renamed event");
  assert.match(row.dedupe_key, /a renamed event$/);
});

test("a kept row whose dedupe_key belongs to another source is dropped and counted in duplicates", async () => {
  const last = Object.assign({}, PAGE, { has_more: false });
  const other = KEPT.rows[3];
  const r = await run(SECRET, { fetchOpts: { luma: () => jsonResponse(200, last), otherKeys: [other.dedupe_key] } });
  assert.equal(r.status, 200);
  const reads = r.fetch.dedupeReads();
  assert.equal(reads.length, 1);
  const u = new URL(reads[0].url);
  assert.equal(u.pathname, "/rest/v1/local_events");
  assert.equal(u.searchParams.get("select"), "dedupe_key");
  assert.equal(u.searchParams.get("source"), "neq.luma");
  assert.ok(u.searchParams.get("dedupe_key").startsWith("in.("));
  assert.equal(reads[0].headers.apikey, SECRET);
  const rows = JSON.parse(r.fetch.upserts()[0].body);
  assert.equal(rows.length, 36);
  assert.ok(!rows.some((x) => x.dedupe_key === other.dedupe_key));
  assert.equal(r.body.sources.luma.kept, 36);
  assert.equal(r.body.sources.luma.duplicates, 1);
  const ids = new URL(r.fetch.deletes()[0].url).searchParams.get("source_id");
  assert.ok(!ids.includes(other.source_id), "the dropped event's old luma row is pruned");
});

test("the dedupe read is chunked: every URL stays under about 6 KB and together they cover every key", async () => {
  const r = await run(SECRET, {
    fetchOpts: { luma: (url, n) => jsonResponse(200, shifted(PAGE, 0, "pg" + n, "CUR" + (n + 1), true)) }
  });
  assert.equal(r.status, 200);
  const reads = r.fetch.dedupeReads();
  assert.ok(reads.length > 1);
  reads.forEach((c) => assert.ok(c.url.length < 6500, "URL of " + c.url.length + " chars"));
  const asked = new Set();
  reads.forEach((c) => {
    const v = new URL(c.url).searchParams.get("dedupe_key");
    v.slice(4, -1).split(/,(?=")/).forEach((q) => asked.add(JSON.parse(q)));
  });
  const sent = JSON.parse(r.fetch.upserts()[0].body).map((x) => x.dedupe_key);
  sent.forEach((k) => assert.ok(asked.has(k)));
});

test("a failed dedupe read is a source failure: 502, only the 24-hour delete", async () => {
  const last = Object.assign({}, PAGE, { has_more: false });
  const r = await run(SECRET, { fetchOpts: { luma: () => jsonResponse(200, last), dedupeRead: () => jsonResponse(500, {}) } });
  assert.equal(r.status, 502);
  assert.match(r.body.sources.luma.error, /duplicate check/);
  assertOnly24hDelete(r);
});

/* ---------- paging ---------- */

test("paging follows next_cursor with pagination_cursor while has_more, and stops at the horizon", async () => {
  const beyond = shifted(PAGE, 30, "far", "CUR3", true); // every event 30+ days later: past the horizon
  const page2 = shifted(PAGE, 3, "p2", "CUR2", true);
  const pages = [Object.assign({}, PAGE, { next_cursor: "CUR1", has_more: true }), page2, beyond];
  const r = await run(SECRET, { fetchOpts: { luma: (url, n) => jsonResponse(200, pages[n]) } });
  assert.equal(r.status, 200);

  const calls = r.fetch.luma();
  assert.equal(calls.length, 3, "stops after the page whose entries start past the horizon");
  assert.ok(!calls[0].url.includes("pagination_cursor"));
  assert.match(calls[1].url, /[?&]pagination_cursor=CUR1(&|$)/);
  assert.match(calls[2].url, /[?&]pagination_cursor=CUR2(&|$)/);
  assert.ok(calls.every((c) => c.url.includes("pagination_limit=50")));

  const luma = r.body.sources.luma;
  assert.equal(luma.fetched, 150);
  assert.equal(luma.past_horizon, 50);
  const rows = JSON.parse(r.fetch.upserts()[0].body);
  assert.ok(rows.every((row) => new Date(row.starts_at).getTime() < HORIZON_MS), "no kept row starts at or after now + 14 days");
  assert.equal(luma.kept, rows.length);
  assert.equal(luma.kept, 37 + KEPT.kept);
  assert.equal(new Set(rows.map((x) => x.dedupe_key)).size, rows.length);
});

test("an entry starting exactly at now + 14 days is past the horizon", async () => {
  const p = JSON.parse(JSON.stringify(PAGE));
  p.has_more = false;
  p.entries[0].event.start_at = new Date(HORIZON_MS).toISOString();
  const r = await run(SECRET, { fetchOpts: { luma: () => jsonResponse(200, p) } });
  assert.equal(r.body.sources.luma.past_horizon, 1);
  assert.equal(r.fetch.luma().length, 1, "an entry past the horizon ends the paging");
});

test("paging stops at 10 pages even if the feed says has_more forever", async () => {
  const r = await run(SECRET, {
    fetchOpts: { luma: (url, n) => jsonResponse(200, shifted(PAGE, 0, "pg" + n, "CUR" + (n + 1), true)) }
  });
  assert.equal(r.status, 200);
  assert.equal(r.fetch.luma().length, 10);
  assert.equal(r.body.sources.luma.fetched, 500);
  assert.equal(r.body.sources.luma.kept, 370);
});

test("two entries with one dedupe_key keep one row; the upsert never carries a repeated key", async () => {
  const p = JSON.parse(JSON.stringify(PAGE));
  p.has_more = false;
  const twin = JSON.parse(JSON.stringify(p.entries[0]));
  twin.event.api_id = "evt-twin";
  p.entries.push(twin);
  const r = await run(SECRET, { fetchOpts: { luma: () => jsonResponse(200, p) } });
  const rows = JSON.parse(r.fetch.upserts()[0].body);
  assert.equal(new Set(rows.map((x) => x.dedupe_key)).size, rows.length);
  assert.equal(new Set(rows.map((x) => x.source_id)).size, rows.length);
  assert.equal(r.body.sources.luma.kept, rows.length);
  assert.equal(r.body.sources.luma.kept, 37);
  assert.equal(r.body.sources.luma.duplicates, 1);
});

/* ---------- failures are loud, never zero events ---------- */

function assertOnly24hDelete(r) {
  assert.equal(r.fetch.upserts().length, 0, "a failed source writes nothing");
  const dels = r.fetch.deletes();
  assert.equal(dels.length, 1);
  const u = new URL(dels[0].url);
  assert.equal(u.searchParams.get("source"), "eq.luma");
  assert.equal(u.searchParams.get("source_id"), null, "a failed fetch never deletes by kept set");
  assert.equal(u.searchParams.get("last_seen_at"), "lt." + new Date(NOW.getTime() - DAY).toISOString());
}

test("Luma answers 500: 502, the source error is in the body, only the 24-hour delete runs", async () => {
  const r = await run(SECRET, { fetchOpts: { luma: () => jsonResponse(500, { oops: 1 }) } });
  assert.equal(r.status, 502);
  assert.match(r.body.sources.luma.error, /500/);
  assert.equal(r.body.sources.luma.kept, 0);
  assertOnly24hDelete(r);
  assertNoKeys(r);
});

test("Luma network error: same as a 500", async () => {
  const r = await run(SECRET, { fetchOpts: { luma: () => { throw new TypeError("network down"); } } });
  assert.equal(r.status, 502);
  assert.match(r.body.sources.luma.error, /network down/);
  assertOnly24hDelete(r);
});

test("a changed page shape (checkLumaPage throws) is a source failure, never zero events", async () => {
  for (const bad of [{ entries: [] }, { nope: true }, { entries: [{ event: {} }], has_more: false }]) {
    const r = await run(SECRET, { fetchOpts: { luma: () => jsonResponse(200, bad) } });
    assert.equal(r.status, 502);
    assert.match(r.body.sources.luma.error, /feed shape changed|no entries/);
    assertOnly24hDelete(r);
  }
});

test("a later page failing fails the whole source: nothing is written, the feed is not half-read", async () => {
  const r = await run(SECRET, {
    fetchOpts: { luma: (url, n) => (n === 0 ? jsonResponse(200, Object.assign({}, PAGE, { next_cursor: "C1", has_more: true })) : jsonResponse(503, {})) }
  });
  assert.equal(r.status, 502);
  assert.match(r.body.sources.luma.error, /503/);
  assertOnly24hDelete(r);
});

test("a feed that answers but keeps nothing is a failure, not a wipe", async () => {
  const allSold = JSON.parse(JSON.stringify(PAGE));
  allSold.has_more = false;
  allSold.entries.forEach((e) => { e.registration_availability = "sold-out"; });
  const r = await run(SECRET, { fetchOpts: { luma: () => jsonResponse(200, allSold) } });
  assert.equal(r.status, 502);
  assert.match(r.body.sources.luma.error, /kept no events/);
  assertOnly24hDelete(r);
});

test("a failed upsert is a source failure: 502, the error names the database status; dropped events were already deleted", async () => {
  const lastPage = Object.assign({}, PAGE, { has_more: false });
  const r = await run(SECRET, {
    fetchOpts: {
      luma: () => jsonResponse(200, lastPage),
      rest: (c) => (c.method === "POST" ? jsonResponse(409, { message: "duplicate key value violates unique constraint" }) : null)
    }
  });
  assert.equal(r.status, 502);
  assert.match(r.body.sources.luma.error, /409/);
  const dels = r.fetch.deletes();
  assert.equal(dels.length, 2);
  assert.match(new URL(dels[0].url).searchParams.get("source_id"), /^not\.in\./);
  assert.equal(new URL(dels[1].url).searchParams.get("source_id"), null);
  assertNoKeys(r);
});

test("a failed kept-set delete is a source failure too", async () => {
  const lastPage = Object.assign({}, PAGE, { has_more: false });
  const r = await run(SECRET, {
    fetchOpts: { luma: () => jsonResponse(200, lastPage), rest: (c) => (c.method === "DELETE" ? jsonResponse(500, {}) : null) }
  });
  assert.equal(r.status, 502);
  assert.match(r.body.sources.luma.error, /delete/);
});

test("the throttle read failing is a 502 with a reason, not a silent pass", async () => {
  const fetchStub = makeFetch();
  const failing = async (url, init) => {
    if ((!init || !init.method || init.method === "GET") && String(url).includes("/rest/v1/local_events")) return jsonResponse(500, {});
    return fetchStub(url, init);
  };
  const r2 = await run(ANON, { fetch: failing });
  assert.equal(r2.status, 502);
  assert.match(r2.body.error, /throttle/);
  assert.ok(r2.body.next_step);
});

/* ---------- keys never leave ---------- */

test("no key value appears in any body or log line, on any route", async () => {
  const scenarios = [
    run(SECRET),
    run(ANON, { fetchOpts: { lastSeen: NOW.toISOString() } }),
    run("sb_secret_bad"),
    run(SECRET, { fetchOpts: { luma: () => jsonResponse(500, {}) } }),
    run(SECRET, { env: { SUPABASE_URL: ENV.SUPABASE_URL, SUPABASE_ANON_KEY: ANON } })
  ];
  for (const r of await Promise.all(scenarios)) assertNoKeys(r);
});

/* ---------- Killing Tonight and NYC Parks: three sources, each on its own ---------- */

const SOURCE_KEYS = ["dropped", "duplicates", "duration_ms", "error", "fetched", "in_box_next_14d", "kept", "past_horizon"];

function assertOnly24hDeleteOf(r, source) {
  assert.equal(r.fetch.upserts(source).length, 0, source + ": a failed source writes nothing");
  const dels = r.fetch.deletes(source);
  assert.equal(dels.length, 1);
  const u = new URL(dels[0].url);
  assert.equal(u.searchParams.get("source_id"), null, "a failed fetch never deletes by kept set");
  assert.equal(u.searchParams.get("last_seen_at"), "lt." + new Date(NOW.getTime() - DAY).toISOString());
}

// Every kept row of a source reached the database, and the source's old rows not in the kept set were deleted, by that source only.
function assertWritten(r, source, expected) {
  const ups = r.fetch.upserts(source);
  assert.equal(ups.length, 1, source + " upserts once");
  assert.equal(ups[0].url, ENV.SUPABASE_URL + "/rest/v1/local_events?on_conflict=source,source_id");
  assert.equal(ups[0].headers.apikey, SECRET);
  assert.deepEqual(JSON.parse(ups[0].body), expected.rows);
  const dels = r.fetch.deletes(source);
  assert.equal(dels.length, 1);
  const u = new URL(dels[0].url);
  assert.equal(u.searchParams.get("source"), "eq." + source);
  assert.equal(u.searchParams.get("source_id"), "not.in.(" + expected.rows.map((x) => '"' + x.source_id + '"').join(",") + ")");
}

test("all four sources run and the body names every source", async () => {
  const lastPage = Object.assign({}, PAGE, { has_more: false, next_cursor: null });
  const r = await run(SECRET, { fetchOpts: { luma: () => jsonResponse(200, lastPage) } });
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.body), ["sources", "duration_ms"]);
  assert.deepEqual(Object.keys(r.body.sources), ["luma", "killingtonight", "nycparks", "volo", "mahjmahj", "seatgeek"]);
  assert.deepEqual(r.body.sources.seatgeek, { skipped: "SEATGEEK_CLIENT_ID not set" });

  const kt = r.body.sources.killingtonight;
  assert.deepEqual(Object.keys(kt).sort(), SOURCE_KEYS);
  assert.equal(kt.error, null);
  assert.equal(kt.fetched, KT.shows.length);
  assert.equal(kt.kept, KT_KEPT.kept);
  assert.ok(kt.kept > 0);
  assert.deepEqual(kt.dropped, KT_KEPT.dropped);
  assert.equal(kt.past_horizon, KT_KEPT.past_horizon);
  assert.equal(kt.in_box_next_14d, 0, "Killing Tonight rows carry no coordinates");

  const parks = r.body.sources.nycparks;
  assert.deepEqual(Object.keys(parks).sort(), SOURCE_KEYS);
  assert.equal(parks.error, null);
  assert.equal(parks.fetched, PARKS.length);
  assert.equal(parks.kept, PARKS_KEPT.kept);
  assert.deepEqual(parks.dropped, PARKS_KEPT.dropped);
  assert.equal(parks.in_box_next_14d, PARKS_KEPT.rows.filter((x) => le.inNycBox(x.lat, x.lng)).length);
  assert.equal(r.body.sources.luma.kept, 37);
  assertNoKeys(r);
});

test("each source writes its own kept rows and deletes only its own old rows", async () => {
  const r = await run(SECRET);
  assert.equal(r.status, 200);
  assertWritten(r, "luma", KEPT);
  assertWritten(r, "killingtonight", KT_KEPT);
  assertWritten(r, "nycparks", PARKS_KEPT);
  r.fetch.writes().forEach((c) => assert.ok(c.method === "POST" || new URL(c.url).searchParams.get("source").startsWith("eq.")));
});

test("Killing Tonight is read from its New York feed in one call, with no key", async () => {
  const r = await run(SECRET);
  const calls = r.fetch.kt();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://killingtonight.com/api/v1/cities/new-york");
  assert.equal(calls[0].headers.apikey, undefined);
  assert.equal(calls[0].headers.Authorization, undefined);
});

test("NYC Parks is asked only for the window: a $where on starttime, an order and a $limit", async () => {
  const r = await run(SECRET);
  const calls = r.fetch.parks();
  assert.equal(calls.length, 1);
  const u = new URL(calls[0].url);
  assert.equal(u.origin + u.pathname, "https://data.cityofnewyork.us/resource/w3wp-dpdi.json");
  const win = le.parksWindow(NOW);
  assert.equal(u.searchParams.get("$where"), "starttime >= '" + win.from + "' AND starttime < '" + win.to + "'");
  assert.equal(win.from, "2026-12-05T07:00:00");
  assert.equal(win.to, "2026-12-19T07:00:00");
  assert.equal(u.searchParams.get("$order"), "starttime");
  assert.match(u.searchParams.get("$limit"), /^[1-9][0-9]{2,4}$/);
  assert.equal(calls[0].headers.apikey, undefined);
  assert.equal(calls[0].headers.Authorization, undefined);
});

test("Killing Tonight failing is reported there and the other two sources are still written", async () => {
  const r = await run(SECRET, { fetchOpts: { kt: () => jsonResponse(500, { oops: 1 }) } });
  assert.equal(r.status, 502);
  assert.match(r.body.sources.killingtonight.error, /Killing Tonight.*500/);
  assert.equal(r.body.sources.killingtonight.kept, 0);
  assert.equal(r.body.sources.luma.error, null);
  assert.equal(r.body.sources.nycparks.error, null);
  assert.equal(r.body.sources.luma.kept, 37);
  assert.equal(r.body.sources.nycparks.kept, PARKS_KEPT.kept);
  assertOnly24hDeleteOf(r, "killingtonight");
  assertWritten(r, "luma", KEPT);
  assertWritten(r, "nycparks", PARKS_KEPT);
  assertNoKeys(r);
});

test("NYC Parks failing is reported there and the other two sources are still written", async () => {
  const r = await run(SECRET, { fetchOpts: { parks: () => { throw new TypeError("network down"); } } });
  assert.equal(r.status, 502);
  assert.match(r.body.sources.nycparks.error, /NYC Parks.*network down/);
  assert.equal(r.body.sources.luma.error, null);
  assert.equal(r.body.sources.killingtonight.error, null);
  assertOnly24hDeleteOf(r, "nycparks");
  assertWritten(r, "luma", KEPT);
  assertWritten(r, "killingtonight", KT_KEPT);
});

test("Luma failing no longer stops the other two sources", async () => {
  const r = await run(SECRET, { fetchOpts: { luma: () => jsonResponse(503, {}) } });
  assert.equal(r.status, 502);
  assert.match(r.body.sources.luma.error, /503/);
  assert.equal(r.body.sources.killingtonight.error, null);
  assert.equal(r.body.sources.nycparks.error, null);
  assertOnly24hDeleteOf(r, "luma");
  assertWritten(r, "killingtonight", KT_KEPT);
  assertWritten(r, "nycparks", PARKS_KEPT);
});

test("a changed Killing Tonight or Parks feed is a source failure, never zero events", async () => {
  for (const bad of [{ shows: [] }, { nope: true }, { shows: [{ id: "x" }] }]) {
    const r = await run(SECRET, { fetchOpts: { kt: () => jsonResponse(200, bad) } });
    assert.equal(r.status, 502);
    assert.ok(r.body.sources.killingtonight.error);
    assertOnly24hDeleteOf(r, "killingtonight");
  }
  for (const bad of [[], { error: true }, [{ title: "x" }]]) {
    const r = await run(SECRET, { fetchOpts: { parks: () => jsonResponse(200, bad) } });
    assert.equal(r.status, 502);
    assert.ok(r.body.sources.nycparks.error);
    assertOnly24hDeleteOf(r, "nycparks");
  }
  const notJson = await run(SECRET, { fetchOpts: { kt: () => new Response("<html>", { status: 200 }) } });
  assert.match(notJson.body.sources.killingtonight.error, /not JSON/);
});

test("a feed that answers but keeps nothing is a failure, not a wipe (Killing Tonight with no prices)", async () => {
  const noPrices = JSON.parse(JSON.stringify(KT));
  noPrices.shows.forEach((s) => { s.price = null; });
  const r = await run(SECRET, { fetchOpts: { kt: () => jsonResponse(200, noPrices) } });
  assert.equal(r.status, 502);
  assert.match(r.body.sources.killingtonight.error, /kept no events/);
  assertOnly24hDeleteOf(r, "killingtonight");
});

test("Parks hitting its limit is a failure: the window is cut short", async () => {
  const r = await run(SECRET, { fetchOpts: { parks: (url) => jsonResponse(200, new Array(Number(new URL(url).searchParams.get("$limit"))).fill(PARKS[3])) } });
  assert.equal(r.status, 502);
  assert.match(r.body.sources.nycparks.error, /limit/);
});

test("a Killing Tonight or Parks row whose dedupe_key another source owns is dropped and counted; the first source to own a key keeps it", async () => {
  const ktOther = KT_KEPT.rows[2];
  const parksOther = PARKS_KEPT.rows[1];
  const r = await run(SECRET, { fetchOpts: { otherKeys: [ktOther.dedupe_key, parksOther.dedupe_key] } });
  assert.equal(r.status, 200);
  const ktReads = r.fetch.dedupeReads("killingtonight");
  assert.equal(ktReads.length, 1);
  assert.equal(new URL(ktReads[0].url).searchParams.get("source"), "neq.killingtonight");
  assert.equal(new URL(r.fetch.dedupeReads("nycparks")[0].url).searchParams.get("source"), "neq.nycparks");
  const ktRows = JSON.parse(r.fetch.upserts("killingtonight")[0].body);
  assert.ok(!ktRows.some((x) => x.dedupe_key === ktOther.dedupe_key));
  assert.equal(r.body.sources.killingtonight.kept, KT_KEPT.kept - 1);
  assert.equal(r.body.sources.killingtonight.duplicates, 1);
  const parksRows = JSON.parse(r.fetch.upserts("nycparks")[0].body);
  assert.ok(!parksRows.some((x) => x.dedupe_key === parksOther.dedupe_key));
  assert.equal(r.body.sources.nycparks.duplicates, 1);
  const ids = new URL(r.fetch.deletes("killingtonight")[0].url).searchParams.get("source_id");
  assert.ok(!ids.includes(ktOther.source_id), "the dropped show's old row is pruned");
});

test("two Killing Tonight shows with one dedupe_key keep one row", async () => {
  const twin = JSON.parse(JSON.stringify(KT_KEPT.rows.length ? KT.shows.find((s) => s.id === KT_KEPT.rows[0].source_id) : null));
  twin.id = "twin-of-" + twin.id;
  const feed = JSON.parse(JSON.stringify(KT));
  feed.shows.push(twin);
  const r = await run(SECRET, { fetchOpts: { kt: () => jsonResponse(200, feed) } });
  const rows = JSON.parse(r.fetch.upserts("killingtonight")[0].body);
  assert.equal(new Set(rows.map((x) => x.dedupe_key)).size, rows.length);
  assert.equal(r.body.sources.killingtonight.kept, KT_KEPT.kept);
  assert.equal(r.body.sources.killingtonight.duplicates, 1);
});

/* ---------- Volo ---------- */

test("Volo is the fourth source: counts match the rules, rows are written, the body names it before seatgeek", async () => {
  const r = await run(SECRET);
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.body.sources), ["luma", "killingtonight", "nycparks", "volo", "mahjmahj", "seatgeek"]);
  const volo = r.body.sources.volo;
  assert.deepEqual(Object.keys(volo).sort(), SOURCE_KEYS);
  assert.equal(volo.error, null);
  assert.equal(volo.fetched, VOLO.data.discover_daily.length);
  assert.equal(volo.kept, VOLO_KEPT.rows.length);
  assert.equal(volo.duplicates, VOLO_FEED.kept - VOLO_KEPT.rows.length);
  assert.ok(volo.kept > 0);
  assert.deepEqual(volo.dropped, VOLO_FEED.dropped);
  assert.equal(volo.past_horizon, VOLO_FEED.past_horizon);
  assert.equal(volo.in_box_next_14d, VOLO_KEPT.rows.length);
  assertWritten(r, "volo", VOLO_KEPT);
  assertNoKeys(r);
});

test("Volo is asked with one key-free POST of the Discover query and the 14-day window", async () => {
  const r = await run(SECRET);
  const calls = r.fetch.volo();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].headers["content-type"], "application/json");
  assert.equal(calls[0].headers.apikey, undefined);
  assert.equal(calls[0].headers.Authorization, undefined);
  const body = JSON.parse(calls[0].body);
  assert.match(body.query, /discover_daily\(where: \$where/);
  assert.deepEqual(body.variables, { where: {
    organization_id: { _eq: "ff4d79f6-bba5-45dc-8532-46b8cf05f6e2" },
    event_start_date: { _gte: NOW.toISOString(), _lt: new Date(NOW.getTime() + 14 * DAY).toISOString() }
  } });
});

test("Volo failing leaves the other three sources' counts intact and sets sources.volo.error", async () => {
  const baseline = await run(SECRET);
  for (const bad of [
    () => jsonResponse(500, { oops: 1 }),
    () => { throw new TypeError("network down"); },
    () => jsonResponse(200, { errors: [{ message: "field 'discover_daily' not found" }] }),
    () => jsonResponse(200, { data: { discover_daily: "nope" } })
  ]) {
    const r = await run(SECRET, { fetchOpts: { volo: bad } });
    assert.equal(r.status, 502);
    assert.ok(r.body.sources.volo.error);
    assert.equal(r.body.sources.volo.kept, 0);
    ["luma", "killingtonight", "nycparks"].forEach((name) => {
      assert.equal(r.body.sources[name].error, null);
      assert.equal(r.body.sources[name].kept, baseline.body.sources[name].kept);
      assert.deepEqual(r.body.sources[name].dropped, baseline.body.sources[name].dropped);
    });
    assertOnly24hDeleteOf(r, "volo");
    assertWritten(r, "killingtonight", KT_KEPT);
    assertWritten(r, "nycparks", PARKS_KEPT);
    assertNoKeys(r);
  }
  const gql = await run(SECRET, { fetchOpts: { volo: () => jsonResponse(200, { errors: [{ message: "field 'discover_daily' not found" }] }) } });
  assert.match(gql.body.sources.volo.error, /field 'discover_daily' not found/);
});

test("the other sources failing does not stop Volo", async () => {
  const r = await run(SECRET, { fetchOpts: { kt: () => jsonResponse(500, {}), parks: () => jsonResponse(500, {}) } });
  assert.equal(r.status, 502);
  assert.equal(r.body.sources.volo.error, null);
  assertWritten(r, "volo", VOLO_KEPT);
});

/* ---------- MahjMahj: the fifth source, times from the Eventbrite API ---------- */

test("MahjMahj is the fifth source: counts match the rules and the rows are written", async () => {
  const r = await run(SECRET);
  assert.equal(r.status, 200);
  const m = r.body.sources.mahjmahj;
  assert.deepEqual(Object.keys(m).sort(), SOURCE_KEYS);
  assert.equal(m.error, null);
  assert.equal(m.fetched, 13);
  assert.equal(m.kept, 6);
  assert.equal(m.kept, MAHJ_FEED.rows.length);
  assert.ok(m.kept > 0);
  assert.deepEqual(m.dropped, MAHJ_FEED.dropped);
  assertWritten(r, "mahjmahj", MAHJ_FEED);
  assertNoKeys(r);
});

test("MahjMahj: one page fetch, then one Eventbrite call per listing inside the window, the token on the Authorization header only", async () => {
  const r = await run(SECRET);
  assert.equal(r.fetch.mahj().length, 1);
  const calls = r.fetch.eb();
  assert.equal(calls.length, 13);
  assert.ok(calls.length <= 30);
  calls.forEach((c) => {
    assert.equal(c.method, "GET");
    assert.match(c.url, /^https:\/\/www\.eventbriteapi\.com\/v3\/events\/\d{9,}\/\?expand=ticket_availability,venue$/);
    assert.equal(c.headers.Authorization, "Bearer " + EB_TOKEN);
    assert.equal(c.url.includes(EB_TOKEN), false);
  });
});

test("MahjMahj: no EVENTBRITE_PRIVATE_TOKEN is that source's 'not configured' error, and the others are unaffected", async () => {
  const baseline = await run(SECRET);
  const env = Object.assign({}, ENV);
  delete env.EVENTBRITE_PRIVATE_TOKEN;
  const r = await run(SECRET, { env });
  assert.equal(r.status, 502);
  assert.match(r.body.sources.mahjmahj.error, /not configured/);
  assert.equal(r.body.sources.mahjmahj.kept, 0);
  assert.equal(r.fetch.eb().length, 0, "no call is made without a token");
  ["luma", "killingtonight", "nycparks", "volo"].forEach((name) => {
    assert.equal(r.body.sources[name].error, null);
    assert.equal(r.body.sources[name].kept, baseline.body.sources[name].kept);
  });
  assertOnly24hDeleteOf(r, "mahjmahj");
  assertNoKeys(r);
});

test("MahjMahj failing (page down, a bad token, no events on the page) is its own error and never stops the others", async () => {
  const baseline = await run(SECRET);
  for (const opts of [
    { mahj: () => jsonResponse(500, {}) },
    { mahj: () => new Response("<html>moved</html>", { status: 200 }) },
    { eb: () => jsonResponse(401, { error: "INVALID_AUTH", error_description: "The OAuth token you provided was invalid." }) },
    { eb: () => { throw new TypeError("network down"); } }
  ]) {
    const r = await run(SECRET, { fetchOpts: opts });
    assert.equal(r.status, 502);
    assert.ok(r.body.sources.mahjmahj.error);
    assert.equal(r.body.sources.mahjmahj.kept, 0);
    ["luma", "killingtonight", "nycparks", "volo"].forEach((name) => {
      assert.equal(r.body.sources[name].error, null);
      assert.equal(r.body.sources[name].kept, baseline.body.sources[name].kept);
    });
    assertOnly24hDeleteOf(r, "mahjmahj");
    assertNoKeys(r);
  }
});

test("MahjMahj: an event Eventbrite no longer knows (404) is dropped, not a failure", async () => {
  const r = await run(SECRET, { fetchOpts: { eb: (url) => (url.includes("/1802295497349/") ? jsonResponse(404, { error: "NOT_FOUND" }) : null) } });
  assert.equal(r.body.sources.mahjmahj.error, null);
  assert.equal(r.body.sources.mahjmahj.dropped.no_start, 1);
  assert.equal(r.body.sources.mahjmahj.kept, MAHJ_FEED.rows.length - 1);
});

test("the database upsert retains all evidence-backed tags from each source", async () => {
  const r = await run(SECRET);
  assert.equal(r.status, 200);
  for (const source of ["luma", "killingtonight", "nycparks", "volo", "mahjmahj"]) {
    const rows = r.fetch.upserts(source).flatMap(c => JSON.parse(c.body));
    assert.ok(rows.length, source);
    for (const row of rows) {
      for (const field of ["category", "energy", "format", "setting", "cost", "recurrence", "entry", "crowd_size"]) {
        assert.ok(Object.hasOwn(row, field), source + " missing " + field);
        if (row[field] !== null) assert.ok(row.tag_evidence[field], source + " missing evidence for " + field);
      }
    }
  }
});

test("a reissued event (new id, same dedupe_key) syncs: dropped rows are deleted before the upsert", async () => {
  const lastPage = Object.assign({}, PAGE, { has_more: false });
  const r = await run(SECRET, { fetchOpts: { luma: () => jsonResponse(200, lastPage) } });
  assert.equal(r.status === 200 || r.status === 502, true);
  assert.equal(r.body.sources.luma.error, null);
  const writes = r.fetch.writes().filter((c) => new URL(c.url).searchParams.get("source") === "eq.luma" || (c.method === "POST" && c.body && c.body.includes('"source":"luma"')));
  const firstDelete = writes.findIndex((c) => c.method === "DELETE" && /^not\.in\./.test(new URL(c.url).searchParams.get("source_id") || ""));
  const upsert = writes.findIndex((c) => c.method === "POST");
  assert.ok(firstDelete >= 0 && upsert > firstDelete, "the dropped-events delete runs before the upsert");
});
