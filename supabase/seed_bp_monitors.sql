-- DEC-77: BP Monitors category, sub-categories, products and masters
-- (migration 20261203000100_dec77_bp_monitors.sql). On a fresh `supabase db reset` the migration
-- runs before the item-field library, the categories and the products exist (seed data), so it
-- does nothing there; this file runs last (config.toml sql_paths) and applies it. Idempotent.
select rms_private.apply_bp_monitor_masters();
