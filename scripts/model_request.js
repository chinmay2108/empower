#!/usr/bin/env node
/* model_request.js: prints the JSON request body the Nova harness would send
   to a model provider, and nothing else.

     node scripts/model_request.js <deepseek|openrouter> [question]

   The body is { model, messages, stream: true, max_tokens }, with the real
   system prompt and the real fact sheet for the sample user Rick at
   2026-12-05T15:00:00-05:00 (tests/contract/sample-user.js), so a fixture
   recorded from it always sees the same dates. The default question is
   "What's coming up for me this week?". It reads no key and makes no network
   call: pipe it into curl yourself, with the key on stdin. */

process.env.TZ = "America/New_York";   // the fact sheet writes local time; set before any date is made

global.window = global;
const prompt = require("../supabase/functions/nova/prompt.js");
const model = require("../supabase/functions/nova/model-adapter.js");
const factSheet = require("../js/fact-sheet.js");
const GROUPS = require("../data/groups.js");
const POPULATION = require("../data/population.js");
const { sampleUser } = require("../tests/contract/sample-user.js");

const NOW = new Date("2026-12-05T15:00:00-05:00");
const DEFAULT_QUESTION = "What's coming up for me this week?";

const provider = process.argv[2];
if (provider !== "deepseek" && provider !== "openrouter") {
  process.stderr.write("usage: node scripts/model_request.js <deepseek|openrouter> [question]\n");
  process.exit(2);
}

const sheet = factSheet.build({
  snap: sampleUser("rick", NOW), groups: GROUPS, population: POPULATION, localEvents: [], now: NOW, lastSeenAt: null
});
const messages = prompt.buildMessages({ sheet, history: [], text: process.argv[3] || DEFAULT_QUESTION });
process.stdout.write(JSON.stringify(model.requestBody(provider, messages)) + "\n");
