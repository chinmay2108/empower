-- Evidence-only metadata. Existing rows remain unknown until the next sync.
alter table public.local_events
  add column if not exists category text check (category in ('comedy', 'sports', 'games', 'creative', 'learning', 'fitness', 'outdoors', 'music', 'social', 'tech')),
  add column if not exists energy text check (energy in ('low', 'medium', 'high')),
  add column if not exists format text check (format in ('activity', 'mingling')),
  add column if not exists setting text check (setting in ('indoor', 'outdoor')),
  add column if not exists cost text check (cost in ('free', 'paid')),
  add column if not exists recurrence text check (recurrence in ('one-time', 'routine')),
  add column if not exists entry text check (entry in ('walk-in', 'ticketed')),
  add column if not exists crowd_size text check (crowd_size in ('small', 'medium', 'large')),
  add column if not exists tag_evidence jsonb;
