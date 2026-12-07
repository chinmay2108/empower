/* Acceptance test for the agent chat screen (pages/agent.html), written before the screen.
   It is skipped while pages/agent.html does not exist, and switches on by itself when the page lands.
   It drives the screen the way the scenarios in the agent screen brief do, against the stub in js/agent.js
   (the real timing: about a second of thinking, then 40 ms a word), and checks what a person would see.
   Run from the repo root:  node --test tests/browser/

   DOM contract. Elements are found by accessible role and name. These ten are the only names the screen has
   to provide; everything else is found by the tag or class its design-system recipe already gives it.
   The same list is in docs/mechanics.md, under "Agent: Empower.agent".
     1. The conversation:  role="log", accessible name "Conversation".
     2. Each message in it:  role="article", accessible name "You" (the user's) or "Nova" (the agent's).
     3. The starter prompts:  role="group", accessible name "Suggestions", holding one button per prompt,
        each named exactly as Empower.agent.suggestions() gives it.
     4. The message box:  a <textarea>, accessible name "Message Nova".
     5. The send button:  accessible name "Send"; disabled while the box is empty.
     6. The stop button:  accessible name "Stop"; in the send button's place while a reply streams.
     7. The working indicator (the existing typing dots, bubble--typing):  aria-label "Nova is typing".
     8. The thinking block:  a native <details> inside the agent's message; its <summary> reads "Thinking…"
        while it fills, then "Thought for Ns" (N seconds) once the answer starts.
     9. The error:  role="alert" with the error message, holding a button named "Retry".
    10. The Nova star beside the heading on the People screen (pages/people.html), where the chats
        are:  a link whose accessible name starts with "Nova", to pages/agent.html?ask=<text>; the
        text shows as the empty message box's placeholder.
   Cards are links inside the agent's message: an event card links to an .html page and holds the group's
   img.event-art; a friend card links to person.html?id=<personId> and holds the .avatar; a progress card
   holds .stat elements. */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { pageUrl, openWith } = require("./helpers.js");
const { auditPage } = require("./render-audit.js");
const { sampleUser } = require("../contract/sample-user.js");

const exists = fs.existsSync(path.resolve(__dirname, "..", "..", "pages", "agent.html"));
const maybe = { skip: exists ? false : "pages/agent.html does not exist yet" };
const user = sampleUser("maya", new Date(), { upcoming: true }); // the real clock: the next session must not have started

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* Polls until check() gives something truthy, and returns it. */
async function eventually(check, what, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const found = await check();
    if (found) return found;
    await pause(40);
  }
  assert.fail("timed out waiting for " + what);
}

/* Opens the agent screen with this saved data, and the ways to find things on it. */
async function openAgent(data) {
  const opened = await openWith(data);
  const { page, errors } = opened;
  page.on("console", (m) => { if (m.type() === "error" && !/favicon/.test(m.location().url)) errors.push("console: " + m.text()); });
  await page.goto(pageUrl("agent.html"));
  const log = page.getByRole("log", { name: "Conversation" });
  await log.waitFor();
  const s = {
    ...opened, log,
    mine: log.getByRole("article", { name: "You", exact: true }),
    agent: log.getByRole("article", { name: "Nova", exact: true }),
    suggestions: page.getByRole("group", { name: "Suggestions", exact: true }).getByRole("button"),
    box: page.getByRole("textbox", { name: "Message Nova", exact: true }),
    send: page.getByRole("button", { name: "Send", exact: true }),
    stop: page.getByRole("button", { name: "Stop", exact: true }),
    typing: page.locator('[aria-label="Nova is typing"]'),
    alert: page.getByRole("alert")
  };
  s.thinking = () => s.agent.last().locator("details");
  /* The words of the agent's latest reply: its message without the thinking block, cards and buttons. */
  s.replyText = () => s.agent.last().evaluate((el) => {
    const copy = el.cloneNode(true);
    copy.querySelectorAll("details, a, button, .stat, .stat-row").forEach((n) => n.remove());
    return copy.textContent.replace(/\s+/g, " ").trim();
  });
  s.idle = async () => !(await s.stop.isVisible()) && !(await s.typing.isVisible());
  return s;
}

/* Types a message, sends it with Enter, and waits until the reply has ended. */
async function ask(s, text) {
  const replies = await s.agent.count();
  await s.box.fill(text);
  await s.box.press("Enter");
  await eventually(async () => (await s.agent.count()) > replies && (await s.idle()), "the reply to " + JSON.stringify(text));
}

const nextSession = (page) => page.evaluate(() => {
  const next = Empower.logic.nextCommitment(Empower.store.getCommitments(), Empower.clock.now());
  return { id: next.id, group: Empower.store.getGroup(next.groupId).name };
});

