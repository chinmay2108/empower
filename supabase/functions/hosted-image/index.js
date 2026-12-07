/* Thin Deno wiring. handler.js runs with stub dependencies in Node tests. */
import "./handler.js";

const NAMES = ["SUPABASE_URL", "OPENROUTER_API_KEY"];
function log(event, details) { console.log(JSON.stringify({ event, details })); }

Deno.serve((request) => {
  const env = {};
  for (const name of NAMES) env[name] = Deno.env.get(name);
  return globalThis.Empower.hostedImageHandler.handle(request, {
    env,
    fetch: (url, init) => fetch(url, init),
    log
  });
});
