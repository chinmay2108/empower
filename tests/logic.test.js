/* Unit tests for js/logic.js and js/schedule.js.
   Run from the repo root:  node --test tests/
   Dates use local time so results match what the browser shows. */

const test = require("node:test");
const assert = require("node:assert/strict");
const logic = require("../js/logic.js");
const schedule = require("../js/schedule.js");
const GROUPS = require("../data/groups.js");

const at = (y, m, d, h = 0, min = 0) => new Date(y, m - 1, d, h, min);
const WED = at(2026, 11, 4, 12); // Wednesday Nov 4, noon
const group = (id) => GROUPS.find((g) => g.id === id);
const sessionsFrom = (now, days = 7) => schedule.upcomingSessions(GROUPS, now, days);
const commitFor = (session, status = "committed", id = "c1") => ({
  id, sessionId: session.id, groupId: session.groupId, startsAt: session.startsAt, status
});

const RICK = { interests: ["trivia", "games", "hiking"], freeSlots: ["tue-eve", "thu-eve", "sat-am"], step: "social" };

test("slotFor maps times to free-time slots", () => {
  assert.equal(logic.slotFor(at(2026, 11, 5, 19)), "thu-eve");
  assert.equal(logic.slotFor(at(2026, 11, 5, 10)), "thu-day");
  assert.equal(logic.slotFor(at(2026, 11, 7, 8)), "sat-am");
  assert.equal(logic.slotFor(at(2026, 11, 8, 16)), "sun-pm");
});

test("upcomingSessions makes one session per group meeting in the window", () => {
  const s = sessionsFrom(WED, 7);
  assert.equal(s.length, 22); // 15 weekly groups, plus the 7 evenings of the daily synthetic Hot Pot group (g16)
  assert.ok(s.some((x) => x.id === "g01@2026-11-05"));
  assert.deepEqual(s.map((x) => x.startsAt), [...s.map((x) => x.startsAt)].sort());
});

test("Given Rick's profile, top pick fits his interests and free time", () => {
  const picks = logic.rankPicks(sessionsFrom(WED), GROUPS, RICK, [], WED, 3);
  assert.equal(picks.length, 3);
  assert.equal(picks[0].group.id, "g01"); // Thursday Trivia: trivia + thu-eve + high structure
  picks.forEach((p) => assert.ok(RICK.freeSlots.includes(logic.slotFor(p.session.startsAt))));
  assert.equal(new Set(picks.map((p) => p.group.id)).size, 3);
});

test("rankPicks is deterministic", () => {
  const a = logic.rankPicks(sessionsFrom(WED), GROUPS, RICK, [], WED, 3).map((p) => p.session.id);
  const b = logic.rankPicks(sessionsFrom(WED), GROUPS, RICK, [], WED, 3).map((p) => p.session.id);
  assert.deepEqual(a, b);
});

test("rankPicks skips sessions already committed to and past sessions", () => {
  const sessions = sessionsFrom(WED);
  const trivia = sessions.find((s) => s.groupId === "g01");
  const picks = logic.rankPicks(sessions, GROUPS, RICK, [commitFor(trivia)], WED, 3);
  assert.ok(!picks.some((p) => p.session.id === trivia.id));
  const afterThu = at(2026, 11, 5, 21);
  const later = logic.rankPicks(sessions, GROUPS, RICK, [], afterThu, 3);
  later.forEach((p) => assert.ok(new Date(p.session.startsAt) > afterThu));
});

test("a user starting at Cozy is not offered open mingling over structured groups", () => {
  const cozy = { interests: ["music", "games"], freeSlots: ["fri-eve", "mon-eve"], step: "cozy" };
  const picks = logic.rankPicks(sessionsFrom(WED), GROUPS, cozy, [], WED, 1);
  assert.notEqual(picks[0].group.structure, "low");
});

test("a group the user already attended gets a boost", () => {
  const board = sessionsFrom(WED).find((s) => s.groupId === "g06");
  // regularGroupCount 2 turns off the "worth a first try" point, so only the boost differs.
  const fresh = logic.scoreSession(board, group("g06"), RICK, { attendedGroupIds: [], regularGroupCount: 2 });
  const returning = logic.scoreSession(board, group("g06"), RICK, { attendedGroupIds: ["g06"], regularGroupCount: 2 });
  assert.equal(returning.score - fresh.score, 3);
  assert.match(logic.explain(returning.reasons), /been before/);
});

test("Given a commitment, When committing to an overlapping session, Then a conflict is found", () => {
  const sessions = sessionsFrom(WED);
  const climbing = sessions.find((s) => s.groupId === "g06"); // game club, Thu 17:00-21:00
  const trivia = sessions.find((s) => s.groupId === "g01");   // Thu 19:00-21:00
  const hike = sessions.find((s) => s.groupId === "g12");
  const existing = [commitFor(climbing)];
  assert.equal(logic.findConflict(existing, trivia, GROUPS).sessionId, climbing.id);
  assert.equal(logic.findConflict(existing, hike, GROUPS), null);
  assert.equal(logic.findConflict([commitFor(climbing, "cancelled")], trivia, GROUPS), null);
});

