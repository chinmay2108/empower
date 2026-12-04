/* The Empower.agent contract, as tests (docs/mechanics.md, "Agent: Empower.agent").

   runAgentContract(test, makeAgent, fixtures) registers one test per contract
   rule against any object that implements the contract. The stub in js/agent.js
   is held to it today (tests/agent.test.js); the harness client will be held to
   the same rules by passing a different makeAgent. Keep this file free of
   anything the stub does and the harness might not.

     test        node:test's test function
     makeAgent   () => an object with send(), suggestions() and available()
     fixtures    {
       store          Empower.store holding the user the prompts are about
       prompts        strings the agent can answer for that user
       history        a valid history array for the request
       expectCards    optional: card kinds that, across the prompts, must show up
     }

   Every test settles for a moment after the last call it sees, so a call that
   arrives after onDone, onError or stop() is caught instead of missed. */

const assert = require("node:assert/strict");

const SETTLE_MS = 25;       // wait this long after the end of a reply for strays
const REPLY_LIMIT_MS = 1500; // a reply that has not ended by then never will
const CARD_KINDS = ["event", "friend", "progress"];
const BAD_REQUESTS = [
  ["null", null], ["undefined", undefined], ["a string", "hello"], ["an empty object", {}],
  ["empty text", { text: "", history: [] }], ["blank text", { text: "   ", history: [] }],
  ["text that is not a string", { text: 5, history: [] }],
  ["no history", { text: "hi" }], ["history that is not an array", { text: "hi", history: "hi" }]
];

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const isTerminal = (e) => e.type === "done" || e.type === "error";

/* Sends one request and notes every call the agent makes back, in order. */
function record(agent, request, handlerNames) {
  const events = [];
  let inSend = true;
  let finished;
  const ended = new Promise((resolve) => { finished = resolve; });
  const note = (type, arg) => events.push({ type, arg, inSend });
  const all = {
    onThinking: (chunk) => note("thinking", chunk),
    onText: (chunk) => note("text", chunk),
    onCard: (card) => note("card", card),
    onDone: () => { note("done"); finished(); },
    onError: (message) => { note("error", message); finished(); }
  };
  const handlers = {};
  (handlerNames || Object.keys(all)).forEach((name) => { handlers[name] = all[name]; });
  let handle;
  try { handle = agent.send(request, handlers); } finally { inSend = false; }
  return { events, handle, ended };
}

/* Waits for the reply to end, then a little longer for anything that should not come. */
async function settled(run) {
  let timer;
  try {
    await Promise.race([run.ended, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("no onDone or onError within " + REPLY_LIMIT_MS + " ms")), REPLY_LIMIT_MS);
    })]);
  } finally { clearTimeout(timer); }
  await wait(SETTLE_MS);
  return run;
}

async function until(condition) {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > REPLY_LIMIT_MS) throw new Error("the awaited call never came");
    await wait(1);
  }
}

