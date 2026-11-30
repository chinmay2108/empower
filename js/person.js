/* ==========================================================================
   person.js: Flow 5, a match's profile (?id=u123)
   Only matched people can be viewed; anyone else sends you back to People.
   ========================================================================== */

(function () {
  var store = Empower.store;
  var ui = Empower.ui;
  var people = Empower.people;
  var logic = Empower.logic;
  var host = document.getElementById("person-root");
  var now = Empower.clock.now();

  ui.renderNav("people");
  document.getElementById("topbar").innerHTML = '<a class="back" href="people.html">' + ui.backIcon() + "People</a>";

  var profile = store.getProfile();
  var person = store.getPerson(ui.param("id"));
  var connection = person && store.getConnections().find(function (k) { return k.personId === person.id; });
  var together = person ? people.sessionsTogether(person, store.getCommitments()) : 0;
  if (!person || !connection || !people.willAddBack(person, profile, together, profile && profile.createdAt)) {
    host.innerHTML = '<div class="empty"><p class="empty__title">Not a match yet</p><p class="mt-4"><a class="btn btn--inline" href="people.html">Back to People</a></p></div>';
    Empower.log("person.not_matched", { id: ui.param("id") });
    return;
  }

  var metAt = logic.metAtName(connection, store.getGroups(), store.getHostedEvents());
  var STAGE_LABELS = { spark: "Spark", kindling: "Kindling", warm: "Warm", glow: "Glow", bonfire: "Bonfire" };
  var time = people.timeTogether(person, store.getCommitments(), store.getGroups());
  var stage = people.warmthStage(time, true);
  var tags = people.pairTags(person, store.getCommitments(), store.getGroups());
  var shared = people.sharedInterests(person, profile);
  var groupsInCommon = person.memberships.map(function (m) { return store.getGroup(m.groupId); })
    .filter(function (g) { return store.getCommitments().some(function (c) { return c.groupId === g.id; }); });
  var reliability = person.reliability >= 0.8 ? "Almost always" : person.reliability >= 0.65 ? "Usually" : "Sometimes";

  var first = person.name.split(" ")[0];
  host.innerHTML =
    '<div class="person-hero"><div class="person-hero__scene" aria-hidden="true">' + ui.avatar(person) + "</div>" +
    '<div class="person-hero__photo">' + ui.avatar(person, "lg") + "</div>" +
    '<div class="person-hero__body"><h1 class="person-hero__name">' + person.name + '</h1><p class="person-hero__line">' + ui.ember(people.scoreOf(person), "lg") +
    ' <span class="small muted">Empower score</span>' + ui.info("10 points for every meetup they confirm with someone, plus 1 for each daily question.") + "</p>" +
    (metAt ? '<p class="person-hero__meta">Met at ' + ui.escapeHtml(metAt) + "</p>" : "") + "</div>" +
    ui.star(person, store.getFavorites().indexOf(person.id) !== -1) + "</div>" +
    '<div class="prompt"><p class="prompt__label">About ' + first + '</p><p class="prompt__answer">' + person.bio + " Lives in " + person.neighborhood + ".</p></div>" +
    '<div class="prompt"><p class="prompt__label">You both like</p><p class="prompt__answer">' + (shared.length ? shared.join(", ") : "Still finding out") + "</p></div>" +
    '<h2 class="section-title">Just between you two</h2>' +
    '<div class="stat-row"><div class="stat"><div class="stat__value">' + time.sessions + '</div><div class="stat__label">' + (time.sessions === 1 ? "session together" : "sessions together") + "</div></div>" +
    '<div class="stat"><div class="stat__value">' + time.hours + '</div><div class="stat__label">hours together</div></div></div>' +
    '<div class="chip-row mt-3"><span class="tag">' + STAGE_LABELS[stage] + "</span> " +
    tags.map(function (t) { return '<span class="tag">' + ui.escapeHtml(t) + "</span>"; }).join(" ") + "</div>" +
    '<ul class="facts">' +
    (groupsInCommon.length ? "<li><span>Groups in common</span><span>" + groupsInCommon.map(function (g) { return g.name; }).join(", ") + "</span></li>" : "") +
    "<li><span>Shows up</span><span>" + reliability + "</span></li>" +
    "<li><span>Meetups outside sessions</span><span id=\"meetup-count\">" + meetupsWith().length + "</span></li></ul>" +
    '<div class="card"><p class="card__title">Met up outside a session?</p>' +
    '<p class="card__meta">Saw ' + first + " outside a session? Log it and it counts for both of you.</p>" +
    '<p class="mt-4" id="meetup-action">' + meetupButton() + "</p></div>" +
    '<p class="small muted">Demo profile, not a real person.</p>' +
    '<div class="footer-action"><div class="footer-action__inner"><a class="btn" href="chat.html?id=' + person.id + '">Message ' + first + "</a></div></div>";

  function meetupsWith() {
    return store.getMeetups().filter(function (m) { return m.personId === person.id && m.confirmed; });
  }

  function meetupButton() {
    return logic.canLogMeetup(store.getMeetups(), person.id, now)
      ? '<button type="button" class="btn btn--secondary btn--small" data-action="meetup">We met up</button>'
      : '<span class="small muted">Logged for today.</span>';
  }

  host.addEventListener("click", function (e) {
    if (!e.target.closest("[data-action=meetup]")) return;
    if (!logic.canLogMeetup(store.getMeetups(), person.id, now)) return;
    var confirmed = people.confirmsMeetup(person, profile, together, profile.createdAt);
    store.addMeetup({ personId: person.id, at: now.toISOString(), confirmed: confirmed });
    Empower.log("person.meetup_logged", { id: person.id, confirmed: confirmed });
    document.getElementById("meetup-action").innerHTML = '<span class="small muted">' +
      (confirmed ? person.name.split(" ")[0] + " confirmed. Nice one." : "Waiting for " + person.name.split(" ")[0] + " to confirm.") + "</span>";
    document.getElementById("meetup-count").textContent = meetupsWith().length;
    if (confirmed) ui.toast("+10 Empower score with " + person.name.split(" ")[0]);
  });

  Empower.log("person.viewed", { id: person.id, together: together, at: now.toISOString() });
})();
