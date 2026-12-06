/* nova-check.test.js: offline tests for tests/live/nova-check.js. No key, no
   network: run with `node --test tests/live/nova-check.test.js`. Everything
   here is made up, and no token-shaped literal is written out: fake tokens are
   built at run time from parts. */

process.env.TZ = "America/New_York";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const check = require("./nova-check.js");
const lib = require("./nova-live-lib.js");

const KINDS = {
  past: [{ id: "c-past-1", title: "Thursday Trivia at Farm.One" }],
  suggested: [{ id: "g14@2026-12-07", title: "NYPL Monday Chess Club" }, { id: "g06@2026-12-10", title: "Learn & Play Board Games" }],
  signedUp: [{ id: "c-next", title: "Sunday Game Night at Squarrel Cafe" }],
  local: [{ id: "luma:evt-1", title: "Rooftop board games!" }],
  friends: [{ id: "u330", title: "Felix C." }]
};
const NOW = new Date("2026-12-05T15:00:00-05:00");
const SHEET = { kinds: KINDS, counts: { past: 1, suggested: 2, signedUp: 1, local: 1, friends: 1, progressGroups: 3 } };
const LOCAL_ROWS = [{ source: "luma", source_id: "evt-1", title: "Rooftop board games!", starts_at: "2026-12-06T18:00:00-05:00", is_free: false, min_price_cents: 1250 }];
const COMMITMENTS = [{ id: "c-past-1", startsAt: "2026-12-03T19:00:00-05:00" }, { id: "c-next", startsAt: "2026-12-06T14:30:00-05:00" }];

const VIEW = check.buildSheetView({ sheet: SHEET, localRows: LOCAL_ROWS, commitments: COMMITMENTS, now: NOW });

/* Q1 asks for suggested picks; it names one pick (right) and a signed-up session (wrong kind). */
const REPLY_1 = { status: 200, text: "Try NYPL Monday Chess Club on Monday. You also have Sunday Game Night at Squarrel Cafe.",
  cards: [], error: null, ttftMs: 1200, totalMs: 5400 };
/* Q2 asks for other local events; the reply names the local event by title and shows a card for the past event. */
const REPLY_2 = { status: 200, text: "Rooftop board games! is on Sunday.", cards: [{ kind: "event", commitmentId: "c-past-1" }],
  error: null, ttftMs: 900, totalMs: 4000 };

const RESULTS = [
  check.buildResult({ question: "What does the app suggest?", asked: ["suggested"], reply: REPLY_1, kinds: KINDS }),
  check.buildResult({ question: "Other local events?", asked: ["local"], reply: REPLY_2, kinds: KINDS })
];

/* The items of one list in the page: <ul class="list <name>" data-q="<n>"> ... </ul>. */
function listOf(html, q, name) {
  const m = new RegExp('<ul class="list ' + name + '" data-q="' + q + '">([\\s\\S]*?)</ul>').exec(html);
  assert.ok(m, "no " + name + " list for question " + q);
  return Array.from(m[1].matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)).map((x) => x[1]);
}

