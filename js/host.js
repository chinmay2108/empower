/* ==========================================================================
   host.js: create an event you host, or edit one (?id=).
   The checks are Empower.logic.validateHostedEvent; this page only shows
   the form and the messages it returns.
   ========================================================================== */

(function () {
  var store = Empower.store;
  var ui = Empower.ui;
  var logic = Empower.logic;
  var people = Empower.people;
  var host = document.getElementById("host-root");
  var now = Empower.clock.now();
  var profile = store.getProfile();
  var editId = ui.param("id");
  var editing = editId ? store.getHostedEvent(editId) : null;

  ui.renderNav("events");
  document.getElementById("topbar").innerHTML = '<a class="back" href="' +
    (editing ? "hosted.html?id=" + encodeURIComponent(editing.id) : "hosting.html") + '">' + ui.backIcon() + (editing ? "Event" : "Hosting") + "</a>";

  if (!profile) {
    host.innerHTML = '<div class="empty"><p class="empty__title">Set up your profile first</p>' +
      '<p class="mt-4"><a class="btn btn--inline" href="onboarding.html">Get started</a></p></div>';
    return;
  }
  if (editId && (!editing || !logic.canEditHosted(editing, now))) {
    host.innerHTML = '<div class="empty"><p class="empty__title">' + (editing ? "This event can't be changed now" : "Event not found") + "</p>" +
      '<p class="mt-4"><a class="btn btn--inline" href="hosting.html">Back to Hosting</a></p></div>';
    Empower.log("host.cannot_edit", { id: editId });
    return;
  }

  var AUDIENCES = [
    ["friends", "Just people I invite"],
    ["fof", "Friends of friends too"],
    ["open", "Anyone who'd be into it"]
  ];

  /* Everyone you've added, matches first, so you can invite them. */
  var userKey = profile.createdAt;
  var commitments = store.getCommitments();
  var contacts = store.getConnections().map(function (k) {
    var person = store.getPerson(k.personId);
    if (!person) return null;
    return { person: person, match: people.willAddBack(person, profile, people.sessionsTogether(person, commitments), userKey) };
  }).filter(Boolean).sort(function (a, b) { return (b.match ? 1 : 0) - (a.match ? 1 : 0) || (a.person.name < b.person.name ? -1 : 1); });

  /* A Date as the value a datetime-local field takes, in local time. */
  function localValue(date) {
    var d = new Date(date);
    function two(n) { return (n < 10 ? "0" : "") + n; }
    return d.getFullYear() + "-" + two(d.getMonth() + 1) + "-" + two(d.getDate()) + "T" + two(d.getHours()) + ":" + two(d.getMinutes());
  }

  /* Tomorrow at 7pm, for a new event. */
  function defaultStart() {
    var d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 19, 0);
    return localValue(d);
  }

  var start = editing || { title: "", about: "", place: "", startsAt: null, hours: 3, audience: "friends",
    interest: null, capacity: null, invitees: [] };
  var state = { audience: start.audience, invitees: (start.invitees || []).slice() };

  function err(field) {
    return '<p class="notice notice--error" id="err-' + field + '" hidden></p>';
  }

  function render() {
    var limits = logic.HOST_LIMITS;
    var hourOptions = "";
    for (var h = limits.HOURS_MIN; h <= limits.HOURS_MAX; h++) {
      hourOptions += '<option value="' + h + '"' + (h === Number(start.hours) ? " selected" : "") + ">" + h + (h === 1 ? " hour" : " hours") + "</option>";
    }
    var themeOptions = '<option value="">No theme</option>' + logic.HOST_INTERESTS.map(function (i) {
      return '<option value="' + i + '"' + (i === start.interest ? " selected" : "") + ">" + i.charAt(0).toUpperCase() + i.slice(1) + "</option>";
    }).join("");

    host.innerHTML = '<h1 class="title">' + (editing ? "Edit event" : "Host an event") + "</h1>" +
      '<form id="host-form" novalidate>' +
      '<div class="field"><label class="label" for="title">Name</label>' +
      '<input class="input" id="title" maxlength="' + limits.TITLE_MAX + '" placeholder="Games night at mine" value="' + ui.escapeHtml(start.title) + '">' + err("title") + "</div>" +
      '<div class="field"><label class="label" for="startsAt">When</label>' +
      '<input class="input" type="datetime-local" id="startsAt" min="' + localValue(new Date(now.getTime() + limits.LEAD_MIN * 60000)) +
      '" value="' + (start.startsAt ? localValue(start.startsAt) : defaultStart()) + '">' + err("startsAt") + "</div>" +
      '<div class="field"><label class="label" for="hours">How long</label><select class="select" id="hours">' + hourOptions + "</select>" + err("hours") + "</div>" +
      '<div class="field"><label class="label" for="place">Where</label>' +
      '<input class="input" id="place" maxlength="' + limits.PLACE_MAX + '" placeholder="A place or an address" value="' + ui.escapeHtml(start.place) + '">' + err("place") + "</div>" +
      '<div class="field"><label class="label" for="interest">Theme</label><select class="select" id="interest">' + themeOptions + "</select>" + err("interest") + "</div>" +
      '<div class="field"><label class="label" for="about">About (optional)</label>' +
      '<textarea class="input" id="about" rows="3" maxlength="' + limits.ABOUT_MAX + '" placeholder="Bring a game, I\'ll make chili">' + ui.escapeHtml(start.about || "") + "</textarea>" + err("about") + "</div>" +
      '<h2 class="section-title">Who can see it</h2>' +
      AUDIENCES.map(function (a) {
        return '<button type="button" class="option" data-audience="' + a[0] + '" aria-pressed="' + (state.audience === a[0]) + '"><p class="option__title">' + a[1] + "</p></button>";
      }).join("") + err("audience") +
      '<h2 class="section-title">Invite</h2>' + inviteList() + err("invitees") +
      '<div class="field"><label class="label" for="capacity">Space for (optional)</label>' +
      '<input class="input" type="number" inputmode="numeric" id="capacity" min="' + limits.CAPACITY_MIN + '" max="' + limits.CAPACITY_MAX +
      '" placeholder="No limit" value="' + (start.capacity || "") + '">' + err("capacity") + "</div>" +
      '<p class="mt-4"><button type="submit" class="btn">' + (editing ? "Save changes" : "Create event") + "</button></p>" +
      "</form>";
  }

  function inviteList() {
    if (!contacts.length) {
      return '<p class="small muted">You haven\'t added anyone yet. Open it to friends of friends or anyone, and meet people there.</p>';
    }
    var matches = contacts.filter(function (c) { return c.match; });
    return (matches.length ? '<p class="small"><button type="button" class="link-btn" data-action="all-matches">Invite all ' + matches.length + " matches</button></p>" : "") +
      '<div class="chip-row" id="invite-chips">' + contacts.map(function (c) {
        return '<button type="button" class="chip" data-invite="' + c.person.id + '" aria-pressed="' + (state.invitees.indexOf(c.person.id) !== -1) + '">' +
          c.person.name + "</button>";
      }).join("") + "</div>";
  }

  render();

  host.addEventListener("click", function (e) {
    var aud = e.target.closest("[data-audience]");
    if (aud) {
      state.audience = aud.getAttribute("data-audience");
      host.querySelectorAll("[data-audience]").forEach(function (b) {
        b.setAttribute("aria-pressed", String(b.getAttribute("data-audience") === state.audience));
      });
      return;
    }
    var chip = e.target.closest("[data-invite]");
    if (chip) {
      var id = chip.getAttribute("data-invite");
      var at = state.invitees.indexOf(id);
      if (at === -1) state.invitees.push(id); else state.invitees.splice(at, 1);
      chip.setAttribute("aria-pressed", String(at === -1));
      return;
    }
    if (e.target.closest("[data-action=all-matches]")) {
      contacts.forEach(function (c) { if (c.match && state.invitees.indexOf(c.person.id) === -1) state.invitees.push(c.person.id); });
      host.querySelectorAll("[data-invite]").forEach(function (b) {
        b.setAttribute("aria-pressed", String(state.invitees.indexOf(b.getAttribute("data-invite")) !== -1));
      });
    }
  });

  var saving = false;
  host.addEventListener("submit", function (e) {
    e.preventDefault();
    if (saving) return;
    function val(id) { return document.getElementById(id).value; }
    var when = val("startsAt");
    var fields = {
      title: val("title"), about: val("about"), place: val("place"),
      startsAt: when ? new Date(when).toISOString() : "",
      hours: Number(val("hours")), audience: state.audience, interest: val("interest") || null,
      capacity: val("capacity") === "" ? null : Number(val("capacity")), invitees: state.invitees
    };
    var checkNow = Empower.clock.now();
    var result = logic.validateHostedEvent(fields, checkNow, {
      connectionIds: store.getConnections().map(function (k) { return k.personId; }),
      commitments: store.getCommitments(), hostedEvents: store.getHostedEvents(), editingId: editing ? editing.id : null
    });
    host.querySelectorAll(".notice--error").forEach(function (n) { n.hidden = true; n.textContent = ""; });
    if (!result.ok) {
      var first = null;
      Object.keys(result.errors).forEach(function (field) {
        var box = document.getElementById("err-" + field);
        if (!box) return;
        box.textContent = result.errors[field];
        box.hidden = false;
        if (!first) first = box;
      });
      if (first) first.scrollIntoView({ block: "center" });
      Empower.log("host.invalid", { fields: Object.keys(result.errors) });
      return;
    }
    saving = true;
    var saved = editing ? store.updateHostedEvent(editing.id, result.value) : store.addHostedEvent(result.value);
    Empower.log(editing ? "host.edited" : "host.created", { id: saved.id, audience: saved.audience, invitees: saved.invitees.length });
    window.location.href = "hosted.html?id=" + encodeURIComponent(saved.id) + (editing ? "" : "&new=1");
  });

  Empower.log("host.viewed", { editing: !!editing, contacts: contacts.length });
})();
