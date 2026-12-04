/* Cloud sync: the rules in js/sync.js, the store's outbox, and js/cloud.js
   against a fake Supabase that keeps rows in memory, so two "devices" can
   be checked syncing through it without a network. */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");
const sync = require("../js/sync.js");

/* ---- js/sync.js ------------------------------------------------------------ */

test("diff saves new and changed items, deletes removed ones, ignores unchanged", () => {
  const a = { id: "c1", status: "committed" };
  const b = { id: "c2", status: "committed" };
  const ops = sync.diff("commitments", [a, b], [{ id: "c1", status: "attended" }, { id: "c3", status: "committed" }]);
  assert.deepEqual(ops, [
    { kind: "commitments", id: "c1", body: { id: "c1", status: "attended" } },
    { kind: "commitments", id: "c3", body: { id: "c3", status: "committed" } },
    { kind: "commitments", id: "c2", body: null }
  ]);
  assert.deepEqual(sync.diff("commitments", [a], [{ status: "committed", id: "c1" }]), []);
});

test("diff gives each kind the right row id", () => {
  assert.deepEqual(sync.diff("favorites", ["u1"], ["u1", "u2"]), [{ kind: "favorites", id: "u2", body: { personId: "u2" } }]);
  assert.equal(sync.diff("profile", null, { name: "Rick" })[0].id, "me");
  assert.deepEqual(sync.diff("profile", { name: "Rick" }, null), [{ kind: "profile", id: "me", body: null }]);
  assert.equal(sync.diff("passes", [], [{ sessionId: "g01@2026-12-03" }])[0].id, "g01@2026-12-03");
  assert.equal(sync.diff("answers", [], [{ questionId: "q4", choice: "a" }])[0].id, "q4");
});

test("coalesce keeps one op per row, the newest; settle keeps ops that changed in flight", () => {
  const box = sync.coalesce([{ kind: "messages", id: "m1", body: { t: 1 } }], [{ kind: "messages", id: "m1", body: { t: 2 } }]);
  assert.deepEqual(box, [{ kind: "messages", id: "m1", body: { t: 2 } }]);
  const sent = [{ kind: "messages", id: "m1", body: { t: 1 } }, { kind: "passes", id: "s", body: null }];
  const outbox = [{ kind: "messages", id: "m1", body: { t: 2 } }, { kind: "passes", id: "s", body: null }];
  assert.deepEqual(sync.settle(outbox, sent), [{ kind: "messages", id: "m1", body: { t: 2 } }]);
});

test("fromRows rebuilds every kind in the order rows came back", () => {
  const out = sync.fromRows([
    { kind: "profile", id: "me", body: { name: "Rick" } },
    { kind: "favorites", id: "u2", body: { personId: "u2" } },
    { kind: "messages", id: "m2", body: { id: "m2" } },
    { kind: "messages", id: "m1", body: { id: "m1" } },
    { kind: "somethingNew", id: "x", body: {} }
  ]);
  assert.deepEqual(out.profile, { name: "Rick" });
  assert.deepEqual(out.favorites, ["u2"]);
  assert.deepEqual(out.messages.map((m) => m.id), ["m2", "m1"]);
  assert.deepEqual(out.commitments, []);
  assert.equal("somethingNew" in out, false);
});

test("merge on first sign-in: cloud items first, then local-only; cloud profile wins", () => {
  assert.deepEqual(sync.merge("connections", [{ id: "k1", v: "cloud" }], [{ id: "k1", v: "local" }, { id: "k2" }]),
    [{ id: "k1", v: "cloud" }, { id: "k2" }]);
  assert.deepEqual(sync.merge("profile", { name: "Cloud" }, { name: "Local" }), { name: "Cloud" });
  assert.deepEqual(sync.merge("profile", null, { name: "Local" }), { name: "Local" });
});

test("same ignores key order, which the database doesn't keep", () => {
  assert.ok(sync.same({ b: 1, a: [{ y: 2, x: 1 }] }, { a: [{ x: 1, y: 2 }], b: 1 }));
  assert.ok(!sync.same({ a: 1 }, { a: 2 }));
});

function fakeJwt(claims) {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return enc({ alg: "none" }) + "." + enc(claims) + ".sig";
}

