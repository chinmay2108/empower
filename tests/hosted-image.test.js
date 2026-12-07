/* Hosted images: real handler and client, stubbed auth/provider/Storage only.
   No network or credentials. UI helpers run in a small browser context. */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ROOT = path.resolve(__dirname, "..");
const SB = "https://images-test.supabase.co";
const PREFIX = SB + "/storage/v1/object/public/hosted-images/";
const USER = "00000000-0000-4000-8000-000000000123";
const EVENT = { eventId: "h_games-1", title: 'Games "night"', about: "Board games with neighbors", interest: "games" };
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
const ENV = { SUPABASE_URL: SB, OPENROUTER_API_KEY: "test-provider-" + "credential" };
const json = (status, body) => new Response(JSON.stringify(body), { status });
const handler = () => require("../supabase/functions/hosted-image/handler.js");

async function call(opts = {}) {
  const calls = [], logs = [];
  const request = new Request(SB + "/functions/v1/hosted-image", {
    method: opts.method || "POST",
    headers: { authorization: "Bearer test-session", apikey: "test-anon", "content-type": "application/json", ...opts.headers },
    ...((opts.method && opts.method !== "POST") ? {} : { body: opts.raw === undefined ? JSON.stringify(opts.body || EVENT) : opts.raw })
  });
  const res = await handler().handle(request, {
    env: opts.env || ENV,
    log: (name, details) => logs.push({ name, details }),
    fetch: async (url, init) => {
      calls.push({ url, ...init });
      if (url === SB + "/auth/v1/user") return opts.auth ? opts.auth() : json(200, { id: USER });
      if (url === "https://openrouter.ai/api/v1/chat/completions") {
        return opts.provider ? opts.provider(init) : json(200, { choices: [{ message: { images: [{ image_url: { url: "data:image/png;base64," + PNG } }] } }] });
      }
      if (url.startsWith(SB + "/storage/v1/object/hosted-images/")) return opts.storage ? opts.storage() : json(200, {});
      throw new Error("Unexpected fetch");
    }
  });
  return { res, body: res.status === 204 ? null : await res.json(), calls, logs };
}
function problem(result, status) {
  assert.equal(result.res.status, status);
  assert.deepEqual(Object.keys(result.body).sort(), ["message", "next_step"]);
  assert.ok(result.body.message && result.body.next_step);
  assert.equal(result.res.headers.get("access-control-allow-origin"), "*");
}

test("hosted image: no token or refused token returns 401", async () => {
  const missing = await call({ headers: { authorization: "" } });
  problem(missing, 401);
  assert.equal(missing.calls.length, 0);
  const refused = await call({ auth: () => json(401, { message: "private auth text" }) });
  problem(refused, 401);
  assert.equal(refused.calls.length, 1);
  assert.doesNotMatch(JSON.stringify(refused.body), /private auth text/);
});

test("hosted image: bad event ids cannot become Storage paths", async () => {
  for (const eventId of ["", "../someone/else", "a/b", "x".repeat(65)]) {
    const result = await call({ body: { ...EVENT, eventId } });
    problem(result, 400);
    assert.equal(result.calls.length, 1);
  }
});

test("hosted image: verifies identity, generates bytes, uploads only under verified user id", async () => {
  const result = await call({ body: { ...EVENT, userId: "victim", id: "victim" } });
  assert.equal(result.res.status, 200);
  assert.deepEqual(result.body, { url: PREFIX + USER + "/h_games-1.png" });
  assert.equal(result.calls.length, 3);
  const [auth, provider, upload] = result.calls;
  assert.equal(auth.method, "GET");
  assert.equal(auth.headers.Authorization, "Bearer test-session");
  assert.equal(auth.headers.apikey, "test-anon");
  const sent = JSON.parse(provider.body);
  assert.equal(sent.model, "google/gemini-3.1-flash-image");
  assert.deepEqual(sent.modalities, ["image", "text"]);
  const prompt = sent.messages.map((m) => m.content).join("\n");
  for (const text of [JSON.stringify(EVENT.title), JSON.stringify(EVENT.about), JSON.stringify(EVENT.interest),
    "New York", "no text", "no logos", "no recognizable faces"]) assert.ok(prompt.includes(text), text);
  assert.ok(provider.signal instanceof AbortSignal);
  assert.equal(upload.url, SB + "/storage/v1/object/hosted-images/" + USER + "/h_games-1.png");
  assert.equal(upload.method, "POST");
  assert.equal(upload.headers.Authorization, "Bearer test-session");
  assert.equal(upload.headers.apikey, "test-anon");
  assert.equal(upload.headers["x-upsert"], "true");
  assert.equal(upload.headers["Content-Type"], "image/png");
  assert.deepEqual(Buffer.from(upload.body), Buffer.from(PNG, "base64"));
});

