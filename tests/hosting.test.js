/* Hosting your own event: validation, phases, who hears about it and how
   they answer, and what check-in saves. */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const logic = require("../js/logic.js");
const people = require("../js/people.js");
const sync = require("../js/sync.js");
const POPULATION = require("../data/population.js");

const NOW = new Date("2026-12-01T12:00:00");        // a Tuesday, local time
const PROFILE = { name: "Rick", interests: ["trivia", "games", "food"], freeSlots: ["thu-eve"], createdAt: "2026-09-01T12:00:00.000Z" };
const byId = (id) => POPULATION.find((p) => p.id === id);

function fields(over) {
  return Object.assign({ title: "Games night", about: "", place: "My place", startsAt: "2026-12-03T19:00:00",
    hours: 3, audience: "friends", interest: "games", capacity: null, invitees: ["u001"] }, over);
}
const CTX = { connectionIds: ["u001", "u002"], commitments: [], hostedEvents: [] };

/* ---- validateHostedEvent ------------------------------------------------- */

test("a good event passes and comes back cleaned", () => {
  const r = logic.validateHostedEvent(fields({ title: "  Games   night ", place: " My place ", invitees: ["u001", "u001", "u002"] }), NOW, CTX);
  assert.equal(r.ok, true);
  assert.deepEqual(r.errors, {});
  assert.equal(r.value.title, "Games night");
  assert.equal(r.value.place, "My place");
  assert.deepEqual(r.value.invitees, ["u001", "u002"]);
  assert.equal(r.value.startsAt, new Date("2026-12-03T19:00:00").toISOString());
});

test("each field has its own message", () => {
  const cases = [
    [{ title: "ab" }, "title"], [{ title: "x".repeat(61) }, "title"],
    [{ place: "" }, "place"], [{ place: "x".repeat(81) }, "place"],
    [{ about: "x".repeat(281) }, "about"],
    [{ startsAt: "" }, "startsAt"], [{ startsAt: "not a date" }, "startsAt"],
    [{ startsAt: "2026-12-01T12:20:00" }, "startsAt"],          // under 30 minutes away
    [{ startsAt: "2026-11-30T19:00:00" }, "startsAt"],          // in the past
    [{ startsAt: "2027-03-05T19:00:00" }, "startsAt"],          // over 90 days
    [{ hours: 0 }, "hours"], [{ hours: 13 }, "hours"], [{ hours: 2.5 }, "hours"], [{ hours: "x" }, "hours"],
    [{ audience: "everyone" }, "audience"],
    [{ interest: "knitting" }, "interest"],
    [{ capacity: 1 }, "capacity"], [{ capacity: 201 }, "capacity"], [{ capacity: 3.5 }, "capacity"],
    [{ invitees: ["u999"] }, "invitees"],
    [{ invitees: [] }, "invitees"]
  ];
  cases.forEach(([over, field]) => {
    const r = logic.validateHostedEvent(fields(over), NOW, CTX);
    assert.equal(r.ok, false, JSON.stringify(over));
    assert.ok(r.errors[field], field + " for " + JSON.stringify(over));
    assert.equal(r.value, null);
  });
});

test("no invitees is fine once it's open to more than friends; empty capacity means no limit", () => {
  assert.equal(logic.validateHostedEvent(fields({ audience: "fof", invitees: [] }), NOW, CTX).ok, true);
  assert.equal(logic.validateHostedEvent(fields({ audience: "open", invitees: [], capacity: "" }), NOW, CTX).value.capacity, null);
  assert.equal(logic.validateHostedEvent(fields({ interest: null }), NOW, CTX).ok, true);
});

test("it can't clash with another event you host or a session you're going to", () => {
  const other = { id: "h1", title: "Dinner", startsAt: "2026-12-03T18:00:00", hours: 2, status: "planned" };
  let r = logic.validateHostedEvent(fields(), NOW, Object.assign({}, CTX, { hostedEvents: [other] }));
  assert.match(r.errors.startsAt, /Dinner/);
  // Cancelled ones, the one being edited, and back-to-back times are fine.
  assert.equal(logic.validateHostedEvent(fields(), NOW, Object.assign({}, CTX, { hostedEvents: [Object.assign({}, other, { status: "cancelled" })] })).ok, true);
  assert.equal(logic.validateHostedEvent(fields(), NOW, Object.assign({}, CTX, { hostedEvents: [other], editingId: "h1" })).ok, true);
  assert.equal(logic.validateHostedEvent(fields({ startsAt: "2026-12-03T20:00:00" }), NOW,
    Object.assign({}, CTX, { hostedEvents: [other] })).ok, true);
  const session = { status: "committed", startsAt: "2026-12-03T20:00:00" };
  r = logic.validateHostedEvent(fields(), NOW, Object.assign({}, CTX, { commitments: [session] }));
  assert.match(r.errors.startsAt, /already going/);
  assert.equal(logic.validateHostedEvent(fields(), NOW, Object.assign({}, CTX, { commitments: [Object.assign({}, session, { status: "cancelled" })] })).ok, true);
});

