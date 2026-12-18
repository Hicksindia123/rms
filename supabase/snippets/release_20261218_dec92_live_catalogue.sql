-- DEC-92 (2026-12-18): live-catalogue steps of the offline-returns workflow change. On an existing
-- database (Supabase Cloud) migrations 20261218000100 ... 20261218000600 apply them. After a local
-- `supabase db reset`, load the catalogue snippets first (DEC-87 catalogue, DEC-89 masters), then
-- this file (idempotent; re-run it whenever the DEC-89 snippet is re-run):
--   supabase db query -f supabase/snippets/release_20261212_dec87_catalogue.sql
--   supabase db query -f supabase/snippets/release_20261214_dec89_thermometer_masters.sql
--   supabase db query -f supabase/snippets/release_20261218_dec92_live_catalogue.sql
select rms_private.apply_offline_workflow_dec92_p1() as p1_two_stores,
       rms_private.apply_offline_workflow_dec92_p3() as p3_grading_mercury_to_production,
       rms_private.apply_offline_workflow_dec92_p4() as p4_mercury_bearing_types,
       rms_private.apply_offline_workflow_dec92_p5() as p5_head_dispositions;
