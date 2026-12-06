-- ==========================================================================
-- local_events: two more sources, Killing Tonight and NYC Parks public events.
--
-- Nothing constrains local_events.source (it is plain text), so no column or
-- check changes. This only updates the column comment to name the sources the
-- sync function writes. Safe to run again.
-- ==========================================================================
comment on column public.local_events.source is
  'Which feed the row came from: luma, killingtonight (Killing Tonight) or nycparks (NYC Parks public events); seatgeek is planned. Each source owns and deletes only its own rows.';
