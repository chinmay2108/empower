/* ==========================================================================
   hosting.js: the events you host, upcoming first, then past ones.
   Rules: Empower.logic.hostedByTime / hostedPhase, Empower.people.guestList.
   ========================================================================== */

(function () {
  var store = Empower.store;
  var ui = Empower.ui;
  var logic = Empower.logic;
  var people = Empower.people;
  var host = document.getElementById("hosting-root");
  var now = Empower.clock.now();
  var profile = store.getProfile();

  ui.renderNav("events");
  document.getElementById("topbar").innerHTML = '<a class="back" href="events.html">' + ui.backIcon() + "This week</a>";

  if (!profile) {
    host.innerHTML = '<div class="empty"><p class="empty__title">Set up your profile first</p>' +
      '<p class="mt-4"><a class="btn btn--inline" href="onboarding.html">Get started</a></p></div>';
    return;
  }

  var ctx = { population: store.getPopulation(), profile: profile, connections: store.getConnections(),
    commitments: store.getCommitments(), now: now, userKey: profile.createdAt };

  function meta(event) {
    var phase = logic.hostedPhase(event, now);
    var when = ui.formatDay(event.startsAt) + " · " + ui.formatTime(event.startsAt);
    if (phase === "cancelled") return when + " · Cancelled";
    if (phase === "done") return when + " · " + (event.attendees || []).length + " came";
    var counts = people.rsvpCounts(people.guestList(event, ctx));
    if (phase === "ended") return when + " · Check in who came";
    return (phase === "live" ? "Happening now" : when) + " · " + counts.going + " going";
  }

  function row(event) {
    return '<a class="event-row" href="hosted.html?id=' + encodeURIComponent(event.id) + '">' + ui.hostedImage(event) +
      '<span class="event-row__body"><span class="event-row__title">' + ui.escapeHtml(event.title) +
      '</span><span class="event-row__meta">' + meta(event) + "</span></span></a>";
  }

  var split = logic.hostedByTime(store.getHostedEvents(), now);
  host.innerHTML = '<h1 class="title">Hosting</h1>' +
    '<p class="mt-3"><a class="btn" href="host.html">Host an event</a></p>' +
    (split.next.length ? '<h2 class="section-title">Coming up</h2>' + split.next.map(row).join("") : "") +
    (split.past.length ? '<h2 class="section-title">Past</h2>' + split.past.map(row).join("") : "") +
    (split.next.length || split.past.length ? "" :
      '<div class="empty"><p class="empty__title">Nothing planned yet</p>' +
      '<p class="small">Games night, a run, dinner: invite your people, their friends, or anyone who likes the same things.</p></div>');

  Empower.log("hosting.viewed", { next: split.next.length, past: split.past.length });
})();
