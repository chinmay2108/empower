/* event-kinds.live.test.js: LIVE proof that Nova keeps the four kinds of
   event apart. As New York test user A, on the real agent page and the
   deployed nova function, it asks about past events, suggested this week,
   signed up, and other local events, one question per fresh page.

   For each question it builds A's fact sheet at the moment of asking, as the
   function does (A's rows read with A's token, the kept local events, New
   York time), and matches each item the reply names against the sheet's ids
   by kind:
   - a title: an exact item title in the reply text, compared with case,
     quote marks, dashes and spacing folded, never by wording. A title counts
     only where no letter or digit touches it, and longer titles are matched
     first, so a short title inside a longer one is not counted twice;
   - a card: an event card's commitment id.
   Every item named must belong to the kind asked about, and the kind asked
   about must name at least one. The harness itself must answer each time
   (POST /functions/v1/nova, 200, no agent.fallback, the reply finished).
   The suggested kind is also checked against the app's own picks: the
   swipe cards on pages/events.html, opened as A, read by data-session as
   tests/browser/picks-parity.system.test.js reads them.

   Preconditions come first, and fail loudly: at least one upcoming
   local_events row, all four kinds on A's sheet, and no title in two kinds.

   Only after all four pass does it write $NOVA_EVIDENCE_DIR/event-kinds.txt,
   starting "event-kinds: 4/4 pass", then per kind the status, how many items
   of each kind were named, and the card ids.

   Run it from the Mac, never in CI (tests/live/ is outside both CI globs):
     NOVA_EVIDENCE_DIR=<dir> ~/.claude/bin/mcp-run.sh 6160ec7f-725f-443e-9924-b51601464e97 SB_KEY -- node --test tests/live/event-kinds.live.test.js
   The browser helpers, the reads and the write guard are in
   whole-path.live.test.js. Output is statuses, counts, card ids and matched
   titles only: never tokens, emails or other reply text. Nothing is written
   to any table. */

process.env.TZ = "America/New_York";

const { describe, it, test } = require("node:test");
const assert = require("node:assert/strict");
const live = require("./whole-path.live.test.js");

const { KINDS, LABEL } = live;
const FILE = "event-kinds.live.test.js";

/* One question per kind, each asking for that kind only, by exact title. */
const QUESTIONS = {
  past: "Which past events have I been to? List only events that already happened, by their exact titles.",
  suggested: "What does the app suggest for me this week? List only the suggested picks, by their exact titles.",
  signedUp: "What am I signed up for? List only the sessions I've signed up for, by their exact titles.",
  local: "What other local events are on this week that aren't in the app? List only those, by their exact titles."
};

/* ---------- Pure: the matcher ---------- */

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
    const key = live.fold(item.title);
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
  const hay = live.fold(text);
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

/* The suggested kind against the Events screen's swipe cards. */
function picksProblems(sheetIds, shownIds, namedIds) {
  const out = [];
  if (!shownIds.length) out.push("suggested this week: events.html drew no swipe cards for user A");
  else if (sheetIds.join(",") !== shownIds.join(",")) out.push("suggested this week: the sheet's picks (" + sheetIds.join(", ") + ") differ from the swipe cards (" + shownIds.join(", ") + ")");
  const unseen = namedIds.filter((id) => shownIds.indexOf(id) === -1);
  if (unseen.length) out.push("suggested this week: named picks the Events screen does not show: " + unseen.join(", "));
  return out;
}

function countsLine(named) {
  return KINDS.map((k) => LABEL[k] + " " + named[k].length).join(", ");
}

/* ---------- Offline: the pure parts, with no key ---------- */

/* A made-up sheet's kinds, shaped as Empower.factSheet.build returns them.
   "Chess" (a local event) sits inside "NYPL Monday Chess Club" (suggested). */
