/* local-events-checks.test.js: the offline half of the live check on the
   local_events table (tests/live/local-events-checks.js + .sql). The live
   half needs the hosted database and a scheduled run, so it is run by the
   controller. Everything decided here is a pure function on small objects:
   which run counts, and whether the filter, dedupe and coverage checks pass.
   The query runner and the file writer are injected, so nothing is written. */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const checks = require("./live/local-events-checks.js");
const fixture = require("./fixtures/dedupe-titles.json");

const DEPLOYED = "2026-12-04T23:29:00.000Z";
const MIN = 60 * 1000;
const at = (iso, plusMs) => new Date(Date.parse(iso) + plusMs).toISOString();

function run(start, over) {
  return Object.assign(
    { start_time: start, status: "succeeded", response_created: at(start, 5000), response_status: 200 },
    over || {}
  );
}

/* ---------- pickCountedRun ---------- */

test("pickCountedRun takes the latest succeeded run with a matched 200 after the deploy", () => {
  const a = run("2026-12-05T00:00:00.000Z");
  const b = run("2026-12-05T01:00:00.000Z");
  assert.equal(checks.pickCountedRun([a, b], DEPLOYED), b);
  assert.equal(checks.pickCountedRun([b, a], DEPLOYED), b, "order of the input does not matter");
});

test("pickCountedRun skips a 429, it does not fail on it", () => {
  const good = run("2026-12-05T00:00:00.000Z");
  const limited = run("2026-12-05T01:00:00.000Z", { response_status: 429 });
  assert.equal(checks.pickCountedRun([good, limited], DEPLOYED), good);
});

test("pickCountedRun skips a run that failed", () => {
  const good = run("2026-12-05T00:00:00.000Z");
  const failed = run("2026-12-05T01:00:00.000Z", { status: "failed" });
  assert.equal(checks.pickCountedRun([good, failed], DEPLOYED), good);
});

test("a run before the deploy does not count", () => {
  const before = run("2026-12-04T23:00:00.000Z");
  assert.equal(checks.pickCountedRun([before], DEPLOYED), null);
  const exactly = run(DEPLOYED);
  assert.equal(checks.pickCountedRun([exactly], DEPLOYED), null, "must start after, not at, the deploy");
});

test("a response more than 3 minutes later does not match", () => {
  const late = run("2026-12-05T01:00:00.000Z", { response_created: at("2026-12-05T01:00:00.000Z", 3 * MIN + 1) });
  assert.equal(checks.pickCountedRun([late], DEPLOYED), null);
  const edge = run("2026-12-05T01:00:00.000Z", { response_created: at("2026-12-05T01:00:00.000Z", 3 * MIN) });
  assert.equal(checks.pickCountedRun([edge], DEPLOYED), edge, "exactly 3 minutes still matches");
});

test("a response before the run started does not match, and a run with no response does not count", () => {
  const early = run("2026-12-05T01:00:00.000Z", { response_created: at("2026-12-05T01:00:00.000Z", -1000) });
  const none = run("2026-12-05T02:00:00.000Z", { response_created: null, response_status: null });
  assert.equal(checks.pickCountedRun([early, none], DEPLOYED), null);
});

/* ---------- evalFilter ---------- */

test("evalFilter passes on zero violations and fails with the examples otherwise", () => {
  assert.equal(checks.evalFilter({ violations: 0, examples: [] }).pass, true);
  const bad = checks.evalFilter({ violations: 2, examples: ["luma:a", "luma:b"] });
  assert.equal(bad.pass, false);
  assert.match(bad.reasons.join(" "), /2 rows/);
  assert.match(bad.reasons.join(" "), /luma:a/);
});

/* ---------- evalDedupe ---------- */

const goodFixtureRows = fixture.cases.map((c, i) => ({ idx: i, normalised: c.normalised, floored: c.floored }));
const cleanDedupe = { rows: 65, duplicate_groups: 0, sources: ["luma"] };

test("evalDedupe passes when the SQL reproduces every fixture case and nothing is duplicated", () => {
  const r = checks.evalDedupe(goodFixtureRows, fixture.cases, cleanDedupe);
  assert.equal(r.pass, true);
  assert.deepEqual(r.sources, ["luma"]);
});

test("a fixture mismatch fails dedupe, and the reason names the case", () => {
  const wrong = goodFixtureRows.map((r) => Object.assign({}, r));
  wrong[1].normalised = "哥大相声社专场演出 not your father s";
  const r = checks.evalDedupe(wrong, fixture.cases, cleanDedupe);
  assert.equal(r.pass, false);
  assert.match(r.reasons.join(" "), /fixture case 1/);
});

