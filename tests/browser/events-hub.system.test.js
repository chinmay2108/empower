/* System test: the Events tab as a hub, in a real browser.
   The banner asks for this week's picks and opens the swipe flow; what you
   are booked for shows as posters with the friends who are going; your
   record shows as facts; and each recommended event says why when asked.
   Run from the repo root:  node --test tests/browser/ */

const test = require("node:test");
const assert = require("node:assert/strict");
const { pageUrl, PROFILE, session, openWith } = require("./helpers.js");
const people = require("../../js/people.js");
const schedule = require("../../js/schedule.js");
const GROUPS = require("../../data/groups.js");
const POPULATION = require("../../data/population.js");

const NOW = new Date("2026-11-04T17:00:00.000Z"); // Wednesday Nov 4, noon in New York
const upcoming = schedule.upcomingSessions(GROUPS, NOW, 14).filter((s) => new Date(s.startsAt) > NOW);
// A session a few days out with at least two people going, and two of them as the user's friends.
const booked = upcoming.find((s) => people.attendeesOf(POPULATION, s).length >= 2 && new Date(s.startsAt) - NOW > 2 * 86400000);
const friends = people.attendeesOf(POPULATION, booked).slice(0, 2);
const CONNECTIONS = friends.map((p, i) => ({ id: "k" + i, personId: p.id, sessionId: null, groupId: booked.groupId, addedAt: "2026-10-01T12:00:00.000Z" }));
const COMMITTED = { id: "c-next", sessionId: booked.id, groupId: booked.groupId, startsAt: booked.startsAt, status: "committed", createdAt: "2026-11-03T12:00:00.000Z" };
const PAST = [session("p1", booked.groupId, "2026-10-21T23:00:00.000Z"), session("p2", booked.groupId, "2026-10-28T23:00:00.000Z")];
const RATED = PAST.map((c) => ({ id: "r" + c.id, commitmentId: c.id, enjoyed: 3, talkedToSomeone: true, wouldReturn: true, note: "" }));

async function openHub(data) {
  const opened = await openWith(data);
  await opened.page.setViewportSize({ width: 390, height: 844 });
  await opened.page.clock.setFixedTime(NOW);
  await opened.page.goto(pageUrl("events.html"));
  await opened.page.waitForSelector(".action-band");
  return opened;
}

test("Given picks still to select, the banner is lit and opens the I'm in / pass cards", async () => {
  const { page, errors, close } = await openHub({ profile: PROFILE });
  try {
    const banner = page.locator(".action-band");
    assert.ok(await banner.evaluate((el) => el.classList.contains("action-band--lit")));
    assert.match(await banner.innerText(), /Do your events this week/);
    assert.equal(await page.locator(".swipe-card").count(), 0, "the hub itself shows no swipe cards");
    assert.equal(await page.locator('a[href="hosting.html"]').count(), 1, "Host an event is on the hub");
    await banner.click();
    await page.waitForSelector(".swipe-card");
    assert.match(page.url(), /events\.html\?view=picks$/);
    await page.click("a.back");
    await page.waitForSelector(".action-band");
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test("Given a brand-new user, nothing is booked, the record says where it starts, and events are still recommended", async () => {
  const { page, errors, close } = await openHub({ profile: PROFILE });
  try {
    assert.equal(await page.locator(".event-poster").count(), 0);
    assert.equal(await page.locator(".record__item").count(), 0);
    const notes = await page.locator(".notice").allInnerTexts();
    assert.ok(notes.some((t) => /Nothing booked yet/.test(t)));
    assert.ok(notes.some((t) => /Your record starts with your first event/.test(t)));
    assert.ok(await page.locator(".browse-grid .event-card").count() >= 1);
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test("Given a booked event with friends going and a record, the hub shows the poster, their faces and the facts", async () => {
  const { page, errors, close } = await openHub({ profile: PROFILE, commitments: PAST.concat([COMMITTED]), reflections: RATED, connections: CONNECTIONS });
  try {
    const banner = page.locator(".action-band");
    assert.equal(await banner.evaluate((el) => el.classList.contains("action-band--lit")), false, "picks are done, so the banner is not lit");
    const poster = page.locator(".event-poster");
    assert.equal(await poster.count(), 1);
    assert.equal(await poster.getAttribute("data-session"), booked.id);
    assert.equal(await poster.locator(".faces .avatar").count(), 2);
    assert.match(await poster.locator(".event-poster__going").innerText(), new RegExp(friends[0].name.split(" ")[0]));
    const facts = await page.locator(".record__item").allInnerTexts();
    assert.equal(facts.length, 3);
    assert.match(facts[0], /2\s+times rated Great/);
    assert.match(facts[1], /2\s+people met/);
    assert.match(facts[2], /2\s+visits/);
    // The booked group is not recommended again.
    const recommended = await page.locator(".browse-grid .event-card").evaluateAll((cards) => cards.map((c) => c.getAttribute("data-session").split("@")[0]));
    assert.equal(recommended.indexOf(booked.groupId), -1);
    await poster.click();
    await page.waitForURL(/prep\.html\?c=c-next$/);
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test("Tapping a recommended event's info badge shows why, inside the screen, and a second tap hides it", async () => {
  const { page, errors, close } = await openHub({ profile: PROFILE });
  try {
    const card = page.locator(".browse-grid .event-card").last();
    const badge = card.locator(".info__btn");
    assert.equal(await badge.getAttribute("aria-label"), "Why this event?");
    await badge.scrollIntoViewIfNeeded();
    await badge.click();
    const tip = card.locator(".info__tip");
    assert.ok(await tip.isVisible());
    assert.match(await tip.innerText(), /^(Recommended because|Something new to try)/);
    const box = await tip.boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= 390, "the tip stays on the screen");
    assert.match(page.url(), /events\.html$/, "the badge does not follow the card's link");
    await badge.click();
    assert.equal(await tip.isVisible(), false);
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test("Given all three picks passed and nothing booked, the banner points to the full week", async () => {
  const passes = upcoming.slice(0, 3).map((s) => ({ sessionId: s.id, groupId: s.groupId, at: new Date(NOW.getTime() - 3600000).toISOString() }));
  const { page, errors, close } = await openHub({ profile: PROFILE, passes });
  try {
    const banner = page.locator(".action-band");
    assert.match(await banner.innerText(), /You passed on this week's picks/);
    assert.equal(await banner.getAttribute("href"), "browse.html");
    const recommended = await page.locator(".browse-grid .event-card").evaluateAll((cards) => cards.map((c) => c.getAttribute("data-session").split("@")[0]));
    passes.forEach((p) => assert.equal(recommended.indexOf(p.groupId), -1, "a passed group is not recommended"));
    assert.deepEqual(errors, []);
  } finally { await close(); }
});
