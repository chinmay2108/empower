/* nova-check.js: Daniel's own check of the Nova harness, as New York test user A.

     ~/.claude/bin/mcp-run.sh 6160ec7f-725f-443e-9924-b51601464e97 SB_KEY -- node tests/live/nova-check.js [--ask "question"]... [--demo] [--out <dir>]

   It signs in as A (tests/live/session.js), reads A's saved records and the
   kept local events the way the nova function does (A's own token and the
   publishable key, handler.js's queries), builds A's fact sheet now in New
   York time, and prints what Nova can see, by kind. Then it asks each
   question through the deployed POST /functions/v1/nova with A's token and
   prints, for each: the reply and its cards; Found (an item the reply named,
   by exact title or card id, of a kind the question asked about); Wrong kind
   (named, but of a kind it did not ask about); Not named (items of the asked
   kind the reply left out); the time to first text and the total time.
   It writes nova-check.html (the same, as a page) into --out, by default
   ~/NovaCaelum_code/_captures/empower/<date>/, and prints its path.

   It never writes to any table: the reads are GETs, the only POSTs are the
   sign-in link (session.js) and the question to the function. Output holds
   titles, days, prices, counts and card ids: no token, no email, no other id.
   A custom --ask has no single kind to judge, so it lists what it named.
   --demo asks the three demo phrases and two paraphrases of each, instead of
   the default questions, and prints under each which skill routed (skills.js
   route, run here on the same text and A's friends) next to the reply. */

process.env.TZ = "America/New_York";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const lib = require("./nova-live-lib.js");
const { signIn, supabaseUrl, publishableKey } = require("./session.js");
const sync = require("../../js/sync.js");
const skills = require("../../supabase/functions/nova/skills.js");

const { KINDS, LABEL } = lib;
const ZONE = "America/New_York";
const KEY_ID = "6160ec7f-725f-443e-9924-b51601464e97";
const SHOWN = ["past", "suggested", "signedUp", "local", "friends"];
const HEADING = { past: "Past events", suggested: "Suggested this week", signedUp: "Signed up", local: "Other local events", friends: "Friends" };
const REPLY_MS = 180000;

const QUESTIONS = [
  { text: "Which past events have I been to? List only events that already happened, by their exact titles.", asked: ["past"] },
  { text: "What does the app suggest for me this week? List only the suggested picks, by their exact titles.", asked: ["suggested"] },
  { text: "What am I signed up for? List only the sessions I've signed up for, by their exact titles.", asked: ["signedUp"] },
  { text: "What other local events are on this week that aren't in the app? List only those, by their exact titles.", asked: ["local"] },
  { text: "What's on this week?", asked: ["suggested", "signedUp", "local"] }
];

/* The three demo flows: each phrase, then two paraphrases, with the skill it must route to. */
const DEMO = [
  ["whats-coming-up", ["What's coming up for me this week?", "What do I have on my schedule?", "Anything upcoming for me?"]],
  ["plan-with-friend", ["I want to see Jada \u2014 what should we go to together?", "What could Aaron and I do this weekend?", "Jada and I want to hang out, any ideas?"]],
  ["find-something", ["Find me something fun and cheap to do this weekend.", "I'm bored, what should I do tonight?", "Any good comedy shows around?"]]
];

/* ---------- Pure: nothing sensitive reaches an output ---------- */

/* A token, a key, a bearer header or an email, wherever it turns up. */
function redact(s) {
  return String(s == null ? "" : s)
    .replace(/Bearer\s+\S+/gi, "[redacted]")
    .replace(/eyJ[A-Za-z0-9_-]{10,}(\.[A-Za-z0-9_-]+)*/g, "[redacted]")
    .replace(/sb_(secret|publishable)_[A-Za-z0-9_-]{8,}/g, "[redacted]")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z0-9.-]+/g, "[email]");
}