test("a missing fixture row fails dedupe", () => {
  const r = checks.evalDedupe(goodFixtureRows.slice(0, 4), fixture.cases, cleanDedupe);
  assert.equal(r.pass, false);
});

test("duplicate groups fail dedupe", () => {
  const r = checks.evalDedupe(goodFixtureRows, fixture.cases, { rows: 65, duplicate_groups: 3, sources: ["luma"] });
  assert.equal(r.pass, false);
  assert.match(r.reasons.join(" "), /3 groups/);
});

/* ---------- evalCoverage ---------- */

const RUN = run("2026-12-05T01:00:00.000Z");
const goodCoverage = {
  rows_in_window: 30,
  job_active: true,
  job_schedule: "0 * * * *",
  max_last_seen_at: at(RUN.start_time, 20000)
};

test("evalCoverage passes at 30 rows with the job active and a fresh write", () => {
  assert.equal(checks.evalCoverage(goodCoverage, RUN).pass, true);
});

test("29 rows fail coverage", () => {
  const r = checks.evalCoverage(Object.assign({}, goodCoverage, { rows_in_window: 29 }), RUN);
  assert.equal(r.pass, false);
  assert.match(r.reasons.join(" "), /29/);
});

test("a last_seen_at earlier than the run start fails coverage", () => {
  const r = checks.evalCoverage(Object.assign({}, goodCoverage, { max_last_seen_at: at(RUN.start_time, -1000) }), RUN);
  assert.equal(r.pass, false);
  assert.match(r.reasons.join(" "), /last_seen_at/);
});

test("an inactive job, a different schedule, a null last_seen_at or no counted run fail coverage", () => {
  assert.equal(checks.evalCoverage(Object.assign({}, goodCoverage, { job_active: false }), RUN).pass, false);
  assert.equal(checks.evalCoverage(Object.assign({}, goodCoverage, { job_schedule: "*/5 * * * *" }), RUN).pass, false);
  assert.equal(checks.evalCoverage(Object.assign({}, goodCoverage, { max_last_seen_at: null }), RUN).pass, false);
  assert.equal(checks.evalCoverage(goodCoverage, null).pass, false);
});

/* ---------- the SQL file ---------- */

const SQL_FILE = path.join(__dirname, "live", "local-events-checks.sql");

test("the SQL file has every named section and nothing that writes", () => {
  const text = fs.readFileSync(SQL_FILE, "utf8");
  const sections = checks.loadSections(text);
  ["filter", "dedupe_fixture", "dedupe", "runs", "coverage"].forEach((name) => {
    assert.ok(sections[name] && sections[name].trim(), "section " + name);
  });
  const code = text.split("\n").map((l) => l.replace(/--.*$/, "")).join("\n");
  assert.doesNotMatch(code, /\b(insert|update|delete|drop|alter|create|truncate|grant|revoke)\b/i, "read-only: select statements only");
});

