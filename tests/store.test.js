/* The all-messages reader uses in-memory storage, never browser data. */
const test = require("node:test");
const assert = require("node:assert/strict");

function loadStore() {
  const data = {};
  global.window = {
    localStorage: {
      getItem: (key) => key in data ? data[key] : null,
      setItem: (key, value) => { data[key] = String(value); },
      removeItem: (key) => { delete data[key]; }
    }
  };
  window.Empower = { log: () => {} };
  global.Empower = window.Empower;
  delete require.cache[require.resolve("../js/store.js")];
  require("../js/store.js");
  return { store: window.Empower.store, data };
}

test("allMessages reads every one-to-one conversation, not session thread posts, without changing saved data", () => {
  const { store, data } = loadStore();
  assert.deepEqual(store.allMessages(), []);
  const messages = [
    { id: "m1", personId: "jada", from: "me", text: "Hi", at: "2026-12-06T12:00:00Z" },
    { id: "m2", personId: "aaron", from: "them", text: "Coffee?", at: "2026-12-03T12:00:00Z" },
    { id: "m3", personId: "jada", from: "app", text: "A plan", at: "2026-12-06T13:00:00Z" }
  ];
  data["empower.messages"] = JSON.stringify(messages);
  data["empower.threadPosts"] = JSON.stringify([{ id: "t1", sessionId: "g01@2026-12-03", from: "me", text: "Thread" }]);
  const before = JSON.stringify(data);
  assert.deepEqual(store.allMessages(), messages);
  assert.deepEqual(store.getMessages("jada"), [messages[0], messages[2]]);
  store.allMessages().pop();
  assert.deepEqual(store.allMessages(), messages);
  assert.equal(JSON.stringify(data), before);
});
