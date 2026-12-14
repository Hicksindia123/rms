-- DEC-89 (2026-12-14): Oval / Prismatic thermometer sub-categories with their own categorisation,
-- department routing (Grading, Mercury Extraction, Production, Waste Management), received-back
-- heads (Packaged Goods, Receive Mercury (in gms)) and actions (Send New, Issue CN, Not Allowed);
-- Infrared & Non-Contact and Room & Environmental thermometers -> store RI.
-- On an existing database (Supabase Cloud) migration 20261214000100 already applies it. After a
-- local `supabase db reset`, load the DEC-87 catalogue first, then this file (idempotent):
--   supabase db query -f supabase/snippets/release_20261212_dec87_catalogue.sql
--   supabase db query -f supabase/snippets/release_20261214_dec89_thermometer_masters.sql
select rms_private.apply_thermometer_masters_dec89() as applied;
