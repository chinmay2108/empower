/* The rendered-value audit (docs/design-double-check.md, "Render").

   scan(page) opens nothing: it reads the computed style of every element on the
   page the browser is showing, and lists each value that is not exactly one token
   from css/design-system.css. auditPage(page, { widths }) does that at each width
   and returns only what is neither a token nor an explained case.

   Explained cases are recognised by rule, each with its reason (REASONS below),
   never by a list of values seen on a screen:
     joined shadows  a shadow whose every part is a shadow token
     token sum       a spacing that is two tokens added (plus the phone's safe-area
                     inset), and the stylesheet says so with a calc() for that element
     auto margin     a margin the stylesheet sets to auto, which the browser turns into pixels
   Everything else is a finding.

   Used by tests/browser/render-audit.system.test.js and tests/browser/agent.system.test.js,
   and by docs/design-double-check-render.js, which crawls the app with it. */

const SETTLE_MS = 350; // let layout, media queries and entrance animations finish

/* Runs inside the page (so it cannot use anything from this file). */
function scanInPage() {
  const REASONS = {
    joinedShadows: "a shadow made of shadow tokens joined with a comma",
    tokenSum: "two tokens added in a calc() in the stylesheet, with the phone's safe-area inset if any",
    autoMargin: "a margin the stylesheet sets to auto; the browser resolves it to pixels"
  };

  const vars = {};
  const rules = []; // every style rule, with the sheet's grouping (media queries) flattened
  const walk = (list) => {
    for (const rule of list) {
      if (rule.styleSheet) { try { walk(rule.styleSheet.cssRules); } catch (e) { /* unreadable sheet */ } continue; }
      if (rule.selectorText === ":root") { for (const name of rule.style) { if (name.startsWith("--")) vars[name] = rule.style.getPropertyValue(name).trim(); } }
      else if (rule.selectorText) rules.push(rule);
      else if (rule.cssRules) walk(rule.cssRules);
    }
  };
  for (const sheet of document.styleSheets) { try { walk(sheet.cssRules); } catch (e) { /* unreadable sheet */ } }

  // Ask the browser what each token computes to, so tokens and elements are compared in the same form.
  const probe = document.createElement("div");
  document.body.appendChild(probe);
  const computed = (property, value) => { probe.style.cssText = ""; probe.style.setProperty(property, value); return getComputedStyle(probe).getPropertyValue(property); };
  const tokens = (prefix, property) => { const found = {}; Object.keys(vars).filter((name) => name.startsWith(prefix)).forEach((name) => { found[computed(property, "var(" + name + ")")] = name; }); return found; };
  const T = {
    colour: tokens("--color-", "color"), size: tokens("--type-size-", "font-size"), weight: tokens("--type-weight-", "font-weight"),
    space: tokens("--space-", "width"), sizes: tokens("--size-", "width"), radius: tokens("--radius-", "border-top-left-radius"),
    shadow: tokens("--shadow-", "box-shadow"), duration: tokens("--motion-duration-", "transition-duration"), border: tokens("--border-width-", "width"),
  };
  const layer = {}, opacity = {};
  Object.keys(vars).forEach((name) => { if (name.startsWith("--layer-")) layer[vars[name]] = name; if (name.startsWith("--opacity-")) opacity[String(parseFloat(vars[name]))] = name; });
  const numbers = (prefix) => Object.keys(vars).filter((name) => name.startsWith(prefix)).map((name) => parseFloat(vars[name]));
  const letterSpacing = numbers("--type-letter_spacing-"), lineHeight = numbers("--type-line_height-");
  const insets = ["top", "bottom"].map((side) => parseFloat(computed("padding-top", "env(safe-area-inset-" + side + ", 0px)")) || 0);
  probe.remove();

  const lengths = Object.assign({}, T.sizes, T.border, T.space);
  const lengthPx = [...new Set(Object.keys(lengths).map(parseFloat))];

  /* Splits at spaces or commas that are not inside brackets. */
  const split = (text, separator) => {
    const parts = []; let depth = 0, from = 0;
    for (let i = 0; i < text.length; i++) {
      if (text[i] === "(") depth++;
      else if (text[i] === ")") depth--;
      else if (depth === 0 && separator.test(text[i])) { if (i > from) parts.push(text.slice(from, i).trim()); from = i + 1; }
    }
    if (from < text.length) parts.push(text.slice(from).trim());
    return parts.filter(Boolean);
  };
  const shadowParts = new Set(Object.keys(T.shadow).flatMap((value) => split(value, /,/)));

  /* What the stylesheet declares for this element: [{ property, value }] over every rule that matches it. */
  const declared = (el, names) => {
    const out = [];
    for (const rule of rules) {
      let hit = false;
      try { hit = el.matches(rule.selectorText); } catch (e) { /* a selector this browser does not match */ }
      if (hit) names.forEach((name) => { const value = rule.style.getPropertyValue(name); if (value) out.push({ property: name, value }); });
    }
    return out;
  };

  /* A margin side written as auto, longhand or inside the shorthand (1 to 4 values). */
  const SIDE = { top: [0, 0, 0, 0], right: [0, 1, 1, 1], bottom: [0, 0, 2, 2], left: [0, 1, 1, 3] };
  const marginIsAuto = (el, side) => declared(el, ["margin-" + side, "margin"]).some((d) => {
    if (d.property !== "margin") return d.value.trim() === "auto";
    const parts = split(d.value, /\s/);
    return parts.length > 0 && parts.length <= 4 && parts[SIDE[side][parts.length - 1]] === "auto";
  });

  /* The reason a spacing value that is not one token is still fine, or null. */
  const explainSpacing = (el, property, value) => {
    const side = property.endsWith("top") ? "top" : "bottom";
    if (property.startsWith("margin") && marginIsAuto(el, side)) return REASONS.autoMargin;
    const family = property.startsWith("padding") ? "padding" : property.startsWith("margin") ? "margin" : "gap";
    const written = declared(el, [property, family, family + "-block", family + "-block-" + (side === "top" ? "start" : "end")]);
    if (!written.some((d) => d.value.includes("calc("))) return null;
    const px = Math.abs(parseFloat(value));
    const inset = insets[side === "top" ? 0 : 1];
    const sums = [];
    lengthPx.forEach((a) => { sums.push(a + inset); lengthPx.forEach((b) => sums.push(a + b, a + b + inset)); });
    return sums.some((sum) => Math.abs(sum - px) < 0.01) ? REASONS.tokenSum : null;
  };

  const explainShadow = (value) => {
    const parts = split(value, /,/);
    return parts.length > 1 && parts.every((part) => shadowParts.has(part)) ? REASONS.joinedShadows : null;
  };

  const off = {}, used = {}, explained = {};
  let count = 0;
  const note = (category, value, el, reason) => {
    if (reason) { explained[reason] = (explained[reason] || 0) + 1; return; }
    const key = category + " | " + value;
    const cls = el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className;
    (off[key] = off[key] || { category, value, n: 0, example: el.tagName.toLowerCase() + "." + String(cls).split(" ").slice(0, 2).join(".") }).n++;
  };
  const hit = (map, value) => { if (map[value]) { used[map[value]] = 1; return true; } return false; };

  document.querySelectorAll("body *").forEach((el) => {
    if (/^(SCRIPT|STYLE|OPTION|PATH|CIRCLE|RECT|LINE|G|DEFS|LINK|META)$/i.test(el.tagName)) return;
    const s = getComputedStyle(el);
    if (s.display === "none") return;
    count++;
    ["color", "background-color", "border-top-color", "outline-color"].forEach((property) => {
      const value = s.getPropertyValue(property);
      if (property === "border-top-color" && s.borderTopWidth === "0px") return;
      if (property === "outline-color" && s.outlineStyle === "none") return;
      if (value === "rgba(0, 0, 0, 0)") return;
      if (!hit(T.colour, value)) note("colour (" + property + ")", value, el);
    });
    const hasText = [...el.childNodes].some((child) => child.nodeType === 3 && child.textContent.trim());
    if (hasText) {
      if (!hit(T.size, s.fontSize)) note("text size", s.fontSize, el);
      if (!hit(T.weight, s.fontWeight)) note("text weight", s.fontWeight, el);
      if (s.lineHeight === "normal") note("line height", "normal", el);
      else { const ratio = parseFloat(s.lineHeight) / parseFloat(s.fontSize); if (!lineHeight.some((x) => Math.abs(x - ratio) < 0.02)) note("line height ratio", ratio.toFixed(2), el); }
      if (s.letterSpacing !== "normal") { const em = parseFloat(s.letterSpacing) / parseFloat(s.fontSize); if (!letterSpacing.some((x) => Math.abs(x - em) < 0.005)) note("letter spacing (em)", em.toFixed(3), el); }
    }
    ["padding-top", "padding-right", "padding-bottom", "padding-left", "margin-top", "margin-bottom", "row-gap", "column-gap"].forEach((property) => {
      const value = s.getPropertyValue(property);
      if (value === "0px" || value === "auto" || value === "normal" || hit(lengths, value)) return;
      if (value.startsWith("-") && hit(lengths, value.slice(1))) return;
      note("spacing (" + property.replace(/-(top|right|bottom|left)/, "") + ")", value, el, explainSpacing(el, property, value));
    });
    const radius = s.borderTopLeftRadius;
    if (radius !== "0px" && radius !== "50%" && !hit(T.radius, radius)) note("corner radius", radius, el);
    if (s.boxShadow !== "none" && !hit(T.shadow, s.boxShadow)) note("shadow", s.boxShadow.slice(0, 80), el, explainShadow(s.boxShadow));
    s.transitionDuration.split(", ").forEach((value) => { if (value !== "0s" && !hit(T.duration, value)) note("motion duration", value, el); });
    if (s.animationName !== "none") s.animationDuration.split(", ").forEach((value) => { if (!hit(T.duration, value)) note("animation duration", value, el); });
    if (s.zIndex !== "auto" && !hit(layer, s.zIndex)) note("layer", s.zIndex, el);
    if (s.opacity !== "1" && !hit(opacity, String(parseFloat(s.opacity)))) note("opacity", s.opacity, el);
    if (s.borderTopWidth !== "0px" && !hit(T.border, s.borderTopWidth)) note("border width", s.borderTopWidth, el);
  });
  const links = [...document.querySelectorAll("a[href]")].map((a) => a.href).filter((href) => href.startsWith(location.origin) && !/components\.html|prototype|#/.test(href));
  return { off: Object.values(off), explained, count, links, tokensRead: Object.keys(vars).length, used: Object.keys(used) };
}

/* One reading of the page as it is now, at the current width:
   { off: [{ category, value, n, example }], explained: { reason: count }, count, links, tokensRead, used }. */
function scan(page) {
  return page.evaluate(scanInPage);
}

/* The values on screen that are not exactly one token and not an explained case, at each width:
   [{ width, category, value, count, example }]. Empty means the page is clean. */
async function auditPage(page, options) {
  const widths = (options && options.widths) || [390, 1280];
  const found = [];
  for (const width of widths) {
    await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
    await page.waitForTimeout(SETTLE_MS);
    (await scan(page)).off.forEach((row) => found.push({ width, category: row.category, value: row.value, count: row.n, example: row.example }));
  }
  return found;
}

module.exports = { auditPage, scan, SETTLE_MS };