describe("offline: grading a reply", () => {
  it("found, wrong kind and not named, per question", () => {
    const r = RESULTS[0];
    assert.deepEqual(r.found.map((x) => [x.kind, x.title]), [["suggested", "NYPL Monday Chess Club"]]);
    assert.deepEqual(r.wrong.map((x) => [x.kind, x.title]), [["signedUp", "Sunday Game Night at Squarrel Cafe"]]);
    assert.deepEqual(r.notNamed.map((x) => [x.kind, x.title]), [["suggested", "Learn & Play Board Games"]]);
    assert.equal(r.ttftMs, 1200);
    assert.equal(r.totalMs, 5400);
  });
  it("a card names its item, and says how it was found", () => {
    const r = RESULTS[1];
    assert.deepEqual(r.found.map((x) => [x.kind, x.title, x.how]), [["local", "Rooftop board games!", "title"]]);
    assert.deepEqual(r.wrong.map((x) => [x.kind, x.title]), [["past", "Thursday Trivia at Farm.One"]]);
    assert.equal(r.wrong[0].how, "card c-past-1");
  });
  it("a question with no single kind lists everything named as found and judges nothing", () => {
    const r = check.buildResult({ question: "Anything?", asked: null, reply: REPLY_1, kinds: KINDS });
    assert.deepEqual(r.found.map((x) => x.kind).sort(), ["signedUp", "suggested"]);
    assert.deepEqual(r.wrong, []);
    assert.deepEqual(r.notNamed, []);
  });
  it("an error reply is kept with its message and next step", () => {
    const r = check.buildResult({ question: "Q", asked: ["past"], kinds: KINDS,
      reply: { status: 401, text: "", cards: [], error: { status: 401, message: "Sign in again", next_step: "Sign in from Me." }, ttftMs: null, totalMs: 80 } });
    assert.equal(r.error.status, 401);
    assert.equal(r.error.next_step, "Sign in from Me.");
    assert.deepEqual(r.found, []);
  });
  it("a card id on no kind is reported as wrong", () => {
    const r = check.buildResult({ question: "Q", asked: ["past"], kinds: KINDS,
      reply: { status: 200, text: "x", cards: [{ kind: "event", commitmentId: "c-gone" }], error: null, ttftMs: 1, totalMs: 2 } });
    assert.match(r.wrong.map((x) => x.title).join(), /c-gone/);
  });
});

describe("offline: what Nova can see", () => {
  it("groups by kind, with day and time, and a price for local events", () => {
    assert.deepEqual(VIEW.kinds.local, [{ title: "Rooftop board games!", when: "Sun, Dec 6, 6:00 PM", price: "from $12.50" }]);
    assert.equal(VIEW.kinds.past[0].when, "Thu, Dec 3, 7:00 PM");
    assert.equal(VIEW.kinds.signedUp[0].when, "Sun, Dec 6, 2:30 PM");
    assert.deepEqual(VIEW.kinds.friends.map((f) => f.title), ["Felix C."]);
    assert.deepEqual(VIEW.counts, SHEET.counts);
  });
  it("price: free, from, unknown", () => {
    assert.equal(check.priceLabel({ is_free: true }), "free");
    assert.equal(check.priceLabel({ is_free: false, min_price_cents: 2000 }), "from $20");
    assert.equal(check.priceLabel({ is_free: false }), "price unknown");
  });
  it("lists no ids beyond card ids", () => {
    const text = check.renderText(VIEW, []);
    assert.doesNotMatch(text, /luma:evt-1|g14@|u330/);
  });
});

