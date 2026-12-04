/* nova.test.js: Nova's lookups (js/nova.js). They report facts and never
   rank or recommend. Fixtures use made-up people whose attendance is fixed
   (p = 1 always goes, p = 0 never), so no answer depends on the hash. */

const test = require("node:test");
const assert = require("node:assert/strict");

const nova = require("../js/nova.js");
const GROUPS = require("../data/groups.js");

const NOW = new Date("2026-12-04T12:00:00");       // a Friday, local time
const TRIVIA = GROUPS.find((g) => g.id === "g01");  // Thursdays 19:00, 2 hours

const EMEKA = { id: "x1", name: "Emeka K.", interests: ["trivia", "hiking"], warmth: 0.9,
  memberships: [{ groupId: "g01", p: 1 }] };
const EMMA = { id: "x2", name: "Emma L.", interests: ["running"], warmth: 0.2,
  memberships: [{ groupId: "g01", p: 0 }] };
const STRANGER = { id: "x3", name: "Hassan R.", interests: ["trivia"], warmth: 0.5,
  memberships: [{ groupId: "g01", p: 1 }] };
const POPULATION = [EMEKA, EMMA, STRANGER];

function thursday(day) { return new Date(`2026-${day}T19:00:00`).toISOString(); }
function commitment(id, day, status, extra) {
  return Object.assign({ id, sessionId: "g01@2026-" + day, groupId: "g01", startsAt: thursday(day),
    leaveAt: "18:35", travelMode: "walk", status }, extra);
}

const SNAP = {
  profile: { name: "Rick", interests: ["trivia", "games"], freeSlots: ["thu-eve"], createdAt: "2026-09-01T12:00:00.000Z" },
  commitments: [
    commitment("c1", "11-12", "attended"),
    commitment("c2", "11-19", "attended"),
    commitment("c3", "11-26", "missed"),
    commitment("c4", "12-10", "committed")
  ],
  reflections: [
    { id: "r1", commitmentId: "c1", enjoyed: 3, talkedToSomeone: true, wouldReturn: true, note: "Sat with Emeka's team" },
    { id: "r2", commitmentId: "c2", enjoyed: 2, talkedToSomeone: true, wouldReturn: false, note: "" }
  ],
  connections: [{ id: "k1", personId: "x1", sessionId: "g01@2026-11-12", groupId: "g01", addedAt: "2026-11-13T09:00:00.000Z" }],
  messages: [
    { id: "m1", personId: "x1", from: "me", text: "Good game!", at: "2026-11-13T10:00:00.000Z" },
    { id: "m2", personId: "x1", from: "them", text: "See you next week", at: "2026-11-13T10:05:00.000Z" }
  ],
  meetups: [{ id: "u1", personId: "x1", at: "2026-11-22T15:00:00.000Z", confirmed: true },
    { id: "u2", personId: "x1", at: "2026-11-29T15:00:00.000Z", confirmed: false }],
  favorites: ["x1"],
  hostedEvents: []
};

/* ---- findPeople ------------------------------------------------------------ */

test("findPeople matches first names, full names and prefixes, people you added first", () => {
  assert.deepEqual(nova.findPeople(POPULATION, "emeka", SNAP.connections).map((p) => p.id), ["x1"]);
  assert.deepEqual(nova.findPeople(POPULATION, "Emeka K.", SNAP.connections).map((p) => p.id), ["x1"]);
  assert.deepEqual(nova.findPeople(POPULATION, "em", SNAP.connections).map((p) => p.id), ["x1", "x2"]);
  assert.deepEqual(nova.findPeople(POPULATION, "em", []).map((p) => p.id), ["x1", "x2"]);
  assert.deepEqual(nova.findPeople(POPULATION, "  ", SNAP.connections), []);
  assert.deepEqual(nova.findPeople(POPULATION, "zed", SNAP.connections), []);
});

/* ---- personFacts ----------------------------------------------------------- */

test("personFacts says when and where you met, and what you share", () => {
  const f = nova.personFacts(EMEKA, SNAP, GROUPS, NOW);
  assert.equal(f.firstName, "Emeka");
  assert.equal(f.added, true);
  assert.equal(f.metAt.name, TRIVIA.name);
  assert.equal(f.metAt.at, new Date(2026, 10, 12).toISOString());
  assert.equal(f.sessionsTogether, 2);                 // both attended sessions; the missed one doesn't count
  assert.equal(f.hoursTogether, 4);
  assert.equal(f.lastSeen, thursday("11-19"));
  assert.equal(f.daysSinceSeen, 14);
  assert.deepEqual(f.sharedInterests, ["trivia"]);
  assert.equal(f.favorite, true);
  assert.equal(f.meetups, 1);                          // unconfirmed meetups don't count
  assert.equal(f.lastMeetupAt, "2026-11-22T15:00:00.000Z");
  assert.equal(f.messages, 2);
  assert.deepEqual(f.lastMessage, { from: "them", text: "See you next week", at: "2026-11-13T10:05:00.000Z" });
});

test("personFacts for someone you never added has no meeting and no match", () => {
  const f = nova.personFacts(STRANGER, SNAP, GROUPS, NOW);
  assert.equal(f.added, false);
  assert.equal(f.matched, false);
  assert.equal(f.metAt, null);
  assert.equal(f.sessionsTogether, 2);                 // they were there, you just didn't add them
  assert.equal(f.lastMessage, null);
  assert.equal(f.favorite, false);
});

test("personFacts with no shared sessions has no last-seen date", () => {
  const f = nova.personFacts(EMMA, SNAP, GROUPS, NOW);
  assert.equal(f.sessionsTogether, 0);
  assert.equal(f.lastSeen, null);
  assert.equal(f.daysSinceSeen, null);
  assert.equal(f.stage, "none");
});

