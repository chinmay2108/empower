/* whole-path.live.test.js: LIVE proof that the real agent page, signed in as
   New York test user A, answers through the deployed nova function.

   It signs in as A (tests/live/session.js), puts A's real session and A's
   real saved records where js/cloud.js and js/store.js keep them, opens
   pages/agent.html and sends "What's on this week?". It passes only if:
   - the page sent POST /functions/v1/nova (the network log) and got 200;
   - no agent.fallback was logged, so the stand-in did not answer;
   - thinking and reply text were drawn, and the reply finished;
   - an event card was drawn for A's next committed session, the one
     Empower.logic.nextCommitment gives over A's data;
   - no write reached the database (see "Writes" below).
   First it checks the three preconditions of the four-kinds test: at least
   one upcoming local_events row, all four kinds on A's fact sheet, and no
   title in two kinds.

   Only after every check passes does it write
   $NOVA_EVIDENCE_DIR/whole-path.txt, starting "WHOLE-PATH PASS harness=edge",
   then a few count lines (no ids beyond card ids, no tokens, emails or reply
   text).

   Run it from the Mac, never in CI (tests/live/ is outside both CI globs):
     NOVA_EVIDENCE_DIR=<dir> ~/.claude/bin/mcp-run.sh 6160ec7f-725f-443e-9924-b51601464e97 SB_KEY -- node --test tests/live/whole-path.live.test.js
   With NOVA_EVIDENCE_DIR or SB_KEY missing it fails at its start, naming
   what is missing; it never runs live and then skips the write.

   Reads: A's records and local_events with A's own token and the publishable
   key, with the nova function's own queries (handler.js), and A's fact sheet
   built in America/New_York, as the function builds it.

   Writes: none. A signed-in page posts every Empower.log event to
   activity_log, and a store save to records. A script added before the page
   loads answers any non-GET request to /rest/v1/ itself, and the test fails
   if one still reaches the network.

   This file also holds the live helpers event-kinds.live.test.js uses. Its
   own tests register only when node runs this file itself (node --test runs
   each file in its own process), so requiring it runs none of them. */

process.env.TZ = "America/New_York";

const fs = require("node:fs");
const path = require("node:path");
const { describe, it, test } = require("node:test");
const assert = require("node:assert/strict");
const { signIn, asStoredSession, supabaseUrl, publishableKey } = require("./session.js");
const { pageUrl, openWith } = require("../browser/helpers.js");
const sync = require("../../js/sync.js");
const logic = require("../../js/logic.js");
const factSheet = require("../../js/fact-sheet.js");
const novaHandler = require("../../supabase/functions/nova/handler.js");
const GROUPS = require("../../data/groups.js");
const POPULATION = require("../../data/population.js");

const KEY_ID = "6160ec7f-725f-443e-9924-b51601464e97";
const WHOLE_PATH_QUESTION = "What's on this week?";
const KINDS = ["past", "suggested", "signedUp", "local"];
const LABEL = { past: "past events", suggested: "suggested this week", signedUp: "signed up", local: "other local events" };
const LOCAL_COLUMNS = "source,source_id,title,starts_at,ends_at,venue,url,is_free,min_price_cents,last_seen_at"; // handler.js
const PAGE = 1000;              // rows per database API request, as handler.js reads
const MAX_PAGES = 10;
const SYNC_MS = 30000;          // the page's first sync as A
const REPLY_MS = 120000;        // one reply; the deployed function takes about 30 to 60 s
const FINISHED = ["agent.reply_done", "agent.error", "agent.stopped"];

const novaUrl = () => supabaseUrl() + "/functions/v1/nova";

/* ---------- Setup: fail at the start, never after the live run ---------- */

function runHint(file) {
  return "Run it as: NOVA_EVIDENCE_DIR=<dir> ~/.claude/bin/mcp-run.sh " + KEY_ID + " SB_KEY -- node --test tests/live/" + file;
}

/* What is missing before a live run: [] or one line per problem, with the next step. */
function setupProblems(env, file) {
  const out = [];
  const dir = env.NOVA_EVIDENCE_DIR;
  if (!dir) out.push("NOVA_EVIDENCE_DIR is not set, so there is nowhere to write the evidence line. " + runHint(file));
  else {
    let ok = false;
    try { ok = fs.statSync(dir).isDirectory(); fs.accessSync(dir, fs.constants.W_OK); } catch (err) { ok = false; }
    if (!ok) out.push("NOVA_EVIDENCE_DIR is not a writable directory: " + dir + ". Create it (mkdir -p), then run again.");
  }
  if (!env.SB_KEY) out.push("SB_KEY is not set, so user A cannot sign in. " + runHint(file));
  return out;
}