describe("offline: the report page", () => {
  const html = check.renderReport(VIEW, RESULTS);
  it("puts each title in the right list", () => {
    assert.deepEqual(listOf(html, 0, "found").map((s) => /NYPL Monday Chess Club/.test(s)), [true]);
    assert.deepEqual(listOf(html, 0, "wrong").map((s) => /Sunday Game Night at Squarrel Cafe/.test(s)), [true]);
    assert.deepEqual(listOf(html, 0, "notnamed").map((s) => /Learn &amp; Play Board Games/.test(s)), [true]);
    assert.match(listOf(html, 1, "found")[0], /Rooftop board games!/);
    assert.match(listOf(html, 1, "wrong")[0], /Thursday Trivia at Farm\.One/);
    assert.match(listOf(html, 1, "notnamed").join(" ") || "none", /none|^$/);
  });
  it("shows the data by kind on the left and the timings on the right", () => {
    assert.match(html, /<aside[\s\S]*Past events[\s\S]*Thursday Trivia at Farm\.One[\s\S]*<\/aside>/);
    assert.match(html, /from \$12\.50/);
    assert.match(html, /first text 1\.2 s/);
    assert.match(html, /total 5\.4 s/);
  });
  it("is plain HTML with inline CSS and no script", () => {
    assert.match(html, /^<!doctype html>/i);
    assert.match(html, /<style>/);
    assert.doesNotMatch(html, /<script|<link |src=/i);
  });
  it("escapes HTML in a title, a reply and an error", () => {
    const evil = { past: [{ title: "<script>alert(1)</script>" }], suggested: [{ title: "A & B <b>" }], signedUp: [], local: [], friends: [] };
    const view = check.buildSheetView({ sheet: { kinds: Object.assign({}, KINDS, { past: [{ id: "c1", title: "<script>alert(1)</script>" }] }), counts: SHEET.counts }, localRows: [], commitments: [], now: NOW });
    const r = check.buildResult({ question: "<img onerror=x>", asked: ["past"], kinds: { past: [{ id: "c1", title: "<script>alert(1)</script>" }], suggested: evil.suggested, signedUp: [], local: [], friends: [] },
      reply: { status: 200, text: "<script>alert(1)</script> and <i>more</i>", cards: [], error: { status: 500, message: "<b>bad</b>", next_step: "<u>retry</u>" }, ttftMs: 1, totalMs: 2 } });
    const page = check.renderReport(view, [r]);
    assert.doesNotMatch(page, /<script|<img|<b>|<i>|<u>/);
    assert.match(page, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.match(page, /A &amp; B|&lt;b&gt;bad&lt;\/b&gt;/);
  });
  it("carries no token-shaped string, whatever the data holds", () => {
    const jwt = "eyJ" + "a".repeat(24) + "." + "b".repeat(24) + "." + "c".repeat(24);
    const secret = "sb_" + "secret_" + "f".repeat(31);
    const publishable = "sb_" + "publishable_" + "e".repeat(24);
    const mail = "daniel" + "@" + "example" + ".com";
    const view = check.buildSheetView({ sheet: { kinds: Object.assign({}, KINDS, { past: [{ id: "c1", title: "Token " + jwt }] }), counts: SHEET.counts }, localRows: [], commitments: [], now: NOW });
    const r = check.buildResult({ question: "Q " + secret, asked: ["past"], kinds: KINDS,
      reply: { status: 200, text: jwt + " " + publishable + " Bearer " + jwt + " " + mail, cards: [], error: { status: 500, message: secret, next_step: "Bearer " + jwt }, ttftMs: 1, totalMs: 2 } });
    for (const out of [check.renderReport(view, [r]), check.renderText(view, [r])]) {
      assert.doesNotMatch(out, /eyJ[A-Za-z0-9_-]{10,}/);
      assert.doesNotMatch(out, /sb_(secret|publishable)_[A-Za-z0-9_-]{8,}/);
      assert.doesNotMatch(out, /Bearer\s+\S/);
      assert.ok(out.indexOf(mail) === -1, "an email reached the output");
    }
  });
  it("its text twin carries the same three lists", () => {
    const text = check.renderText(VIEW, RESULTS);
    assert.match(text, /Found[\s\S]*✓ suggested this week: NYPL Monday Chess Club/);
    assert.match(text, /Wrong kind[\s\S]*✗ signed up: Sunday Game Night at Squarrel Cafe/);
    assert.match(text, /Not named[\s\S]*suggested this week: Learn & Play Board Games/);
    assert.match(text, /first text 1\.2 s, total 5\.4 s/);
  });
});

describe("offline: the stream and the command line", () => {
  it("the SSE reader joins events split across chunks", () => {
    const p = check.createSseParser();
    const a = p.push('event: thinking\ndata: {"text":"Rea');
    const b = p.push('ding."}\n\nevent: text\ndata: {"text":"Hi"}\n\nevent: do');
    const c = p.push("ne\ndata: {}\n\n");
    assert.deepEqual(a, []);
    assert.deepEqual(b.map((e) => e.type), ["thinking", "text"]);
    assert.deepEqual(c, [{ type: "done", data: {} }]);
    assert.deepEqual(b[1].data, { text: "Hi" });
  });
  it("collectReply turns events into text, cards, a first-text time and an error event", () => {
    const stamped = [
      { t: 100, type: "thinking", data: { text: "x" } }, { t: 400, type: "text", data: { text: "Hello " } },
      { t: 500, type: "text", data: { text: "there" } }, { t: 600, type: "card", data: { kind: "event", commitmentId: "c-next" } },
      { t: 700, type: "done", data: {} }
    ];
    const r = check.collectReply(stamped, 0);
    assert.equal(r.text, "Hello there");
    assert.deepEqual(r.cards, [{ kind: "event", commitmentId: "c-next" }]);
    assert.equal(r.ttftMs, 400);
    assert.equal(r.error, null);
    const bad = check.collectReply([{ t: 50, type: "error", data: { message: "Model failed", next_step: "Try again." } }], 0);
    assert.deepEqual(bad.error, { status: 200, message: "Model failed", next_step: "Try again." });
  });
  it("parseArgs: repeated --ask, --out, and refusal of anything else", () => {
    assert.deepEqual(check.parseArgs(["--ask", "One?", "--ask", "Two?", "--out", "/tmp/x"]), { asks: ["One?", "Two?"], out: "/tmp/x" });
    assert.deepEqual(check.parseArgs([]), { asks: [], out: null });
    assert.throws(() => check.parseArgs(["--ask"]), /--ask needs a question/);
    assert.throws(() => check.parseArgs(["--nope"]), /Unknown option --nope/);
  });
  it("no SB_KEY: one line naming the run command", () => {
    assert.match(check.missingKeyMessage({}), /~\/\.claude\/bin\/mcp-run\.sh 6160ec7f-725f-443e-9924-b51601464e97 SB_KEY -- node tests\/live\/nova-check\.js/);
    assert.equal(check.missingKeyMessage({ SB_KEY: "set" }), null);
  });
  it("the default questions: five kinds questions and What's on this week?", () => {
    const qs = check.defaultQuestions();
    assert.equal(qs.length, 5);
    assert.equal(qs[qs.length - 1].text, "What's on this week?");
    assert.deepEqual(check.questionsFor([]).map((q) => q.text), qs.map((q) => q.text));
    assert.deepEqual(check.questionsFor(["Hi?"]), [{ text: "Hi?", asked: null }]);
  });
  it("--demo: parseArgs reads it, and the demo questions are the three phrases plus two paraphrases each, each with the skill it must route to", () => {
    assert.equal(check.parseArgs(["--demo"]).demo, true);
    assert.equal(check.parseArgs([]).demo, undefined);
    const qs = check.demoQuestions();
    assert.equal(qs.length, 9);
    assert.deepEqual(qs.map((q) => q.expectSkill), ["whats-coming-up", "whats-coming-up", "whats-coming-up", "plan-with-friend", "plan-with-friend", "plan-with-friend", "find-something", "find-something", "find-something"]);
    assert.equal(qs[0].text, "What's coming up for me this week?");
    assert.equal(qs[3].text, "I want to see Jada \u2014 what should we go to together?");
    assert.equal(qs[6].text, "Find me something fun and cheap to do this weekend.");
    assert.ok(qs.every((q) => q.asked === null));
    assert.equal(check.questionsFor([], true).length, 9);
    assert.equal(check.questionsFor(["Hi?"], true).length, 10);
    assert.equal(check.questionsFor([], false).length, 5);
  });
  it("--demo: routeFor runs the skill router on the text and the sheet's friends; the result line names the skill", () => {
    const friends = [{ id: "u1", firstName: "Jada", sharedInterests: ["music"] }];
    assert.equal(check.routeFor("I want to see Jada \u2014 what should we go to together?", friends), "plan-with-friend");
    assert.equal(check.routeFor("Tell me a joke", friends), "none");
    const r = check.buildResult({ question: "q", asked: null, reply: { status: 200, text: "hi", cards: [], error: null, ttftMs: 1, totalMs: 2 }, kinds: KINDS });
    assert.ok(!/Skill:/.test(check.renderResultText(r)), "the default run prints no skill line");
    assert.match(check.renderResultText(Object.assign({}, r, { skill: "find-something" })), /   Skill: find-something/);
  });
  it("the shared library still holds the matcher the live tests use", () => {
    assert.deepEqual(lib.matchNamed("You went to Thursday Trivia at Farm.One.", [], KINDS).past, ["c-past-1"]);
  });
});
