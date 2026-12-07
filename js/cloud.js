/* ==========================================================================
   cloud.js: sign-in and sync with the Supabase database

   Off until CONFIG below is filled in. Off, the app works exactly as before:
   everything stays in this browser.

   On:
   - Me > Account sends a sign-in link by email. Opening the link comes back
     to the app with the session in the URL #hash; init() saves it.
   - Every save is queued by js/store.js. send() pushes the queue to the
     `records` table; pull() reads it back so another device sees the same
     data. If the cloud's copy differs from this browser's, the page reloads
     once to show it.
   - Every Empower.log(...) event is also written to `activity_log`.
   Rules for what to send and how to merge live in js/sync.js (tested).
   Setup and the harness API: docs/backend.md.
   ========================================================================== */

window.Empower = window.Empower || {};

Empower.cloud = (function () {
  /* Supabase > Project Settings > API. The anon key is meant to be public:
     row-level security (supabase/schema.sql) is what protects the data.
     NEVER put the service_role key here. */
  var CONFIG = {
    url: "https://hacfsxaobktuzmfqaulm.supabase.co",
    anonKey: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImhhY2ZzeGFvYmt0dXptZnFhdWxtIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY0MDkyOTIsImV4cCI6MjExMTk4NTI5Mn0.XBMUO6X1a1LwEl3F_TvVMYER_sBI7KXBkgB9Bo2ok1w"
  };

  var store = Empower.store;
  var sync = Empower.sync;
  var PAGE = 1000;               // Supabase returns at most 1000 rows per request
  var sending = null;
  var kickTimer = null;
  var logQueue = [];
  var logTimer = null;
  var lastSync = null;

  function enabled() { return !!(CONFIG.url && CONFIG.anonKey); }
  function session() { return enabled() ? store.getSession() : null; }

  /* Real time for tokens and logs, not the demo clock. */
  function realNow() { return Date.now(); }

  /* ---- Auth ---------------------------------------------------------------- */

  function authFetch(path, body) {
    return fetch(CONFIG.url + path, {
      method: "POST",
      headers: { apikey: CONFIG.anonKey, Authorization: "Bearer " + CONFIG.anonKey, "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) throw new Error(data.msg || data.error_description || data.message || ("HTTP " + res.status));
        return data;
      });
    });
  }

  /* Email a sign-in link that comes back to the app's home page. */
  function signIn(email) {
    var back = new URL((document.body.getAttribute("data-root") || "") + "index.html", window.location.href).href;
    return authFetch("/auth/v1/otp?redirect_to=" + encodeURIComponent(back), { email: email, create_user: true })
      .then(function () { Empower.log("cloud.link_sent", {}); });
  }

  /* Sign in to a demo account with no email (supabase/functions/demo-session):
     forget this browser's session, unsent changes and data first, so nothing
     from before reaches the demo account, then pull the account's data down.
     Resolves when the data is here; the caller reloads or navigates. */
  /* The demo accounts' keys, in button order. The server's allowlist is
     supabase/functions/demo-session/accounts.js; tests/demo-session.test.js
     fails if these two lists ever differ. */
  var DEMO_PERSONAS = ["maya", "rick", "priya", "sam"];

  function demoSignIn(persona) {
    if (!enabled()) return Promise.reject(new Error("Demo sign-in needs the cloud, which is off in this build."));
    return window.fetch(CONFIG.url + "/functions/v1/demo-session", {
      method: "POST",
      headers: { apikey: CONFIG.anonKey, Authorization: "Bearer " + CONFIG.anonKey, "Content-Type": "application/json" },
      body: JSON.stringify({ persona: persona })
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok || !data.access_token) throw new Error((data.message || "Demo sign-in failed (HTTP " + res.status + ").") + (data.next_step ? " " + data.next_step : ""));
        return data;
      });
    }).then(function (data) {
      var link = sync.parseAuthHash("#access_token=" + encodeURIComponent(data.access_token) + "&refresh_token=" + encodeURIComponent(data.refresh_token) +
        (data.expires_at ? "&expires_at=" + data.expires_at : "&expires_in=" + (data.expires_in || 3600)), realNow());
      store.clearSession();   // signed out first, so resetAll queues nothing for the demo account
      store.resetAll();
      store.saveSession(link);
      Empower.log("cloud.demo_signed_in", { persona: persona });
      return syncNow(true);
    });
  }

  function refresh() {
    var s = store.getSession();
    return authFetch("/auth/v1/token?grant_type=refresh_token", { refresh_token: s.refreshToken })
      .then(function (data) {
        var next = Object.assign({}, s, {
          accessToken: data.access_token,
          refreshToken: data.refresh_token,
          expiresAt: data.expires_at ? data.expires_at * 1000 : realNow() + (data.expires_in || 3600) * 1000
        });
        store.saveSession(next);
        return next.accessToken;
      })
      .catch(function (err) {
        // The session can't be renewed (revoked, or the user was deleted).
        Empower.log("cloud.session_lost", { error: String(err) });
        store.clearSession();
        throw err;
      });
  }

  function token() {
    var s = session();
    if (!s) return Promise.reject(new Error("signed out"));
    if (s.expiresAt - 60000 > realNow()) return Promise.resolve(s.accessToken);
    return refresh();
  }

  function signOut() {
    var s = session();
    if (s) {
      fetch(CONFIG.url + "/auth/v1/logout", { method: "POST",
        headers: { apikey: CONFIG.anonKey, Authorization: "Bearer " + s.accessToken } }).catch(function () {});
    }
    flushLog();
    store.clearSession();
    Empower.log("cloud.signed_out", {});
  }

  /* ---- The database API ------------------------------------------------------ */

  function api(method, path, body, prefer, retried) {
    return token().then(function (t) {
      var headers = { apikey: CONFIG.anonKey, Authorization: "Bearer " + t, "Content-Type": "application/json" };
      if (prefer) headers.Prefer = prefer;
      return fetch(CONFIG.url + "/rest/v1/" + path, { method: method, headers: headers,
        body: body === undefined ? undefined : JSON.stringify(body) });
    }).then(function (res) {
      if (res.status === 401 && !retried) return refresh().then(function () { return api(method, path, body, prefer, true); });
      return res.text().then(function (text) {
        if (!res.ok) throw new Error("HTTP " + res.status + " " + text.slice(0, 200));
        return text ? JSON.parse(text) : null;
      });
    });
  }

  /* Send the outbox: one request for all saves, one per kind for deletes. */
  function send() {
    if (!session()) return Promise.resolve();
    if (sending) return sending;
    var ops = store.getOutbox();
    if (!ops.length) return Promise.resolve();
    var userId = session().userId;
    var stamp = new Date(realNow()).toISOString();
    var saves = ops.filter(function (op) { return op.body !== null; }).map(function (op) {
      return { user_id: userId, kind: op.kind, id: op.id, body: op.body, updated_at: stamp };
    });
    var deletes = {};
    ops.filter(function (op) { return op.body === null; }).forEach(function (op) {
      (deletes[op.kind] = deletes[op.kind] || []).push(op.id);
    });
    var steps = [];
    if (saves.length) steps.push(api("POST", "records?on_conflict=user_id,kind,id", saves, "resolution=merge-duplicates,return=minimal"));
    Object.keys(deletes).forEach(function (kind) {
      steps.push(api("DELETE", "records?kind=eq." + encodeURIComponent(kind) + "&id=" + encodeURIComponent(sync.inFilter(deletes[kind])), undefined, "return=minimal"));
    });
    sending = Promise.all(steps).then(function () {
      store.settleOutbox(ops);
      Empower.log("cloud.sent", { saves: saves.length, deletes: ops.length - saves.length });
      sending = null;
      if (store.getOutbox().length) kick();   // saved while this send was in flight
    }, function (err) {
      sending = null;
      throw err;
    });
    return sending;
  }

  /* Read every row this user has, in the order they were made. */
  function pull() {
    var rows = [];
    function page(offset) {
      return api("GET", "records?select=kind,id,body&order=seq.asc&limit=" + PAGE + "&offset=" + offset).then(function (batch) {
        rows = rows.concat(batch || []);
        return batch && batch.length === PAGE ? page(offset + PAGE) : sync.fromRows(rows);
      });
    }
    return page(0);
  }

  /* Send, then read back. first: this device just signed in, so keep what
     it has and add the cloud's data (sync.merge); otherwise the cloud's copy
     wins. Resolves true if this browser's data changed. */
  function syncNow(first) {
    if (!session()) return Promise.resolve(false);
    return send().then(function () {
      if (store.getOutbox().length) return false;      // something was saved meanwhile: next time
      return pull().then(function (cloud) {
        if (store.getOutbox().length) return false;
        var local = store.snapshot();
        var changed = false;
        sync.KINDS.forEach(function (kind) {
          var next = first ? sync.merge(kind, cloud[kind], local[kind]) : cloud[kind];
          if (first) store.queueOps(sync.diff(kind, cloud[kind], next));
          if (!sync.same(next, local[kind])) { store.replaceLocal(kind, next); changed = true; }
        });
        lastSync = realNow();
        Empower.log("cloud.synced", { first: !!first, changed: changed });
        return first ? send().then(function () { return changed; }) : changed;
      });
    });
  }

  /* Called by the store after a save: send soon, in one batch. */
  function kick() {
    if (!session()) return;
    clearTimeout(kickTimer);
    kickTimer = setTimeout(function () { send().catch(function (err) { Empower.log("cloud.send_failed", { error: String(err) }); }); }, 300);
  }

  /* ---- Nova: the agent's reply, streamed from the nova function ---------------- */

  /* POST { text, history } to supabase/functions/nova/ as the signed-in user and
     read its server-sent events as they arrive (the wire is toSse in
     js/nova-reply.js). onEvent({ type, data }) gets thinking, text and card
     events, then one done or one error { message, next_step }. It is never
     called inside novaStream itself. Every failure is that one error event:
     the session can't be used, the network, an answer other than 2xx (with its
     own { message, next_step } when it has one; a 401 is "Sign in again"), an
     event that can't be read, or a stream that ends without done. Returns
     { abort }: it cancels the request, and nothing is called after it. */
  function novaStream(request, onEvent) {
    var EVENTS = ["thinking", "text", "card", "done", "error"];
    var SIGN_IN_AGAIN = "Your session has ended. Sign in again from Me > Account, then ask Nova again.";
    var controller = new AbortController();
    var over = false;          // aborted, or the done or error event has been passed on
    var stage = "session";     // session, then request, then reply: names what failed

    function emit(type, data) {
      if (over) return;
      if (type === "done" || type === "error") over = true;
      onEvent({ type: type, data: data });
    }
    function fail(message, nextStep, details) {
      if (over) return;
      Empower.log("cloud.nova_failed", details);
      emit("error", { message: message, next_step: nextStep });
    }

    /* One event: "event: <type>" and "data: <json>" lines. */
    function readEvent(block) {
      var type = "";
      var data = [];
      block.split("\n").forEach(function (line) {
        var field = /^(event|data): ?(.*)$/.exec(line);
        if (field && field[1] === "event") type = field[2];
        else if (field) data.push(field[2]);
      });
      var parsed;
      try { parsed = JSON.parse(data.join("\n")); } catch (err) { parsed = null; }
      if (!parsed || typeof parsed !== "object" || EVENTS.indexOf(type) === -1) {
        fail("Nova's reply couldn't be read.", "Ask again. If it keeps happening, check the nova function's logs.", { stage: "reply", unreadable: true });
        return;
      }
      emit(type, parsed);
    }

    /* Events end in a blank line; a read can stop anywhere, even inside a character. */
    function readStream(res) {
      var reader = res.body.getReader();
      var decoder = new TextDecoder();
      var buffer = "";
      function next() {
        return reader.read().then(function (chunk) {
          buffer += chunk.done ? decoder.decode() : decoder.decode(chunk.value, { stream: true });
          var blocks = buffer.split("\n\n");
          buffer = blocks.pop();
          blocks.forEach(readEvent);
          if (over) return reader.cancel();
          if (!chunk.done) return next();
          fail("Nova's reply stopped before it finished.", "Ask again.", { stage: "reply", ended: "without done" });
        });
      }
      return next();
    }

    token().then(function (t) {
      if (over) return null;
      stage = "request";
      return fetch(CONFIG.url + "/functions/v1/nova", { method: "POST", signal: controller.signal,
        headers: { apikey: CONFIG.anonKey, Authorization: "Bearer " + t, "Content-Type": "application/json" },
        body: JSON.stringify({ text: request.text, history: request.history }) });
    }).then(function (res) {
      if (!res || over) return null;
      stage = "reply";
      if (res.ok) return readStream(res);
      return res.json().catch(function () { return {}; }).then(function (body) {
        var said = body || {};
        if (res.status === 401) fail("Sign in again", said.next_step || SIGN_IN_AGAIN, { status: 401 });
        else fail(said.message || "Nova couldn't answer just now (HTTP " + res.status + ").", said.next_step || "Try again in a minute.", { status: res.status });
      });
    }).catch(function () {
      if (stage === "session") fail("Sign in again", SIGN_IN_AGAIN, { stage: stage });
      else if (stage === "request") fail("Nova couldn't be reached.", "Check your connection, then ask again.", { stage: stage });
      else fail("Nova's reply stopped before it finished.", "Ask again.", { stage: stage });
    });

    return { abort: function () { over = true; controller.abort(); } };
  }

  /* One photo per hosted event. Reuse token() so expired sessions refresh just
     as they do for Nova. Failures resolve as data; the page keeps its art. */
  function hostedImage(event) {
    function fail(status, message, nextStep) {
      Empower.log("cloud.hosted_image", { ok: false, status: status });
      return { error: { message: message, next_step: nextStep } };
    }
    if (!session()) return Promise.resolve(fail(401, "Sign in again", "Sign in from Me > Account, then reopen your event."));
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      return Promise.resolve(fail(null, "You are offline.", "Reconnect, then reopen your event."));
    }
    return token().then(function (t) {
      return fetch(CONFIG.url + "/functions/v1/hosted-image", { method: "POST",
        headers: { apikey: CONFIG.anonKey, Authorization: "Bearer " + t, "Content-Type": "application/json" },
        body: JSON.stringify({ eventId: event.id, title: event.title, about: event.about || "", interest: event.interest || "" }) });
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (body) {
        if (res.ok && body && typeof body.url === "string" && body.url) {
          Empower.log("cloud.hosted_image", { ok: true });
          return { url: body.url };
        }
        return fail(res.status, body && typeof body.message === "string" ? body.message : "Your event image could not be made.",
          body && typeof body.next_step === "string" ? body.next_step : "Reopen your event later to try again.");
      });
    }).catch(function () {
      return fail(null, "Your event image could not be reached.", "Check your connection and sign-in, then reopen your event.");
    });
  }

  /* ---- Activity log ------------------------------------------------------------ */

  function flushLog(keepalive) {
    clearTimeout(logTimer);
    var s = session();
    if (!s || !logQueue.length || s.expiresAt <= realNow()) { logQueue = []; return; }
    var rows = logQueue.map(function (e) { return { user_id: s.userId, actor: "app", event: e.event, details: e.details, at: e.at }; });
    logQueue = [];
    fetch(CONFIG.url + "/rest/v1/activity_log", { method: "POST", keepalive: !!keepalive,
      headers: { apikey: CONFIG.anonKey, Authorization: "Bearer " + s.accessToken, "Content-Type": "application/json", Prefer: "return=minimal" },
      body: JSON.stringify(rows) }).catch(function () {});
  }

  function wrapLog() {
    var base = Empower.log;
    Empower.log = function (eventName, details) {
      base(eventName, details);
      if (!session() || /^cloud\./.test(eventName)) return;
      logQueue.push({ event: eventName, details: details || {}, at: new Date(realNow()).toISOString() });
      clearTimeout(logTimer);
      logTimer = setTimeout(flushLog, 2000);
    };
  }

  /* ---- Start-up ------------------------------------------------------------------ */

  function init() {
    if (!enabled() || typeof window.fetch !== "function") return;
    wrapLog();
    window.addEventListener("pagehide", function () { flushLog(true); });

    var link = sync.parseAuthHash(window.location.hash, realNow());
    if (link) history.replaceState(null, "", window.location.pathname + window.location.search);
    if (link && link.error) {
      Empower.log("cloud.link_failed", { error: link.error });
      if (Empower.ui && Empower.ui.toast) Empower.ui.toast("That sign-in link didn't work. Send a new one from Me.");
      return;
    }
    if (link) {
      store.saveSession(link);
      Empower.log("cloud.signed_in", {});
      syncNow(true).then(function (changed) {
        if (Empower.ui && Empower.ui.toast) Empower.ui.toast("Signed in. Your data now syncs.");
        if (changed) setTimeout(function () { window.location.reload(); }, 900);
      }).catch(function (err) { Empower.log("cloud.sync_failed", { error: String(err) }); });
      return;
    }
    if (session()) {
      syncNow(false).then(function (changed) {
        if (changed) window.location.reload();
      }).catch(function (err) { Empower.log("cloud.sync_failed", { error: String(err) }); });
    }
  }

  /* For the Me page. */
  function status() {
    var s = session();
    return { enabled: enabled(), signedIn: !!s, email: s ? s.email : null,
      pending: s ? store.getOutbox().length : 0, lastSync: lastSync };
  }

  return { enabled: enabled, init: init, signIn: signIn, demoSignIn: demoSignIn, demoPersonas: DEMO_PERSONAS, signOut: signOut, syncNow: syncNow,
    send: send, kick: kick, status: status, novaStream: novaStream, hostedImage: hostedImage,
    hostedImagePrefix: CONFIG.url ? CONFIG.url.replace(/\/+$/, "") + "/storage/v1/object/public/hosted-images/" : "" };
})();

Empower.cloud.init();
