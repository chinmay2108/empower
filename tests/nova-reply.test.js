/* nova-reply.test.js: the reply parser (js/nova-reply.js) turns the model
   adapter's thinking/text events into the contract's thinking, text and card
   events. The main case runs the real recorded Gaetway stream
   (tests/fixtures/model-stream-gaetway.txt) through the real adapter and the
   parser, with the fact sheet of the sample user Rick at the recording's
   fixed time. Time zone is set before any date is made, as the fact sheet
   needs. */

process.env.TZ = "America/New_York";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

global.window = global;
require("../supabase/functions/nova/model-adapter.js");
const model = global.window.Empower.novaModel;
const novaReply = require("../js/nova-reply.js");
const factSheet = require("../js/fact-sheet.js");
const GROUPS = require("../data/groups.js");
const POPULATION = require("../data/population.js");
const { sampleUser } = require("./contract/sample-user.js");

const FIXTURE = path.join(__dirname, "fixtures", "model-stream-gaetway.txt");
const NOW = new Date("2026-12-05T15:00:00-05:00");
const SHEET = factSheet.build({ snap: sampleUser("rick", NOW), groups: GROUPS, population: POPULATION, localEvents: [], now: NOW, lastSeenAt: null });
const KINDS = SHEET.kinds;
const SIGNED = KINDS.signedUp[0];                 // Sunday Game Night at Squarrel Cafe, commitment sample-next
const PAST = KINDS.past[0];
const FRIEND = KINDS.friends[0];

const text = (t) => ({ kind: "text", text: t });
const thinking = (t) => ({ kind: "thinking", text: t });
const texts = (events) => events.filter((e) => e.type === "text").map((e) => e.text);
const cards = (events) => events.filter((e) => e.type === "card").map((e) => e.card);
const logger = () => { const calls = []; const fn = (name, details) => calls.push({ name, details }); fn.calls = calls; return fn; };
const parse = (events, extra) => novaReply.parseAll(events, { kinds: KINDS, signedUp: KINDS.signedUp, log: logger(), ...(extra || {}) });

/* The real adapter, fed the recorded stream through a stubbed fetch. */
async function recordedAdapterEvents() {
  const raw = fs.readFileSync(FIXTURE, "utf8");
  const env = { GAETWAY_AUTHORIZATION: "gae" + "tway-" + "k".repeat(30), OPENROUTER_API_KEY: "sk" + "-or-v1-" + "o".repeat(40) };
  const deps = {
    env,
    fetch: async () => new Response(raw, { status: 200, headers: { "content-type": "text/event-stream" } }),
    setTimeout: () => ({}), clearTimeout: () => {}
  };
  const events = [];
  for await (const e of model.stream({ messages: [{ role: "user", content: "What's coming up for me this week?" }] }, deps)) events.push(e);
  return events;
}

/* ---------- the recorded fixture ---------- */

test("the sheet for Rick has the signed-up Squarrel Cafe session the recording names", () => {
  assert.equal(SIGNED.id, "sample-next");
  assert.equal(SIGNED.title, "Sunday Game Night at Squarrel Cafe");
});

test("the recorded Gaetway reply: thinking first, no empty or marker-carrying text, a progress card, then one backfilled event card", async () => {
  const adapterEvents = await recordedAdapterEvents();
  const out = parse(adapterEvents);

  const firstText = out.findIndex((e) => e.type === "text");
  const lastThinking = out.map((e) => e.type).lastIndexOf("thinking");
  assert.ok(out.some((e) => e.type === "thinking"), "no thinking event");
  assert.ok(lastThinking < firstText, "thinking must come before any text");

  texts(out).forEach((t) => assert.ok(t.length > 0 && t.trim() !== "", "an empty text event: " + JSON.stringify(t)));
  texts(out).forEach((t) => assert.ok(!/\[\[|\]\]/.test(t), "a marker reached the text: " + t));

  const all = cards(out);
  assert.deepEqual(all.filter((c) => c.kind === "progress"), [{ kind: "progress" }], "one progress card");
  const events = all.filter((c) => c.kind === "event");
  assert.deepEqual(events, [{ kind: "event", commitmentId: SIGNED.id }], "exactly one event card: the signed-up session");

  const lastCard = out.map((e) => e.type).lastIndexOf("card");
  const lastText = out.map((e) => e.type).lastIndexOf("text");
  assert.equal(out[lastCard].card.kind, "event");
  assert.ok(lastCard > lastText, "the backfilled card comes after the text");

  const joined = texts(out).join("");
  assert.ok(joined.startsWith("Coming up this week:"), "leading whitespace left by the marker is dropped: " + JSON.stringify(joined.slice(0, 30)));
  assert.ok(joined.includes(SIGNED.title));
  assert.ok(joined.endsWith("out of date."), "trailing whitespace is not sent");
});

