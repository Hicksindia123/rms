-- DEC-96 (2026-12-23): Diapers / Underpads, Face Masks (N-95 MASK only), Nebulizers, Steam Inhalers
-- & Vaporisers, BP Monitors condition sets + verdict / routing / action rules.
-- On an existing database migration 20261223000300 applies it. After a local `supabase db reset`
-- (or a fresh own-server install) run it AFTER the DEC-95 snippet, and again whenever the DEC-87
-- catalogue snippet is re-run:
--   supabase db query -f supabase/snippets/release_20261223_dec95_condition_set.sql
--   supabase db query -f supabase/snippets/release_20261223_dec96_condition_sets.sql
select rms_private.apply_condition_set_dec96() as dec96_applied;
-- Follow-up (migration 20261223000400): Old Model rules fixed Send Repaired.
select rms_private.apply_condition_set_dec96b() as old_model_send_repaired;
