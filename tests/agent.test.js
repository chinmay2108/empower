/* Empower.agent, the stub in js/agent.js: the contract tests every agent must
   pass (tests/contract/agent-contract.js), plus what is specific to the stub:
   which question gets which card, what a new user is told, and "/error".
   The scripts run in a vm with a localStorage shim, like tests/cloud.test.js. */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { runAgentContract } = require("./contract/agent-contract.js");
const { sampleUser } = require("./contract/sample-user.js");

const ROOT = path.resolve(__dirname, "..");
const NOW = new Date("2026-12-02T15:00:00Z");
const SCRIPTS = ["data/groups.js", "js/ui.js", "js/store.js", "js/schedule.js", "js/logic.js",
  "data/population.js", "js/people.js", "js/agent.js"];

/* The app's scripts in a fake browser holding this user's saved data (none: a new user). */
function browserWith(user) {
  const data = {};
  Object.keys(user || {}).forEach((kind) => { data["empower." + kind] = JSON.stringify(user[kind]); });
  const ctx = {
    console: { info() {}, log() {}, error() {} }, setTimeout, clearTimeout, Date, JSON, URLSearchParams,
    localStorage: { getItem: (k) => (k in data ? data[k] : null), setItem: (k, v) => { data[k] = String(v); }, removeItem: (k) => { delete data[k]; } },
    document: { addEventListener() {}, body: { getAttribute: () => "" } },
    navigator: {}, location: { protocol: "http:", hostname: "localhost", search: "" }
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  SCRIPTS.forEach((f) => vm.runInContext(fs.readFileSync(path.join(ROOT, f), "utf8"), ctx));
  ctx.Empower.clock = { now: () => NOW }; // the app asks the clock each time, so this fixes "now"
  ctx.Empower.agent._setDelays({ thinkingMs: 2, wordMs: 0 });
  return ctx.Empower;
}

/* Asks the agent one thing and returns everything it said back. */
function ask(agent, text) {
  return new Promise((resolve) => {
    const out = { thinking: [], text: "", cards: [], done: 0, error: null };
    agent.send({ text, history: [] }, {
      onThinking: (c) => out.thinking.push(c), onText: (c) => { out.text += c; }, onCard: (c) => out.cards.push(JSON.parse(JSON.stringify(c))),
      onDone: () => { out.done++; resolve(out); }, onError: (m) => { out.error = m; resolve(out); }
    });
  });
}

const maya = browserWith(sampleUser("maya", NOW));
const PROMPTS = ["What's on this week?", "Who have I met?", "How am I doing?", "What can you do?"];

runAgentContract(test, () => maya.agent, {
  store: maya.store, prompts: PROMPTS, history: [{ from: "me", text: "hi" }, { from: "agent", text: "Hello" }],
  expectCards: ["event", "friend", "progress"]
});

test("stub: each kind of question gets its card, built from the user's own saved data", async () => {
  const next = maya.logic.nextCommitment(maya.store.getCommitments(), NOW);
  const event = await ask(maya.agent, "What's on this week?");
  assert.deepEqual(event.cards, [{ kind: "event", commitmentId: next.id }]);
  assert.ok(event.text.includes(maya.store.getGroup(next.groupId).name), event.text);
  assert.ok(event.thinking.length >= 1 && event.thinking.length <= 2);

  const friends = maya.store.getConnections();
  const latest = friends[friends.length - 1]; // the demo adds both on the same day: the later one wins
  const friend = await ask(maya.agent, "who have I met");
  assert.deepEqual(friend.cards, [{ kind: "friend", personId: latest.personId }]);
  assert.ok(friend.text.includes(maya.store.getPerson(latest.personId).name), friend.text);

  const progress = await ask(maya.agent, "How am I doing?");
  assert.deepEqual(progress.cards, [{ kind: "progress" }]);
  const score = maya.logic.showUpScore(maya.store.getCommitments(), maya.store.getGroups(), NOW);
  assert.ok(progress.text.includes("shown up to " + score.attended + " of your last " + score.total + " sessions"), progress.text);
});

test("stub: anything else gets a short reply listing what it can answer, and no card", async () => {
  const other = await ask(maya.agent, "tell me a joke");
  assert.deepEqual(other.cards, []);
  assert.match(other.text, /week/i);
  assert.match(other.text, /friend|met/i);
  assert.match(other.text, /progress|doing/i);
});

test("stub: a new user is told the truth, with no card", async () => {
  const fresh = browserWith(null);
  for (const text of PROMPTS.slice(0, 3)) {
    const reply = await ask(fresh.agent, text);
    assert.deepEqual(reply.cards, [], text);
    assert.equal(reply.error, null, text);
    assert.match(reply.text, /haven't|no |not yet|nothing/i, text);
  }
  assert.match((await ask(fresh.agent, "What's on this week?")).text, /haven't committed to anything yet/i);
});

test("stub: /error answers with a plain error", async () => {
  const reply = await ask(maya.agent, "  /error ");
  assert.equal(reply.error, "The agent couldn't answer just now. Try again.");
  assert.equal(reply.done, 0);
  assert.equal(reply.text, "");
});

test("stub: the user's saved data is only read, and the stub reads nothing else", async () => {
  const before = JSON.stringify([maya.store.getCommitments(), maya.store.getConnections(), maya.store.getProfile()]);
  for (const text of PROMPTS) await ask(maya.agent, text);
  assert.equal(JSON.stringify([maya.store.getCommitments(), maya.store.getConnections(), maya.store.getProfile()]), before);
  const src = fs.readFileSync(path.join(ROOT, "js/agent.js"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(src, /localStorage|new Date\(\s*\)|fetch\(|XMLHttpRequest|WebSocket|apikey|api_key/i);
});
