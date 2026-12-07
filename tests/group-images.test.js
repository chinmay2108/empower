const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ROOT = path.resolve(__dirname, "..");
const builder = () => require("../scripts/build_group_images.js");

function loadUI(mapping, root = "../") {
  const context = { console, navigator: {}, location: { protocol: "file:" }, document: { addEventListener() {}, body: { getAttribute: () => root } } };
  context.window = context;
  context.Empower = { GROUP_IMAGES: mapping };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, "js/ui.js"), "utf8"), context);
  return context.Empower.ui;
}

test("event metadata prefers og:image regardless of attribute order and resolves entities", () => {
  const html = `<meta name="twitter:image" content="/twitter.png">
    <meta CONTENT='/photo.jpg?width=1200&amp;crop=wide' PROPERTY='og:image'>`;
  assert.deepEqual(builder().parsePageImage(html, "https://events.example/night"), {
    url: "https://events.example/photo.jpg?width=1200&crop=wide", tag: "og:image"
  });
});

test("event metadata falls back to twitter:image and ignores logo URLs", () => {
  const html = `<meta property="og:image" content="/LOGO.png">
    <meta content="//cdn.example/activity.jpg" name="twitter:image">`;
  assert.deepEqual(builder().parsePageImage(html, "https://events.example/"), {
    url: "https://cdn.example/activity.jpg", tag: "twitter:image"
  });
  assert.equal(builder().parsePageImage("<p>No social image</p>", "https://events.example/"), null);
});

test("logo, icon, favicon and avatar URLs are rejected", () => {
  for (const name of ["logo", "ICON", "favicon", "avatar"]) {
    assert.equal(builder().isLogoURL("https://cdn.example/" + name + ".png"), true);
  }
  assert.equal(builder().isLogoURL("https://cdn.example/trivia.jpg"), false);
});

test("AI prompt describes the specific title, venue, activity and photographic constraints", () => {
  const group = require("../data/groups.js")[0];
  const prompt = builder().buildPrompt(group);
  for (const text of [group.name, group.venue, group.description, group.category,
    "New York", "16:9", "no text", "no logos", "no recognizable faces"]) {
    assert.ok(prompt.includes(text), text);
  }
});

test("AI image data URLs decode to original PNG bytes and reject malformed payloads", () => {
  const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
  assert.deepEqual(builder().decodeImageDataURL("data:image/png;base64," + png.toString("base64")), png);
  for (const invalid of ["https://cdn.example/photo.png", "data:text/html;base64,PGgxPg==",
    "data:image/png;base64,???", "data:image/png;base64,aGVsbG8="]) {
    assert.throws(() => builder().decodeImageDataURL(invalid), /image|PNG|base64/i);
  }
});

test("eventImage prefers the group's unique mapping on nested and root pages", () => {
  const mapping = { g01: { file: "groups/g01.jpg", from: "event page" } };
  assert.match(loadUI(mapping).eventImage({ id: "g01" }), /src="\.\.\/img\/groups\/g01\.jpg"/);
  assert.match(loadUI(mapping, "").eventImage({ id: "g01" }), /src="img\/groups\/g01\.jpg"/);
});

test("eventImage keeps legacy artwork when the group has no mapping", () => {
  assert.match(loadUI({}).eventImage({ id: "g06" }), /img\/games\.jpg/);
  assert.match(loadUI(undefined).eventImage({ id: "g01" }), /img\/trivia\.jpg/);
  assert.equal(loadUI({}).eventImage({ id: "unknown" }), "");
});

test("offline installation caches every mapped group photo", async () => {
  const listeners = {};
  let files;
  const context = {
    self: { addEventListener: (name, callback) => { listeners[name] = callback; }, skipWaiting() {} },
    caches: { open: async () => ({ addAll: async (requests) => { files = requests; } }) },
    Request: function (url) { this.url = url; }
  };
  context.importScripts = (file) => vm.runInContext(fs.readFileSync(path.join(ROOT, file), "utf8"), context);
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "sw.js"), "utf8"), context);
  let installed;
  listeners.install({ waitUntil(promise) { installed = promise; } });
  await installed;
  const manifest = require("../data/group-images.js");
  for (const image of Object.values(manifest)) {
    assert.ok(files.some((request) => request.url === "./img/" + image.file), image.file);
    assert.ok(fs.existsSync(path.join(ROOT, "img", image.file)), image.file);
  }
});
