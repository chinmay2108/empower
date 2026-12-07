/* ==========================================================================
   events.js: Flow 2, the Events tab
   Two views on one page.
   The hub (events.html), top to bottom:
     1. a banner: this week's picks, lit while they are still to select
     2. what you are booked for in the next two weeks, as event posters, with
        the faces of the people you added who are going
     3. your record: a few facts about what you did (Empower.logic.eventStats)
     4. other events you might like, each with an info badge that says why
        (Empower.logic.whyRecommended, the one place that text comes from)
   The picks (events.html?view=picks): one pick at a time as a card. Swipe
   right (or tap the check) to commit; swipe left (or tap the cross) to see
   the next best. Up to 3 picks a week (Empower.logic.swipesLeft); after 3
   passes, the full list (pages/browse.html).
   No profile yet sends the user to onboarding.
   ========================================================================== */

(function () {
  var store = Empower.store;
  var ui = Empower.ui;
  var logic = Empower.logic;
  var host = document.getElementById("events-root");
  var now = Empower.clock.now();
  var profile = store.getProfile();

  ui.renderNav("events");

  if (!profile) {
    host.innerHTML = '<h1 class="title">This week</h1><div class="empty"><p class="empty__title">Tell us about you first</p>' +
      '<p class="small">Tell us a bit about you first.</p><p class="mt-4"><a class="btn btn--inline" href="onboarding.html">Get started</a></p></div>';
    return;
  }

  var groups = store.getGroups();
  var commitments = store.getCommitments();
  var reflections = store.getReflections();
  var connections = store.getConnections();
  var population = store.getPopulation();
  var passes = logic.passesThisWeek(store.getPasses(), now);
  var left = logic.swipesLeft(store.getPasses(), now);
  var passedGroupIds = passes.map(function (p) { return p.groupId; });
  var picksView = ui.param("view") === "picks";

  /* The way into hosting (pages/hosting.html) sits beside the heading. */
  var HOST_ENTRY = '<a class="mini-btn mini-btn--action" href="hosting.html">Host an event</a>';
  var GO_ICON = '<svg class="action-band__go" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>';

  function when(iso) { return ui.formatDay(iso) + " · " + ui.formatTime(iso); }
  function plural(n, one, many) { return n + " " + (n === 1 ? one : many); }
  function firstNames(list) { return list.map(function (p) { return { name: p.name.split(" ")[0] }; }); }

  /* Who is going, in a few words: the people you added first, otherwise a head count. */
  function goingLine(session, friends) {
    if (friends && friends.length) return ui.faces(friends, 3) + ui.namesText(firstNames(friends)) + (friends.length === 1 ? " is" : " are") + " going";
    var count = Empower.people.attendeesOf(population, session).length;
    return count ? plural(count, "person is", "people are") + " going" : "";
  }

  if (!picksView) { renderHub(); return; }

  /* ---------- The hub ---------- */

  function renderHub() {
    var sessions = Empower.schedule.upcomingSessions(groups, now, 14).filter(function (s) { return new Date(s.startsAt) > now; });
    var friends = Empower.people.friendsGoing(population, sessions, connections);
    var familiar = Empower.people.familiarGoing(population, sessions, connections, commitments, groups, profile);
    var pending = logic.picksPending(commitments, store.getPasses(), now);
    var booked = logic.upcomingCommitments(commitments, now, 14);
    var stats = logic.eventStats(commitments, reflections, connections, groups);
    // While the picks are still to select they wait behind the banner, so the list below starts after them.
    var skip = pending ? left : 0;
    var waiting = !skip ? [] : logic.rankPicks(Empower.schedule.upcomingSessions(groups, now, 8), groups, profile, commitments, now, skip, {
      reflections: reflections, familiarBySession: familiar, passedGroupIds: passedGroupIds
    }).map(function (p) { return p.group.id; });
    // "Other" events: not a group they passed on, are booked for, or will meet in the picks.
    var recommended = logic.rankPicks(sessions, groups, profile, commitments, now, 3, {
      reflections: reflections, familiarBySession: familiar,
      passedGroupIds: passedGroupIds.concat(waiting, booked.map(function (c) { return c.groupId; }))
    });

    function banner() {
      var lit = "", href = "browse.html", title, meta;
      if (pending) {
        lit = " action-band--lit"; href = "events.html?view=picks";
        title = "Do your events this week";
        meta = plural(left, "pick is", "picks are") + " ready. Say I'm in, or pass.";
      } else if (!booked.length && left === 0) {
        title = "You passed on this week's picks";
        meta = "Everything on this week is still open.";
      } else if (left > 0) {
        href = "events.html?view=picks";
        title = "You're set for this week";
        meta = "Want one more? " + plural(left, "pick", "picks") + " left.";
      } else {
        title = "You're set for this week";
        meta = "See everything else that's on.";
      }
      return '<div class="inbox"><a class="action-band' + lit + '" data-banner="' + (pending ? "picks" : "done") + '" href="' + href + '">' +
        '<span class="action-band__body"><span class="action-band__title">' + title + '</span><span class="action-band__meta">' + meta +
        "</span></span>" + GO_ICON + "</a></div>";
    }

    function poster(c) {
      var g = store.getGroup(c.groupId);
      if (!g) return "";
      var going = goingLine({ id: c.sessionId, groupId: c.groupId, startsAt: c.startsAt }, friends[c.sessionId]);
      return '<a class="event-poster" data-session="' + ui.escapeHtml(c.sessionId) + '" href="prep.html?c=' + encodeURIComponent(c.id) + '">' +
        '<div class="event-poster__media">' + ui.eventImage(g) + "</div>" +
        '<div class="event-poster__body"><p class="event-poster__title">' + ui.escapeHtml(g.name) + "</p>" +
        '<p class="event-poster__meta">' + when(c.startsAt) + "</p>" +
        (going ? '<p class="event-poster__going">' + going + "</p>" : "") + "</div></a>";
    }

    function schedule() {
      if (!booked.length) {
        return '<div class="notice">Nothing booked yet. ' + (pending ? "Your picks are waiting above." : "Pick one below and it lands here.") + "</div>";
      }
      return '<div class="event-shelf">' + booked.map(poster).join("") + "</div>";
    }

    function fact(count, label, group) {
      return '<div class="record__item"><p class="record__value">' + count + '</p><p class="record__label">' + label +
        '</p><p class="record__meta">' + ui.escapeHtml(group.name) + "</p></div>";
    }

    function record() {
      var rows = "";
      var fav = stats.favourite;
      if (fav) rows += fav.great ? fact(fav.great, fav.great === 1 ? "time rated Great" : "times rated Great", fav.group)
        : fact(fav.rated, fav.rated === 1 ? "time rated Good" : "times rated Good", fav.group);
      if (stats.mostMet) rows += fact(stats.mostMet.people, stats.mostMet.people === 1 ? "person met" : "people met", stats.mostMet.group);
      if (stats.wentBack) rows += fact(stats.wentBack.visits, "visits", stats.wentBack.group);
      if (!rows) {
        return '<div class="notice">' + (stats.attended
          ? "One down. Rate it, add someone you met, go again, and your record builds here."
          : "Your record starts with your first event. What you liked and who you met will show up here.") + "</div>";
      }
      return '<div class="record">' + rows + "</div>";
    }

    function suggestion(p) {
      var going = goingLine(p.session, friends[p.session.id]);
      return '<article class="event-card" data-session="' + ui.escapeHtml(p.session.id) + '">' +
        '<a class="event-card__link" href="group.html?session=' + encodeURIComponent(p.session.id) + '">' +
        '<div class="event-card__media">' + ui.eventImage(p.group) + "</div>" +
        '<h2 class="event-card__title">' + ui.escapeHtml(p.group.name) + "</h2>" +
        '<p class="event-card__meta">' + when(p.session.startsAt) + " · " + ui.escapeHtml(p.group.venue) + "</p></a>" +
        '<div class="event-card__foot"><span class="event-card__going">' + going + "</span>" +
        ui.info(logic.whyRecommended(p), "Why this event?") + "</div></article>";
    }

    host.innerHTML =
      '<div class="link-row link-row--head"><h1 class="title">This week</h1>' + HOST_ENTRY + "</div>" +
      banner() +
      '<h2 class="section-title">You\'re going</h2>' + schedule() +
      '<h2 class="section-title">Your record</h2>' + record() +
      '<h2 class="section-title">You might like</h2>' +
      (recommended.length ? '<div class="browse-grid">' + recommended.map(suggestion).join("") + "</div>"
        : '<div class="notice">Nothing else fits this week. New events land every day.</div>') +
      '<p class="browse-entry center"><a class="btn btn--secondary btn--inline" href="browse.html">See everything this week</a></p>';

    Empower.log("events.viewed", { view: "hub", picksPending: pending, booked: booked.length,
      recommended: recommended.map(function (p) { return p.session.id; }) });
  }

  /* ---------- The picks ---------- */

  document.getElementById("topbar").innerHTML = '<a class="back" href="events.html">' + ui.backIcon() + "This week</a>";

  // Passed on all 3 this week: show the full list instead.
  if (left === 0) { window.location.replace("browse.html?from=swipes"); return; }

  var sessions = Empower.schedule.upcomingSessions(groups, now, 8);
  var familiar = Empower.people.familiarGoing(population, sessions, connections, commitments, groups, profile);
  var picks = logic.rankPicks(sessions, groups, profile, commitments, now, left, {
    reflections: reflections, familiarBySession: familiar, passedGroupIds: passedGroupIds
  });
  var usedLines = [];
  var history = logic.historyFor(profile, commitments, reflections, groups, now, familiar);

  /* Where a card sits in the stack: top, one back, two back. Whole class names, so the design check can see each one. */
  var STACK_CLASS = [" is-top", " is-next-1", " is-next-2"];
  var CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  var CROSS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';

  function going(session) {
    var list = Empower.people.attendeesOf(population, session);
    return list.length ? '<p class="pick__social">' + ui.faces(list, 3) + ui.namesText(list) + (list.length === 1 ? " is" : " are") + " going</p>" : "";
  }

  function swipeCard(p, i) {
    return '<article class="swipe-card' + STACK_CLASS[Math.min(i, 2)] + '" data-i="' + i + '" data-session="' + p.session.id +
      '" data-group="' + p.group.id + '"' + (i ? " inert" : "") + ' aria-label="' + ui.escapeHtml(p.group.name) + '">' +
      ui.eventImage(p.group) +
      '<span class="swipe-card__stamp swipe-card__stamp--yes">I\'m in</span><span class="swipe-card__stamp swipe-card__stamp--no">Pass</span>' +
      '<span class="tag">' + (passes.length + i === 0 ? "Your pick this week" : "Next best") + "</span>" +
      '<h2 class="swipe-card__title">' + p.group.name + "</h2>" +
      '<p class="swipe-card__meta">' + ui.formatDay(p.session.startsAt) + " · " + ui.formatTime(p.session.startsAt) + " · " + p.group.venue + "</p>" +
      '<p class="pick__why">' + logic.pitch(p.session, p.group, profile, history, usedLines) + "</p>" +
      going(p.session) +
      '<a class="swipe-card__more" href="group.html?session=' + encodeURIComponent(p.session.id) + '">More about this group</a>' +
      "</article>";
  }

  function countText(remaining) {
    if (remaining <= 1) return "Last pick this week.";
    return (remaining - 1) + " more " + (remaining - 1 === 1 ? "pick" : "picks");
  }

  if (!picks.length) {
    host.innerHTML = '<h1 class="title">Your picks</h1><div class="empty"><p class="empty__title">Nothing left this week</p>' +
      '<p class="small">That\'s the week. New picks tomorrow.</p><p class="mt-4"><a class="btn btn--inline" href="browse.html">See everything</a></p></div>';
    Empower.log("events.viewed", { view: "picks", picks: [] });
    return;
  }

  host.innerHTML =
    '<h1 class="title">Your picks' + ui.info("Swipe right if you're in, left to see another. You get 3 picks a week. Undo brings back the one you just passed.") + "</h1>" +
    '<p class="subtitle">' + ui.formatDay(now.toISOString()) + " to " + ui.formatDay(new Date(now.getTime() + 7 * 864e5).toISOString()) + "</p>" +
    '<div class="deck" id="deck">' + picks.map(swipeCard).reverse().join("") + "</div>" +
    '<div class="deck__actions"><button type="button" class="btn btn--secondary deck__btn" data-swipe="left" aria-label="Pass">' + CROSS + "Pass</button>" +
    '<button type="button" class="btn deck__btn" data-swipe="right" aria-label="I\'m in">' + CHECK + "I'm in</button></div>" +
    '<p class="small muted center"><span id="deck-count">' + countText(picks.length) + '</span> <span id="undo-row"></span></p>' +
    '<p class="browse-entry center"><a class="btn btn--secondary btn--inline" href="browse.html">Explore all groups</a></p>';

  var deck = document.getElementById("deck");
  var undoRow = document.getElementById("undo-row");
  var shown = 0;
  var lastPassed = null; // the session you just passed, so Undo can bring it back

  function top() { return deck.querySelector(".swipe-card.is-top"); }

  function promote() {
    var cards = Array.prototype.slice.call(deck.querySelectorAll(".swipe-card")).filter(function (c) { return !c.classList.contains("is-gone"); });
    cards.sort(function (a, b) { return a.getAttribute("data-i") - b.getAttribute("data-i"); });
    cards.forEach(function (c, i) {
      c.inert = i !== 0;
      c.className = "swipe-card" + STACK_CLASS[Math.min(i, 2)];
    });
    document.getElementById("deck-count").textContent = countText(cards.length);
    return cards.length;
  }

  /* Decide on the top card. right: I'm in, go commit. left: pass, show the next. */
  function decide(dir) {
    var card = top();
    if (!card) return;
    var sessionId = card.getAttribute("data-session");
    card.classList.add(dir === "right" ? "is-out-right" : "is-out-left", "is-gone");
    card.classList.remove("is-top");
    clearDrag(card);
    if (dir === "right") {
      Empower.log("events.swiped_right", { session: sessionId, position: passes.length + shown });
      setTimeout(function () { window.location.href = "commit.html?session=" + encodeURIComponent(sessionId); }, 280);
      return;
    }
    store.addPass({ sessionId: sessionId, groupId: card.getAttribute("data-group"), at: now.toISOString() });
    Empower.log("events.swiped_left", { session: sessionId, position: passes.length + shown });
    shown += 1;
    lastPassed = sessionId;
    // Added only after a pass, so there is never an Undo with nothing to undo.
    undoRow.innerHTML = '<button type="button" class="link-btn" id="undo">Undo</button>';
    setTimeout(function () {
      card.remove();
      if (!promote()) lastPassGrace();
    }, 280);
  }

  /* After the last pass, wait a few seconds before showing everything, so Undo is still in reach. */
  function lastPassGrace() {
    var left = logic.UNDO_GRACE_SECONDS;
    var actions = host.querySelector(".deck__actions");
    if (actions) actions.remove();
    host.querySelector(".browse-entry").remove();
    deck.innerHTML = '<div class="empty"><p class="empty__title">That was your last pick this week</p>' +
      '<p class="mt-4"><a class="btn btn--inline" href="browse.html?from=swipes">See everything now</a></p></div>';
    var count = document.getElementById("deck-count");
    function tick() {
      count.textContent = "Showing everything in " + left + "s.";
      if (left <= 0) { window.location.href = "browse.html?from=swipes"; return; }
      left -= 1;
      setTimeout(tick, 1000);
    }
    tick();
  }

  /* Undo: right after a pass, take it back and reload, so that card is back on top and the swipe is refunded. */
  undoRow.addEventListener("click", function (e) {
    if (!e.target.closest("#undo") || !lastPassed) return;
    store.removePass(lastPassed);
    Empower.log("events.pass_undone", { session: lastPassed });
    window.location.reload();
  });

  host.addEventListener("click", function (e) {
    var b = e.target.closest("[data-swipe]");
    if (b) decide(b.getAttribute("data-swipe"));
  });

  /* Drag the top card: past 100px it counts as a swipe; otherwise it springs back. */
  var drag = null;
  /* The card follows the finger through two runtime tokens; clearing them lets the recipe take over again. */
  function clearDrag(card) {
    card.style.removeProperty("--runtime-swipe_x");
    card.style.removeProperty("--runtime-swipe_angle");
  }
  deck.addEventListener("pointerdown", function (e) {
    var card = e.target.closest(".swipe-card.is-top");
    if (!card || e.target.closest("a")) return;
    drag = { card: card, x: e.clientX, dx: 0 };
    card.setPointerCapture(e.pointerId);
    card.classList.add("is-dragging");
  });
  deck.addEventListener("pointermove", function (e) {
    if (!drag) return;
    drag.dx = e.clientX - drag.x;
    drag.card.style.setProperty("--runtime-swipe_x", drag.dx + "px");
    drag.card.style.setProperty("--runtime-swipe_angle", (drag.dx / 18) + "deg");
    drag.card.classList.toggle("is-yes", drag.dx > 40);
    drag.card.classList.toggle("is-no", drag.dx < -40);
  });
  function endDrag() {
    if (!drag) return;
    var card = drag.card, dx = drag.dx;
    drag = null;
    card.classList.remove("is-dragging", "is-yes", "is-no");
    if (Math.abs(dx) > 100) decide(dx > 0 ? "right" : "left");
    else clearDrag(card);
  }
  deck.addEventListener("pointerup", endDrag);
  deck.addEventListener("pointercancel", function () {
    if (drag) drag.dx = 0;
    endDrag();
  });

  Empower.log("events.viewed", { view: "picks", picks: picks.map(function (p) { return p.session.id; }), swipesLeft: left });
})();
