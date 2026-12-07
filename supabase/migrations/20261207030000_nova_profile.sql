-- Finished-chat worklogs and a private, account-scoped user profile.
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