test("the Nova star on People opens the agent, ready for a question about your people", maybe, async () => {
  const { page, errors, close } = await openWith(user);
  try {
    await page.goto(pageUrl("people.html"));
    assert.equal(await page.locator(".people-row", { hasText: "Nova" }).count(), 0, "no Nova row in the chat list");
    await page.getByRole("link", { name: /^Nova/ }).first().click();
    await page.waitForURL(/agent\.html/);
    await page.getByRole("log", { name: "Conversation" }).waitFor();
    assert.equal(await page.getByRole("textbox", { name: "Message Nova" }).getAttribute("placeholder"), "I have a question about my people");
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test("an empty conversation says hello and offers 3 or 4 starters that match the agent's own", maybe, async () => {
  const s = await openAgent(user);
  try {
    assert.match(await s.log.innerText(), /\b(hi|hello|hey)\b/i);
    const shown = await s.suggestions.allInnerTexts();
    assert.ok(shown.length === 3 || shown.length === 4, "starters: " + shown.length);
    const offered = await s.page.evaluate(() => Empower.agent.suggestions());
    assert.deepEqual(shown.map((t) => t.trim()).sort(), offered.slice().sort());
    assert.equal(await s.agent.count(), 0);
    assert.deepEqual(s.errors, []);
  } finally { await s.close(); }
});

test("a starter sends: dots, then a thinking block that fills and closes, then the reply streams, then the event card", maybe, async () => {
  const s = await openAgent(user);
  try {
    const expected = await nextSession(s.page);
    await s.suggestions.first().click();
    assert.equal((await s.mine.last().textContent()).trim(), (await s.page.evaluate(() => Empower.agent.suggestions()))[0]);

    await eventually(() => s.typing.isVisible(), "the typing dots");
    const dots = s.typing.locator("span");
    assert.equal(await dots.count(), 3);

    const block = s.thinking();
    await eventually(async () => (await block.count()) === 1 && (await block.evaluate((el) => el.textContent.replace(el.querySelector("summary").textContent, "").trim().length)) > 0, "the thinking block to fill");
    assert.equal(await block.evaluate((el) => el.open), true, "open while it fills");
    assert.match(await block.locator("summary").textContent(), /Thinking/);

    await eventually(async () => /^Thought for/.test((await block.locator("summary").textContent()).trim()), "'Thought for' once the answer starts");
    assert.equal(await block.evaluate((el) => el.open), false, "closed once the answer starts");

    const first = await eventually(async () => (await s.replyText()).length > 0 && (await s.replyText()), "the first words");
    assert.equal(await s.stop.isVisible(), true, "Stop while it streams");
    assert.equal(await s.send.isVisible(), false, "Stop takes the place of Send");
    await pause(150);
    assert.ok((await s.replyText()).length > first.length, "the reply streams in");

    await eventually(() => s.idle(), "the reply to end");
    assert.equal(await s.send.isVisible(), true);
    assert.ok((await s.replyText()).includes(expected.group), await s.replyText());

    const card = s.agent.last().locator("a", { hasText: expected.group });
    assert.equal(await card.count(), 1, "one event card for the next session");
    assert.match(await card.getAttribute("href"), /\.html/);
    const art = card.locator("img.event-art");
    assert.equal(await art.count(), 1, "the group's art");
    assert.ok(await art.evaluate((img) => img.complete && img.naturalWidth > 0), "the art loaded");

    await block.locator("summary").click();
    assert.equal(await block.evaluate((el) => el.open), true, "tapping the thinking block reopens it");
    assert.deepEqual(s.errors, []);
  } finally { await s.close(); }
});

test("asking about friends and progress shows a friend card and a progress card from real data", maybe, async () => {
  const s = await openAgent(user);
  try {
    await ask(s, "Who have I met?");
    const friendId = await s.page.evaluate(() => { const k = Empower.store.getConnections(); return k[k.length - 1].personId; });
    const friend = s.agent.last().locator('a[href*="person.html"]');
    assert.equal(await friend.count(), 1);
    assert.match(await friend.getAttribute("href"), new RegExp("id=" + friendId + "$"));
    assert.ok((await friend.locator(".avatar").count()) >= 1, "the person's photo");
    const name = await s.page.evaluate((id) => Empower.store.getPerson(id).name, friendId);
    assert.ok((await friend.textContent()).includes(name));

    await ask(s, "How am I doing?");
    assert.ok((await s.agent.last().locator(".stat").count()) >= 1, "stats in the progress card");
    assert.equal(await s.agent.last().locator("a").count(), 0);
    assert.deepEqual(s.errors, []);
  } finally { await s.close(); }
});

test("Stop mid-reply ends the streaming, keeps the partial text and brings Send back", maybe, async () => {
  const s = await openAgent(user);
  try {
    await s.suggestions.first().click();
    await eventually(async () => (await s.replyText()).length > 0 && (await s.stop.isVisible()), "words streaming");
    await s.stop.click();
    const kept = await s.replyText();
    assert.ok(kept.length > 0, "the partial reply stays");
    await eventually(() => s.idle(), "streaming to end");
    assert.equal(await s.send.isVisible(), true);
    await pause(400);
    assert.equal(await s.replyText(), kept, "nothing more streams in");
    assert.equal(await s.agent.last().locator("a, .stat").count(), 0, "no card after a stop");
    assert.equal(await s.alert.count(), 0, "a stop is not an error");
  } finally { await s.close(); }
});

test("/error shows a plain error with a Retry that tries again", maybe, async () => {
  const s = await openAgent(user);
  try {
    await s.box.fill("/error");
    await s.box.press("Enter");
    await s.alert.waitFor();
    assert.match(await s.alert.textContent(), /couldn't answer just now/i);
    assert.equal(await s.send.isVisible(), true, "the box is usable again");
    // From here the stub answers properly, as a harness that has recovered would; the screen is not told.
    await s.page.evaluate(() => {
      const real = Empower.agent.send;
      Empower.agent.send = (request, handlers) => real.call(Empower.agent, { text: "What's on this week?", history: request.history }, handlers);
    });
    await s.alert.getByRole("button", { name: "Retry" }).click();
    await eventually(async () => (await s.alert.count()) === 0 && (await s.agent.count()) >= 1 && (await s.idle()) && (await s.replyText()).length > 0, "a reply after Retry");
    assert.equal(await s.alert.count(), 0);
    assert.deepEqual(s.errors, []);
  } finally { await s.close(); }
});

test("Enter sends, Shift+Enter adds a line, and Send is disabled while the box is empty", maybe, async () => {
  const s = await openAgent(user);
  try {
    assert.equal(await s.send.isDisabled(), true, "disabled when empty");
    await s.box.click();
    await s.box.pressSequentially("line one");
    assert.equal(await s.send.isEnabled(), true);
    await s.box.press("Shift+Enter");
    await s.box.pressSequentially("line two");
    assert.equal(await s.box.inputValue(), "line one\nline two");
    assert.equal(await s.mine.count(), 0, "Shift+Enter did not send");
    await s.box.press("Enter");
    await eventually(async () => (await s.mine.count()) === 1, "the message to be sent");
    assert.equal(await s.box.inputValue(), "");
    assert.match(await s.mine.last().innerText(), /line one\s+line two/);
    await eventually(() => s.idle(), "the reply to end");
    assert.equal(await s.send.isDisabled(), true, "disabled again once the box is empty");
  } finally { await s.close(); }
});

test("typed HTML shows as literal text", maybe, async () => {
  const s = await openAgent(user);
  try {
    await ask(s, "<b>hi</b>");
    assert.equal((await s.mine.last().textContent()).trim(), "<b>hi</b>");
    assert.equal(await s.log.locator("b").count(), 0);
    assert.deepEqual(s.errors, []);
  } finally { await s.close(); }
});

test("a new user gets honest replies, no cards and no console errors", maybe, async () => {
  const s = await openAgent({});
  try {
    for (const text of ["What's on this week?", "Who have I met?", "How am I doing?"]) {
      await ask(s, text);
      assert.match(await s.replyText(), /haven't|no |not yet|nothing/i, text);
      assert.equal(await s.agent.last().locator("a, .stat").count(), 0, "no card for " + text);
    }
    assert.equal(await s.alert.count(), 0);
    assert.deepEqual(s.errors, []);
  } finally { await s.close(); }
});

test("with reduced motion on, the typing dots stand still", maybe, async () => {
  const s = await openAgent(user);
  try {
    const animation = () => s.typing.locator("span").evaluateAll((dots) => dots.map((d) => getComputedStyle(d).animationName));
    await s.box.fill("hello");
    await s.box.press("Enter");
    await eventually(() => s.typing.isVisible(), "the typing dots");
    assert.ok((await animation()).every((name) => name !== "none"), "they move normally");
    await eventually(() => s.idle(), "the reply to end");
    await s.page.emulateMedia({ reducedMotion: "reduce" });
    await s.box.fill("hello again");
    await s.box.press("Enter");
    await eventually(() => s.typing.isVisible(), "the typing dots again");
    assert.deepEqual(await animation(), ["none", "none", "none"]);
  } finally { await s.close(); }
});

test("the agent screen shows only design-token values at 390 and 1280 wide", maybe, async () => {
  const s = await openAgent(user);
  try {
    await s.suggestions.first().click();
    await eventually(() => s.idle(), "the reply and its card to be drawn");
    const found = await auditPage(s.page, { widths: [390, 1280] });
    assert.deepEqual(found.map((f) => f.width + "px wide: " + f.category + " = " + f.value + " (" + f.count + "x, e.g. " + f.example + ")"), []);
  } finally { await s.close(); }
});