test("the parser never changes the model's words: text is the reply minus its markers", async () => {
  const adapterEvents = await recordedAdapterEvents();
  const reply = adapterEvents.filter((e) => e.kind === "text").map((e) => e.text).join("");
  const expected = reply.replace(/\[\[[^\]]*\]\]/g, "").trim();
  assert.equal(texts(parse(adapterEvents)).join(""), expected);
});

/* ---------- unknown ids and markers ---------- */

test("an unknown event id and an unknown friend id: no card, both logged, nothing of the marker reaches the text", () => {
  const log = logger();
  const out = parse([text("Hi [[event:nope]] and [[friend:u999x]] there.")], { log });
  assert.deepEqual(cards(out), []);
  assert.equal(texts(out).join(""), "Hi  and  there.");
  assert.deepEqual(log.calls.map((c) => c.details), [{ kind: "event", id: "nope" }, { kind: "friend", id: "u999x" }]);
  log.calls.forEach((c) => assert.match(c.name, /nova_reply/));
});

test("a marker of an unknown kind is dropped and logged; it never reaches the text", () => {
  const log = logger();
  const out = parse([text("See [[venue:xyz]] now")], { log });
  assert.deepEqual(cards(out), []);
  assert.ok(!/\[\[|\]\]/.test(texts(out).join("")));
  assert.equal(log.calls.length, 1);
  assert.equal(log.calls[0].details.marker, "venue:xyz");
});

test("known ids make cards: a past event, a signed-up event, a friend and progress, in the order written", () => {
  const out = parse([text("a [[event:" + PAST.id + "]] b [[friend:" + FRIEND.id + "]] c [[progress]] d [[event:" + SIGNED.id + "]]")]);
  assert.deepEqual(cards(out), [
    { kind: "event", commitmentId: PAST.id }, { kind: "friend", personId: FRIEND.id },
    { kind: "progress" }, { kind: "event", commitmentId: SIGNED.id }
  ]);
  assert.deepEqual(out.map((e) => e.type), ["text", "card", "text", "card", "text", "card", "text", "card"]);
});

test("the same card twice is one card", () => {
  const out = parse([text("[[progress]] and again [[progress]] and [[friend:" + FRIEND.id + "]] [[friend:" + FRIEND.id + "]]")]);
  assert.deepEqual(cards(out), [{ kind: "progress" }, { kind: "friend", personId: FRIEND.id }]);
});

test("a marker split across chunks yields one friend card", () => {
  const out = parse([text("Say hi to "), text("[[fri"), text("end:" + FRIEND.id + "]]"), text(" soon.")]);
  assert.deepEqual(cards(out), [{ kind: "friend", personId: FRIEND.id }]);
  assert.equal(texts(out).join(""), "Say hi to  soon.");
  assert.ok(!texts(out).some((t) => /\[|\]/.test(t)), "no half marker reached the text");
});

test("a marker split one character at a time, including a lone [ and ] at chunk ends", () => {
  const s = "x [[event:" + SIGNED.id + "]] y";
  const out = parse(s.split("").map(text));
  assert.deepEqual(cards(out), [{ kind: "event", commitmentId: SIGNED.id }]);
  assert.equal(texts(out).join(""), "x  y");
});

