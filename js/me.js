/* ==========================================================================
   me.js: Flow 6, progress and preferences, plus demo tools
   Demo tools move the app clock so a demo can show check-in and progress
   without waiting days. They only affect this browser.
   ========================================================================== */

(function () {
  var store = Empower.store;
  var ui = Empower.ui;
  var logic = Empower.logic;
  var host = document.getElementById("me-root");
  var now = Empower.clock.now();
  var groups = store.getGroups();

  ui.renderNav("me");

  var profile = store.getProfile();
  var commitments = store.getCommitments();
  var rows = logic.progressByGroup(commitments, groups);
  var score = logic.showUpScore(commitments, groups, now);
  var next = logic.nextCommitment(commitments, now);

  /* The Empower score, explained: what it's made of and how far to the next glow. */
  var SCORE_INFO = "10 points for every meetup you both confirm, 1 for each daily question, and 1 for each day you chat with someone. A question left unanswered for two days takes 2 off. Others see it on your profile.";
  function scoreCard() {
    var meetups = store.getMeetups();
    var answers = store.getAnswers();
    var messages = store.allMessages();
    var total = logic.empowerScore(meetups, answers, messages, now);
    var parts = logic.scoreParts(meetups, answers, messages, now);
    var lvl = logic.emberLevel(total);
    return '<div class="card ember-card">' + ui.ember(total, "lg") +
      '<div><p class="card__title">Empower score' + ui.info(SCORE_INFO) + '</p><p class="card__meta">' +
      parts.meetups + (parts.meetups === 1 ? " meetup" : " meetups") + " · " + parts.answers + (parts.answers === 1 ? " answer" : " answers") +
      " · " + parts.chatDays + " chats" + (parts.waiting > 0 ? " · " + parts.waiting + " waiting on you" : "") +
      (lvl.next ? " · next glow at " + lvl.next : " · fully lit") + "</p></div></div>";
  }

  var STEP_NAMES = { cozy: "Cozy", social: "Social", open: "Open" };
  var SLOT_LABELS = { "sat-am": "Sat morning", "sat-pm": "Sat afternoon", "sun-am": "Sun morning", "sun-pm": "Sun afternoon" };
  function slotLabel(s) { return SLOT_LABELS[s] || s.slice(0, 3).replace(/^./, function (x) { return x.toUpperCase(); }) + " evening"; }

  var cloud = Empower.cloud;

  /* Which demo users to offer. With the cloud on, the accounts seeded in the
     database, named and ordered by js/cloud.js (cloud.demoPersonas, pinned
     there to the server's allowlist); signing in as one is what lets the real
     Nova answer. With it off, the local samples in js/demo.js, which are the
     only ones this browser can build on its own. */
  function canDemoSignIn() {
    return !!(cloud && cloud.enabled() && cloud.demoSignIn && cloud.demoPersonas && cloud.demoPersonas.length);
  }
  function localSamples() {
    return Empower.demo.list().map(function (d) { return { key: d.key, name: d.label.split(":")[0] }; });
  }
  function demoChoices() {
    if (!canDemoSignIn()) return localSamples();
    return cloud.demoPersonas.map(function (key) {
      return { key: key, name: key.charAt(0).toUpperCase() + key.slice(1) };
    });
  }

  /* The demo-user buttons. Drawn in two places, from this one function so they
     cannot drift apart: the signed-out Account block (the only screen that asks
     a visitor for an email) and Demo tools below. The list is whatever a tap can
     actually deliver — the seeded accounts when we sign in, the local samples
     when we don't. `where` is recorded on the button and logged, so we can tell
     which of the two doors a visitor used. */
  function personaButtons(where) {
    return '<div class="chip-row mt-3">' + demoChoices().map(function (d) {
      return '<button type="button" class="mini-btn" data-persona="' + d.key +
        '" data-persona-from="' + where + '">' + ui.escapeHtml(d.name) + "</button>";
    }).join("") + "</div>";
  }

  /* Account: sign in to sync this data across devices (js/cloud.js).
     Hidden until the team connects a Supabase project.
     Signed out, this is the app's login screen, so it offers both ways in:
     an emailed sign-in link, or a demo user in one tap. */
  function accountSection() {
    if (!cloud || !cloud.enabled()) return "";
    var st = cloud.status();
    if (!st.signedIn) {
      return '<h2 class="section-title">Account</h2>' +
        '<p class="small muted">Two ways in. Take either one.</p>' +
        '<p class="eyebrow mt-4">Sign in with email</p>' +
        '<p class="small muted">Keeps your data on every device.</p>' +
        '<div class="field mt-3"><label class="label" for="email">Email</label>' +
        '<input class="input" type="email" id="email" autocomplete="email" placeholder="you@example.com"></div>' +
        '<p><button type="button" class="btn" data-action="sign-in">Email me a sign-in link</button></p>' +
        '<p class="eyebrow mt-4">Try a demo user</p>' +
        '<p class="small muted">No email, no sign-up. One tap' + (canDemoSignIn()
          ? " signs you in as a demo account with six weeks of history, and replaces your data in this browser."
          : " loads a sample user with six weeks of history (replaces your data in this browser).") + "</p>" +
        personaButtons("login");
    }
    return '<h2 class="section-title">Account</h2>' +
      '<ul class="facts"><li><span>Signed in</span><span>' + ui.escapeHtml(st.email || "") + "</span></li></ul>" +
      '<p class="small muted">Changes sync on their own. Sync now pulls the latest from your other devices.</p>' +
      '<div class="chip-row mt-3"><button type="button" class="mini-btn" data-action="sync">Sync now</button>' +
      '<button type="button" class="mini-btn" data-action="sign-out">Sign out</button></div>';
  }

  host.innerHTML =
    '<h1 class="title">' + (profile ? ui.escapeHtml(profile.name) : "Your progress") + "</h1>" +
    (profile ? scoreCard() : "") +
    '<div class="stat-row">' +
    '<div class="stat"><div class="stat__value">' + logic.totalHours(commitments, groups) + '</div><div class="stat__label">hours together</div></div>' +
    '<div class="stat"><div class="stat__value">' + (score.total ? score.attended + "/" + score.total : "–") + '</div><div class="stat__label">show-up score</div></div></div>' +
    '<h2 class="section-title">Groups you go to</h2>' +
    (rows.length ? rows.map(function (r) {
      return '<div class="card"><p class="card__title">' + r.group.name + '</p><p class="card__meta">' +
        r.sessions + (r.sessions === 1 ? " session" : " sessions") + " · " + r.hours + " hours</p></div>";
    }).join("") : '<p class="small muted">Nothing yet. Your first session will land here.</p>') +
    (next ? '<p class="small muted mt-4">Next: ' + store.getGroup(next.groupId).name + ", " + ui.formatDay(next.startsAt) + "</p>" : "") +
    '<h2 class="section-title">Your setup</h2>' +
    (profile ? '<ul class="facts"><li><span>Interests</span><span>' + profile.interests.join(", ") + "</span></li>" +
      "<li><span>Free</span><span>" + profile.freeSlots.map(slotLabel).join(", ") + "</span></li>" +
      "<li><span>Comfort step</span><span><span class=\"score-badge\">" + STEP_NAMES[logic.stepOf(profile)] + "</span></span></li></ul>" +
      (logic.stepOf(profile) !== "cozy" ? '<p class="small muted">Been a lot lately? <button type="button" class="link-btn" data-action="step-down">Ease back to ' +
        STEP_NAMES[logic.stepDown(logic.stepOf(profile))] + "</button></p>" : "") +
      '<p class="mt-4"><a class="btn" href="onboarding.html?edit=1">Edit preferences</a></p>' :
      '<p class="mt-4"><a class="btn" href="onboarding.html">Set up your profile</a></p>') +
    accountSection() +
    '<div class="demo"><p class="eyebrow">Demo tools</p>' +
    '<p class="mt-3"><a class="mini-btn" href="lab.html">Open the Matching Lab</a></p>' +
    '<p class="small muted mt-4">' + (canDemoSignIn() ? "Sign in as a demo user: their own account with six weeks of history, and the real Nova (replaces your data in this browser):" : "Load a sample user with six weeks of history (replaces your data in this browser):") + "</p>" +
    personaButtons("demo-tools") +
    '<p class="small muted mt-4">App time: <strong>' + ui.formatDay(now.toISOString()) + " · " + ui.formatTime(now.toISOString()) + "</strong>" +
    (Empower.clock.isShifted() ? " (shifted)" : "") + "</p>" +
    (next ? '<p class="mt-3"><button type="button" class="mini-btn" data-demo="to-next">Jump to my next session</button></p>' : "") +
    '<div class="chip-row mt-3"><button type="button" class="mini-btn" data-demo="day">+1 day</button>' +
    '<button type="button" class="mini-btn" data-demo="week">+1 week</button>' +
    '<button type="button" class="mini-btn" data-demo="now">Back to real time</button>' +
    '<button type="button" class="mini-btn" data-demo="reset">Erase my data</button></div></div>';

  /* One tap on a demo user, from either row.
     With the cloud on, sign in to their real demo account so the data comes
     from the database and the real Nova answers. The tapped button says so
     while it works, and the row comes back if it fails. Otherwise load the
     sample data into this browser, the way Demo tools always has. */
  function loadPersona(key, where, button) {
    if (canDemoSignIn()) {
      var row = button ? [].slice.call(button.parentNode.querySelectorAll("[data-persona]")) : [];
      var label = button ? button.textContent : "";
      row.forEach(function (b) { b.disabled = true; });
      if (button) button.textContent = "Signing in…";
      if (ui.toast) ui.toast("Signing in as a demo user...");
      Empower.log("me.demo_signin", { persona: key, from: where });
      cloud.demoSignIn(key).then(function () { window.location.href = "../index.html"; },
        function (err) {
          if (ui.toast) ui.toast(err.message);
          Empower.log("me.demo_signin_failed", { persona: key, from: where });
          row.forEach(function (b) { b.disabled = false; });
          if (button) button.textContent = label;
        });
      return;
    }
    store.resetAll();
    var d = Empower.demo.build(key, Empower.clock.now(), store.getGroups(), store.getPopulation(), Empower.QUESTIONS);
    store.saveProfile(d.profile);
    d.answers.forEach(function (a) { store.saveAnswer(a); });
    d.commitments.forEach(function (c) { store.addCommitment(c); });
    d.reflections.forEach(function (r) { store.addReflection(r); });
    d.connections.forEach(function (k) { store.addConnection(k); });
    d.meetups.forEach(function (m) { store.addMeetup(m); });
    d.messages.forEach(function (m) { store.addMessage(m); });
    Empower.log("me.persona_loaded", { persona: key, from: where, commitments: d.commitments.length, matches: d.connections.length });
    window.location.reload();
  }

  host.addEventListener("click", function (e) {
    if (e.target.closest('[data-action="sign-in"]')) {
      var email = (document.getElementById("email").value || "").trim();
      if (!/^\S+@\S+\.\S+$/.test(email)) { ui.toast("Enter your email first"); return; }
      cloud.signIn(email).then(function () { ui.toast("Check your email for the sign-in link"); },
        function (err) { Empower.log("me.sign_in_failed", { error: String(err) }); ui.toast("Couldn't send the link. Try again."); });
      return;
    }
    if (e.target.closest('[data-action="sync"]')) {
      cloud.syncNow(false).then(function () { window.location.reload(); },
        function () { ui.toast("Couldn't reach the server. Your changes are kept here."); });
      return;
    }
    if (e.target.closest('[data-action="sign-out"]')) {
      cloud.signOut();
      ui.toast("Signed out. Your data stays on this device.");
      setTimeout(function () { window.location.reload(); }, 900);
      return;
    }
    var persona = e.target.closest("[data-persona]");
    if (persona) { loadPersona(persona.getAttribute("data-persona"), persona.getAttribute("data-persona-from"), persona); return; }
    if (e.target.closest('[data-action="step-down"]')) {
      var down = logic.stepDown(logic.stepOf(profile));
      store.saveProfile(Object.assign({}, profile, { step: down, stepChangedAt: now.toISOString() }));
      Empower.log("me.stepped_down", { to: down });
      ui.toast("Picks are back to " + STEP_NAMES[down]);
      setTimeout(function () { window.location.reload(); }, 900);
      return;
    }
    var el = e.target.closest("[data-demo]");
    if (!el) return;
    var a = el.getAttribute("data-demo");
    if (a === "to-next") Empower.clock.jumpTo(new Date(new Date(next.startsAt).getTime() - 10 * 60000));
    if (a === "day") Empower.clock.shiftHours(24);
    if (a === "week") Empower.clock.shiftHours(24 * 7);
    if (a === "now") Empower.clock.reset();
    if (a === "reset") store.resetAll();
    window.location.reload();
  });

  Empower.log("me.viewed", { hours: logic.totalHours(commitments, groups), score: score });
})();