function esc(s) {
  return redact(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/* ---------- Pure: what Nova can see ---------- */

const WHEN = new Intl.DateTimeFormat("en-US", { timeZone: ZONE, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const DAY = new Intl.DateTimeFormat("en-US", { timeZone: ZONE, weekday: "short", month: "short", day: "numeric" });

function whenLabel(iso) {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? "" : WHEN.format(d).replace(" at ", ", ");
}

/* A suggested pick's id carries its date: "<group>@<YYYY-MM-DD>". */
function dayOfPickId(id) {
  const m = /@(\d{4})-(\d{2})-(\d{2})$/.exec(String(id || ""));
  return m ? DAY.format(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12)) : "";
}

/* The price as the fact sheet words it. */
function priceLabel(row) {
  if (row.is_free === true) return "free";
  if (typeof row.min_price_cents !== "number") return "price unknown";
  const dollars = row.min_price_cents / 100;
  return "from $" + (row.min_price_cents % 100 ? dollars.toFixed(2) : dollars);
}

/* What Nova sees for the user, by kind, for display: titles, days, times, prices. */
function buildSheetView({ sheet, localRows, commitments, now }) {
  const start = {};
  (commitments || []).forEach((c) => { start[c.id] = c.startsAt; });
  const row = {};
  (localRows || []).forEach((r) => { row[r.source + ":" + r.source_id] = r; });
  const kinds = sheet.kinds;
  const list = (name) => (kinds[name] || []).map((item) => {
    if (name === "local") {
      const r = row[item.id] || {};
      return { title: item.title, when: whenLabel(r.starts_at || item.starts_at), price: priceLabel(r) };
    }
    if (name === "past" || name === "signedUp") return { title: item.title, when: whenLabel(start[item.id]) };
    if (name === "suggested") return { title: item.title, when: dayOfPickId(item.id) };
    return { title: item.title };
  });
  const view = { asOf: whenLabel(now.toISOString()), kinds: {}, counts: Object.assign({}, sheet.counts) };
  SHOWN.forEach((name) => { view.kinds[name] = list(name); });
  return view;
}

/* ---------- Pure: grading a reply ---------- */

/* The items of `kinds` named by the reply, by title and by card, graded against the kinds asked. */
function buildResult({ question, asked, reply, kinds }) {
  const base = { question, asked: asked || null, status: reply.status, text: reply.text || "", error: reply.error || null,
    ttftMs: reply.ttftMs == null ? null : reply.ttftMs, totalMs: reply.totalMs == null ? null : reply.totalMs };
  const cardId = (c) => (c && c.kind === "event" ? c.commitmentId : c && c.kind === "friend" ? c.personId : null);
  const describeCard = (c) => {
    const id = cardId(c);
    const pool = c.kind === "friend" ? kinds.friends : [].concat(kinds.past || [], kinds.signedUp || []);
    const item = (pool || []).find((x) => x.id === id);
    return { kind: c.kind, id, title: item ? item.title : "(not on the sheet)" };
  };
  const cards = (reply.cards || []).map(describeCard);
  if (reply.error) return Object.assign(base, { cards, found: [], wrong: [], notNamed: [] });

  const byTitle = lib.matchNamed(base.text, [], kinds);
  const byCard = lib.matchNamed("", reply.cards || [], kinds);
  const itemOf = (kind, id) => (kinds[kind] || []).find((x) => x.id === id);
  const named = [];
  KINDS.forEach((kind) => {
    const ids = [];
    byTitle[kind].concat(byCard[kind]).forEach((id) => { if (ids.indexOf(id) === -1) ids.push(id); });
    ids.forEach((id) => {
      const item = itemOf(kind, id);
      const how = byTitle[kind].indexOf(id) !== -1 ? "title" : "card " + id;
      const dup = named.find((n) => n.kind === kind && n.title === item.title);
      if (dup) { if (how === "title") dup.how = "title"; return; }
      named.push({ kind, title: item.title, how });
    });
  });
  const right = (kind) => !base.asked || base.asked.indexOf(kind) !== -1;
  const wrong = named.filter((n) => !right(n.kind));
  byCard.unknownCards.concat(byTitle.unknownCards).forEach((id) => wrong.push({ kind: "unknown", title: "an event card for an id on no kind: " + id, how: "card " + id }));
  const notNamed = [];
  if (base.asked) {
    base.asked.forEach((kind) => (kinds[kind] || []).forEach((item) => {
      if (!named.some((n) => n.kind === kind && n.title === item.title) && !notNamed.some((n) => n.kind === kind && n.title === item.title)) {
        notNamed.push({ kind, title: item.title });
      }
    }));
  }
  return Object.assign(base, { cards, found: named.filter((n) => right(n.kind)), wrong, notNamed });
}

/* ---------- Pure: rendering ---------- */

function seconds(ms) { return ms == null ? "n/a" : (ms / 1000).toFixed(1) + " s"; }
function timing(r) { return "first text " + seconds(r.ttftMs) + ", total " + seconds(r.totalMs); }
function kindLabel(kind) { return kind === "unknown" ? "unknown" : LABEL[kind] || kind; }
function itemLine(it) {
  return [it.title, it.when, it.price].filter(Boolean).join(" · ");
}

/* What Nova sees, as terminal text. */
function renderSheetText(view) {
  const out = ["What Nova can see for test user A, as of " + view.asOf + " (New York):", ""];
  SHOWN.forEach((name) => {
    const items = view.kinds[name] || [];
    out.push(HEADING[name] + " (" + items.length + ")");
    if (!items.length) out.push("  none");
    items.forEach((it) => out.push("  - " + itemLine(it)));
    out.push("");
  });
  const c = view.counts;
  out.push("Counts: past " + c.past + ", suggested " + c.suggested + ", signed up " + c.signedUp + ", other local " + c.local +
    ", friends " + c.friends + ", progress groups " + c.progressGroups, "");
  return redact(out.join("\n"));
}

/* One question's result, as terminal text. */
function renderResultText(r) {
  const out = ["Q: " + r.question, "   asked about: " + (r.asked ? r.asked.map(kindLabel).join(", ") : "no single kind (custom question)")];
  if (r.skill !== undefined) out.push("   Skill: " + r.skill + (r.expectSkill && r.expectSkill !== r.skill ? " (expected " + r.expectSkill + ")" : ""));
  if (r.error) {
    out.push("   ERROR" + (r.error.status ? " (HTTP " + r.error.status + ")" : "") + ": " + r.error.message);
    if (r.error.next_step) out.push("   next step: " + r.error.next_step);
  } else {
    out.push("   Reply: " + (r.text || "(no text)").replace(/\s*\n\s*/g, " "));
    out.push("   Cards: " + (r.cards.length ? r.cards.map((c) => c.kind + " " + c.id + " (" + c.title + ")").join("; ") : "none"));
    out.push("   Found");
    out.push(...(r.found.length ? r.found.map((x) => "     ✓ " + kindLabel(x.kind) + ": " + x.title + " (by " + x.how + ")") : ["     none"]));
    if (r.asked) {
      out.push("   Wrong kind");
      out.push(...(r.wrong.length ? r.wrong.map((x) => "     ✗ " + kindLabel(x.kind) + ": " + x.title + " (by " + x.how + ")") : ["     none"]));
      out.push("   Not named");
      out.push(...(r.notNamed.length ? r.notNamed.map((x) => "     - " + kindLabel(x.kind) + ": " + x.title) : ["     none"]));
    }
  }
  out.push("   " + timing(r), "");
  return redact(out.join("\n"));
}

/* The terminal text twin of the report page. */
function renderText(view, results) {
  return renderSheetText(view) + "\n" + results.map(renderResultText).join("\n");
}

const CSS = "body{font:15px/1.45 system-ui,sans-serif;margin:0;color:#1d1d1f;background:#f5f5f7}" +
  "header{padding:14px 22px;background:#1d1d1f;color:#fff}header h1{margin:0;font-size:18px}header p{margin:2px 0 0;color:#c7c7cc}" +
  "main{display:flex;gap:18px;align-items:flex-start;padding:18px 22px}" +
  "aside{flex:0 0 340px;background:#fff;border-radius:8px;padding:14px 16px}section.q{background:#fff;border-radius:8px;padding:14px 16px;margin-bottom:14px}" +
  ".right{flex:1;min-width:0}h2{font-size:15px;margin:0 0 6px}h3{font-size:13px;margin:12px 0 4px;text-transform:uppercase;letter-spacing:.04em;color:#6e6e73}" +
  "ul{margin:0;padding-left:18px}ul.list{list-style:none;padding-left:0}li{margin:2px 0}.meta{color:#6e6e73}" +
  ".found li::before{content:'\\2713 ';color:#1a7f37;font-weight:700}.wrong li::before{content:'\\2717 ';color:#c62828;font-weight:700}" +
  ".reply{white-space:pre-wrap;background:#f5f5f7;border-radius:6px;padding:8px 10px}.err{color:#c62828;font-weight:600}.none{color:#6e6e73}";

function htmlItems(items, cls, q, line) {
  if (!items.length) return '<ul class="list ' + cls + '" data-q="' + q + '"></ul><p class="none">none</p>';
  return '<ul class="list ' + cls + '" data-q="' + q + '">' + items.map((x) => "<li>" + esc(line(x)) + "</li>").join("") + "</ul>";
}

function renderResultHtml(r, q) {
  const parts = ['<section class="q"><h2>' + esc(r.question) + "</h2>",
    '<p class="meta">asked about: ' + esc(r.asked ? r.asked.map(kindLabel).join(", ") : "no single kind (custom question)") + "</p>"];
  if (r.skill !== undefined) parts.push('<p class="meta">' + esc("Skill: " + r.skill + (r.expectSkill && r.expectSkill !== r.skill ? " (expected " + r.expectSkill + ")" : "")) + "</p>");
  if (r.error) {
    parts.push('<p class="err">' + esc("Error" + (r.error.status ? " (HTTP " + r.error.status + ")" : "") + ": " + r.error.message) + "</p>");
    if (r.error.next_step) parts.push("<p>" + esc("Next step: " + r.error.next_step) + "</p>");
  } else {
    parts.push("<h3>Reply</h3>", '<div class="reply">' + esc(r.text || "(no text)") + "</div>",
      "<h3>Cards</h3><p>" + (r.cards.length ? esc(r.cards.map((c) => c.kind + " " + c.id + " (" + c.title + ")").join("; ")) : '<span class="none">none</span>') + "</p>",
      "<h3>Found</h3>", htmlItems(r.found, "found", q, (x) => kindLabel(x.kind) + ": " + x.title + " (by " + x.how + ")"));
    if (r.asked) {
      parts.push("<h3>Wrong kind</h3>", htmlItems(r.wrong, "wrong", q, (x) => kindLabel(x.kind) + ": " + x.title + " (by " + x.how + ")"),
        "<h3>Not named</h3>", htmlItems(r.notNamed, "notnamed", q, (x) => kindLabel(x.kind) + ": " + x.title));
    }
  }
  parts.push('<p class="meta">' + esc(timing(r)) + "</p></section>");
  return parts.join("");
}

/* The report page: the data Nova sees on the left, each question on the right. */
function renderReport(view, results) {
  const left = SHOWN.map((name) => {
    const items = view.kinds[name] || [];
    return "<h3>" + esc(HEADING[name]) + " (" + items.length + ")</h3>" +
      (items.length ? "<ul>" + items.map((it) => "<li>" + esc(itemLine(it)) + "</li>").join("") + "</ul>" : '<p class="none">none</p>');
  }).join("");
  const c = view.counts;
  const counts = "Counts: past " + c.past + ", suggested " + c.suggested + ", signed up " + c.signedUp + ", other local " + c.local +
    ", friends " + c.friends + ", progress groups " + c.progressGroups;
  return "<!doctype html>\n<html lang=\"en\"><head><meta charset=\"utf-8\"><title>Nova check</title><style>" + CSS + "</style></head><body>" +
    "<header><h1>Nova check: test user A</h1><p>As of " + esc(view.asOf) + " (New York)</p></header><main>" +
    "<aside><h2>What Nova can see</h2>" + left + '<p class="meta">' + esc(counts) + "</p></aside>" +
    '<div class="right">' + results.map(renderResultHtml).join("") + "</div></main></body></html>\n";
}

/* ---------- Pure: the stream, and the command line ---------- */

/* Reads "event: <type>\ndata: <json>\n\n" blocks as chunks arrive: push(text) returns the events now complete. */
function createSseParser() {
  let buffer = "";
  return {
    push(chunk) {
      buffer += chunk;
      const events = [];
      for (let end = buffer.indexOf("\n\n"); end !== -1; end = buffer.indexOf("\n\n")) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const type = (/^event: (.*)$/m.exec(block) || [])[1];
        const raw = (/^data: (.*)$/m.exec(block) || [])[1];
        if (!type) continue;
        let data = {};
        try { data = raw ? JSON.parse(raw) : {}; } catch (err) { data = {}; }
        events.push({ type, data });
      }
      return events;
    }
  };
}

/* The reply's pieces from time-stamped events ({ t, type, data }, t in ms) and the start time. */
function collectReply(stamped, startedAt) {
  const out = { status: 200, text: "", cards: [], error: null, ttftMs: null, totalMs: null };
  stamped.forEach((e) => {
    if (e.type === "text") {
      if (out.ttftMs === null) out.ttftMs = e.t - startedAt;
      out.text += e.data.text || "";
    } else if (e.type === "card") out.cards.push(e.data);
    else if (e.type === "error") out.error = { status: 200, message: String(e.data.message || "error"), next_step: String(e.data.next_step || "") };
    out.totalMs = e.t - startedAt;
  });
  return out;
}

function parseArgs(argv) {
  const out = { asks: [], out: null };   // demo is set only by --demo
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--ask") {
      if (!argv[i + 1] || argv[i + 1].indexOf("--") === 0) throw new Error("--ask needs a question after it.");
      out.asks.push(argv[++i]);
    } else if (a === "--demo") {
      out.demo = true;
    } else if (a === "--out") {
      if (!argv[i + 1]) throw new Error("--out needs a folder after it.");
      out.out = argv[++i];
    } else throw new Error("Unknown option " + a + ". Use: node tests/live/nova-check.js [--ask \"question\"]... [--demo] [--out <dir>]");
  }
  return out;
}