/* ---- phases ----------------------------------------------------------------- */

test("an event moves from upcoming to live to ended to done; cancelled stays cancelled", () => {
  const e = { startsAt: "2026-12-03T19:00:00", hours: 3, status: "planned" };
  assert.equal(logic.hostedPhase(e, "2026-12-03T18:59:00"), "upcoming");
  assert.equal(logic.hostedPhase(e, "2026-12-03T19:00:00"), "live");
  assert.equal(logic.hostedPhase(e, "2026-12-03T22:00:00"), "ended");
  assert.equal(logic.hostedPhase(Object.assign({}, e, { checkedInAt: "x" }), "2026-12-04T10:00:00"), "done");
  assert.equal(logic.hostedPhase(Object.assign({}, e, { status: "cancelled" }), "2026-12-01T10:00:00"), "cancelled");
  assert.equal(logic.canEditHosted(e, "2026-12-03T18:00:00"), true);
  assert.equal(logic.canEditHosted(e, "2026-12-03T19:30:00"), false);
  assert.equal(logic.canCheckInHosted(e, "2026-12-03T18:00:00"), false);
  assert.equal(logic.canCheckInHosted(e, "2026-12-03T19:30:00"), true);
  assert.equal(logic.canCheckInHosted(e, "2026-12-05T10:00:00"), true);
  assert.equal(logic.canCheckInHosted(Object.assign({}, e, { checkedInAt: "x" }), "2026-12-05T10:00:00"), false);
  assert.equal(logic.canCheckInHosted(Object.assign({}, e, { status: "cancelled" }), "2026-12-03T19:30:00"), false);
});

test("hostedByTime puts the soonest first and the latest past first", () => {
  const ev = (id, startsAt, extra) => Object.assign({ id, startsAt, hours: 2, status: "planned" }, extra);
  const split = logic.hostedByTime([ev("a", "2026-12-10T19:00:00"), ev("b", "2026-11-20T19:00:00"),
    ev("c", "2026-12-02T19:00:00"), ev("d", "2026-12-20T19:00:00", { status: "cancelled" }), ev("e", "2026-11-25T19:00:00")], NOW);
  assert.deepEqual(split.next.map((e) => e.id), ["c", "a"]);
  assert.deepEqual(split.past.map((e) => e.id), ["d", "e", "b"]);
});

test("metAtName, hostedArt and inviteText", () => {
  const groups = [{ id: "g01", name: "Thursday Trivia" }];
  const hosted = [{ id: "h1", title: "Rick's games night" }];
  assert.equal(logic.metAtName({ groupId: "g01" }, groups, hosted), "Thursday Trivia");
  assert.equal(logic.metAtName({ groupId: null, hostedEventId: "h1" }, groups, hosted), "Rick's games night");
  assert.equal(logic.metAtName({ groupId: null, hostedEventId: "gone" }, groups, hosted), "");
  assert.equal(logic.metAtName(null, groups, hosted), "");
  assert.equal(logic.hostedArt("chess"), "games");
  assert.equal(logic.hostedArt(null), "market");
  logic.HOST_INTERESTS.forEach((i) => assert.ok(fs.existsSync(path.join(__dirname, "..", "img", logic.hostedArt(i) + ".jpg")), i));
  assert.equal(logic.inviteText({ title: "Games night", startsAt: "2026-12-03T19:30:00", place: "My place", about: "" }, "Rick"),
    "Rick invited you: Games night\nThu, Dec 3 at 7:30pm\nMy place");
});

/* ---- guests ----------------------------------------------------------------- */

const CONNECTIONS = POPULATION.slice(0, 40).map((p) => ({ personId: p.id, groupId: p.memberships[0].groupId }));
const MATCHES = CONNECTIONS.filter((k) => people.willAddBack(byId(k.personId), PROFILE, 0, PROFILE.createdAt)).map((k) => k.personId);
const ADDED_ONLY = CONNECTIONS.map((k) => k.personId).filter((id) => MATCHES.indexOf(id) === -1);
function ctx(now, connections) {
  return { population: POPULATION, profile: PROFILE, connections: connections || CONNECTIONS, commitments: [], now, userKey: PROFILE.createdAt };
}
function event(over) {
  return Object.assign({ id: "h_test", title: "Games night", place: "Mine", startsAt: "2026-12-05T19:00:00", hours: 3,
    audience: "friends", interest: "games", capacity: null, invitees: MATCHES.slice(0, 5), status: "planned",
    createdAt: "2026-12-01T12:00:00" }, over);
}

