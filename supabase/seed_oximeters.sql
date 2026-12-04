-- DEC-78: Oximeter category, sub-category, products and masters
-- (migration 20261204000100_dec78_oximeter_triage.sql). On a fresh `supabase db reset` the migration
-- runs before the item-field library, the categories and the products exist (seed data), so it
-- does nothing there; this file runs last (config.toml sql_paths) and applies it. Idempotent.
select rms_private.apply_oximeter_masters();