test("suggestLeaveTime subtracts travel time", () => {
  assert.equal(logic.suggestLeaveTime(at(2026, 11, 5, 19).toISOString(), "bus"), "18:30");
  assert.equal(logic.suggestLeaveTime(at(2026, 11, 5, 19).toISOString(), "drive"), "18:40");
});

test("cancelling 24h or more ahead is free; later counts as missed", () => {
  const c = { startsAt: at(2026, 11, 5, 19).toISOString() };
  assert.equal(logic.cancellationOutcome(c, at(2026, 11, 4, 18)), "cancelled");
  assert.equal(logic.cancellationOutcome(c, at(2026, 11, 5, 9)), "missed");
});

test("check-in opens 30 minutes before and closes 12 hours after the end", () => {
  const c = { status: "committed", startsAt: at(2026, 11, 5, 19).toISOString() };
  const g = group("g01");
  assert.equal(logic.canCheckIn(c, g, at(2026, 11, 5, 18, 0)), false);
  assert.equal(logic.canCheckIn(c, g, at(2026, 11, 5, 18, 30)), true);
  assert.equal(logic.canCheckIn(c, g, at(2026, 11, 6, 8)), true);
  assert.equal(logic.canCheckIn(c, g, at(2026, 11, 6, 10)), false);
});

test("an unmarked commitment becomes missed after the check-in window", () => {
  const c = { status: "committed", startsAt: at(2026, 11, 5, 19).toISOString() };
  assert.equal(logic.effectiveStatus(c, group("g01"), at(2026, 11, 5, 22)), "committed");
  assert.equal(logic.effectiveStatus(c, group("g01"), at(2026, 11, 6, 10)), "missed");
});

test("show-up score counts attended over attended plus missed, ignoring timely cancels", () => {
  const now = at(2026, 11, 20, 12);
  const mk = (id, day, status) => ({ id, groupId: "g01", startsAt: at(2026, 11, day, 19).toISOString(), status });
  const list = [mk("a", 5, "attended"), mk("b", 12, "attended"), mk("c", 13, "cancelled"), mk("d", 19, "committed")];
  assert.deepEqual(logic.showUpScore(list, GROUPS, now), { attended: 2, total: 3 });
  assert.deepEqual(logic.showUpScore([], GROUPS, now), { attended: 0, total: 0 });
});

test("progress sums hours per group from attended sessions only", () => {
  const list = [
    { id: "a", groupId: "g14", startsAt: "x", status: "attended" },
    { id: "b", groupId: "g14", startsAt: "y", status: "attended" },
    { id: "c", groupId: "g01", startsAt: "z", status: "missed" }
  ];
  const rows = logic.progressByGroup(list, GROUPS);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].sessions, 2);
  assert.equal(rows[0].hours, 4); // 2 x 120 minutes (g14, NYPL Monday Chess Club)
  assert.equal(logic.totalHours(list, GROUPS), 4);
});

test("awaitingReflection lists attended sessions without a reflection", () => {
  const list = [
    { id: "a", startsAt: "2026-11-01", status: "attended" },
    { id: "b", startsAt: "2026-11-03", status: "attended" },
    { id: "c", startsAt: "2026-11-04", status: "committed" }
  ];
  const out = logic.awaitingReflection(list, [{ commitmentId: "a" }]);
  assert.deepEqual(out.map((c) => c.id), ["b"]);
});

test("sessionById rebuilds a session from its id", () => {
  const s = schedule.sessionById(GROUPS, "g01@2026-11-05");
  assert.equal(s.groupId, "g01");
  assert.equal(new Date(s.startsAt).getHours(), 19);
  assert.equal(schedule.sessionById(GROUPS, "nope"), null);
  assert.equal(schedule.sessionById(GROUPS, "g01@2026-11-06"), null); // trivia is Thursdays only
});

/* ---------- Quiz, comfort step and daily question ---------- */

const QUESTIONS = require("../data/questions.js");
const answer = (questionId, choice, at = WED.toISOString()) => ({ questionId, choice, at });

test("the question bank has 8 onboarding pairs, 2 per dimension, and unique ids", () => {
  const onboarding = QUESTIONS.filter((q) => q.onboarding);
  assert.equal(onboarding.length, 8);
  ["energy", "style", "novelty", "rhythm"].forEach((d) => {
    assert.equal(onboarding.filter((q) => q.dim === d).length, 2, d);
  });
  assert.equal(new Set(QUESTIONS.map((q) => q.id)).size, QUESTIONS.length);
  QUESTIONS.forEach((q) => assert.ok(q.a && q.b, q.id));
});

test("Given answers, traitsFromAnswers averages each dimension from -1 to 1 and ignores skips", () => {
  const t = logic.traitsFromAnswers([
    answer("q01", "a"), answer("q05", "a"),   // energy: both small and familiar
    answer("q02", "b"), answer("q06", "a"),   // style: one each way
    answer("q03", "skip"),                    // novelty: skipped
    answer("nope", "b")                       // unknown question
  ], QUESTIONS);
  assert.deepEqual(t, { energy: -1, style: 0, novelty: 0, rhythm: 0 });
});

