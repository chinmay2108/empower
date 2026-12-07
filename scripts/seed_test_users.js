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
const EMAILS = { a: "empower-nova-a@example.com", b: "empower-nova-b@example.com" };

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
  commitments.push(commitment("nova-a-next", upcoming, "committed", now, friends[0].id));
  /* Tonight's Hot Pot Tasting Night: the next 7:30 PM session after now, with Jada. */
  const [hotpot, hotpotLater] = nextSessions(GROUPS.find((g) => g.id === HOTPOT_ID), now);
  commitments.push(commitment("nova-a-hotpot", hotpot, "committed", now, friends[0].id));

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
  return { profile, records };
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
  return { profile, records };
}

/*
 * buildUserData(now)
 * Returns { a: { profile, records }, b: { profile, records }, kindsA } where
 * each record is { kind, id, body } (one `records` row) and kindsA is user A's
 * fact-sheet kinds. Searches for the first pair of groups that keeps A's four
 * kinds apart with suggested not empty, so any run date works.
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

function describeA(kinds) {
  return KIND_NAMES.map((name) => KIND_LABELS[name] + ": " + (kinds[name].map((i) => i.groupId || i.id).join(", ") || "none")).join("; ");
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
    const count = await writeRecords(call, user.id, data[which].records);
    console.log("user " + which.toUpperCase() + " " + EMAILS[which] + ": " + (user.created ? "created" : "updated") + ", " + count + " records");
  }
  console.log("run date " + now.toISOString() + "; user A: " + describeA(data.kindsA));
  return 0;
}

if (require.main === module) {
  main().then((code) => { process.exitCode = code; }, (err) => {
    console.error("seed_test_users: " + (err && err.message ? err.message : "failed"));
    process.exitCode = 1;
  });
}

module.exports = { buildUserData, assertDisjoint, factSheetFor, snapFromRecords, EMAILS };
