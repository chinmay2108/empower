/* ==========================================================================
   people.js: other users (the synthetic population) as pure functions

   The population (data/population.js) lists each person's group memberships
   with a weekly attendance probability. Whether a person attends a given
   session is decided by a deterministic hash of (person, group, week), so:
     - past weeks give a stable attendance history,
     - upcoming weeks give a stable "who's going",
     - nothing per-session needs storing, and every answer is repeatable.

   Matching: after a session, the user adds people who were there. Each
   person "adds back" or not, decided the same deterministic way from how
   much they have in common with the user. Chat replies are rule-based.
   ========================================================================== */

var Empower = typeof window !== "undefined" ? (window.Empower = window.Empower || {}) : {};

Empower.people = (function () {
  /* Uses logic.slotFor; in Node (tests) load it directly. */
  var logic = Empower.logic || (typeof require !== "undefined" ? require("./logic.js") : null);
  var WEEK_ZERO = new Date(2026, 0, 4); // a Sunday; week 0 starts here (local time)
  var REGULAR_MIN = 4;                  // attended 4 of the last 8 weeks

  /* hash01(text): FNV-1a hash scaled to [0, 1). Same text, same number. */
  function hash01(text) {
    var h = 2166136261;
    for (var i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h / 4294967296;
  }

  /* weekIndex(date): whole weeks since WEEK_ZERO, Sunday to Saturday. */
  function weekIndex(date) {
    var d = new Date(date);
    var day = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    return Math.floor(Math.round((day - WEEK_ZERO) / 864e5) / 7);
  }

  function membership(person, groupId) {
    return person.memberships.find(function (m) { return m.groupId === groupId; }) || null;
  }

  /* attends(person, groupId, week): does this person go that week? */
  function attends(person, groupId, week) {
    var m = membership(person, groupId);
    if (!m || week < person.joinedWeek) return false;
    return hash01(person.id + "|" + groupId + "|" + week) < m.p;
  }

  /* attendeesOf(population, session): people at (or going to) a session. */
  function attendeesOf(population, session) {
    var week = weekIndex(session.startsAt);
    return population.filter(function (p) { return attends(p, session.groupId, week); });
  }

  /*
   * groupStats(population, groupId, now)
   * Over the 8 weeks before now: how many different people came, how many
   * are regulars (4+ of 8), and the average Empower turnout per session.
   */
  function groupStats(population, groupId, now) {
    var thisWeek = weekIndex(now);
    var counts = {};
    var total = 0;
    for (var w = thisWeek - 8; w < thisWeek; w++) {
      population.forEach(function (p) {
        if (attends(p, groupId, w)) { counts[p.id] = (counts[p.id] || 0) + 1; total += 1; }
      });
    }
    var ids = Object.keys(counts);
    return {
      people: ids.length,
      regulars: ids.filter(function (id) { return counts[id] >= REGULAR_MIN; }).length,
      avgTurnout: Math.round(total / 8 * 10) / 10
    };
  }

  function sharedInterests(person, profile) {
    var mine = (profile && profile.interests) || [];
    return person.interests.filter(function (i) { return mine.indexOf(i) !== -1; });
  }

  /*
   * sessionsTogether(person, commitments): how many sessions the user
   * attended where this person was also there.
   */
  function sessionsTogether(person, commitments) {
    return commitments.filter(function (c) {
      return c.status === "attended" && attends(person, c.groupId, weekIndex(c.startsAt));
    }).length;
  }

  /*
   * addBackChance(person, profile, together): 0.2 base, plus shared interests
   * (up to 3), the person's warmth, and repeat sessions together. Max 0.9.
   */
  function addBackChance(person, profile, together) {
    var p = 0.2 + 0.1 * Math.min(3, sharedInterests(person, profile).length) +
      0.3 * person.warmth + 0.1 * Math.min(2, Math.max(0, together - 1));
    return Math.min(0.9, Math.round(p * 100) / 100);
  }

  /* willAddBack: deterministic per (person, user). userKey = profile.createdAt. */
  function willAddBack(person, profile, together, userKey) {
    return hash01(person.id + "|addback|" + userKey) < addBackChance(person, profile, together);
  }

  /*
   * suggestPlan(person, profile, groups, sessions, now, excludeSessionIds)
   * The best upcoming session for the two of them: one of the person's
   * groups, preferring weeks they're going and times the user is free, and
   * skipping sessions the user already committed to or attended.
   * Returns { session, group, personGoing, fitsUser } or null.
   */
  function suggestPlan(person, profile, groups, sessions, now, excludeSessionIds) {
    var skip = excludeSessionIds || [];
    var t = new Date(now).getTime();
    var mine = (profile && profile.freeSlots) || [];
    var options = sessions.filter(function (s) {
      return new Date(s.startsAt).getTime() > t && membership(person, s.groupId) && skip.indexOf(s.id) === -1;
    }).map(function (s) {
      var going = attends(person, s.groupId, weekIndex(s.startsAt));
      var fits = mine.indexOf(logic.slotFor(s.startsAt)) !== -1;
      return { session: s, group: groups.find(function (g) { return g.id === s.groupId; }),
        personGoing: going, fitsUser: fits, rank: (going ? 2 : 0) + (fits ? 1 : 0) };
    }).sort(function (a, b) {
      return b.rank - a.rank || (a.session.startsAt < b.session.startsAt ? -1 : 1);
    });
    return options[0] || null;
  }

  /*
   * reply(person, text, turn): a short rule-based reply from a synthetic
   * person. turn = how many messages they've sent so far (varies wording).
   * Session 9 (agentic UX) is where this could become a model call.
   */
  function reply(person, text, turn) {
    var t = String(text || "").toLowerCase();
    var first = person.name.split(" ")[0];
    var warm = person.warmth >= 0.55;
    var pick = function (options) { return options[(turn + Math.floor(hash01(person.id + t) * 7)) % options.length]; };

    if (/\b(yes|yeah|yep|sure|down|deal|sounds good|let'?s|i'?m in|ok(ay)?)\b/.test(t)) {
      return pick(warm ? ["Yay! See you there 🙂", "Perfect, see you there!", "Great, I'll look out for you."]
        : ["Cool, see you there.", "Sounds good.", "Great, see you then."]);
    }
    if (/\b(when|what time|where)\b/.test(t)) {
      return "Same as the usual, I'll be there a few minutes early.";
    }
    if (/\b(hi|hey|hello|yo)\b/.test(t)) {
      return pick(warm ? ["Hey! Good to see you on here", "Hi! How's your week going?"] : ["Hey!", "Hi there."]);
    }
    if (t.indexOf("?") !== -1) {
      return pick(["Good question, I'm not sure yet!", "Hmm, maybe? Let's figure it out there.", "Probably! I'll let you know."]);
    }
    return pick(warm ? ["Ha, totally.", "Love that.", "Same here!", "That's great."] : ["Nice.", "Makes sense.", "Ha, yeah."]);
  }

  /* ---------- Warmth stages and tags ---------- */

  var STAGE_ORDER = ["none", "spark", "kindling", "warm", "glow", "bonfire"];

  function sharedSessions(person, commitments) {
    return commitments.filter(function (c) {
      return c.status === "attended" &&
        (c.withPersonId === person.id || attends(person, c.groupId, weekIndex(c.startsAt)));
    });
  }

  /*
   * timeTogether(person, commitments, groups)
   * Time with one person: sessions you both attended (a plan made together
   * from chat counts as both there), hours from those sessions' lengths,
   * plans made together from chat, weekend sessions, and sessions per group.
   * Returns { sessions, hours, plans, weekendSessions, byGroup: { groupId: n } }.
   */
  function timeTogether(person, commitments, groups) {
    var byId = {};
    groups.forEach(function (g) { byId[g.id] = g; });
    var shared = sharedSessions(person, commitments);
    var minutes = 0;
    var byGroup = {};
    var weekend = 0;
    shared.forEach(function (c) {
      minutes += (byId[c.groupId] && byId[c.groupId].durationMin) || 0;
      byGroup[c.groupId] = (byGroup[c.groupId] || 0) + 1;
      var day = new Date(c.startsAt).getDay();
      if (day === 0 || day === 6) weekend += 1;
    });
    return {
      sessions: shared.length,
      hours: Math.round(minutes / 6) / 10,
      plans: commitments.filter(function (c) { return c.withPersonId === person.id && c.status !== "cancelled"; }).length,
      weekendSessions: weekend,
      byGroup: byGroup
    };
  }

  /*
   * warmthStage(time, matched)
   * How warm a connection is, from timeTogether():
   *   spark    matched (you added each other)
   *   kindling 3 sessions together
   *   warm     10 hours together and at least one plan made together
   *   glow     50 hours (Hall: casual friend)
   *   bonfire  90 hours (Hall: friend)
   * Someone you keep seeing but haven't matched with can reach kindling
   * (a familiar face) but no further. Otherwise "none".
   */
  function warmthStage(time, matched) {
    var kindling = time.sessions >= 3;
    if (!matched) return kindling ? "kindling" : "none";
    if (time.hours >= 90) return "bonfire";
    if (time.hours >= 50) return "glow";
    if (time.hours >= 10 && time.plans >= 1) return "warm";
    if (kindling) return "kindling";
    return "spark";
  }

  /* stageRank(stage): position in the order, so pages can tell if a stage went up. */
  function stageRank(stage) {
    return STAGE_ORDER.indexOf(stage);
  }

  /*
   * pairTags(person, commitments, groups)
   * Labels for the pair's shared history (never for the person alone):
   *   "<Group> regulars"  4+ sessions of the same group together
   *   "First-timers"      they were at your first session of a group, and it
   *                       was their first time there too
   *   "Weekend crew"      3+ weekend sessions together
   *   "Plan makers"       you committed to a session together from chat
   */
  function pairTags(person, commitments, groups) {
    var time = timeTogether(person, commitments, groups);
    var tags = [];
    groups.forEach(function (g) {
      if ((time.byGroup[g.id] || 0) >= 4) tags.push(g.name + " regulars");
    });
    if (firstTimers(person, commitments)) tags.push("First-timers");
    if (time.weekendSessions >= 3) tags.push("Weekend crew");
    if (time.plans >= 1) tags.push("Plan makers");
    return tags;
  }

  function firstTimers(person, commitments) {
    var attended = commitments.filter(function (c) { return c.status === "attended"; })
      .sort(function (a, b) { return a.startsAt < b.startsAt ? -1 : 1; });
    var seen = {};
    return attended.some(function (c) {
      if (seen[c.groupId]) return false;
      seen[c.groupId] = true;
      var week = weekIndex(c.startsAt);
      if (!attends(person, c.groupId, week)) return false;
      for (var w = person.joinedWeek; w < week; w++) {
        if (attends(person, c.groupId, w)) return false;
      }
      return true;
    });
  }

  /*
   * familiarGoing(population, sessions, connections, commitments, groups, profile)
   * For each session, the people the user has met (added after a session)
   * who are going: { sessionId: { count, warm, firstName } }. warm counts
   * mutual matches at Kindling or warmer. Feeds Empower.logic.rankPicks.
   */
  function familiarGoing(population, sessions, connections, commitments, groups, profile) {
    var met = {};
    (connections || []).forEach(function (k) { met[k.personId] = true; });
    var out = {};
    if (!Object.keys(met).length) return out;
    var userKey = profile && profile.createdAt;
    sessions.forEach(function (s) {
      var going = attendeesOf(population, s).filter(function (p) { return met[p.id]; });
      if (!going.length) return;
      var warm = going.filter(function (p) {
        var together = sessionsTogether(p, commitments);
        if (!willAddBack(p, profile, together, userKey)) return false;
        return stageRank(warmthStage(timeTogether(p, commitments, groups), true)) >= stageRank("kindling");
      }).length;
      out[s.id] = { count: going.length, warm: warm, firstName: going[0].name.split(" ")[0] };
    });
    return out;
  }

  /*
   * friendsGoing(population, sessions, connections)
   * For each session, the people the user has added who are going, as
   * people: { sessionId: [person, ...] }, in population order. Sessions
   * nobody they know is going to are left out. "Friends" here means
   * everyone they added, whether or not it is mutual yet.
   */
  function friendsGoing(population, sessions, connections) {
    var met = {};
    (connections || []).forEach(function (k) { met[k.personId] = true; });
    var out = {};
    if (!Object.keys(met).length) return out;
    (sessions || []).forEach(function (s) {
      var going = attendeesOf(population, s).filter(function (p) { return met[p.id]; });
      if (going.length) out[s.id] = going;
    });
    return out;
  }

  var THREAD_LINES = [
    "That was fun, thanks everyone!", "Same time next week?", "Great to meet the new faces tonight.",
    "Who's in for next week?", "Thanks for having me on your team!", "Already looking forward to the next one.",
    "Nice meeting you all.", "Best one in a while."
  ];

  /*
   * threadSeed(population, session, groupDurationMin)
   * What other people posted in a session's thread (synthetic): 2 or 3 of
   * the people who were there, each with one line, a little after it
   * ended. Same session, same posts. Returns [{ personId, name, text, at }].
   */
  function threadSeed(population, session, groupDurationMin) {
    var end = new Date(session.startsAt).getTime() + (groupDurationMin || 0) * 60000;
    var there = attendeesOf(population, session).slice().sort(function (a, b) {
      return hash01(session.groupId + session.startsAt + a.id) - hash01(session.groupId + session.startsAt + b.id);
    });
    var count = Math.min(there.length, 2 + Math.floor(hash01(session.startsAt + "|n") * 2));
    return there.slice(0, count).map(function (p, i) {
      return {
        personId: p.id, name: p.name,
        text: THREAD_LINES[Math.floor(hash01(p.id + session.startsAt) * THREAD_LINES.length)],
        at: new Date(end + (i + 1) * 40 * 60000).toISOString()
      };
    });
  }

  /*
   * introFor(population, session, profile, connections)
   * At most one intro per session (E9): someone going who is a regular
   * there (4+ of the last 8 weeks), shares at least one interest with the
   * user, and hasn't been added yet. Most shared interests wins, then the
   * most regular, then id. Returns { person, shared[] } or null.
   */
  function introFor(population, session, profile, connections) {
    var added = {};
    (connections || []).forEach(function (k) { added[k.personId] = true; });
    var week = weekIndex(session.startsAt);
    var best = null;
    attendeesOf(population, session).forEach(function (p) {
      if (added[p.id]) return;
      var shared = sharedInterests(p, profile);
      if (!shared.length) return;
      var visits = 0;
      for (var w = week - 8; w < week; w++) if (attends(p, session.groupId, w)) visits += 1;
      if (visits < REGULAR_MIN) return;
      var better = !best || shared.length > best.shared.length ||
        (shared.length === best.shared.length && (visits > best.visits || (visits === best.visits && p.id < best.person.id)));
      if (better) best = { person: p, shared: shared, visits: visits };
    });
    return best ? { person: best.person, shared: best.shared } : null;
  }

  /*
   * familiarFaces(population, commitments, connections, minSessions)
   * People the user keeps seeing but hasn't added: [{ person, sessions, last }]
   * with at least minSessions (default 3) sessions together, most first,
   * at most 5. last is the latest commitment you were both at, so the
   * user can add them "from" that session. Lets the app say "You've been
   * at 3 sessions with Hassan".
   */
  function familiarFaces(population, commitments, connections, minSessions) {
    var min = minSessions || 3;
    var added = {};
    (connections || []).forEach(function (k) { added[k.personId] = true; });
    return population
      .filter(function (p) { return !added[p.id]; })
      .map(function (p) {
        var shared = sharedSessions(p, commitments).sort(function (a, b) { return a.startsAt < b.startsAt ? -1 : 1; });
        return { person: p, sessions: shared.length, last: shared[shared.length - 1] || null };
      })
      .filter(function (x) { return x.sessions >= min; })
      .sort(function (a, b) { return b.sessions - a.sessions || (a.person.id < b.person.id ? -1 : 1); })
      .slice(0, 5);
  }

  /* lastSeenTogether(person, commitments): start time of the latest session you both attended, or null. */
  function lastSeenTogether(person, commitments) {
    var times = sharedSessions(person, commitments).map(function (c) { return c.startsAt; }).sort();
    return times.length ? times[times.length - 1] : null;
  }

  /*
   * needsNudge(person, commitments, now)
   * True when you've spent time together before but not in the last 3
   * weeks. Stages never cool down; this is a gentle nudge instead.
   */
  function needsNudge(person, commitments, now) {
    var last = lastSeenTogether(person, commitments);
    return !!last && new Date(now).getTime() - new Date(last).getTime() >= 21 * 86400000;
  }

  /*
   * warmGoing(population, session, connections, commitments, groups, profile)
   * Matches at Kindling or warmer who are going to a session, for day-of
   * prep ("Emeka will be there").
   */
  function warmGoing(population, session, connections, commitments, groups, profile) {
    var met = {};
    (connections || []).forEach(function (k) { met[k.personId] = true; });
    return attendeesOf(population, session).filter(function (p) {
      if (!met[p.id] || !willAddBack(p, profile, sessionsTogether(p, commitments), profile && profile.createdAt)) return false;
      return stageRank(warmthStage(timeTogether(p, commitments, groups), true)) >= stageRank("kindling");
    });
  }

  /*
   * scoreOf(person): a synthetic person's public Empower score, fixed per
   * person. Warmer, more reliable people have met up more. 0 to about 120.
   */
  function scoreOf(person) {
    return Math.round(hash01(person.id + "|score") * 60 * (person.warmth + person.reliability));
  }

  /*
   * confirmsMeetup(person, profile, together, userKey)
   * Meetups count only when both people confirm. Synthetic people confirm
   * if they're a mutual match (they added the user back). With a real
   * backend (E12) the other person taps confirm themselves.
   */
  function confirmsMeetup(person, profile, together, userKey) {
    return willAddBack(person, profile, together, userKey);
  }

  /*
   * replyToVoice(person, turn): what a synthetic person says back to a
   * voice note. Warmer people sound warmer. Same person and turn, same line.
   */
  function replyToVoice(person, turn) {
    var warm = person.warmth >= 0.55;
    var lines = warm
      ? ["Ha, love a voice note. Sounds good to me!", "Just listened, made me smile. See you Thursday?", "Haha yes! Let's talk properly at the next one."]
      : ["Got your voice note, sounds good.", "Just listened. Works for me.", "Nice, thanks for the voice note."];
    return lines[(turn + Math.floor(hash01(person.id + "|voice") * 7)) % lines.length];
  }


  /* ---------- Guests at an event you host ---------- */

  var FRIEND_CHANCE = 0.12;   // two people in the same group who are friends
  var FOF_SEES = 0.5;         // a friend of a friend who sees the invite
  var OPEN_SEES = 0.3;        // a stranger with the right interest who sees an open event
  var RSVP_BASE = { friend: 0.55, acquaintance: 0.35, fof: 0.25, stranger: 0.15 };
  var RSVP_ORDER = { going: 0, maybe: 1, waitlist: 2, pending: 3, declined: 4 };
  var ANSWER_WINDOW_HOURS = 36;

  /* areFriends(a, b): synthetic people in a shared group are sometimes
     friends. Same pair, same answer, whichever way round. */
  function areFriends(a, b) {
    if (!a || !b || a.id === b.id) return false;
    if (!a.memberships.some(function (m) { return membership(b, m.groupId); })) return false;
    var key = a.id < b.id ? a.id + "|" + b.id : b.id + "|" + a.id;
    return hash01(key + "|friends") < FRIEND_CHANCE;
  }

  /* goChance(person, relation, event): how likely they are to say yes. */
  function goChance(person, relation, event) {
    var free = person.freeSlots.indexOf(logic.slotFor(event.startsAt)) !== -1;
    var fits = !!event.interest && person.interests.indexOf(event.interest) !== -1;
    var p = RSVP_BASE[relation] + (free ? 0.2 : -0.25) + (fits ? 0.15 : 0) + 0.2 * (person.warmth - 0.5);
    return Math.max(0.03, Math.min(0.9, Math.round(p * 100) / 100));
  }

  /*
   * guestList(event, ctx)
   * Everyone who knows about an event you host, and their answer by now.
   *   ctx: { population, profile, connections, commitments, now, userKey }
   * Who hears about it, by event.audience:
   *   "friends": only the people you invited.
   *   "fof":     those, plus some friends of your matches.
   *   "open":    those, plus some strangers who share its interest.
   * Each guest: { person, relation ("friend" = a match, "acquaintance" =
   * added but not a match, "fof", "stranger"), via (the match who links a
   * friend of a friend), invited, answer, respondsAt, rsvp }. rsvp is
   * "pending" until respondsAt, then their answer; past the capacity a yes
   * becomes "waitlist". People who saw it uninvited only appear once they
   * say going or maybe. Synthetic people answer the same way every time
   * for the same event; with a real backend (E12) they'd answer themselves.
   */
  function guestList(event, ctx) {
    var byId = {};
    ctx.population.forEach(function (p) { byId[p.id] = p; });
    var connected = {};
    (ctx.connections || []).forEach(function (k) { connected[k.personId] = true; });
    var friends = (ctx.connections || []).map(function (k) { return byId[k.personId]; }).filter(function (p) {
      return p && willAddBack(p, ctx.profile, sessionsTogether(p, ctx.commitments || []), ctx.userKey);
    });
    var isFriend = {};
    friends.forEach(function (p) { isFriend[p.id] = true; });

    var guests = [];
    var seen = {};
    function add(person, relation, via, invited) {
      seen[person.id] = true;
      guests.push({ person: person, relation: relation, via: via, invited: invited });
    }
    (event.invitees || []).forEach(function (id) {
      if (byId[id] && !seen[id]) add(byId[id], isFriend[id] ? "friend" : "acquaintance", null, true);
    });
    if (event.audience === "fof" || event.audience === "open") {
      ctx.population.forEach(function (p) {
        if (seen[p.id] || connected[p.id]) return;
        var link = friends.find(function (f) { return areFriends(f, p); });
        if (link && hash01(event.id + "|" + p.id + "|sees") < FOF_SEES) add(p, "fof", link, false);
      });
    }
    if (event.audience === "open") {
      ctx.population.forEach(function (p) {
        if (seen[p.id] || connected[p.id]) return;
        var fits = event.interest ? p.interests.indexOf(event.interest) !== -1 : sharedInterests(p, ctx.profile).length > 0;
        if (fits && hash01(event.id + "|" + p.id + "|sees") < OPEN_SEES) add(p, "stranger", null, false);
      });
    }

    var t = new Date(ctx.now).getTime();
    var created = new Date(event.createdAt).getTime();
    var lead = new Date(event.startsAt).getTime() - created;
    var answerWindow = Math.max(0, Math.min(ANSWER_WINDOW_HOURS * 3600000, lead * 0.8));
    guests.forEach(function (g) {
      var h = hash01(event.id + "|" + g.person.id + "|rsvp");
      var p = goChance(g.person, g.relation, event);
      g.answer = h < p ? "going" : h < p + 0.15 ? "maybe" : "declined";
      g.respondsAt = new Date(created + hash01(event.id + "|" + g.person.id + "|when") * answerWindow).toISOString();
      g.rsvp = t >= new Date(g.respondsAt).getTime() ? g.answer : "pending";
    });

    var list = guests.filter(function (g) { return g.invited || g.rsvp === "going" || g.rsvp === "maybe"; });
    if (event.capacity) {
      list.filter(function (g) { return g.rsvp === "going"; })
        .sort(function (a, b) { return a.respondsAt < b.respondsAt ? -1 : a.respondsAt > b.respondsAt ? 1 : 0; })
        .forEach(function (g, i) { if (i >= event.capacity) g.rsvp = "waitlist"; });
    }
    return list.sort(function (a, b) {
      return RSVP_ORDER[a.rsvp] - RSVP_ORDER[b.rsvp] || (a.respondsAt < b.respondsAt ? -1 : a.respondsAt > b.respondsAt ? 1 : 0);
    });
  }

  /* rsvpCounts(list): { going, maybe, waitlist, pending, declined }. */
  function rsvpCounts(list) {
    var out = { going: 0, maybe: 0, waitlist: 0, pending: 0, declined: 0 };
    list.forEach(function (g) { out[g.rsvp] += 1; });
    return out;
  }

  /*
   * afterParty(event, attendeeIds, guests, ctx)
   * After you check in an event you hosted. ctx: { meetups, connections,
   * profile, commitments, userKey }. Returns what to save:
   *   meetups:     one per person you already knew who came (confirmed the
   *                same way as "We met up"; none if one is already logged
   *                with them that day)
   *   connections: everyone new who came, as "met at" this event
   * Only people on the guest list count.
   */
  function afterParty(event, attendeeIds, guests, ctx) {
    var out = { meetups: [], connections: [] };
    var onList = {};
    guests.forEach(function (g) { onList[g.person.id] = g; });
    var known = {};
    (ctx.connections || []).forEach(function (k) { known[k.personId] = true; });
    var done = {};
    (attendeeIds || []).forEach(function (id) {
      var g = onList[id];
      if (!g || done[id]) return;
      done[id] = true;
      if (known[id]) {
        if (!logic.canLogMeetup((ctx.meetups || []), id, event.startsAt)) return;
        var together = sessionsTogether(g.person, ctx.commitments || []);
        out.meetups.push({ personId: id, at: event.startsAt,
          confirmed: confirmsMeetup(g.person, ctx.profile, together, ctx.userKey) });
      } else {
        out.connections.push({ personId: id, groupId: null, sessionId: null, hostedEventId: event.id });
      }
    });
    return out;
  }

  return {
    areFriends: areFriends,
    guestList: guestList,
    rsvpCounts: rsvpCounts,
    afterParty: afterParty,
    replyToVoice: replyToVoice,
    threadSeed: threadSeed,
    introFor: introFor,
    familiarFaces: familiarFaces,
    lastSeenTogether: lastSeenTogether,
    needsNudge: needsNudge,
    warmGoing: warmGoing,
    familiarGoing: familiarGoing,
    friendsGoing: friendsGoing,
    timeTogether: timeTogether,
    warmthStage: warmthStage,
    stageRank: stageRank,
    pairTags: pairTags,
    scoreOf: scoreOf,
    confirmsMeetup: confirmsMeetup,
    hash01: hash01,
    weekIndex: weekIndex,
    attends: attends,
    attendeesOf: attendeesOf,
    groupStats: groupStats,
    sharedInterests: sharedInterests,
    sessionsTogether: sessionsTogether,
    addBackChance: addBackChance,
    willAddBack: willAddBack,
    suggestPlan: suggestPlan,
    reply: reply
  };
})();

if (typeof module !== "undefined") { module.exports = Empower.people; }
