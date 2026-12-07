-- ==========================================================================
-- Empower database schema (Supabase / Postgres)
--
-- Run this once in Supabase: SQL Editor > New query > paste > Run.
-- Then run supabase/seed.sql the same way (groups and synthetic people).
-- Safe to run again: it only creates what is missing and replaces views.
--
-- The app keeps the same data it always kept in the browser (see the
-- "Entities" list at the top of js/store.js). Each saved item becomes one
-- row in `records`, so adding a field in the app never needs a migration.
-- The views at the bottom turn those rows into readable tables for the
-- harness: events, friends, chat messages, profiles.
-- ==========================================================================

-- --------------------------------------------------------------------------
-- 1. Seed data the app ships with (read-only for users)
-- --------------------------------------------------------------------------
create table if not exists public.groups (
  id   text primary key,          -- "g01"
  body jsonb not null             -- the object from data/groups.js
);

create table if not exists public.people (
  id   text primary key,          -- "u001" (SYNTHETIC people from data/population.js)
  body jsonb not null
);

-- --------------------------------------------------------------------------
-- 2. Each user's saved data: one row per item
--    kind = the store key: profile, commitments, reflections, connections,
--           favorites, messages, answers, meetups, threadPosts, passes,
--           hostedEvents
--    id   = the item's id (profile: "me", favorites: the person id,
--           passes: the session id, answers: the question id)
--    seq  = insertion order, so lists come back in the order they were made
-- --------------------------------------------------------------------------
create table if not exists public.records (
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind       text not null,
  id         text not null,
  body       jsonb not null,
  seq        bigint generated always as identity,
  updated_at timestamptz not null default now(),
  primary key (user_id, kind, id)
);
create index if not exists records_user_kind on public.records (user_id, kind, seq);