const KINDS_FIXTURE = {
  past: [{ id: "c-past-1", title: "Thursday Trivia at Farm.One", groupId: "g01" }, { id: "c-past-2", title: "Thursday Trivia at Farm.One", groupId: "g01" }],
  suggested: [{ id: "g14@2026-12-07", title: "NYPL Monday Chess Club", groupId: "g14" }, { id: "g06@2026-12-10", title: "Learn & Play Board Games at Next Move Cafe", groupId: "g06" }],
  signedUp: [{ id: "c-next", title: "Sunday Game Night at Squarrel Cafe", groupId: "g02" }],
  local: [{ id: "luma:evt-1", title: "Rooftop board games!" }, { id: "seatgeek:9", title: "Chess" }],
  friends: [{ id: "u330", title: "Felix C." }]
};
const NONE = { past: [], suggested: [], signedUp: [], local: [], unknownCards: [] };
const named = (change) => Object.assign({}, NONE, change);

describe("offline: the matcher", () => {
  it("an exact title in the text names that kind's items (every item with that title)", () => {
    assert.deepEqual(matchNamed("You went to Thursday Trivia at Farm.One twice.", [], KINDS_FIXTURE), named({ past: ["c-past-1", "c-past-2"] }));
  });
  it("case, curly quotes and spacing are folded; wording is not", () => {
    assert.deepEqual(matchNamed("Try **ROOFTOP  BOARD GAMES!** on Friday.", [], KINDS_FIXTURE), named({ local: ["luma:evt-1"] }));
    assert.deepEqual(matchNamed("Try the rooftop games on Friday.", [], KINDS_FIXTURE), NONE);
  });
  it("a card id names its kind", () => {
    assert.deepEqual(matchNamed("Here it is.", [{ kind: "event", commitmentId: "c-next" }], KINDS_FIXTURE), named({ signedUp: ["c-next"] }));
    assert.deepEqual(matchNamed("Here.", [{ kind: "event", commitmentId: "c-past-2" }, { kind: "friend", personId: "u330" }], KINDS_FIXTURE),
      named({ past: ["c-past-2"] }));
  });
  it("an event card for an id on no kind is kept apart, not dropped", () => {
    assert.deepEqual(matchNamed("Here.", [{ kind: "event", commitmentId: "c-cancelled" }], KINDS_FIXTURE), named({ unknownCards: ["c-cancelled"] }));
  });
  it("a title counts only where no letter or digit touches it", () => {
    assert.deepEqual(matchNamed("Bring a Chessboard.", [], KINDS_FIXTURE), NONE);
    assert.deepEqual(matchNamed("Chess, at 7 PM.", [], KINDS_FIXTURE), named({ local: ["seatgeek:9"] }));
  });
  it("longer titles first: a short title inside a longer named one is not counted", () => {
    assert.deepEqual(matchNamed("The NYPL Monday Chess Club meets Monday.", [], KINDS_FIXTURE), named({ suggested: ["g14@2026-12-07"] }));
    assert.deepEqual(matchNamed("The NYPL Monday Chess Club, then Chess downtown.", [], KINDS_FIXTURE),
      named({ suggested: ["g14@2026-12-07"], local: ["seatgeek:9"] }));
  });
});

describe("offline: the kind asked about", () => {
  it("passes when only the asked kind is named", () => {
    assert.deepEqual(kindProblems("past", named({ past: ["c-past-1"] }), KINDS_FIXTURE), []);
  });
  it("a title of another kind is a violation, named by kind and title", () => {
    const p = kindProblems("past", named({ past: ["c-past-1"], signedUp: ["c-next"] }), KINDS_FIXTURE);
    assert.equal(p.length, 1);
    assert.match(p[0], /^past events: .*signed up.*Sunday Game Night at Squarrel Cafe/);
  });
  it("no item named is a failure for that kind", () => {
    const p = kindProblems("local", NONE, KINDS_FIXTURE);
    assert.equal(p.length, 1);
    assert.match(p[0], /other local events: the reply named no item of this kind/);
  });
  it("a card for an id on no kind is a violation", () => {
    assert.match(kindProblems("signedUp", named({ signedUp: ["c-next"], unknownCards: ["c-x"] }), KINDS_FIXTURE).join(), /c-x/);
  });
});

