#!/usr/bin/env node
/* seed_test_users.js: create (or refresh) the two New York test users and
   their saved data in the hosted Supabase project.

   Run it from the Mac, with the secret key supplied by the wrapper and never
   held in this file:
     mcp-run.sh <bws-id> SB_KEY -- node scripts/seed_test_users.js

   Users (created through the admin API with the email already confirmed, so
   no email is ever sent; found by email first, so a re-run updates):
     empower-nova-a@example.com   user A: every event kind on the Events data
     empower-nova-b@example.com   user B: the second user for the privacy test

   Each user's saved data is the same rows js/cloud.js writes: one `records`
   row per item, (user_id, kind, id, body). A re-run replaces both users' rows
   with data rebuilt from the run date, so A's upcoming session stays upcoming.
   Saved data includes warm 1:1 chats (A has four recent chat days and one
   waiting question; B has two days and none) and closed Nova conversations
   in nova_sessions/nova_messages. A re-run also clears user_profile and
   replaces those sessions, leaving summary null: Nova's real close-out
   writes summaries and synthesizes the profile on each user's next request.

   buildUserData(now) is pure and has no network or key; the network part runs
   only when this file is the main module. tests/test-users-data.test.js tests
   the pure part.

   New York-ness: the profile has no location field, so each user is New York
   because every record that carries a groupId points at a group in
   data/groups.js (all 15 are New York groups).

   User A's four fact-sheet kinds (past, suggested this week, signed up, other
   local events) are disjoint by group. buildUserData builds A's fact sheet
   with Empower.factSheet.build and throws, naming the group, if one group
   sits in two kinds. Other local events come from the hosted local_events
   table, not from a user's records, and carry no group, so they cannot
   overlap a group by construction.

   Exit codes: 0 done, 1 the run failed, 2 SB_KEY is not set.
   The key is only ever sent as a request header. It is never printed, logged
   or written, and no message below contains it. */

/* Group times are New York times; set the zone before any date is made. */
process.env.TZ = "America/New_York";

const DEFAULT_URL = "https://hacfsxaobktuzmfqaulm.supabase.co";
const DEMO_ACCOUNTS = require("../supabase/functions/demo-session/accounts.js");
const demo = require("../js/demo.js");
const EMAILS = { a: DEMO_ACCOUNTS.maya, b: DEMO_ACCOUNTS.sam };
/* The other demo accounts: seeded from Empower.demo.build, the same sample
   users Me > Demo tools shows, so their records are what the app would save. */
const DEMO_SEEDED = ["rick", "priya"];

/* Empower.demo.build output as records rows (kind, id, body), the shape js/cloud.js writes. */
function demoRecords(key, now) {
  const d = demo.build(key, now, GROUPS, POPULATION, QUESTIONS);
  const rows = [{ kind: "profile", id: sync.idOf("profile", d.profile), body: d.profile }];
  for (const kind of ["answers", "commitments", "reflections", "connections", "meetups", "messages"]) {
    for (const item of d[kind] || []) rows.push({ kind, id: sync.idOf(kind, item), body: item });
  }
  return rows;
}

const logic = require("../js/logic.js");
const schedule = require("../js/schedule.js");
const sync = require("../js/sync.js");
const factSheet = require("../js/fact-sheet.js");
const GROUPS = require("../data/groups.js");
const POPULATION = require("../data/population.js");
const QUESTIONS = require("../data/questions.js");

const DAY = 86400000;
const HOUR = 3600000;
const WEEK_DAYS = 8;           // the Events screen's horizon (js/fact-sheet.js)
const HOTPOT_ID = "g16";       // Hot Pot Tasting Night, the synthetic demo group; A's tonight
const KIND_NAMES = ["past", "suggested", "signedUp", "local"];
const KIND_LABELS = { past: "past", suggested: "suggested this week", signedUp: "signed up", local: "other local events" };

/* ---------- Pure: the data ---------- */

