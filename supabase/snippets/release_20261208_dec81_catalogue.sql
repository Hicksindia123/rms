-- DEC-81 (2026-12-08): product catalogue + masters from PRODUCTS.xlsx.
-- On an existing database (Supabase Cloud) migration 20261208000100 already applies it.
-- After a local `supabase db reset` the repo seed keeps the test catalogue; run this file to load
-- the business catalogue locally (idempotent; one statement, as `supabase db query` requires):
--   supabase db query -f supabase/snippets/release_20261208_dec81_catalogue.sql
-- Check afterwards (65 active products in 14 categories):
--   select c.name, count(p.id) from public.product_categories c
--     join public.products p on p.category_id = c.id and p.is_active
--    where c.is_active group by c.name order by c.name;
select rms_private.apply_product_catalogue_dec81() as applied;
