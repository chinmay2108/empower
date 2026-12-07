/* Caller-scoped PostgREST access. Never holds a server key. Ownership is
   checked on every returned row before any data leaves this guard. */
var Empower = typeof window !== "undefined" ? (window.Empower = window.Empower || {}) : {};

Empower.novaGuard = (function () {
  var PAGE = 1000;
  var MAX_PAGES = 10;

  function readError(what, status) {
    var e = new Error(what + " could not be read or written");
    e.what = what;
    e.status = status;
    return e;
  }

  function scoped(cfg, deps, userId) {
    if (typeof userId !== "string" || !userId) throw new Error("A verified user id is required");
    var caller = { Authorization: cfg.caller.Authorization, apikey: cfg.caller.apikey };

    function queryFor(table, query) {
      if (!/^[a-z_]+$/.test(table)) throw new Error("Invalid table");
      var q = new URLSearchParams(query || "");
      for (var pair of q) {
        if (/user_id/i.test(pair[0]) || /user_id/i.test(pair[1])) throw new Error("The guard owns user_id");
      }
      q.set("user_id", "eq." + userId);
      var select = q.get("select");
      q.set("select", "user_id," + (select || "*"));
      return q;
    }

    async function request(table, op, query, body) {
      var headers = Object.assign({}, caller);
      if (op !== "read") {
        headers["Content-Type"] = "application/json";
        headers.Prefer = "return=representation";
      }
      var res;
      try {
        res = await deps.fetch(cfg.url + "/rest/v1/" + table + "?" + query.toString(), {
          method: op === "read" ? "GET" : op === "insert" ? "POST" : "PATCH",
          headers: headers,
          ...(op === "read" ? {} : { body: JSON.stringify(body) })
        });
      } catch (e) { throw readError(table, null); }
      if (!res.ok) throw readError(table, res.status);
      var rows = await res.json().catch(function () { return null; });
      if (!Array.isArray(rows)) throw readError(table, res.status);
      var foreign = rows.filter(function (row) { return !row || row.user_id !== userId; }).length;
      if (foreign) {
        deps.log("nova.isolation_breach", { table: table, op: op, foreign: foreign });
        var e = new Error("Nova stopped to protect your data.");
        e.name = "IsolationError";
        throw e;
      }
      return rows;
    }

    async function read(table, query) {
      var q = queryFor(table, query);
      var limit = q.has("limit") ? Number(q.get("limit")) : Infinity;
      var offset = Number(q.get("offset") || 0);
      if (!(limit >= 0) || !Number.isInteger(offset) || offset < 0) throw new Error("Invalid pagination");
      var rows = [];
      for (var page = 0; page < MAX_PAGES && rows.length < limit; page++) {
        var size = Math.min(PAGE, limit - rows.length);
        q.set("limit", String(size));
        q.set("offset", String(offset + rows.length));
        var list = await request(table, "read", q);
        rows.push.apply(rows, list);
        if (list.length < size || rows.length >= limit) return rows;
      }
      if (rows.length >= limit) return rows;
      throw readError(table, "more than " + PAGE * MAX_PAGES + " rows");
    }

    async function insert(table, rows) {
      var q = queryFor(table, "");
      var list = Array.isArray(rows) ? rows : [rows];
      return request(table, "insert", q, list.map(function (row) { return Object.assign({}, row, { user_id: userId }); }));
    }

    async function update(table, filterQuery, patch) {
      return request(table, "update", queryFor(table, filterQuery), Object.assign({}, patch, { user_id: userId }));
    }

    return Object.defineProperty({ read: read, insert: insert, update: update }, "userId", { value: userId, enumerable: true });
  }

  return { scoped: scoped };
})();

if (typeof module !== "undefined") { module.exports = Empower.novaGuard; }
