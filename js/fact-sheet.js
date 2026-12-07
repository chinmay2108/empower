/* ==========================================================================
   fact-sheet.js: the facts Nova answers from, for one user

   Empower.factSheet.build({ snap, groups, population, localEvents, now,
   lastSeenAt, question, extraTerms, window }) turns one user's saved data and the kept local events into
   a labelled fact sheet:
     text    the sheet the model reads, in six sections, then when the local
             events were last refreshed;
     kinds   the ids in each section, so the reply parser can check a card
             and the live tests can check a kind;
     counts  how many items each section holds;
     friends the people on the FRIENDS section as { id, firstName,
             sharedInterests }, for the skill router (skills.js).
   extraTerms (optional, strings) pick local events like question words do.
   window (optional, { from, to, label }, from and to ISO times) is the time
   the question asked about: local events starting inside it come first, and
   the local heading line names it.
   core:true omits local listings/refresh metadata and bounds text to 2048
   UTF-8 bytes. kinds, friends and counts still describe all read facts,
   not just the lines retained in the core, for routing and card checks.
   Every past and signed-up line ends in [[event:<commitment id>]], every
   friend line in [[friend:<person id>]], and the progress section carries
   [[progress]]: the card kinds of the agent contract (docs/mechanics.md).

   Pure: everything comes in as arguments, "now" included. Chat messages and
   thread posts are never read, even when the snap carries them. Suggested
   picks are computed exactly as the Events screen computes them
   (js/events.js), so the sheet and the screen show the same sessions.

   Times are written in local time, the way js/schedule.js makes sessions,
   so run it in the groups' time zone (America/New_York).

   Needs js/schedule.js, js/logic.js, js/people.js and js/nova.js. In Node
   (tests) it loads them itself; elsewhere, load those four first (in the
   Edge runtime, behind a globalThis.window = globalThis shim).
   ========================================================================== */

var Empower = typeof window !== "undefined" ? (window.Empower = window.Empower || {}) : {};