test("startingStep comes from social energy: small leans Cozy, mixed Social, big Open", () => {
  assert.equal(logic.startingStep({ energy: -1 }), "cozy");
  assert.equal(logic.startingStep({ energy: 0 }), "social");
  assert.equal(logic.startingStep({ energy: 1 }), "open");
  assert.equal(logic.startingStep(null), "social");
});

test("personaFor gives one of six hidden personas", () => {
  assert.equal(logic.personaFor({ energy: -1, style: -1 }), "cozy-doing");
  assert.equal(logic.personaFor({ energy: 1, style: 1 }), "open-talking");
  assert.equal(logic.personaFor({ energy: 0, style: 0 }), "social-doing");
});

test("stepOf reads the new step and maps profiles saved before the quiz", () => {
  assert.equal(logic.stepOf({ step: "open" }), "open");
  assert.equal(logic.stepOf({ comfort: "anxious" }), "cozy");
  assert.equal(logic.stepOf({ comfort: "nervous" }), "social");
  assert.equal(logic.stepOf({ comfort: "easy" }), "open");
  assert.equal(logic.stepOf(null), "social");
});

test("Given someone who likes doing things together, Then activity groups score higher than talk groups", () => {
  const sessions = sessionsFrom(WED);
  const doer = { interests: [], freeSlots: [], step: "open", traits: { style: -1 } };
  const talker = { interests: [], freeSlots: [], step: "open", traits: { style: 1 } };
  const trivia = sessions.find((s) => s.groupId === "g01");   // doing
  const potluck = sessions.find((s) => s.groupId === "g07");  // city market, talking
  const none = { attendedGroupIds: [] };
  assert.equal(logic.scoreSession(trivia, group("g01"), doer, none).score - logic.scoreSession(trivia, group("g01"), talker, none).score, 2);
  assert.equal(logic.scoreSession(potluck, group("g07"), talker, none).score - logic.scoreSession(potluck, group("g07"), doer, none).score, 2);
});

test("Given onboarding is done, dailyQuestion asks the next pair once a day until the bank runs out", () => {
  const onboarding = QUESTIONS.filter((q) => q.onboarding).map((q) => answer(q.id, "a"));
  // Same day as onboarding: nothing more today.
  assert.equal(logic.dailyQuestion(QUESTIONS, onboarding, at(2026, 11, 4, 20)), null);
  // Next day: the first daily pair.
  const thu = at(2026, 11, 5, 9);
  assert.equal(logic.dailyQuestion(QUESTIONS, onboarding, thu).id, "q09");
  // Skipping counts for today and moves on to the next pair tomorrow.
  const skipped = onboarding.concat([answer("q09", "skip", thu.toISOString())]);
  assert.equal(logic.dailyQuestion(QUESTIONS, skipped, at(2026, 11, 5, 21)), null);
  assert.equal(logic.dailyQuestion(QUESTIONS, skipped, at(2026, 11, 6, 9)).id, "q10");
  // Bank used up: no more questions.
  const all = QUESTIONS.map((q) => answer(q.id, "b"));
  assert.equal(logic.dailyQuestion(QUESTIONS, all, at(2026, 11, 9, 9)), null);
});

/* ---------- Empower score ---------- */

test("empowerScore: 10 per confirmed meetup, 1 per answered pair, skips and unconfirmed meetups don't count", () => {
  const meetups = [{ personId: "u001", at: WED.toISOString(), confirmed: true },
    { personId: "u002", at: WED.toISOString(), confirmed: false }];
  const answers = [answer("q01", "a"), answer("q02", "b"), answer("q09", "skip")];
  assert.equal(logic.empowerScore(meetups, answers), 12);
  assert.equal(logic.empowerScore([], []), 0);
});

const CHAT_NOW = new Date("2026-12-07T17:00:00Z");
const chatAgo = (hours) => new Date(CHAT_NOW.getTime() - hours * 3600000).toISOString();
const message = (personId, from, at, text = "Hello") => ({ personId, from, at, text });

test("empowerScore counts one chat day per person per New York date, not per message or UTC date", () => {
  const messages = [
    message("jada", "me", "2026-12-06T04:30:00Z"), // Dec 5 in New York
    message("jada", "me", "2026-12-06T04:45:00Z"),
    message("jada", "me", "2026-12-06T05:00:00Z"), // Dec 6 in New York
    message("jada", "me", "2026-12-07T04:30:00Z"), // still Dec 6
    message("aaron", "me", "2026-12-06T05:00:00Z"),
    message("app-only", "app", chatAgo(1)),
    message("incoming-only", "them", chatAgo(1))
  ];
  assert.equal(logic.empowerScore([], [], messages, CHAT_NOW), 3);
  assert.deepEqual(logic.scoreParts([{ confirmed: true }, { confirmed: false }],
    [{ choice: "a" }, { choice: "skip" }], messages, CHAT_NOW),
  { meetups: 1, answers: 1, chatDays: 3, waiting: 0 });
});

