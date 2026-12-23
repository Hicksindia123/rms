-- DEC-94 (2026-12-23): remove 14 Decision Sheet product categories (13 sub-categories, 28 products).
-- On an existing database migration 20261223000100 applies it. After a local `supabase db reset`
-- (or a fresh own-server install) run it AFTER the catalogue snippets, and again whenever the
-- DEC-87 catalogue snippet is re-run (that snippet would bring the products back):
--   supabase db query -f supabase/snippets/release_20261212_dec87_catalogue.sql
--   supabase db query -f supabase/snippets/release_20261214_dec89_thermometer_masters.sql
--   supabase db query -f supabase/snippets/release_20261218_dec92_live_catalogue.sql
--   supabase db query -f supabase/snippets/release_20261223_dec94_remove_categories.sql
select rms_private.apply_catalogue_removal_dec94() as products_removed;
