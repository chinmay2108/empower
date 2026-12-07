/* ==========================================================================
   store.js: the data layer (the "Model")

   This is the ONLY file that reads or writes saved data. Pages call these
   functions; they never touch localStorage directly. That way, if we move
   from the browser's storage to a real database later, only this file
   changes.

   Rules for teammates:
   - Keep business rules OUT of this file (for example "you cannot commit to
     two events at the same time"). Those belong in the feature's own JS file.
   - Changing the shape of saved data? Open a separate small PR for this file
     and tell the team, because every page depends on it.

   Entities (see README, "Data model"):
     Profile      one per browser:  { name, interests[], freeSlots[], step, stepChangedAt, traits,
                                      slotConfirmedAt { slot: iso }, createdAt }
                                    freeSlots like "thu-eve", "sat-am"; step "cozy" | "social" | "open";
                                    traits { energy, style, novelty, rhythm } from Empower.logic.traitsFromAnswers.
                                    Older profiles have comfort "easy" | "nervous" | "anxious" instead of step
                                    (read it with Empower.logic.stepOf).
     Pass         many:             { sessionId, groupId, at }  (a pick swiped left on This week)
     ThreadPost   many:             { id, sessionId, from: "me" | personId, text, at }  (session threads, E16)
     Meetup       many:             { id, personId, at, confirmed }  (a private meetup with a match)
     HostedEvent  many:             { id, title, about, place, startsAt, hours, audience: "friends" | "fof" | "open",
                                      interest, capacity, invitees[personId], status: "planned" | "cancelled",
                                      createdAt, updatedAt, cancelledAt?, checkedInAt?, attendees[personId]? }
                                    (an event you host; guests come from Empower.people.guestList)
     Answer       many:             { questionId, choice: "a" | "b" | "skip", at }  (data/questions.js)
     Group        seed data:        see data/groups.js
     Session      generated:        see js/schedule.js
     Commitment   many:             { id, sessionId, groupId, startsAt, leaveAt, travelMode, status, createdAt,
                                      withPersonId? }  (withPersonId: committed together from chat)
                                    status: "committed" | "cancelled" | "attended" | "missed"
     Person       seed data:        data/population.js (SYNTHETIC, read-only)
     Connection   many:             { id, personId, sessionId, groupId, addedAt }
     Message      many:             { id, personId, from, text, at, sessionId?, audio?, seconds? }
                                    (audio: a voice note as a data: URL; seconds: its length)
     Reflection   many:             { id, commitmentId, enjoyed (1-3), talkedToSomeone (bool),
                                      wouldReturn (bool), note, createdAt }

   Cloud sync (docs/backend.md): when the user is signed in, every save also
   adds its changes to an outbox (empower.outbox), and js/cloud.js sends the
   outbox to Supabase. Pages don't need to know: they call the same
   functions either way. Signed out, nothing leaves this browser.
   ========================================================================== */

window.Empower = window.Empower || {};