test("chat days use New York dates across summer time and the autumn repeated hour", () => {
  const messages = [
    message("jada", "me", "2026-07-02T03:59:00Z"),
    message("jada", "me", "2026-07-02T04:00:00Z"),
    message("aaron", "me", "2026-11-01T05:30:00Z"),
    message("aaron", "me", "2026-11-01T06:30:00Z")
  ];
  assert.equal(logic.empowerScore([], [], messages, CHAT_NOW), 3);
});

test("an unanswered question strictly older than 48 hours subtracts two", () => {
  const messages = [message("jada", "them", chatAgo(48 + 1 / 3600000), "Coffee?  ")];
  assert.equal(logic.empowerScore([{ confirmed: true }], [], messages, CHAT_NOW), 8);
  assert.deepEqual(logic.scoreParts([], [], messages, CHAT_NOW),
    { meetups: 0, answers: 0, chatDays: 0, waiting: 1 });
  assert.equal(logic.empowerScore([], [], messages, CHAT_NOW), 0);
});

test("recent questions, the exact 48-hour boundary, and statements have no waiting penalty", () => {
  const messages = [
    message("recent", "them", chatAgo(47), "Coffee?"),
    message("boundary", "them", chatAgo(48), "Coffee?"),
    message("statement", "them", chatAgo(100), "See you there."),
    message("app", "app", chatAgo(100), "Coffee?")
  ];
  assert.equal(logic.empowerScore([{ confirmed: true }], [], messages, CHAT_NOW), 10);
  assert.deepEqual(logic.waitingOn(messages, CHAT_NOW), []);
});

test("chatList gives one row per person, your turn first, newest first, with the waiting days", () => {
  const messages = [
    message("replied", "them", chatAgo(30), "Sounds good"),
    message("replied", "me", chatAgo(5), "See you there"),
    message("fresh", "me", chatAgo(9)),
    message("fresh", "them", chatAgo(2), "Coffee?"),
    message("overdue", "them", chatAgo(75), "Are you going Thursday?"),
    message("planned", "app", chatAgo(50), "Maya goes to Thursday Trivia."),
    message("older-mine", "me", chatAgo(200), "Hello")
  ];
  const before = JSON.stringify(messages);
  const rows = logic.chatList(messages, CHAT_NOW);
  assert.deepEqual(rows.map((r) => [r.personId, r.turn, r.waitingDays]), [
    ["fresh", "yours", null], ["planned", "yours", null], ["overdue", "yours", 3],
    ["replied", "theirs", null], ["older-mine", "theirs", null]]);
  assert.equal(rows[0].last.text, "Coffee?");
  assert.equal(rows[3].last.text, "See you there");
  assert.equal(JSON.stringify(messages), before);
  assert.deepEqual(logic.chatList([], CHAT_NOW), []);
  assert.deepEqual(logic.chatList(), []);
});

test("chatList skips messages with no person or a broken time", () => {
  assert.deepEqual(logic.chatList([{ from: "them", at: "not a date", personId: "x", text: "Hi" }, { from: "them", at: chatAgo(1), text: "Hi" }], CHAT_NOW), []);
});

test("waitingOn uses the chronological last message, orders oldest first and floors elapsed days", () => {
  const messages = [
    message("answered", "me", chatAgo(10)),
    message("jada", "them", chatAgo(49), "Coming?"),
    message("aaron", "them", chatAgo(95), "Coffee? \n"),
    message("answered", "them", chatAgo(80), "Coming?"),
    message("jada", "them", chatAgo(120), "An older question?"),
    message("statement", "them", chatAgo(70), "See you there."),
    message("statement", "them", chatAgo(90), "Coming?"),
    message("app-last", "app", chatAgo(60), "A new plan"),
    message("app-last", "them", chatAgo(90), "Coming?")
  ];
  const before = JSON.stringify(messages);
  assert.deepEqual(logic.waitingOn(messages, CHAT_NOW),
    [{ personId: "aaron", days: 3 }, { personId: "jada", days: 2 }]);
  assert.equal(JSON.stringify(messages), before);
  assert.deepEqual(logic.waitingOn([], CHAT_NOW), []);
  assert.deepEqual(logic.waitingOn(), []);
});

test("omitting new score arguments preserves the legacy values and parts shape", () => {
  const meetups = [{ confirmed: true }, { confirmed: false }];
  const answers = [{ choice: "a" }, { choice: "b" }, { choice: "skip" }];
  assert.equal(logic.empowerScore(meetups, answers), 12);
  assert.equal(logic.empowerScore([], []), 0);
  assert.deepEqual(logic.scoreParts(meetups, answers), { meetups: 1, answers: 2 });
  assert.deepEqual(logic.scoreParts([], [], [], CHAT_NOW),
    { meetups: 0, answers: 0, chatDays: 0, waiting: 0 });
});

test("Given a meetup logged today with someone, canLogMeetup blocks a second one until tomorrow", () => {
  const meetups = [{ personId: "u001", at: at(2026, 11, 4, 10).toISOString(), confirmed: true }];
  assert.equal(logic.canLogMeetup(meetups, "u001", at(2026, 11, 4, 22)), false);
  assert.equal(logic.canLogMeetup(meetups, "u002", at(2026, 11, 4, 22)), true);
  assert.equal(logic.canLogMeetup(meetups, "u001", at(2026, 11, 5, 9)), true);
});

