/* sync-schedule.test.js: the hourly schedule for the sync-local-events Edge
   Function (supabase/migrations/20261205000100_sync_schedule.sql). There is no
   local Postgres, so this is a static check of the SQL text. The live check
   (one active cron.job, schedule 0 * * * *) is made by the controller after
   the migration is applied. */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const FILE = path.join(__dirname, "..", "supabase", "migrations", "20261205000100_sync_schedule.sql");

function sql() {
  assert.ok(fs.existsSync(FILE), "migration file exists: " + FILE);
  return fs.readFileSync(FILE, "utf8");
}

// The statements only, with "--" comments removed.
function code() {
  return sql().split("\n").map((l) => l.replace(/--.*$/, "")).join("\n");
}

test("the migration file exists", () => {
  sql();
});

test("it enables pg_cron and pg_net", () => {
  const c = code();
  assert.match(c, /create extension if not exists pg_cron/i);
  assert.match(c, /create extension if not exists pg_net/i);
});

test("it schedules sync-local-events every hour", () => {
  assert.match(code(), /cron\.schedule\(\s*'sync-local-events'\s*,\s*'0 \* \* \* \*'/);
});

test("the job posts with a 120 second timeout", () => {
  const c = code();
  assert.match(c, /net\.http_post\(/);
  assert.match(c, /timeout_milliseconds\s*:=\s*120000/);
});

test("the url is project_url from Vault plus the function path", () => {
  assert.match(
    code(),
    /url\s*:=\s*\(\s*select decrypted_secret from vault\.decrypted_secrets where name = 'project_url'\s*\)\s*\|\|\s*'\/functions\/v1\/sync-local-events'/
  );
});

test("the apikey header is publishable_key from Vault", () => {
  assert.match(
    code(),
    /'apikey'\s*,\s*\(\s*select decrypted_secret from vault\.decrypted_secrets where name = 'publishable_key'\s*\)/
  );
});

test("the body is empty json and the content type is json", () => {
  const c = code();
  assert.match(c, /body\s*:=\s*'\{\}'::jsonb/);
  assert.match(c, /'Content-Type'\s*,\s*'application\/json'/);
});

test("the file holds no key value, no service role, no secret creation", () => {
  const all = sql();
  assert.doesNotMatch(all, /eyJ/);
  assert.doesNotMatch(all, /sb_publishable_/);
  assert.doesNotMatch(all, /sb_secret_/);
  assert.doesNotMatch(all, /service_role/);
  assert.doesNotMatch(all, /vault\.create_secret/);
});

test("re-running is safe: same job name replaces the job, documented in a comment", () => {
  const all = sql();
  assert.match(all, /same name/i);
  assert.match(all, /supabase\.com\/docs\/guides\/cron\/quickstart/);
});
