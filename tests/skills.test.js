/* skills.test.js: Nova's skills (supabase/functions/nova/skills.js).
   route(text, friends) picks one playbook from the user's question with no
   model call, or null. Pure, no network. The five event-kinds questions and
   "Tell me a joke" are pinned here: the ones that must stay as they are, and
   the one ("What's on this week?") that is a whats-coming-up phrase by design. */

const test = require("node:test");
const assert = require("node:assert/strict");

global.window = global;
require("../supabase/functions/nova/skills.js");
const skills = global.window.Empower.novaSkills;

const FRIENDS = [
  { id: "u1", firstName: "Aaron", sharedInterests: ["games", "trivia"] },
  { id: "u2", firstName: "Jada", sharedInterests: ["board games", "music"] },
  { id: "u3", firstName: "Sam", sharedInterests: [] }
];
const id = (text, friends) => { const r = skills.route(text, friends === undefined ? FRIENDS : friends); return r ? r.id : null; };

const DEMO = [
  ["whats-coming-up", ["What's coming up for me this week?", "What do I have on my schedule?", "Anything upcoming for me?"]],
  ["plan-with-friend", ["I want to see Jada — what should we go to together?", "What could Aaron and I do this weekend?", "Jada and I want to hang out, any ideas?"]],
  ["find-something", ["Find me something fun and cheap to do this weekend.", "I'm bored, what should I do tonight?", "Any good comedy shows around?"]]
];

test("SKILLS is data: three stable ids, each with a name, triggers (or the friend rule) and a playbook", () => {
  assert.deepEqual(skills.SKILLS.map((s) => s.id).sort(), ["find-something", "plan-with-friend", "whats-coming-up"]);
  skills.SKILLS.forEach((s) => {
    assert.ok(typeof s.name === "string" && s.name.length > 0, s.id);
    assert.ok(typeof s.playbook === "string" && s.playbook.length > 40, s.id);
    assert.ok(Array.isArray(s.triggers), s.id);
  });
  assert.ok(skills.SKILLS.find((s) => s.id === "whats-coming-up").triggers.includes("coming up"));
});

for (const [want, phrases] of DEMO) {
  for (const phrase of phrases) {
    test("route: " + JSON.stringify(phrase) + " -> " + want, () => {
      const r = skills.route(phrase, FRIENDS);
      assert.ok(r, "no skill routed");
      assert.equal(r.id, want);
      assert.equal(typeof r.name, "string");
      assert.equal(r.playbook, skills.SKILLS.find((s) => s.id === want).playbook);
      assert.ok(Array.isArray(r.terms));
    });
  }
}

test("no match: no skill, and null (not an empty skill)", () => {
  assert.equal(skills.route("Tell me a joke", FRIENDS), null);
  assert.equal(skills.route("", FRIENDS), null);
  assert.equal(skills.route(undefined, FRIENDS), null);
  assert.equal(skills.route("hello there", undefined), null);
});

test("the five T1.14 event-kinds questions: four route nowhere; \"What's on this week?\" is whats-coming-up, which adds no marker kind", () => {
  const four = [
    "Which past events have I been to? List only events that already happened, by their exact titles.",
    "What does the app suggest for me this week? List only the suggested picks, by their exact titles.",
    "What am I signed up for? List only the sessions I've signed up for, by their exact titles.",
    "What other local events are on this week that aren't in the app? List only those, by their exact titles."
  ];
  four.forEach((q) => assert.equal(id(q), null, q));
  assert.equal(id("What's on this week?"), "whats-coming-up");
  // Its playbook names the user's own sessions with their event markers, suggested ones in words, and lists no local event.
  const p = skills.route("What's on this week?", FRIENDS).playbook;
  assert.match(p, /\[\[event:ID\]\]/);
  assert.match(p, /SIGNED UP/);
  assert.match(p, /do not list/i);
});

test("the demo user's sheet words: friend names win, whole words only, either apostrophe", () => {
  assert.equal(id("what's on tonight?"), "whats-coming-up");                       // two skills match; whats-coming-up outranks find-something
  assert.equal(id("Jada and I: what's on this week for me?"), "plan-with-friend");  // plan-with-friend outranks both
  assert.equal(id("Whats on?"), "whats-coming-up");
  assert.equal(id("what’s on?"), "whats-coming-up");
  assert.equal(id("Jada's birthday is coming up"), "plan-with-friend");
  assert.equal(id("Jadae is a name"), null);                                         // not a whole word
  assert.equal(id("any art classes?"), "find-something");
  assert.equal(id("what is the weather today?"), null);                              // "art" is not inside "weather"... nor "run" in "prune"
  assert.equal(id("I like to prune trees"), null);
  assert.equal(id("Tell me about Aaron"), "plan-with-friend");
  assert.equal(id("Tell me about Aaron", []), null);                                  // no friends on the sheet
});

test("plan-with-friend: terms are that friend's shared interests (the first friend named wins); other skills have none", () => {
  assert.deepEqual(skills.route("I want to see Jada — what should we go to together?", FRIENDS).terms, ["board games", "music"]);
  assert.deepEqual(skills.route("Aaron or Jada, who is free?", FRIENDS).terms, ["games", "trivia"]);
  assert.deepEqual(skills.route("Jada or Aaron, who is free?", FRIENDS).terms, ["board games", "music"]);
  assert.deepEqual(skills.route("Sam and I want to meet up", FRIENDS).terms, []);   // nothing shared: nothing invented
  assert.deepEqual(skills.route("what's coming up", FRIENDS).terms, []);
  // the friend's own list is never handed out to be changed
  const r = skills.route("see Jada", FRIENDS);
  r.terms.push("x");
  assert.deepEqual(FRIENDS[1].sharedInterests, ["board games", "music"]);
});

test("every genre word and trigger in the brief routes", () => {
  ["comedy", "mahjong", "pickleball", "basketball", "volleyball", "sports", "art", "drawing", "music", "yoga", "book", "trivia", "games", "dance", "run"]
    .forEach((w) => assert.equal(id("any " + w + " this month?"), "find-something", w));
  ["find me", "something to do", "something fun", "anything fun", "what should i do", "bored", "tonight", "this weekend"]
    .forEach((t) => assert.equal(id("so " + t + " please"), "find-something", t));
  ["coming up", "what's on", "whats on", "upcoming", "my week", "this week for me", "what do i have", "my plans", "my schedule"]
    .forEach((t) => assert.equal(id("so " + t + " please"), "whats-coming-up", t));
});

test("playbooks hold the shape the brief asks for", () => {
  const book = (i) => skills.SKILLS.find((s) => s.id === i).playbook;
  assert.match(book("whats-coming-up"), /120 words/);
  assert.match(book("whats-coming-up"), /2 /);
  assert.match(book("plan-with-friend"), /exactly 2 options/i);
  assert.match(book("plan-with-friend"), /\[\[friend:ID\]\]/);
  assert.match(book("plan-with-friend"), /invite/i);
  assert.match(book("plan-with-friend"), /never invent/i);
  assert.match(book("find-something"), /exactly 3/i);
  assert.ok(book("find-something").includes("Want more like these?"));
});
