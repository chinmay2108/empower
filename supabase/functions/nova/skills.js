/* ==========================================================================
   skills.js: Nova's skills, three playbooks a question can pick

   Empower.novaSkills = { SKILLS, route(text, friends) }.
   A skill is a playbook: how to shape the reply to one kind of question, so a
   demo question always comes out the same, well-shaped way. route() reads the
   question with plain rules (no model call, no added time) and returns the
   one playbook to append to the rules for that call, or null. No match means
   no skill, and the messages are exactly what they were before skills.

   route(text, friends) -> { id, name, playbook, terms } | null
     text     what the user typed
     friends  [{ id, firstName, sharedInterests }], the sheet's friends
              (Empower.factSheet.build(...).friends)
     terms    extra words for picking local events: the named friend's shared
              interests for plan-with-friend, [] for the others

   When several skills match the order is the order of SKILLS: plan-with-friend,
   then whats-coming-up, then find-something. A trigger is a whole word or
   phrase, case and punctuation ignored. Pure: no Deno, no network.
   ========================================================================== */

var Empower = typeof window !== "undefined" ? (window.Empower = window.Empower || {}) : {};

Empower.novaSkills = (function () {
  /* In priority order. Ids are stable: logs and the live check use them. */
  var SKILLS = [
    {
      id: "plan-with-friend",
      name: "Plan something with a friend",
      friend: true,   // routes on a friend's first name from the FRIENDS section, not on trigger phrases
      triggers: [],
      playbook: [
        "The user wants to do something with a friend named on the FRIENDS section. Answer in this order:",
        "1. Name the friend once, with their [[friend:ID]] marker exactly as the sheet writes it, and say what you two share: only what their FRIENDS line shows (shares:, sessions together, met at). Never invent an interest or a history the sheet does not show.",
        "2. Give exactly 2 options, each on its own line:",
        "   (a) one session that fits both of you: from SIGNED UP (with its [[event:ID]] marker) or from SUGGESTED THIS WEEK (in words, no marker), at its day, time and place;",
        "   (b) one event from OTHER LOCAL EVENTS that matches a shared interest, in words: title, day, time, place, price and link, as the sheet writes them. If none matches a shared interest, say so instead of picking another.",
        "3. End with one ready-to-send invite line in quotation marks, written as the user speaking to the friend."
      ].join("\n")
    },
    {
      id: "whats-coming-up",
      name: "What's coming up",
      triggers: ["coming up", "what's on", "whats on", "upcoming", "my week", "this week for me", "what do i have", "my plans", "my schedule"],
      playbook: [
        "The user wants to know what is coming up. Answer in this order, in at most about 120 words:",
        "1. The user's SIGNED UP sessions in the time asked (this week if they did not say), one per line with day, time, place, the leave-by time and its [[event:ID]] marker exactly as the sheet writes it. If there are none, say so.",
        "2. At most 2 of the SUGGESTED THIS WEEK picks, in words (no marker), each with its one-line why from the sheet.",
        "3. One line saying there are local events too and offering to list them. Do not list any local event.",
        "End with one short question."
      ].join("\n")
    },
    {
      id: "find-something",
      name: "Find something to do",
      triggers: ["find me", "something to do", "something fun", "anything fun", "what should i do", "bored", "tonight", "this weekend",
        "comedy", "mahjong", "pickleball", "basketball", "volleyball", "sports", "art", "drawing", "music", "yoga", "book", "trivia", "games", "dance", "run"],
      playbook: [
        "The user wants something to do. Answer in this order:",
        "1. Exactly 3 picks that fit what they asked, from OTHER LOCAL EVENTS (or from SUGGESTED THIS WEEK if those fit better). Choose free and cheap ones before dearer ones, and list them in the sheet's order. One line each: title · day time · place · price · link, as the sheet writes them (a suggested pick has no price or link: title · day time · place). If fewer than 3 fit, give those and say so.",
        "2. One line saying where the listings come from (public event listings) and when they were last refreshed, from the last line of the sheet.",
        "End with: Want more like these?"
      ].join("\n")
    }
  ];

  /* Lowercase, every run of anything but letters and digits is one space, padded
     so a whole word or phrase is found by looking for " word ". */
  function squash(s) {
    return " " + String(s == null ? "" : s).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim() + " ";
  }

  function has(squashed, phrase) { return squashed.indexOf(squash(phrase)) !== -1; }

  /* The friend named first in the question, by first name, whole word. */
  function friendNamed(squashed, friends) {
    var best = null, bestAt = Infinity;
    (Array.isArray(friends) ? friends : []).forEach(function (f) {
      var name = f && f.firstName ? squash(f.firstName) : "";
      if (name.trim() === "") return;
      var at = squashed.indexOf(name);
      if (at !== -1 && at < bestAt) { best = f; bestAt = at; }
    });
    return best;
  }

  function matched(skill, squashed, friends) {
    if (skill.friend) {
      var f = friendNamed(squashed, friends);
      return f ? { terms: Array.isArray(f.sharedInterests) ? f.sharedInterests.slice() : [] } : null;
    }
    return skill.triggers.some(function (t) { return has(squashed, t); }) ? { terms: [] } : null;
  }

  function route(text, friends) {
    if (typeof text !== "string" || text.trim() === "") return null;
    var squashed = squash(text);
    for (var i = 0; i < SKILLS.length; i++) {
      var hit = matched(SKILLS[i], squashed, friends);
      if (hit) return { id: SKILLS[i].id, name: SKILLS[i].name, playbook: SKILLS[i].playbook, terms: hit.terms };
    }
    return null;
  }

  return { SKILLS: SKILLS, route: route };
})();

if (typeof module !== "undefined") { module.exports = Empower.novaSkills; }
