/* local-events-checks.js: the live check on the local_events table after a
   scheduled run (task SCH-19). Node only, run by the controller:

     node tests/live/local-events-checks.js            run the checks, write the evidence
     node tests/live/local-events-checks.js --print-sql  print the SQL it would send, no network

   It shells out to `supabase db query --linked -f` (one section of
   local-events-checks.sql at a time) and `supabase functions list`; the CLI
   is already signed in, so no key is needed here. The decisions are pure
   functions, exported and tested offline in tests/local-events-checks.test.js.
   A check that fails writes no file, prints why, and the exit code is 1. */

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const FUNCTION_NAME = "sync-local-events";
const PROJECT_REF = "hacfsxaobktuzmfqaulm";
const SQL_FILE = path.join(__dirname, "local-events-checks.sql");
const FIXTURE_FILE = path.join(__dirname, "..", "fixtures", "dedupe-titles.json");
const OUT_DIR = "/Users/danieleghdami/NovaCaelum_Obs/AgentSecretBase/workspace/schoolwork/Coding-with-GPT-Final/nova-harness/build/acceptance-evidence";
const SECTION_NAMES = ["filter", "dedupe_fixture", "dedupe", "runs", "coverage"];
const MATCH_WINDOW_MS = 3 * 60 * 1000;
const MIN_ROWS_IN_WINDOW = 30;
const JOB_SCHEDULE = "0 * * * *";

/* ---------- The SQL file ---------- */

// { name: sql } from the "-- @section name" marker lines.
function loadSections(text) {
  const sections = {};
  let name = null;
  String(text).split("\n").forEach((line) => {
    const m = /^--\s*@section\s+(\w+)\s*$/.exec(line);
    if (m) { name = m[1]; sections[name] = ""; return; }
    if (name) sections[name] += line + "\n";
  });
  return sections;
}

