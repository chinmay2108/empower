"""Give every synthetic person a face that fits their first name, using the
faces already in img/people/.

Run this after scripts/generate_population.py: regenerating the population
changes people's names, but the photo files stay the same, so the faces have
to be matched again. No new images are made.

How it matches, in id order, with no face used twice:
  - a woman's name (scripts/name_genders.json "women") gets a woman's face
  - a name that works either way ("either") gets whatever face is left,
    women's faces first while there are more of them
  - every other name gets a man's face
Each face's gender is in data/faces.json. Writes data/photos.js.

Run from the repo root:
  python3 scripts/match_photos.py
"""

import json
import subprocess

NAMES = json.load(open("scripts/name_genders.json"))
WOMEN = set(NAMES["women"])
EITHER = set(NAMES["either"])


def load_population():
    out = subprocess.check_output(["node", "-e", "console.log(JSON.stringify(require('./data/population.js')))"])
    return json.loads(out)


def main():
    faces = json.load(open("data/faces.json"))["faces"]
    pools = {"F": sorted(f for f, s in faces.items() if s == "F"),
             "M": sorted(f for f, s in faces.items() if s == "M")}
    people = load_population()

    # Names that need a particular face go first, so "either" names can't use them up.
    photos = {}
    for person in people:
        first = person["name"].split()[0]
        if first in EITHER:
            continue
        pool = pools["F"] if first in WOMEN else pools["M"]
        if pool:
            photos[person["id"]] = pool.pop(0)
    for person in people:
        if person["name"].split()[0] not in EITHER:
            continue
        pool = pools["F"] if len(pools["F"]) >= len(pools["M"]) else pools["M"]
        if pool:
            photos[person["id"]] = pool.pop(0)

    ordered = {p["id"]: photos[p["id"]] for p in people if p["id"] in photos}
    header = open("data/photos.js").read().split("Empower.PHOTOS =")[0]
    with open("data/photos.js", "w") as f:
        f.write(header + "Empower.PHOTOS = " + json.dumps(ordered) + ";\n\n"
                'if (typeof module !== "undefined") { module.exports = Empower.PHOTOS; }\n')
    print("faces matched:", len(ordered), "of", len(people))


if __name__ == "__main__":
    main()
