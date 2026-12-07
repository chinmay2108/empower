import "./shim.js";
import "../../../js/event-tags.js";
import "../../../js/local-events.js";
import "./sync.js";

const NAMES = [
  "SUPABASE_URL",
  "SUPABASE_ANON_KEY",
  "SUPABASE_PUBLISHABLE_KEYS",
  "SUPABASE_SECRET_KEYS",
  "SEATGEEK_CLIENT_ID",
  "EVENTBRITE_PRIVATE_TOKEN"
];

Deno.serve(async (request) => {
  const env = {};
  for (const name of NAMES) env[name] = Deno.env.get(name);
  const { status, body } = await window.Empower.syncLocalEvents.handle(request, { env, fetch, now: new Date() });
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
});