/* ---------- Comfort ladder ---------- */

test("groupLevel: Cozy is small and structured, Open is open mingling or big groups", () => {
  assert.equal(logic.groupLevel(group("g01")), "cozy");    // trivia: high, 8
  assert.equal(logic.groupLevel(group("g06")), "social");  // board games: high, 14
  assert.equal(logic.groupLevel(group("g02")), "social");  // run club: medium, 15
  assert.equal(logic.groupLevel(group("g11")), "open");    // open mic: low, 25
});

test("Given a user at Cozy, Then picks skip groups two steps up and mark down groups one step up", () => {
  const cozy = { interests: ["music", "games", "trivia"], freeSlots: ["mon-eve", "thu-eve", "fri-eve"], step: "cozy" };
  const picks = logic.rankPicks(sessionsFrom(WED), GROUPS, cozy, [], WED, 15);
  assert.ok(!picks.some((p) => logic.groupLevel(p.group) === "open"));
  const board = sessionsFrom(WED).find((s) => s.groupId === "g06");
  const atCozy = logic.scoreSession(board, group("g06"), cozy, { attendedGroupIds: [] }).score;
  const atSocial = logic.scoreSession(board, group("g06"), Object.assign({}, cozy, { step: "social" }), { attendedGroupIds: [] }).score;
  assert.equal(atSocial - atCozy, 3);
});

test("Given 3 attended sessions rated Good or Great since the last change, stepUpDue moves up one step", () => {
  const cs = [1, 2, 3, 4].map((i) => ({ id: "c" + i, status: "attended", startsAt: at(2026, 10, i * 7, 19).toISOString() }));
  const rated = (ids, enjoyed) => ids.map((id) => ({ commitmentId: id, enjoyed }));
  assert.equal(logic.stepUpDue({ step: "cozy" }, cs, rated(["c1", "c2"], 3)), null);
  assert.equal(logic.stepUpDue({ step: "cozy" }, cs, rated(["c1", "c2", "c3"], 2)), "social");
  assert.equal(logic.stepUpDue({ step: "cozy" }, cs, rated(["c1", "c2", "c3"], 1)), null); // "Meh" doesn't count
  // Only sessions after the step last changed count.
  const changed = { step: "social", stepChangedAt: at(2026, 10, 15).toISOString() };
  assert.equal(logic.stepUpDue(changed, cs, rated(["c1", "c2", "c3", "c4"], 3)), null);
  assert.equal(logic.stepUpDue({ step: "open" }, cs, rated(["c1", "c2", "c3"], 3)), null);
});

test("stepDown moves one step down and stops at Cozy", () => {
  assert.equal(logic.stepDown("open"), "social");
  assert.equal(logic.stepDown("social"), "cozy");
  assert.equal(logic.stepDown("cozy"), "cozy");
});

/* ---------- Say vs do: "Still free?" ---------- */

const missedThu = (day, extra = {}) => Object.assign({ id: "m" + day, groupId: "g01", startsAt: at(2026, 10, day, 19).toISOString(), status: "missed" }, extra);
const SAT = at(2026, 10, 31, 12);
const THU_FAN = { freeSlots: ["thu-eve", "sat-am"] };

test("Given 2 missed Thursday sessions in 4 weeks, Then we ask about Thursday evenings", () => {
  assert.deepEqual(logic.slotsToCheck(THU_FAN, [missedThu(22)], GROUPS, SAT), []);
  assert.deepEqual(logic.slotsToCheck(THU_FAN, [missedThu(22), missedThu(29)], GROUPS, SAT), ["thu-eve"]);
});

test("Early cancellations and misses older than 4 weeks don't count; unmarked past sessions do", () => {
  assert.deepEqual(logic.slotsToCheck(THU_FAN, [missedThu(22), missedThu(29, { status: "cancelled" })], GROUPS, SAT), []);
  assert.deepEqual(logic.slotsToCheck(THU_FAN, [missedThu(1), missedThu(29)], GROUPS, SAT), []);
  assert.deepEqual(logic.slotsToCheck(THU_FAN, [missedThu(22), missedThu(29, { status: "committed" })], GROUPS, SAT), ["thu-eve"]);
});

test("Yes keeps the slot and restarts the count; No removes it; we ask again after 2 new misses", () => {
  const twoMisses = [missedThu(22), missedThu(29)];
  const yes = logic.answerSlotCheck(THU_FAN, "thu-eve", true, SAT);
  assert.deepEqual(yes.freeSlots, ["thu-eve", "sat-am"]);
  assert.deepEqual(logic.slotsToCheck(yes, twoMisses, GROUPS, SAT), []);
  const later = twoMisses.concat([{ id: "n1", groupId: "g01", startsAt: at(2026, 11, 5, 19).toISOString(), status: "missed" },
    { id: "n2", groupId: "g01", startsAt: at(2026, 11, 12, 19).toISOString(), status: "missed" }]);
  assert.deepEqual(logic.slotsToCheck(yes, later, GROUPS, at(2026, 11, 14, 12)), ["thu-eve"]);
  const no = logic.answerSlotCheck(THU_FAN, "thu-eve", false, SAT);
  assert.deepEqual(no.freeSlots, ["sat-am"]);
  assert.deepEqual(THU_FAN.freeSlots, ["thu-eve", "sat-am"]); // original not changed
});

