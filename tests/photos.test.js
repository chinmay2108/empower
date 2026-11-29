/* Checks for people's photos (data/photos.js, img/people/). */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const PHOTOS = require("../data/photos.js");
const POP = require("../data/population.js");

test("every synthetic person has a photo, and every photo file exists", () => {
  POP.forEach((p) => {
    assert.ok(PHOTOS[p.id], p.id + " has no photo");
    assert.ok(fs.existsSync(path.join(__dirname, "..", "img", "people", PHOTOS[p.id])), PHOTOS[p.id]);
  });
});

test("no face is used twice", () => {
  const files = fs.readdirSync(path.join(__dirname, "..", "img", "people"));
  assert.equal(files.length, POP.length);
});

test("every face fits the person's first name (rerun scripts/match_photos.py after regenerating people)", () => {
  const names = require("../scripts/name_genders.json");
  const faces = require("../data/faces.json").faces;
  const women = new Set(names.women), either = new Set(names.either);
  const wrong = [];
  POP.forEach((p) => {
    const first = p.name.split(" ")[0];
    if (either.has(first)) return;
    const want = women.has(first) ? "F" : "M";
    if (faces[PHOTOS[p.id]] !== want) wrong.push(p.id + " " + p.name + " has a " + faces[PHOTOS[p.id]] + " face");
  });
  assert.deepEqual(wrong, []);
});

test("no two people share a face", () => {
  const files = Object.values(PHOTOS);
  assert.equal(new Set(files).size, files.length);
});