/* Throws, naming the group, if one group appears in two of the four kinds.
   kinds is Empower.factSheet.build(...).kinds; local events have no groupId. */
function assertDisjoint(kinds, groups) {
  const where = new Map();
  for (const name of KIND_NAMES) {
    for (const item of kinds[name] || []) {
      if (!item.groupId) continue;
      if (where.has(item.groupId) && where.get(item.groupId) !== name) {
        const group = (groups || GROUPS).find((g) => g.id === item.groupId);
        throw new Error("Group " + item.groupId + (group ? " (" + group.name + ")" : "") + " is in two kinds: " +
          KIND_LABELS[where.get(item.groupId)] + " and " + KIND_LABELS[name] + ".");
      }
      where.set(item.groupId, name);
    }
  }
}

/* The saved data a fact sheet reads, from a user's records. */
function snapFromRecords(records) {
  const list = (kind) => records.filter((r) => r.kind === kind).map((r) => r.body);
  const profile = list("profile")[0] || null;
  return {
    profile, commitments: list("commitments"), reflections: list("reflections"),
    connections: list("connections"), favorites: list("favorites").map((f) => f.personId),
    meetups: list("meetups"), hostedEvents: list("hostedEvents"), passes: list("passes")
  };
}

function factSheetFor(user, now) {
  return factSheet.build({
    snap: snapFromRecords(user.records), groups: GROUPS, population: POPULATION,
    localEvents: [], now, lastSeenAt: now.toISOString()
  });
}

const record = (kind, body) => ({ kind, id: sync.idOf(kind, kind === "favorites" ? body.personId : body), body });

/* Answers to the onboarding quiz, leaning as `leans` says (first and second
   question of a dimension take its first and second letter, as js/demo.js does). */
function quizAnswers(leans, createdAt) {
  const seen = {};
  return QUESTIONS.filter((q) => q.onboarding).map((q) => {
    const i = seen[q.dim] || 0;
    seen[q.dim] = i + 1;
    return { questionId: q.id, choice: leans[q.dim].charAt(i % 2), at: createdAt };
  });
}

function profileFrom(name, interests, freeSlots, answers, createdAt) {
  const traits = logic.traitsFromAnswers(answers, QUESTIONS);
  return { name, interests, freeSlots, step: logic.startingStep(traits), traits, createdAt };
}

/* Past sessions of one group that ended at least three hours ago, newest first. */
function pastSessions(group, now) {
  const from = new Date(now.getTime() - 21 * DAY);
  return schedule.upcomingSessions([group], from, 21)
    .filter((s) => new Date(s.endsAt).getTime() + 3 * HOUR < now.getTime())
    .reverse();
}

/* Sessions of one group that have not started, soonest first, within the
   Events screen's horizon. */
function nextSessions(group, now) {
  return schedule.upcomingSessions([group], now, WEEK_DAYS).filter((s) => new Date(s.startsAt) > now);
}

function commitment(id, session, status, now, withPersonId) {
  const c = {
    id, sessionId: session.id, groupId: session.groupId, startsAt: session.startsAt,
    leaveAt: logic.suggestLeaveTime(session.startsAt, "walk"), travelMode: "walk",
    status, createdAt: new Date(now.getTime() - 14 * DAY).toISOString()
  };
  if (withPersonId) c.withPersonId = withPersonId;
  return c;
}

/* People who go to a group, the same order every time. */
function membersOf(groupId) {
  return POPULATION.filter((p) => p.memberships.some((m) => m.groupId === groupId))
    .sort((x, y) => (x.id < y.id ? -1 : 1));
}

const overlap = (group, interests) => group.interests.filter((i) => interests.indexOf(i) !== -1).length;

/* Groups that fit the interests best come first, ties by id. The demo group
   is never one of the searched pairs; userA signs A up for it directly. */
function byFit(interests) {
  return GROUPS.filter((g) => g.id !== HOTPOT_ID).sort((x, y) => overlap(y, interests) - overlap(x, interests) || (x.id < y.id ? -1 : 1));
}

