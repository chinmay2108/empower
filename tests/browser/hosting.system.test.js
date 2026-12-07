/* System test: Rick hosts an event, end to end in a browser.
   He creates one (fixing a mistake the form points out), sees invites go
   out and answers come in as the demo clock moves, edits it, sees it on
   Home, checks in who came, and finds the new people he met on People.
   Then he hosts a second one and cancels it.
   Run from the repo root:  node --test tests/browser/ */

const test = require("node:test");
const assert = require("node:assert/strict");
const { pageUrl, PROFILE, openWith } = require("./helpers.js");
const people = require("../../js/people.js");
const POPULATION = require("../../data/population.js");

// Twelve people he has added; the test needs a few who match him.
const CONNECTIONS = POPULATION.slice(0, 12).map((p, i) => ({ id: "k" + i, personId: p.id, sessionId: null,
  groupId: p.memberships[0].groupId, addedAt: "2026-10-01T12:00:00.000Z" }));
const MATCHES = CONNECTIONS.filter((k) => people.willAddBack(POPULATION.find((p) => p.id === k.personId), PROFILE, 0, PROFILE.createdAt));

async function shiftClock(page, hours) {
  await page.evaluate((h) => Empower.clock.shiftHours(h), hours);
}

test("Rick hosts an event, sees replies, edits it, checks in who came, and cancels another", async () => {
  assert.ok(MATCHES.length >= 2, "test data needs at least two matches");
  const { page, errors, close } = await openWith({ profile: PROFILE, connections: CONNECTIONS, commitments: [] });
  try {
    // From the Events tab to the form
    await page.goto(pageUrl("events.html"));
    await page.click('a[href="hosting.html"]');
    await page.waitForSelector("text=Nothing planned yet");
    await page.click('a.btn[href="host.html"]');
    await page.waitForSelector("#host-form");

    // A name that is too short gets its own message, and nothing is saved
    await page.fill("#title", "ab");
    await page.fill("#place", "");
    await page.click('button[type="submit"]');
    assert.match(await page.textContent("#err-title"), /at least 3/);
    assert.match(await page.textContent("#err-place"), /where/i);
    assert.equal(await page.isVisible("#err-hours"), false);
    assert.equal(await page.evaluate(() => Empower.store.getHostedEvents().length), 0);

    // Fixed: a title with HTML in it, friends of friends, two invites, space for 4
    await page.fill("#title", "<b>Games</b> night");
    await page.fill("#place", "Rick's place, 5th St");
    await page.selectOption("#interest", "games");
    await page.click('[data-audience="fof"]');
    await page.click(`[data-invite="${MATCHES[0].personId}"]`);
    await page.click(`[data-invite="${MATCHES[1].personId}"]`);
    await page.fill("#capacity", "4");
    await page.click('button[type="submit"]');
    await page.waitForURL(/hosted\.html\?id=h_.*&new=1/);
    const id = new URL(page.url()).searchParams.get("id");

    // The "created" note shows once: the address no longer asks for it
    assert.doesNotMatch(page.url(), /new=1/);

    // The title is shown as text, not HTML
    assert.equal(await page.textContent("h1.title"), "<b>Games</b> night");
    assert.equal(await page.locator("h1.title b").count(), 0);
    assert.match(await page.textContent(".facts"), /Rick's place, 5th St/);
    assert.match(await page.textContent(".chip-row"), /Friends of friends/);
    // Right after creating: the two invites are out, nobody has answered
    assert.match(await page.textContent("#hosted-root"), /Invited · 2/);

    // Two hours before it starts, answers are in and the 4 places are respected
    const hoursToStart = await page.evaluate((eid) =>
      (new Date(Empower.store.getHostedEvent(eid).startsAt) - Empower.clock.now()) / 3600000, id);
    await shiftClock(page, hoursToStart - 2);
    await page.reload();
    const going = Number(await page.textContent(".stat__value"));
    assert.ok(going >= 1 && going <= 4, "going: " + going);
    assert.equal(await page.locator("text=Invited ·").count(), 0, "everyone invited has answered");

    // Edit the place
    await page.click(`a[href="host.html?id=${id}"]`);
    await page.waitForSelector("#host-form");
    assert.equal(await page.inputValue("#title"), "<b>Games</b> night");
    assert.equal(await page.getAttribute('[data-audience="fof"]', "aria-pressed"), "true");
    await page.fill("#place", "The Garden Room");
    await page.click('button[type="submit"]');
    await page.waitForURL(/hosted\.html\?id=/);
    assert.match(await page.textContent(".facts"), /The Garden Room/);

    // Home shows it
    await page.goto(pageUrl("../index.html"));
    assert.match(await page.textContent("#home-next"), /You're hosting/);
    assert.match(await page.textContent("#home-next"), /<b>Games<\/b> night/);

    // After it ends: check in who came
    await shiftClock(page, 6);
    await page.goto(pageUrl("hosted.html?id=" + id));
    await page.waitForSelector("text=Who came?");
    assert.equal(await page.locator(`a[href="host.html?id=${id}"]`).count(), 0, "can't edit once it's over");
    const chips = page.locator("[data-came]");
    const n = await chips.count();
    assert.ok(n >= 1);
    // Make sure at least one new person (not already added) is marked as came
    const known = CONNECTIONS.map((k) => k.personId);
    const fresh = await page.evaluate((ids) => Array.from(document.querySelectorAll("[data-came]"))
      .map((b) => b.getAttribute("data-came")).filter((x) => ids.indexOf(x) === -1), known);
    if (fresh.length) {
      const chip = page.locator(`[data-came="${fresh[0]}"]`);
      if ((await chip.getAttribute("aria-pressed")) !== "true") await chip.click();
    }
    const marked = await page.locator('[data-came][aria-pressed="true"]').count();
    const markedFresh = await page.evaluate((ids) => Array.from(document.querySelectorAll('[data-came][aria-pressed="true"]'))
      .filter((b) => ids.indexOf(b.getAttribute("data-came")) === -1).length, known);
    await page.click('[data-action="check-in"]');
    await page.waitForSelector("text=Nice hosting");
    assert.match(await page.textContent(".notice"), new RegExp(marked + " came"));
    // Saved once: tapping again isn't possible, and nothing doubled
    assert.equal(await page.locator('[data-action="check-in"]').count(), 0);
    const saved = await page.evaluate((eid) => ({
      event: Empower.store.getHostedEvent(eid),
      met: Empower.store.getConnections().filter((k) => k.hostedEventId === eid).length,
      meetups: Empower.store.getMeetups().length
    }), id);
    assert.equal(saved.event.attendees.length, marked);
    assert.equal(saved.met, markedFresh, "each new person who came is added once");
    assert.ok(saved.meetups <= marked - markedFresh, "at most one meetup per person already known");

    // People: someone met there who matches shows "Met at <b>Games</b> night" as text
    await page.goto(pageUrl("people.html", "?view=all"));
    const metHere = await page.evaluate((eid) => {
      const p = Empower.people;
      const profile = Empower.store.getProfile();
      return Empower.store.getConnections().filter((k) => k.hostedEventId === eid).some((k) =>
        p.willAddBack(Empower.store.getPerson(k.personId), profile, 0, profile.createdAt));
    }, id);
    if (metHere) assert.equal(await page.locator(".people-card b").count(), 0, "event title is not HTML on People");

    // A second event, cancelled with two taps
    await page.goto(pageUrl("host.html"));
    await page.fill("#title", "Sunday run");
    await page.fill("#place", "Rivanna Trail");
    await page.click('[data-audience="open"]');
    await page.click('button[type="submit"]');
    await page.waitForURL(/hosted\.html\?id=/);
    await page.click('[data-action="cancel"]');
    assert.equal(await page.textContent('[data-action="cancel"]'), "Tap again to cancel");
    await page.click('[data-action="cancel"]');
    await page.waitForSelector("text=You cancelled this event");
    await page.goto(pageUrl("hosting.html"));
    assert.match(await page.textContent("#hosting-root"), /Sunday run/);
    assert.match(await page.textContent("#hosting-root"), /Cancelled/);
    assert.match(await page.textContent("#hosting-root"), /came/);

    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});

/* Exercise the real hosted page without external requests. Hold generation
   open to prove details and controls remain available while it is pending. */
for (const outcome of ["success", "failure", "local", "offline", "saved"]) {
  test("hosted photo page: " + outcome, { timeout: 15000 }, async () => {
    const event = { id: "h_photo", title: "Neighborhood games", about: "Bring a favorite board game",
      place: "Community room", interest: "games", audience: "friends", invitedIds: [], capacity: null,
      startsAt: "2030-12-12T19:00:00-05:00", hours: 2, status: "planned", createdAt: PROFILE.createdAt };
    const image = "https://hacfsxaobktuzmfqaulm.supabase.co/storage/v1/object/public/hosted-images/test-user/h_photo.png";
    if (outcome === "saved") event.imageUrl = image;
    const data = { profile: PROFILE, hostedEvents: [event] };
    if (outcome !== "local") data.session = { userId: "test-user", accessToken: "test-session",
      refreshToken: "test-refresh", expiresAt: Date.now() + 3600000 };
    const { page, errors, close } = await openWith(data);
    let release;
    const pending = new Promise((resolve) => { release = resolve; });
    let started, failed;
    const requestStarted = new Promise((resolve) => { started = resolve; });
    const failureLogged = new Promise((resolve) => { failed = resolve; });
    const requests = [];
    page.on("console", (msg) => { if (msg.text().includes("hosted.image_failed")) failed(); });
    await page.route("https://**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.pathname === "/functions/v1/hosted-image") {
        requests.push(request.postDataJSON());
        started();
        await pending;
        return route.fulfill({ status: outcome === "failure" ? 502 : 200, contentType: "application/json",
          body: JSON.stringify(outcome === "failure" ? { message: "Image unavailable", next_step: "Try later" } : { url: image }) });
      }
      if (url.pathname.includes("/storage/v1/object/public/hosted-images/")) {
        return route.fulfill({ contentType: "image/png",
          body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64") });
      }
      const rows = [{ kind: "profile", id: "me", body: PROFILE }, { kind: "hostedEvents", id: event.id, body: event }];
      return route.fulfill({ status: 200, contentType: "application/json",
        body: JSON.stringify(request.method() === "GET" ? rows : {}) });
    });
    if (outcome === "offline") await page.addInitScript(() => Object.defineProperty(navigator, "onLine", { get: () => false }));
    try {
      await page.goto(pageUrl("hosted.html?id=h_photo"));
      assert.equal(await page.textContent("h1.title"), event.title);
      assert.equal(await page.locator("[data-action=cancel]").count(), 1);
      if (outcome === "success" || outcome === "failure") {
        await page.waitForFunction(() => document.querySelector(".hero img").getAttribute("src").includes("/img/"));
        await requestStarted;
        assert.equal(requests.length, 1);
        assert.deepEqual(requests[0], { eventId: event.id, title: event.title, about: event.about, interest: event.interest });
        release();
        if (outcome === "success") {
          await page.waitForFunction((url) => document.querySelector(".hero img").src === url &&
            document.querySelector(".hero img").naturalWidth === 1, image);
          assert.equal(await page.evaluate(() => Empower.store.getHostedEvent("h_photo").imageUrl), image);
          // A second render in the same page load does not start a new request.
          await page.click("[data-action=cancel]");
          await page.click("[data-action=cancel]");
          await page.waitForSelector("text=You cancelled this event");
          assert.equal(await page.getAttribute(".hero img", "src"), image);
          assert.equal(requests.length, 1);
        } else {
          await failureLogged;
          assert.match(await page.getAttribute(".hero img", "src"), /img\/games\.jpg/);
          assert.equal(await page.evaluate(() => Empower.store.getHostedEvent("h_photo").imageUrl), undefined);
          await page.click("[data-action=cancel]");
          await page.click("[data-action=cancel]");
          assert.equal(requests.length, 1);
        }
      } else {
        assert.equal(requests.length, 0);
        assert.equal(await page.getAttribute(".hero img", "src"), outcome === "saved" ? image : "../img/games.jpg");
      }
      assert.deepEqual(errors, []);
    } finally {
      release();
      await close();
    }
  });
}
