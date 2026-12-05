/* System test: every value on screen is exactly one design token.
   Opens the real chat page (a conversation with a match, from the sample user
   that Me > Demo tools loads) at phone and desktop width and reads the computed
   style of every element (tests/browser/render-audit.js). Anything that is not
   one token and is not one of the explained cases fails the test.
   Run from the repo root:  node --test tests/browser/ */

const test = require("node:test");
const assert = require("node:assert/strict");
const { pageUrl, openWith } = require("./helpers.js");
const { auditPage } = require("./render-audit.js");
const { sampleUser } = require("../contract/sample-user.js");

const user = sampleUser("maya", new Date(), { upcoming: true }); // the real clock: the next session must not have started
const WIDTHS = [390, 1280];
const show = (found) => found.map((f) => f.width + "px wide: " + f.category + " = " + f.value + " (" + f.count + "x, e.g. " + f.example + ")");

/* Found on the chat page when this test was written, not fixed here (not this PR's screen) and not
   allowed by name. Delete this constant, and the todo option below, when the colour is a token. */
const KNOWN_UNEXPLAINED = "colour (color) = rgb(255, 255, 255) on 4 elements at 390 and at 1280 wide: the two " +
  "button.composer__send buttons (mic and voice-note send) and the svg inside each, which have no text colour of their own";

test("chat.html at 390 and 1280 wide shows only design-token values", { todo: KNOWN_UNEXPLAINED }, async () => {
  const { page, errors, close } = await openWith(user);
  try {
    await page.goto(pageUrl("chat.html?id=" + user.connections[0].personId));
    await page.waitForSelector(".chat");
    const found = await auditPage(page, { widths: WIDTHS });
    assert.deepEqual(show(found), []);
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test("the audit flags a raw value, and explains the three allowed cases by rule", async () => {
  const { page, close } = await openWith(user);
  try {
    await page.goto(pageUrl("chat.html?id=" + user.connections[0].personId));
    await page.waitForSelector(".chat");
    const counts = (found) => new Map(found.map((f) => [f.category + " = " + f.value, f.count]));
    const before = counts(await auditPage(page, { widths: [390] }));
    const tokens = await page.evaluate(() => {
      const names = [];
      const walk = (list) => { for (const rule of list) {
        if (rule.styleSheet) walk(rule.styleSheet.cssRules); // css/styles.css imports the design system
        else if (rule.selectorText === ":root") for (const n of rule.style) if (n.startsWith("--")) names.push(n);
      } };
      for (const sheet of document.styleSheets) walk(sheet.cssRules);
      const px = (name) => { const el = document.createElement("div"); el.style.width = "var(" + name + ")"; document.body.appendChild(el); const w = parseFloat(getComputedStyle(el).width); el.remove(); return w; };
      const lengths = names.filter((n) => /^--(space|size|border-width)-/.test(n)).map(px);
      const space = names.filter((n) => n.startsWith("--space-") && px(n) > 0);
      // Two space tokens whose sum is not itself a token, so the sum can only be a calc().
      const pair = [];
      space.forEach((a) => space.forEach((b) => { if (!pair.length && !lengths.includes(px(a) + px(b))) pair.push(a, b); }));
      return { shadows: names.filter((n) => n.startsWith("--shadow-")), pair };
    });
    await page.addStyleTag({ content: `
      .probe { display: flex; flex-direction: column; min-height: 200px; }
      .probe-raw { padding: 13px; border-radius: 11px; }
      .probe-shadows { box-shadow: var(${tokens.shadows[0]}), var(${tokens.shadows[1]}); }
      .probe-sum { padding-top: calc(var(${tokens.pair[0]}) + var(${tokens.pair[1]})); }
      .probe-auto { margin-top: auto; }` });
    await page.evaluate(() => {
      document.body.insertAdjacentHTML("beforeend", '<div class="probe"><div class="probe-raw">raw</div><div class="probe-shadows">shadows</div>' +
        '<div class="probe-sum">sum</div><div class="probe-auto">auto</div><div class="probe-lookalike">lookalike</div></div>');
    });
    // A raw value that happens to equal the sum of two tokens, written without a calc(), is still a raw value.
    const sum = await page.evaluate(() => getComputedStyle(document.querySelector(".probe-sum")).paddingTop);
    await page.addStyleTag({ content: ".probe-lookalike { padding-top: " + sum + "; }" });
    const after = counts(await auditPage(page, { widths: [390] }));
    const added = [...after].filter(([key, n]) => n > (before.get(key) || 0)).map(([key]) => key).sort();
    assert.deepEqual(added, ["corner radius = 11px", "spacing (padding) = 13px", "spacing (padding) = " + sum].sort());
  } finally { await close(); }
});
