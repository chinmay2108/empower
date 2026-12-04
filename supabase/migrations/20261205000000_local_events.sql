-- ==========================================================================
-- local_events: affordable, still-available New York events.
--
-- One row per kept event. The sync function writes it with the server key
-- (which bypasses row-level security); signed-in users read it, and nobody
-- else does. Freshness of a source is max(last_seen_at) for that source.
-- Safe to run again: it only creates what is missing.
-- ==========================================================================
create table if not exists public.local_events (
  source          text not null,                 -- "luma", "seatgeek"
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
  dedupe_key      text not null unique,          -- venue + start (15 min) + title
  last_seen_at    timestamptz not null default now(),
  unique (source, source_id)
);

alter table public.local_events enable row level security;

-- Supabase's default privileges give new tables to anon and authenticated
-- (including write rights). Remove everything, then grant back only what is
-- meant: signed-in users read, nobody else does.
revoke all on public.local_events from anon, authenticated;
grant select on public.local_events to authenticated;
grant all on public.local_events to service_role;

drop policy if exists "signed-in users read local events" on public.local_events;
create policy "signed-in users read local events" on public.local_events
  for select to authenticated using (true);
