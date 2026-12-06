/* nova-live-lib.js: the pure helpers the live Nova checks share. Moved here,
   unchanged, from whole-path.live.test.js and event-kinds.live.test.js so
   tests/live/nova-check.js can use them too; both of those files require it.

   Reads: A's records and local_events with the user's own token and the
   publishable key, with the nova function's own queries (handler.js); the fact
   sheet is built as the function builds it. Nothing here writes to a table.
   The caller sets process.env.TZ = "America/New_York" before building a sheet. */

const { supabaseUrl, publishableKey } = require("./session.js");
const sync = require("../../js/sync.js");
const factSheet = require("../../js/fact-sheet.js");
const novaHandler = require("../../supabase/functions/nova/handler.js");
const GROUPS = require("../../data/groups.js");
const POPULATION = require("../../data/population.js");

const KINDS = ["past", "suggested", "signedUp", "local"];
const LABEL = { past: "past events", suggested: "suggested this week", signedUp: "signed up", local: "other local events" };
const LOCAL_COLUMNS = "source,source_id,title,starts_at,ends_at,venue,url,is_free,min_price_cents,last_seen_at"; // handler.js
const PAGE = 1000;              // rows per database API request, as handler.js reads
const MAX_PAGES = 10;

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

/* ---------- Pure: titles and the matcher ---------- */

/* A title as the tests compare it: case, quote marks, dashes and spacing folded. */
function fold(s) {
  return String(s == null ? "" : s).normalize("NFKC")
    .replace(/[‘’‛′]/g, "'").replace(/[“”‟″]/g, '"').replace(/[‐-―]/g, "-")
    .replace(/\s+/g, " ").trim().toLowerCase();
}

const WORD = /[\p{L}\p{N}]/u;

/* Where a folded title stands whole in folded text: [[start, end]]. An edge
   that is a letter or digit must not touch another letter or digit. */
function spansOf(hay, title) {
  const out = [];
  if (!title) return out;
  for (let i = hay.indexOf(title); i !== -1; i = hay.indexOf(title, i + 1)) {
    const end = i + title.length;
    if (WORD.test(title[0]) && WORD.test(hay[i - 1] || "")) continue;
    if (WORD.test(title[title.length - 1]) && WORD.test(hay[end] || "")) continue;
    out.push([i, end]);
  }
  return out;
}

/* Each folded title of the four kinds, with every item that carries it. */
function titleIndex(kinds) {
  const index = new Map();
  KINDS.forEach((kind) => (kinds[kind] || []).forEach((item) => {
    const key = fold(item.title);
    if (!key) return;
    if (!index.has(key)) index.set(key, []);
    index.get(key).push({ kind, id: item.id, title: item.title });
  }));
  return index;
}

/* The reply's named items by kind: { past, suggested, signedUp, local: [ids], unknownCards: [ids] }. */
function matchNamed(text, cards, kinds) {
  const named = { past: [], suggested: [], signedUp: [], local: [], unknownCards: [] };
  const add = (list, id) => { if (list.indexOf(id) === -1) list.push(id); };
  const hay = fold(text);
  const index = titleIndex(kinds);
  const taken = [];
  Array.from(index.keys()).sort((x, y) => y.length - x.length || (x < y ? -1 : 1)).forEach((key) => {
    const free = spansOf(hay, key).filter(([s, e]) => !taken.some(([ts, te]) => s < te && ts < e));
    if (!free.length) return;
    taken.push(...free);
    index.get(key).forEach((x) => add(named[x.kind], x.id));
  });
  const kindOf = {};
  KINDS.forEach((kind) => (kinds[kind] || []).forEach((item) => { kindOf[item.id] = kind; }));
  (cards || []).filter((c) => c && c.kind === "event").forEach((c) => add(kindOf[c.commitmentId] ? named[kindOf[c.commitmentId]] : named.unknownCards, c.commitmentId));
  return named;
}

/* What is wrong with a reply to the question about `asked`: [] or one line each. */
function kindProblems(asked, named, kinds) {
  const titles = (kind, ids) => Array.from(new Set(ids.map((id) => ((kinds[kind] || []).find((i) => i.id === id) || { title: id }).title))).join("; ");
  const out = [];
  if (!named[asked].length) out.push(LABEL[asked] + ": the reply named no item of this kind");
  KINDS.filter((k) => k !== asked && named[k].length).forEach((k) => {
    out.push(LABEL[asked] + ": the reply also named " + named[k].length + " item(s) from " + LABEL[k] + ": " + titles(k, named[k]));
  });
  if (named.unknownCards.length) out.push(LABEL[asked] + ": event card(s) for an id on none of the four kinds: " + named.unknownCards.join(", "));
  return out;
}

/* Cross-kind pairs where one title sits inside the other: reported, matched longest first. */
function containedTitles(kinds) {
  const entries = [];
  titleIndex(kinds).forEach((items, key) => items.forEach((x) => {
    if (!entries.some((e) => e.key === key && e.kind === x.kind)) entries.push({ key, kind: x.kind, title: x.title });
  }));
  const out = [];
  entries.forEach((inner) => entries.forEach((outer) => {
    if (inner.kind !== outer.kind && inner.key.length < outer.key.length && spansOf(outer.key, inner.key).length) {
      out.push({ inner: { kind: inner.kind, title: inner.title }, outer: { kind: outer.kind, title: outer.title } });
    }
  }));
  return out;
}

module.exports = {
  KINDS, LABEL, readAll, readForSheet, newestSeen, sheetAt, fold, spansOf, titleIndex, matchNamed, kindProblems, containedTitles
};