test("Until they answer, sessions in a slot we're asking about score 3 lower", () => {
  const rick = Object.assign({}, RICK);
  const thu = at(2026, 11, 2, 12); // Monday; misses on Oct 22 and 29
  const sessions = schedule.upcomingSessions(GROUPS, thu, 7);
  const triviaWith = logic.rankPicks(sessions, GROUPS, rick, [missedThu(22), missedThu(29)], thu, 15).find((p) => p.group.id === "g01");
  const triviaWithout = logic.rankPicks(sessions, GROUPS, rick, [], thu, 15).find((p) => p.group.id === "g01");
  assert.equal(triviaWithout.score - triviaWith.score, 3);
});

/* ---------- Picks v2: "Glad you went" ---------- */

const triviaSession = () => sessionsFrom(WED).find((s) => s.groupId === "g01");
const score = (profile, history) => logic.scoreSession(triviaSession(), group("g01"), profile, history);
const ratedTrivia = (n, wouldReturn) => {
  const cs = []; const rs = [];
  for (let i = 0; i < n; i++) {
    cs.push({ id: "t" + i, groupId: "g01", startsAt: at(2026, 10, 1 + i * 7, 19).toISOString(), status: "attended" });
    rs.push({ commitmentId: "t" + i, enjoyed: 2, wouldReturn });
  }
  return { cs, rs };
};

