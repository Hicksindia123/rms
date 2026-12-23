-- DEC-95 (2026-12-23): 5-condition set + automatic Allowed / Not Allowed rules for Decision Sheet
-- rows 1, 3, 4, 6, 10, 20, 22; Bandages trimmed to Flexi Crepe + CMS Cotton Crepe.
-- On an existing database migration 20261223000200 applies it. After a local `supabase db reset`
-- (or a fresh own-server install) run it AFTER the catalogue snippets and the DEC-94 snippet, and
-- again whenever the DEC-87 catalogue snippet is re-run (that snippet restores the old conditions):
--   supabase db query -f supabase/snippets/release_20261223_dec94_remove_categories.sql
--   supabase db query -f supabase/snippets/release_20261223_dec95_condition_set.sql
select rms_private.apply_condition_set_dec95() as dec95_applied;