test("personFacts uses the hosted event for people met at your own event", () => {
  const snap = Object.assign({}, SNAP, {
    connections: [{ id: "k9", personId: "x2", groupId: null, sessionId: null, hostedEventId: "h1", addedAt: "2026-11-30T23:00:00.000Z" }],
    hostedEvents: [{ id: "h1", title: "Games night", startsAt: "2026-11-30T19:00:00.000Z" }]
  });
  const f = nova.personFacts(EMMA, snap, GROUPS, NOW);
  assert.deepEqual(f.metAt, { name: "Games night", at: "2026-11-30T19:00:00.000Z" });
});

test("a voice note shows as 'Voice note', not its audio", () => {
  const snap = Object.assign({}, SNAP, { messages: [{ id: "v", personId: "x1", from: "me", text: "", audio: "data:audio/webm;base64,AAA", at: "2026-12-01T10:00:00.000Z" }] });
  assert.equal(nova.personFacts(EMEKA, snap, GROUPS, NOW).lastMessage.text, "Voice note");
});

/* ---- groupHistory ---------------------------------------------------------- */

test("groupHistory counts your sessions, ratings and notes with one group", () => {
  const h = nova.groupHistory(TRIVIA, SNAP, NOW);
  assert.equal(h.attended, 2);
  assert.equal(h.missed, 1);
  assert.equal(h.cancelled, 0);
  assert.equal(h.upcoming, 1);
  assert.equal(h.firstAt, thursday("11-12"));
  assert.equal(h.lastAt, thursday("11-19"));
  assert.equal(h.hours, 4);
  assert.deepEqual(h.ratings, { great: 1, good: 1, meh: 0 });
  assert.equal(h.wouldReturn, false);                  // the latest rating said no
  assert.deepEqual(h.notes, [{ note: "Sat with Emeka's team", startsAt: thursday("11-12"), enjoyed: 3 }]);
  assert.equal(h.peopleAdded, 1);
});

test("groupHistory treats an unmarked past commitment as missed", () => {
  const snap = Object.assign({}, SNAP, { commitments: [commitment("c9", "11-26", "committed")], reflections: [] });
  const h = nova.groupHistory(TRIVIA, snap, NOW);
  assert.equal(h.missed, 1);
  assert.equal(h.upcoming, 0);
  assert.equal(h.wouldReturn, null);
  assert.equal(h.firstAt, null);
});

test("groupHistory for a group you've never tried is all zeros", () => {
  const other = GROUPS.find((g) => g.id !== "g01");
  const h = nova.groupHistory(other, SNAP, NOW);
  assert.equal(h.attended + h.missed + h.cancelled + h.upcoming, 0);
  assert.deepEqual(h.notes, []);
});

/* ---- notesTimeline --------------------------------------------------------- */

test("notesTimeline lists notes newest first, skipping empty ones", () => {
  const snap = Object.assign({}, SNAP, { reflections: SNAP.reflections.concat(
    { id: "r3", commitmentId: "c2", enjoyed: 1, note: "Too loud tonight" }) });
  const notes = nova.notesTimeline(snap, GROUPS);
  assert.deepEqual(notes.map((n) => n.note), ["Too loud tonight", "Sat with Emeka's team"]);
  assert.equal(notes[0].groupName, TRIVIA.name);
  assert.deepEqual(nova.notesTimeline({}, GROUPS), []);
});

/* ---- sessionFacts and weekAhead -------------------------------------------- */

test("sessionFacts relates a session to you: status, plan, free time, who you know", () => {
  const session = { id: "g01@2026-12-10", groupId: "g01", startsAt: thursday("12-10"),
    endsAt: new Date(new Date(thursday("12-10")).getTime() + 7200000).toISOString() };
  const f = nova.sessionFacts(session, TRIVIA, SNAP, POPULATION, NOW);
  assert.equal(f.name, TRIVIA.name);
  assert.equal(f.venue, TRIVIA.venue);
  assert.equal(f.status, "committed");
  assert.equal(f.leaveAt, "18:35");
  assert.equal(f.travelMode, "walk");
  assert.equal(f.inFreeTime, true);
  assert.equal(f.timesBefore, 2);
  assert.deepEqual(f.knownGoing, [{ id: "x1", name: "Emeka K." }]);   // Hassan is going, but you never added him
  assert.equal(f.goingCount, 2);
});

test("weekAhead lists the coming week in time order, with no ranking", () => {
  const week = nova.weekAhead(SNAP, GROUPS, POPULATION, NOW);
  assert.ok(week.length > 0);
  for (let i = 1; i < week.length; i++) assert.ok(week[i - 1].startsAt <= week[i].startsAt);
  week.forEach((s) => {
    assert.ok(new Date(s.endsAt) > NOW);
    assert.ok(new Date(s.startsAt) < new Date(NOW.getTime() + 8 * 86400000));
    assert.equal("score" in s, false);
  });
  const trivia = week.find((s) => s.groupId === "g01");
  assert.equal(trivia.sessionId, "g01@2026-12-10");
  assert.equal(trivia.status, "committed");
});

test("lookups don't change the data they're given", () => {
  const before = JSON.stringify(SNAP);
  nova.personFacts(EMEKA, SNAP, GROUPS, NOW);
  nova.groupHistory(TRIVIA, SNAP, NOW);
  nova.notesTimeline(SNAP, GROUPS);
  nova.weekAhead(SNAP, GROUPS, POPULATION, NOW);
  assert.equal(JSON.stringify(SNAP), before);
});