function missingKeyMessage(env) {
  return env.SB_KEY ? null : "SB_KEY is not set, so user A cannot sign in. Run it as: ~/.claude/bin/mcp-run.sh " + KEY_ID + " SB_KEY -- node tests/live/nova-check.js";
}

function defaultQuestions() { return QUESTIONS.map((q) => Object.assign({}, q)); }
function demoQuestions() {
  return DEMO.reduce((all, [expectSkill, phrases]) => all.concat(phrases.map((text) => ({ text, asked: null, expectSkill }))), []);
}
function questionsFor(asks, demo) {
  const custom = asks.map((text) => ({ text, asked: null }));
  return demo ? demoQuestions().concat(custom) : custom.length ? custom : defaultQuestions();
}

/* The id of the skill that routes this text for these friends ([{ id, firstName, sharedInterests }]), or "none". */
function routeFor(text, friends) {
  const skill = skills.route(text, friends);
  return skill ? skill.id : "none";
}

/* ---------- Live: the function, and the run ---------- */

/* Ask the deployed function as A: { status, text, cards, error, ttftMs, totalMs }. Never throws. */
async function askNova(question, session) {
  const startedAt = Date.now();
  try {
    const res = await fetch(supabaseUrl() + "/functions/v1/nova", {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: publishableKey(), Authorization: "Bearer " + session.accessToken },
      body: JSON.stringify({ text: question, history: [] }),
      signal: AbortSignal.timeout(REPLY_MS)
    });
    if (res.status !== 200) {
      const body = await res.json().catch(() => ({}));
      return { status: res.status, text: "", cards: [], ttftMs: null, totalMs: Date.now() - startedAt,
        error: { status: res.status, message: String(body.message || "HTTP " + res.status), next_step: String(body.next_step || "") } };
    }
    const parser = createSseParser();
    const decoder = new TextDecoder();
    const stamped = [];
    for await (const chunk of res.body) parser.push(decoder.decode(chunk, { stream: true })).forEach((e) => stamped.push(Object.assign({ t: Date.now() }, e)));
    const reply = collectReply(stamped, startedAt);
    reply.totalMs = Date.now() - startedAt;
    if (!stamped.some((e) => e.type === "done" || e.type === "error")) reply.error = { status: 200, message: "The reply ended without a done event.", next_step: "Ask again." };
    return reply;
  } catch (err) {
    return { status: null, text: "", cards: [], ttftMs: null, totalMs: Date.now() - startedAt,
      error: { status: null, message: "The function could not be reached: " + (err && err.name === "TimeoutError" ? "no answer in " + REPLY_MS / 1000 + " s" : "network error"), next_step: "Check the network, then run again." } };
  }
}