test("single brackets are ordinary text, even at a chunk edge", () => {
  const out = parse([text("see [1"), text("] and [a"), text("] done")]);
  assert.equal(texts(out).join(""), "see [1] and [a] done");
});

test("a stray ]] or an opener that never closes never reaches the text, and the unclosed one is logged at the end", () => {
  const log = logger();
  const out = parse([text("one ]] two [[event:"), text(SIGNED.id)], { log });
  assert.ok(!/\[\[|\]\]/.test(texts(out).join("")));
  assert.equal(texts(out).join(""), "one  two");
  assert.deepEqual(cards(out), []);
  assert.equal(log.calls.length, 1);
});

test("an opener that runs on without closing is plain reply text once it is too long to be a marker", () => {
  const long = "[[" + "a".repeat(300);
  const out = parse([text("start "), text(long), text(" end")]);
  assert.ok(!/\[\[|\]\]/.test(texts(out).join("")));
  assert.ok(texts(out).join("").includes("a".repeat(300)));
  assert.ok(texts(out).join("").endsWith(" end"));
});

/* ---------- text shape ---------- */

test("no text event is empty or whitespace only, and the reply neither starts nor ends in whitespace", () => {
  const out = parse([text(""), text("\n\n"), text("[[progress]]"), text("\n"), text("Hello"), text(" \n"), text(""), text("world"), text("\n\n  ")]);
  texts(out).forEach((t) => assert.ok(t.trim() !== "", JSON.stringify(t)));
  assert.equal(texts(out).join(""), "Hello \nworld");
});

test("a reply of only whitespace and markers has no text event", () => {
  const out = parse([text(" [[progress]]\n")]);
  assert.deepEqual(out, [{ type: "card", card: { kind: "progress" } }]);
});

test("thinking passes through as thinking, empty chunks dropped", () => {
  const out = parse([thinking(""), thinking("\nThe user "), thinking("asks."), text("Hi")]);
  assert.deepEqual(out.map((e) => e.type), ["thinking", "thinking", "text"]);
  assert.equal(out.filter((e) => e.type === "thinking").map((e) => e.text).join(""), "The user asks.");
});

test("the adapter's done event is ignored; any other event kind throws a message that names it", () => {
  assert.deepEqual(parse([{ kind: "done", provider: "gaetway", model: "m" }]), []);
  assert.throws(() => parse([{ kind: "tool", text: "x" }]), /unknown event kind "tool"/);
  assert.throws(() => parse([{ kind: "text" }]), /text must be a string/);
  assert.throws(() => novaReply.createParser({}), /kinds/);
  assert.throws(() => novaReply.createParser(), /kinds/);
});

test("push after end throws; end twice returns nothing the second time", () => {
  const p = novaReply.createParser({ kinds: KINDS });
  p.push(text("hi"));
  p.end();
  assert.deepEqual(p.end(), []);
  assert.throws(() => p.push(text("more")), /after end/);
});

/* ---------- the card backfill rule ---------- */

test("no marker and no signed-up title in the text: no card", () => {
  const out = parse([text("You have nothing signed up that I can see."), thinking("Rick is signed up for " + SIGNED.title)]);
  assert.deepEqual(cards(out), []);
});

test("a title that only the thinking or the question carries never backfills", () => {
  // The parser is never given the question. The thinking names the title; the reply does not.
  const out = parse([thinking("They asked about " + SIGNED.title + "."), text("I don't have that on your sheet.")]);
  assert.deepEqual(cards(out), []);
});

test("the reply naming the signed-up title, with no card: one event card is appended after the text", () => {
  const out = parse([text("You're going to " + SIGNED.title + " on Sunday.")]);
  assert.deepEqual(out.map((e) => e.type), ["text", "card"]);
  assert.deepEqual(cards(out), [{ kind: "event", commitmentId: SIGNED.id }]);
});