test("parseAuthHash reads a sign-in link, a failed link, or nothing", () => {
  const t = fakeJwt({ sub: "user-1", email: "ricky@example.com" });
  const s = sync.parseAuthHash("#access_token=" + t + "&refresh_token=r1&expires_in=3600&token_type=bearer&type=magiclink", 1000);
  assert.deepEqual(s, { accessToken: t, refreshToken: "r1", expiresAt: 3601000, userId: "user-1", email: "ricky@example.com" });
  assert.deepEqual(sync.parseAuthHash("#error=access_denied&error_description=Email+link+is+invalid+or+has+expired", 0),
    { error: "Email link is invalid or has expired" });
  assert.equal(sync.parseAuthHash("", 0), null);
  assert.equal(sync.parseAuthHash("#section-2", 0), null);
});

test("inFilter quotes ids so commas and quotes can't break the filter", () => {
  assert.equal(sync.inFilter(["g01@2026-12-03", 'a"b', "x,y"]), 'in.("g01@2026-12-03","a\\"b","x,y")');
});

/* ---- A fake Supabase ------------------------------------------------------------ */

function fakeSupabase() {
  const rows = [];
  const activity = [];
  let seq = 0;
  const calls = [];
  function respond(status, data) {
    const text = data === undefined ? "" : JSON.stringify(data);
    return Promise.resolve({ ok: status < 300, status, text: () => Promise.resolve(text), json: () => Promise.resolve(data || {}) });
  }
  function userOf(opts) {
    const auth = (opts.headers && opts.headers.Authorization) || "";
    const claims = sync.decodeJwt(auth.replace("Bearer ", ""));
    return claims && claims.sub;
  }
  function fetch(url, opts = {}) {
    const u = new URL(url);
    const method = opts.method || "GET";
    calls.push(method + " " + u.pathname);
    const user = userOf(opts);
    if (u.pathname === "/auth/v1/otp") return respond(200, {});
    if (u.pathname === "/rest/v1/activity_log") {
      JSON.parse(opts.body).forEach((r) => activity.push(r));
      return respond(201);
    }
    if (u.pathname !== "/rest/v1/records") return respond(404, { message: "not found" });
    if (!user) return respond(401, { message: "JWT required" });
    if (method === "POST") {
      JSON.parse(opts.body).forEach((r) => {
        assert.equal(r.user_id, user, "a device may only write its own rows");
        const found = rows.find((x) => x.user_id === user && x.kind === r.kind && x.id === r.id);
        if (found) found.body = JSON.parse(JSON.stringify(r.body));
        else rows.push({ user_id: user, kind: r.kind, id: r.id, body: JSON.parse(JSON.stringify(r.body)), seq: ++seq });
      });
      return respond(201);
    }
    if (method === "DELETE") {
      const kind = u.searchParams.get("kind").replace("eq.", "");
      const ids = [...u.searchParams.get("id").matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1].replace(/\\(.)/g, "$1"));
      for (let i = rows.length - 1; i >= 0; i--) {
        if (rows[i].user_id === user && rows[i].kind === kind && ids.includes(rows[i].id)) rows.splice(i, 1);
      }
      return respond(204);
    }
    const limit = Number(u.searchParams.get("limit"));
    const offset = Number(u.searchParams.get("offset"));
    const mine = rows.filter((r) => r.user_id === user).sort((a, b) => a.seq - b.seq)
      // jsonb doesn't keep key order: hand bodies back with keys reversed
      .map((r) => ({ kind: r.kind, id: r.id, body: Object.fromEntries(Object.entries(r.body).reverse()) }));
    return respond(200, mine.slice(offset, offset + limit));
  }
  return { fetch, rows, activity, calls };
}

