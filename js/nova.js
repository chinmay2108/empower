/* ==========================================================================
   nova.js: what Nova, the in-app assistant, can look up

   Nova, the agent behind Empower.agent (docs/mechanics.md), is supportive,
   not directive: it puts facts in front of the user ("you met Emeka at
   trivia on Nov 12, 4 sessions together") and lets them decide. So these functions look things up and never rank, score or
   recommend. Everything is pure: saved data and "now" are passed in.

   Most functions take `snap`, the user's saved data as the store returns it:
     { profile, commitments, reflections, connections, messages, meetups,
       favorites, hostedEvents }
   Missing lists are treated as empty.
   ========================================================================== */

var Empower = typeof window !== "undefined" ? (window.Empower = window.Empower || {}) : {};

Empower.nova = (function () {
  /* In Node (tests) load the other rule files directly. */
  var logic = Empower.logic || (typeof require !== "undefined" ? require("./logic.js") : null);
  var people = Empower.people || (typeof require !== "undefined" ? require("./people.js") : null);
  var schedule = Empower.schedule || (typeof require !== "undefined" ? require("./schedule.js") : null);
  var DAY_MS = 86400000;

  function list(value) { return Array.isArray(value) ? value : []; }
  function byIdOf(items) {
    var map = {};
    items.forEach(function (x) { map[x.id] = x; });
    return map;
  }
  function daysBetween(fromIso, now) {
    return Math.floor((new Date(now).getTime() - new Date(fromIso).getTime()) / DAY_MS);
  }
  function firstName(person) { return String(person.name || "").split(" ")[0]; }

  /* When a connection was made: the session's date, the hosted event's
     start, or when it was saved. */
  function metWhen(connection, hostedEvents) {
    if (connection.hostedEventId) {
      var h = hostedEvents.find(function (e) { return e.id === connection.hostedEventId; });
      if (h) return h.startsAt;
    }
    var ymd = String(connection.sessionId || "").split("@")[1];
    if (ymd) {
      var p = ymd.split("-").map(Number);
      if (p.length === 3 && p.every(function (n) { return n > 0; })) return new Date(p[0], p[1] - 1, p[2]).toISOString();
    }
    return connection.addedAt || null;
  }

  /*
   * findPeople(population, query, connections)
   * People whose name matches what the user typed ("emeka", "Emeka K."),
   * case-insensitive, people the user has added first, then by name.
   * Returns at most 5. An empty query gives [].
   */
  function findPeople(population, query, connections) {
    var q = String(query || "").trim().toLowerCase().replace(/\.$/, "");
    if (!q) return [];
    var added = {};
    list(connections).forEach(function (k) { added[k.personId] = true; });
    return list(population).filter(function (p) {
      var name = p.name.toLowerCase();
      return name === q || name.replace(/\.$/, "") === q || name.split(" ")[0] === q || name.indexOf(q) === 0;
    }).sort(function (a, b) {
      return (added[b.id] ? 1 : 0) - (added[a.id] ? 1 : 0) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    }).slice(0, 5);
  }

  /*
   * personFacts(person, snap, groups, now)
   * Everything the user and this person share, as facts:
   *   { id, name, firstName, added, matched, metAt: { name, at } | null,
   *     sessionsTogether, hoursTogether, plansTogether, lastSeen, daysSinceSeen,
   *     sharedInterests[], favorite, meetups, lastMeetupAt,
   *     messages, lastMessage: { from, text, at } | null, stage }
   * lastSeen is the latest session you both attended (ISO) or null.
   */
  function personFacts(person, snap, groups, now) {
    var commitments = list(snap.commitments);
    var hosted = list(snap.hostedEvents);
    var connection = list(snap.connections).filter(function (k) { return k.personId === person.id; })
      .sort(function (a, b) { return (metWhen(a, hosted) || "") < (metWhen(b, hosted) || "") ? -1 : 1; })[0] || null;
    var time = people.timeTogether(person, commitments, groups);
    var together = people.sessionsTogether(person, commitments);
    var matched = !!(connection && snap.profile &&
      people.willAddBack(person, snap.profile, together, snap.profile.createdAt));
    var lastSeen = people.lastSeenTogether(person, commitments);
    var meetups = list(snap.meetups).filter(function (m) { return m.personId === person.id && m.confirmed; })
      .map(function (m) { return m.at; }).sort();
    var messages = list(snap.messages).filter(function (m) { return m.personId === person.id; })
      .sort(function (a, b) { return (a.at || "") < (b.at || "") ? -1 : 1; });
    var last = messages[messages.length - 1];
    return {
      id: person.id,
      name: person.name,
      firstName: firstName(person),
      added: !!connection,
      matched: matched,
      metAt: connection ? { name: logic.metAtName(connection, groups, hosted), at: metWhen(connection, hosted) } : null,
      sessionsTogether: time.sessions,
      hoursTogether: time.hours,
      plansTogether: time.plans,
      lastSeen: lastSeen,
      daysSinceSeen: lastSeen ? daysBetween(lastSeen, now) : null,
      sharedInterests: snap.profile ? people.sharedInterests(person, snap.profile) : [],
      favorite: list(snap.favorites).indexOf(person.id) !== -1,
      meetups: meetups.length,
      lastMeetupAt: meetups.length ? meetups[meetups.length - 1] : null,
      messages: messages.length,
      lastMessage: last ? { from: last.from, text: last.audio ? "Voice note" : last.text, at: last.at || null } : null,
      stage: people.warmthStage(time, matched)
    };
  }

  /*
   * groupHistory(group, snap, now)
   * The user's own record with one group:
   *   { groupId, name, attended, missed, cancelled, upcoming, firstAt, lastAt,
   *     hours, ratings: { great, good, meh }, wouldReturn: true | false | null,
   *     notes: [{ note, startsAt, enjoyed }] (newest first), peopleAdded }
   * firstAt / lastAt are the first and latest sessions attended.
   * wouldReturn is the answer from the latest rating, or null.
   */
  function groupHistory(group, snap, now) {
    var mine = list(snap.commitments).filter(function (c) { return c.groupId === group.id; });
    var counts = { attended: 0, missed: 0, cancelled: 0, committed: 0 };
    mine.forEach(function (c) { counts[logic.effectiveStatus(c, group, now)] += 1; });
    var attended = mine.filter(function (c) { return c.status === "attended"; })
      .map(function (c) { return c.startsAt; }).sort();
    var byId = byIdOf(mine);
    var rated = list(snap.reflections).filter(function (r) { return byId[r.commitmentId]; })
      .map(function (r) { return { r: r, startsAt: byId[r.commitmentId].startsAt }; })
      .sort(function (a, b) { return a.startsAt < b.startsAt ? 1 : -1; });
    var ratings = { great: 0, good: 0, meh: 0 };
    rated.forEach(function (x) { ratings[["", "meh", "good", "great"][x.r.enjoyed] || "meh"] += 1; });
    return {
      groupId: group.id,
      name: group.name,
      attended: counts.attended,
      missed: counts.missed,
      cancelled: counts.cancelled,
      upcoming: counts.committed,
      firstAt: attended[0] || null,
      lastAt: attended[attended.length - 1] || null,
      hours: Math.round(counts.attended * group.durationMin / 6) / 10,
      ratings: ratings,
      wouldReturn: rated.length ? !!rated[0].r.wouldReturn : null,
      notes: rated.filter(function (x) { return x.r.note; })
        .map(function (x) { return { note: x.r.note, startsAt: x.startsAt, enjoyed: x.r.enjoyed }; }),
      peopleAdded: list(snap.connections).filter(function (k) { return k.groupId === group.id; }).length
    };
  }

  /*
   * notesTimeline(snap, groups)
   * Every note the user left when checking in, newest first:
   *   [{ note, startsAt, groupId, groupName, enjoyed }]
   */
  function notesTimeline(snap, groups) {
    var byId = byIdOf(list(snap.commitments));
    var groupById = byIdOf(groups);
    return list(snap.reflections).filter(function (r) { return r.note && byId[r.commitmentId]; })
      .map(function (r) {
        var c = byId[r.commitmentId];
        return { note: r.note, startsAt: c.startsAt, groupId: c.groupId,
          groupName: groupById[c.groupId] ? groupById[c.groupId].name : "", enjoyed: r.enjoyed };
      })
      .sort(function (a, b) { return a.startsAt < b.startsAt ? 1 : -1; });
  }

  /*
   * sessionFacts(session, group, snap, population, now)
   * One dated session and how it relates to the user:
   *   { sessionId, groupId, name, category, venue, startsAt, endsAt, durationMin,
   *     structure, mode, typicalSize, status, leaveAt, travelMode, withPersonId,
   *     inFreeTime, timesBefore, knownGoing: [{ id, name }], goingCount }
   * status is the user's commitment status ("committed", "attended", ...) or null.
   * knownGoing are people the user has added who are there (or going).
   * timesBefore counts sessions of this group attended before this one.
   */
  function sessionFacts(session, group, snap, population, now) {
    var commitments = list(snap.commitments);
    var mine = commitments.filter(function (c) { return c.sessionId === session.id && c.status !== "cancelled"; })[0] ||
      commitments.filter(function (c) { return c.sessionId === session.id; })[0] || null;
    var added = {};
    list(snap.connections).forEach(function (k) { added[k.personId] = true; });
    var going = people.attendeesOf(list(population), session);
    var freeSlots = snap.profile ? list(snap.profile.freeSlots) : [];
    return {
      sessionId: session.id,
      groupId: group.id,
      name: group.name,
      category: group.category || "",
      venue: group.venue || "",
      startsAt: session.startsAt,
      endsAt: session.endsAt,
      durationMin: group.durationMin,
      structure: group.structure || "",
      mode: group.mode || "",
      typicalSize: group.typicalSize || null,
      status: mine ? logic.effectiveStatus(mine, group, now) : null,
      leaveAt: mine ? mine.leaveAt || null : null,
      travelMode: mine ? mine.travelMode || null : null,
      withPersonId: mine ? mine.withPersonId || null : null,
      inFreeTime: freeSlots.indexOf(logic.slotFor(session.startsAt)) !== -1,
      timesBefore: commitments.filter(function (c) {
        return c.groupId === group.id && c.status === "attended" && c.startsAt < session.startsAt;
      }).length,
      knownGoing: going.filter(function (p) { return added[p.id]; })
        .map(function (p) { return { id: p.id, name: p.name }; }),
      goingCount: going.length
    };
  }

  /*
   * weekAhead(snap, groups, population, now, days)
   * Every session in the next `days` days (default 7), soonest first, each as
   * sessionFacts. In time order on purpose: Nova lays out the week and the
   * user chooses. The weekly picks stay on This week.
   */
  function weekAhead(snap, groups, population, now, days) {
    var byId = byIdOf(groups);
    var start = new Date(now).getTime();
    return schedule.upcomingSessions(groups, new Date(now), days || 7)
      .filter(function (s) { return new Date(s.endsAt).getTime() > start; })
      .map(function (s) { return sessionFacts(s, byId[s.groupId], snap, population, now); });
  }

  return {
    findPeople: findPeople,
    personFacts: personFacts,
    groupHistory: groupHistory,
    notesTimeline: notesTimeline,
    sessionFacts: sessionFacts,
    weekAhead: weekAhead
  };
})();

if (typeof module !== "undefined") { module.exports = Empower.nova; }
