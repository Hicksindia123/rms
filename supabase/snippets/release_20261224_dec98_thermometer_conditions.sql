-- DEC-98 (2026-12-24): thermometer default decisions - Digital Clinical Thermometers shared
-- condition group (Old Model asks the Model No.) + verdict / Send New rules for Digital, Oval and
-- Prismatic thermometers.
-- On an existing database migration 20261224000100 applies it. After a local `supabase db reset`
-- (or a fresh own-server install) run it AFTER the DEC-96 snippet, and again whenever the DEC-87
-- or DEC-89 catalogue snippet is re-run:
--   supabase db query -f supabase/snippets/release_20261224_dec98_thermometer_conditions.sql
select rms_private.apply_thermometer_conditions_dec98() as dec98_applied;