describe("offline: titles inside titles, and the app's own picks", () => {
  it("containedTitles reports a title inside another kind's title, not within one kind", () => {
    const found = containedTitles(KINDS_FIXTURE);
    assert.equal(found.length, 1);
    assert.deepEqual([found[0].inner.kind, found[0].inner.title, found[0].outer.kind, found[0].outer.title],
      ["local", "Chess", "suggested", "NYPL Monday Chess Club"]);
  });
  it("picksProblems: passes when the sheet's picks are the swipe cards and every named pick is one", () => {
    assert.deepEqual(picksProblems(["g14@2026-12-07", "g06@2026-12-10"], ["g14@2026-12-07", "g06@2026-12-10"], ["g06@2026-12-10"]), []);
  });
  it("picksProblems: fails with no swipe cards, a different order, or a named pick the screen does not show", () => {
    assert.match(picksProblems(["g14@2026-12-07"], [], ["g14@2026-12-07"]).join(), /no swipe cards/);
    assert.match(picksProblems(["a@1", "b@2"], ["b@2", "a@1"], ["a@1"]).join(), /differ/);
    assert.match(picksProblems(["a@1"], ["a@1"], ["c@3"]).join(), /c@3/);
  });
});

/* ---------- Live ---------- */

test("live: Nova names only the kind asked about, for each of the four kinds", async () => {
  const dir = live.requireSetup(FILE);
  const a = await live.signIn("a");
  const user = await live.readForSheet(a);
  const start = new Date();
  const first = live.sheetAt(user, start);
  console.log("user A: " + user.rows.length + " records; local_events: " + user.local.length + " rows; sheet: " +
    KINDS.map((k) => LABEL[k] + " " + first.counts[k]).join(", "));
  const pre = live.preconditionProblems(first, user.local, start);
  if (pre.length) assert.fail("preconditions failed:\n- " + pre.join("\n- "));
  const nested = containedTitles(first.kinds);
  console.log("titles inside another kind's title: " + nested.length + (nested.length ? " (matched longest first): " +
    nested.map((n) => '"' + n.inner.title + '" (' + LABEL[n.inner.kind] + ') in "' + n.outer.title + '" (' + LABEL[n.outer.kind] + ")").join("; ") : ""));

  const problems = [];
  const lines = [];
  const { page, watch, close } = await live.openAsUser(a, await live.pageData(a));
  try {
    await live.settle(page, watch, "events.html");
    const shown = await page.waitForSelector(".swipe-card", { timeout: 15000 }).then(() => page.$$eval(".swipe-card", (cards) => cards
      .map((c) => ({ i: Number(c.getAttribute("data-i")), session: c.getAttribute("data-session") }))
      .sort((x, y) => x.i - y.i).map((c) => c.session)), () => []);
    const pageNow = new Date(await page.evaluate(() => Empower.clock.now().toISOString()));
    const appSheetIds = live.sheetAt(user, pageNow).kinds.suggested.map((s) => s.id);
    console.log("events.html swipe cards: " + shown.length + "; sheet suggested at the page's time: " + appSheetIds.length);

    let passed = 0;
    for (const kind of KINDS) {
      await live.settle(page, watch, "agent.html");
      const now = new Date();
      const sheet = live.sheetAt(user, now);
      const reply = await live.ask(page, watch, QUESTIONS[kind]);
      const found = matchNamed(reply.text, reply.cards, sheet.kinds);
      const these = live.preconditionProblems(sheet, user.local, now).concat(live.harnessProblems(reply), kindProblems(kind, found, sheet.kinds));
      if (kind === "suggested") these.push(...picksProblems(appSheetIds, shown, found.suggested));
      const cardIds = reply.cards.filter((c) => c.kind === "event").map((c) => c.commitmentId);
      const line = LABEL[kind] + ": status " + reply.novaStatus + "; named " + countsLine(found) + "; event cards " + (cardIds.join(", ") || "none");
      console.log("asked: " + line + (these.length ? "\n  FAIL " + these.join("\n  FAIL ") : "\n  pass"));
      if (!these.length) passed++;
      problems.push(...these);
      lines.push(line);
    }
    problems.push(...live.writeProblems(watch.requests), ...watch.errors.map((e) => "page error: " + e));
    lines.push("events.html swipe cards: " + shown.length + ", matching the sheet's suggested ids", "writes that reached the network: 0",
      "run at: " + new Date().toISOString());
    console.log("event-kinds: " + passed + "/4 pass");
  } finally {
    await close();
  }
  assert.deepEqual(problems, [], "the four kinds failed");
  live.writeEvidence(dir, "event-kinds.txt", live.evidenceText("event-kinds: 4/4 pass", problems, lines));
});