-- --------------------------------------------------------------------------
-- 3. Activity log: everything the app logs with Empower.log(...) while a
--    user is signed in, plus anything the harness writes (actor "harness").
-- --------------------------------------------------------------------------
create table if not exists public.activity_log (
  id      bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  at      timestamptz not null default now(),
  actor   text not null default 'app',   -- "app" (the user's browser) or "harness"
  event   text not null,                 -- e.g. "commit.saved", "harness.message_sent"
  details jsonb not null default '{}'::jsonb
);
create index if not exists activity_user_at on public.activity_log (user_id, at desc);

-- --------------------------------------------------------------------------
-- 3b. Local events: affordable, still-available New York events. The sync
--     function writes it with the service_role key; signed-in users read it.
--     Freshness of a source is max(last_seen_at) for that source.
-- --------------------------------------------------------------------------
create table if not exists public.local_events (
  source          text not null,                 -- "luma", "killingtonight", "nycparks" ("seatgeek" is planned)
  source_id       text not null,                 -- the source's own id for the event
  title           text not null,
  starts_at       timestamptz not null,
  ends_at         timestamptz,
  venue           text,
  address         text,
  lat             double precision,
  lng             double precision,
  url             text,
  is_free         boolean,
  min_price_cents integer,
  availability    text,
  category        text check (category in ('comedy', 'sports', 'games', 'creative', 'learning', 'fitness', 'outdoors', 'music', 'social', 'tech')),
  energy          text check (energy in ('low', 'medium', 'high')),
  format          text check (format in ('activity', 'mingling')),
  setting         text check (setting in ('indoor', 'outdoor')),
  cost            text check (cost in ('free', 'paid')),
  recurrence      text check (recurrence in ('one-time', 'routine')),
  entry           text check (entry in ('walk-in', 'ticketed')),
  crowd_size      text check (crowd_size in ('small', 'medium', 'large')),
  tag_evidence    jsonb,
  dedupe_key      text not null unique,          -- venue + start (15 min) + title
  last_seen_at    timestamptz not null default now(),
  unique (source, source_id)
);

-- Who may use each table through the API at all. Row-level security below
-- then limits signed-in users to their own rows. Explicit, so it works
-- whether or not the project grants API access to new tables by default.
grant usage on schema public to anon, authenticated, service_role;
grant select on public.groups, public.people to anon, authenticated;
grant select, insert, update, delete on public.records to authenticated;
grant select, insert on public.activity_log to authenticated;
grant all on public.groups, public.people, public.records, public.activity_log to service_role;
-- local_events: Supabase's default privileges hand new tables to anon and
-- authenticated with write rights, so remove everything and grant back only
-- the read for signed-in users.
revoke all on public.local_events from anon, authenticated;
grant select on public.local_events to authenticated;
grant all on public.local_events to service_role;

-- --------------------------------------------------------------------------
-- 4. Row-level security: a signed-in user sees and changes only their own
--    rows. The harness uses the service_role key, which bypasses these rules.
-- --------------------------------------------------------------------------
alter table public.groups       enable row level security;
alter table public.people       enable row level security;
alter table public.records      enable row level security;
alter table public.activity_log enable row level security;
alter table public.local_events enable row level security;

drop policy if exists "anyone reads groups" on public.groups;
create policy "anyone reads groups" on public.groups for select using (true);

drop policy if exists "anyone reads people" on public.people;
create policy "anyone reads people" on public.people for select using (true);

drop policy if exists "own records" on public.records;
create policy "own records" on public.records for all
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "read own activity" on public.activity_log;
create policy "read own activity" on public.activity_log for select using (user_id = auth.uid());

drop policy if exists "app writes own activity" on public.activity_log;
create policy "app writes own activity" on public.activity_log for insert
  with check (user_id = auth.uid() and actor = 'app');

drop policy if exists "signed-in users read local events" on public.local_events;
create policy "signed-in users read local events" on public.local_events
  for select to authenticated using (true);

-- --------------------------------------------------------------------------
-- 5. Views for the harness (and for reading the data in the Table Editor).
--    security_invoker: a signed-in user still sees only their own rows.
-- --------------------------------------------------------------------------
create or replace view public.profiles with (security_invoker = true) as
select r.user_id,
       r.body ->> 'name'      as name,
       r.body -> 'interests'  as interests,
       r.body -> 'freeSlots'  as free_slots,
       r.body ->> 'step'      as step,
       r.updated_at
from public.records r
where r.kind = 'profile';

create or replace view public.events with (security_invoker = true) as
select r.user_id,
       r.id                                   as commitment_id,
       r.body ->> 'status'                    as status,
       (r.body ->> 'startsAt')::timestamptz   as starts_at,
       r.body ->> 'leaveAt'                   as leave_at,
       r.body ->> 'travelMode'                as travel_mode,
       r.body ->> 'groupId'                   as group_id,
       g.body ->> 'name'                      as group_name,
       g.body ->> 'venue'                     as venue,
       r.body ->> 'withPersonId'              as with_person_id,
       p.body ->> 'name'                      as with_person_name,
       r.body ->> 'sessionId'                 as session_id
from public.records r
left join public.groups g on g.id = r.body ->> 'groupId'
left join public.people p on p.id = r.body ->> 'withPersonId'
where r.kind = 'commitments';

create or replace view public.friends with (security_invoker = true) as
select r.user_id,
       r.body ->> 'personId'                  as person_id,
       p.body ->> 'name'                      as name,
       p.body ->> 'neighborhood'              as neighborhood,
       r.body ->> 'groupId'                   as met_at_group_id,
       g.body ->> 'name'                      as met_at_group,
       (r.body ->> 'addedAt')::timestamptz    as added_at,
       exists (select 1 from public.records f
               where f.user_id = r.user_id and f.kind = 'favorites'
                 and f.id = r.body ->> 'personId') as favorite
from public.records r
left join public.people p on p.id = r.body ->> 'personId'
left join public.groups g on g.id = r.body ->> 'groupId'
where r.kind = 'connections';

create or replace view public.chat_messages with (security_invoker = true) as
select r.user_id,
       r.id                                   as message_id,
       r.body ->> 'personId'                  as person_id,
       p.body ->> 'name'                      as person_name,
       r.body ->> 'from'                      as sender,      -- "me", "them" or "app"
       r.body ->> 'text'                      as text,
       (r.body ->> 'at')::timestamptz         as at,
       (r.body ? 'audio')                     as is_voice_note
from public.records r
left join public.people p on p.id = r.body ->> 'personId'
where r.kind = 'messages';

create or replace view public.hosted_events with (security_invoker = true) as
select r.user_id,
       r.id                                   as event_id,
       r.body ->> 'title'                     as title,
       r.body ->> 'place'                     as place,
       (r.body ->> 'startsAt')::timestamptz   as starts_at,
       (r.body ->> 'hours')::int              as hours,
       r.body ->> 'audience'                  as audience,      -- friends, fof, open
       r.body ->> 'interest'                  as interest,
       (r.body ->> 'capacity')::int           as capacity,
       r.body ->> 'status'                    as status,        -- planned, cancelled
       r.body -> 'invitees'                   as invitees,      -- person ids
       r.body -> 'attendees'                  as attendees,     -- after check-in
       (r.body ->> 'checkedInAt')::timestamptz as checked_in_at,
       r.body ->> 'about'                     as about
from public.records r
where r.kind = 'hostedEvents';

-- Emails live in Supabase Auth, not here. The harness can list them with
-- GET /auth/v1/admin/users (see docs/backend.md).
grant select on public.profiles, public.events, public.friends, public.chat_messages, public.hosted_events to authenticated, service_role;

-- --------------------------------------------------------------------------
-- 6. Nova's own conversations. Each message's session must have the same owner.
-- --------------------------------------------------------------------------
create table if not exists public.nova_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  opened_at timestamptz not null default now(),
  last_active_at timestamptz not null default now(),
  closed_at timestamptz,
  summary text,
  summarized_at timestamptz,
  unique (id, user_id)
);
create index if not exists nova_sessions_user_active on public.nova_sessions (user_id, last_active_at desc);

