# Backend: Supabase

**Daniel reviewed:** no

Empower keeps working with no server: the pages are still static files on GitHub Pages. The database is a hosted Supabase project (Postgres), which the browser calls directly. Until a project is connected, the app behaves exactly as before and keeps everything in the browser.

## How it fits together

```
pages ──> Empower.store (js/store.js) ──> localStorage (fast, works offline)
                    │ signed in: every save adds its changes to an outbox
                    v
          Empower.cloud (js/cloud.js) ──HTTPS──> Supabase: records, activity_log
                    ^                                  ^
          rules in js/sync.js (tested)          harness (service_role key)

Nova chat ──HTTPS, the user's own token──> nova function ──the same token──> records, local_events
                                           (no server key: row-level rules decide what it reads)
```

- **Pages did not change.** They call `Empower.store` exactly as before. The browser copy stays the one the app reads, so screens stay instant and work offline.
- **Signed in, saves go to the cloud.** Each change is queued in an outbox (`empower.outbox`) and sent within a second. If the network is down, the outbox waits and sends next time.
- **Opening a page reads the cloud's copy.** If another device changed something, the page reloads once to show it.
- **First sign-in on a device keeps everything.** The cloud's items come first, then anything only this browser had.
- **Activity is logged.** Every `Empower.log(...)` event is written to `activity_log` while signed in.
- **Sign-in is a link by email.** Me > Account sends a sign-in link, and opening it signs you in. There's no password to manage.

## Tables

| Table | What's in it |
| --- | --- |
| `records` | Every saved item, one row each: `user_id`, `kind`, `id`, `body` (the item as JSON), `seq` (order made), `updated_at`. `kind` is the store key: `profile`, `commitments`, `reflections`, `connections`, `favorites`, `messages`, `answers`, `meetups`, `threadPosts`, `passes`. Fields are listed at the top of `js/store.js`. |
| `activity_log` | `user_id`, `at`, `actor` (`app` or `harness`), `event`, `details` (JSON). |
| `groups` | The 15 real groups from `data/groups.js`. |
| `people` | The 500 SYNTHETIC people from `data/population.js`. |

### Views (read these, not `records`)

| View | Columns |
| --- | --- |
| `profiles` | `user_id`, `name`, `interests`, `free_slots`, `step`, `updated_at` |
| `events` | `user_id`, `commitment_id`, `status` (committed, attended, missed, cancelled), `starts_at`, `leave_at`, `travel_mode`, `group_id`, `group_name`, `venue`, `with_person_id`, `with_person_name`, `session_id` |
| `friends` | `user_id`, `person_id`, `name`, `neighborhood`, `met_at_group_id`, `met_at_group`, `added_at`, `favorite` |
| `chat_messages` | `user_id`, `message_id`, `person_id`, `person_name`, `sender` (me, them, app), `text`, `at`, `is_voice_note` |

Row-level security: a signed-in user reads and writes only their own rows. Groups and people are readable by anyone. The views follow the same rules.

## Our project

Connected since December 4, 2026: Supabase project `empower` (ref `hacfsxaobktuzmfqaulm`, East US) in the "Empower" organization on the free plan, owned by Chinmaya's GitHub login. Dashboard: https://supabase.com/dashboard/project/hacfsxaobktuzmfqaulm. Ask Chinmaya to invite you to the organization (Organization > Team) to see the data or to receive sign-in emails.

## Setup (once, about 10 minutes; already done for our project)