Empower.store = (function () {
  var KEYS = {
    profile: "empower.profile",
    commitments: "empower.commitments",
    reflections: "empower.reflections",
    connections: "empower.connections",
    favorites: "empower.favorites",
    messages: "empower.messages",
    answers: "empower.answers",
    meetups: "empower.meetups",
    threadPosts: "empower.threadPosts",
    passes: "empower.passes",
    hostedEvents: "empower.hostedEvents"
  };
  var SESSION_KEY = "empower.session";
  var OUTBOX_KEY = "empower.outbox";

  function read(key, fallback) {
    try {
      var raw = window.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (err) {
      Empower.log("store.read_failed", { key: key, error: String(err) });
      return fallback;
    }
  }

  function kindOf(key) {
    return Object.keys(KEYS).find(function (k) { return KEYS[k] === key; });
  }

  /* Signed in: add the changes from oldValue to newValue to the outbox and
     ask the cloud to send them. Signed out: nothing to do. */
  function queue(key, oldValue, newValue) {
    if (!Empower.sync || !read(SESSION_KEY, null)) return;
    var ops = Empower.sync.diff(kindOf(key), oldValue, newValue);
    if (!ops.length) return;
    try {
      var outbox = Empower.sync.coalesce(read(OUTBOX_KEY, []), ops);
      window.localStorage.setItem(OUTBOX_KEY, JSON.stringify(outbox));
    } catch (err) {
      Empower.log("store.outbox_failed", { key: key, error: String(err) });
      return;
    }
    if (Empower.cloud) Empower.cloud.kick();
  }

  function write(key, value) {
    try {
      var old = read(key, null);
      window.localStorage.setItem(key, JSON.stringify(value));
      queue(key, old, value);
      return true;
    } catch (err) {
      Empower.log("store.write_failed", { key: key, error: String(err) });
      return false;
    }
  }

  function appNow() {
    return (Empower.clock ? Empower.clock.now() : new Date(Date.now())).toISOString();
  }

  function newId(prefix) {
    return prefix + "_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }

  return {
    /* ---- Profile ---- */
    getProfile: function () {
      return read(KEYS.profile, null);
    },
    saveProfile: function (profile) {
      var saved = Object.assign({ createdAt: new Date().toISOString() }, profile);
      write(KEYS.profile, saved);
      Empower.log("store.profile_saved", { interests: saved.interests });
      return saved;
    },

    /* ---- Answers to "this or that" questions ---- */
    getAnswers: function () {
      return read(KEYS.answers, []);
    },
    saveAnswer: function (fields) {
      var list = read(KEYS.answers, []).filter(function (a) { return a.questionId !== fields.questionId; });
      var item = { questionId: fields.questionId, choice: fields.choice, at: fields.at };
      list.push(item);
      write(KEYS.answers, list);
      Empower.log("store.answer_saved", { questionId: item.questionId, choice: item.choice });
      return item;
    },

    /* ---- Passes: picks swiped left on This week ---- */
    getPasses: function () {
      return read(KEYS.passes, []);
    },
    addPass: function (fields) {
      var list = read(KEYS.passes, []);
      var item = { sessionId: fields.sessionId, groupId: fields.groupId, at: fields.at };
      list.push(item);
      write(KEYS.passes, list);
      Empower.log("store.pass_added", { sessionId: item.sessionId });
      return item;
    },
    removePass: function (sessionId) {
      var before = read(KEYS.passes, []);
      var after = Empower.logic.undoPass(before, sessionId);
      write(KEYS.passes, after);
      Empower.log("store.pass_removed", { sessionId: sessionId, removed: before.length - after.length });
      return before.length !== after.length;
    },

    /* ---- Session threads: posts by the user and replies ---- */
    getThreadPosts: function (sessionId) {
      return read(KEYS.threadPosts, []).filter(function (p) { return p.sessionId === sessionId; });
    },
    addThreadPost: function (fields) {
      var list = read(KEYS.threadPosts, []);
      var item = { id: newId("t"), sessionId: fields.sessionId, from: fields.from, text: fields.text, at: fields.at };
      if (fields.audio) { item.audio = fields.audio; item.seconds = fields.seconds; }
      list.push(item);
      return write(KEYS.threadPosts, list) ? item : null;
    },

    /* ---- Events you host (rules: Empower.logic.validateHostedEvent, hostedPhase) ---- */
    getHostedEvents: function () {
      return read(KEYS.hostedEvents, []);
    },
    getHostedEvent: function (id) {
      return read(KEYS.hostedEvents, []).find(function (e) { return e.id === id; }) || null;
    },
    /* fields: the value from validateHostedEvent. */
    addHostedEvent: function (fields) {
      var list = read(KEYS.hostedEvents, []);
      var stamp = appNow();      // the demo clock, so guests answer in app time
      var item = Object.assign({}, fields, { id: newId("h"), status: "planned", createdAt: stamp, updatedAt: stamp });
      list.push(item);
      write(KEYS.hostedEvents, list);
      Empower.log("store.hosted_added", { id: item.id, audience: item.audience });
      return item;
    },
    updateHostedEvent: function (id, changes) {
      var list = read(KEYS.hostedEvents, []);
      var item = list.find(function (e) { return e.id === id; });
      if (!item) return null;
      Object.assign(item, changes, { id: item.id, createdAt: item.createdAt, updatedAt: appNow() });
      write(KEYS.hostedEvents, list);
      Empower.log("store.hosted_updated", { id: id, fields: Object.keys(changes) });
      return item;
    },

    /* ---- Meetups: private meetups with a match, outside sessions ---- */
    getMeetups: function () {
      return read(KEYS.meetups, []);
    },
    addMeetup: function (fields) {
      var list = read(KEYS.meetups, []);
      var item = { id: newId("u"), personId: fields.personId, at: fields.at, confirmed: !!fields.confirmed };
      list.push(item);
      write(KEYS.meetups, list);
      Empower.log("store.meetup_added", { personId: item.personId, confirmed: item.confirmed });
      return item;
    },

    /* ---- Groups (read-only seed data) ---- */
    getGroups: function () {
      return Empower.SEED_GROUPS.slice();
    },
    getGroup: function (groupId) {
      return Empower.SEED_GROUPS.find(function (g) { return g.id === groupId; }) || null;
    },

    /* ---- Commitments ---- */
    getCommitments: function () {
      return read(KEYS.commitments, []);
    },
    addCommitment: function (fields) {
      var list = read(KEYS.commitments, []);
      var item = Object.assign(
        { id: newId("c"), status: "committed", createdAt: new Date().toISOString() },
        fields
      );
      list.push(item);
      write(KEYS.commitments, list);
      Empower.log("store.commitment_added", { id: item.id, sessionId: item.sessionId });
      return item;
    },
    updateCommitment: function (id, changes) {
      var list = read(KEYS.commitments, []);
      var found = null;
      list = list.map(function (c) {
        if (c.id !== id) return c;
        found = Object.assign({}, c, changes);
        return found;
      });
      write(KEYS.commitments, list);
      Empower.log("store.commitment_updated", { id: id, changes: changes });
      return found;
    },

    /* ---- Reflections ---- */
    getReflections: function () {
      return read(KEYS.reflections, []);
    },
    addReflection: function (fields) {
      var list = read(KEYS.reflections, []);
      var item = Object.assign({ id: newId("r"), createdAt: new Date().toISOString() }, fields);
      list.push(item);
      write(KEYS.reflections, list);
      Empower.log("store.reflection_added", { id: item.id, commitmentId: item.commitmentId });
      return item;
    },

    /* ---- People (synthetic population, read-only) ---- */
    getPopulation: function () {
      return Empower.POPULATION || [];
    },
    getPerson: function (id) {
      return (Empower.POPULATION || []).find(function (p) { return p.id === id; }) || null;
    },

    /* ---- Connections: people the user added after a session ---- */
    getConnections: function () {
      return read(KEYS.connections, []);
    },
    addConnection: function (fields) {
      var list = read(KEYS.connections, []);
      if (list.some(function (c) { return c.personId === fields.personId; })) return null;
      var item = Object.assign({ id: newId("k"), addedAt: new Date().toISOString() }, fields);
      list.push(item);
      write(KEYS.connections, list);
      Empower.log("store.connection_added", { personId: item.personId });
      return item;
    },

    /* ---- Favourites: ids of the people the user starred ---- */
    getFavorites: function () {
      return read(KEYS.favorites, []);
    },
    toggleFavorite: function (personId) {
      var list = read(KEYS.favorites, []);
      var on = list.indexOf(personId) === -1;
      write(KEYS.favorites, on ? list.concat(personId) : list.filter(function (id) { return id !== personId; }));
      Empower.log("store.favorite_toggled", { personId: personId, on: on });
      return on;
    },

    /* ---- Messages: { personId, from: "me" | "them" | "app", text, at, sessionId? } ---- */
    allMessages: function () {
      return read(KEYS.messages, []);
    },
    getMessages: function (personId) {
      return read(KEYS.messages, []).filter(function (m) { return m.personId === personId; });
    },
    addMessage: function (fields) {
      var list = read(KEYS.messages, []);
      var item = Object.assign({ id: newId("m"), at: new Date().toISOString() }, fields);
      list.push(item);
      return write(KEYS.messages, list) ? item : null;
    },

    getCommitment: function (id) {
      return read(KEYS.commitments, []).find(function (c) { return c.id === id; }) || null;
    },

    /* ---- Cloud sync (used by js/cloud.js, not by pages) ---- */
    getSession: function () {
      return read(SESSION_KEY, null);
    },
    saveSession: function (session) {
      window.localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    },
    /* Sign out: forget the session and any unsent changes. Data stays here. */
    clearSession: function () {
      window.localStorage.removeItem(SESSION_KEY);
      window.localStorage.removeItem(OUTBOX_KEY);
    },
    getOutbox: function () {
      return read(OUTBOX_KEY, []);
    },
    /* Add ops by hand (first sign-in: send what only this browser had). */
    queueOps: function (ops) {
      if (!ops.length) return;
      window.localStorage.setItem(OUTBOX_KEY, JSON.stringify(Empower.sync.coalesce(read(OUTBOX_KEY, []), ops)));
    },
    /* Drop the ops the cloud confirmed it saved. */
    settleOutbox: function (sent) {
      window.localStorage.setItem(OUTBOX_KEY, JSON.stringify(Empower.sync.settle(read(OUTBOX_KEY, []), sent)));
    },
    /* Every kind's current value: { profile, commitments, ... }. */
    snapshot: function () {
      var out = {};
      Object.keys(KEYS).forEach(function (k) { out[k] = read(KEYS[k], k === "profile" ? null : []); });
      return out;
    },
    /* Replace one kind with the cloud's copy. Not queued: it came from there. */
    replaceLocal: function (kind, value) {
      if (!KEYS[kind]) return;
      if (value === null) window.localStorage.removeItem(KEYS[kind]);
      else window.localStorage.setItem(KEYS[kind], JSON.stringify(value));
    },

    /* ---- Testing helper: wipe all saved data in this browser ----
       Signed in, this erases the cloud copy too (the deletes are queued). */
    resetAll: function () {
      Object.keys(KEYS).forEach(function (k) {
        queue(KEYS[k], read(KEYS[k], null), null);
        window.localStorage.removeItem(KEYS[k]);
      });
      window.localStorage.removeItem("empower.clockOffsetMs");
      Empower.log("store.reset", {});
    }
  };
})();
