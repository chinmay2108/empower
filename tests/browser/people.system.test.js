/* System test: the People tab, end to end in a browser.
   Rick sees his people as tiles and his chats below them, your turn first.
   A tile or a chat opens the messages. The full list has favourites,
   everyone and familiar faces; Nova and hosting are not on these screens.
   Run from the repo root:  node --test tests/browser/ */

const test = require("node:test");
const assert = require("node:assert/strict");
const { pageUrl, PROFILE, openWith } = require("./helpers.js");
const people = require("../../js/people.js");
const POPULATION = require("../../data/population.js");

const CONNECTIONS = POPULATION.slice(0, 14).map((p, i) => ({ id: "k" + i, personId: p.id, sessionId: null,
  groupId: p.memberships[0].groupId, addedAt: "2026-10-01T12:00:00.000Z" }));
const MATCHES = CONNECTIONS.map((k) => POPULATION.find((p) => p.id === k.personId))
  .filter((p) => people.willAddBack(p, PROFILE, 0, PROFILE.createdAt));
const ago = (hours) => new Date(Date.now() - hours * 3600000).toISOString();

// A trivia regular Rick hasn't added, and three Thursdays they both went: a familiar face.
const regular = POPULATION.find((x) => x.memberships.some((m) => m.groupId === "g01" && m.p > 0.6));
const SHARED = (() => {
  const out = [];
  for (let w = regular.joinedWeek; out.length < 3 && w < 60; w++) {
    if (people.attends(regular, "g01", w)) out.push({ id: "ff" + w, groupId: "g01", startsAt: new Date(2026, 0, 4 + w * 7 + 4, 19).toISOString(), status: "attended" });
  }
  return out;
})();

async function openPhone(data, query) {
  const opened = await openWith(Object.assign({ profile: PROFILE }, data));
  await opened.page.setViewportSize({ width: 390, height: 844 });
  await opened.page.goto(pageUrl("people.html", query || ""));
  return opened;
}

test("Given matches and chats, Then tiles lead, chats are grouped by turn, and both open the messages", async () => {
  assert.ok(MATCHES.length >= 6, "test data needs at least six matches");
  const [asked, replied, fresh] = MATCHES;
  const messages = [
    { id: "m1", personId: asked.id, from: "them", at: ago(80), text: "Are you going Thursday?" },
    { id: "m2", personId: replied.id, from: "them", at: ago(30), text: "Nice to meet you" },
    { id: "m3", personId: replied.id, from: "me", at: ago(20), text: "You too!" },
    { id: "m4", personId: fresh.id, from: "them", at: ago(1), text: "<b>Ha</b>" }
  ];
  const { page, errors, close } = await openPhone({ connections: CONNECTIONS, messages });
  try {
    assert.equal(await page.locator(".people-tile").count(), MATCHES.length);
    const row = await page.locator(".people-tiles").evaluate((el) => ({ scroll: el.scrollWidth, width: el.clientWidth }));
    assert.ok(row.scroll > row.width, "the tiles scroll sideways");
    assert.deepEqual(await page.locator(".section-title").allInnerTexts(), ["Your turn", "Their turn"]);
    const rows = page.locator(".people-row--chat");
    assert.deepEqual(await rows.locator(".people-row__name").evaluateAll((els) => els.map((el) => el.firstChild.textContent.trim())),
      [fresh.name, asked.name, replied.name]);
    assert.match(await rows.nth(1).innerText(), /Waiting 3 days/);
    assert.match(await rows.nth(2).innerText(), /You: You too!/);
    assert.equal(await page.locator(".people-row b").count(), 0, "message text is not HTML");
    assert.equal(await page.locator(".people-tile__dot").count(), 2, "a dot on each tile where it's your turn");
    assert.equal(await page.locator('#people-root a[href="hosting.html"]').count(), 0);
    assert.equal(await page.getByText("Familiar faces").count(), 0);

    await rows.nth(1).click();
    await page.waitForURL(new RegExp("chat\\.html\\?id=" + asked.id));
    await page.waitForSelector("text=Are you going Thursday?");
    await page.goto(pageUrl("people.html"));
    await page.locator(".people-tile").nth(4).click();
    await page.waitForURL(/chat\.html\?id=/);
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test("Given people but no chats, Then the chat list says so and the tiles are the way in", async () => {
  const { page, errors, close } = await openPhone({ connections: CONNECTIONS });
  try {
    await page.waitForSelector("text=No chats yet");
    assert.equal(await page.locator(".people-row--chat").count(), 0);
    assert.equal(await page.locator(".people-tile").count(), MATCHES.length);
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test("Given nobody yet, Then People points to checking in and shows no tiles or chats", async () => {
  const { page, errors, close } = await openPhone({});
  try {
    await page.waitForSelector("text=No matches yet");
    assert.equal(await page.locator(".people-tile, .people-row--chat").count(), 0);
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test("The full list shows everyone as full cards, and a star moves someone into Favourites and stays after reload", async () => {
  const { page, errors, close } = await openPhone({ connections: CONNECTIONS });
  try {
    await page.getByRole("link", { name: "Full list" }).click();
    await page.waitForURL(/people\.html\?view=all/);
    assert.equal(await page.locator(".people-card .star").count(), MATCHES.length);
    await page.waitForSelector("text=Tap the star on someone to keep them here.");
    await page.getByRole("button", { name: "Add " + MATCHES[1].name + " to favourites" }).click();
    const favourites = page.locator(".people-grid").first();
    assert.equal(await favourites.locator(".people-card").count(), 1);
    assert.match(await favourites.innerText(), new RegExp(MATCHES[1].name.split(" ")[0]));
    await page.reload();
    assert.equal(await page.locator(".people-grid").first().locator(".people-card").count(), 1);
    assert.equal(await page.locator(".people-row", { hasText: "Nova" }).count(), 0);
    // The favourite now leads the tiles on the tab, and the card's Message button opens the chat
    await page.locator(".people-grid").first().getByRole("link", { name: "Message" }).click();
    await page.waitForURL(new RegExp("chat\\.html\\?id=" + MATCHES[1].id));
    await page.goto(pageUrl("people.html"));
    assert.match(await page.locator(".people-tile").first().getAttribute("href"), new RegExp(MATCHES[1].id));
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test("Given familiar faces and no matches, Then the tab points to the full list, where they sit at the bottom and can be added", async () => {
  const { page, errors, close } = await openPhone({ connections: [], commitments: SHARED });
  try {
    await page.waitForSelector("text=No matches yet");
    assert.equal(await page.getByText("Familiar faces").count(), 0, "not on the tab");
    await page.getByRole("link", { name: "Full list" }).click();
    await page.waitForURL(/people\.html\?view=all/);
    assert.deepEqual(await page.locator(".section-title").allInnerTexts(), ["Familiar faces"]);
    const before = await page.locator("[data-add]").count();
    assert.ok(before >= 1, "at least one familiar face");
    const id = await page.locator("[data-add]").first().getAttribute("data-add");
    await page.locator("[data-add]").first().click();
    await page.waitForFunction((pid) => Empower.store.getConnections().some((k) => k.personId === pid), id);
    await page.waitForLoadState("load");
    await page.waitForFunction((pid) => !document.querySelector('[data-add="' + pid + '"]'), id);
    assert.match(page.url(), /view=all/, "adding keeps you on the full list");
    assert.deepEqual(errors, []);
  } finally { await close(); }
});
