/* ny-date.test.js: supabase/functions/nova/ny-date.js gives Date New York
   local time in a process that runs in UTC, as the Supabase Edge runtime
   does (its time zone cannot be changed from inside). Every check runs
   child processes, so the shim never touches this one:
     ny     TZ=America/New_York, no shim: the answer the sheet was built for
     shim   TZ=UTC, with the shim: what the nova function runs
     utc    TZ=UTC, no shim: proves the comparisons can fail
   The parity gate builds the sample user Rick's fact sheet in each. */

process.env.TZ = "America/New_York";   // the snap below is made the way the app makes it, in New York

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { sampleUser } = require("./contract/sample-user.js");

const ROOT = path.join(__dirname, "..");
const SHIM = path.join(ROOT, "supabase", "functions", "nova", "ny-date.js");
const NOW_ISO = "2026-12-05T15:00:00-05:00";

/* Runs `body` (the text of a function taking the parsed input) in a child
   process and returns what it returns, as JSON. */
function run(mode, body, input) {
  const tz = mode === "ny" ? "America/New_York" : "UTC";
  const prelude = [
    "global.window = global;",
    mode === "shim" ? "require(" + JSON.stringify(SHIM) + ");" : "",
    "const ROOT = " + JSON.stringify(ROOT) + ";",
    "const input = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));",
    "const out = (" + body + ")(input);",
    "process.stdout.write(JSON.stringify(out));"
  ].join("\n");
  const text = execFileSync(process.execPath, ["-e", prelude], {
    input: JSON.stringify(input === undefined ? null : input),
    env: { ...process.env, TZ: tz },
    encoding: "utf8"
  });
  return JSON.parse(text);
}

const LOCAL = `function (instants) {
  return instants.map(function (iso) {
    var d = new Date(iso);
    return [d.getFullYear(), d.getMonth(), d.getDate(), d.getDay(), d.getHours(), d.getMinutes(),
      d.getSeconds(), d.getMilliseconds(), d.getTimezoneOffset()].map(function (v) { return v !== v ? "NaN" : v; });
  });
}`;

const INSTANTS = [
  "2026-01-15T12:34:56.789Z",   // winter
  "2026-07-04T23:59:59.999Z",   // summer, the evening before in New York
  "2026-03-08T06:59:59.999Z",   // spring change day: 1:59:59.999 EST
  "2026-03-08T07:00:00.000Z",   //   3:00 EDT
  "2026-11-01T05:30:00.000Z",   // autumn change day: 1:30 EDT
  "2026-11-01T06:30:00.000Z",   //   1:30 EST, the hour that happens twice
  "2026-12-06T05:00:00.000Z",   // a New York midnight
  "2026-12-06T04:59:59.999Z",   //   and the millisecond before it
  "2027-01-01T04:59:00.000Z",   // still Dec 31 in New York
  "2028-02-29T12:00:00.000Z",   // leap day
  "1969-12-31T23:59:59.500Z",   // before the epoch
  "not a date"                  // invalid: every getter is NaN, nothing throws
];

test("local getters: under UTC with the shim they equal New York's own, across both DST changes and a midnight", () => {
  const ny = run("ny", LOCAL, INSTANTS);
  assert.deepEqual(run("shim", LOCAL, INSTANTS), ny);
  assert.notDeepEqual(run("utc", LOCAL, INSTANTS), ny, "the comparison must be able to fail");
});

const BUILD = `function (cases) {
  return cases.map(function (a) { var t = new (Function.prototype.bind.apply(Date, [null].concat(a)))().getTime(); return t !== t ? "NaN" : t; });
}`;

const PARTS = [
  [2026, 11, 5, 19, 0],          // Sat Dec 5, 7:00 PM
  [2026, 11, 5],                 // midnight
  [2026, 0],                     // year and month only
  [2026, 11, 31 + 5],            // day overflow, as schedule.js's getDate() + i makes it
  [2026, 0, 0],                  // day 0 is the last day of the month before
  [2026, 13, 1],                 // month overflow
  [2026, 2, 8, 2, 30],           // inside the hour skipped in spring
  [2026, 2, 8, 0, 0],            // midnight on the spring change day
  [2026, 10, 1, 1, 30],          // inside the hour that happens twice in autumn
  [2026, 10, 1],                 // midnight on the autumn change day
  [2026, 5, 1, 12, 30, 15, 250], // seconds and milliseconds
  [2026, 0, 1, -1],              // a negative hour
  [99, 0, 1],                    // a two-digit year means 1999
  [2026, NaN, 1]                 // invalid
];

test("new Date(y, m, d, h, mi, ...) is New York local time: Dec 5 2026 7 PM is 2026-12-06T00:00Z, and every case matches New York's own", () => {
  const ny = run("ny", BUILD, PARTS);
  assert.deepEqual(run("shim", BUILD, PARTS), ny);
  assert.equal(new Date(run("shim", BUILD, [[2026, 11, 5, 19, 0]])[0]).toISOString(), "2026-12-06T00:00:00.000Z");
  assert.notDeepEqual(run("utc", BUILD, PARTS), ny, "the comparison must be able to fail");
});

