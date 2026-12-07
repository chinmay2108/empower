/* Build weekly group pictures: event-page photo first, OpenRouter image second.
   node scripts/build_group_images.js [--no-ai] [--ai] [--only g01,g02]
   Existing mapped pictures are kept, including when --only selects a subset.
   --ai skips the event page and makes an AI picture for the selected groups (for event
   images that are logos, text banners or off-topic). AI pictures are saved as JPEG. */
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const groups = require("../data/groups.js");
const ROOT = path.resolve(__dirname, "..");
const MANIFEST = path.join(ROOT, "data/group-images.js");
const MODEL = "google/gemini-3.1-flash-image";
const USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function isLogoURL(url) {
  return /logo|icon|favicon|avatar/i.test(url);
}

function decodeEntities(text) {
  const named = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">" };
  return text.replace(/&(#x[0-9a-f]+|#\d+|amp|quot|apos|lt|gt);/gi, (entity, name) => {
    if (name[0] !== "#") return named[name.toLowerCase()];
    const number = name[1].toLowerCase() === "x" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return number > 0 && number <= 0x10ffff ? String.fromCodePoint(number) : entity;
  });
}

function parsePageImage(html, pageURL) {
  const candidates = [];
  const markup = html.replace(/<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "");
  for (const tag of markup.match(/<meta\b[^>]*>/gi) || []) {
    const attributes = {};
    const attribute = /([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
    for (const match of tag.matchAll(attribute)) {
      attributes[match[1].toLowerCase()] = decodeEntities(match[2] ?? match[3] ?? match[4]);
    }
    const name = (attributes.property || attributes.name || "").toLowerCase();
    if (["og:image", "twitter:image"].includes(name) && attributes.content) {
      try {
        const url = new URL(attributes.content, pageURL);
        if (["http:", "https:"].includes(url.protocol) && !isLogoURL(url.href)) {
          candidates.push({ url: url.href, tag: name });
        }
      } catch (_) { /* Invalid metadata is not an image. */ }
    }
  }
  return candidates.find((candidate) => candidate.tag === "og:image") || candidates[0] || null;
}

function buildPrompt(group) {
  return `Create a candid, photographic, warm-lit scene of this weekly activity in New York. ` +
    `Title: ${group.name}. Activity: ${group.description} Venue: ${group.venue}. Category: ${group.category}. ` +
    `Show the activity at this kind of venue, welcoming and realistic, with a wide 16:9 composition, ` +
    `no text, no logos, no recognizable faces (use distant people or views from behind).`;
}

function imageExtension(bytes) {
  if (bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) return "png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
  if (/^GIF8[79]a$/.test(bytes.toString("ascii", 0, 6))) return "gif";
  if (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") return "webp";
  return null;
}

function decodeImageDataURL(url) {
  const match = typeof url === "string" && url.match(/^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/);
  if (!match || match[1].length % 4 !== 0) throw new Error("Expected a base64 PNG image data URL.");
  const bytes = Buffer.from(match[1], "base64");
  if (bytes.toString("base64") !== match[1] || imageExtension(bytes) !== "png") {
    throw new Error("Invalid PNG image data.");
  }
  return bytes;
}

async function eventPhoto(group) {
  const page = await fetch(group.source, {
    headers: { "User-Agent": USER_AGENT, Accept: "text/html" }, signal: AbortSignal.timeout(10000)
  });
  if (!page.ok) throw new Error("event page HTTP " + page.status);
  const image = parsePageImage(await page.text(), page.url);
  if (!image) throw new Error("no usable og:image or twitter:image");
  const response = await fetch(image.url, {
    headers: { "User-Agent": USER_AGENT, Accept: "image/*" }, signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) throw new Error("event image HTTP " + response.status);
  if (isLogoURL(response.url)) throw new Error("event image redirects to a logo/icon");
  const bytes = Buffer.from(await response.arrayBuffer());
  const ext = imageExtension(bytes);
  if (!/^image\//i.test(response.headers.get("content-type") || "") || !ext || bytes.length < 20 * 1024) {
    throw new Error("event image is not a supported image of at least 20 KB");
  }
  return { bytes, ext, from: `event page (${image.tag}) ${image.url}` };
}

async function aiPhoto(group) {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error("OPENROUTER_API_KEY is unset; AI is needed for " + group.id + ". Set it or use --no-ai.");
  const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
    body: JSON.stringify({ model: MODEL, modalities: ["image", "text"],
      messages: [{ role: "user", content: buildPrompt(group) }] }),
    signal: AbortSignal.timeout(120000)
  });
  // Do not echo provider response bodies: errors must never expose credentials.
  if (!response.ok) throw new Error("OpenRouter image request HTTP " + response.status);
  const result = await response.json();
  const url = result.choices?.[0]?.message?.images?.[0]?.image_url?.url;
  return { bytes: decodeImageDataURL(url), ext: "png", from: "AI: " + MODEL };
}

function writeManifest(images) {
  const ordered = {};
  for (const group of groups) if (images[group.id]) ordered[group.id] = images[group.id];
  fs.writeFileSync(MANIFEST, "/* Generated by scripts/build_group_images.js; paths are relative to img/. */\n" +
    'var Empower = typeof window !== "undefined" ? (window.Empower = window.Empower || {}) : {};\n\n' +
    "Empower.GROUP_IMAGES = " + JSON.stringify(ordered, null, 2) + ";\n\n" +
    'if (typeof module !== "undefined") { module.exports = Empower.GROUP_IMAGES; }\n');
}

async function main(args = process.argv.slice(2)) {
  let noAI = false;
  let forceAI = false;
  let only = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--no-ai") noAI = true;
    else if (args[i] === "--ai") forceAI = true;
    else if (args[i] === "--only" && args[i + 1]) only = args[++i].split(",");
    else throw new Error("Usage: node scripts/build_group_images.js [--no-ai] [--ai] [--only g01,g02]");
  }
  if (only && only.some((id) => !groups.some((group) => group.id === id))) {
    throw new Error("--only must contain known group IDs, separated by commas.");
  }
  const selected = groups.filter((group) => !only || only.includes(group.id));
  const images = fs.existsSync(MANIFEST) ? require(MANIFEST) : {};
  fs.mkdirSync(path.join(ROOT, "img/groups"), { recursive: true });
  const hasSips = spawnSync("sips", ["--version"], { stdio: "ignore" }).status === 0;
  const needsAI = [];
  for (const group of selected) {
    if (!forceAI && images[group.id] && fs.existsSync(path.join(ROOT, "img", images[group.id].file))) {
      console.log(group.id + ": keeping " + images[group.id].file);
      continue;
    }
    let photo;
    try {
      if (forceAI) throw new Error("--ai: event page skipped");
      photo = await eventPhoto(group);
    } catch (error) {
      console.log(group.id + ": " + error.message);
      if (noAI) { needsAI.push(group.id); continue; }
      photo = await aiPhoto(group);
    }
    const ext = photo.ext === "png" && hasSips ? "jpg" : photo.ext;
    const file = "groups/" + group.id + "." + ext;
    const destination = path.join(ROOT, "img", file);
    fs.writeFileSync(destination, photo.bytes);
    if (hasSips) {
      const resized = spawnSync("sips", ["-s", "format", ext === "png" ? "png" : "jpeg", "-s", "formatOptions", "80", "-Z", "1200", destination], { stdio: "ignore" });
      if (resized.status !== 0) throw new Error("sips could not resize " + file);
    }
    images[group.id] = { file, from: photo.from };
    // Save after each success so a later provider failure never loses fetched work.
    writeManifest(images);
    console.log(group.id + ": saved " + file + " (" + photo.from + ")");
  }
  writeManifest(images);
  console.log("Need AI: " + (needsAI.join(", ") || "none in this selection"));
}

if (require.main === module) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
module.exports = { parsePageImage, isLogoURL, buildPrompt, decodeImageDataURL };