/* A browser running store.js, sync.js and cloud.js with the project filled in. */
function device(server, hash) {
  const data = {};
  const reloads = [];
  const toasts = [];
  const ctx = {
    console: { info() {}, log() {}, error() {} },
    atob, URL, setTimeout, clearTimeout, Date, JSON, Promise,
    fetch: server.fetch,
    localStorage: {
      getItem: (k) => (k in data ? data[k] : null),
      setItem: (k, v) => { data[k] = String(v); },
      removeItem: (k) => { delete data[k]; }
    },
    location: { hash: hash || "", pathname: "/empower/index.html", search: "", href: "https://example.github.io/empower/index.html", reload: () => reloads.push(1) },
    history: { replaceState() { ctx.location.hash = ""; } },
    document: { body: { getAttribute: () => "" } },
    addEventListener() {}
  };
  ctx.window = ctx;
  ctx.Empower = { log() {}, ui: { toast: (t) => toasts.push(t) }, clock: { now: () => new Date("2026-12-01T12:00:00Z") } };
  ctx.Empower.SEED_GROUPS = [];
  vm.createContext(ctx);
  const cloudSrc = fs.readFileSync(path.join(ROOT, "js/cloud.js"), "utf8")
    .replace(/url: "[^"]*",/, 'url: "https://fake.supabase.co",')
    .replace(/anonKey: "[^"]*"/, 'anonKey: "anon-key"');
  ["js/store.js", "js/schedule.js", "js/logic.js", "js/sync.js"].forEach((f) =>
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), "utf8"), ctx));
  vm.runInContext(cloudSrc, ctx);
  return { store: ctx.Empower.store, cloud: ctx.Empower.cloud, data, reloads, toasts };
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function link(sub, email) {
  return "#access_token=" + fakeJwt({ sub, email }) + "&refresh_token=r&expires_in=3600&type=magiclink";
}

/* ---- store.js + cloud.js ------------------------------------------------------------ */

test("signed out, saves stay in this browser and nothing is queued", () => {
  const server = fakeSupabase();
  const d = device(server);
  d.store.addCommitment({ sessionId: "g01@2026-12-03", groupId: "g01" });
  assert.equal(d.store.getOutbox().length, 0);
  assert.deepEqual(server.calls, []);
});

test("cloud is off when no project is configured", () => {
  const ctx = { console, window: {}, localStorage: { getItem: () => null, setItem() {}, removeItem() {} } };
  ctx.window = ctx;
  ctx.Empower = { log() {} };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "js/store.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "js/sync.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "js/cloud.js"), "utf8").replace(/url: "[^"]*",/, 'url: "",'), ctx);
  assert.equal(ctx.Empower.cloud.enabled(), false);
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.Empower.cloud.status())), { enabled: false, signedIn: false, email: null, pending: 0, lastSync: null });
});

test("signing in on a device with data uploads it, then saves sync as they happen", async () => {
  const server = fakeSupabase();
  const before = device(server);
  before.store.saveProfile({ name: "Rick", interests: ["trivia"], freeSlots: ["thu-eve"] });
  const c = before.store.addCommitment({ sessionId: "g01@2026-12-03", groupId: "g01" });

  // Opening the emailed link on the same browser (same storage).
  const a = device(server, link("user-a", "rick@example.com"));
  Object.assign(a.data, before.data);
  await a.cloud.syncNow(true);
  assert.deepEqual(server.rows.map((r) => r.kind + ":" + r.id).sort(), ["commitments:" + c.id, "profile:me"]);

  a.store.updateCommitment(c.id, { status: "attended" });
  a.store.toggleFavorite("u042");
  await wait(350);      // the store asks cloud.js to send after 300 ms
  await a.cloud.send();
  assert.equal(server.rows.find((r) => r.id === c.id).body.status, "attended");
  assert.ok(server.rows.some((r) => r.kind === "favorites" && r.id === "u042"));
  assert.equal(a.store.getOutbox().length, 0);
});