/* Two exchanges on separate recent days; only A's first friend is waiting.
   Group weekdays are New York weekdays, independent of the machine's zone. */
function chatRecords(letter, index, person, group, now, days, waiting) {
  const weekday = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][group.weekday];
  const first = now.getTime() - days[0] * DAY;
  const second = now.getTime() - days[1] * DAY;
  const turns = [
    ["me", "Hey! Looking forward to " + group.name + " together.", first],
    ["them", "Same here! It'll be nice to see a familiar face.", first + 120000],
    ["me", "I'm planning on the next session. See you " + weekday + "?", second],
    ["them", "Yes! I'll save you a spot.", second + 120000]
  ];
  turns.push(waiting ?
    ["them", "Want to grab coffee before the next one?", now.getTime() - 3 * DAY] :
    ["me", "Lovely, see you there!", second + 240000]);
  return turns.map(([from, text, at], i) => record("messages", {
    id: "nova-" + letter + "-chat-" + index + "-" + (i + 1),
    personId: person.id, from, text, at: new Date(at).toISOString()
  }));
}

/* Transcripts, not authored memories: summaries and user_profile belong to
   Nova's close-out. Stable session ids let a re-run replace the same data. */
function closedNovaSession(letter, index, now, daysAgo, texts) {
  const opened = now.getTime() - daysAgo * DAY;
  const messages = texts.map((text, i) => ({
    role: i % 2 ? "assistant" : "user", text, at: new Date(opened + i * 120000).toISOString()
  }));
  const lastActiveAt = messages[messages.length - 1].at;
  return {
    id: "00000000-0000-4000-8000-00000000" + letter + String(index).padStart(3, "0"),
    openedAt: messages[0].at, lastActiveAt,
    closedAt: new Date(new Date(lastActiveAt).getTime() + 12 * HOUR + 17 * 60000).toISOString(),
    messages
  };
}

/* User A with one past group (past, and passed once so it is not suggested
   again) and one signed-up group. Throws if the groups do not suit. */
