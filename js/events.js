/* ==========================================================================
   events.js: Flow 2, this week's picks
   Decides for the user: one pick at a time as a card. Swipe right (or tap
   the check) to commit; swipe left (or tap the cross) to see the next best.
   Up to 3 picks a week (Empower.logic.swipesLeft); after 3 passes, the
   full list (pages/browse.html). No profile yet sends the user to onboarding.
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
  var sessions = Empower.schedule.upcomingSessions(groups, now, 8);
  var commitments = store.getCommitments();
  var passes = logic.passesThisWeek(store.getPasses(), now);
  var left = logic.swipesLeft(store.getPasses(), now);

  // Passed on all 3 this week: show the full list instead.
  if (left === 0) { window.location.replace("browse.html?from=swipes"); return; }

  var familiar = Empower.people.familiarGoing(store.getPopulation(), sessions, store.getConnections(), commitments, groups, profile);
  var picks = logic.rankPicks(sessions, groups, profile, commitments, now, left, {
    reflections: store.getReflections(), familiarBySession: familiar,
    passedGroupIds: passes.map(function (p) { return p.groupId; })
  });
  var usedLines = [];
  var history = logic.historyFor(profile, commitments, store.getReflections(), groups, now, familiar);

  /* Where a card sits in the stack: top, one back, two back. Whole class names, so the design check can see each one. */
  /* The way into hosting (pages/hosting.html) sits beside the heading on every Events screen. */
  var HOST_ENTRY = '<a class="mini-btn mini-btn--action" href="hosting.html">Host an event</a>';

  var STACK_CLASS = [" is-top", " is-next-1", " is-next-2"];
  var CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  var CROSS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';

  function going(session) {
    var list = Empower.people.attendeesOf(store.getPopulation(), session);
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
    host.innerHTML = '<div class="link-row"><h1 class="title">This week</h1>' + HOST_ENTRY + '</div><div class="empty"><p class="empty__title">Nothing left this week</p>' +
      '<p class="small">That\'s the week. New picks tomorrow.</p><p class="mt-4"><a class="btn btn--inline" href="browse.html">See everything</a></p></div>';
    Empower.log("events.viewed", { picks: [] });
    return;
  }

  host.innerHTML =
    '<div class="link-row"><h1 class="title">This week' + ui.info("Swipe right if you're in, left to see another. You get 3 picks a week. Undo brings back the one you just passed.") + "</h1>" + HOST_ENTRY + "</div>" +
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

  Empower.log("events.viewed", { picks: picks.map(function (p) { return p.session.id; }), swipesLeft: left });
})();