Empower.factSheet = (function () {
  var HEADINGS = {
    past: "PAST EVENTS",
    suggested: "SUGGESTED THIS WEEK",
    signedUp: "SIGNED UP",
    local: "OTHER LOCAL EVENTS (not in the app)",
    friends: "FRIENDS",
    progress: "PROGRESS"
  };
  var WEEK_DAYS = 8;            // the Events screen's horizon: upcomingSessions(groups, now, 8)
  var LOCAL_MAX = 40;           // local events listed at most
  var STARTED_KEEP_MS = 2 * 3600000; // a started event stays listed only if it ends at least this long from now
  var STALE_MS = 24 * 3600000;  // older than this, the sheet says local events may be out of date
  var DAY_MS = 86400000;
  var ON = ["committed", "attended"]; // what rankPicks treats as going (logic.activeCommitments)
  var DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  var RATINGS = ["", "meh", "good", "great"];
  var STATUS_TEXT = { attended: "attended", missed: "missed", cancelled: "cancelled", committed: "not checked in yet" };

  /* The other rule files: already loaded on Empower, or required in Node. */
  function load(name, file) {
    if (Empower[name]) return Empower[name];
    if (typeof require !== "undefined") return require(file);
    throw new Error("fact-sheet.js needs " + file + " loaded first.");
  }

  function list(value) { return Array.isArray(value) ? value : []; }
  function indexBy(items) {
    var map = {};
    items.forEach(function (x) { map[x.id] = x; });
    return map;
  }
  function ms(iso) { return new Date(iso).getTime(); }
  /* Order by an ISO time, then by id, so equal times keep a stable order. */
  function earlier(at, id, bt, bid) { return at < bt ? -1 : at > bt ? 1 : (id < bid ? -1 : 1); }

  /* Text from saved data or a feed, kept to one line with no square
     brackets, so it can never fake a card marker or a section heading. */
  function clean(s) {
    return String(s == null ? "" : s).replace(/[\[\]]/g, "").replace(/\s+/g, " ").trim();
  }

  function pad(n) { return (n < 10 ? "0" : "") + n; }
  function clock(h, m) { return (h % 12 || 12) + ":" + pad(m) + (h < 12 ? " AM" : " PM"); }
  function day(iso) {
    var d = new Date(iso);
    return isNaN(d.getTime()) ? "date unknown" : DAYS[d.getDay()] + ", " + MONTHS[d.getMonth()] + " " + d.getDate();
  }
  function when(iso) {
    var d = new Date(iso);
    return isNaN(d.getTime()) ? "time unknown" : day(iso) + ", " + clock(d.getHours(), d.getMinutes());
  }
  function hhmm(s) {
    var p = String(s || "").split(":");
    return p.length === 2 ? clock(Number(p[0]), Number(p[1])) : "";
  }
  function plural(n, word) { return n + " " + word + (n === 1 ? "" : "s"); }

  /* The saved data the sheet may read. Messages and thread posts are left
     behind here, so no helper below can reach them. */
  function factsOnly(snap) {
    var s = snap || {};
    return {
      profile: s.profile || null,
      commitments: list(s.commitments),
      reflections: list(s.reflections),
      connections: list(s.connections),
      favorites: list(s.favorites),
      meetups: list(s.meetups),
      answers: list(s.answers),
      chat: {
        chatDays14: s.chat && typeof s.chat.chatDays14 === "number" ? s.chat.chatDays14 : 0,
        waiting: list(s.chat && s.chat.waiting).map(function (w) {
          return { personId: w.personId, days: w.days };
        })
      },
      hostedEvents: list(s.hostedEvents),
      passes: list(s.passes)
    };
  }

  function groupName(byGroup, groupId) {
    return byGroup[groupId] ? clean(byGroup[groupId].name) : clean(groupId);
  }

  /* ---------- Sections: each returns [{ item, line }] ---------- */

  /* Commitments whose session has started, whatever their status, newest
     first. Status is the app's effective status: an unmarked one past its
     check-in window counts as missed, as in the show-up score. */
  function pastEvents(rules, snap, byGroup, now) {
    var reflections = {};
    snap.reflections.forEach(function (r) { reflections[r.commitmentId] = r; });
    return snap.commitments.filter(function (c) { return ms(c.startsAt) <= now.getTime(); })
      .sort(function (a, b) { return earlier(b.startsAt, b.id, a.startsAt, a.id); })
      .map(function (c) {
        var status = rules.logic.effectiveStatus(c, byGroup[c.groupId] || { durationMin: 60 }, now);
        var title = groupName(byGroup, c.groupId);
        var parts = [when(c.startsAt), title, STATUS_TEXT[status] || clean(status)];
        var reflection = reflections[c.id];
        if (reflection) {
          if (RATINGS[reflection.enjoyed]) parts.push("rated " + RATINGS[reflection.enjoyed]);
          if (reflection.talkedToSomeone === true) parts.push("talked to someone");
          else if (reflection.talkedToSomeone === false) parts.push("didn't talk to anyone");
          if (reflection.wouldReturn === true) parts.push("would go back");
          else if (reflection.wouldReturn === false) parts.push("wouldn't go back");
          var note = clean(reflection.note);
          if (note) parts.push("their note: " + JSON.stringify(note.length > 200 ? note.slice(0, 199) + "…" : note));
        }
        return {
          item: { id: c.id, title: title, sessionId: c.sessionId, groupId: c.groupId, status: status },
          line: "- " + parts.join(" · ") + " [[event:" + c.id + "]]"
        };
      });
  }

  /* Upcoming commitments the user is going to, soonest first. The same set
     rankPicks skips, so a signed-up session is never also suggested. */
  function signedUpEvents(snap, byGroup, byPerson, now) {
    return snap.commitments.filter(function (c) {
      return ms(c.startsAt) > now.getTime() && ON.indexOf(c.status) !== -1;
    }).sort(function (a, b) { return earlier(a.startsAt, a.id, b.startsAt, b.id); })
      .map(function (c) {
        var g = byGroup[c.groupId];
        var title = groupName(byGroup, c.groupId);
        var leave = hhmm(c.leaveAt);
        var parts = [when(c.startsAt), title];
        if (g) parts.push(clean(g.venue));
        if (leave) parts.push("leave at " + leave + (c.travelMode ? " (" + clean(c.travelMode) + ")" : ""));
        if (c.withPersonId && byPerson[c.withPersonId]) parts.push("going with " + clean(byPerson[c.withPersonId].name));
        return {
          item: { id: c.id, title: title, sessionId: c.sessionId, groupId: c.groupId },
          line: "- " + parts.join(" · ") + " [[event:" + c.id + "]]"
        };
      });
  }

  /* The Events screen's picks, computed as js/events.js does: no profile
     (onboarding) or no swipes left this week (the full list) means none. */
  function suggestedPicks(rules, snap, groups, population, now) {
    if (!snap.profile) return [];
    var sessions = rules.schedule.upcomingSessions(groups, now, WEEK_DAYS);
    var passes = rules.logic.passesThisWeek(snap.passes, now);
    var left = rules.logic.swipesLeft(snap.passes, now);
    if (left === 0) return [];
    var familiar = rules.people.familiarGoing(population, sessions, snap.connections, snap.commitments, groups, snap.profile);
    var picks = rules.logic.rankPicks(sessions, groups, snap.profile, snap.commitments, now, left, {
      reflections: snap.reflections, familiarBySession: familiar,
      passedGroupIds: passes.map(function (p) { return p.groupId; })
    });
    return picks.map(function (p) {
      var title = clean(p.group.name);
      var parts = [p.session.id, when(p.session.startsAt), title, clean(p.group.venue),
        "why: " + clean(rules.logic.explain(p.reasons))];
      var known = familiar[p.session.id];
      if (known) parts.push("people you added who are going: " + clean(known.firstName) + (known.count > 1 ? " and " + (known.count - 1) + " more" : ""));
      return { item: { id: p.session.id, groupId: p.group.id, title: title }, line: "- " + parts.join(" · ") };
    });
  }

  function priceText(r) {
    if (r.is_free === true) return "free";
    if (typeof r.min_price_cents !== "number") return "price unknown";
    var dollars = r.min_price_cents / 100;
    return "from $" + (r.min_price_cents % 100 ? dollars.toFixed(2) : dollars);
  }

  var SOURCE_ORDER = ["luma", "killingtonight", "nycparks", "volo", "mahjmahj", "seatgeek"]; // who wins a near-duplicate, and who goes first each turn
  var NEAR_MS = 30 * 60000;     // two listings this close in start time may be one event
  var NEAR_OVERLAP = 0.5;       // shared / union of title words at which they are
  var STOP = ("what this that week weekend tonight today tomorrow events event going there anything something near with free cheap " +
    "good some things about have should show shows").split(" ");

  function sourceRank(source) {
    var i = SOURCE_ORDER.indexOf(source);
    return i === -1 ? SOURCE_ORDER.length : i;
  }
  /* Lowercase words of letters and digits, 3 or more characters. */
  function words(s) {
    return String(s == null ? "" : s).toLowerCase().split(/[^a-z0-9]+/).filter(function (w) { return w.length >= 3; });
  }
  function wordSet(s) {
    var set = {};
    words(s).forEach(function (w) { set[w] = true; });
    return set;
  }
  function overlap(a, b) {
    var shared = 0, union = Object.keys(b).length;
    Object.keys(a).forEach(function (w) { if (b[w]) shared++; else union++; });
    return union ? shared / union : 0;
  }
  /* The question's words that can pick events: 4 or more letters, not a stop word. */
  function questionWords(question) {
    return String(question == null ? "" : question).toLowerCase().split(/[^a-z]+/).filter(function (w) {
      return w.length >= 4 && STOP.indexOf(w) === -1;
    });
  }
  /* Singular of a question word: classes -> class, boxes -> box, games -> game,
     shows -> show; glass stays glass. */
  function singular(w) {
    if (/(s|x|ch|sh)es$/.test(w)) return w.slice(0, -2);
    return /[^s]s$/.test(w) ? w.slice(0, -1) : w;
  }
  /* A row matches when a word of its title or venue starts with the first
     5 letters (or all of a shorter word) of the singular of any question word. */
  function matches(x, qwords) {
    return qwords.some(function (q) {
      var stem = singular(q).slice(0, 5);
      return x.words.some(function (w) { return w.indexOf(stem) === 0; });
    });
  }

  /* The ones matching the question words first, soonest first; then a mix,
     one per source per turn, soonest first within each source. */
  function pick(rows, qwords) {
    var first = qwords.length ? rows.filter(function (x) { return matches(x, qwords); }) : [];
    var rest = rows.filter(function (x) { return first.indexOf(x) === -1; });
    var bySource = {};
    rest.forEach(function (x) { (bySource[x.r.source] = bySource[x.r.source] || []).push(x); });
    var order = Object.keys(bySource).sort(function (a, b) { return sourceRank(a) - sourceRank(b) || (a < b ? -1 : 1); });
    var mix = [];
    for (var more = true; more;) {
      more = false;
      order.forEach(function (s) { if (bySource[s].length) { mix.push(bySource[s].shift()); more = true; } });
    }
    return first.concat(mix);
  }

  /* Kept local events that have not ended and start within the week, one
     per id, near-duplicates from other listings dropped (the row from the
     source first in SOURCE_ORDER stays). Those matching the question come
     first, soonest first; then a mix, one per source per turn, soonest first
     within each source, so one big listing cannot fill the sheet. At most
     LOCAL_MAX. */
  function localEvents(rows, now, question, extraTerms, asked) {
    var t = now.getTime();
    var seen = {};
    var kept = rows.filter(function (r) {
      var start = ms(r.starts_at);
      var end = r.ends_at && !isNaN(ms(r.ends_at)) ? ms(r.ends_at) : start;
      /* One that has already started is listed only if it runs 2 more hours. */
      return !isNaN(start) && end > t && start < t + WEEK_DAYS * DAY_MS && (start >= t || end >= t + STARTED_KEEP_MS);
    }).map(function (r) {
      return { r: r, id: r.source + ":" + r.source_id, start: ms(r.starts_at), set: wordSet(r.title),
        words: words(r.title).concat(words(r.venue)) };
    }).sort(function (a, b) {
      return earlier(a.r.starts_at, a.id, b.r.starts_at, b.id);
    }).filter(function (x) {
      if (seen[x.id]) return false;
      seen[x.id] = true;
      return true;
    });

    var winners = [];
    kept.slice().sort(function (a, b) {
      return sourceRank(a.r.source) - sourceRank(b.r.source) || earlier(a.r.starts_at, a.id, b.r.starts_at, b.id);
    }).forEach(function (x) {
      var dup = winners.some(function (w) {
        return w.r.source !== x.r.source && Math.abs(w.start - x.start) <= NEAR_MS && overlap(w.set, x.set) >= NEAR_OVERLAP;
      });
      if (!dup) winners.push(x);
    });
    var live = {};
    winners.forEach(function (x) { live[x.id] = true; });
    kept = kept.filter(function (x) { return live[x.id]; });

    var qwords = questionWords(question).concat(questionWords(list(extraTerms).join(" ")));
    var inside = asked ? kept.filter(function (x) { return x.start >= asked.from && x.start < asked.to; }) : kept;
    var outside = asked ? kept.filter(function (x) { return inside.indexOf(x) === -1; }) : [];
    var ordered = pick(inside, qwords).concat(pick(outside, qwords));

    return ordered.slice(0, LOCAL_MAX).map(function (x) {
      var r = x.r;
      var parts = [x.id, when(r.starts_at), clean(r.title)];
      if (clean(r.venue)) parts.push(clean(r.venue));
      parts.push(priceText(r));
      if (clean(r.url)) parts.push(clean(r.url));
      ["category", "setting", "entry", "energy", "format", "cost", "recurrence", "crowd_size"].forEach(function (field) {
        if (r[field] != null) parts.push((field === "energy" ? "energy " : field === "crowd_size" ? "crowd " : "") + clean(r[field]));
      });
      return { item: { id: x.id, title: clean(r.title), starts_at: r.starts_at, url: r.url }, line: "- " + parts.join(" · ") };
    });
  }

  /* People the user added who exist, most recently met first, with what
     they share (Empower.nova.personFacts, on the message-free snap). */
  function friendList(rules, snap, groups, byPerson, now) {
    var seen = {};
    return snap.connections.filter(function (k) {
      if (!byPerson[k.personId] || seen[k.personId]) return false;
      seen[k.personId] = true;
      return true;
    }).map(function (k) {
      return rules.nova.personFacts(byPerson[k.personId], snap, groups, now);
    }).sort(function (a, b) {
      return earlier((b.metAt && b.metAt.at) || "", b.id, (a.metAt && a.metAt.at) || "", a.id);
    }).map(function (f) {
      var parts = [clean(f.name)];
      if (f.metAt && clean(f.metAt.name)) parts.push("met at " + clean(f.metAt.name) + (f.metAt.at ? " on " + day(f.metAt.at) : ""));
      parts.push(plural(f.sessionsTogether, "session") + " together");
      if (f.matched) parts.push("matched");
      if (f.stage && f.stage !== "none") parts.push("warmth: " + f.stage);
      if (f.meetups) parts.push(plural(f.meetups, "meetup"));
      if (f.favorite) parts.push("favourite");
      var shared = list(f.sharedInterests).map(clean).filter(Boolean);
      if (shared.length) parts.push("shares: " + shared.join(", "));
      return { item: { id: f.id, title: clean(f.name) },
        person: { id: f.id, firstName: clean(f.firstName), sharedInterests: shared }, line: "- " + parts.join(" · ") + " [[friend:" + f.id + "]]" };
    });
  }

  /* Attendance, connection record and time at groups: the app's own progress rules. */
  function progressLines(rules, snap, groups, byPerson, now) {
    var score = rules.logic.showUpScore(snap.commitments, groups, now);
    var rows = rules.logic.progressByGroup(snap.commitments, groups);
    var total = rules.logic.totalHours(snap.commitments, groups);
    var first = "- Show-up score: " + (score.total ? score.attended + " of the last " + plural(score.total, "session") + " attended"
      : "no sessions have happened yet") + ". Total time at groups: " + plural(total, "hour") + ". [[progress]]";
    var parts = rules.logic.scoreParts(snap.meetups, snap.answers);
    var lines = [first, "- Connection record: " + parts.meetups + " confirmed meetups, " + parts.answers
      + " daily questions answered, chatted with people on " + snap.chat.chatDays14 + " days in the last 2 weeks."];
    var waiting = snap.chat.waiting.filter(function (w) {
      return byPerson[w.personId] && clean(byPerson[w.personId].name);
    }).map(function (w) {
      return clean(byPerson[w.personId].name) + " (" + plural(w.days, "day") + ")";
    });
    if (waiting.length) lines.push("- Waiting on a reply from you: " + waiting.join(", ") + ".");
    return {
      groups: rows.length,
      lines: lines.concat(rows.map(function (r) {
        return "- " + clean(r.group.name) + ": " + plural(r.sessions, "session") + ", " + plural(r.hours, "hour");
      }))
    };
  }

  function refreshLines(lastSeenAt, now) {
    var t = lastSeenAt ? ms(lastSeenAt) : NaN;
    if (isNaN(t)) return ["Local events last refreshed: never.", "Local events may be out of date: no refresh is on record."];
    var lines = ["Local events last refreshed: " + when(lastSeenAt) + "."];
    if (now.getTime() - t > STALE_MS) lines.push("Local events may be out of date: the last refresh was more than 24 hours ago.");
    return lines;
  }

  /* The window the question asked about ({ from, to, label }, from and to
     times), or null when there is none or it is not usable. */
  function askedWindow(w) {
    if (!w || typeof w !== "object") return null;
    var from = ms(w.from), to = ms(w.to);
    return isNaN(from) || isNaN(to) || to <= from ? null : { from: from, to: to, label: w.label || "that time" };
  }

  function section(heading, lines) {
    return [heading].concat(lines.length ? lines : ["- none"], [""]);
  }

  /* Count UTF-8 without depending on Node or a runtime encoder. */
  function utf8Bytes(s) {
    var bytes = 0;
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      if (c < 128) bytes++;
      else if (c < 2048) bytes += 2;
      else if (c >= 0xD800 && c <= 0xDBFF && i + 1 < s.length &&
        s.charCodeAt(i + 1) >= 0xDC00 && s.charCodeAt(i + 1) <= 0xDFFF) { bytes += 4; i++; }
      else bytes += 3;
    }
    return bytes;
  }

  function coreText(header, past, suggested, signedUp, friends, progress) {
    var limit = 2048;
    var parts = [
      { heading: HEADINGS.past, lines: past, min: 1, tool: "get_past_events" },
      { heading: HEADINGS.suggested, lines: suggested, min: 1, tool: "get_suggested" },
      { heading: HEADINGS.signedUp, lines: signedUp, min: 2, tool: "get_signed_up" },
      { heading: HEADINGS.friends, lines: friends, min: 2, tool: "get_person" },
      { heading: HEADINGS.progress, lines: progress.slice(), tool: "get_progress" }
    ];
    function render() {
      var out = [header, ""];
      parts.forEach(function (p) {
        var rows = p.lines.length ? p.lines : ["- none"];
        if (p.trimmed) rows = rows.concat(["- more: ask with " + p.tool]);
        out = out.concat(section(p.heading, rows));
      });
      return out.join("\n").trimEnd();
    }
    function cap(p, n) {
      if (p.lines.length > n) { p.lines = p.lines.slice(0, n); p.trimmed = true; }
    }
    var text = render();
    /* Stop as soon as a stage fits; later sections need not lose detail. */
    var stages = [[0, 3], [1, 3], [3, 6], [4, 0]];
    for (var i = 0; utf8Bytes(text) > limit && i < stages.length; i++) {
      var p = parts[stages[i][0]];
      if (stages[i][0] === 4) {
        cap(p, 2 + (p.lines[2] && p.lines[2].indexOf("- Waiting on a reply from you:") === 0 ? 1 : 0));
      } else cap(p, stages[i][1]);
      text = render();
    }
    /* One whole item at a time, from the longest eligible textual list.
       The tie order is past, friends, suggested, signed-up. */
    var lists = [parts[0], parts[3], parts[1], parts[2]];
    while (utf8Bytes(text) > limit) {
      var longest = null, most = -1;
      lists.forEach(function (p) {
        if (p.lines.length <= p.min) return;
        var size = p.lines.reduce(function (n, line) { return n + utf8Bytes(line) + 1; }, 0);
        if (size > most) { most = size; longest = p; }
      });
      if (!longest) break;
      longest.lines = longest.lines.slice(0, -1);
      longest.trimmed = true;
      text = render();
    }
    /* At the minima, shorten content rather than deleting facts. Keep
       headings, retrieval footers, summary lines and card markers intact
       whenever the marker itself fits. Prefix cuts use code points. */
    while (utf8Bytes(text) > limit) {
      var target = { line: header, part: null, index: -1 };
      parts.forEach(function (p, pi) {
        p.lines.forEach(function (line, index) {
          if (pi === 4 && index < 2) return;
          if (utf8Bytes(line) > utf8Bytes(target.line)) target = { line: line, part: p, index: index };
        });
      });
      var line = target.line;
      var marker = line.match(/ (\[\[(?:event:[^\]]+|friend:[^\]]+|progress)\]\])$/);
      var suffix = marker ? marker[0] : "";
      if (!target.part) {
        var dateSuffix = line.match(/, as of .+\.$/);
        if (dateSuffix) suffix = dateSuffix[0];
      }
      var prefix = target.part ? "- " : "Facts about ";
      if (line.indexOf("- Waiting on a reply from you:") === 0) prefix = "- Waiting on a reply from you: ";
      var body = line.slice(prefix.length, suffix ? -suffix.length : undefined);
      var budget = Math.max(0, utf8Bytes(line) - (utf8Bytes(text) - limit) - utf8Bytes(prefix + "…" + suffix));
      var end = 0, used = 0;
      while (end < body.length) {
        var cp = body.codePointAt(end), width = cp > 0xFFFF ? 2 : 1;
        var size = cp < 128 ? 1 : cp < 2048 ? 2 : cp > 0xFFFF ? 4 : 3;
        if (used + size > budget) break;
        used += size; end += width;
      }
      var shortened = prefix + body.slice(0, end) + "…" + suffix;
      if (utf8Bytes(shortened) >= utf8Bytes(line)) {
        /* Pathological ids may themselves exceed the whole sheet budget. */
        shortened = prefix + "…";
      }
      if (target.part) {
        target.part.lines[target.index] = shortened;
        target.part.trimmed = true;
      }
      else header = shortened;
      text = render();
    }
    return text;
  }
  /*
   * build({ snap, groups, population, localEvents, now, lastSeenAt, question, extraTerms })
   * Returns { text, kinds: { past, suggested, signedUp, local, friends },
   * counts: { past, suggested, signedUp, local, friends, progressGroups },
   * friends: [{ id, firstName, sharedInterests }] }.
   */
  function build(input) {
    var x = input || {};
    var now = new Date(x.now);
    if (isNaN(now.getTime())) throw new Error("factSheet.build needs now.");
    var rules = {
      schedule: load("schedule", "./schedule.js"),
      logic: load("logic", "./logic.js"),
      people: load("people", "./people.js"),
      nova: load("nova", "./nova.js")
    };
    var snap = factsOnly(x.snap);
    var groups = list(x.groups);
    var population = list(x.population);
    var byGroup = indexBy(groups);
    var byPerson = indexBy(population);

    var past = pastEvents(rules, snap, byGroup, now);
    var suggested = suggestedPicks(rules, snap, groups, population, now);
    var signedUp = signedUpEvents(snap, byGroup, byPerson, now);
    var asked = askedWindow(x.window);
    var local = localEvents(list(x.localEvents), now, x.question, x.extraTerms, asked);
    var friends = friendList(rules, snap, groups, byPerson, now);
    var progress = progressLines(rules, snap, groups, byPerson, now);

    var lines = function (rows) { return rows.map(function (r) { return r.line; }); };
    var items = function (rows) { return rows.map(function (r) { return r.item; }); };
    var name = snap.profile && clean(snap.profile.name) ? clean(snap.profile.name) : "this user";
    var text = ["Facts about " + name + ", as of " + when(now) + ".", ""]
      .concat(section(HEADINGS.past, lines(past)))
      .concat(section(HEADINGS.suggested, lines(suggested)))
      .concat(section(HEADINGS.signedUp, lines(signedUp)))
      .concat(section(asked ? HEADINGS.local + " (asked about " + clean(asked.label) + ": " + when(asked.from) + " to " + when(asked.to) + ")" : HEADINGS.local, lines(local)))
      .concat(section(HEADINGS.friends, lines(friends)))
      .concat(section(HEADINGS.progress, progress.lines))
      .concat(refreshLines(x.lastSeenAt, now))
      .join("\n");
    if (x.core === true) {
      text = coreText("Facts about " + name + ", as of " + when(now) + ".",
        lines(past), lines(suggested), lines(signedUp), lines(friends), progress.lines);
    }

    return {
      text: text,
      kinds: { past: items(past), suggested: items(suggested), signedUp: items(signedUp), local: items(local), friends: items(friends) },
      friends: friends.map(function (r) { return r.person; }),
      counts: {
        past: past.length, suggested: suggested.length, signedUp: signedUp.length,
        local: local.length, friends: friends.length, progressGroups: progress.groups
      }
    };
  }

  return { build: build };
})();

if (typeof module !== "undefined") { module.exports = Empower.factSheet; }