function requireSetup(file) {
  const problems = setupProblems(process.env, file);
  if (problems.length) assert.fail(file + " cannot run live:\n- " + problems.join("\n- "));
  return process.env.NOVA_EVIDENCE_DIR;
}

/* ---------- Reads, with the user's own token ---------- */

async function readAll(session, table, query) {
  let rows = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const url = supabaseUrl() + "/rest/v1/" + table + "?" + query + "&limit=" + PAGE + "&offset=" + page * PAGE;
    const res = await fetch(url, { headers: { apikey: publishableKey(), Authorization: "Bearer " + session.accessToken } });
    const list = res.ok ? await res.json().catch(() => null) : null;
    if (!Array.isArray(list)) throw new Error("reading " + table + " as user A failed: HTTP " + res.status + ". Check the session and the table's read policy.");
    rows = rows.concat(list);
    if (list.length < PAGE) return rows;
  }
  throw new Error("reading " + table + ": more than " + PAGE * MAX_PAGES + " rows.");
}

/* What the nova function reads for A: the eight kinds, and every kept local event. */
async function readForSheet(session) {
  const [rows, local] = await Promise.all([
    readAll(session, "records", "select=kind,id,body&user_id=eq." + encodeURIComponent(session.userId) +
      "&kind=in.(" + novaHandler.KINDS.join(",") + ")&order=seq.asc"),
    readAll(session, "local_events", "select=" + LOCAL_COLUMNS + "&order=source.asc,source_id.asc")
  ]);
  return { rows, local };
}

/* What the page's own sync reads (js/cloud.js pull), as the store keeps it. */
async function pageData(session) {
  return sync.fromRows(await readAll(session, "records", "select=kind,id,body&order=seq.asc"));
}

function newestSeen(local) {
  let best = null;
  local.forEach((r) => { if (r.last_seen_at && (best === null || Date.parse(r.last_seen_at) > Date.parse(best))) best = r.last_seen_at; });
  return best;
}

/* A's fact sheet at `now`, built as handler.js builds it. */
function sheetAt(user, now) {
  return factSheet.build({ snap: sync.fromRows(user.rows), groups: GROUPS, population: POPULATION,
    localEvents: user.local, now, lastSeenAt: newestSeen(user.local) });
}

/* ---------- Pure checks ---------- */

/* A title as the tests compare it: case, quote marks, dashes and spacing folded. */
function fold(s) {
  return String(s == null ? "" : s).normalize("NFKC")
    .replace(/[‘’‛′]/g, "'").replace(/[“”‟″]/g, '"').replace(/[‐-―]/g, "-")
    .replace(/\s+/g, " ").trim().toLowerCase();
}

function upcomingLocalProblem(localRows, now) {
  const upcoming = localRows.filter((r) => Date.parse(r.starts_at) > now.getTime()).length;
  return upcoming ? null : "local_events holds no upcoming row (" + localRows.length + " rows read). Run the local events sync, then run again.";
}

function missingKindsProblem(kinds) {
  const empty = KINDS.filter((k) => !(kinds[k] || []).length);
  return empty.length ? "user A's fact sheet has no " + empty.map((k) => LABEL[k]).join(", no ") +
    ". Re-run scripts/seed_test_users.js (and the local events sync for other local events), then run again." : null;
}

/* One title in two kinds would not identify its kind. Within one kind it is fine. */
function sharedTitlesProblem(kinds) {
  const where = new Map();
  KINDS.forEach((k) => (kinds[k] || []).forEach((item) => {
    const key = fold(item.title);
    if (!where.has(key)) where.set(key, { title: item.title, kinds: [] });
    if (where.get(key).kinds.indexOf(k) === -1) where.get(key).kinds.push(k);
  }));
  const shared = Array.from(where.values()).filter((t) => t.kinds.length > 1);
  return shared.length ? "a title is in more than one kind, so it cannot identify its kind: " +
    shared.map((t) => '"' + t.title + '" (' + t.kinds.map((k) => LABEL[k]).join(", ") + ")").join("; ") +
    ". Re-run scripts/seed_test_users.js so user A's groups avoid it, then run again." : null;
}