test("areFriends is symmetric, needs a shared group, and isn't everyone", () => {
  let pairs = 0;
  let friends = 0;
  for (let i = 0; i < 80; i++) {
    for (let j = i + 1; j < 80; j++) {
      const a = POPULATION[i];
      const b = POPULATION[j];
      assert.equal(people.areFriends(a, b), people.areFriends(b, a));
      const share = a.memberships.some((m) => b.memberships.some((n) => n.groupId === m.groupId));
      if (!share) assert.equal(people.areFriends(a, b), false);
      else { pairs++; if (people.areFriends(a, b)) friends++; }
    }
  }
  assert.equal(people.areFriends(POPULATION[0], POPULATION[0]), false);
  assert.ok(friends > 0 && friends < pairs * 0.3, friends + " of " + pairs);
});

test("invite only: just the people you invited, pending until they answer", () => {
  const e = event({ invitees: MATCHES.slice(0, 5).concat(ADDED_ONLY.slice(0, 1)) });
  const atStart = people.guestList(e, ctx(e.createdAt));
  assert.equal(atStart.length, 6);
  assert.ok(atStart.every((g) => g.invited && g.rsvp === "pending"));
  assert.equal(atStart.filter((g) => g.relation === "friend").length, 5);
  assert.equal(atStart.filter((g) => g.relation === "acquaintance").length, 1);
  const later = people.guestList(e, ctx("2026-12-04T12:00:00"));
  assert.ok(later.every((g) => g.rsvp === g.answer), "everyone has answered by 36 hours after");
  assert.ok(later.every((g) => g.respondsAt <= new Date("2026-12-05T19:00:00").toISOString()));
  // Same event, same answers.
  assert.deepEqual(later.map((g) => g.person.id + g.answer), people.guestList(e, ctx("2026-12-04T12:00:00")).map((g) => g.person.id + g.answer));
});

test("a last-minute event still gets answers before it starts", () => {
  const e = event({ createdAt: "2026-12-05T17:00:00" });
  const list = people.guestList(e, ctx("2026-12-05T19:00:00"));
  assert.ok(list.every((g) => g.rsvp !== "pending"));
});

test("friends of friends and open events reach more people, never people you already added", () => {
  const invite = people.guestList(event(), ctx("2026-12-04T12:00:00"));
  const fof = people.guestList(event({ audience: "fof" }), ctx("2026-12-04T12:00:00"));
  const open = people.guestList(event({ audience: "open" }), ctx("2026-12-04T12:00:00"));
  assert.ok(fof.length > invite.length && open.length > fof.length, [invite.length, fof.length, open.length].join(" < "));
  const added = CONNECTIONS.map((k) => k.personId);
  [fof, open].forEach((list) => list.filter((g) => !g.invited).forEach((g) => {
    assert.equal(added.indexOf(g.person.id), -1);
    assert.ok(g.rsvp === "going" || g.rsvp === "maybe", "uninvited people appear only once they say yes or maybe");
  }));
  fof.filter((g) => g.relation === "fof").forEach((g) => {
    assert.ok(MATCHES.indexOf(g.via.id) !== -1, "linked through a match");
    assert.ok(people.areFriends(g.via, g.person));
  });
  open.filter((g) => g.relation === "stranger").forEach((g) => assert.ok(g.person.interests.indexOf("games") !== -1));
  assert.equal(new Set(open.map((g) => g.person.id)).size, open.length, "nobody twice");
});

test("people say yes more often when they're free that slot", () => {
  // The same person invited to 300 events: on a slot they're free vs one they aren't.
  const p = POPULATION.find((x) => x.freeSlots.indexOf("sat-pm") !== -1 && x.freeSlots.indexOf("thu-eve") === -1);
  const yes = (startsAt) => {
    let n = 0;
    for (let i = 0; i < 300; i++) {
      const list = people.guestList(event({ id: "h" + i, startsAt, invitees: [p.id] }), ctx("2026-12-20T12:00:00", [{ personId: p.id }]));
      if (list[0].answer === "going") n++;
    }
    return n;
  };
  const freeYes = yes("2026-12-05T14:00:00");   // Saturday afternoon: free
  const busyYes = yes("2026-12-03T19:00:00");   // Thursday evening: not free
  assert.ok(freeYes / 300 > busyYes / 300 + 0.2, freeYes + " vs " + busyYes);
});

