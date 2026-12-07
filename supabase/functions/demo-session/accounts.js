/* accounts.js: the demo accounts the "Try a demo user" button signs in to.
   One list, read by the demo-session function (Deno) and by
   scripts/seed_test_users.js (Node), which creates and fills each account.
   maya and sam are the New York test users A and B; rick and priya are seeded
   from Empower.demo.build. All synthetic; the addresses never receive email. */
(function (root) {
  var ACCOUNTS = {
    maya: "empower-nova-a@example.com",
    sam: "empower-nova-b@example.com",
    rick: "empower-demo-rick@example.com",
    priya: "empower-demo-priya@example.com"
  };
  root.Empower = root.Empower || {};
  root.Empower.demoAccounts = ACCOUNTS;
  if (typeof module !== "undefined") module.exports = ACCOUNTS;
})(typeof globalThis !== "undefined" ? globalThis : this);