const ABSOLUTE = `function () {
  var d = new Date("2026-12-05T15:00:00-05:00");
  var real = new Date(1796500000123);
  return {
    zoned: d.getTime(), iso: d.toISOString(), json: JSON.stringify({ at: d }),
    fromMs: new Date(0).toISOString(), fromDate: new Date(d).getTime(), copy: new Date(real).toISOString(),
    utc: Date.UTC(2026, 11, 5, 19), parse: Date.parse("2026-12-06T00:00:00Z"), parseZoned: Date.parse("2026-12-05T19:00:00-05:00"),
    dateOnly: new Date("2026-12-05").getTime(),
    utcGetters: [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCDay(), d.getUTCHours(), d.getUTCMinutes()],
    isDate: d instanceof Date, isObject: d instanceof Object, tag: Object.prototype.toString.call(d),
    asFunction: typeof Date(), length: Date.length, nowIsNumber: typeof Date.now(),
    nowClose: Math.abs(new Date().getTime() - Date.now()) < 1000,
    invalid: String(new Date("nope").getTime()), arithmetic: new Date(10) - new Date(4)
  };
}`;

test("absolute behaviour is unchanged: instants, ISO text, Date.UTC, Date.parse of zoned text, instanceof, Date.now", () => {
  assert.deepEqual(run("shim", ABSOLUTE), run("utc", ABSOLUTE));
});

test("the local setters, which the shim does not cover, throw instead of quietly using UTC", () => {
  const body = `function () {
    return ["setDate", "setFullYear", "setHours", "setMilliseconds", "setMinutes", "setMonth", "setSeconds"].map(function (name) {
      try { new Date(0)[name](1); return name + ": no error"; } catch (e) { return name + ": " + (/ny-date/.test(e.message) ? "ny-date error" : e.message); }
    });
  }`;
  run("shim", body).forEach((line) => assert.match(line, /: ny-date error$/));
  run("utc", body).forEach((line) => assert.match(line, /: no error$/));
});

/* ---------- the parity gate ---------- */

const SHEET = `function (input) {
  var factSheet = require(ROOT + "/js/fact-sheet.js");
  var sheet = factSheet.build({
    snap: input.snap, groups: require(ROOT + "/data/groups.js"), population: require(ROOT + "/data/population.js"),
    localEvents: input.localEvents, now: new Date(input.now), lastSeenAt: input.lastSeenAt
  });
  return { text: sheet.text, kinds: sheet.kinds, counts: sheet.counts };
}`;

/* One snap, made once here in New York time and handed to every child as
   JSON, which is how the nova function receives it from the database. */
const SNAP = JSON.parse(JSON.stringify(sampleUser("rick", new Date(NOW_ISO))));

const CASES = {
  "Rick, no local events, never refreshed": { snap: SNAP, localEvents: [], now: NOW_ISO, lastSeenAt: null },
  "Rick, with local events refreshed 26 hours earlier": {
    snap: SNAP, now: NOW_ISO, lastSeenAt: "2026-12-04T18:00:00+00:00",
    localEvents: [
      { source: "seatgeek", source_id: "777", title: "Comedy night", starts_at: "2026-12-06T01:00:00+00:00", ends_at: null,
        venue: "A club", url: "https://seatgeek.com/777", is_free: false, min_price_cents: 1850 },
      { source: "luma", source_id: "evt-soon", title: "Rooftop board games", starts_at: "2026-12-06T23:00:00+00:00",
        ends_at: "2026-12-07T02:00:00+00:00", venue: "Somewhere in Brooklyn", url: "https://lu.ma/soon", is_free: true, min_price_cents: 0 },
      { source: "luma", source_id: "evt-midnight", title: "Late set", starts_at: "2026-12-07T05:00:00+00:00",
        ends_at: null, venue: "A bar", url: "https://lu.ma/late", is_free: true, min_price_cents: 0 }
    ]
  }
};

for (const [name, input] of Object.entries(CASES)) {
  test("parity gate (" + name + "): the sheet built under UTC with the shim is byte-identical to the one built in New York", () => {
    const ny = run("ny", SHEET, input);
    assert.ok(ny.counts.past > 0 && ny.counts.signedUp === 1 && ny.counts.suggested > 0, "the sheet is not empty: " + JSON.stringify(ny.counts));
    const shim = run("shim", SHEET, input);
    assert.equal(shim.text, ny.text);
    assert.equal(JSON.stringify(shim.kinds), JSON.stringify(ny.kinds));
    assert.equal(JSON.stringify(shim.counts), JSON.stringify(ny.counts));
    assert.notEqual(JSON.stringify(run("utc", SHEET, input)), JSON.stringify(ny), "without the shim the sheet must differ, or this gate proves nothing");
  });
}