const sqlString = (s) => "'" + String(s).replace(/'/g, "''") + "'";

// (0, 'title', 'start'::timestamptz), (1, ...): one row per fixture case.
function fixtureValues(cases) {
  return cases.map((c, i) => "(" + i + ", " + sqlString(c.title) + ", " + sqlString(c.start) + "::timestamptz)").join(",\n  ");
}

function buildSql(sections, cases) {
  const out = {};
  SECTION_NAMES.forEach((name) => {
    if (!sections[name] || !sections[name].trim()) throw new Error("local-events-checks.sql has no section: " + name);
    out[name] = sections[name].split("{{FIXTURE_VALUES}}").join(fixtureValues(cases));
  });
  return out;
}

/* ---------- Reading the CLI ---------- */

// `supabase db query --linked` prints { boundary, rows, warning }.
function parseQueryOutput(stdout) {
  let parsed;
  try { parsed = JSON.parse(stdout); } catch (e) { throw new Error("supabase db query output is not JSON: " + String(stdout).slice(0, 200)); }
  if (!parsed || !Array.isArray(parsed.rows)) throw new Error("supabase db query output has no rows array");
  return parsed.rows;
}

const toMs = (t) => (typeof t === "number" ? t : Date.parse(t));

// The sync function's last deploy as ISO, from `supabase functions list -o json`.
function parseDeployedAt(stdout) {
  let list;
  try { list = JSON.parse(stdout); } catch (e) { throw new Error("supabase functions list output is not JSON: " + String(stdout).slice(0, 200)); }
  if (list && !Array.isArray(list) && Array.isArray(list.functions)) list = list.functions;
  const fn = (Array.isArray(list) ? list : []).find((f) => f && (f.slug === FUNCTION_NAME || f.name === FUNCTION_NAME));
  if (!fn) throw new Error("supabase functions list has no " + FUNCTION_NAME);
  const ms = toMs(fn.updated_at);
  if (isNaN(ms)) throw new Error(FUNCTION_NAME + " has no readable updated_at: " + fn.updated_at);
  return new Date(ms).toISOString();
}

/* ---------- Which run counts ---------- */

// A run's response matches when it was created 0 to 3 minutes after the start.
function responseMatches(run) {
  if (!run.response_created) return false;
  const gap = Date.parse(run.response_created) - Date.parse(run.start_time);
  return gap >= 0 && gap <= MATCH_WINDOW_MS;
}

// The latest run that succeeded, has a matched 200, and started after the
// deploy. A 429 or a failed run is skipped, not failed. null when none.
function pickCountedRun(runs, deployedAt) {
  const after = toMs(deployedAt);
  const ok = (runs || []).filter((r) =>
    r.status === "succeeded" && responseMatches(r) && Number(r.response_status) === 200 && Date.parse(r.start_time) > after);
  ok.sort((a, b) => Date.parse(b.start_time) - Date.parse(a.start_time));
  return ok[0] || null;
}

/* ---------- The three verdicts: { pass, reasons, ... } ---------- */

// The CLI's types for counts and jsonb are not verified against the hosted
// project, so count fields may arrive as numeric strings and jsonb as text.
// A count that is not a number is NaN, which fails every comparison below.
const asCount = (v) => (v === null || v === undefined || v === "" ? NaN : Number(v));
const asList = (v) => {
  if (typeof v === "string") { try { v = JSON.parse(v); } catch (e) { return []; } }
  return Array.isArray(v) ? v : [];
};
const asBool = (v) => v === true || v === "t" || v === "true";

function evalFilter(res) {
  const violations = asCount(res.violations);
  const reasons = [];
  if (violations !== 0) reasons.push(violations + " rows break the keep rule, e.g. " + asList(res.examples).join(", "));
  return { pass: reasons.length === 0, reasons: reasons, rows: asCount(res.rows_checked), violations: violations };
}

function evalDedupe(fixtureRows, cases, res) {
  const reasons = [];
  cases.forEach((c, i) => {
    const got = (fixtureRows || []).find((r) => Number(r.idx) === i);
    if (!got) { reasons.push("fixture case " + i + ": the SQL returned no row"); return; }
    if (got.normalised !== c.normalised) reasons.push("fixture case " + i + ": normalised is '" + got.normalised + "', expected '" + c.normalised + "'");
    if (got.floored !== c.floored) reasons.push("fixture case " + i + ": floored is '" + got.floored + "', expected '" + c.floored + "'");
  });
  const duplicates = asCount(res.duplicate_groups);
  if (duplicates !== 0) reasons.push(duplicates + " groups hold the same event more than once");
  const sources = asList(res.sources);
  if (sources.length === 0) reasons.push("the table has no rows, so no source contributed");
  return { pass: reasons.length === 0, reasons: reasons, rows: asCount(res.rows), duplicates: duplicates, sources: sources, fixtureCases: cases.length };
}

function evalCoverage(res, counted) {
  const reasons = [];
  const inWindow = asCount(res.rows_in_window);
  if (!(inWindow >= MIN_ROWS_IN_WINDOW)) reasons.push("only " + inWindow + " New York rows start in the next 14 days, need " + MIN_ROWS_IN_WINDOW);
  if (!asBool(res.job_active)) reasons.push("the cron job is not active (active=" + res.job_active + ")");
  if (res.job_schedule !== JOB_SCHEDULE) reasons.push("the cron schedule is '" + res.job_schedule + "', expected '" + JOB_SCHEDULE + "'");
  if (!counted) reasons.push("no counted run");
  else if (!res.max_last_seen_at || !(Date.parse(res.max_last_seen_at) > Date.parse(counted.start_time))) {
    reasons.push("max(last_seen_at) " + res.max_last_seen_at + " is not later than the counted run's start " + counted.start_time);
  }
  return { pass: reasons.length === 0, reasons: reasons, rowsInWindow: inWindow, maxLastSeenAt: res.max_last_seen_at };
}

/* ---------- Evidence files ---------- */

function runLines(counted, now) {
  return [
    "counted run: started " + counted.start_time + ", response status " + counted.response_status,
    "query time: " + now
  ];
}

function sourcesLine(sources) {
  if (sources.length === 1 && sources[0] === "luma") return "1 source (luma); SeatGeek not live";
  return sources.length + " sources (" + sources.join(", ") + ")";
}

const BODIES = {
  filter: (v, c, now) => ["local_events filter: violations=0", "rows checked: " + v.rows].concat(runLines(c, now)),
  dedupe: (v, c, now) => [
    "local_events dedupe: duplicates=0",
    sourcesLine(v.sources),
    "rows checked: " + v.rows,
    "fixture: " + v.fixtureCases + " of " + v.fixtureCases + " cases match the rules file"
  ].concat(runLines(c, now)),
  coverage: (v, c, now) => [
    "local_events coverage: PASS",
    "New York rows starting in the next 14 days: " + v.rowsInWindow + " (need " + MIN_ROWS_IN_WINDOW + ")",
    "cron job sync-local-events: active, " + JOB_SCHEDULE,
    "max(last_seen_at): " + v.maxLastSeenAt
  ].concat(runLines(c, now))
};

/* ---------- The whole run, with the query runner and writer injected ---------- */

function runChecks(deps) {
  const log = deps.log || function () {};
  const sql = buildSql(deps.sections, deps.cases);
  const deployedAt = parseDeployedAt(deps.deployedJson);
  const data = {};
  SECTION_NAMES.forEach((name) => { data[name] = deps.runSql(name, sql[name]); });

  const counted = pickCountedRun(data.runs, deployedAt);
  log("sync function deployed " + deployedAt + "; counted run: " + (counted ? counted.start_time + " (response " + counted.response_status + ")" : "none"));

  const verdicts = {
    filter: evalFilter(data.filter[0]),
    dedupe: evalDedupe(data.dedupe_fixture, deps.cases, data.dedupe[0]),
    coverage: evalCoverage(data.coverage[0], counted)
  };
  // Every file says the data came from a scheduled run, so every file needs
  // a counted run and a write after its start (max last_seen_at).
  const coverageRow = data.coverage[0];
  const wrote = counted && coverageRow.max_last_seen_at && Date.parse(coverageRow.max_last_seen_at) > Date.parse(counted.start_time);
  const gate = !counted
    ? "no counted run: no scheduled run with a matched 200 after the deploy, so this data is not shown to come from one"
    : (wrote ? null : "the table was not written after the counted run started (max last_seen_at " + coverageRow.max_last_seen_at + "), so this data is not shown to come from it");
  if (gate) {
    Object.keys(verdicts).forEach((k) => {
      verdicts[k].pass = false;
      if (k !== "coverage") verdicts[k].reasons.unshift(gate);
    });
  }

  const written = [];
  Object.keys(verdicts).forEach((name) => {
    const v = verdicts[name];
    if (v.pass) {
      const file = path.join(deps.outDir, name + ".txt");
      deps.writeFile(file, BODIES[name](v, counted, deps.now).join("\n") + "\n");
      written.push(file);
      log("local_events " + name + ": PASS (wrote " + file + ")");
    } else {
      log("local_events " + name + ": FAIL: " + v.reasons.join("; ") + " " + JSON.stringify(Object.assign({}, v, { reasons: undefined })));
    }
  });
  return { exitCode: Object.keys(verdicts).every((k) => verdicts[k].pass) ? 0 : 1, written: written, verdicts: verdicts };
}

/* ---------- The command line ---------- */

function sh(args) {
  return execFileSync("supabase", args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
}

function main(argv) {
  const sections = loadSections(fs.readFileSync(SQL_FILE, "utf8"));
  const cases = JSON.parse(fs.readFileSync(FIXTURE_FILE, "utf8")).cases;
  if (argv.includes("--print-sql")) {
    const sql = buildSql(sections, cases);
    SECTION_NAMES.forEach((name) => { console.log("-- @section " + name + "\n" + sql[name]); });
    return 0;
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "local-events-checks-"));
  try {
    const result = runChecks({
      sections: sections,
      cases: cases,
      deployedJson: sh(["functions", "list", "--project-ref", PROJECT_REF, "-o", "json"]),
      runSql: (name, sql) => {
        const file = path.join(tmp, name + ".sql");
        fs.writeFileSync(file, sql);
        return parseQueryOutput(sh(["db", "query", "--linked", "-f", file]));
      },
      now: new Date().toISOString(),
      outDir: OUT_DIR,
      writeFile: (file, body) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, body); },
      log: (line) => console.log(line)
    });
    return result.exitCode;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = {
  loadSections, fixtureValues, buildSql, parseQueryOutput, parseDeployedAt,
  pickCountedRun, evalFilter, evalDedupe, evalCoverage, runChecks
};

if (require.main === module) {
  try { process.exitCode = main(process.argv.slice(2)); }
  catch (e) { console.error("local_events checks failed to run: " + e.message); process.exitCode = 1; }
}
