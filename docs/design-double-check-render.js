/*
 * The render pass for docs/design-double-check.md.
 *
 * It opens every screen it can reach, as the sample user from Me > Demo tools, reads the computed style of every
 * element, and lists each value that is not exactly one token from css/design-system.css. It changes nothing.
 * The rules live in tests/browser/render-audit.js (one source); the same rules run in the tests, on single pages.
 *
 * How to run, from the repository root (needs the dev tools: npm install, then npx playwright install chromium):
 *   node docs/design-double-check-render.js
 * It serves the repository itself and prints the report at 390 and 1280 wide.
 *
 * Reading the result: a value listed here is a finding unless the audit explains it by rule: two tokens joined (a
 * shadow of shadow tokens, a calc() of two tokens plus the phone's safe area) and "auto" margins show up as numbers
 * no single token holds; they are counted under "explained", with the reason. Anything else does not trace back to
 * tokens: trace it to its recipe.
 */

const { pageUrl, openWith } = require("../tests/browser/helpers.js");
const { scan, SETTLE_MS } = require("../tests/browser/render-audit.js");
const { sampleUser } = require("../tests/contract/sample-user.js");

const WIDTHS = [[390, 844], [1280, 900]];
const START = ["index.html", "pages/onboarding.html", "pages/lab.html", "pages/browse.html", "pages/thread.html"];
const PER_PAGE = 5; // how many different addresses of one page (different groups, people) to open
const MAX_SCREENS = 80;

async function crawl(page, root, width, height) {
  await page.setViewportSize({ width, height });
  const seen = new Set(), queue = START.map((p) => root + p), perPage = {}, found = {}, usedTokens = {}, explained = {};
  let elements = 0, tokensRead = 0;
  while (queue.length && seen.size < MAX_SCREENS) {
    const url = queue.shift();
    if (seen.has(url)) continue;
    const name = url.replace(root, "").split("?")[0];
    perPage[name] = (perPage[name] || 0) + 1;
    if (perPage[name] > PER_PAGE) continue;
    seen.add(url);
    try { await page.goto(url); await page.waitForTimeout(SETTLE_MS); } catch (e) { continue; }
    const result = await scan(page);
    elements += result.count; tokensRead = result.tokensRead;
    result.used.forEach((token) => { usedTokens[token] = 1; });
    Object.keys(result.explained).forEach((reason) => { explained[reason] = (explained[reason] || 0) + result.explained[reason]; });
    result.links.forEach((link) => { if (!seen.has(link)) queue.push(link); });
    result.off.forEach((row) => {
      const key = row.category + " | " + row.value;
      const entry = found[key] = found[key] || { n: 0, example: row.example, pages: new Set() };
      entry.n += row.n; entry.pages.add(name.split("/").pop());
    });
  }
  return {
    screens: seen.size, elements, tokensRead, tokensSeenAtRest: Object.keys(usedTokens).length,
    explained: Object.keys(explained).map((reason) => reason + "  x" + explained[reason]),
    notOneToken: Object.keys(found).sort().map((key) => key + "  x" + found[key].n + "  e.g. " + found[key].example + "  [" + [...found[key].pages].slice(0, 3).join(", ") + "]"),
  };
}

async function main() {
  const { page, close } = await openWith(sampleUser("maya", new Date()));
  page.setDefaultTimeout(4000);
  try {
    const root = new URL(pageUrl("index.html")).origin + "/";
    const report = {};
    for (const [width, height] of WIDTHS) report[width + " wide"] = await crawl(page, root, width, height);
    console.log(JSON.stringify(report, null, 2));
  } finally { await close(); }
}

if (require.main === module) main().catch((err) => { console.error(err); process.exit(1); });
module.exports = { crawl };