function userA(now, pastGroup, signedGroup) {
  const createdAt = new Date(now.getTime() - 30 * DAY).toISOString();
  const answers = quizAnswers({ energy: "ab", style: "aa", novelty: "bb", rhythm: "aa" }, createdAt);
  const profile = profileFrom("Maya Chen", ["trivia", "games", "board games", "music", "community"],
    ["mon-eve", "thu-eve", "sat-am", "sun-pm"], answers, createdAt);

  const [latest, earlier] = pastSessions(pastGroup, now);
  const upcoming = nextSessions(signedGroup, now)[0];
  const upcomingPast = nextSessions(pastGroup, now)[0];
  if (!latest || !upcoming || !upcomingPast) throw new Error("No sessions found for " + pastGroup.id + " or " + signedGroup.id + ".");

  const friends = membersOf(pastGroup.id).slice(0, 2);
  if (friends.length < 2) throw new Error("Group " + pastGroup.id + " has fewer than two members in data/population.js.");

  const commitments = [commitment("nova-a-past-1", latest, "attended", now)];
  if (earlier) commitments.push(commitment("nova-a-past-2", earlier, "missed", now));
  /* Tonight's Hot Pot Tasting Night: the next 7:30 PM session after now, with Jada. */
  const [hotpot, hotpotLater] = nextSessions(GROUPS.find((g) => g.id === HOTPOT_ID), now);
  commitments.push(commitment("nova-a-next", hotpot, "committed", now, friends[0].id));   // the demo: hot pot tonight is her only sign-up

  const records = [record("profile", profile)]
    .concat(answers.map((a) => record("answers", a)))
    .concat(commitments.map((c) => record("commitments", c)))
    .concat([record("reflections", {
      id: "nova-a-reflection-1", commitmentId: "nova-a-past-1", enjoyed: 3, talkedToSomeone: true,
      wouldReturn: true, note: "", createdAt: latest.endsAt
    })])
    .concat(friends.map((p, i) => record("connections", {
      id: "nova-a-friend-" + (i + 1), personId: p.id, sessionId: latest.id, groupId: latest.groupId, addedAt: latest.startsAt
    })))
    .concat([record("passes", { sessionId: upcomingPast.id, groupId: pastGroup.id, at: new Date(now.getTime() - 2 * HOUR).toISOString() })])
    /* Hot Pot meets every evening, so its other evenings would be suggested beside tonight's
       sign-up. A pass on one of them keeps the whole group out of "suggested this week". */
    .concat([record("passes", { sessionId: hotpotLater.id, groupId: HOTPOT_ID, at: new Date(now.getTime() - 2 * HOUR).toISOString() })]);
  records.push(...chatRecords("a", 1, friends[0], pastGroup, now, [6, 4], true),
    ...chatRecords("a", 2, friends[1], pastGroup, now, [2, 1], false));
  const firstName = friends[0].name.split(" ")[0];
  const nova = { sessions: [
    closedNovaSession("a", 1, now, 6, [
      "I'm nervous about my first time at " + pastGroup.name + ". I don't really know anyone.",
      "That first visit can feel big. You can just show up and let the activity carry some of the conversation.",
      "Mornings are hard because I work late. I'd love a friend who's into the same thing.",
      "An evening group sounds kinder to your schedule. You don't have to make a friend in one visit.",
      "I could try saying hello to whoever is next to me.",
      "That sounds like a good start. One hello is enough for the first night."
    ]),
    closedNovaSession("a", 2, now, 2, [
      "The last " + pastGroup.name + " session went fine. I talked to " + firstName + ".",
      "I'm glad you had someone to talk with. What made it easier?",
      "Having something to do together took the pressure off. I want to keep going.",
      "That's worth noticing. Going back gives you a chance to pick up that conversation without starting from scratch."
    ])
  ] };
  return { profile, records, nova };
}

/* User B: a profile, a past session, an upcoming one and one friend, all at
   one New York group that is not one of A's. */
function userB(now, avoid) {
  const createdAt = new Date(now.getTime() - 20 * DAY).toISOString();
  const answers = quizAnswers({ energy: "bb", style: "bb", novelty: "bb", rhythm: "bb" }, createdAt);
  const profile = profileFrom("Sam Okafor", ["running", "comedy", "food", "performance"],
    ["mon-eve", "wed-eve", "sat-am"], answers, createdAt);
  const group = byFit(profile.interests).find((g) => avoid.indexOf(g.id) === -1 &&
    pastSessions(g, now).length && nextSessions(g, now).length && membersOf(g.id).length);
  if (!group) throw new Error("No group is free for user B.");
  const past = pastSessions(group, now)[0];
  const next = nextSessions(group, now)[0];
  const friend = membersOf(group.id)[0];
  const records = [record("profile", profile)]
    .concat(answers.map((a) => record("answers", a)))
    .concat([
      record("commitments", commitment("nova-b-past-1", past, "attended", now)),
      record("commitments", commitment("nova-b-next", next, "committed", now)),
      record("connections", { id: "nova-b-friend-1", personId: friend.id, sessionId: past.id, groupId: group.id, addedAt: past.startsAt })
    ]);
  records.push(...chatRecords("b", 1, friend, group, now, [7, 2], false));
  const nova = { sessions: [
    closedNovaSession("b", 1, now, 4, [
      "I'm new to New York and I like running. What's good to do on a weekend?",
      "A relaxed run could be a nice way to find your feet here. Would you rather chat as you go or focus on the run?",
      "Chatting would be good. I'd like to meet a few people without it feeling like networking.",
      "That makes sense. A comfortable pace gives you room to talk, and going back can help the faces start to feel familiar."
    ])
  ] };
  return { profile, records, nova };
}