test("hosted image: OpenRouter 500 returns 502 without leaking response or user text", async () => {
  const result = await call({ provider: () => new Response("PRIVATE_PROVIDER_BODY", { status: 500 }) });
  problem(result, 502);
  assert.equal(result.calls.length, 2);
  assert.deepEqual(result.logs, [{ name: "hosted_image.failed", details: { stage: "openrouter", status: 500 } }]);
  for (const text of ["PRIVATE_PROVIDER_BODY", EVENT.title, EVENT.about, ENV.OPENROUTER_API_KEY]) {
    assert.ok(!JSON.stringify({ logs: result.logs, body: result.body }).includes(text));
  }
});

test("hosted image: missing provider key or project URL returns 500", async () => {
  for (const env of [{ SUPABASE_URL: SB }, { OPENROUTER_API_KEY: ENV.OPENROUTER_API_KEY }]) {
    const result = await call({ env });
    problem(result, 500);
    assert.ok(!JSON.stringify(result.body).includes(ENV.OPENROUTER_API_KEY));
  }
});

test("hosted image: validates text types, lengths and JSON before generation", async () => {
  for (const fields of [{ title: "" }, { title: "   " }, { title: "x".repeat(121) }, { about: "x".repeat(601) },
    { interest: "x".repeat(41) }, { about: null }, { interest: [] }, { title: 123 }]) {
    const result = await call({ body: { ...EVENT, ...fields } });
    problem(result, 400);
    assert.equal(result.calls.length, 1);
  }
  problem(await call({ raw: "not json" }), 400);
  const edge = await call({ body: { eventId: "x".repeat(64), title: "x".repeat(120), about: "", interest: "" } });
  assert.equal(edge.res.status, 200);
});

test("hosted image: missing, malformed or non-image provider result is 502, never uploaded", async () => {
  for (const url of [undefined, "https://foreign.example/image.png", "data:image/png;base64,aGVsbG8=", "data:image/png;base64,???"]) {
    const result = await call({ provider: () => json(200, { choices: [{ message: { images: [{ image_url: { url } }] } }] }) });
    problem(result, 502);
    assert.equal(result.calls.length, 2);
  }
});

test("hosted image: network and Storage failures are safe JSON errors", async () => {
  const network = await call({ provider: () => { throw new Error("PRIVATE_NETWORK_TEXT"); } });
  problem(network, 502);
  const upload = await call({ storage: () => new Response("PRIVATE_STORAGE_TEXT", { status: 403 }) });
  problem(upload, 502);
  assert.deepEqual(upload.logs, [{ name: "hosted_image.failed", details: { stage: "storage", status: 403 } }]);
  assert.doesNotMatch(JSON.stringify([network.body, network.logs, upload.body, upload.logs]), /PRIVATE_/);
});

test("hosted image: OPTIONS matches Nova CORS, other methods and missing apikey are rejected", async () => {
  const options = await call({ method: "OPTIONS", env: {} });
  assert.equal(options.res.status, 204);
  assert.equal(options.res.headers.get("access-control-max-age"), "86400");
  assert.equal(options.res.headers.get("access-control-allow-headers"), "authorization, x-client-info, apikey, content-type");
  assert.equal(options.res.headers.get("access-control-allow-methods"), "POST, OPTIONS");
  problem(await call({ method: "GET" }), 405);
  problem(await call({ headers: { apikey: "" } }), 400);
});

