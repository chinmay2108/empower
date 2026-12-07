/* Thin Deno wiring. handler.js runs with stub dependencies in Node tests. */
import "./accounts.js";
import "./handler.js";

const NAMES = ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_ANON_KEY"];
function log(event, details) { console.log(JSON.stringify({ event, details })); }

Deno.serve((request) => {
  const env = {};
  for (const name of NAMES) env[name] = Deno.env.get(name);
  return globalThis.Empower.demoSessionHandler.handle(request, { env, fetch: (url, init) => fetch(url, init), log });
});