test("PRD example: Rick, trivia twice and would go back, Emeka (Kindling) going, Thursday evening", () => {
  const { cs, rs } = ratedTrivia(2, true);
  const familiar = { [triviaSession().id]: { count: 1, warm: 1, firstName: "Emeka" } };
  const h = logic.historyFor(RICK, cs, rs, GROUPS, WED, familiar);
  const r = score(RICK, h);
  // +4 time, +3 been, +2 would go back, +2 Emeka, +4 interests (trivia, games), +2 activity (Social)
  assert.equal(r.score, 17);
  assert.match(logic.explain(r.reasons), /time you're free.*interests|you like trivia|been before/i);
  assert.ok(r.reasons.includes("Emeka's going"));
});

test("Rated 'probably not' costs 4 points; twice hides the group from picks", () => {
  const once = ratedTrivia(1, false);
  const h1 = logic.historyFor(RICK, once.cs, once.rs, GROUPS, WED);
  assert.equal(h1.lastWouldReturn.g01, false);
  const twice = ratedTrivia(2, false);
  const picks = logic.rankPicks(sessionsFrom(WED), GROUPS, RICK, twice.cs, WED, 15, { reflections: twice.rs });
  assert.ok(!picks.some((p) => p.group.id === "g01"));
});

test("Familiar faces add +1 each, +2 each at Kindling or warmer, up to +5", () => {
  const id = triviaSession().id;
  const base = score(RICK, { regularGroupCount: 2 }).score;
  assert.equal(score(RICK, { regularGroupCount: 2, familiarBySession: { [id]: { count: 2, warm: 0, firstName: "A" } } }).score - base, 2);
  assert.equal(score(RICK, { regularGroupCount: 2, familiarBySession: { [id]: { count: 2, warm: 2, firstName: "A" } } }).score - base, 4);
  assert.equal(score(RICK, { regularGroupCount: 2, familiarBySession: { [id]: { count: 4, warm: 4, firstName: "A" } } }).score - base, 5);
});

test("Explore early: +1 for an untried group while the user has fewer than 2 regular groups", () => {
  assert.equal(score(RICK, { regularGroupCount: 0 }).score - score(RICK, { regularGroupCount: 2 }).score, 1);
});

test("Quiz novelty and rhythm: new-seekers get +1 for new groups, routine-lovers +1 for a slot they keep", () => {
  const h = { regularGroupCount: 2 };
  const plain = score(RICK, h).score;
  assert.equal(score(Object.assign({}, RICK, { traits: { novelty: 1 } }), h).score - plain, 1);
  const been = { regularGroupCount: 2, attendedGroupIds: ["g01"], attendedSlots: ["thu-eve"] };
  const beenPlain = score(RICK, been).score;
  assert.equal(score(Object.assign({}, RICK, { traits: { novelty: -1 } }), been).score - beenPlain, 1);
  assert.equal(score(Object.assign({}, RICK, { traits: { rhythm: -1 } }), been).score - beenPlain, 1);
});

test("Reasons are sorted by points, with 'fits a time you're free' last since nearly every pick has it", () => {
  const r = score(RICK, { regularGroupCount: 2, attendedGroupIds: ["g01"] });
  assert.equal(r.reasons[0], "you like trivia");                       // +4
  assert.equal(r.reasons[1], "you've been before, and going back is how it sticks"); // +3
  assert.equal(r.reasons[r.reasons.length - 1], "it fits a time you're free");
});

/* ---------- Session threads (E16) ---------- */

test("threadOpen: locked until check-in, open for 7 days after the session ends, then closed", () => {
  const c = { startsAt: at(2026, 11, 5, 19).toISOString(), status: "attended" }; // trivia, 2 hours
  assert.equal(logic.threadOpen(Object.assign({}, c, { status: "committed" }), group("g01"), at(2026, 11, 5, 22)), "locked");
  assert.equal(logic.threadOpen(null, group("g01"), WED), "locked");
  assert.equal(logic.threadOpen(c, group("g01"), at(2026, 11, 12, 20)), "open");   // 6 days 23 hours after the end
  assert.equal(logic.threadOpen(c, group("g01"), at(2026, 11, 12, 21)), "closed"); // exactly 7 days after
});

/* ---------- Pick lines in a friend's voice ---------- */

test("pitch: a friend who remembers, from the user's own history", () => {
  const s = triviaSession();
  const g = group("g01");
  const going = (extra) => ({ [s.id]: Object.assign({ count: 1, warm: 0, firstName: "Emeka" }, extra) });
  // Someone you met is going and you said you'd be back: names Emeka and mentions coming back.
  const a = logic.pitch(s, g, RICK, { familiarBySession: going(), lastWouldReturn: { g01: true }, visitsByGroup: { g01: 2 } });
  assert.match(a, /Emeka/);
  assert.match(a, /back/);
  assert.match(a, /habit|Thursday thing/);
  // Two sentences at most, and the same every time for the same user and session.
  assert.ok(a.split(". ").length <= 3);
  assert.equal(logic.pitch(s, g, RICK, { familiarBySession: going(), lastWouldReturn: { g01: true }, visitsByGroup: { g01: 2 } }), a);
  // New to them: the group's own description says why it's easy to walk in.
  const b = logic.pitch(s, g, RICK, {});
  assert.match(b, /trivia/);
  assert.ok(b.endsWith(g.description));
  assert.match(logic.pitch(s, g, { interests: [] }, {}), /new|fresh/i);
  assert.match(logic.pitch(s, g, RICK, { familiarBySession: going({ count: 3 }) }), /Emeka and 2 others you've met are going/);
});

test("pitch varies by design: different users get different phrasings for the same situation", () => {
  const s = triviaSession();
  const lines = new Set();
  for (let i = 0; i < 30; i++) {
    const user = Object.assign({}, RICK, { createdAt: "user-" + i });
    lines.add(logic.pitch(s, group("g01"), user, { lastWouldReturn: { g01: true }, visitsByGroup: { g01: 1 } }));
  }
  assert.ok(lines.size >= 4, "got " + lines.size + " phrasings");
});

test("Given three picks on one page, pitch never repeats a phrasing", () => {
  const used = [];
  const lines = ["s1", "s2", "s3"].map((id) =>
    logic.pitch(Object.assign({}, triviaSession(), { id }), group("g01"), RICK, { lastWouldReturn: { g01: true }, visitsByGroup: { g01: 4 } }, used));
  const parts = lines.flatMap((l) => l.split(/(?<=\.) /));
  assert.equal(new Set(parts).size, parts.length, lines.join(" / "));
});

test("pitch keeps names capitalised mid-sentence", () => {
  const s = triviaSession();
  for (let i = 0; i < 20; i++) {
    const line = logic.pitch(s, group("g01"), Object.assign({}, RICK, { createdAt: "u" + i }),
      { familiarBySession: { [s.id]: { count: 1, warm: 0, firstName: "Ava" } }, lastWouldReturn: { g01: true } });
    assert.match(line, /Ava/);
  }
});

test("historyFor counts visits per group for pitch", () => {
  const { cs, rs } = ratedTrivia(2, true);
  assert.deepEqual(logic.historyFor(RICK, cs, rs, GROUPS, WED).visitsByGroup, { g01: 2 });
});

/* ---------- Empower score: ember levels ---------- */

test("emberLevel: spark under 10, warm from 10, glow from 30, blaze from 60", () => {
  assert.deepEqual(logic.emberLevel(0), { level: 0, name: "spark", next: 10 });
  assert.deepEqual(logic.emberLevel(23), { level: 1, name: "warm", next: 30 });
  assert.deepEqual(logic.emberLevel(30), { level: 2, name: "glow", next: 60 });
  assert.deepEqual(logic.emberLevel(120), { level: 3, name: "blaze", next: null });
});

test("awaitingReply lists threads where they spoke last: overdue questions first, then newest", () => {
  const messages = [
    message("answered", "them", chatAgo(30), "Coming?"),
    message("answered", "me", chatAgo(10)),
    message("jada", "them", chatAgo(49), "Coming?"),
    message("aaron", "them", chatAgo(95), "Coffee?"),
    message("fresh", "them", chatAgo(2), "See you Thursday!"),
    message("older", "me", chatAgo(60)),
    message("older", "them", chatAgo(50), "Sounds good."),
    message("app-last", "them", chatAgo(90), "Coming?"),
    message("app-last", "app", chatAgo(60), "A new plan"),
    message("future", "them", chatAgo(-5), "Not yet sent")
  ];
  const before = JSON.stringify(messages);
  const found = logic.awaitingReply(messages, CHAT_NOW);
  assert.deepEqual(found.map((w) => w.personId), ["aaron", "jada", "fresh", "older"]);
  assert.deepEqual(found.map((w) => w.overdue), [true, true, false, false]);
  assert.deepEqual(found[0], { personId: "aaron", text: "Coffee?", at: chatAgo(95), days: 3, overdue: true });
  assert.equal(JSON.stringify(messages), before);
  assert.deepEqual(logic.awaitingReply([], CHAT_NOW), []);
  assert.deepEqual(logic.awaitingReply(undefined, CHAT_NOW), []);
});

test("scoreParts counts confirmed meetups and real answers", () => {
  const meetups = [{ confirmed: true }, { confirmed: false }];
  const answers = [{ choice: "a" }, { choice: "skip" }, { choice: "b" }];
  assert.deepEqual(logic.scoreParts(meetups, answers), { meetups: 1, answers: 2 });
});

/* ---------- This week: swipe to decide ---------- */

test("swipesLeft: 3 a week, one used per pass in the last 7 days", () => {
  const pass = (daysAgo) => ({ sessionId: "s" + daysAgo, groupId: "g01", at: new Date(WED.getTime() - daysAgo * 864e5).toISOString() });
  assert.equal(logic.swipesLeft([], WED), 3);
  assert.equal(logic.swipesLeft([pass(1), pass(2)], WED), 1);
  assert.equal(logic.swipesLeft([pass(1), pass(2), pass(3), pass(4)], WED), 0);
  assert.equal(logic.swipesLeft([pass(8), pass(9), pass(10)], WED), 3); // last week's don't count
  assert.equal(logic.passesThisWeek([pass(1), pass(8)], WED).length, 1);
});

test("picksPending: on until something is chosen this week or the picks run out", () => {
  const ago = (days) => new Date(WED.getTime() - days * 864e5).toISOString();
  const pass = (daysAgo) => ({ sessionId: "s" + daysAgo, groupId: "g01", at: ago(daysAgo) });
  const made = (startsDaysAgo, createdDaysAgo, status) => ({ id: "c", groupId: "g01", startsAt: ago(startsDaysAgo), createdAt: ago(createdDaysAgo), status: status || "committed" });
  assert.equal(logic.picksPending([], [], WED), true);
  assert.equal(logic.picksPending(undefined, undefined, WED), true);
  assert.equal(logic.picksPending([made(20, 30, "attended")], [pass(1)], WED), true);   // old history only
  assert.equal(logic.picksPending([made(-2, 30)], [], WED), false);                     // something still ahead
  assert.equal(logic.picksPending([made(1, 3, "attended")], [], WED), false);           // chosen this week, already been
  assert.equal(logic.picksPending([made(-2, 1, "cancelled")], [], WED), true);          // a cancelled plan is not a choice
  assert.equal(logic.picksPending([], [pass(1), pass(2), pass(3)], WED), false);        // no picks left to see
  assert.equal(logic.picksPending([{ id: "c", startsAt: ago(20), status: "attended" }], [], WED), true); // no createdAt
});

test("Given a group swiped left, rankPicks offers the next best instead", () => {
  const first = logic.rankPicks(sessionsFrom(WED), GROUPS, RICK, [], WED, 1)[0];
  const next = logic.rankPicks(sessionsFrom(WED), GROUPS, RICK, [], WED, 1, { passedGroupIds: [first.group.id] })[0];
  assert.notEqual(next.group.id, first.group.id);
});

test("Given passes this week, When I undo a pass, Then only the most recent pass of that session is removed", () => {
  const passes = [
    { sessionId: "s1", groupId: "g01", at: "2026-11-09T10:00:00Z" },
    { sessionId: "s2", groupId: "g02", at: "2026-11-09T10:01:00Z" },
    { sessionId: "s1", groupId: "g01", at: "2026-11-09T10:02:00Z" }
  ];
  const after = logic.undoPass(passes, "s1");
  assert.deepEqual(after.map((p) => p.at), ["2026-11-09T10:00:00Z", "2026-11-09T10:01:00Z"]);
  assert.equal(passes.length, 3, "the original list is not changed");
  assert.equal(logic.swipesLeft(after, new Date("2026-11-09T12:00:00Z")), 1);
});

test("Given no pass for that session, When I undo, Then nothing changes", () => {
  const passes = [{ sessionId: "s2", groupId: "g02", at: "2026-11-09T10:01:00Z" }];
  assert.deepEqual(logic.undoPass(passes, "nope"), passes);
  assert.deepEqual(logic.undoPass([], "s1"), []);
});

test("Given the last pass of the week, Then Undo stays available for a short, positive grace window", () => {
  assert.equal(logic.UNDO_GRACE_SECONDS, 8);
});
