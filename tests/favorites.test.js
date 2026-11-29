/* favorites.test.js: the store's favourites (getFavorites / toggleFavorite),
   run against an in-memory localStorage, never real user data. */
const test = require("node:test");
const assert = require("node:assert/strict");

function loadStore() {
  const data = {};
  global.window = {
    localStorage: {
      getItem: (k) => (k in data ? data[k] : null),
      setItem: (k, v) => { data[k] = String(v); },
      removeItem: (k) => { delete data[k]; }
    }
  };
  window.Empower = { log: () => {} };
  global.Empower = window.Empower; // in a browser, window properties are globals
  delete require.cache[require.resolve("../js/store.js")];
  require("../js/store.js");
  return { store: window.Empower.store, data };
}

test("Given no favourites, When I star someone, Then they're saved and it reports on", () => {
  const { store, data } = loadStore();
  assert.deepEqual(store.getFavorites(), []);
  assert.equal(store.toggleFavorite("u125"), true);
  assert.deepEqual(store.getFavorites(), ["u125"]);
  assert.deepEqual(JSON.parse(data["empower.favorites"]), ["u125"]);
});

test("Given someone starred, When I tap the star again, Then only they are removed", () => {
  const { store } = loadStore();
  store.toggleFavorite("u125");
  store.toggleFavorite("u010");
  assert.equal(store.toggleFavorite("u125"), false);
  assert.deepEqual(store.getFavorites(), ["u010"]);
});
