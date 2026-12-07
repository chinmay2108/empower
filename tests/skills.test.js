/* skills.test.js: Nova's skills (supabase/functions/nova/skills.js).
   route(text, friends) picks one playbook from the user's question with no
   model call, or null. Pure, no network. The five event-kinds questions and
   "Tell me a joke" are pinned here: the ones that must stay as they are, and
   the one ("What's on this week?") that is a whats-coming-up phrase by design. */

process.env.TZ = "America/New_York";   // windows are New York time (the function gets it from ny-date.js)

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

test("SKILLS is data: five stable ids, each with a name, triggers (or the friend rule) and a playbook", () => {
  assert.deepEqual(skills.SKILLS.map((s) => s.id).sort(), ["advice", "check-in", "find-something", "plan-with-friend", "whats-coming-up"]);
  assert.equal(skills.SKILLS[0].id, "check-in");
  assert.equal(skills.SKILLS[1].id, "advice");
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

for (const phrase of [
  "How do I make friends in a new city?",
  "what do I say to Jada after choir?",
  "any tips for keeping in touch with people?",
  "how can i get closer to Aaron"
]) {
  test("advice takes priority over plans: " + JSON.stringify(phrase), () => {
    assert.equal(id(phrase), "advice");
  });
}

for (const phrase of [
  "ugh I'm so tired, I don't think I'm going to make it tonight",
  "can't make it tonight, I'm sick",
  "I'm nervous about seeing Jada tomorrow",
  "too tired for choir tomorrow",
  "honestly I'm kind of nervous, I don't really know anyone there",
  "trivia felt awkward last week",
  "I'm nervous, any tips?"
]) {
  test("check-in takes priority: " + JSON.stringify(phrase), () => {
    assert.equal(id(phrase), "check-in");
  });
}

for (const phrase of [
  "I think I'm going to bail on trivia",
  "I'm not going to make it tonight",
  "I can't go to choir",
  "I want to cancel on Jada",
  "I'm going to flake on Thursday",
  "I'm going to skip it",
  "I really don't want to go"
]) {
  test("bail-triage triggers route to check-in: " + JSON.stringify(phrase), () => {
    assert.equal(id(phrase), "check-in");
  });
}

test("check-in playbook is the bail-triage workflow, in order, with each step's anchor words", () => {
  const p = skills.SKILLS.find((s) => s.id === "check-in").playbook;
  const anchors = [
    /Reason first/, /ONE question/,
    /Transportation/, /leave-by/, /Never invent a train line/i,
    /Tired/, /first hour/,
    /Nervous/, /FRIENDS/,
    /Money/,
    /Real reasons/,
    /three times in a row/i, /Count your own earlier pushes/,
    /Graceful exit/, /apolog/i, /offer to set up the next one/i, /next session/i,
    /nothing is signed up/i
  ];
  let last = -1;
  anchors.forEach((a) => assert.match(p, a, String(a)));
  ["Reason first", "Transportation", "Tired", "Nervous", "Money", "Real reasons", "three times in a row", "Graceful exit"].forEach((w) => {
    const at = p.indexOf(w);
    assert.ok(at > last, w + " out of order");
    last = at;
  });
  assert.ok(!/study|researcher/i.test(p.replace(/no study names/i, "")), "no study names");
});

test("event playbooks defer to coaching when the user is not asking for plans", () => {
  ["plan-with-friend", "whats-coming-up", "find-something"].forEach((sid) => {
    assert.ok(skills.SKILLS.find((s) => s.id === sid).playbook.startsWith("Use this playbook only if the user is asking"), sid);
  });
});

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
  assert.ok(book("find-something").includes("No question, no offer."));
});

/* ---------- time windows ---------- */

const at = (iso) => new Date(iso).getTime();
const win = (text, nowIso) => {
  const w = skills.timeWindow(text, new Date(nowIso));
  return w && { from: at(w.from), to: at(w.to), label: w.label };
};

test("timeWindow: this weekend asked on Sunday 6:15 PM runs from now to Sunday midnight", () => {
  const w = win("Find me something fun and cheap to do this weekend.", "2026-12-06T18:15:00-05:00");
  assert.deepEqual(w, { from: at("2026-12-06T18:15:00-05:00"), to: at("2026-12-07T00:00:00-05:00"), label: "this weekend" });
});

