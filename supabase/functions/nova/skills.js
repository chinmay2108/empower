/* ==========================================================================
   skills.js: Nova's skills, five playbooks with check-in first

   Empower.novaSkills = { SKILLS, route(text, friends, now), timeWindow(text, now) }.
   A skill is a playbook: how to shape the reply to one kind of question, so a
   demo question always comes out the same, well-shaped way. route() reads the
   question with plain rules (no model call, no added time) and returns the
   one playbook to append to the rules for that call, or null. No match means
   no skill, and the messages are exactly what they were before skills.

   route(text, friends, now) -> { id, name, playbook, terms, window } | null
     text     what the user typed
     friends  [{ id, firstName, sharedInterests }], the sheet's friends
              (Empower.factSheet.build(...).friends)
     terms    extra words for picking local events: the named friend's shared
              interests for plan-with-friend, [] for the others
     window   timeWindow(text, now), or null

   timeWindow(text, now) -> { from, to, label } | null, for every question,
   skill or not: the time the user asked about, in New York time (the local
   getters and constructor of Date, which ny-date.js makes New York's in the
   function). from and to are ISO times. Words: tonight (now to 4 AM; to 4 AM
   today if it is before 4 AM), today (now to midnight), tomorrow (that whole
   day), weekend / this weekend (from now through Sunday midnight if now is
   Friday 5 PM or later through Sunday, else next Friday 5 PM to Sunday
   midnight). No such word: null.

   When several skills match the order is the order of SKILLS: check-in,
   then advice, then plan-with-friend, then whats-coming-up, then find-something.
   A trigger is a whole word or phrase, case and punctuation ignored. Pure: no Deno, no network.
   ========================================================================== */

var Empower = typeof window !== "undefined" ? (window.Empower = window.Empower || {}) : {};

