/* ==========================================================================
   home.js: Home page
   Under the greeting sits the action inbox: bands that run edge to edge,
   each shown only while it applies. Weekly picks to select (lit orange),
   messages waiting on an answer (one person card each), and the post-event
   check-in when one is due. Below it: set up profile > today's plan >
   next commitment > an event you host, the weekly picks once selected,
   the daily question, then progress stats.
   ========================================================================== */

(function () {
  var store = Empower.store;
  var ui = Empower.ui;
  var logic = Empower.logic;
  var now = Empower.clock.now();
  var groups = store.getGroups();
  var profile = store.getProfile();
  var commitments = store.getCommitments();
  var host = document.getElementById("home-next");

  /* One card on Home, under a heading. The first one is the lead: big artwork, a title and the screen's one button. */
  var hasLead = false;
  function card(cls, href, title, meta, heading, group, action, artHtml) {
    var art = artHtml || (group ? ui.eventImage(group) : "");
    var head = heading ? '<h2 class="section-title">' + heading + "</h2>" : "";
    if (!hasLead && art) {
      hasLead = true;
      return head + '<a class="featured" href="' + href + '"><div class="featured__art featured__art--single">' + art + "</div>" +
        '<div class="featured__body"><p class="featured__title">' + title + '</p><p class="featured__meta">' + meta +
        '</p><span class="btn">' + action + "</span></div></a>";
    }
    return head +
      '<a class="event-row ' + cls + (art ? "" : " event-row--plain") + '" href="' + href + '">' + art +
      '<span class="event-row__body"><span class="event-row__title">' + title +
      '</span><span class="event-row__meta">' + meta + "</span></span></a>";
  }

  /* ---------- The action inbox ---------- */

  var GO_ICON = '<svg class="action-band__go" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>';

  /* One slim band: the whole band is the link. */
  function band(kind, href, title, meta, lit) {
    return '<a class="action-band' + (lit ? " action-band--lit" : "") + '" data-inbox="' + kind + '" href="' + href + '">' +
      '<span class="action-band__body"><span class="action-band__title">' + title + '</span><span class="action-band__meta">' + meta +
      "</span></span>" + GO_ICON + "</a>";
  }

  /* People whose message is the last word in a thread the user can open:
     a connection who is a match, the same gate pages/chat.html applies. */
  function waitingPeople() {
    var connected = store.getConnections().map(function (k) { return k.personId; });
    return logic.awaitingReply(store.allMessages(), now).map(function (w) {
      var person = store.getPopulation().find(function (p) { return p.id === w.personId; });
      if (!person || connected.indexOf(person.id) === -1) return null;
      var together = Empower.people.sessionsTogether(person, commitments);
      return Empower.people.willAddBack(person, profile, together, profile.createdAt) ? { person: person, wait: w } : null;
    }).filter(Boolean);
  }

  function replyBanner(list) {
    if (!list.length) return "";
    var first = list[0].person.name.split(" ")[0];
    return '<section class="reply-banner" data-inbox="messages"><div class="reply-banner__head">' +
      '<h2 class="reply-banner__title">Respond to your active messages</h2><p class="reply-banner__meta">' +
      (list.length === 1 ? ui.escapeHtml(first) + " is waiting on your answer." : list.length + " people are waiting on your answer.") +
      '</p></div><div class="reply-banner__people">' + list.map(function (item) {
        var w = item.wait;
        return '<a class="reply-card" href="pages/chat.html?id=' + encodeURIComponent(item.person.id) + '">' + ui.avatar(item.person) +
          '<span class="reply-card__body"><span class="reply-card__name">' + ui.escapeHtml(item.person.name) + "</span>" +
          (w.overdue ? '<span class="reply-card__wait">Waiting ' + w.days + " days</span>" : "") +
          '<span class="reply-card__line">' + (w.text ? ui.escapeHtml(w.text) : "Voice note") + "</span></span></a>";
      }).join("") + "</div></section>";
  }

  var picksLeft = logic.swipesLeft(store.getPasses(), now);
  var picksPending = !!profile && logic.picksPending(commitments, store.getPasses(), now);
  var waiting = profile ? waitingPeople() : [];
  var checkIns = [];

  function inbox() {
    var bands = "";
    if (picksPending) {
      bands += band("picks", "pages/events.html?view=picks", "Select your weekly picks",
        picksLeft === 3 ? "Three for this week. It takes a minute." : picksLeft + " left to look at this week.", true);
    }
    bands += replyBanner(waiting);
    if (checkIns.length) {
      bands += band("checkin", "pages/reflect.html", "How was " + ui.escapeHtml(store.getGroup(checkIns[0].groupId).name) + "?",
        checkIns.length === 1 ? "Post-event check-in. A few taps." : checkIns.length + " check-ins to do. A few taps each.");
    }
    return bands ? '<div class="inbox">' + bands + "</div>" : "";
  }

  /* Once the picks are selected, they sit below the plan as a quiet band. */
  function picksRow() {
    if (!profile || picksPending) return "";
    return '<div class="inbox">' + band("picks-done", "pages/events.html?view=picks", "Your weekly picks",
      picksLeft ? "You're set for this week. See what else is on." : "You've seen this week's picks. Browse everything.") + "</div>";
  }

  var html = "";
  if (!profile) {
    html = '<div class="card card--accent"><p class="card__title">Start in two minutes</p>' +
      '<p class="card__meta">Two minutes and we\'ll find your first spot.</p>' +
      '<p class="mt-4"><a class="btn" href="pages/onboarding.html">Get started</a></p></div>';
  } else {
    var today = logic.todaysCommitments(commitments, now).filter(function (c) {
      return logic.effectiveStatus(c, store.getGroup(c.groupId), now) === "committed";
    });
    var toCheck = commitments.filter(function (c) {
      return new Date(c.startsAt) <= now && logic.canCheckIn(c, store.getGroup(c.groupId), now);
    });
    var toRate = logic.awaitingReflection(commitments, store.getReflections());
    var next = logic.nextCommitment(commitments, now);

    today.forEach(function (c) {
      var g = store.getGroup(c.groupId);
      html += card("event-row--today", "pages/prep.html?c=" + c.id, g.name + " · " + ui.formatTime(c.startsAt),
        (c.leaveAt ? "Head out at " + ui.formatHHMM(c.leaveAt) + ". " : "") + "Everything you need is in here.", "Today", g, "Get ready");
    });
    checkIns = toCheck.concat(toRate.filter(function (c) { return toCheck.indexOf(c) === -1; }));
    if (next && !today.some(function (c) { return c.id === next.id; })) {
      html += card("", "pages/prep.html?c=" + next.id, store.getGroup(next.groupId).name,
        ui.formatDay(next.startsAt) + " · " + ui.formatTime(next.startsAt), "Next up", store.getGroup(next.groupId), "See the plan");
    }
    /* An event you host: needs checking in, happening now, or in the next 7 days. */
    var hosted = store.getHostedEvents().filter(function (e) {
      var phase = logic.hostedPhase(e, now);
      return phase === "ended" || phase === "live" ||
        (phase === "upcoming" && new Date(e.startsAt).getTime() - now.getTime() < 7 * 864e5);
    }).sort(function (a, b) { return a.startsAt < b.startsAt ? -1 : 1; })[0];
    if (hosted) {
      var hostedPhase = logic.hostedPhase(hosted, now);
      var going = Empower.people.rsvpCounts(Empower.people.guestList(hosted, { population: store.getPopulation(), profile: profile,
        connections: store.getConnections(), commitments: commitments, now: now, userKey: profile.createdAt })).going;
      html += card("", "pages/hosted.html?id=" + encodeURIComponent(hosted.id), ui.escapeHtml(hosted.title),
        hostedPhase === "ended" ? "Check in who came." :
          (hostedPhase === "live" ? "Happening now" : ui.formatDay(hosted.startsAt) + " · " + ui.formatTime(hosted.startsAt)) + " · " + going + " going",
        "You're hosting", null, hostedPhase === "ended" ? "Check in" : "See who's coming", ui.hostedImage(hosted));
    }
  }
  var DAY_NAMES = { mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday", sun: "Sunday" };
  var PART_NAMES = { eve: "evenings", day: "daytimes", am: "mornings", pm: "afternoons" };
  host.innerHTML = inbox() + slotCard() + html + picksRow() + dailyCard();

  /* ---------- "Still free Thursday evenings?" ---------- */

  function slotName(slot) {
    var bits = slot.split("-");
    return DAY_NAMES[bits[0]] + " " + PART_NAMES[bits[1]];
  }

  function slotCard() {
    if (!profile) return "";
    var slot = logic.slotsToCheck(profile, commitments, groups, now)[0];
    if (!slot) return "";
    return '<div class="card card--accent" data-slot-card><p class="card__title">Still free ' + slotName(slot) + "?</p>" +
      '<p class="card__meta">' + slotName(slot) + " haven't worked out lately, totally fine. Keep them?</p>" +
      '<div class="btn-row mt-3"><button type="button" class="btn btn--small" data-slot="' + slot + '" data-free="yes">Yes, keep it</button>' +
      '<button type="button" class="btn btn--secondary btn--small" data-slot="' + slot + '" data-free="no">Not anymore</button></div></div>';
  }

  host.addEventListener("click", function (e) {
    var el = e.target.closest("[data-slot]");
    if (!el) return;
    var slot = el.getAttribute("data-slot");
    var yes = el.getAttribute("data-free") === "yes";
    profile = logic.answerSlotCheck(profile, slot, yes, now);
    store.saveProfile(profile);
    Empower.log("home.slot_checked", { slot: slot, stillFree: yes });
    el.closest("[data-slot-card]").remove();
    ui.toast(yes ? "Got it, keeping " + slotName(slot) : "Removed " + slotName(slot));
  });

  /* ---------- Daily "this or that" question ---------- */

  function dailyCard() {
    if (!profile) return "";
    var q = logic.dailyQuestion(Empower.QUESTIONS, store.getAnswers(), now);
    if (!q) return "";
    return '<h2 class="section-title">Today\'s this or that</h2><div class="daily">' +
      ["a", "b"].map(function (side) {
        return '<button type="button" class="option" data-daily="' + side + '" data-q="' + q.id + '"><p class="option__title">' +
          ui.escapeHtml(q[side]) + "</p></button>";
      }).join("") +
      '<p class="center flush"><button type="button" class="link-btn" data-daily="skip" data-q="' + q.id + '">Skip today</button></p></div>';
  }

  host.addEventListener("click", function (e) {
    var el = e.target.closest("[data-daily]");
    if (!el) return;
    var choice = el.getAttribute("data-daily");
    var questionId = el.getAttribute("data-q");
    store.saveAnswer({ questionId: questionId, choice: choice, at: now.toISOString() });
    if (choice !== "skip") {
      profile.traits = logic.traitsFromAnswers(store.getAnswers(), Empower.QUESTIONS);
      store.saveProfile(profile);
    }
    Empower.log("home.daily_answered", { questionId: questionId, choice: choice });
    if (choice !== "skip") ui.toast("+1 Empower score");
    var card = el.closest(".daily");
    card.className = "card";
    card.innerHTML = '<p class="card__title">' + (choice === "skip" ? "No problem. See you tomorrow." : "Got it. Your picks just got sharper.") + "</p>";
  });

  var score = logic.showUpScore(commitments, groups, now);
  document.getElementById("home-stats").innerHTML =
    '<div class="stat"><div class="stat__value">' + logic.totalHours(commitments, groups) + '</div><div class="stat__label">hours together</div></div>' +
    '<div class="stat"><div class="stat__value">' + (score.total ? score.attended + "/" + score.total : logic.progressByGroup(commitments, groups).length) +
    '</div><div class="stat__label">' + (score.total ? "show-up score" : "groups you return to") + "</div></div>";

  if (profile) {
    var upcoming = logic.nextCommitment(commitments, now);
    document.getElementById("home-sub").textContent = upcoming
      ? store.getGroup(upcoming.groupId).name + " on " + new Date(upcoming.startsAt).toLocaleDateString("en-US", { weekday: "long" }) + ". Nice."
      : "";
  }
  document.getElementById("home-date").textContent = ui.formatDay(now.toISOString());
  if (profile) document.getElementById("home-greeting").textContent = "Hi, " + profile.name + ".";
  ui.renderNav("home");
  Empower.log("home.viewed", { hasProfile: !!profile, commitments: commitments.length,
    inbox: { picks: picksPending, messages: waiting.length, checkIns: checkIns.length } });
})();