create table if not exists public.nova_messages (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  session_id uuid not null,
  role text not null check (role in ('user','assistant')),
  text text not null check (char_length(text) <= 8000),
  created_at timestamptz not null default now(),
  foreign key (session_id, user_id) references public.nova_sessions (id, user_id) on delete cascade
);
create index if not exists nova_messages_user_session_id on public.nova_messages (user_id, session_id, id);

alter table public.nova_sessions enable row level security;
alter table public.nova_messages enable row level security;
drop policy if exists "own nova sessions" on public.nova_sessions;
create policy "own nova sessions" on public.nova_sessions for all
  using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists "own nova messages" on public.nova_messages;
create policy "own nova messages" on public.nova_messages for all
  using (user_id = auth.uid()) with check (user_id = auth.uid());

revoke all on public.nova_sessions, public.nova_messages from anon, authenticated;
grant select, insert, update on public.nova_sessions to authenticated;
grant select, insert on public.nova_messages to authenticated;

-- SQL-only close-out; summaries use the user's own token on their next request.
create extension if not exists pg_cron;
select cron.schedule(
  'nova-close-idle-sessions',
  '17 * * * *',
  $$ update public.nova_sessions set closed_at = now()
     where closed_at is null and last_active_at < now() - interval '12 hours' $$
);

-- Nova's private profile, synthesized from finished conversations.
alter table public.nova_sessions add column if not exists summary_attempts int not null default 0;

create table if not exists public.user_profile (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  profile text not null default '' check (char_length(profile) <= 4000),
  sessions_summarized int not null default 0,
  updated_at timestamptz not null default now()
);

alter table public.user_profile enable row level security;
drop policy if exists "own user profile" on public.user_profile;
create policy "own user profile" on public.user_profile for all
  using (user_id = auth.uid()) with check (user_id = auth.uid());
revoke all on public.user_profile from anon, authenticated;
grant select, insert, update on public.user_profile to authenticated;
