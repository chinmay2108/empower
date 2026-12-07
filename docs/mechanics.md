# Mechanics: what the UI can call

The app's rules and data live in plain JavaScript files that any screen can call. The UI decides how things look; these decide what is true. If a screen needs something that isn't here, add a function here (with a test) instead of putting the rule in the page.

Every page loads, in this order: `data/groups.js`, `js/ui.js`, `js/store.js`, `js/schedule.js`, `js/logic.js`, then its own script.

## Time

| Call | Returns |
| --- | --- |
| `Empower.clock.now()` | The app's current `Date`. Always use this, never `new Date()`, so demo time travel works. |
| `Empower.clock.shiftHours(n)`, `.jumpTo(date)`, `.reset()` | Demo only: move the app clock in this browser. |

## Saved data: `Empower.store`

| Call | Returns |
| --- | --- |
| `getProfile()` / `saveProfile({ name, interests[], freeSlots[], step, traits, createdAt })` | The user's profile or `null`. `freeSlots` like `"thu-eve"`, `"sat-am"`. `step` is `"cozy"`, `"social"` or `"open"`; read it with `Empower.logic.stepOf(profile)`, which also handles older profiles that saved `comfort` instead. `traits` comes from `traitsFromAnswers`. |
| `getAnswers()` / `saveAnswer({ questionId, choice, at })` | Answers to "this or that" questions. `choice` is `"a"`, `"b"` or `"skip"`; `at` is an ISO time from `Empower.clock.now()`. Saving again replaces that question's answer. |
| `getGroups()` / `getGroup(id)` | Recurring groups from `data/groups.js`: 15 real weekly New York groups. Each has `address` (ending in its borough and NY), `source` (public link), `checked` (date researched) and `verify` (what a human should still confirm). `tests/groups.test.js` enforces these fields. |
| `getCommitments()` / `getCommitment(id)` | All commitments, or one. |
| `addCommitment({ sessionId, groupId, startsAt, leaveAt, travelMode, withPersonId? })` | The saved commitment, `status: "committed"`. `withPersonId` is set when it was made together from chat (`commit.html?session=...&with=u123`). |
| `updateCommitment(id, changes)` | The updated commitment. Status moves to `"attended"`, `"cancelled"` or `"missed"`. |
| `getReflections()` / `addReflection({ commitmentId, enjoyed, talkedToSomeone, wouldReturn, note })` | Reflections. `enjoyed` is 1 to 3. |
| `resetAll()` | Erases this browser's data and the demo clock. |

## Sessions: `Empower.schedule`

| Call | Returns |
| --- | --- |
| `upcomingSessions(groups, fromDate, days)` | Dated sessions, soonest first. Session id is `groupId@YYYY-MM-DD`. A group meets on each day in its optional `weekdays` list, otherwise on its one `weekday`. |
| `sessionById(groups, id)` | One session, or `null`. |
| `dateKey(date)` | Local date as `"YYYY-MM-DD"`. |

## Rules: `Empower.logic` (pure, unit tested)