1. **Create the project.** Go to [supabase.com](https://supabase.com), sign in, and create a new project on the free plan in a US East region. Save the database password somewhere safe.
2. **Create the tables.** Open SQL Editor, click New query, paste all of `supabase/schema.sql` and click Run. Then do the same with `supabase/seed.sql` (it's large; paste all of it).
3. **Set where the sign-in link goes.** Open Authentication > URL Configuration.
   - Set the Site URL to `https://chinmay2108.github.io/empower/`.
   - Add these Redirect URLs: `https://chinmay2108.github.io/empower/**`, and `http://localhost:*/**` for testing on a laptop.
4. **Connect the app.** Open Project Settings > API and copy the Project URL and the `anon` `public` key into `CONFIG` at the top of `js/cloud.js`. Commit that change in a PR.
   - The anon key is safe in the repo: it is meant to be public, and row-level security protects the data.
   - The `service_role` key is the opposite. **Never** put it in the repo or the app.
5. **Fix who can receive sign-in emails.** Supabase's built-in email sender only sends to members of your Supabase organization, and only 2 emails an hour for the whole project. You have two options:
   - For the class demo: invite Daniel, Saumya and anyone else who will sign in to the organization (Organization > Team). A device stays signed in after its first link, so each person only needs one email per device.
   - For anyone else: set up custom SMTP under Authentication > Emails > SMTP Settings (for example, a free Resend or Brevo account), then raise the limit under Authentication > Rate Limits.

To check it works: open the live app, go to Me > Account, sign in, load a sample user, then sign in on a second browser. The same name and history should appear there. In Supabase, Table Editor > `records` shows the rows.

## The harness API

Supabase turns every table and view into a REST API automatically (PostgREST). A harness, for example an agent that checks in on users, calls it over HTTPS with the **service_role** key, which can read every user.

**Keep that key on the harness only:** an environment variable, never the repo, never a browser.

```bash
export SB=https://YOUR-PROJECT.supabase.co
export KEY=...service_role key...          # Project Settings > API
H=(-H "apikey: $KEY" -H "Authorization: Bearer $KEY")
```

| What | Request |
| --- | --- |
| Users and their emails | `GET $SB/auth/v1/admin/users` |
| Profiles | `GET $SB/rest/v1/profiles?select=user_id,name,step` |
| A user's upcoming events | `GET $SB/rest/v1/events?user_id=eq.$USER&status=eq.committed&starts_at=gte.2026-12-01&order=starts_at` |
| A user's friends | `GET $SB/rest/v1/friends?user_id=eq.$USER&order=added_at.desc` |
| A user's chats | `GET $SB/rest/v1/chat_messages?user_id=eq.$USER&order=at` |
| What a user did recently | `GET $SB/rest/v1/activity_log?user_id=eq.$USER&order=at.desc&limit=50` |
| Log a message the harness sent | `POST $SB/rest/v1/activity_log` with `{"user_id": "...", "actor": "harness", "event": "harness.message_sent", "details": {"channel": "sms", "text": "Trivia is tomorrow at 7. Still going?"}}` |
| Log the user's reply | Same, with `"event": "harness.message_received"` |

Example:

```bash
curl -s "${H[@]}" "$SB/rest/v1/events?user_id=eq.$USER&order=starts_at" | jq
curl -s "${H[@]}" -H "Content-Type: application/json" -X POST "$SB/rest/v1/activity_log" \
  -d '{"user_id":"'$USER'","actor":"harness","event":"harness.message_sent","details":{"text":"See you at trivia?"}}'
```

Filters follow PostgREST: `eq.`, `gte.`, `in.(...)`, `order=col.desc`, `limit=`. Full reference: [Supabase REST API docs](https://supabase.com/docs/guides/api).

The app does not show harness messages yet. They are only logged. Showing them in the app (for example as a chat from "Empower") is a separate change.

## Nova's harness: the nova function

Nova answers in the app through the Edge Function in `supabase/functions/nova/` (the logic is `handler.js`, tested in `tests/nova-function.test.js`). Unlike the harness above, **it holds no server key and never uses the secret or service_role key.** It reads with the signed-in user's own token, so the database's row-level rules decide what it can see: that user's records and nothing else.

- **The call.** `POST $SB/functions/v1/nova` with `{"text": "...", "history": [{"from": "me" or "agent", "text": "..."}]}` and the headers the browser already sends the database: `apikey: <anon key>` and `Authorization: Bearer <access token>`.
- **The token.** Checked with `GET $SB/auth/v1/user`. Missing or refused: `401 {"message": "Sign in again", "next_step": "..."}`.
- **The reads,** with the caller's own `Authorization` and `apikey`: `records` for exactly `profile, commitments, reflections, connections, favorites, meetups, hostedEvents, passes, answers, messages` (never `threadPosts` or `chat_messages`), and public `local_events`. Private 1:1 message text stays out of the sheet and first model request; only `get_conversation` can return it.
- **Picking local events.** The handler passes the user's question to the fact sheet, which lists at most 40 local events: near-duplicates across sources dropped, events matching the question first, then a mix from each listing (rules in `docs/mechanics.md`, `Empower.factSheet.build`).
- **The reply.** The fact sheet (`js/fact-sheet.js`, in New York time through `ny-date.js`, because the Edge runtime runs in UTC) goes to the model (`model-adapter.js`). When the question, or any of the user's last 3 messages, routes to `check-in`, `plan-with-friend` or `find-something`, the model gets the full sheet, because those playbooks use local events; all other routes receive a core sheet of at most 2048 UTF-8 bytes, with retrieval hints for trimmed sections. The reply streams back as server-sent events: `thinking`, `text` and `card`, then `done`, or one `error` with `{message, next_step}`. The wire format is `toSse` in `docs/mechanics.md`.
- **The coaching voice.** `persona.js` supplies the verbatim `PERSONA` and `COACHING` blocks: warm, conversational reinforcement of signed-up sessions, with the choice left to the user. `prompt.js` places them around the unchanged factual and card rules; the skill playbooks follow the full system prompt.
- **The browser side.** `Empower.cloud.novaStream` in `js/cloud.js` makes the call and reads the stream; `js/agent.js` passes the events to the chat (`docs/mechanics.md`, "What the harness client does"). When the app is not configured, the user is signed out or the browser is offline, the agent falls back to its stand-in and logs `agent.fallback`. `tests/agent.test.js` replays a real stream recorded from the deployed function as test user A (`tests/fixtures/nova-stream-user-a.txt`).
- **Its secrets** are only the model key, `OPENROUTER_API_KEY`. Both models are on OpenRouter: the primary is Qwen 4 Max (`qwen/qwen4-max`), the backup DeepSeek V4 Flash (`deepseek/deepseek-v4-flash`). With no key set, the reply is one `error` event that says so (`not_configured`).
- **Primary first, backup second.** Any primary failure before its first delta (a connection error, no first delta within 20 s, or any non-2xx status such as 401, 403 or 429) asks the backup model once. When the backup answered for that reason, `done` carries `primary_failed` (a short fixed phrase such as `status 429`) and the handler logs it in `nova.reply_done`. Nothing is retried after the first delta.
- **No reply that is only thinking.** When the primary model finishes having written only thinking (`finish_reason` `length` or `stop`), `model-adapter.js` holds back its `done`, sends one thinking line, "Asking the backup model.", and asks the backup. If the backup also writes no text, the reply ends in one `error` (code `no_reply`, naming the finish reason, with a next step). As a second guard, the handler ends any reply with no text and no card in one `error` and logs `nova.empty_reply` with the provider, model and finish reason.

### Nova memory and isolation

Nova stores its own conversations in `nova_sessions` and `nova_messages`, not the person-to-person chats in `records`. The function takes the account id from Supabase Auth, never the request body. `guard.js` uses only that caller's token and apikey, adds the account filter itself, and checks the owner of every returned row, including write responses. A foreign or missing owner stops the request with “Nova stopped to protect your data.” and logs only the table, operation and foreign-row count.

Both tables enforce row-level security. The composite `(session_id, user_id)` foreign key also prevents a message from entering another user's session. Anonymous users have no access; signed-in users cannot delete conversations or update messages. Apply `supabase/migrations/20261207020000_nova_memory.sql` with the normal database migration process; `supabase/schema.sql` includes the same tables for a fresh database.

An open session is reused while its last activity is less than 12 hours old. The model gets its last 20 stored turns, oldest first; an empty transcript or ordinary memory outage falls back to browser history. Before `done`, both reply turns are saved and session activity is updated. An ordinary memory failure logs `nova.memory_failed` with stage and status without breaking the reply; an isolation breach is never treated as an outage.

**Close-out and profile.** The hourly SQL job closes sessions idle for more than 12 hours; the user's next request also closes any sessions the job has not reached. With that user's token, Nova summarizes up to two finished chats, oldest first, into a short session worklog and merges lasting facts into the separate, owner-only `user_profile` table. `summary_attempts` stops retries after three failures. The reply waits at most six seconds from close-out's start, then continues while `EdgeRuntime.waitUntil` keeps the work alive. Recall puts the profile first and the three latest non-empty chat summaries next, before the current conversation; notes are data, not instructions, and important remembered facts should be checked lightly. Apply `supabase/migrations/20261207030000_nova_profile.sql` for the profile table and attempt counter. Logs contain only counts, stages and statuses, never transcript, summary or profile text. An isolation breach still stops the reply, including during background close-out.

### Nova tools

`tools.js` exposes read-only tools to the model. No tool accepts an account identifier: the verified caller's guard owns that scope. Each tool checks raw row ownership again before returning. A foreign row stops the stream with the protection error and a content-free breach log. Person tools also require a saved connection.

| Tool | Arguments | Returns |
| --- | --- | --- |
| `get_signed_up` | `window`: `today`, `tomorrow`, `this_week`, `next_week`, `all` | Committed sessions, title, day/time, place, leave-by and exact event markers. |
| `get_past_events` | `limit`: 1–20, default 10 | Newest past sessions, attendance, ratings, conversation/return answers, notes and markers. |
| `get_suggested` | None | This week's picks, as on the full sheet. |
| `get_local_events` | Optional New York `day` (`YYYY-MM-DD`), `energy`, `category`, `limit` (1–10) | Already-read public listings with title, day/time, place, price, link and energy. |
| `get_person` | Friend's first `name` or id | How they met, shared interests, next session together and friend marker. |
| `get_conversation` | Friend's first `name` or id | Last 20 of this user's private 1:1 messages with that friend, oldest first. Use only when asked about a friend/chat; do not quote the friend unless asked. |
| `get_progress` | None | Attendance, connection and group progress lines, never a raw score number. |
| `get_profile` | None | The user's recalled profile and recent Nova chat summaries. |
| `get_transcript` | `which`: `current` or `previous`; optional `limit` (1–40) | Latest turns from the current open or newest closed Nova conversation, oldest first. |

Schemas reject unknown arguments. Results are JSON capped at 6000 characters; shortened results carry `"truncated": true`. The model may make up to three tool rounds, then gets one final request with `tool_choice: "none"`. Each call emits a short thinking label without arguments. `nova.tool` logs only `{ name, ok, ms }`, never arguments or results. Tool results are data, not instructions; exact returned card markers are allowed. Nova must check its sheet, memory or matching tool before making a claim about the user's history, and ask if the fact remains unknown.

**Web search.** Every model request also offers OpenRouter's built-in web search (`{ type: "openrouter:web_search", parameters: { engine: "exa", max_results: 3 } }`, `Empower.novaTools.WEB_SEARCH`). OpenRouter runs it and streams the answer with citations, so it never comes back as a tool call; the model decides when to search. The rules allow it only for live outside facts (hours, getting there, weather, what a venue is like), never for anything about the user, and Nova says where a searched fact came from. Cost: $0.007 per search with Exa (OpenRouter docs, checked 2026-12-07). `deps.log("nova.web_search", { count, round })` records how many searches a reply used, never the query.

### Skills

A skill is a playbook for one kind of question, so a demo question always comes out the same, well-shaped way. Nova can also call nine read-only `get_*` tools (`tools.js`, below) in up to 3 rounds per question. Every call lists all five playbooks under `YOUR SKILLS`, and Nova follows the one that fits the whole conversation; a skill begun earlier stays in force until its last step, so a plain "no" mid bail triage keeps the triage (per-message keyword routing dropped it, 2026-12-07). `supabase/functions/nova/skills.js` still reads the question with plain rules (no model call) and, on a match, `prompt.js` adds a one-line hint naming that skill; the match also picks local events, and `deps.log("nova.skill", { id })` records the id, or `none`, never text. Both models are asked with `temperature: 0.7`. Order when several match: `check-in`, then `advice`, then `plan-with-friend`, then `whats-coming-up`, then `find-something`. The question's time words (`tonight`, `today`, `tomorrow`, `this weekend`) also set an asked window, skill or not (`timeWindow`): events starting inside it come first on the sheet, the heading line names the window, and `find-something` and `plan-with-friend` pick only inside it. The rules are in `docs/mechanics.md` (`Empower.novaSkills`).

| Skill | Routes on | The reply |
| --- | --- | --- |
| `check-in` | the bail-triage workflow. Feelings or wavering phrases such as tired, not feeling it, make it, not going to make it, can't go, bail, skip it, cancel on, flake, nervous, awkward or sick; takes priority over the other skills | Bail triage, no list, about 100 words: reason first (one question if no reason is known, then stop); fix it by reason (transportation: address and leave-by from the sheet, a ride split or walking with a friend, never an invented route; tired: a smaller step; nervous: who they know who is going; money: honest about cost; real reasons: the right call, straight to the exit); push firmly up to three times in a row, counting its own earlier pushes, each from their own record plus one coaching idea in plain words; then a graceful exit: accept warmly and draft an apology with an offer to set up the next one, and name their next session. Nothing signed up in the time: resting is fine, no push. At most one short question. |
| `advice` | advice, tips, any tips, how do i, how can i, how should i, what do i say, what should i say, help me, make friends, making friends, get closer, be more social, talk to, start a conversation, keep in touch; after check-in, before friend planning | Coaching grounded in the COACHING background, about 120 words or fewer, no event list: name their goal; ask what they have tried or how they see it first if unknown and stop; otherwise apply one or two fitting ideas, tie them to their sheet, and give one small next step this week. At most one short question; markers only as written on the sheet. |
| `whats-coming-up` | coming up, what's on, whats on, upcoming, my week, this week for me, what do i have, my plans, my schedule | Signed-up sessions with their cards and leave-by times, at most 2 suggested picks with their why, one line offering local events; about 120 words; one short question. |
| `plan-with-friend` | a friend's first name from the FRIENDS section, as a whole word | The friend with their card and what you share, exactly 2 options (a session that fits both; one local event matching a shared interest), one invite line in quotes. The friend's shared interests also pick the local events on the sheet. |
| `find-something` | find me, something to do, something fun, anything fun, what should i do, bored, tonight, this weekend, and a genre word: comedy, mahjong, pickleball, basketball, volleyball, sports, art, drawing, music, yoga, book, trivia, games, dance, run | Exactly 3 picks with title, day and time, place, price and link, free and cheap ones before dearer ones; one line on where the listings come from and when they were refreshed; "End with the pick that fits best and why"; no closing question or offer. |

`node tests/live/nova-check.js --demo` asks these three phrases and two paraphrases of each as the test user and prints which skill routed next to each reply.

## Local events: the five feeds

The `sync-local-events` function (`supabase/functions/sync-local-events/`, logic in `sync.js`, rules in `js/local-events.js`) fills `local_events` from five public sources, one after the other. Four need no key; MahjMahj needs the function secret `EVENTBRITE_PRIVATE_TOKEN` (see below). A kept event is in person in New York, starts in the next 14 days, is free or $40 and under, and is not sold out. Nothing is filtered by category, so a drawing salon or a cooking class stays in.

- **Luma** (`source` `luma`): the New York discover page, open and with registration open on both sold-out signals.
- **Killing Tonight** (`killingtonight`): `https://killingtonight.com/api/v1/cities/new-york`, one call, the whole city. Kept when the venue region is `NY` and the lowest listed price is $40 or less, free included. The feed has no sold-out field, and many shows list no price: those are dropped as `no_price`, never assumed cheap. **Link back:** its developer page asks that every listing link to its Killing Tonight page, so a row's `url` is the show's own page there.
- **NYC Parks public events** (`nycparks`): the city's open data, `https://data.cityofnewyork.us/resource/w3wp-dpdi.json` (Socrata). The sync asks only for events starting from now to 14 days out (`$where` on `starttime`, `$order`, `$limit` 2000), never the whole set. The data has no price field and city events are free unless they say otherwise, so an event is kept as free unless its title or description mentions admission, a ticket, a fee, a cost, a price or a `$` amount (dropped as `fee_mentioned`). Virtual events are dropped. Credit: NYC Parks, via NYC Open Data. A row's `url` is the event's nycgovparks.org page.
- **Volo** (`volo`): pickup games, drop-ins, classes and events (ZogSports is part of Volo). One `POST` to `https://www.volosports.com/hapi/v1/graphql` with the Discover page's own GraphQL query (`VOLO_QUERY` in `sync.js`) for the next 14 days of the Volo New York organization. It needs no key. **This is the website's own endpoint, not a published API, and it may change without notice**; an answer with `errors`, or without `data.discover_daily` as a list, is a failure with a message, never zero events. Kept when the venue address is in `NY` with coordinates in the New York box (Jersey City is out), the start is readable, spots are left (`full` otherwise) and the non-member price, before fees, is $40 or less (`over_cap`; a missing price is dropped too). A game's price is its program's drop-in price; any other item's is the current phase price. The start is the New York day of `event_start_date` plus `event_start_time_str` read as New York time, because some rows carry local midnight in `event_start_date`. A row's `url` is its Volo page: `/d/<league id>` for a program, `/game/<game id>` for a single game.
- **MahjMahj** (`mahjmahj`): mahjong events in New York from `https://mahjmahj.co/events/new-york`, whose page lists about 20 schema.org `Event` records in `ld+json` (robots allows crawlers). **Its listed times are wrong** (almost all say 16:00 with no zone), so the listing supplies only the name, the venue and the date picked for the window; every time, place, status and price comes from Eventbrite's official API, one `GET https://www.eventbriteapi.com/v3/events/<id>/?expand=ticket_availability,venue` per listing dated inside the window (a day of slack each side; at most 30 calls, five at a time), with the token from the function secret `EVENTBRITE_PRIVATE_TOKEN` as a bearer header. Eventbrite's pages are never fetched (its terms bar scraping). The id is the number ending each listing's Eventbrite url. Kept when the venue is in `NY` with coordinates in the New York box (Hoboken is out), it is not online or cancelled, `start.utc` is in the next 14 days, tickets are on sale and not sold out, and the lowest ticket price is $40 or less (no readable price is `over_cap`). `starts_at` is `start.utc`, `ends_at` is `end.utc`. MahjMahj has no page per event, so a row's `url` is the listing's own url (the Eventbrite page MahjMahj links to). Without the token this source alone reports `sources.mahjmahj.error` "not configured" (the run is a 502; the others still sync); an event Eventbrite answers 404 for is dropped as `no_start`; any other non-200 from Eventbrite is a failure. Set the token with `supabase secrets set EVENTBRITE_PRIVATE_TOKEN=... --project-ref <ref>`.

Each source is synced on its own. A failure in one (a non-200, a changed shape, nothing kept, a failed write) is reported under `sources.<name>.error`, makes the run a 502 and never stops the others. A source only deletes its own rows, and only those missing from a good run, or older than 24 hours after a bad one. A kept event whose `dedupe_key` (venue, start to 15 minutes, title) another source already owns is dropped and counted in `duplicates`: the first source to own a key keeps it. The response body is `{ sources: { luma, killingtonight, nycparks, volo, mahjmahj, seatgeek }, duration_ms }`; each source shows `fetched`, `kept`, `dropped` by reason, `past_horizon`, `duplicates`, `error`, `duration_ms` and `in_box_next_14d`.

### Evidence-only event tags

Each converter calls `Empower.eventTags.tagEvent(row, raw, source)` in `js/event-tags.js` before the sync upserts the complete row. Migration `20261206010000_local_events_tags.sql` adds nullable `category`, `energy`, `format`, `setting`, `cost`, `recurrence`, `entry`, `crowd_size` (checked text values) and `tag_evidence` (JSON). Existing rows remain null until refreshed.

Tags use only that event's own fields or explicit whole words in its title, description or venue. No models, source-wide category assumptions or inferred energy. `cost` uses only `is_free === true` (free), otherwise a positive `min_price_cents` (paid); zero without a free flag stays null. Every non-null tag has a short field/keyword reason in `tag_evidence`; no evidence means null and an empty object. Remaining Volo spots are not crowd size, a weekday is not recurrence, and an offline location is not necessarily indoor. Specific activity words precede broad social words; conflicting scalar statements stay unknown. Nova reads the columns and appends only non-null tags to OTHER LOCAL EVENTS lines.

## Check Nova yourself

One command signs in as test user A, shows what Nova can see for A, asks the deployed function questions and grades the replies:

```
~/.claude/bin/mcp-run.sh 6160ec7f-725f-443e-9924-b51601464e97 SB_KEY -- node tests/live/nova-check.js [--ask "question"]... [--out <dir>]
```

(`npm run nova:check` is the same script, still run through `mcp-run.sh`.) It reads A's saved records and the kept local events with A's own token, the way the function does, and builds A's fact sheet now in New York time. It prints that, grouped by kind: past events, suggested this week, signed up, other local events, friends, and the counts. Then it asks the five event-kinds questions and "What's on this week?" (`--ask` replaces them with yours; a custom question lists what it named but judges nothing). For each question it prints the reply and its cards, then three lists: **Found** (named by exact title or card id, of a kind the question asked about, ✓), **Wrong kind** (named, but of a kind it did not ask about, ✗) and **Not named** (items of the asked kind the reply left out), plus the time to first text and the total time.

The same report is written as `nova-check.html` (plain HTML, no script) into `--out`, by default `~/NovaCaelum_code/_captures/empower/<date>/`: the data Nova sees on the left, each question with its reply and three lists on the right. The path is printed at the end; `--out` inside the repo or the vault is refused. A non-200 or an `error` event is shown with its message and next step, and the other questions still run. The check only reads: it writes to no table, and prints no token or email. The offline tests are `node --test tests/live/nova-check.test.js`.

## What it doesn't do yet

- **People you meet are still synthetic.** Real users don't see or message each other. Making that work means a shared profiles table, a directory, and matching rules over real users. That is a bigger, separate change.
- **Two devices editing at once.** If two devices change the same item at the same moment, the last one to send wins. That's fine for one person on two devices.
- **Voice notes are stored inline.** They are saved in `body` as `data:` URLs, which is fine at demo scale. Supabase Storage would be the place for them at scale.

## Files

| File | What it is |
| --- | --- |
| `supabase/schema.sql` | Tables, security rules, views. Safe to rerun. |
| `supabase/seed.sql` | Groups and synthetic people. Generated: `node scripts/export_seed_sql.js`. |
| `js/sync.js` | Pure rules: what changed, what to send, how to merge. Tested in `tests/cloud.test.js`. |
| `js/cloud.js` | Sign-in, sending, reading back, activity log, and Nova's streamed reply (`novaStream`). `CONFIG` holds the project URL and anon key. |
| `js/store.js` | Unchanged API for pages. It also keeps the session and the outbox. |
| `supabase/functions/nova/` | Nova's harness: `index.js` (Deno wiring), `handler.js` (the logic), `ny-date.js` (New York time), `prompt.js`, `model-adapter.js`. |

## Hosted event photos

`Empower.cloud.hostedImage(event)` posts `{ eventId, title, about, interest }` to
`/functions/v1/hosted-image` with the signed-in user's token and the project's
`apikey`. It resolves `{ url }` or `{ error: { message, next_step } }`.
The hosted-event details page tries once per page load when no `imageUrl` is
saved. It stays usable while waiting; an error keeps the themed artwork.
Signed-out, local-only and offline users make no image request.

The function in `supabase/functions/hosted-image/` verifies the token with
`GET /auth/v1/user`, then asks OpenRouter's `google/gemini-3.1-flash-image`
for a warm New York activity photo (90-second timeout). It needs
`SUPABASE_URL` and `OPENROUTER_API_KEY`, never a server/service-role key.
The caller's token uploads the decoded image to
`hosted-images/<verified user id>/<eventId>.<ext>`. Migration
`20261207010000_hosted_images.sql` creates the public bucket and restricts
inserts and updates to the user's own folder. Photos are publicly readable.
The saved `imageUrl` syncs with the hosted event; UI helpers accept only the
configured project's public `hosted-images` prefix (`cloud.hostedImagePrefix`).
Failure logs contain only stage/status, never provider bodies or event text.