test("timeWindow: this weekend asked on Friday 5 PM or Saturday starts now; before Friday 5 PM it starts next Friday 5 PM", () => {
  assert.equal(win("this weekend?", "2026-12-04T17:00:00-05:00").from, at("2026-12-04T17:00:00-05:00"));
  assert.equal(win("weekend plans", "2026-12-05T10:00:00-05:00").from, at("2026-12-05T10:00:00-05:00"));
  const wed = win("What could Aaron and I do this weekend?", "2026-12-09T12:00:00-05:00");
  assert.deepEqual(wed, { from: at("2026-12-11T17:00:00-05:00"), to: at("2026-12-14T00:00:00-05:00"), label: "this weekend" });
  assert.equal(win("this weekend", "2026-12-11T16:59:00-05:00").from, at("2026-12-11T17:00:00-05:00"));
});

test("timeWindow: tonight runs to 4 AM, today to midnight, tomorrow is the whole next day; no time word is no window", () => {
  assert.deepEqual(win("I'm bored, what should I do tonight?", "2026-12-05T23:30:00-05:00"),
    { from: at("2026-12-05T23:30:00-05:00"), to: at("2026-12-06T04:00:00-05:00"), label: "tonight" });
  assert.deepEqual(win("anything today?", "2026-12-05T09:00:00-05:00"),
    { from: at("2026-12-05T09:00:00-05:00"), to: at("2026-12-06T00:00:00-05:00"), label: "today" });
  assert.deepEqual(win("what about tomorrow", "2026-12-05T09:00:00-05:00"),
    { from: at("2026-12-06T00:00:00-05:00"), to: at("2026-12-07T00:00:00-05:00"), label: "tomorrow" });
  assert.equal(skills.timeWindow("Tell me a joke", new Date("2026-12-05T09:00:00-05:00")), null);
  assert.equal(skills.timeWindow("What's coming up this week?", new Date("2026-12-05T09:00:00-05:00")), null);
  assert.equal(skills.timeWindow(undefined, new Date("2026-12-05T09:00:00-05:00")), null);
});

test("route: carries the window, for a skill or not (null when no skill)", () => {
  const now = new Date("2026-12-06T18:15:00-05:00");
  const r = skills.route("Find me something fun and cheap to do this weekend.", FRIENDS, now);
  assert.equal(r.window.label, "this weekend");
  assert.equal(skills.route("What's coming up for me this week?", FRIENDS, now).window, null);
  assert.equal(skills.route("Tell me a joke", FRIENDS, now), null);
});

test("playbooks: find-something and plan-with-friend say to pick only inside an asked window and offer the nearest after it, labelled", () => {
  ["find-something", "plan-with-friend"].forEach((sid) => {
    const p = skills.SKILLS.find((s) => s.id === sid).playbook;
    assert.match(p, /asked about/);
    assert.match(p, /only events inside/i);
    assert.match(p, /nearest/i);
  });
});

test("check-in: a plain no does not end the triage before three pushes", () => {
  const p = skills.SKILLS.find((s) => s.id === "check-in").playbook;
  assert.ok(p.includes("A plain no with no new reason"));
  assert.ok(p.includes("until you have pushed three times"));
});

test("check-in: tired is not a real reason, it gets the pushes", () => {
  const p = skills.SKILLS.find((s) => s.id === "check-in").playbook;
  assert.ok(p.includes("Being tired, wiped or exhausted is NOT a real reason"));
});

test("basics: no playbook asks Nova to end on a question, and the persona bans closing offers and invented counts", () => {
  global.window = global;
  require("../supabase/functions/nova/persona.js");
  const P = window.Empower.novaPersona.PERSONA;
  for (const k of window.Empower.novaSkills.SKILLS) assert.ok(!/End with (at most )?one short question/.test(k.playbook), k.id);
  assert.match(P, /Never end with an offer/);
  assert.match(P, /Say "again", "twice", "in a row" or a number only when the sheet shows it/);
});
