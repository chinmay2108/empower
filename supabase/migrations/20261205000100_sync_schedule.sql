-- ==========================================================================
-- Hourly schedule for the sync-local-events Edge Function.
--
-- Every hour, at minute 0, the database posts to the function. The URL and
-- the key are read from Vault when the job runs, so this file holds neither.
--
-- Two Vault entries must exist for the job to work. The controller creates
-- them after this migration is merged and applied; this file does not:
--   project_url      the project's URL, e.g. https://<ref>.supabase.co
--   publishable_key  the project's publishable key (public by design)
-- The project's secret key is never stored in Vault.
--
-- Safe to run again. Per Supabase's Cron docs, cron.schedule with an
-- same name as an existing job replaces that job (an upsert), so no unschedule is
-- needed: https://supabase.com/docs/guides/cron/quickstart
--
-- The 120000 ms timeout is deliberate. pg_net's default is 2000 ms, and a
-- sync that wrote correctly can take about that long, which would record a
-- failure for a good run.
-- ==========================================================================
create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.schedule(
  'sync-local-events',
  '0 * * * *',
  $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url') || '/functions/v1/sync-local-events',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'apikey', (select decrypted_secret from vault.decrypted_secrets where name = 'publishable_key')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  ) as request_id;
  $$
);