/*
 * buildUserData(now)
 * Returns { a: { profile, records, nova }, b: { profile, records, nova }, kindsA }
 * where each record is { kind, id, body } (one `records` row), nova holds
 * closed sessions with transcripts, and kindsA is user A's fact-sheet kinds.
 * Searches for the first group pair keeping A's four kinds apart with
 * suggested not empty, so any run date works.
 */
function buildUserData(now) {
  const at = new Date(now);
  if (isNaN(at.getTime())) throw new Error("buildUserData needs a valid now.");
  const interests = ["trivia", "games", "board games", "music", "community"];
  const order = byFit(interests);
  const tried = [];
  for (const pastGroup of order) {
    for (const signedGroup of order) {
      if (pastGroup.id === signedGroup.id) continue;
      let a;
      try { a = userA(at, pastGroup, signedGroup); } catch (err) { tried.push(pastGroup.id + "+" + signedGroup.id + ": " + err.message); continue; }
      const sheet = factSheetFor(a, at);
      try { assertDisjoint(sheet.kinds, GROUPS); } catch (err) { tried.push(pastGroup.id + "+" + signedGroup.id + ": " + err.message); continue; }
      if (!sheet.kinds.past.length || !sheet.kinds.signedUp.length || !sheet.kinds.suggested.length) {
        tried.push(pastGroup.id + "+" + signedGroup.id + ": a kind is empty");
        continue;
      }
      return { a, b: userB(at, [pastGroup.id, signedGroup.id]), kindsA: sheet.kinds };
    }
  }
  throw new Error("No pair of groups keeps user A's four kinds apart with suggested not empty. Tried " + tried.length + " pairs.");
}

/* ---------- Network: only when run as a program ---------- */