| Call | What it decides |
| --- | --- |
| `slotFor(date)` | The free-time slot a moment falls in, e.g. `"thu-eve"`, `"sat-am"`. |
| `scoreSession(session, group, profile, history)` | Picks v2 ("Glad you went", PRD section 4): `{ score, reasons[] }`, reasons sorted by points. Free time +4/-4, still-free check -3, been before +3, would go back +2 / probably not -4, people you've met going +1 each (+2 at Kindling or warmer, max +5), interests +2 plus 1 per shared (max +4), one step up -3, comfort-step structure points, first try +1 while under 2 regular groups, quiz style +2, novelty +1, rhythm +1. |
| `pitch(session, group, profile, history, used)` | `used` (optional array) collects phrasings already on the page so three picks never repeat one.  The line under a pick on This week, in a friend's voice: a personal hook (who's going, "last time you said you'd be back", how often they've been, or new to them) plus why it's worth it (habit forming, or the group's description). Several phrasings per situation, picked by a hash of the user and session, so lines vary week to week but not on refresh. |
| `historyFor(profile, commitments, reflections, groups, now, familiarBySession)` | The `history` scoreSession needs: attended groups and slots, visits per group (`visitsByGroup`), regular group count, latest "would go back" per group, hidden groups ("probably not" twice), slots to check, familiar faces. |
| `rankPicks(sessions, groups, profile, commitments, now, limit, extras)` | Top picks, one per group: `[{ session, group, score, reasons }]`. Skips hidden groups and groups 2+ steps above the user. `extras`: `{ reflections, familiarBySession }`. |
| `explain(reasons)` | One sentence for "why this fits you". |
| `whyRecommended(pick)` | The text behind the info badge on a recommended event on the Events tab, from one `rankPicks` pick: "Recommended because" and its top two reasons, or a plain line when there are none. The only place that text is written, so a why written by Nova can replace it without touching the screen. |
| `findConflict(commitments, session, groups)` | The overlapping commitment, or `null`. |
| `suggestLeaveTime(startsAt, travelMode)` | `"HH:MM"` (walk 25, bus 30, bike or drive 20 minutes before). |
| `cancellationOutcome(commitment, now)` | `"cancelled"` if 24h+ ahead, else `"missed"`. |
| `canCheckIn(commitment, group, now)` | From 30 minutes before the start to 12 hours after the end. |
| `effectiveStatus(commitment, group, now)` | Treats an unmarked commitment as `"missed"` once the check-in window closes. |
| `todaysCommitments(commitments, now)`, `nextCommitment(commitments, now)` | For Home. |
| `upcomingCommitments(commitments, now, days)` | What the user is booked for on the Events tab: committed sessions starting after now and within `days` days (14 if left out), soonest first. |
| `awaitingReflection(commitments, reflections)` | Attended sessions not rated yet. |
| `lastNoteFor(commitments, reflections, commitment)` | The most recent non-empty note from another session at the same group, as `{ note, startsAt }`, or `null`. Shown on the rating form as "Last time you wrote". |
| `progressByGroup(commitments, groups)`, `totalHours(...)` | Sessions and hours per group, from attended sessions. |
| `eventStats(commitments, reflections, connections, groups)` | The user's own record for the Events tab, facts not a score: `{ attended, favourite, mostMet, wentBack }`. `favourite` is `{ group, great, rated }`, the group rated highest on average (Good or better); `mostMet` is `{ group, people }`, the group where they added the most people; `wentBack` is `{ group, visits, times }`, their most-visited group and every return visit across groups. Each part is `null` until there is something to say. |
| `showUpScore(commitments, groups, now)` | `{ attended, total }` over the last 10 resolved commitments. |

### Quiz, comfort step and daily question

Questions live in `data/questions.js` (`Empower.QUESTIONS`). Pages that use them load it after `js/people.js`. Option `"a"` leans to -1 and `"b"` to +1 on its dimension: `energy` (small and familiar vs big and lively), `style` (doing vs talking), `novelty` (same vs new), `rhythm` (routine vs spontaneous).

| Call | What it decides |
| --- | --- |
| `traitsFromAnswers(answers, questions)` | `{ energy, style, novelty, rhythm }`, each -1 to 1: the average lean of answered pairs. Skips are ignored; no answers gives 0. |
| `startingStep(traits)` | `"cozy"` if energy is -0.5 or lower, `"open"` if 0.5 or higher, else `"social"`. |
| `personaFor(traits)` | One of six hidden personas, e.g. `"cozy-doing"`. For the algorithm and logs only; never shown. |
| `stepOf(profile)` | The comfort step. Maps old `comfort` values: anxious to cozy, nervous to social, easy to open. Default `"social"`. |
| `dailyQuestion(questions, answers, now)` | The next unanswered pair, or `null` if an answer or skip was saved today or the bank is used up. |

In `scoreSession`, Cozy and Social get +2 for high structure and lose points for open mingling (Cozy also +1 for 10 people or fewer). A `style` of -0.5 or lower adds +2 for `mode: "doing"` groups; 0.5 or higher adds +2 for `mode: "talking"` groups.

### Say vs do: "Still free Thursday evenings?"

| Call | What it decides |
| --- | --- |
| `slotsToCheck(profile, commitments, groups, now)` | Free slots with 2 or more misses in the last 4 weeks since the user last said "still free" (`profile.slotConfirmedAt`). Early cancellations don't count. Asked every time it happens again. Until answered, `rankPicks` takes 3 points off sessions in those slots. |
| `answerSlotCheck(profile, slot, stillFree, now)` | A new profile: yes restarts the count for that slot; no removes the slot from `freeSlots`. |

### Comfort ladder

| Call | What it decides |
| --- | --- |
| `groupLevel(group)` | `"cozy"` (high structure, 10 or fewer), `"social"` (not open mingling, 15 or fewer) or `"open"`. |
| `levelGap(group, step)` | Steps a group sits above the user's step. `rankPicks` drops groups 2 or more above; `scoreSession` takes 3 points off groups 1 above. |
| `stepUpDue(profile, commitments, reflections)` | The next step once there are 3 attended sessions rated Good or Great since `profile.stepChangedAt`; else `null`. The app never moves anyone down. |
| `stepDown(step)` | One step down (the user's choice in Me), stopping at `"cozy"`. |

### Empower score

| Call | What it decides |
| --- | --- |
| `Empower.store.getMeetups()` / `addMeetup({ personId, at, confirmed })` | Private meetups with a match, outside sessions. |
| `empowerScore(meetups, answers, messages?, now?)` | The public score: 10 per confirmed meetup, 1 per real answer, 1 per distinct person/New York calendar day with a sent (`"me"`) message, minus 2 per waiting thread; minimum 0. App messages and session thread posts earn nothing. Without messages/now, the original meetup/answer formula is unchanged. |
| `emberLevel(score)` | How the score's ember looks: `{ level, name, next }`; spark 0-9, warm 10-29, glow 30-59, blaze 60+. |
| `scoreParts(meetups, answers, messages?, now?)` | `{ meetups, answers, chatDays, waiting }` behavior counts; without messages, the original `{ meetups, answers }` shape is unchanged. |
| `waitingOn(messages, now)` | `[{ personId, days }]`, oldest first; `days` is whole elapsed 24-hour days. A thread waits only when its chronological last message is from `"them"`, ends in `?` after trailing whitespace, and is strictly older than 48 hours. |
| `awaitingReply(messages, now)` | `[{ personId, text, at, days, overdue }]`: every 1:1 thread whose chronological last message is from `"them"`, so the user speaks next. `waitingOn`'s overdue questions come first, oldest first; the rest newest first. Home's action inbox draws one person card for each. |
| `chatList(messages, now)` | The chat list on People: one row per person with at least one saved message, `[{ personId, last, turn, waitingDays }]`. `last` is the chronological last message. `turn` is `"yours"` when it came from them or from the app and `"theirs"` when it came from the user. `waitingDays` is `waitingOn`'s `days` for that person, else `null`. Your turn first; newest conversation first inside each turn. A message with no `personId` or an unreadable `at` is skipped. |
| `Empower.store.allMessages()` | All saved 1:1 messages across people, never session thread posts; used for the chat part of the score. |
| `Empower.ui.ember(score, size)` | The score as a flame plus the number; the flame warms with the level. |
| `Empower.ui.avatar(person, size)` | The person's photo from `data/photos.js` (`Empower.PHOTOS`, id to file in `img/people/`), or their initials. |
| `canLogMeetup(meetups, personId, now)` | `false` if a meetup with that person was already logged today. |
| `Empower.people.scoreOf(person)` | A synthetic person's fixed public score (0 to 120). |
| `Empower.people.confirmsMeetup(person, profile, together, userKey)` | Whether a synthetic person confirms a meetup: yes if they're a mutual match. A real backend (E12) replaces this with the other person tapping confirm. |
| `Empower.ui.toast(text)` | A short message at the bottom of the screen with a light vibration, for small wins. |

## Observability

`Empower.log("area.what_happened", details)` at key moments. Current events include `onboarding.completed` (with `step` and `persona`), `home.daily_answered`, `person.meetup_logged`, `reflect.stage_up`, `reflect.step_up`, `me.stepped_down`, `home.slot_checked`, `me.persona_loaded`, `events.swiped_right`, `events.swiped_left`, `browse.viewed`, `lab.ran`, `prep.intro_shown`, `thread.viewed`, `thread.posted`, `chat.voice_sent`, `chat.voice_played`, `ui.toast`, `commit.saved`, `commit.conflict`, `prep.checked_in`, `prep.cancelled`, `reflect.saved`.

## Tests

`node --test tests/*.test.js` runs the logic tests. GitHub runs them on every PR ("App unit tests").

## People: synthetic population and matching

`data/population.js` holds **500 synthetic people** (invented by `scripts/generate_population.py`, fixed seed). They are not real users. Each has interests, free times, a comfort step, and memberships in 1 to 3 groups with a weekly attendance probability. A few per group are regulars.

| Call | Returns |
| --- | --- |
| `Empower.store.getPopulation()` / `getPerson(id)` | The synthetic people. Read-only. |
| `Empower.store.getConnections()` / `addConnection({ personId, sessionId, groupId })` | People the user added after a session. |
| `Empower.store.getMessages(personId)` / `addMessage({ personId, from, text, sessionId? })` | Chat history. `from` is `"me"`, `"them"` or `"app"`. |
| `Empower.people.hash01(text)`, `weekIndex(date)` | Building blocks: a repeatable number in [0, 1) from text; weeks since Jan 4, 2026. |
| `Empower.people.attends(person, groupId, week)` | Whether one person goes to a group that week. |
| `Empower.people.attendeesOf(population, session)` | Who was at (or is going to) a session. Same answer every time, for any week. |
| `Empower.people.groupStats(population, groupId, now)` | `{ people, regulars, avgTurnout }` over the last 8 weeks. |
| `Empower.people.sharedInterests(person, profile)` | Interests in common. |
| `Empower.people.sessionsTogether(person, commitments)` | Sessions the user attended where this person was too. |
| `Empower.people.addBackChance(person, profile, together)` / `willAddBack(...)` | Whether a person adds the user back (0.2 base, plus shared interests, their warmth, and time together, max 0.9). Deterministic per person and user. |
| `Empower.people.suggestPlan(person, profile, groups, sessions, now, excludeSessionIds)` | A session to go to together, or `null`. |
| `Empower.people.reply(person, text, turn)` | A rule-based chat reply. Session 9 (agentic UX) could swap this for a model. |
| `Empower.people.replyToVoice(person, turn)` | What a synthetic person says back to a voice note; warmer people sound warmer. |
| `Empower.people.introFor(population, session, profile, connections)` | At most one intro per session (E9): a regular there (4+ of the last 8 weeks) who's going, shares an interest, and isn't added yet. `{ person, shared[] }` or `null`. Shown on the day-of plan. |
| `Empower.people.familiarFaces(population, commitments, connections, minSessions)` | People you keep seeing but haven't added: `[{ person, sessions, last }]` (`last` = latest commitment together, to add them from), 3+ sessions together by default, top 5. Shown at the bottom of the full list on People (`people.html?view=all`) as "Familiar faces". |
| `Empower.people.lastSeenTogether(person, commitments)` / `needsNudge(person, commitments, now)` | Latest session together; `true` once it's been 3 weeks. Stages never cool down; People shows a nudge instead. |
| `Empower.people.warmGoing(population, session, connections, commitments, groups, profile)` | Matches at Kindling or warmer going to a session, for prep ("Emeka will be there"). |
| `Empower.people.familiarGoing(population, sessions, connections, commitments, groups, profile)` | `{ sessionId: { count, warm, firstName } }`: people the user has met who are going; `warm` = matches at Kindling or warmer. |
| `Empower.people.friendsGoing(population, sessions, connections)` | `{ sessionId: [person, ...] }`: the people the user has added who are going to each session, for the faces under an event on the Events tab. Sessions with nobody they know are left out. |
| `Empower.people.timeTogether(person, commitments, groups)` | `{ sessions, hours, plans, weekendSessions, byGroup }` with one person. Sessions you both attended count; a commitment made together from chat (`withPersonId`) counts as both there. |
| `Empower.people.warmthStage(time, matched)` | `"spark"` (matched), `"kindling"` (3 sessions), `"warm"` (10 hours and a plan made together), `"glow"` (50 hours), `"bonfire"` (90 hours), or `"none"`. Unmatched people stop at kindling. |
| `Empower.people.stageRank(stage)` | Position of a stage, to check whether it went up. |
| `Empower.people.pairTags(person, commitments, groups)` | Shared-history tags: `"<Group> regulars"`, `"First-timers"`, `"Weekend crew"`, `"Plan makers"`. Shown only to the pair. |

To regenerate the population: `python3 scripts/generate_population.py`.

## Demo: sample users

`js/demo.js` (pure, unit tested) builds six weeks of made-up history so a class demo shows stages, tags, the score and the ladder right away. Me loads it after `data/questions.js`.

| Call | Returns |
| --- | --- |
| `Empower.demo.list()` | `[{ key, label }]`: `maya` (Cozy, hands busy), `rick` (Social, a bit of everything), `priya` (Open, big crowds and good talks). |
| `Empower.demo.build(key, now, groups, population, questions)` | `{ profile, answers, commitments, reflections, connections, meetups, messages }` for six weeks before `now`. Me > Demo tools erases this browser's data and saves these through `Empower.store`. |

## Matching Lab (E8)

`js/lab.js` (pure, unit tested) simulates the synthetic population for a number of weeks under three strategies: `random`, `interests` (most shared interests) and `empower` (`rankPicks`). Each week one session is picked per person; a behavior model written at the top of `js/lab.js` decides if they go and if they liked it. The page is `pages/lab.html` (linked from Me > Demo tools).

| Call | Returns |
| --- | --- |
| `Empower.lab.strategies` | `["random", "interests", "empower"]`. |
| `Empower.lab.showChance(person, session, group)` | The model's chance they go: reliability, x0.3 outside their free times, x0.7 one comfort step up, x0.4 two or more. |
| `Empower.lab.likeChance(person, group, beenBefore)` | The model's chance they rate it Good or Great (0.05 to 0.95). |
| `Empower.lab.simulatePerson(person, strategy, start, weeks, groups, population)` | `{ commitments, reflections, kindlingByWeek[] }` for one person. |
| `Empower.lab.run(population, groups, start, weeks, limit)` | Per strategy: `{ people, committed, showUpRate, likedRate, returnRate, kindlingAt4, kindlingAt8 }`. Deterministic. |

## Session threads (E16)

A thread per session for everyone who went, open for 7 days after it ends. Text only; photos wait for a real backend (E12). Page: `pages/thread.html?c=<commitment id>`, linked from check-in and from a past session's plan.

| Call | Returns |
| --- | --- |
| `Empower.logic.threadOpen(commitment, group, now)` | `"open"` from check-in until 7 days after the session ends, then `"closed"`; `"locked"` if not checked in. |
| `Empower.people.threadSeed(population, session, groupDurationMin)` | Synthetic posts from 2 or 3 people who were there: `[{ personId, name, text, at }]`. Same session, same posts. |
| `Empower.store.getThreadPosts(sessionId)` / `addThreadPost({ sessionId, from, text, at })` | The user's posts and replies. `from` is `"me"` or a person id. |

## Chat screens and voice notes

| Call | Returns |
| --- | --- |
| `Empower.ui.composer(placeholder, onSend, onVoice)` | The message box pinned to the bottom of chat and thread screens. `onSend(text)`. With `onVoice`, an empty box shows a mic: tap to record up to 60 seconds, then Send or Cancel; `onVoice({ audio, seconds })` gets the note as a `data:audio/...` URL. Needs https or localhost and microphone permission. |
| `Empower.ui.canRecord()` | Whether this browser can record voice notes here. |
| `Empower.ui.voiceNote(src, seconds)` | A playable voice-note bubble (play, progress, length). Only `data:audio/` URLs are accepted. |
| `Empower.ui.chatTime(iso)`, `Empower.ui.scrollToLatest()` | "6:31 PM" for bubbles; keep the newest message in view. |

Voice notes are saved in this browser with the message (`audio`, `seconds`). `addMessage` and `addThreadPost` return `null` when storage is full, so the page can say so. A minute is roughly 100 KB.

### This week: swipe to decide

This week (`pages/events.html`) is a hub with four parts, top to bottom: a banner for this week's picks, lit while `picksPending` is true; what the user is booked for in the next two weeks (`upcomingCommitments`), as posters with the faces of the people they added who are going (`Empower.people.friendsGoing`); their record (`eventStats`); and three other events they might like (`rankPicks`, skipping groups they passed on, are booked for, or will meet in the picks), each with an info badge whose text comes from `whyRecommended`. "Host an event" sits beside the heading.

The picks live at `pages/events.html?view=picks`: one pick at a time as a card: swipe right (or tap the check) to commit, left (or the cross) for the next best. Up to 3 a week; after 3 passes the user lands on `pages/browse.html`, the full list.

| Call | What it decides |
| --- | --- |
| `passesThisWeek(passes, now)` | Passes from the last 7 days. |
| `undoPass(passes, sessionId)` | Returns a new list without the most recent pass of that session. Unknown session: list unchanged. Used by Undo on This week. |
| `UNDO_GRACE_SECONDS` | 8. After the last pass, This week waits this long, with Undo showing, before moving to the full list. |
| `swipesLeft(passes, now)` | Picks left to see this week: 3 minus passes this week, never below 0. |
| `picksPending(commitments, passes, now)` | Whether this week's picks are still to select: `true` while a pick is left to see (`swipesLeft` above 0) and nothing is chosen, meaning no commitment still ahead and none made in the last 7 days (cancelled ones do not count). Home lights its weekly-picks band on this. |
| `Empower.store.getPasses()` / `addPass({ sessionId, groupId, at })` / `removePass(sessionId)` | Picks swiped left. `rankPicks` skips their groups via `extras.passedGroupIds`. |
| `Empower.store.getFavorites()` / `toggleFavorite(personId)` | Ids of the people the user starred on People. `toggleFavorite` adds or removes one and returns `true` if they're now a favourite. Tested in `tests/favorites.test.js`. |


## Cloud sync: `Empower.cloud` and `Empower.sync`

Off until `js/cloud.js` has a Supabase URL and anon key. Pages keep calling `Empower.store` exactly as before; when the user is signed in, the store queues each change and `Empower.cloud` sends it. Setup, the database and the harness API: `docs/backend.md`.

| Call | What it does |
| --- | --- |
| `Empower.cloud.enabled()` | Whether a Supabase project is connected. |
| `Empower.cloud.status()` | `{ enabled, signedIn, email, pending, lastSync }` for the Me page. `pending` is changes not yet sent. |
| `Empower.cloud.signIn(email)` / `signOut()` | Email a sign-in link (it returns to `index.html`). Sign out forgets the session; data stays in this browser. |
| `Empower.cloud.syncNow(first)` | Send queued changes, then read the cloud's copy. Resolves `true` if this browser's data changed. |
| `Empower.store.getSession()` / `saveSession()` / `clearSession()` / `getOutbox()` / `queueOps(ops)` / `settleOutbox(sent)` / `snapshot()` / `replaceLocal(kind, value)` | Used by `js/cloud.js` only, not by pages. |

Rules in `js/sync.js` (pure, tested in `tests/cloud.test.js`). Each saved item is a row `{ kind, id, body }`; an op is a row to save, or `{ kind, id, body: null }` to delete.

| Call | What it decides |
| --- | --- |
| `idOf(kind, item)` | The row id: `"me"` for the profile, the person id for a favourite, the session id for a pass, the question id for an answer, otherwise `item.id`. |
| `diff(kind, oldValue, newValue)` | The ops that turn one saved value into another. Unchanged items give no op. |
| `coalesce(outbox, ops)` | Adds ops to the outbox; a newer op for the same row replaces the older one. |
| `settle(outbox, sent)` | The outbox without the ops the server confirmed. An op that changed meanwhile stays. |
| `fromRows(rows)` | Database rows back into `{ profile, commitments, ... }` as the store keeps them. |
| `merge(kind, cloudValue, localValue)` | First sign-in on a device: the cloud's items, then items only this browser had. Profile: the cloud's if it has one. |
| `canonical(value)` / `same(a, b)` | JSON with sorted keys, so items compare equal however the database ordered their keys. |
| `parseAuthHash(hash, nowMs)` | The session from a sign-in link's `#access_token=...`, `{ error }` for a failed link, or `null`. |
| `decodeJwt(token)` | The claims in a Supabase access token (`sub` is the user id). |
| `inFilter(ids)` | A quoted PostgREST filter: `in.("a","b")`. |

## Hosting your own event

Like Partiful, but tied to the loop: you host, people answer, and after it you check in who came, which logs meetups and adds the new people you met. Entry: the "Host an event" button beside the heading on the Events tab (`events.html`, `browse.html`). Pages: `hosting.html` (your events), `host.html` (create or edit, `?id=`), `hosted.html?id=` (the event page). All guests are synthetic people from `data/population.js`.

| Call | What it does |
| --- | --- |
| `Empower.store.getHostedEvents()` / `getHostedEvent(id)` / `addHostedEvent(value)` / `updateHostedEvent(id, changes)` | Events you host. Save only a value that passed `validateHostedEvent`. Cancel with `updateHostedEvent(id, { status: "cancelled", cancelledAt })`. |
| `HOST_INTERESTS` / `HOST_LIMITS` | The themes an event can have, and the limits the checks use (title length, how far ahead, hours, capacity, invites). |
| `hostedArt(interest)` | The artwork name for a theme (`img/<name>.jpg`); `"market"` if none. |
| `hostedEnd(event)` | When it ends: `startsAt` plus `hours`. |
| `validateHostedEvent(fields, now, ctx)` | `{ ok, errors: { field: message }, value }`. Checks name, place, description length, a start 30+ minutes away and within 90 days, 1 to 12 hours, audience `friends` / `fof` / `open`, theme, capacity 2 to 200 or none, invitees only from people you've added (at least one for `friends`), and no clash with another event you host or a session you're going to. `ctx: { connectionIds, commitments, hostedEvents, editingId }`. |
| `hostedPhase(event, now)` | `"cancelled"`, `"upcoming"`, `"live"`, `"ended"` (over, not checked in) or `"done"`. |
| `canEditHosted(event, now)` / `canCheckInHosted(event, now)` | Edit or cancel only before it starts; check in from the start until it's done. |
| `hostedByTime(events, now)` | `{ next, past }`: upcoming and live soonest first; the rest latest first. |
| `metAtName(connection, groups, hostedEvents)` | Where you met someone, for "Met at ...": their group, or the event you hosted. |
| `inviteText(event, hostName)` | The invite to paste into a text: name, day and time, place, description. |
| `Empower.people.areFriends(a, b)` | Whether two synthetic people are friends (they share a group, and a fixed 12% of such pairs are). |
| `Empower.people.guestList(event, ctx)` | Who knows about it and their answer by `ctx.now`. `friends`: only invitees. `fof`: plus half of your matches' friends. `open`: plus 30% of strangers who share its theme. Each answers going, maybe or declined, more often yes if they're free that slot and like the theme; answers arrive over the 36 hours after you create it (sooner if it's soon). Past the capacity, a yes waits on the waitlist. Uninvited people appear only once they say going or maybe. |
| `Empower.people.rsvpCounts(list)` | `{ going, maybe, waitlist, pending, declined }`. |
| `Empower.people.afterParty(event, attendeeIds, guests, ctx)` | What to save after check-in: a meetup with each person you already knew who came (confirmed like "We met up"; none if one is already logged that day), and a connection, "met at" this event, for each new person. |

## Agent: `Empower.agent`

Nova, the personal agent the user chats with (named Nova on December 4, 2026, with Daniel's approval; the API keeps the name `Empower.agent`). Owner Daniel (agent harness). `js/agent.js` is the harness client: it streams the reply from the nova function (`docs/backend.md`) when it can, and otherwise the stand-in answers from the user's own saved data. Either way this contract holds. A page that uses it loads `js/agent.js` after the shared scripts and before its own script, and reads and writes nothing but this API.

```js
Empower.agent = {
  send(request, handlers) -> handle,
  suggestions() -> string[],   // 3 or 4 non-empty starter prompts
  available() -> boolean       // always true: the stand-in can always answer
};
// request:  { text: string (non-empty after trim), history: Array<{ from: "me" | "agent", text: string }> }
// handlers: { onThinking?(chunk), onText?(chunk), onCard?(card), onDone?(), onError?(message) }  (each optional)
// handle:   { stop() }
// card:     { kind: "event", commitmentId } | { kind: "friend", personId } | { kind: "progress" }
```

| Call | What it does |
| --- | --- |
| `send(request, handlers)` | Starts a reply and returns at once. Everything comes back through the handlers. |
| `handle.stop()` | Ends the reply early. |
| `suggestions()` | The starter prompts for an empty conversation. |
| `available()` | Whether the agent can answer right now. |

Cards carry ids only. The screen draws them from saved data: an `event` card's `commitmentId` is a commitment in `Empower.store.getCommitments()`, a `friend` card's `personId` is a person in `Empower.store.getPerson()`, and a `progress` card has no id (the screen reads `showUpScore`, `progressByGroup` and `totalHours`).

### The rules

Every agent is held to these by `tests/contract/agent-contract.js`, one test per rule. `tests/agent.test.js` runs the file twice: on the stand-in, and on the harness client replaying a real recorded stream from the nova function.

1. No handler is called synchronously inside `send()`.
2. All `onThinking` calls (zero or more) come before the first `onText`.
3. `onText` chunks are non-empty strings. A reply may arrive as one chunk or many.
4. `onCard` may arrive at any point before the terminal call. An `event` card's `commitmentId` resolves via `Empower.store` to a saved commitment; a `friend` card's `personId` resolves to a person. `progress` carries no id.
5. Exactly one terminal call: `onDone()` or `onError(message)` with a non-empty plain-language message. Nothing is called after it.
6. `stop()` is idempotent. After `stop()`, no further `onThinking`, `onText` or `onCard`; `onDone` is called exactly once if the reply had not already ended.
7. An invalid request (empty or blank text, no `history` array) ends in `onError`, never a throw.
8. Missing handlers are skipped, never a throw.

### What the harness client does

When three things hold (`Empower.cloud.status()` says the app is configured and the user is signed in, and `navigator.onLine` is not `false`), `send` calls `Empower.cloud.novaStream({ text, history }, onEvent)` (`js/cloud.js`, below) and passes each server-sent event on as it arrives: `thinking` to `onThinking`, `text` to `onText`, `card` to `onCard`, then `done` to `onDone`. Empty chunks are skipped, and thinking that arrives after the text has started is dropped (rule 2). A card goes on only if it resolves in this browser's saved data (rule 4); otherwise it is dropped and `agent.card_dropped` is logged. An `error` event, or any failure `novaStream` reports, ends in one `onError` whose message is the function's `message` and `next_step` together, for example "Sign in again. Your session has ended. Sign in again from Me > Account, then ask Nova again." on a 401. `stop()` aborts the request and calls `onDone` once. Otherwise `send` logs `agent.fallback` with `{ reason }`, one of `not_configured`, `signed_out` or `offline`, and the stand-in answers. An invalid request ends in the stand-in's `onError` without a network call. `js/agent.js` itself never calls the network or holds a key.

| Call | What it does |
| --- | --- |
| `Empower.cloud.novaStream(request, onEvent)` | `POST <project>/functions/v1/nova` with `{ text, history }`, the anon key as `apikey` and the user's token as `Authorization: Bearer`. `onEvent({ type, data })` gets `thinking`, `text` and `card`, then one `done` or one `error` with `{ message, next_step }`, never inside the call itself. Every failure is that one `error`: the session can't be used, the network, a non-2xx answer (a 401 is "Sign in again"), an event it can't read, or a stream that ends without `done`. Returns `{ abort() }`; nothing is called after it. |

### What the stand-in does

Keywords pick the answer: `week`, `event`, `plan` give the next committed session (an `event` card); `friend`, `met`, `people` give the most recent connection (a `friend` card); `progress`, `doing`, `score` give the show-up score and hours (a `progress` card). Anything else lists what it can answer, with no card. A user with nothing saved is told so ("You haven't committed to anything yet"), with no card. The text `/error` ends in `onError("The agent couldn't answer just now. Try again.")`. Before each reply it thinks for about a second (one or two `onThinking` lines), then streams the reply at about 40 ms a word. `Empower.agent._setDelays({ thinkingMs, wordMs })` shortens both for tests. It reads data only through `Empower.store` and `Empower.logic` and time only through `Empower.clock.now()`; it has no network call and no key.

### The agent screen: DOM contract

`tests/browser/agent.system.test.js` is the acceptance test for the screen. It is skipped until `pages/agent.html` exists, then runs. It finds things by accessible role and name; these ten are all the screen has to provide.

1. The conversation: `role="log"`, accessible name "Conversation".
2. Each message in it: `role="article"`, accessible name "You" (the user's) or "Nova" (the agent's).
3. The starter prompts: `role="group"`, accessible name "Suggestions", one button per prompt, each named exactly as `suggestions()` gives it.
4. The message box: a `<textarea>`, accessible name "Message Nova".
5. The send button: accessible name "Send", disabled while the box is empty.
6. The stop button: accessible name "Stop", in the send button's place while a reply streams.
7. The working indicator (the existing typing dots): `aria-label="Nova is typing"`.
8. The thinking block: a native `<details>` inside the agent's message; its `<summary>` reads "Thinking…" while it fills and "Thought for Ns" once the answer starts.
9. The error: `role="alert"` with the message, holding a button named "Retry".
10. The Nova star beside the heading on the People screen (`pages/people.html`): a link whose accessible name starts with "Nova", to `pages/agent.html?ask=<text>`. The agent page shows `ask` (first 80 characters) as the empty message box's placeholder; the box's accessible name stays "Message Nova".

Cards are links inside the agent's message: an event card links to an `.html` page and holds the group's `img.event-art`; a friend card links to `person.html?id=<personId>` and holds the `.avatar`; a progress card holds `.stat` elements. The same test also runs the rendered-value audit (`tests/browser/render-audit.js`) on the screen at 390 and 1280 wide and expects every value to be a design token.

## Nova: the in-app assistant

Nova coaches, rather than commands: it warmly encourages users to keep their signed-up sessions, accepts their decision and never ranks events. The nova function's `persona.js` provides the verbatim persona and coaching knowledge blocks used by `prompt.js`; both model requests use temperature 0.7. These lookups in `js/nova.js` (pure, tested in `tests/nova.test.js`) never rank, score or recommend. `snap` is the user's saved data as the store returns it: `{ profile, commitments, reflections, connections, messages, meetups, favorites, hostedEvents }`; missing lists count as empty. They are the facts the agent (`Empower.agent`, above) answers from; a page that uses the agent loads `js/nova.js` just before `js/agent.js`.

| Call | Returns |
| --- | --- |
| `Empower.nova.findPeople(population, query, connections)` | Up to 5 people whose name matches what was typed (first name, full name or the start of it, any case), people the user added first. |
| `Empower.nova.personFacts(person, snap, groups, now)` | `{ id, name, firstName, added, matched, metAt: { name, at } \| null, sessionsTogether, hoursTogether, plansTogether, lastSeen, daysSinceSeen, sharedInterests[], favorite, meetups, lastMeetupAt, messages, lastMessage: { from, text, at } \| null, stage }`. `metAt.at` is the session's date or the hosted event's start. Only confirmed meetups count. A voice note's text is "Voice note". |
| `Empower.nova.groupHistory(group, snap, now)` | `{ groupId, name, attended, missed, cancelled, upcoming, firstAt, lastAt, hours, ratings: { great, good, meh }, wouldReturn, notes: [{ note, startsAt, enjoyed }], peopleAdded }`. An unmarked commitment past its check-in window counts as missed. `wouldReturn` is the latest rating's answer, or `null`. Notes newest first. |
| `Empower.nova.notesTimeline(snap, groups)` | Every check-in note, newest first: `[{ note, startsAt, groupId, groupName, enjoyed }]`. |
| `Empower.nova.sessionFacts(session, group, snap, population, now)` | `{ sessionId, groupId, name, category, venue, startsAt, endsAt, durationMin, structure, mode, typicalSize, status, leaveAt, travelMode, withPersonId, inFreeTime, timesBefore, knownGoing: [{ id, name }], goingCount }`. `status` is the user's commitment status or `null`; `knownGoing` is people the user added who are there. |
| `Empower.nova.weekAhead(snap, groups, population, now, days)` | `sessionFacts` for every session in the next `days` days (default 7) that hasn't ended, in time order. No ranking: the weekly picks stay on This week. |
| `Empower.factSheet.build({ snap, groups, population, localEvents, now, lastSeenAt, question, extraTerms, core })` | In `js/fact-sheet.js` (pure, tested in `tests/fact-sheet.test.js`): the facts the harness sends the model. `{ text, kinds, counts, friends }`. Optional `core: true` omits OTHER LOCAL EVENTS and limits text to 2048 UTF-8 bytes: trim past to 3, suggested to 3, friends to 6, then per-group progress; if needed, remove tail items from the longest list down to 1 past, 2 friends, 1 suggestion and 2 signups, then shorten remaining long lines with `…`. The header and first two progress lines remain; trimmed sections carry `- more: ask with get_<tool>`. Full `kinds`, `friends` and read counts remain available for routing and card checks. The browser's default full-sheet bytes are unchanged. `friends` is the FRIENDS section as `[{ id, firstName, sharedInterests }]`, for the skill router (`Empower.novaSkills.route`). `extraTerms` (optional, a list of strings) picks local events exactly as question words do: the nova function passes the friend's shared interests when `plan-with-friend` routes. `text` has the sections `PAST EVENTS`, `SUGGESTED THIS WEEK`, `SIGNED UP`, `OTHER LOCAL EVENTS (not in the app)`, `FRIENDS`, `PROGRESS`, in that order, then when the local events were last refreshed, plus a line saying they may be out of date when that is over 24 hours before `now` or unknown. `kinds` is `{ past, suggested, signedUp, local, friends }`, each a list of `{ id, title, ... }`: past and signed-up ids are commitment ids (with `sessionId`, `groupId`; past adds `status`) and their lines end in `[[event:<id>]]`; friend ids are person ids, lines ending in `[[friend:<id>]]`; the progress section carries `[[progress]]`; suggested ids are session ids (with `groupId`) and local ids are `source:source_id` (with `starts_at`, `url`), written in plain text. `counts` is the size of each list, plus `progressGroups`. Past: commitments that have started, any status, newest first, status from `logic.effectiveStatus`; after a saved rating, includes `talked to someone` / `didn't talk to anyone` and `would go back` / `wouldn't go back` for strict boolean reflection answers, then `their note: "<note>"` for a non-empty cleaned note (at most 200 characters including a trailing `…` when cut, with quotes and backslashes escaped). Missing fields add nothing. Signed up: upcoming `committed` or `attended` ones, the sessions `rankPicks` skips, so no session is in two sections. Suggested: exactly the Events screen's picks, computed as `js/events.js` does (none with no profile or no swipes left); `tests/browser/picks-parity.system.test.js` checks it against the screen. Local: not ended, starting within 8 days, at most 40, picked in this order: a listing from another source that starts within 30 minutes of one already kept and shares at least half its title words (lowercase, letters and digits, 3 or more characters; shared over union) is dropped, keeping the source first in luma, killingtonight, nycparks, volo, mahjmahj, seatgeek; then the rows matching the optional `question` come first, soonest first (a question word of 4 or more letters, not a stop word such as `weekend` or `tonight`, matches a title or venue word starting with the first 5 letters of its singular: `es` after `s`, `x`, `ch`, `sh` drops, else a final `s` not after `s` drops, so `games` finds "Board Game Social" and `glass` stays `glass`); then a mix, one per source per turn, soonest first within each source. An event that has already started is listed only if it ends at least 2 hours after `now`. With a `window` (`{ from, to, label }`, from `Empower.novaSkills.timeWindow`), events starting inside it come first (matching ones, then the mix), then the rest the same way, and the local heading reads `OTHER LOCAL EVENTS (not in the app) (asked about <label>: <from> to <to>)`. Friends: people added who are in `population`, from `personFacts`; a line ends `shares: <interest, interest>` (from `personFacts.sharedInterests`, left out when nothing is shared) just before its `[[friend:<id>]]` marker. Never reads `messages` or `threadPosts`; text from a feed or a user is kept to one line without square brackets. Times are written in local time, as `upcomingSessions` makes them, so run it in New York time. Needs `js/schedule.js`, `js/logic.js`, `js/people.js` and `js/nova.js` loaded first. |

## Local events: the feed rules

Rules in `js/local-events.js` (pure, tested in `tests/local-events.test.js` on real captures: a Luma New York page, `tests/fixtures/luma-nyc-page.json`, and samples of the Killing Tonight, NYC Parks and Volo feeds, `tests/fixtures/killing-tonight-sample.json`, `nyc-parks-sample.json` and `volo-sample.json`, and MahjMahj's page with Eventbrite's answers for its events, `mahjmahj-page.html` and `eventbrite-events.json`). The sync function fetches each feed and calls its `...ToRows`; nothing here touches the network. Every source keeps only events in person in New York, free or at most $40 (4000 cents), that are not sold out. No source is filtered by category.

Every `*ToRow` converter also returns the eight nullable text tags and `tag_evidence` from `Empower.eventTags.tagEvent`. These do not change any keep/drop rule. Node requires `js/event-tags.js` automatically; elsewhere load it before `js/local-events.js` (the sync Edge entry point does this).

| Call | Returns |
| --- | --- |
| `Empower.eventTags.tagEvent(row, raw, source)` | In `js/event-tags.js`: `{ category, energy, format, setting, cost, recurrence, entry, crowd_size, tag_evidence }`. Pure, no mutation. `raw` is the original source item; MahjMahj uses `{ listing, eb }`. Whole-word event evidence only, otherwise null; each non-null text tag has its field/keyword reason in `tag_evidence` (empty when all null). Cost reads only the row's `is_free` / positive `min_price_cents`. No source defaults, host biographies, remaining-spots crowd estimates, weekday recurrence or offline-to-indoor guesses. Specific category/activity rules precede broad social words; conflicting scalar values remain unknown except energy. Energy searches explicit low/medium/high energy rules across all texts first. Otherwise it searches text by text in order: categories, title, description, venue. Within the first text matching an activity rule, the first rule wins: low seated/gentle activities, high vigorous activities, then medium activities. Comedy words also count in the venue; other venue words do not set energy. Matches are whole-word, case-insensitive and negation-guarded, with `<field> contains '<word>'` evidence; Volo games and sports programs use their title's sport word, not source defaults. The fact sheet appends non-null tags after each local event's URL, labelling energy and crowd size. Allowed values and database columns: `docs/backend.md`, `supabase/migrations/20261206010000_local_events_tags.sql`. |

- **Luma** is kept when open on both sold-out signals and registration is open.
- **Killing Tonight** has no availability field. A show is kept when its venue region is `NY`, it starts in the next 14 days (its `start_local` is New York wall-clock time) and its lowest listed price, in USD, is $40 or less. A show whose price cannot be read is dropped as `no_price`, never assumed cheap. Its row's `url` is the show's own Killing Tonight page, which its developer page asks every listing to link to.
- **NYC Parks** has no price field. An event is kept as free unless its title or description mentions admission, a ticket, a fee, a cost, a price or a `$` amount; "admission is free" and "no cost" do not count. Virtual events are dropped as `online`; coordinates outside the box drop an event, and an event with none is kept. Starts are New York wall-clock time. Its row's `url` is the event's nycgovparks.org page.

| Call | Returns |
| --- | --- |
| `Empower.localEvents.checkLumaPage(page)` | Nothing. Throws an `Error` naming what failed: no entries, an entry missing `ticket_info`, or an entry missing `registration_availability`. A changed feed fails loudly; it is never zero events. |
| `Empower.localEvents.lumaVerdict(entry)` | `{ keep: true }` or `{ keep: false, reason }`; `reason` is the first failing test of `sold_out` (either sold-out signal), `not_open` (registration is anything but `"open"`), `over_cap` (paid above 4000 cents, or paid with no price), `online`. |
| `Empower.localEvents.lumaEntryToRow(entry, now)` | One `local_events` row: `source` `"luma"`, `source_id`, `title`, `venue`, `address`, `url` (absolute), `availability` `"open"`, `starts_at`, `ends_at`, `lat`, `lng` (numbers or `null`), `min_price_cents` (0 when free; `null` when unknown), `is_free`, `dedupe_key`, `last_seen_at` (`now`). A hidden address falls back to the area name. |
| `Empower.localEvents.lumaPageToRows(page, now)` | `{ rows, fetched, kept, dropped: { sold_out, not_open, over_cap, online }, missingCoords }`. Checks the page first. |
| `Empower.localEvents.ktVerdict(show, now)` | `{ keep: true }` or `{ keep: false, reason }`; `reason` is the first failing test of `out_of_area` (venue region is not `NY`, or its city is not in New York City: the five boroughs and the Queens neighbourhoods Astoria, Long Island City and similar; West Nyack is out), `no_start` (no time of day), `past`, `past_horizon` (starts at or after `now` + 14 days), `no_price` (no lowest USD price can be read), `over_cap` (lowest price above 4000 cents). |
| `Empower.localEvents.ktShowToRow(show, now)` | One `local_events` row: `source` `"killingtonight"`, `source_id` (the show's id), `title`, `venue`, `address`, `url` (the show's Killing Tonight page), `availability` `"unknown"`, `starts_at`, `ends_at` `null`, `lat` and `lng` `null`, `min_price_cents` (the lowest price in cents; 0 is free), `is_free`, `dedupe_key`, `last_seen_at` (`now`). |
| `Empower.localEvents.ktFeedToRows(feed, now)` | `{ rows, fetched, kept, dropped: { out_of_area, no_start, past, no_price, over_cap }, past_horizon }`. Throws an `Error` for a feed with no shows or a show missing its id, name, url, start or venue: a changed feed fails loudly, never as zero events. |
| `Empower.localEvents.parksVerdict(event, now)` | `{ keep: true }` or `{ keep: false, reason }`; `reason` is the first failing test of `online` (virtual or online in the title, location or categories), `out_of_area` (coordinates outside the box), `no_start`, `past`, `past_horizon`, `fee_mentioned`. |
| `Empower.localEvents.parksEventToRow(event, now)` | One `local_events` row: `source` `"nycparks"`, `source_id` (the guid), `title` and place names with HTML entities decoded, `url` (the event's nycgovparks.org page), `availability` `"open"`, `starts_at`, `ends_at`, `lat` and `lng` (numbers or `null`), `min_price_cents` 0, `is_free` true, `dedupe_key`, `last_seen_at`. |
| `Empower.localEvents.parksFeedToRows(events, now)` | `{ rows, fetched, kept, dropped: { online, out_of_area, no_start, past, fee_mentioned }, past_horizon }`. Throws an `Error` for no events or an event missing its guid, title or link. |
| `Empower.localEvents.voloVerdict(item, now)` | `{ keep: true }` or `{ keep: false, reason }` for one row of Volo's `discover_daily`; `reason` is the first failing test of `out_of_area` (the address is not in `NY`, or the coordinates are outside the box: Jersey City is out), `no_start` (the time string cannot be read), `past`, `past_horizon` (starts at or after `now` + 14 days), `full` (no spots left, or no spots figure), `over_cap` (more than 4000 cents, or no readable price). |
| `Empower.localEvents.voloItemToRow(item, now)` | One `local_events` row: `source` `"volo"`, `source_id` (the item's `_id`), `title` (the program's name), `venue` (the venue's short name), `address`, `url` (`https://www.volosports.com/d/<league_id>` for a program, `/game/<game_id>` for a single game), `availability` `"open"`, `starts_at` (the New York day of `event_start_date` plus `event_start_time_str`, as New York time), `ends_at` (likewise, never before the start; `null` with no end time), `lat`, `lng`, `min_price_cents` (non-member, before fees; a game uses its program's drop-in price), `is_free` (price 0), `dedupe_key`, `last_seen_at`. |
| `Empower.localEvents.voloFeedToRows(body, now)` | `{ rows, fetched, kept, dropped: { out_of_area, no_start, past, full, over_cap }, past_horizon }` for the answer body `{ data: { discover_daily } }`. Throws an `Error` for an answer with `errors`, no `data.discover_daily` list, no items, or an item missing its `_id`, program name or league/game id: a changed feed fails loudly, never as zero events. |
| `Empower.localEvents.mahjParseEvents(html)` | The page's schema.org `Event` records (the `ld+json` blocks) as `[{ eventbriteId, name, url, venueName, address, startDate }]`; `eventbriteId` is the 9-or-more digit number ending the url. `startDate` is MahjMahj's, whose time is wrong: it is kept only so `mahjListingsInWindow` can pick the day, and is never a start. Throws an `Error` when the page has no event: a changed page fails loudly, never as zero listings. |
| `Empower.localEvents.mahjListingsInWindow(listings, now)` | The listings dated from a day before `now` to a day after `now` + 14 days (by the date part of `startDate`, as UTC days), plus any with no readable date: the ones worth an Eventbrite call. |
| `Empower.localEvents.mahjVerdict(listing, eb, now)` | `{ keep: true }` or `{ keep: false, reason }` for one listing and Eventbrite's answer `eb` for its event; `reason` is the first failing test of `no_start` (no answer, or no `start.utc`), `out_of_area` (the venue is not in `NY`, or its coordinates, strings in the answer, are outside the New York box: Hoboken is out), `online`, `cancelled` (status neither `live` nor `started`), `past`, `past_horizon` (starts at or after `now` + 14 days), `sold_out` (`is_sold_out`, or no tickets on sale), `over_cap` (lowest ticket price over 4000 cents, not US dollars, or no readable price). |
| `Empower.localEvents.mahjToRow(listing, eb, now)` | One `local_events` row: `source` `"mahjmahj"`, `source_id` (the Eventbrite id), `title` (MahjMahj's name for it), `venue` and `address` (Eventbrite's), `url` (the listing's own url: MahjMahj has no page per event), `availability` `"open"`, `starts_at` (`start.utc`), `ends_at` (`end.utc`, never before the start; `null` without one), `lat`, `lng` (numbers), `min_price_cents` (the lowest ticket price), `is_free` (price 0), `dedupe_key`, `last_seen_at`. |
| `Empower.localEvents.mahjFeedToRows(listings, ebById, now)` | `{ rows, fetched, kept, dropped: { out_of_area, no_start, online, cancelled, past, sold_out, over_cap }, past_horizon }` for the listings and Eventbrite's answers keyed by event id; a listing with no answer counts as `no_start`. |
| `Empower.localEvents.parksWindow(now)` | `{ from, to }`: `now` and `now` + 14 days as New York wall-clock text (`2026-12-06T17:00:00`), the window the sync asks NYC Parks for. |
| `Empower.localEvents.nyLocalToIso(local)` | A New York wall-clock time such as `2026-12-06T13:30` or `2026-12-06T13:30:00.000` as a UTC ISO string, right across the spring and autumn clock changes; `null` for a date with no time or anything else. |
| `Empower.localEvents.normaliseText(s)` | Lowercase; every run of characters that are not Unicode letters or digits becomes one space; trimmed. |
| `Empower.localEvents.floorTo15(iso)` | The time in UTC as an ISO string, minutes cut down to 0, 15, 30 or 45, seconds and milliseconds 0. |
| `Empower.localEvents.dedupeKey(venue, startsAt, title)` | `normaliseText(venue) + "|" + floorTo15(startsAt) + "|" + normaliseText(title)`. One event from two sources gets one key. |
| `Empower.localEvents.inNycBox(lat, lng)` | `true` when inside lat 40.49 to 40.92, lon -74.27 to -73.68; `false` for `null`. |

## Nova reply parser

Rules in `js/nova-reply.js` (pure, tested in `tests/nova-reply.test.js` on the real recorded Gaetway stream, `tests/fixtures/model-stream-gaetway.txt`). It takes the model adapter's `thinking` and `text` events and gives the contract's `thinking`, `text` and `card` events. It splits, checks and strips; it never rewrites the model's words. A marker `[[event:ID]]`, `[[friend:ID]]` or `[[progress]]` becomes a card only when its id is on this user's fact sheet (`kinds`); an unknown id is dropped and logged, and no marker, even one split across chunks, reaches the text. No event is empty. Backfill rule: if the reply text names the exact title of a signed-up session and no card for it was made, its event card is appended after the text.

| Call | Returns |
| --- | --- |
| `Empower.novaReply.createParser({ kinds, signedUp, log, leadingThinking })` | `{ start(), push(event), end() }`. `kinds` is the fact sheet's `kinds`. `signedUp` (optional, default `kinds.signedUp`) is the signed-up `[{ id, title }]` the backfill reads. `log(name, details)` hears each dropped marker. `leadingThinking` (optional) is the fixed thinking lines, which come out first. `push` takes an adapter event and returns a list of `{ type: "thinking" \| "text", text }` or `{ type: "card", card }`; an adapter `done` is ignored, any other kind throws. `start()` returns the leading thinking early. `end()` flushes, drops an unclosed marker (logged) and applies the backfill. |
| `Empower.novaReply.parseAll(events, opts)` | `push` for every event, then `end()`: the whole list of contract events. |
| `Empower.novaReply.toSse(event)` | One contract event as one server-sent event, `event: <type>\ndata: <json>\n\n`, the wire the nova function writes. `thinking` and `text` carry `{"text"}`; `card` carries the card object (`{"kind":"event","commitmentId":"..."}`, `{"kind":"friend","personId":"..."}`, `{"kind":"progress"}`); `done` carries `{}` and ends a good reply; `error` carries `{"message","next_step"}` and ends a failed one. The nova function's first three `thinking` events are fixed lines from the sheet's `counts`, for example `Read your 12 past events and 1 upcoming event.` Any other event throws. |
| `Empower.novaSkills.SKILLS` | In `supabase/functions/nova/skills.js` (pure, tested in `tests/skills.test.js`): the five playbooks, in priority order: `check-in` (bail triage: reason first, fix it by reason, up to three firm pushes, then a graceful exit with a drafted apology and the next session), `advice` (coaching advice grounded in the COACHING background), `plan-with-friend`, `whats-coming-up`, `find-something`. Each is `{ id, name, triggers, playbook }` (`plan-with-friend` has no trigger phrases: it routes on a friend's first name, and carries `friend: true`). The ids are stable; logs and `tests/live/nova-check.js --demo` use them. |
| `Empower.novaSkills.route(text, friends)` | Picks at most one skill from the user's question with no model call: `{ id, name, playbook, terms }` or `null` (no match: no skill, and the messages are exactly what they were before skills). `friends` is `factSheet.build(...).friends`. A trigger is a whole word or phrase, case and punctuation ignored; when several skills match the first in `SKILLS` wins. `terms` is the named friend's `sharedInterests` for `plan-with-friend` (the first friend named in the question), `[]` otherwise. `prompt.buildMessages({ sheet, history, text, skill, skills })`: with `skills` (the handler always passes `SKILLS`) every playbook follows the rules under `YOUR SKILLS` and `skill` becomes a one-line hint; without `skills` it appends `SKILL FOR THIS QUESTION: <name>` and the playbook. |

The nova function never ends a reply with thinking and a bare `done`: when the primary model (Qwen 4 Max on OpenRouter) finishes with only thinking, the function sends one thinking line ("Asking the backup model.") and asks the backup model (DeepSeek V4 Flash on OpenRouter), and if no text comes from it either, the reply ends in one `error` (`no_reply`) with a next step (`docs/backend.md`). Any reply with no text and no card also ends in `error`.
