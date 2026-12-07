/* The nova Edge Function: Nova answers as the signed-in user.
   Thin on purpose. The logic is handler.js (tested in Node by
   tests/nova-function.test.js); this file only wires Deno to it.
   Import order matters: shim.js makes `window`, ny-date.js gives Date New York
   local time (the runtime is UTC), and only then do the shared rule files
   load, in pages/agent.html's order, with js/sync.js for its fromRows. */
import "./shim.js";
import "./ny-date.js";
import "../../../data/groups.js";
import "../../../js/schedule.js";
import "../../../js/logic.js";
import "../../../data/population.js";
import "../../../js/people.js";
import "../../../js/sync.js";
import "../../../js/nova.js";
import "../../../js/fact-sheet.js";
import "../../../js/nova-reply.js";
import "./persona.js";
import "./prompt.js";
import "./skills.js";
import "./model-adapter.js";
import "./guard.js";
import "./memory.js";
import "./tools.js";
import "./handler.js";

const NAMES = ["SUPABASE_URL", "OPENROUTER_API_KEY"];

function log(event, details) { console.log(JSON.stringify({ event, details })); }

Deno.serve((request) => {
  const env = {};
  for (const name of NAMES) env[name] = Deno.env.get(name);
  return window.Empower.novaHandler.handle(request, {
    env,
    fetch: (url, init) => fetch(url, init),
    now: new Date(),
    log,
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (t) => clearTimeout(t),
    background: (p) => (globalThis.EdgeRuntime ? globalThis.EdgeRuntime.waitUntil(p) : p),
    model: window.Empower.novaModel
  });
});
