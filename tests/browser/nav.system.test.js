const test = require("node:test");
const assert = require("node:assert/strict");
const { pageUrl, PROFILE, openWith } = require("./helpers.js");

async function openPhone(path) {
  const opened = await openWith({ profile: PROFILE });
  await opened.page.setViewportSize({ width: 390, height: 844 });
  await opened.page.route("**/*", (route) => new URL(route.request().url()).hostname === "127.0.0.1"
    ? route.continue() : route.abort());
  await opened.page.goto(pageUrl(path));
  return opened;
}

test("bottom nav has five icon-only links with accessible names", async () => {
  const { page, close } = await openPhone("events.html");
  try {
    const links = page.locator("#nav a");
    assert.equal(await links.count(), 5);
    assert.deepEqual(await links.evaluateAll((items) => items.map((item) => item.getAttribute("aria-label"))),
      ["Home", "This week", "Talk to your agent", "People", "Me"]);
    assert.deepEqual(await links.allInnerTexts(), ["", "", "", "", ""]);
    assert.equal(await links.locator('svg[aria-hidden="true"]').count(), 5);
  } finally { await close(); }
});

test("the centre agent button opens Nova and is a larger filled circle", async () => {
  const { page, close } = await openPhone("events.html");
  try {
    const centre = page.locator("#nav a").nth(2);
    assert.match(await centre.getAttribute("href"), /(?:^|\/)agent\.html$/);
    assert.ok(await centre.evaluate((el) => el.classList.contains("nav__agent")));
    const shape = await centre.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const icon = el.querySelector("svg").getBoundingClientRect();
      const style = getComputedStyle(el);
      return { width: rect.width, height: rect.height, icon: icon.width,
        radius: style.borderRadius, fill: style.backgroundColor };
    });
    assert.equal(shape.width, shape.height);
    assert.ok(shape.width >= 52 && shape.width <= 56);
    assert.ok(shape.width > shape.icon);
    assert.equal(shape.radius, "50%");
    assert.notEqual(shape.fill, "rgba(0, 0, 0, 0)");
    await centre.click();
    await page.waitForURL(/\/pages\/agent\.html$/);
    assert.equal(await page.locator('#nav a[aria-current="page"]').getAttribute("aria-label"), "Talk to your agent");
  } finally { await close(); }
});

test("Nova keeps its nav below the composer and its latest message above both", async () => {
  const { page, errors, close } = await openPhone("agent.html");
  try {
    assert.equal(await page.locator("#nav").count(), 1);
    assert.equal(await page.locator("#nav a").count(), 5);
    assert.equal(await page.locator('#nav a[aria-current="page"]').getAttribute("aria-label"), "Talk to your agent");
    const box = page.getByRole("textbox", { name: "Message Nova", exact: true });
    for (let i = 0; i < 4; i++) {
      await box.fill("/error");
      await box.press("Enter");
      await page.getByRole("alert").nth(i).waitFor();
      await page.getByRole("button", { name: "Send", exact: true }).waitFor({ state: "visible" });
    }
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    const layout = await page.evaluate(() => ({
      nav: document.getElementById("nav").getBoundingClientRect().toJSON(),
      composer: document.getElementById("agent-composer").getBoundingClientRect().toJSON(),
      last: document.getElementById("agent-log").lastElementChild.getBoundingClientRect().toJSON()
    }));
    assert.ok(layout.nav.height > 0 && layout.nav.bottom <= 844);
    assert.ok(layout.composer.bottom <= layout.nav.top, JSON.stringify(layout));
    assert.ok(layout.last.bottom <= layout.composer.top, JSON.stringify(layout));
    assert.ok(layout.last.top >= 0, JSON.stringify(layout));
    assert.deepEqual(errors, []);
  } finally { await close(); }
});