test("a second device signing in gets the first device's data, and deletes travel too", async () => {
  const server = fakeSupabase();
  const a = device(server, link("user-a", "rick@example.com"));
  await wait(10);
  a.store.saveProfile({ name: "Rick", interests: ["trivia"], freeSlots: ["thu-eve"] });
  a.store.addMessage({ personId: "u042", from: "me", text: "See you Thursday?" });
  a.store.addPass({ sessionId: "g05@2026-12-02", groupId: "g05" });
  await a.cloud.send();

  const b = device(server, link("user-a", "rick@example.com"));
  b.store.toggleFavorite("u007");          // made on B before its first sync finished
  await b.cloud.syncNow(true);
  assert.equal(b.store.getProfile().name, "Rick");
  assert.equal(b.store.getMessages("u042")[0].text, "See you Thursday?");
  assert.deepEqual(b.store.getFavorites(), ["u007"]);
  assert.ok(server.rows.some((r) => r.kind === "favorites" && r.id === "u007"), "B's own item went up");

  b.store.removePass("g05@2026-12-02");
  await b.cloud.send();
  const changed = await a.cloud.syncNow(false);
  assert.equal(changed, true);
  assert.deepEqual(a.store.getPasses(), []);
  assert.deepEqual(a.store.getFavorites(), ["u007"]);

  // Nothing new: a second sync changes nothing, so the page doesn't reload again.
  assert.equal(await a.cloud.syncNow(false), false);
});

test("users never see each other's rows", async () => {
  const server = fakeSupabase();
  const a = device(server, link("user-a", "a@example.com"));
  a.store.saveProfile({ name: "A", interests: [], freeSlots: [] });
  await a.cloud.send();
  const b = device(server, link("user-b", "b@example.com"));
  await b.cloud.syncNow(true);
  assert.equal(b.store.getProfile(), null);
});

test("Erase my data while signed in erases the cloud copy too", async () => {
  const server = fakeSupabase();
  const a = device(server, link("user-a", "a@example.com"));
  a.store.saveProfile({ name: "A", interests: [], freeSlots: [] });
  a.store.addConnection({ personId: "u001", groupId: "g01" });
  await a.cloud.send();
  a.store.resetAll();
  await a.cloud.send();
  assert.deepEqual(server.rows, []);
});

test("offline: changes wait in the outbox and go when the network is back", async () => {
  const server = fakeSupabase();
  const a = device(server, link("user-a", "a@example.com"));
  await wait(10);
  const realFetch = server.fetch;
  a.store.addMeetup({ personId: "u010", at: "2026-12-05T18:00:00Z" });
  // Network down
  const ctxFetch = (url, opts) => Promise.reject(new Error("offline"));
  const offline = device({ fetch: ctxFetch }, "");
  Object.assign(offline.data, a.data);
  await assert.rejects(offline.cloud.send());
  assert.equal(offline.store.getOutbox().length, 1);
  // Back online, same browser storage
  const online = device({ fetch: realFetch }, "");
  Object.assign(online.data, offline.data);
  await online.cloud.send();
  assert.equal(online.store.getOutbox().length, 0);
  assert.ok(server.rows.some((r) => r.kind === "meetups"));
});

test("the emailed link is checked, saved and removed from the address bar", async () => {
  const server = fakeSupabase();
  const a = device(server, link("user-a", "rick@example.com"));
  await wait(20);
  assert.equal(a.cloud.status().signedIn, true);
  assert.equal(a.cloud.status().email, "rick@example.com");
  assert.ok(a.toasts.some((t) => /Signed in/.test(t)));
  const bad = device(server, "#error=access_denied&error_description=Email+link+is+invalid+or+has+expired");
  assert.equal(bad.cloud.status().signedIn, false);
  assert.ok(bad.toasts.some((t) => /didn't work/.test(t)));
});

test("the app is connected to a project with a public (anon) key, never the service_role key", () => {
  const src = fs.readFileSync(path.join(ROOT, "js/cloud.js"), "utf8");
  const url = src.match(/url: "([^"]*)"/)[1];
  const key = src.match(/anonKey: "([^"]*)"/)[1];
  assert.match(url, /^https:\/\/[a-z0-9]+\.supabase\.co$/);
  const claims = sync.decodeJwt(key);
  assert.equal(claims.role, "anon", "only the anon key may be in the app");
  assert.equal(url, "https://" + claims.ref + ".supabase.co", "key and URL are the same project");
  assert.doesNotMatch(src, /service_role"\s*[,}]|sb_secret_/);
});

test("supabase/seed.sql matches data/groups.js and data/population.js", () => {
  const { build } = require("../scripts/export_seed_sql.js");
  assert.equal(fs.readFileSync(path.join(ROOT, "supabase/seed.sql"), "utf8"), build(),
    "seed.sql is out of date: run node scripts/export_seed_sql.js");
});