function browser(signedIn = false, respond = () => json(200, { url: PREFIX + USER + "/h_games-1.png" })) {
  const calls = [], logs = [];
  let session = signedIn ? { accessToken: "test-session", expiresAt: Date.now() + 3600000 } : null;
  const context = { console: { info() {} }, navigator: { onLine: true }, location: { protocol: "file:" },
    document: { addEventListener() {}, body: { getAttribute: () => "../" } },
    fetch: async (url, init) => { calls.push({ url, ...init }); return respond(url, init); },
    Date, Promise, AbortController, setTimeout, clearTimeout };
  context.window = context;
  context.Empower = { store: { getSession: () => session, saveSession: (s) => { session = s; }, clearSession: () => { session = null; } } };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "js/ui.js"), "utf8"), context);
  context.Empower.log = (name, details) => logs.push({ name, details });
  // Suppress cloud startup sync, not the hosted image request.
  context.window.fetch = undefined;
  const source = fs.readFileSync(path.join(ROOT, "js/cloud.js"), "utf8")
    .replace(/url: "[^"]*",/, 'url: "' + SB + '",')
    .replace(/anonKey: "[^"]*"/, 'anonKey: "test-anon"');
  vm.runInContext(source, context);
  context.fetch = async (url, init) => { calls.push({ url, ...init }); return respond(url, init); };
  return { context, cloud: context.Empower.cloud, ui: context.Empower.ui, calls, logs };
}

test("hostedImage uses and escapes project Storage URLs", () => {
  const b = browser();
  const url = PREFIX + USER + '/h_games-1.png?caption="warm"&size=1';
  const html = b.ui.hostedImage({ interest: "games", imageUrl: url });
  assert.ok(html.includes(PREFIX));
  assert.match(html, /&quot;warm&quot;&amp;size=1/);
});

test("hostedImage falls back for foreign, lookalike or non-string URLs", () => {
  const b = browser();
  const fallback = b.ui.hostedImage({ interest: "games" });
  for (const imageUrl of ["https://foreign.example/image.png", SB + ".evil/storage/v1/object/public/hosted-images/a.png",
    SB + "/storage/v1/object/public/other/a.png", "javascript:alert(1)", {}, null]) {
    assert.equal(b.ui.hostedImage({ interest: "games", imageUrl }), fallback);
  }
});

test("cloud hostedImage posts only event fields with caller token and logs success", async () => {
  const b = browser(true);
  const result = await b.cloud.hostedImage({ id: EVENT.eventId, ...EVENT, userId: "ignored", imageUrl: "ignored" });
  assert.equal(result.url, PREFIX + USER + "/h_games-1.png");
  assert.equal(b.calls.length, 1);
  assert.equal(b.calls[0].url, SB + "/functions/v1/hosted-image");
  assert.equal(b.calls[0].headers.Authorization, "Bearer test-session");
  assert.equal(b.calls[0].headers.apikey, "test-anon");
  assert.deepEqual(JSON.parse(b.calls[0].body), EVENT);
  assert.equal(b.logs[0].name, "cloud.hosted_image");
  assert.equal(b.logs[0].details.ok, true);
});

test("cloud hostedImage does not call while signed out or offline", async () => {
  const signedOut = browser();
  assert.ok((await signedOut.cloud.hostedImage(EVENT)).error.next_step);
  assert.equal(signedOut.calls.length, 0);
  const offline = browser(true);
  offline.context.navigator.onLine = false;
  assert.ok((await offline.cloud.hostedImage(EVENT)).error.next_step);
  assert.equal(offline.calls.length, 0);
});

test("cloud hostedImage returns errors for HTTP, unreadable replies or network failure", async () => {
  for (const respond of [() => json(502, { message: "Image unavailable", next_step: "Try later" }),
    () => new Response("bad gateway", { status: 502 }), () => json(200, {}), () => { throw new Error("offline"); }]) {
    const b = browser(true, respond);
    const result = await b.cloud.hostedImage(EVENT);
    assert.ok(result.error.message && result.error.next_step);
    assert.equal(b.logs[0].name, "cloud.hosted_image");
    assert.equal(b.logs[0].details.ok, false);
  }
});
