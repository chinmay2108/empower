-- ==========================================================================
-- local_events live checks. READ-ONLY: select statements only.
--
-- Run by tests/live/local-events-checks.js, which splits this file on the
-- "-- @section <name>" marker lines below and sends each section to the
-- linked project with `supabase db query --linked -f`, one at a time. Each
-- section returns JSON rows. Run by hand the same way, one section per file.
--
-- {{FIXTURE_VALUES}} in the dedupe_fixture section is filled by the runner
-- from tests/fixtures/dedupe-titles.json, as a values list of
-- (index, title, start).
--
-- The normalise expression reproduces normaliseText in js/local-events.js,
-- lowercase, every run of non-letters and non-digits becomes one space, trim:
--   btrim(regexp_replace(lower(coalesce(x, '')), '[^[:alnum:]]+', ' ', 'g'))
-- and the 15 minute floor reproduces floorTo15: the UTC time cut down to
-- 0, 15, 30 or 45 minutes, as an ISO string with .000Z.
-- ==========================================================================

-- @section filter
-- A violation: availability is not open, or the event is not free and has no
-- price or a price over 4000 cents. A null availability counts as not open.
select
  (select count(*) from public.local_events)::int as rows_checked,
  (select count(*) from public.local_events
    where availability is distinct from 'open'
       or (is_free is not true and (min_price_cents is null or min_price_cents > 4000)))::int as violations,
  coalesce((select jsonb_agg(x) from (
    select source || ':' || source_id as x from public.local_events
    where availability is distinct from 'open'
       or (is_free is not true and (min_price_cents is null or min_price_cents > 4000))
    order by source, source_id limit 5) e), '[]'::jsonb) as examples;

-- @section dedupe_fixture
-- The same expressions over the fixture's titles and starts.
select
  v.idx::int as idx,
  btrim(regexp_replace(lower(coalesce(v.title, '')), '[^[:alnum:]]+', ' ', 'g')) as normalised,
  to_char(to_timestamp(floor(extract(epoch from v.start_ts) / 900) * 900) at time zone 'UTC',
          'YYYY-MM-DD"T"HH24:MI:SS".000Z"') as floored
from (values {{FIXTURE_VALUES}}) as v(idx, title, start_ts)
order by v.idx;

-- @section dedupe
-- Groups recomputed from the columns, never from the stored dedupe_key
-- (which is unique, so grouping by it proves nothing).
with k as (
  select
    source,
    btrim(regexp_replace(lower(coalesce(venue, '')), '[^[:alnum:]]+', ' ', 'g')) as venue_n,
    to_char(to_timestamp(floor(extract(epoch from starts_at) / 900) * 900) at time zone 'UTC',
            'YYYY-MM-DD"T"HH24:MI:SS".000Z"') as start_n,
    btrim(regexp_replace(lower(coalesce(title, '')), '[^[:alnum:]]+', ' ', 'g')) as title_n
  from public.local_events
),
g as (
  select venue_n, start_n, title_n, count(*) as n from k group by 1, 2, 3
)
select
  (select count(*) from k)::int as rows,
  (select count(*) from g where n > 1)::int as duplicate_groups,
  coalesce((select jsonb_agg(distinct source order by source) from k), '[]'::jsonb) as sources;

-- @section runs
-- The latest runs of the job. Each carries the first net._http_response
-- created at or after its start, preferring a 200 within 3 minutes over any
-- earlier unrelated response; the runner applies the 0 to 3 minute rule.
select
  to_char(d.start_time at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as start_time,
  d.status,
  to_char(r.created at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as response_created,
  r.status_code as response_status
from cron.job_run_details d
join cron.job j on j.jobid = d.jobid and j.jobname = 'sync-local-events'
left join lateral (
  select created, status_code
  from net._http_response
  where created >= d.start_time and created < d.start_time + interval '1 hour'
  order by (status_code = 200 and created <= d.start_time + interval '3 minutes') desc nulls last, created
  limit 1
) r on true
where d.start_time is not null
order by d.start_time desc
limit 12;

-- @section coverage
-- Rows starting within 14 days, inside the New York box. Rows with no
-- coordinates fail the between tests and are not counted.
select
  (select count(*) from public.local_events
    where starts_at >= now() and starts_at <= now() + interval '14 days'
      and lat between 40.49 and 40.92 and lng between -74.27 and -73.68)::int as rows_in_window,
  (select active from cron.job where jobname = 'sync-local-events') as job_active,
  (select schedule from cron.job where jobname = 'sync-local-events') as job_schedule,
  (select to_char(max(last_seen_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
     from public.local_events) as max_last_seen_at;