test("fixtureValues builds a values list with quotes escaped, and the section gets it", () => {
  const values = checks.fixtureValues(fixture.cases);
  assert.match(values, /^\(0, '/);
  assert.ok(values.includes("father''s"), "an apostrophe is doubled");
  const sections = checks.loadSections(fs.readFileSync(SQL_FILE, "utf8"));
  const sql = checks.buildSql(sections, fixture.cases);
  assert.ok(sql.dedupe_fixture.includes(values));
  assert.doesNotMatch(sql.dedupe_fixture, /\{\{/);
});

test("parseQueryOutput reads the CLI's JSON and refuses anything else", () => {
  assert.deepEqual(checks.parseQueryOutput(JSON.stringify({ boundary: "x", rows: [{ a: 1 }], warning: "w" })), [{ a: 1 }]);
  assert.throws(() => checks.parseQueryOutput("not json"), /not JSON/);
  assert.throws(() => checks.parseQueryOutput(JSON.stringify({ rows: "no" })), /rows/);
});

test("parseDeployedAt reads updated_at as epoch milliseconds or ISO, for the right function", () => {
  const ms = Date.parse(DEPLOYED);
  const list = [{ slug: "other", updated_at: 1 }, { slug: "sync-local-events", updated_at: ms }];
  assert.equal(checks.parseDeployedAt(JSON.stringify(list)), DEPLOYED);
  assert.equal(checks.parseDeployedAt(JSON.stringify([{ name: "sync-local-events", updated_at: DEPLOYED }])), DEPLOYED);
  assert.throws(() => checks.parseDeployedAt(JSON.stringify([{ slug: "other", updated_at: ms }])), /sync-local-events/);
});

/* ---------- the whole run, with the query runner and writer injected ---------- */

const DEPLOY_JSON = JSON.stringify([{ slug: "sync-local-events", updated_at: Date.parse(DEPLOYED) }]);
const NOW = "2026-12-05T01:10:00.000Z";

function fakeRunSql(over) {
  const o = over || {};
  const answers = {
    filter: [{ violations: 0, examples: [] }],
    dedupe_fixture: goodFixtureRows,
    dedupe: [{ rows: 65, duplicate_groups: 0, sources: ["luma"] }],
    runs: [run("2026-12-05T00:00:00.000Z"), RUN],
    coverage: [goodCoverage]
  };
  return (name) => (o[name] !== undefined ? o[name] : answers[name]);
}

function execute(over) {
  const written = {};
  const log = [];
  const result = checks.runChecks({
    sections: checks.loadSections(fs.readFileSync(SQL_FILE, "utf8")),
    cases: fixture.cases,
    runSql: (name) => fakeRunSql(over)(name),
    deployedJson: DEPLOY_JSON,
    now: NOW,
    outDir: "/dev/null/acceptance-evidence",
    writeFile: (file, body) => { written[path.basename(file)] = body; },
    log: (line) => log.push(line)
  });
  return { result, written, log };
}

test("all three pass: three files with the exact first lines, and exit 0", () => {
  const { result, written } = execute();
  assert.equal(result.exitCode, 0);
  assert.deepEqual(Object.keys(written).sort(), ["coverage.txt", "dedupe.txt", "filter.txt"]);
  assert.equal(written["filter.txt"].split("\n")[0], "local_events filter: violations=0");
  assert.equal(written["dedupe.txt"].split("\n")[0], "local_events dedupe: duplicates=0");
  assert.equal(written["coverage.txt"].split("\n")[0], "local_events coverage: PASS");
  assert.match(written["dedupe.txt"], /1 source \(luma\); SeatGeek not live/);
  Object.values(written).forEach((body) => {
    assert.ok(body.includes(RUN.start_time), "the counted run's start time");
    assert.ok(body.includes("200"), "its response status");
    assert.ok(body.includes(NOW), "the query time");
  });
});

test("a failing check writes no file for itself, prints the reason, and exits 1", () => {
  const { result, written, log } = execute({ coverage: [Object.assign({}, goodCoverage, { rows_in_window: 29 })] });
  assert.equal(result.exitCode, 1);
  assert.equal(written["coverage.txt"], undefined);
  assert.ok(written["filter.txt"] && written["dedupe.txt"], "the checks that passed still write");
  assert.match(log.join("\n"), /coverage: FAIL/);
  assert.match(log.join("\n"), /29/);
});

test("no counted run: nothing is written, because no scheduled run wrote this data", () => {
  const { result, written, log } = execute({ runs: [run("2026-12-05T00:00:00.000Z", { response_status: 429 })] });
  assert.equal(result.exitCode, 1);
  assert.deepEqual(written, {});
  assert.match(log.join("\n"), /no counted run/i);
});

test("a filter violation writes no filter.txt and exits 1", () => {
  const { result, written } = execute({ filter: [{ violations: 1, examples: ["luma:x"] }] });
  assert.equal(result.exitCode, 1);
  assert.equal(written["filter.txt"], undefined);
});

/* ---------- boundary shapes and freshness ---------- */

test("counts and jsonb arriving as strings still evaluate (the hosted CLI's types are unverified)", () => {
  assert.equal(checks.evalFilter({ rows_checked: "65", violations: "0", examples: "[]" }).pass, true);
  const bad = checks.evalFilter({ rows_checked: "65", violations: "2", examples: "[\"luma:a\"]" });
  assert.equal(bad.pass, false);
  assert.match(bad.reasons.join(" "), /luma:a/);
  const d = checks.evalDedupe(goodFixtureRows, fixture.cases, { rows: "65", duplicate_groups: "0", sources: "[\"luma\"]" });
  assert.equal(d.pass, true);
  assert.deepEqual(d.sources, ["luma"]);
  assert.equal(checks.evalCoverage(Object.assign({}, goodCoverage, { rows_in_window: "31", job_active: "t" }), RUN).pass, true);
  assert.equal(checks.evalCoverage(Object.assign({}, goodCoverage, { rows_in_window: null }), RUN).pass, false);
});

test("stale data: no file is written when the table was not written after the counted run started", () => {
  const stale = Object.assign({}, goodCoverage, { max_last_seen_at: at(RUN.start_time, -1000) });
  const { result, written, log } = execute({ coverage: [stale] });
  assert.equal(result.exitCode, 1);
  assert.deepEqual(written, {});
  assert.match(log.join("\n"), /not written after the counted run/);
});