test("capacity: yeses past the limit go on the waitlist, earliest answers get in", () => {
  const e = event({ audience: "open", capacity: 3 });
  const list = people.guestList(e, ctx("2026-12-04T12:00:00"));
  const counts = people.rsvpCounts(list);
  assert.equal(counts.going, 3);
  assert.ok(counts.waitlist > 0);
  const lastIn = list.filter((g) => g.rsvp === "going").map((g) => g.respondsAt).sort().pop();
  list.filter((g) => g.rsvp === "waitlist").forEach((g) => assert.ok(g.respondsAt >= lastIn));
  assert.deepEqual(Object.keys(counts).sort(), ["declined", "going", "maybe", "pending", "waitlist"]);
  assert.deepEqual(list.map((g) => g.rsvp), list.map((g) => g.rsvp).slice().sort((a, b) =>
    ["going", "maybe", "waitlist", "pending", "declined"].indexOf(a) - ["going", "maybe", "waitlist", "pending", "declined"].indexOf(b)));
});

test("an invitee who isn't in the population is skipped", () => {
  const list = people.guestList(event({ invitees: ["u999x", MATCHES[0]] }), ctx("2026-12-04T12:00:00"));
  assert.deepEqual(list.map((g) => g.person.id), [MATCHES[0]]);
});

/* ---- after the event ----------------------------------------------------------- */

test("check-in logs meetups with people you knew and adds the new people you met", () => {
  const e = event({ audience: "open" });
  const guests = people.guestList(e, ctx("2026-12-05T23:00:00"));
  const known = guests.filter((g) => g.invited).slice(0, 2).map((g) => g.person.id);
  const fresh = guests.filter((g) => !g.invited).slice(0, 2).map((g) => g.person.id);
  assert.equal(fresh.length, 2);
  const out = people.afterParty(e, known.concat(fresh, ["not-a-guest", known[0]]), guests,
    { meetups: [], connections: CONNECTIONS, profile: PROFILE, commitments: [], userKey: PROFILE.createdAt });
  assert.deepEqual(out.meetups.map((m) => m.personId), known);
  out.meetups.forEach((m) => {
    assert.equal(m.at, e.startsAt);
    assert.equal(m.confirmed, people.confirmsMeetup(byId(m.personId), PROFILE, 0, PROFILE.createdAt));
  });
  assert.deepEqual(out.connections, fresh.map((id) => ({ personId: id, groupId: null, sessionId: null, hostedEventId: e.id })));
});

test("check-in skips a meetup already logged with that person that day", () => {
  const e = event();
  const guests = people.guestList(e, ctx("2026-12-05T23:00:00"));
  const id = guests[0].person.id;
  const out = people.afterParty(e, [id], guests, { meetups: [{ personId: id, at: "2026-12-05T10:00:00", confirmed: true }],
    connections: CONNECTIONS, profile: PROFILE, commitments: [], userKey: PROFILE.createdAt });
  assert.deepEqual(out.meetups, []);
});

/* ---- store and sync ------------------------------------------------------------- */

function browser() {
  const data = {};
  const c = { console: { info() {}, log() {} }, Date, JSON, Math };
  c.window = c;
  c.localStorage = { getItem: (k) => (k in data ? data[k] : null), setItem: (k, v) => { data[k] = String(v); }, removeItem: (k) => { delete data[k]; } };
  c.Empower = { log() {}, clock: { now: () => new Date("2026-12-01T12:00:00Z") } };
  vm.createContext(c);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../js/store.js"), "utf8"), c);
  return { store: c.Empower.store, data };
}

test("the store saves, finds and updates hosted events, stamped with the app clock", () => {
  const { store } = browser();
  const value = logic.validateHostedEvent(fields(), NOW, CTX).value;
  const e = store.addHostedEvent(value);
  assert.match(e.id, /^h_/);
  assert.equal(e.status, "planned");
  assert.equal(e.createdAt, "2026-12-01T12:00:00.000Z");
  assert.equal(store.getHostedEvent(e.id).title, "Games night");
  assert.equal(store.getHostedEvent("nope"), null);
  const up = store.updateHostedEvent(e.id, { status: "cancelled", id: "hijack", createdAt: "x" });
  assert.equal(up.status, "cancelled");
  assert.equal(up.id, e.id);
  assert.equal(up.createdAt, e.createdAt);
  assert.equal(store.updateHostedEvent("nope", {}), null);
  assert.equal(store.getHostedEvents().length, 1);
  store.resetAll();
  assert.equal(store.getHostedEvents().length, 0);
});

test("hosted events sync like everything else", () => {
  assert.ok(sync.KINDS.indexOf("hostedEvents") !== -1);
  const e = { id: "h_1", title: "Games night", invitees: ["u001"] };
  assert.deepEqual(sync.diff("hostedEvents", [], [e]), [{ kind: "hostedEvents", id: "h_1", body: e }]);
  assert.deepEqual(sync.fromRows([{ kind: "hostedEvents", id: "h_1", body: e }]).hostedEvents, [e]);
  assert.match(fs.readFileSync(path.join(__dirname, "../supabase/schema.sql"), "utf8"), /create or replace view public\.hosted_events/);
});