/* The three preconditions of the four-kinds test: [] or one line each. */
function preconditionProblems(sheet, localRows, now) {
  return [upcomingLocalProblem(localRows, now), missingKindsProblem(sheet.kinds), sharedTitlesProblem(sheet.kinds)].filter(Boolean);
}

/* A card link the page drew, back to the card: { kind, commitmentId } or { kind, personId }, or null. */
function cardFromLink(kind, href) {
  const id = new URL(String(href || ""), "http://page/").searchParams.get(kind === "event" ? "c" : "id");
  if (!id || (kind !== "event" && kind !== "friend")) return null;
  return kind === "event" ? { kind, commitmentId: id } : { kind, personId: id };
}

/* Did the deployed harness answer, in full? [] or one line per problem. */
function harnessProblems(reply) {
  const out = [];
  if (!reply.novaPosts) out.push("no POST to /functions/v1/nova in the network log");
  else if (reply.novaStatus !== 200) out.push("the nova function answered HTTP " + reply.novaStatus);
  if (reply.logs.indexOf("agent.fallback") !== -1) out.push("agent.fallback was logged: the stand-in answered, not the harness");
  if (reply.error || reply.logs.indexOf("agent.error") !== -1) out.push("the page showed an error: " + (reply.error || "agent.error"));
  if (reply.timedOut || reply.logs.indexOf("agent.reply_done") === -1) out.push("the reply did not finish (no agent.reply_done within " + REPLY_MS / 1000 + " s)");
  if (!reply.thinking.trim()) out.push("no thinking was drawn");
  if (!reply.text.trim()) out.push("no reply text was drawn");
  return out;
}

function wholePathProblems(reply, nextId) {
  const out = harnessProblems(reply);
  const cards = reply.cards.filter((c) => c.kind === "event").map((c) => c.commitmentId);
  if (!nextId) out.push("user A has no next committed session (Empower.logic.nextCommitment is null). Re-run scripts/seed_test_users.js.");
  else if (cards.indexOf(nextId) === -1) out.push("no event card for A's next committed session " + nextId + " (event cards drawn: " + (cards.join(", ") || "none") + ")");
  return out;
}

/* Requests that would have changed a table and still reached the network. */
function writeProblems(requests) {
  return requests.filter((r) => /\/rest\/v1\//.test(r.url) && ["GET", "HEAD", "OPTIONS"].indexOf(r.method) === -1)
    .map((r) => "a write reached the network: " + r.method + " " + new URL(r.url).pathname);
}

/* The evidence file's text, or a throw: it is never made while a problem stands. */
function evidenceText(headline, problems, lines) {
  if (problems.length) throw new Error("refusing to write evidence: " + problems.length + " problem(s) stand.");
  return [headline].concat(lines).join("\n") + "\n";
}

/* ---------- The browser, as user A ---------- */

/* Runs in the page before any app script: answer writes here, so none reaches a table. */
function guardWrites() {
  const realFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    const url = typeof input === "string" ? input : (input && input.url) || "";
    const method = String((init && init.method) || (input && input.method) || "GET").toUpperCase();
    if (url.indexOf("/rest/v1/") !== -1 && method !== "GET" && method !== "HEAD") return Promise.resolve(new Response(null, { status: 204 }));
    return realFetch(input, init);
  };
}