test("the title can split across chunks and still counts", () => {
  const out = parse([text("You're going to Sunday Game "), text("Night at Squar"), text("rel Cafe.")]);
  assert.deepEqual(cards(out), [{ kind: "event", commitmentId: SIGNED.id }]);
});

test("backfill does not fire when the event card was already emitted by a marker", () => {
  const out = parse([text("You're going to " + SIGNED.title + " [[event:" + SIGNED.id + "]].")]);
  assert.deepEqual(cards(out), [{ kind: "event", commitmentId: SIGNED.id }]);
});

test("backfill matches the exact title only: a different case or a partial title does not fire", () => {
  assert.deepEqual(cards(parse([text("sunday game night at squarrel cafe")])), []);
  assert.deepEqual(cards(parse([text("Sunday Game Night at the park")])), []);
});

test("backfill is for signed-up sessions, not past ones: a past title never makes a card", () => {
  const pastOnly = { ...KINDS, signedUp: [] };
  const out = novaReply.parseAll([text("You went to " + PAST.title + " last week.")], { kinds: pastOnly });
  assert.deepEqual(cards(out), []);
});

test("two signed-up sessions with one title: one card, the soonest; none when either already has a card", () => {
  const twin = [{ id: "c-soon", title: "Chess Night" }, { id: "c-later", title: "Chess Night" }, { id: "c-other", title: "Pottery" }];
  const kinds = { ...KINDS, signedUp: twin };
  assert.deepEqual(cards(novaReply.parseAll([text("Chess Night and Pottery")], { kinds })), [
    { kind: "event", commitmentId: "c-soon" }, { kind: "event", commitmentId: "c-other" }
  ]);
  assert.deepEqual(cards(novaReply.parseAll([text("Chess Night [[event:c-later]]")], { kinds })), [{ kind: "event", commitmentId: "c-later" }]);
});

/* ---------- leading thinking ---------- */

test("leadingThinking comes first, in order, before the model's own thinking", () => {
  const lines = ["Read your 1 upcoming event.", "Checked your 2 friends."];
  const out = parse([thinking("Model thought."), text("Hi")], { leadingThinking: lines });
  assert.deepEqual(out.slice(0, 3), [
    { type: "thinking", text: lines[0] }, { type: "thinking", text: lines[1] }, { type: "thinking", text: "Model thought." }
  ]);
  assert.equal(out[3].type, "text");
});

test("leadingThinking is emitted once, by start() if called, else with the first push; and with an empty reply, by end()", () => {
  const lines = ["Read your sheet."];
  const p = novaReply.createParser({ kinds: KINDS, leadingThinking: lines });
  assert.deepEqual(p.start(), [{ type: "thinking", text: lines[0] }]);
  assert.deepEqual(p.start(), []);
  assert.deepEqual(p.push(text("Hi")), [{ type: "text", text: "Hi" }]);

  const q = novaReply.createParser({ kinds: KINDS, leadingThinking: lines });
  assert.deepEqual(q.end(), [{ type: "thinking", text: lines[0] }]);
});

test("leadingThinking must be an array of non-empty strings", () => {
  assert.throws(() => novaReply.createParser({ kinds: KINDS, leadingThinking: "one line" }), /leadingThinking/);
  assert.throws(() => novaReply.createParser({ kinds: KINDS, leadingThinking: [""] }), /leadingThinking/);
});

/* ---------- purity ---------- */

test("parseAll is the same as push for each event then end, and does not change its input", () => {
  const events = [thinking("t"), text("Hello [[fri"), text("end:" + FRIEND.id + "]] and " + SIGNED.title)];
  const before = JSON.stringify(events);
  const p = novaReply.createParser({ kinds: KINDS, signedUp: KINDS.signedUp });
  const stepwise = [];
  events.forEach((e) => stepwise.push(...p.push(e)));
  stepwise.push(...p.end());
  assert.deepEqual(parse(events), stepwise);
  assert.equal(JSON.stringify(events), before);
});
