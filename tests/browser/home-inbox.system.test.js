/* System test: Home's action inbox, in a browser.
   Under the greeting, a band shows only while it applies: weekly picks to
   select (lit), one person card for each conversation waiting on an answer,
   and the post-event check-in when one is due.
   Run from the repo root:  node --test tests/browser/ */

const test = require("node:test");
const assert = require("node:assert/strict");
const { pageUrl, PROFILE, openWith } = require("./helpers.js");
const POPULATION = require("../../data/population.js");

const home = () => pageUrl("../index.html"); // Home is the site root; the address is known once the server is up
const HOUR = 3600000;
const ago = (hours) => new Date(Date.now() - hours * HOUR).toISOString();
const kinds = (page) => page.$$eval("[data-inbox]", (els) => els.map((el) => el.getAttribute("data-inbox")));
const people = require("../../js/people.js");
/* Two people who would add Rick back (matches: their threads open), one who would not, and one he never added. */
const MATCHES = POPULATION.filter((p) => people.willAddBack(p, PROFILE, 0, PROFILE.createdAt));
const [JADA, OTHER] = MATCHES;
const NOT_A_MATCH = POPULATION.find((p) => !people.willAddBack(p, PROFILE, 0, PROFILE.createdAt));
const STRANGER = MATCHES[2];
const connection = (p, i) => ({ id: "k" + i, personId: p.id, sessionId: null, groupId: p.memberships[0].groupId, addedAt: ago(500) });

test("Given a new member with nothing chosen, Then the only band is the lit weekly picks", async () => {
  const { page, errors, close } = await openWith({ profile: PROFILE });
  try {
    await page.setViewportSize({ width: 390, height: 844 });   // a phone: the band must reach both screen edges
    await page.goto(home());
    assert.equal(await page.textContent("#home-greeting"), "Hi, Rick.");
    assert.deepEqual(await kinds(page), ["picks"]);
    const band = page.locator('[data-inbox="picks"]');
    assert.match(await band.getAttribute("class"), /action-band--lit/);
    assert.match(await band.textContent(), /Select your weekly picks/);
    const box = await band.boundingBox();
    assert.equal(Math.round(box.x), 0, "the band starts at the screen edge");
    assert.equal(Math.round(box.width), page.viewportSize().width, "the band runs edge to edge");
    await band.click();
    await page.waitForURL(/pages\/events\.html/);
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test("Given people waiting on an answer, Then each has a card that opens their thread, overdue questions first", async () => {
  const messages = [
    { id: "m1", personId: OTHER.id, from: "me", text: "Hi!", at: ago(30) },
    { id: "m2", personId: OTHER.id, from: "them", text: "See <b>you</b> Thursday!", at: ago(5) },
    { id: "m3", personId: JADA.id, from: "them", text: "Want to grab coffee before the next one?", at: ago(73) },
    { id: "m4", personId: STRANGER.id, from: "them", text: "Hello?", at: ago(90) },      // never added: no card
    { id: "m5", personId: NOT_A_MATCH.id, from: "them", text: "Hello?", at: ago(95) }    // added, but not a match: no card
  ];
  assert.ok(JADA && OTHER && STRANGER && NOT_A_MATCH, "test data needs three matches and one non-match");
  const { page, errors, close } = await openWith({ profile: PROFILE, connections: [JADA, OTHER, NOT_A_MATCH].map(connection), messages });
  try {
    await page.goto(home());
    assert.deepEqual(await kinds(page), ["picks", "messages"]);
    const banner = page.locator('[data-inbox="messages"]');
    assert.match(await banner.textContent(), /Respond to your active messages/);
    assert.match(await banner.textContent(), /2 people are waiting on your answer/);
    const cards = banner.locator(".reply-card");
    assert.equal(await cards.count(), 2);
    assert.match(await cards.nth(0).textContent(), new RegExp(JADA.name.replace(".", "\\.") + "Waiting 3 days" + "Want to grab coffee"));
    assert.match(await cards.nth(1).textContent(), /See <b>you<\/b> Thursday!/);   // shown as text, not HTML
    assert.equal(await cards.nth(1).locator("b").count(), 0);
    assert.equal(await cards.nth(1).locator(".reply-card__wait").count(), 0);
    await cards.nth(0).click();
    await page.waitForURL(new RegExp("pages/chat\\.html\\?id=" + JADA.id));
    await page.waitForSelector(".chat");                         // the thread itself, not "You can only message matches"
    assert.equal(await page.locator(".empty").count(), 0);
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test("Given a session that just ended, Then the check-in card is in the inbox and the picks band is quiet, below", async () => {
  const commitments = [{ id: "c1", sessionId: "g01@x", groupId: "g01", startsAt: ago(3), status: "committed", createdAt: ago(60) }];
  const { page, errors, close } = await openWith({ profile: PROFILE, commitments });
  try {
    await page.goto(home());
    assert.deepEqual(await kinds(page), ["checkin", "picks-done"]);
    assert.equal(await page.locator(".action-band--lit").count(), 0);
    const band = page.locator('[data-inbox="checkin"]');
    assert.match(await band.textContent(), /How was Thursday Trivia at Farm\.One\?/);
    assert.match(await band.textContent(), /Post-event check-in/);
    const checkTop = (await band.boundingBox()).y;
    const doneTop = (await page.locator('[data-inbox="picks-done"]').boundingBox()).y;
    assert.ok(checkTop < doneTop, "the check-in sits above the selected picks");
    await band.click();
    await page.waitForURL(/pages\/reflect\.html/);
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test("Given no profile, Then Home shows only the way to start, with no inbox", async () => {
  const { page, errors, close } = await openWith({});
  try {
    await page.goto(home());
    assert.deepEqual(await kinds(page), []);
    assert.match(await page.textContent("#home-next"), /Start in two minutes/);
    assert.deepEqual(errors, []);
  } finally { await close(); }
});