/* A Chromium page with A's real session and A's real saved data, before the first load. */
async function openAsUser(session, data) {
  const { page, errors, close } = await openWith(Object.assign({}, data, { session: asStoredSession(session) }));
  await page.addInitScript(guardWrites);
  const watch = { logs: [], requests: [], novaStatuses: [], errors };
  page.on("console", (msg) => {
    const text = msg.text();
    if (text.indexOf("[empower] ") === 0) watch.logs.push({ name: text.slice(10).split(" ")[0], text: text.slice(10) });
  });
  page.on("request", (req) => {
    if (req.url().indexOf(supabaseUrl()) === 0) watch.requests.push({ method: req.method(), url: req.url().split("?")[0] });
  });
  page.on("response", (res) => {
    if (res.url().split("?")[0] === novaUrl() && res.request().method() === "POST") watch.novaStatuses.push(res.status());
  });
  return { page, watch, close };
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* Wait for a log entry after `from` that `match` accepts, or throw `what`. */
async function waitForLog(watch, from, match, ms, what) {
  const until = Date.now() + ms;
  for (;;) {
    const hit = watch.logs.slice(from).find(match);
    if (hit) return hit;
    if (Date.now() > until) throw new Error(what);
    await pause(100);
  }
}

/* Open a page and wait until its first sync as A has settled (a sync that
   changed this browser's data reloads the page once, then syncs again). */
async function settle(page, watch, file) {
  const from = watch.logs.length;
  await page.goto(pageUrl(file));
  const hit = await waitForLog(watch, from, (l) => (l.name === "cloud.synced" && /changed: false/.test(l.text)) || l.name === "cloud.sync_failed",
    SYNC_MS, file + ": the page did not finish its sync as user A within " + SYNC_MS / 1000 + " s.");
  if (hit.name === "cloud.sync_failed") {
    const status = /HTTP \d{3}/.exec(hit.text);
    throw new Error(file + ": the page's sync as user A failed" + (status ? " (" + status[0] + ")" : "") + ". Check A's session.");
  }
  const state = await page.evaluate(() => ({ enabled: Empower.cloud.status().enabled, signedIn: Empower.cloud.status().signedIn, online: navigator.onLine }));
  const off = Object.keys(state).filter((k) => !state[k]);
  if (off.length) throw new Error(file + ": the page is not " + off.join(", ") + ", so the harness client would fall back.");
}

/* Send one question on the open agent page and read back what was drawn. */
async function ask(page, watch, question) {
  const from = { logs: watch.logs.length, requests: watch.requests.length, statuses: watch.novaStatuses.length };
  await page.fill("#agent-box", question);
  await page.click("#agent-send");
  let timedOut = false;
  await waitForLog(watch, from.logs, (l) => FINISHED.indexOf(l.name) !== -1, REPLY_MS, "timeout").catch(() => { timedOut = true; });
  const drawn = await page.evaluate(() => {
    const turn = Array.from(document.querySelectorAll('.chat__turn[aria-label="Nova"]')).pop();
    const notice = document.querySelector(".notice--error");
    const textOf = (sel) => (turn && turn.querySelector(sel) ? turn.querySelector(sel).textContent : "");
    return {
      thinking: textOf(".thinking__text"),
      text: textOf('[data-part="reply"]'),
      links: turn ? Array.from(turn.querySelectorAll("a[data-card]")).map((a) => ({ kind: a.getAttribute("data-card"), href: a.getAttribute("href") })) : [],
      error: notice ? notice.querySelector("p").textContent : ""
    };
  });
  return {
    question,
    novaPosts: watch.requests.slice(from.requests).filter((r) => r.method === "POST" && r.url === novaUrl()).length,
    novaStatus: watch.novaStatuses.length > from.statuses ? watch.novaStatuses[from.statuses] : null,
    logs: watch.logs.slice(from.logs).map((l) => l.name),
    thinking: drawn.thinking,
    text: drawn.text,
    cards: drawn.links.map((l) => cardFromLink(l.kind, l.href)).filter(Boolean),
    error: drawn.error,
    timedOut
  };
}

function writeEvidence(dir, file, text) {
  fs.writeFileSync(path.join(dir, file), text);
  console.log("evidence written: " + file);
}

module.exports = {
  KINDS, LABEL, REPLY_MS, setupProblems, requireSetup, readForSheet, pageData, sheetAt, fold, upcomingLocalProblem,
  missingKindsProblem, sharedTitlesProblem, preconditionProblems, cardFromLink, harnessProblems, wholePathProblems, writeProblems,
  evidenceText, openAsUser, settle, ask, writeEvidence, signIn
};

/* ---------- Tests: only when node runs this file itself ---------- */

if (require.main === module) {
  /* A made-up sheet's kinds, shaped as Empower.factSheet.build returns them. */
  const KINDS_FIXTURE = {
    past: [{ id: "c-past-1", title: "Thursday Trivia at Farm.One", groupId: "g01" }, { id: "c-past-2", title: "Thursday Trivia at Farm.One", groupId: "g01" }],
    suggested: [{ id: "g14@2026-12-07", title: "NYPL Monday Chess Club", groupId: "g14" }],
    signedUp: [{ id: "c-next", title: "Sunday Game Night at Squarrel Cafe", groupId: "g02" }],
    local: [{ id: "luma:evt-1", title: "Rooftop board games" }],
    friends: [{ id: "u330", title: "Felix C." }]
  };
  const NOW = new Date("2026-12-05T15:00:00-05:00");
  const GOOD_REPLY = {
    question: WHOLE_PATH_QUESTION, novaPosts: 1, novaStatus: 200, logs: ["agent.sent", "agent.reply_done"],
    thinking: "Read your 2 past events and 1 upcoming event.", text: "Your next session is Sunday Game Night at Squarrel Cafe.",
    cards: [{ kind: "event", commitmentId: "c-next" }], error: "", timedOut: false
  };
  const withReply = (change) => Object.assign({}, GOOD_REPLY, change);

  describe("offline: setup, before any live call", () => {
    it("names both missing variables, each with the next step", () => {
      const p = setupProblems({}, "whole-path.live.test.js");
      assert.equal(p.length, 2);
      assert.match(p[0], /NOVA_EVIDENCE_DIR is not set/);
      assert.match(p[1], /SB_KEY is not set/);
      for (const line of p) assert.match(line, /NOVA_EVIDENCE_DIR=<dir> .*mcp-run\.sh .* SB_KEY -- node --test tests\/live\/whole-path\.live\.test\.js/);
    });
    it("refuses an evidence folder that does not exist", () => {
      const p = setupProblems({ NOVA_EVIDENCE_DIR: path.join(__dirname, "no-such-folder"), SB_KEY: "set" }, "x");
      assert.equal(p.length, 1);
      assert.match(p[0], /not a writable directory/);
    });
    it("passes with a writable folder and a key", () => {
      assert.deepEqual(setupProblems({ NOVA_EVIDENCE_DIR: __dirname, SB_KEY: "set" }, "x"), []);
    });
  });

  describe("offline: the three preconditions", () => {
    it("fold: case, quote marks, dashes and spacing only", () => {
      assert.equal(fold("  Rick’s  “Big”   Night – Live "), "rick's \"big\" night - live");
      assert.notEqual(fold("Trivia Night"), fold("Trivia Nights"));
    });
    it("an upcoming local_events row: fails with none after now, passes with one", () => {
      const past = { starts_at: "2026-12-05T10:00:00-05:00" };
      const soon = { starts_at: "2026-12-06T18:00:00-05:00" };
      assert.match(upcomingLocalProblem([past], NOW), /no upcoming row/);
      assert.match(upcomingLocalProblem([], NOW), /no upcoming row/);
      assert.equal(upcomingLocalProblem([past, soon], NOW), null);
    });
    it("all four kinds: fails naming the empty kind, passes with all four", () => {
      const noLocal = Object.assign({}, KINDS_FIXTURE, { local: [] });
      assert.match(missingKindsProblem(noLocal), /other local events/);
      assert.doesNotMatch(missingKindsProblem(noLocal), /past events|signed up/);
      assert.equal(missingKindsProblem(KINDS_FIXTURE), null);
    });
    it("titles disjoint across kinds: fails on one title in two kinds (folded), passes otherwise", () => {
      const clash = Object.assign({}, KINDS_FIXTURE, { local: [{ id: "luma:x", title: "nypl monday  CHESS club" }] });
      const p = sharedTitlesProblem(clash);
      assert.match(p, /NYPL Monday Chess Club/);
      assert.match(p, /suggested this week/);
      assert.match(p, /other local events/);
      assert.equal(sharedTitlesProblem(KINDS_FIXTURE), null, "the same title twice within one kind is fine");
    });
    it("preconditionProblems lists every failing one", () => {
      const sheet = { kinds: Object.assign({}, KINDS_FIXTURE, { local: [] }) };
      assert.equal(preconditionProblems(sheet, [], NOW).length, 2);
      assert.deepEqual(preconditionProblems({ kinds: KINDS_FIXTURE }, [{ starts_at: "2026-12-06T18:00:00-05:00" }], NOW), []);
    });
  });

  describe("offline: what the page drew, and the whole-path checks", () => {
    it("cardFromLink reads the ids out of the card links", () => {
      assert.deepEqual(cardFromLink("event", "prep.html?c=nova-a-next"), { kind: "event", commitmentId: "nova-a-next" });
      assert.deepEqual(cardFromLink("friend", "person.html?id=u330"), { kind: "friend", personId: "u330" });
      assert.equal(cardFromLink("event", "prep.html"), null);
      assert.equal(cardFromLink("other", "x.html?c=1"), null);
    });
    it("harnessProblems: a full answer from the harness passes", () => {
      assert.deepEqual(harnessProblems(GOOD_REPLY), []);
    });
    it("harnessProblems: each way the harness did not answer fails", () => {
      assert.match(harnessProblems(withReply({ novaPosts: 0 })).join(), /no POST to \/functions\/v1\/nova/);
      assert.match(harnessProblems(withReply({ novaStatus: 401 })).join(), /HTTP 401/);
      assert.match(harnessProblems(withReply({ logs: ["agent.fallback", "agent.reply_done"] })).join(), /agent\.fallback/);
      assert.match(harnessProblems(withReply({ logs: ["agent.error"], error: "Sign in again" })).join(), /Sign in again/);
      assert.match(harnessProblems(withReply({ logs: ["agent.sent"], timedOut: true })).join(), /did not finish/);
      assert.match(harnessProblems(withReply({ thinking: " " })).join(), /no thinking/);
      assert.match(harnessProblems(withReply({ text: "" })).join(), /no reply text/);
    });
    it("wholePathProblems: needs an event card for the next committed session", () => {
      assert.deepEqual(wholePathProblems(GOOD_REPLY, "c-next"), []);
      assert.match(wholePathProblems(withReply({ cards: [{ kind: "event", commitmentId: "c-past-1" }] }), "c-next").join(), /c-next/);
      assert.match(wholePathProblems(withReply({ cards: [] }), "c-next").join(), /no event card/);
      assert.match(wholePathProblems(GOOD_REPLY, null).join(), /no next committed session/);
      assert.match(wholePathProblems(withReply({ logs: ["agent.fallback", "agent.reply_done"] }), "c-next").join(), /agent\.fallback/);
    });
    it("writeProblems: a non-GET request to a table fails; reads and the nova call do not", () => {
      const base = "https://example.supabase.co";
      assert.deepEqual(writeProblems([{ method: "GET", url: base + "/rest/v1/records" }, { method: "POST", url: base + "/functions/v1/nova" }]), []);
      assert.match(writeProblems([{ method: "POST", url: base + "/rest/v1/activity_log" }]).join(), /POST \/rest\/v1\/activity_log/);
      assert.match(writeProblems([{ method: "DELETE", url: base + "/rest/v1/records" }]).join(), /DELETE/);
    });
    it("evidenceText: refuses while a problem stands, else the headline first", () => {
      assert.throws(() => evidenceText("WHOLE-PATH PASS harness=edge", ["no event card"], ["x"]), /refusing/);
      assert.equal(evidenceText("WHOLE-PATH PASS harness=edge", [], ["a: 1", "b: 2"]), "WHOLE-PATH PASS harness=edge\na: 1\nb: 2\n");
    });
  });

  test("live: the whole path, as user A, on the deployed harness", async () => {
    const dir = requireSetup("whole-path.live.test.js");
    const a = await signIn("a");
    const user = await readForSheet(a);
    const now = new Date();
    const sheet = sheetAt(user, now);
    console.log("user A: " + user.rows.length + " records; local_events: " + user.local.length + " rows; sheet: " +
      KINDS.map((k) => LABEL[k] + " " + sheet.counts[k]).join(", "));
    const pre = preconditionProblems(sheet, user.local, now);
    if (pre.length) assert.fail("preconditions failed:\n- " + pre.join("\n- "));

    const next = logic.nextCommitment(sync.fromRows(user.rows).commitments, now);
    const nextId = next ? next.id : null;
    const { page, watch, close } = await openAsUser(a, await pageData(a));
    let reply;
    try {
      await settle(page, watch, "agent.html");
      reply = await ask(page, watch, WHOLE_PATH_QUESTION);
    } finally {
      await close();
    }
    const cardIds = reply.cards.filter((c) => c.kind === "event").map((c) => c.commitmentId);
    console.log("asked: this week; status " + reply.novaStatus + "; nova posts " + reply.novaPosts + "; agent.fallback " +
      reply.logs.filter((n) => n === "agent.fallback").length + "; event cards " + (cardIds.join(", ") || "none") +
      "; next committed session " + (nextId || "none"));

    const problems = wholePathProblems(reply, nextId).concat(writeProblems(watch.requests), watch.errors.map((e) => "page error: " + e));
    assert.deepEqual(problems, [], "the whole path failed");
    writeEvidence(dir, "whole-path.txt", evidenceText("WHOLE-PATH PASS harness=edge", problems, [
      "question: " + WHOLE_PATH_QUESTION,
      "nova: POST /functions/v1/nova, status " + reply.novaStatus,
      "agent.fallback logged: 0",
      "drawn: thinking " + reply.thinking.length + " characters, text " + reply.text.length + " characters",
      "event cards: " + cardIds.join(", "),
      "next committed session: " + nextId,
      "writes that reached the network: 0",
      "run at: " + new Date().toISOString()
    ]));
  });
}