function defaultOutDir(now) {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: ZONE }).format(now);
  return path.join(os.homedir(), "NovaCaelum_code", "_captures", "empower", day);
}

/* The page never goes inside the repo or the vault. */
function outDirProblem(dir) {
  const target = path.resolve(dir);
  const banned = [path.resolve(__dirname, "..", ".."), path.join(os.homedir(), "NovaCaelum_Obs")];
  const hit = banned.find((b) => target === b || target.indexOf(b + path.sep) === 0);
  return hit ? "--out " + target + " is inside " + hit + ". Pick a folder outside the repo and the vault, e.g. ~/NovaCaelum_code/_captures/empower/." : null;
}

async function main(argv, env) {
  let args;
  try { args = parseArgs(argv); } catch (err) { console.error(err.message); return 2; }
  const missing = missingKeyMessage(env);
  if (missing) { console.error(missing); return 1; }
  const outDir = args.out || defaultOutDir(new Date());
  const bad = outDirProblem(outDir);
  if (bad) { console.error(bad); return 1; }

  const session = await signIn("a");
  const user = await lib.readForSheet(session);
  const commitments = sync.fromRows(user.rows).commitments;
  const first = lib.sheetAt(user, new Date());
  const view = buildSheetView({ sheet: first, localRows: user.local, commitments, now: new Date() });
  console.log(renderSheetText(view));

  const results = [];
  for (const q of questionsFor(args.asks, args.demo)) {
    const reply = await askNova(q.text, session);
    const sheet = lib.sheetAt(user, new Date());           // the sheet at the moment of asking, as the function builds it
    const result = buildResult({ question: q.text, asked: q.asked, reply, kinds: sheet.kinds });
    if (args.demo) { result.skill = routeFor(q.text, sheet.friends); if (q.expectSkill) result.expectSkill = q.expectSkill; }
    results.push(result);
    console.log(renderResultText(result));
  }

  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, "nova-check.html");
  fs.writeFileSync(file, renderReport(view, results));
  console.log("Report page: " + file);
  return results.some((r) => r.error) ? 1 : 0;
}

module.exports = {
  redact, priceLabel, buildSheetView, buildResult, renderSheetText, renderResultText, renderText, renderReport,
  createSseParser, collectReply, parseArgs, missingKeyMessage, defaultQuestions, demoQuestions, questionsFor, routeFor, askNova, outDirProblem, main
};

if (require.main === module) {
  main(process.argv.slice(2), process.env).then((code) => { process.exitCode = code; },
    (err) => { console.error("nova-check failed: " + redact(err && err.message)); process.exitCode = 1; });
}
