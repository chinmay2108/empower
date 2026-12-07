/* ==========================================================================
   sw.js: the service worker that makes Empower installable and offline

   Browsers run this in the background once the live site (https) has been
   opened. It keeps a copy of every app file, so the app opens instantly
   and works with no signal. It does nothing when index.html is opened as
   a file from your computer.

   How it serves a file: it asks the network first (always checking with
   GitHub, never reusing the browser's short-term copy), so a new deploy shows
   up the first time the app is opened, and saves that fresh copy. If the
   network fails or takes longer than 3 seconds, it uses the saved copy
   instead, so the app still opens fast offline or on a bad connection.

   Adding a new page or script? Add it to FILES below. tests/pwa.test.js
   fails if a file is missing from the list.
   ========================================================================== */

var CACHE = "empower-v10";
var NETWORK_WAIT_MS = 3000;

var FILES = [
  "./index.html",
  "./img/choir.jpg",
  "./img/dance.jpg",
  "./img/games.jpg",
  "./img/market.jpg",
  "./img/open-mic.jpg",
  "./img/pickleball.jpg",
  "./img/running.jpg",
  "./img/trivia.jpg",
  "./img/volunteer.jpg",
  "./pages/agent.html",
  "./pages/browse.html",
  "./pages/chat.html",
  "./pages/commit.html",
  "./pages/components.html",
  "./pages/events.html",
  "./pages/group.html",
  "./pages/host.html",
  "./pages/hosted.html",
  "./pages/hosting.html",
  "./pages/lab.html",
  "./pages/me.html",
  "./pages/onboarding.html",
  "./pages/people.html",
  "./pages/person.html",
  "./pages/prep.html",
  "./pages/reflect.html",
  "./pages/thread.html",
  "./css/design-system.css",
  "./css/styles.css",
  "./fonts/nunito-sans-latin.woff2",
  "./js/agent-page.js",
  "./js/agent.js",
  "./js/browse.js",
  "./js/chat.js",
  "./js/cloud.js",
  "./js/commit.js",
  "./js/demo.js",
  "./js/event-tags.js",
  "./js/events.js",
  "./js/fact-sheet.js",
  "./js/group.js",
  "./js/home.js",
  "./js/host.js",
  "./js/hosted.js",
  "./js/hosting.js",
  "./js/lab-page.js",
  "./js/lab.js",
  "./js/local-events.js",
  "./js/logic.js",
  "./js/matches.js",
  "./js/nova.js",
  "./js/nova-reply.js",
  "./js/me.js",
  "./js/onboarding.js",
  "./js/people.js",
  "./js/person.js",
  "./js/prep.js",
  "./js/reflect.js",
  "./js/schedule.js",
  "./js/store.js",
  "./js/sync.js",
  "./js/thread.js",
  "./js/ui.js",
  "./data/groups.js",
  "./data/group-images.js",
  "./data/nyc-neighborhoods.js",
  "./data/photos.js",
  "./data/population.js",
  "./data/questions.js",
  "./icons/apple-touch-icon.png",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png",
  "./manifest.webmanifest"
];

// Read the generated manifest so new group photos are cached without hand edits.
var GROUP_IMAGE_MANIFEST = "data/group-images.js";
importScripts(GROUP_IMAGE_MANIFEST);
FILES = FILES.concat(Object.keys(Empower.GROUP_IMAGES).map(function (id) {
  return './img/' + Empower.GROUP_IMAGES[id].file;
}));

self.addEventListener("install", function (event) {
  // cache: "reload" skips the browser's own short-term cache (GitHub Pages
  // lets browsers keep files for 10 minutes), so installs get the newest files.
  event.waitUntil(caches.open(CACHE).then(function (cache) {
    return cache.addAll(FILES.map(function (f) { return new Request(f, { cache: "reload" }); }));
  }));
  self.skipWaiting();
});

/* Remove copies saved by an older version of this file. */
self.addEventListener("activate", function (event) {
  event.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }));
  self.clients.claim();
});

self.addEventListener("fetch", function (event) {
  if (event.request.method !== "GET") return;
  // Only the app's own files. Calls to the database (Supabase) go straight
  // to the network and are never saved here.
  if (new URL(event.request.url).origin !== self.location.origin) return;
  event.respondWith(caches.open(CACHE).then(function (cache) {
    return cache.match(event.request, { ignoreSearch: true }).then(function (saved) {
      // cache: "no-cache" asks GitHub whether the file changed every time,
      // instead of reusing the browser's copy for up to 10 minutes.
      var fresh = fetch(event.request.url, { cache: "no-cache" }).then(function (response) {
        if (response.ok) cache.put(event.request, response.clone());
        return response;
      });
      if (!saved) return fresh;
      // Network first, but don't keep someone waiting: after 3 seconds, or on
      // any network error, show the saved copy (the fetch still updates it).
      var fallback = new Promise(function (resolve) { setTimeout(function () { resolve(saved); }, NETWORK_WAIT_MS); });
      return Promise.race([fresh.catch(function () { return saved; }), fallback]);
    });
  }));
});