function api(url, key) {
  /* The secret key goes in the apikey header; the Authorization header is
     added only when the key is itself a JWT (the older service_role style). */
  const headers = { apikey: key, "Content-Type": "application/json" };
  if (key.slice(0, 3) === "eyJ") headers.Authorization = "Bearer " + key;
  return async function call(method, path, body, extra) {
    const res = await fetch(url + path, {
      method, headers: Object.assign({}, headers, extra || {}), body: body === undefined ? undefined : JSON.stringify(body)
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (err) { data = null; }
    if (!res.ok) {
      const why = data && (data.msg || data.message || data.error_description || data.error_code) || "no detail";
      throw new Error(method + " " + path.split("?")[0] + " failed: HTTP " + res.status + " (" + why + ")");
    }
    return data;
  };
}

/* The user with this email, created if there is none; always email-confirmed. */
async function ensureUser(call, email) {
  const found = await call("GET", "/auth/v1/admin/users?per_page=50&filter=" + encodeURIComponent(email));
  const user = ((found && found.users) || []).find((u) => String(u.email).toLowerCase() === email);
  if (user) {
    await call("PUT", "/auth/v1/admin/users/" + user.id, { email_confirm: true });
    return { id: user.id, created: false };
  }
  const made = await call("POST", "/auth/v1/admin/users", { email, email_confirm: true });
  return { id: made.id, created: true };
}

/* Replace every saved row of this user with these records. */
async function writeRecords(call, userId, records) {
  await call("DELETE", "/rest/v1/records?user_id=eq." + userId, undefined, { Prefer: "return=minimal" });
  const rows = records.map((r) => ({ user_id: userId, kind: r.kind, id: r.id, body: r.body }));
  await call("POST", "/rest/v1/records?on_conflict=user_id,kind,id", rows, { Prefer: "resolution=merge-duplicates,return=minimal" });
  const back = await call("GET", "/rest/v1/records?select=kind&user_id=eq." + userId + "&limit=1000");
  if (back.length !== rows.length) throw new Error("Wrote " + rows.length + " rows but read back " + back.length + ".");
  return back.length;
}

/* Replace Nova history, leaving real close-out to synthesize the memories. */
async function writeNova(call, userId, nova) {
  const filter = "?user_id=eq." + userId;
  const minimal = { Prefer: "return=minimal" };
  try {
    await call("DELETE", "/rest/v1/user_profile" + filter, undefined, minimal);
  } catch (err) {
    if (err.status !== 404 && !["PGRST205", "42P01"].includes(err.code) &&
        !/\b(?:HTTP 404|PGRST205|42P01)\b/.test(err.message || "")) throw err;
    console.log("user_profile table not found yet: skipped");
  }
  await call("DELETE", "/rest/v1/nova_sessions" + filter, undefined, minimal);
  const sessions = nova.sessions.map((s) => ({
    id: s.id, user_id: userId, opened_at: s.openedAt, last_active_at: s.lastActiveAt,
    closed_at: s.closedAt, summary: null
  }));
  const messages = nova.sessions.flatMap((s) => s.messages.map((m) => ({
    user_id: userId, session_id: s.id, role: m.role, text: m.text, created_at: m.at
  })));
  if (sessions.length) await call("POST", "/rest/v1/nova_sessions", sessions, minimal);
  if (messages.length) await call("POST", "/rest/v1/nova_messages", messages, minimal);
  const backSessions = await call("GET", "/rest/v1/nova_sessions" + filter + "&select=id,closed_at,summary&limit=1000");
  const backMessages = await call("GET", "/rest/v1/nova_messages" + filter + "&select=id&limit=1000");
  if (backSessions.length !== sessions.length || backMessages.length !== messages.length) {
    throw new Error("Nova row counts differ: wrote " + sessions.length + " sessions and " + messages.length +
      " messages; read back " + backSessions.length + " sessions and " + backMessages.length + " messages.");
  }
  return {
    sessions: backSessions.length, closed: backSessions.filter((s) => s.closed_at !== null).length,
    unsummarized: backSessions.filter((s) => s.summary === null).length, messages: backMessages.length
  };
}


async function main() {
  const key = process.env.SB_KEY;
  if (!key) {
    console.error("seed_test_users: SB_KEY is not set. Run it as: mcp-run.sh <bws-id> SB_KEY -- node scripts/seed_test_users.js");
    return 2;
  }
  const url = process.env.SUPABASE_URL || DEFAULT_URL;
  const now = new Date();
  const data = buildUserData(now);     // throws, naming the group, if two kinds share one
  const call = api(url, key);
  for (const which of ["a", "b"]) {
    const user = await ensureUser(call, EMAILS[which]);
    await writeRecords(call, user.id, data[which].records);
    const nova = await writeNova(call, user.id, data[which].nova);
    const messages = data[which].records.filter((r) => r.kind === "messages").map((r) => r.body);
    const parts = logic.scoreParts([], [], messages, now);
    console.log("user " + which.toUpperCase() + ": nova_sessions " + nova.sessions + " (closed " + nova.closed +
      ", unsummarized " + nova.unsummarized + "), nova_messages " + nova.messages + ", chat messages " +
      messages.length + ", chat days " + parts.chatDays + ", waiting " + parts.waiting);
  }
  for (const persona of DEMO_SEEDED) {
    const user = await ensureUser(call, DEMO_ACCOUNTS[persona]);
    const rows = await writeRecords(call, user.id, demoRecords(persona, now));
    await writeNova(call, user.id, { sessions: [] });
    console.log("demo " + persona + ": records " + rows);
  }
  console.log("run date " + now.toISOString());
  console.log("user_profile and summaries: written by Nova's close-out on each user's next request");
  return 0;
}

if (require.main === module) {
  main().then((code) => { process.exitCode = code; }, (err) => {
    console.error("seed_test_users: " + (err && err.message ? err.message : "failed"));
    process.exitCode = 1;
  });
}

module.exports = { buildUserData, assertDisjoint, factSheetFor, snapFromRecords, EMAILS, demoRecords, DEMO_SEEDED };
