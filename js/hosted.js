/* ==========================================================================
   hosted.js: one event you host (?id=): the details, who's coming, sharing
   the invite, editing or cancelling it, and afterwards checking in who
   came. Rules: Empower.logic (phase, invite text), Empower.people
   (guestList, rsvpCounts, afterParty).
   ========================================================================== */

(function () {
  var store = Empower.store;
  var ui = Empower.ui;
  var logic = Empower.logic;
  var people = Empower.people;
  var host = document.getElementById("hosted-root");
  var now = Empower.clock.now();
  var profile = store.getProfile();
  var event = store.getHostedEvent(ui.param("id"));

  ui.renderNav("events");
  document.getElementById("topbar").innerHTML = '<a class="back" href="hosting.html">' + ui.backIcon() + "Hosting</a>";

  if (!profile || !event) {
    host.innerHTML = '<div class="empty"><p class="empty__title">Event not found</p>' +
      '<p class="mt-4"><a class="btn btn--inline" href="hosting.html">Back to Hosting</a></p></div>';
    Empower.log("hosted.not_found", { id: ui.param("id") });
    return;
  }

  var AUDIENCE_LABELS = { friends: "Invite only", fof: "Friends of friends", open: "Open" };
  var SECTION_LABELS = { going: "Going", maybe: "Maybe", waitlist: "Waitlist", pending: "Invited", declined: "Can't make it" };
  var ctx = { population: store.getPopulation(), profile: profile, connections: store.getConnections(),
    commitments: store.getCommitments(), now: now, userKey: profile.createdAt };
  var guests = people.guestList(event, ctx);
  var counts = people.rsvpCounts(guests);
  var phase = logic.hostedPhase(event, now);

  function who(g) {
    if (g.relation === "friend") return "Your match";
    if (g.relation === "acquaintance") return "You added them";
    if (g.relation === "fof") return "Friend of " + g.via.name;
    return "New face" + (event.interest && g.person.interests.indexOf(event.interest) !== -1 ? ", into " + event.interest : "");
  }

  function guestRow(g) {
    var action = g.relation === "friend"
      ? '<a class="mini-btn" href="chat.html?id=' + g.person.id + '">' + ui.actionIcon("message") + "Message</a>" : "";
    return '<div class="person">' + ui.avatar(g.person) + '<div class="person__body"><p class="person__name">' + g.person.name +
      '</p><p class="person__meta">' + who(g) + "</p></div>" + action + "</div>";
  }

  function guestSections() {
    if (!guests.length) {
      return '<p class="small muted">' + (event.audience === "friends" ? "Nobody invited yet." : "No replies yet. They come in over the next day or so.") + "</p>";
    }
    return ["going", "maybe", "waitlist", "pending", "declined"].map(function (key) {
      var list = guests.filter(function (g) { return g.rsvp === key; });
      return list.length ? '<h2 class="section-title">' + SECTION_LABELS[key] + " · " + list.length + "</h2>" + list.map(guestRow).join("") : "";
    }).join("");
  }

  /* After check-in: the people who came, each with a way to their chat if you match now. */
  function cameSection() {
    var came = (event.attendees || []).map(function (id) { return store.getPerson(id); }).filter(Boolean);
    if (!came.length) return "";
    var connections = store.getConnections();
    var commitments = store.getCommitments();
    return '<h2 class="section-title">Who came · ' + came.length + "</h2>" + came.map(function (person) {
      var k = connections.find(function (c) { return c.personId === person.id; });
      var match = k && people.willAddBack(person, profile, people.sessionsTogether(person, commitments), profile.createdAt);
      var metHere = k && k.hostedEventId === event.id;
      return '<div class="person">' + ui.avatar(person) + '<div class="person__body"><p class="person__name">' + person.name +
        '</p><p class="person__meta">' + (metHere ? (match ? "Met here. You matched" : "Met here") : match ? "Your match" : "You added them") + "</p></div>" +
        (match ? '<a class="mini-btn" href="chat.html?id=' + person.id + '">' + ui.actionIcon("message") + "Message</a>" : "") + "</div>";
    }).join("");
  }

  function statusLine() {
    if (phase === "cancelled") return '<div class="notice notice--error">You cancelled this event.</div>';
    if (phase === "live") return '<div class="notice notice--success">Happening now.</div>';
    if (phase === "done") return '<div class="notice notice--success">' + (event.attendees || []).length + " came. Nice hosting.</div>";
    return "";
  }

  function checkInBlock() {
    if (!logic.canCheckInHosted(event, now)) return "";
    var candidates = guests.filter(function (g) { return g.rsvp !== "declined"; });
    if (!candidates.length) {
      return '<h2 class="section-title">Who came?</h2><p class="small muted">Nobody said yes this time.</p>' +
        '<p class="mt-3"><button type="button" class="btn" data-action="check-in">Close the event</button></p>';
    }
    return '<h2 class="section-title">Who came?</h2>' +
      '<div class="chip-row" id="came-chips">' + candidates.map(function (g) {
        return '<button type="button" class="chip" data-came="' + g.person.id + '" aria-pressed="' + (g.rsvp === "going") + '">' + g.person.name + "</button>";
      }).join("") + "</div>" +
      '<p class="mt-3"><button type="button" class="btn" data-action="check-in">Save who came</button></p>';
  }

  function actions() {
    if (!logic.canEditHosted(event, now)) return "";
    return '<div class="chip-row mt-3">' +
      '<button type="button" class="mini-btn mini-btn--action" data-action="copy">Copy invite</button>' +
      '<a class="mini-btn" href="host.html?id=' + encodeURIComponent(event.id) + '">Edit</a>' +
      '<button type="button" class="mini-btn" data-action="cancel">Cancel event</button></div>';
  }

  function render() {
    var end = logic.hostedEnd(event);
    host.innerHTML = '<div class="hero">' + ui.hostedImage(event) + "</div>" +
      '<h1 class="title">' + ui.escapeHtml(event.title) + "</h1>" +
      '<p class="chip-row"><span class="tag">' + AUDIENCE_LABELS[event.audience] + "</span>" +
      (event.interest ? '<span class="tag tag--quiet">' + event.interest + "</span>" : "") + "</p>" +
      statusLine() +
      '<ul class="facts"><li><span>When</span><span>' + ui.formatDay(event.startsAt) + " · " + ui.formatTime(event.startsAt) +
      " to " + ui.formatTime(end.toISOString()) + "</span></li>" +
      "<li><span>Where</span><span>" + ui.escapeHtml(event.place) + "</span></li>" +
      (event.capacity ? "<li><span>Space for</span><span>" + event.capacity + " guests</span></li>" : "") + "</ul>" +
      (event.about ? '<p class="mt-3">' + ui.escapeHtml(event.about) + "</p>" : "") +
      actions() +
      (phase === "cancelled" ? "" :
        '<div class="stat-row mt-4"><div class="stat"><div class="stat__value">' + counts.going + '</div><div class="stat__label">going</div></div>' +
        '<div class="stat"><div class="stat__value">' + (counts.maybe + counts.waitlist) + '</div><div class="stat__label">' +
        (counts.waitlist ? "maybe or waitlist" : "maybe") + "</div></div></div>") +
      checkInBlock() +
      (phase === "cancelled" ? "" : phase === "done" ? cameSection() : guestSections());
  }

  render();
  /* One attempt in this page load, after the details are already visible.
     Replace only the hero so a late photo cannot reset check-in selections. */
  if (!event.imageUrl && Empower.cloud && Empower.cloud.status().signedIn && navigator.onLine !== false) {
    Empower.cloud.hostedImage(event).then(function (result) {
      if (result.error) {
        Empower.log("hosted.image_failed", {});
        return;
      }
      var saved = store.updateHostedEvent(event.id, { imageUrl: result.url });
      if (!saved) return;   // the event was removed while the request was in flight
      event = saved;
      host.querySelector(".hero").innerHTML = ui.hostedImage(event);
    }).catch(function () { Empower.log("hosted.image_failed", {}); });
  }
  if (ui.param("new")) {
    ui.toast(event.audience === "friends" ? "Event created. Invites are out." : "Event created. Word is getting around.");
    history.replaceState(null, "", "hosted.html?id=" + encodeURIComponent(event.id));   // so a reload doesn't say it again
  }

  var cancelArmed = false;
  var saving = false;
  host.addEventListener("click", function (e) {
    var came = e.target.closest("[data-came]");
    if (came) {
      came.setAttribute("aria-pressed", String(came.getAttribute("aria-pressed") !== "true"));
      return;
    }
    if (e.target.closest("[data-action=copy]")) {
      var text = logic.inviteText(event, profile.name);
      var done = function () { ui.toast("Invite copied. Paste it anywhere."); Empower.log("hosted.invite_copied", { id: event.id }); };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, function () { ui.toast("Couldn't copy. Try again."); });
      } else {
        ui.toast("Copying isn't available in this browser.");
      }
      return;
    }
    var cancel = e.target.closest("[data-action=cancel]");
    if (cancel) {
      if (!logic.canEditHosted(event, Empower.clock.now())) return;
      if (!cancelArmed) {
        cancelArmed = true;
        cancel.textContent = "Tap again to cancel";
        setTimeout(function () { cancelArmed = false; if (cancel.isConnected) cancel.textContent = "Cancel event"; }, 4000);
        return;
      }
      event = store.updateHostedEvent(event.id, { status: "cancelled", cancelledAt: Empower.clock.now().toISOString() });
      phase = logic.hostedPhase(event, now);
      Empower.log("hosted.cancelled", { id: event.id, going: counts.going });
      ui.toast("Event cancelled.");
      render();
      return;
    }
    if (e.target.closest("[data-action=check-in]")) {
      if (saving || !logic.canCheckInHosted(store.getHostedEvent(event.id), Empower.clock.now())) return;
      saving = true;
      var ids = Array.prototype.map.call(host.querySelectorAll('[data-came][aria-pressed="true"]'), function (b) { return b.getAttribute("data-came"); });
      var result = people.afterParty(event, ids, guests, { meetups: store.getMeetups(), connections: store.getConnections(),
        profile: profile, commitments: store.getCommitments(), userKey: profile.createdAt });
      result.meetups.forEach(function (m) { store.addMeetup(m); });
      result.connections.forEach(function (k) { store.addConnection(k); });
      event = store.updateHostedEvent(event.id, { checkedInAt: Empower.clock.now().toISOString(), attendees: ids });
      phase = logic.hostedPhase(event, now);
      Empower.log("hosted.checked_in", { id: event.id, came: ids.length, meetups: result.meetups.length, met: result.connections.length });
      var parts = [];
      if (result.meetups.length) parts.push(result.meetups.length + (result.meetups.length === 1 ? " meetup" : " meetups") + " logged");
      if (result.connections.length) parts.push(result.connections.length + " new " + (result.connections.length === 1 ? "person" : "people") + " added");
      ui.toast(parts.length ? parts.join(", ") + "." : "Saved.");
      render();
    }
  });

  Empower.log("hosted.viewed", { id: event.id, phase: phase, going: counts.going });
})();
