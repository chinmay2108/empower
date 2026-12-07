-- Nova conversation memory, scoped to the authenticated account.
-- The 12-hour close-out is SQL only. The summary is written on the user's
-- next request with their own token, so no server key ever touches every
-- user's data. Summary generation is added by a later unit.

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

-- Remove Supabase's default table grants before granting only these rights.
revoke all on public.nova_sessions, public.nova_messages from anon, authenticated;
grant select, insert, update on public.nova_sessions to authenticated;
grant select, insert on public.nova_messages to authenticated;

create extension if not exists pg_cron;
select cron.schedule(
  'nova-close-idle-sessions',
  '17 * * * *',
  $$ update public.nova_sessions set closed_at = now()
     where closed_at is null and last_active_at < now() - interval '12 hours' $$
);