Empower.novaSkills = (function () {
  /* In priority order. Ids are stable: logs and the live check use them. */
  var SKILLS = [
    {
      id: "check-in",
      name: "Coach through a feeling",
      triggers: ["tired", "exhausted", "wiped", "drained", "burnt out", "burned out",
        "not feeling it", "don't feel like", "dont feel like", "don't want to go", "dont want to go",
        "not going", "skip", "skipping", "bail", "bailing", "cancel", "make it",
        "nervous", "anxious", "scared", "awkward", "lonely", "sad", "sick", "rough day", "stressed", "overwhelmed"],
      playbook: [
        "The user is sharing how they feel or wavering about going, not asking for a list. Answer as their coach, in about 80 words or fewer, with no list:",
        "1. Acknowledge what they said in a few words, in their own terms.",
        "2. If SIGNED UP has a session in the time they mean (the next one if they did not say), encourage them to keep it as HOW YOU COACH describes: its day, time and leave-by time with its [[event:ID]] marker exactly as the sheet writes it, one good thing from their own sheet (a rating, a friend who is going), and one small step. Name every group by its title, so a memory from one group is never taken for another.",
        "3. If nothing is signed up in that time, tell them resting is fine, and name their next signed-up session, or one SUGGESTED THIS WEEK pick, as something to look forward to.",
        "4. Do not list OTHER LOCAL EVENTS. At most one optional line may offer a single low-key one (prefer one the sheet tags energy low; otherwise seated or gentle: games, a talk, a book swap, gentle yoga, a show) with its title, day, time and link as the sheet writes them, framed as optional.",
        "5. Illness, safety, an emergency, money stress or a family need: say it is the right call and skip steps 2 to 4. A crisis: follow HOW YOU COACH.",
        "End with at most one short question."
      ].join("\n")
    },
    {
      id: "advice",
      name: "Give coaching advice",
      triggers: ["advice", "tips", "any tips",
        "how do i", "how can i", "how should i",
        "what do i say", "what should i say", "help me",
        "make friends", "making friends", "get closer", "be more social",
        "talk to", "start a conversation", "keep in touch"],
      playbook: [
        "The user is asking for advice. Coach them with this workflow, in about 120 words or fewer, with no event list:",
        "1. Name what they are trying to do in one short line, in their words.",
        "2. If you do not know what they have already tried or how they see it, ask that one question first and stop there. Otherwise go on.",
        "3. Choose the one or two ideas from your COACHING background (WHAT YOU KNOW ABOUT MAKING FRIENDS, WHAT HELPS PEOPLE FOLLOW THROUGH, HOW LASTING CHANGE HAPPENS) that fit their situation best, and apply them in plain words to their case. Never name a study, a researcher or a term, and never lecture.",
        "4. Tie the advice to their own sheet: a session they are signed up for, a person they have met, something they rated well. Use an [[event:ID]] or [[friend:ID]] marker only exactly as the sheet writes it.",
        "5. Give one concrete next step they can take this week, small enough to do even on a tired day.",
        "End with at most one short question."
      ].join("\n")
    },
    {
      id: "plan-with-friend",
      name: "Plan something with a friend",
      friend: true,   // routes on a friend's first name from the FRIENDS section, not on trigger phrases
      triggers: [],
      playbook: [
        "Use this playbook only if the user is asking for something to do, plan or see. If they are sharing a feeling, news or small talk instead, ignore it and answer as their coach.",
        "The user wants to do something with a friend named on the FRIENDS section. Answer in this order:",
        "1. Name the friend once, with their [[friend:ID]] marker exactly as the sheet writes it, and say what you two share: only what their FRIENDS line shows (shares:, sessions together, met at). Never invent an interest or a history the sheet does not show.",
        "2. Give exactly 2 options, each on its own line:",
        "   (a) one session that fits both of you: from SIGNED UP (with its [[event:ID]] marker) or from SUGGESTED THIS WEEK (in words, no marker), at its day, time and place;",
        "   (b) one event from OTHER LOCAL EVENTS that matches a shared interest, in words: title, day, time, place, price and link, as the sheet writes them. If none matches a shared interest, say so instead of picking another.",
        "   When the OTHER LOCAL EVENTS heading says (asked about ...), the user named a time: pick only events inside that window. If fewer fit, say how many, and offer the nearest ones after it, each labelled with its day.",
        "3. End with one ready-to-send invite line in quotation marks, written as the user speaking to the friend."
      ].join("\n")
    },
    {
      id: "whats-coming-up",
      name: "What's coming up",
      triggers: ["coming up", "what's on", "whats on", "upcoming", "my week", "this week for me", "what do i have", "my plans", "my schedule"],
      playbook: [
        "Use this playbook only if the user is asking for something to do, plan or see. If they are sharing a feeling, news or small talk instead, ignore it and answer as their coach.",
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
        "Use this playbook only if the user is asking for something to do, plan or see. If they are sharing a feeling, news or small talk instead, ignore it and answer as their coach.",
        "The user wants something to do. Answer in this order:",
        "1. Exactly 3 picks that fit what they asked, from OTHER LOCAL EVENTS (or from SUGGESTED THIS WEEK if those fit better). Choose free and cheap ones before dearer ones, and list them in the sheet's order. One line each: title · day time · place · price · link, as the sheet writes them (a suggested pick has no price or link: title · day time · place). If fewer than 3 fit, give those and say so.",
        "   When the OTHER LOCAL EVENTS heading says (asked about ...), the user named a time: pick only events inside that window. If fewer fit, say how many, and offer the nearest ones after it, each labelled with its day.",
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

  var FRIDAY = 5, SUNDAY = 0, SATURDAY = 6;

  /* New York local midnight-based times: new Date(y, m, d, h) is that wall time. */
  function at(now, addDays, hour) {
    return new Date(now.getFullYear(), now.getMonth(), now.getDate() + addDays, hour);
  }

  function timeWindow(text, now) {
    if (typeof text !== "string" || !(now instanceof Date) || isNaN(now.getTime())) return null;
    var sq = squash(text);
    var from = now, to, label;
    if (has(sq, "weekend")) {
      var dow = now.getDay();
      var live = dow === SATURDAY || dow === SUNDAY || (dow === FRIDAY && now.getHours() >= 17);
      if (!live) from = at(now, (FRIDAY - dow + 7) % 7, 17);
      to = at(now, dow === SUNDAY ? 1 : (7 - dow + 1) % 7 || 7, 0);   // the coming Monday 00:00
      label = "this weekend";
    } else if (has(sq, "tomorrow")) {
      from = at(now, 1, 0); to = at(now, 2, 0); label = "tomorrow";
    } else if (has(sq, "tonight")) {
      to = at(now, now.getHours() < 4 ? 0 : 1, 4); label = "tonight";
    } else if (has(sq, "today")) {
      to = at(now, 1, 0); label = "today";
    } else {
      return null;
    }
    return { from: from.toISOString(), to: to.toISOString(), label: label };
  }

  function route(text, friends, now) {
    if (typeof text !== "string" || text.trim() === "") return null;
    var squashed = squash(text);
    for (var i = 0; i < SKILLS.length; i++) {
      var hit = matched(SKILLS[i], squashed, friends);
      if (hit) return { id: SKILLS[i].id, name: SKILLS[i].name, playbook: SKILLS[i].playbook, terms: hit.terms, window: timeWindow(text, now) };
    }
    return null;
  }

  return { SKILLS: SKILLS, route: route, timeWindow: timeWindow };
})();

if (typeof module !== "undefined") { module.exports = Empower.novaSkills; }