function runAgentContract(test, makeAgent, fixtures) {
  const request = (text) => ({ text, history: fixtures.history });
  const replies = () => fixtures.prompts.map((p) => record(makeAgent(), request(p)));
  const types = (run) => run.events.map((e) => e.type);
  const terminals = (run) => run.events.filter(isTerminal);

  test("contract: suggestions() gives 3 or 4 non-empty strings, available() a boolean", () => {
    const agent = makeAgent();
    const list = agent.suggestions();
    assert.ok(Array.isArray(list) && (list.length === 3 || list.length === 4), "got " + JSON.stringify(list));
    list.forEach((s) => assert.ok(typeof s === "string" && s.trim() !== "", "suggestion: " + JSON.stringify(s)));
    assert.equal(typeof agent.available(), "boolean");
  });

  test("contract rule 1: no handler is called synchronously inside send()", async () => {
    const runs = replies().concat(BAD_REQUESTS.map(([, bad]) => record(makeAgent(), bad)));
    await Promise.all(runs.map(settled));
    runs.forEach((run) => assert.deepEqual(run.events.filter((e) => e.inSend).map((e) => e.type), []));
  });

  test("contract rule 2: all onThinking calls come before the first onText", async () => {
    for (const run of await Promise.all(replies().map(settled))) {
      const firstText = types(run).indexOf("text");
      if (firstText !== -1) assert.ok(!types(run).slice(firstText).includes("thinking"), types(run).join(" "));
    }
  });

  test("contract rule 3: onText chunks are non-empty strings (and so are onThinking chunks)", async () => {
    let chunks = 0;
    for (const run of await Promise.all(replies().map(settled))) {
      run.events.filter((e) => e.type === "text" || e.type === "thinking").forEach((e) => {
        chunks++;
        assert.ok(typeof e.arg === "string" && e.arg !== "", e.type + " chunk: " + JSON.stringify(e.arg));
      });
    }
    assert.ok(chunks > 0, "the prompts produced no text at all");
  });

  test("contract rule 4: cards resolve through Empower.store, before the terminal call", async () => {
    const seen = new Set();
    for (const run of await Promise.all(replies().map(settled))) {
      const end = run.events.findIndex(isTerminal);
      run.events.forEach((e, i) => {
        if (e.type !== "card") return;
        assert.ok(i < end, "a card arrived at or after the terminal call");
        const card = e.arg;
        assert.ok(card && CARD_KINDS.includes(card.kind), "unknown card: " + JSON.stringify(card));
        seen.add(card.kind);
        if (card.kind === "event") {
          assert.deepEqual(Object.keys(card).sort(), ["commitmentId", "kind"]);
          assert.ok(fixtures.store.getCommitment(card.commitmentId), "no saved commitment " + card.commitmentId);
        }
        if (card.kind === "friend") {
          assert.deepEqual(Object.keys(card).sort(), ["kind", "personId"]);
          assert.ok(fixtures.store.getPerson(card.personId), "no person " + card.personId);
        }
        if (card.kind === "progress") assert.deepEqual(Object.keys(card), ["kind"]);
      });
    }
    (fixtures.expectCards || []).forEach((kind) => assert.ok(seen.has(kind), "no " + kind + " card came back for any prompt"));
  });

  test("contract rule 5: exactly one terminal call, onError with a plain message, nothing after it", async () => {
    const runs = replies().concat(BAD_REQUESTS.map(([, bad]) => record(makeAgent(), bad)));
    await Promise.all(runs.map(settled));
    runs.forEach((run) => {
      assert.equal(terminals(run).length, 1, types(run).join(" "));
      assert.ok(isTerminal(run.events[run.events.length - 1]), "a call came after the terminal: " + types(run).join(" "));
      const last = run.events[run.events.length - 1];
      if (last.type === "error") assert.ok(typeof last.arg === "string" && last.arg.trim() !== "", "error message: " + JSON.stringify(last.arg));
    });
  });

  test("contract rule 6: stop() is idempotent and ends the reply with one onDone", async () => {
    // Stopped right after the first call of any kind, and right after the first reply text.
    const stopAfter = [(run) => run.events.length > 0, (run) => run.events.some((e) => e.type === "text" || isTerminal(e))];
    await Promise.all(stopAfter.flatMap((first) => fixtures.prompts.map(async (prompt) => {
      const run = record(makeAgent(), request(prompt));
      await until(() => first(run));
      const seen = run.events.length;
      const alreadyEnded = terminals(run).length === 1;
      run.handle.stop();
      run.handle.stop();
      await wait(SETTLE_MS);
      run.handle.stop();
      const after = run.events.slice(seen).filter((e) => ["thinking", "text", "card"].includes(e.type));
      assert.deepEqual(after.map((e) => e.type), [], "calls after stop()");
      assert.equal(terminals(run).length, 1, "terminal calls: " + types(run).join(" "));
      if (!alreadyEnded) assert.equal(terminals(run)[0].type, "done", "stop() must end the reply with onDone");
    })));
    // Stopped before the first call: onDone once, nothing else.
    const early = record(makeAgent(), request(fixtures.prompts[0]));
    early.handle.stop();
    early.handle.stop();
    await wait(SETTLE_MS);
    assert.deepEqual(types(early), ["done"]);
    // Stopped after the reply ended: nothing happens.
    const finished = await settled(record(makeAgent(), request(fixtures.prompts[0])));
    const count = finished.events.length;
    finished.handle.stop();
    finished.handle.stop();
    await wait(SETTLE_MS);
    assert.equal(finished.events.length, count);
  });

  test("contract rule 7: an invalid request ends in onError, never a throw", async () => {
    const runs = await Promise.all(BAD_REQUESTS.map(([, bad]) => settled(record(makeAgent(), bad))));
    runs.forEach((run, i) => {
      assert.deepEqual(types(run), ["error"], BAD_REQUESTS[i][0]);
      assert.ok(typeof run.events[0].arg === "string" && run.events[0].arg.trim() !== "", BAD_REQUESTS[i][0] + ": message");
    });
  });

  test("contract rule 8: missing handlers are skipped, never a throw", async () => {
    const agent = makeAgent();
    const good = request(fixtures.prompts[0]);
    agent.send(good);
    agent.send(good, undefined);
    agent.send(good, {});
    agent.send(BAD_REQUESTS[4][1]);
    agent.send(BAD_REQUESTS[4][1], {});
    const onlyDone = await settled(record(makeAgent(), good, ["onDone"]));
    assert.deepEqual(types(onlyDone), ["done"]);
    const onlyText = record(makeAgent(), good, ["onText"]);
    const onlyError = await settled(record(makeAgent(), BAD_REQUESTS[4][1], ["onError"]));
    assert.deepEqual(types(onlyError), ["error"]);
    await wait(SETTLE_MS * 4); // the calls above are still running to their end; none may throw
    assert.ok(onlyText.events.every((e) => e.type === "text"));
  });
}

module.exports = { runAgentContract };
