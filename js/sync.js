/* ==========================================================================
   sync.js: the rules for keeping this browser and the cloud database in step

   Pure functions only (no network, no storage, no clock), so every rule has
   a test in tests/cloud.test.js. js/store.js uses them to turn a save into
   a list of changes ("ops"), and js/cloud.js uses them to send those changes
   to Supabase and to read the data back.

   Each saved item is one row in the `records` table: { kind, id, body }.
     kind  the store key: "profile", "commitments", "messages", ...
     id    the item's id ("me" for the profile; the person id for a
           favourite; the session id for a pass; the question id for an answer)
     body  the item itself, exactly as the app saved it
   An op is { kind, id, body } to save a row, or { kind, id, body: null }
   to delete one.
   ========================================================================== */

var Empower = typeof window !== "undefined" ? (window.Empower = window.Empower || {}) : {};

Empower.sync = (function () {
  var KINDS = ["profile", "answers", "passes", "threadPosts", "meetups", "commitments",
    "reflections", "connections", "favorites", "messages", "hostedEvents"];

  /* JSON with keys in a fixed order. The database stores objects with its own
     key order, so plain JSON.stringify would call equal items different. */
  function canonical(value) {
    if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
    if (value && typeof value === "object") {
      return "{" + Object.keys(value).sort().filter(function (k) { return value[k] !== undefined; })
        .map(function (k) { return JSON.stringify(k) + ":" + canonical(value[k]); }).join(",") + "}";
    }
    return JSON.stringify(value === undefined ? null : value);
  }

  function same(a, b) { return canonical(a) === canonical(b); }

  /* The row id of one saved item. */
  function idOf(kind, item) {
    if (kind === "profile") return "me";
    if (kind === "favorites") return String(item);
    if (kind === "passes") return item.sessionId;
    if (kind === "answers") return item.questionId;
    return item.id;
  }

  /* The row body of one saved item (favourites are bare ids, so wrap them). */
  function bodyOf(kind, item) {
    return kind === "favorites" ? { personId: item } : item;
  }

  /* A saved value as a list of items: the profile is one item or none. */
  function asList(kind, value) {
    if (kind === "profile") return value ? [value] : [];
    return Array.isArray(value) ? value : [];
  }

  /* The ops that turn oldValue into newValue: save what is new or changed,
     delete what is gone. Unchanged items produce no op. */
  function diff(kind, oldValue, newValue) {
    var before = {};
    asList(kind, oldValue).forEach(function (item) { before[idOf(kind, item)] = canonical(bodyOf(kind, item)); });
    var ops = [];
    var kept = {};
    asList(kind, newValue).forEach(function (item) {
      var id = idOf(kind, item);
      var body = bodyOf(kind, item);
      kept[id] = true;
      if (before[id] !== canonical(body)) ops.push({ kind: kind, id: id, body: body });
    });
    Object.keys(before).forEach(function (id) {
      if (!kept[id]) ops.push({ kind: kind, id: id, body: null });
    });
    return ops;
  }

  /* Add ops to the outbox. A newer op for the same row replaces the older one,
     so the outbox never sends a row twice. */
  function coalesce(outbox, ops) {
    var list = (outbox || []).slice();
    ops.forEach(function (op) {
      list = list.filter(function (o) { return !(o.kind === op.kind && o.id === op.id); });
      list.push(op);
    });
    return list;
  }

  /* After a send: drop exactly the ops that were sent. An op that changed
     while the send was in flight stays, so it goes next time. */
  function settle(outbox, sent) {
    var gone = {};
    function key(op) { return canonical([op.kind, op.id, op.body]); }
    sent.forEach(function (op) { gone[key(op)] = true; });
    return (outbox || []).filter(function (op) { return !gone[key(op)]; });
  }

  /* Rows from the database (already in the order they were made) back into
     the value the store keeps for each kind. Unknown kinds are ignored. */
  function fromRows(rows) {
    var out = {};
    KINDS.forEach(function (k) { out[k] = k === "profile" ? null : []; });
    (rows || []).forEach(function (row) {
      if (!(row.kind in out)) return;
      if (row.kind === "profile") out.profile = row.body;
      else if (row.kind === "favorites") out.favorites.push(row.body.personId);
      else out[row.kind].push(row.body);
    });
    return out;
  }

  /* First sign-in on a device: keep everything. The cloud's version of an
     item wins; items only this browser has are added after them. */
  function merge(kind, cloudValue, localValue) {
    if (kind === "profile") return cloudValue || localValue || null;
    var cloud = asList(kind, cloudValue);
    var have = {};
    cloud.forEach(function (item) { have[idOf(kind, item)] = true; });
    return cloud.concat(asList(kind, localValue).filter(function (item) { return !have[idOf(kind, item)]; }));
  }

  /* Read the session Supabase puts in the link's #hash after a sign-in link
     is opened. Returns null when the hash is not a sign-in. nowMs is the
     real time in milliseconds (not the demo clock). */
  function parseAuthHash(hash, nowMs) {
    var params = {};
    String(hash || "").replace(/^#/, "").split("&").forEach(function (pair) {
      var i = pair.indexOf("=");
      if (i > 0) params[decodeURIComponent(pair.slice(0, i))] = decodeURIComponent(pair.slice(i + 1).replace(/\+/g, " "));
    });
    if (params.error_description || params.error) return { error: params.error_description || params.error };
    if (!params.access_token || !params.refresh_token) return null;
    var claims = decodeJwt(params.access_token) || {};
    var expiresAt = params.expires_at ? Number(params.expires_at) * 1000 : nowMs + Number(params.expires_in || 3600) * 1000;
    return { accessToken: params.access_token, refreshToken: params.refresh_token, expiresAt: expiresAt,
      userId: claims.sub || null, email: claims.email || null };
  }

  /* The claims inside a JWT (its middle part), or null if it isn't one. */
  function decodeJwt(token) {
    try {
      var part = String(token).split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
      while (part.length % 4) part += "=";
      var text = decodeURIComponent(atob(part).split("").map(function (c) {
        return "%" + ("00" + c.charCodeAt(0).toString(16)).slice(-2);
      }).join(""));
      return JSON.parse(text);
    } catch (err) {
      return null;
    }
  }

  /* A PostgREST "id is one of these" filter: in.("a","b"). */
  function inFilter(ids) {
    return "in.(" + ids.map(function (id) { return '"' + String(id).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"'; }).join(",") + ")";
  }

  return { KINDS: KINDS, canonical: canonical, same: same, idOf: idOf, diff: diff, coalesce: coalesce,
    settle: settle, fromRows: fromRows, merge: merge, parseAuthHash: parseAuthHash, decodeJwt: decodeJwt,
    inFilter: inFilter };
})();

if (typeof module !== "undefined") { module.exports = Empower.sync; }
