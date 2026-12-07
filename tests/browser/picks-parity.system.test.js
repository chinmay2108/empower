/* System test: the fact sheet's "SUGGESTED THIS WEEK" is exactly what the
   Events screen shows. One fixture (the sample user Rick, with a profile and
   one pass this week, so the screen shows picks) goes to both paths:
   the real pages/events.html?view=picks in Chromium, and Empower.factSheet.build in Node
   with the page's own Empower.clock.now(). Same session ids, same order.
   Sessions are made in local time, so the Node half runs in the browser's
   time zone (America/New_York, set by openWith). The page's clock is fixed
   at a Monday afternoon, when the picks in UTC differ from the picks in New
   York: without the line below, this test fails on a UTC machine (GitHub's).
   Run from the repo root:  node --test tests/browser/picks-parity.system.test.js */

process.env.TZ = "America/New_York";

const test = require("node:test");
const assert = require("node:assert/strict");
const { pageUrl, openWith } = require("./helpers.js");
const { sampleUser } = require("../contract/sample-user.js");
const factSheet = require("../../js/fact-sheet.js");
const GROUPS = require("../../data/groups.js");
const POPULATION = require("../../data/population.js");

const NOW = new Date("2026-12-07T16:00:00-05:00");

function sheet(data, now) {
  return factSheet.build({ snap: data, groups: GROUPS, population: POPULATION, localEvents: [], now, lastSeenAt: null });
}

test("the fact sheet's suggested picks are the Events screen's swipe cards, in order", async () => {
  const data = sampleUser("rick", NOW);
  data.passes = [];
  // One pass this week, on the group the sheet would pick first, so the screen has 2 picks left.
  const first = sheet(data, NOW).kinds.suggested[0];
  assert.ok(first, "the fixture must have at least one pick");
  data.passes = [{ sessionId: first.id, groupId: first.groupId, at: new Date(NOW.getTime() - 20 * 3600000).toISOString() }];

  const { page, errors, close } = await openWith(data);
  try {
    await page.clock.setFixedTime(NOW);
    await page.goto(pageUrl("events.html", "?view=picks"));
    await page.waitForSelector(".swipe-card");
    assert.match(page.url(), /\/pages\/events\.html\?view=picks$/);

    // The deck is drawn last card first; data-i is the pick's place.
    const shown = await page.$$eval(".swipe-card", (cards) => cards
      .map((c) => ({ i: Number(c.getAttribute("data-i")), session: c.getAttribute("data-session") }))
      .sort((a, b) => a.i - b.i).map((c) => c.session));
    const pageNow = new Date(await page.evaluate(() => Empower.clock.now().toISOString()));
    assert.equal(pageNow.getTime(), NOW.getTime());
    assert.ok(shown.length >= 1);

    const suggested = sheet(data, pageNow).kinds.suggested.map((s) => s.id);
    assert.deepEqual(suggested, shown);
    assert.ok(!suggested.some((id) => id.split("@")[0] === first.groupId), "the passed group is skipped");
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
});
