/* The sample user that Me > Demo tools loads (js/demo.js), as the saved data
   the app keeps for them: { profile, answers, commitments, reflections,
   connections, meetups, messages }. Each key is a store kind, so the browser
   tests can seed it as "empower.<kind>" in localStorage and the unit tests
   can seed their localStorage shim the same way.

   Demo history is all in the past, so this adds one commitment to the next
   session of a group the user already goes to. That is what a user who has
   just committed on This week has, and it gives the agent an "event" to find.
   Pass { committed: false } for history only. Pass { upcoming: true } to pick only
   a session that has not started yet: by default a group that met earlier today
   can be picked, which tests on the real clock cannot use (a Saturday evening on
   the New York groups gave no next commitment, 2026-12-05). */

const demo = require("../../js/demo.js");
const logic = require("../../js/logic.js");
const schedule = require("../../js/schedule.js");
const GROUPS = require("../../data/groups.js");
const POPULATION = require("../../data/population.js");
const QUESTIONS = require("../../data/questions.js");

function sampleUser(key, now, options) {
  const data = demo.build(key, now, GROUPS, POPULATION, QUESTIONS);
  if (options && options.committed === false) return data;
  const mine = new Set(data.commitments.map((c) => c.groupId));
  const upcoming = options && options.upcoming;
  const next = schedule.upcomingSessions(GROUPS, now, 14).find((s) => mine.has(s.groupId) && (!upcoming || new Date(s.startsAt) > now));
  data.commitments.push({
    id: "sample-next", sessionId: next.id, groupId: next.groupId, startsAt: next.startsAt,
    leaveAt: logic.suggestLeaveTime(next.startsAt, "walk"), travelMode: "walk",
    status: "committed", createdAt: now.toISOString()
  });
  return data;
}

module.exports = { sampleUser };
