-- DEC-100 (2026-12-26): system outcome heads Mercury Extraction (ledger) (DEC-92 P4) and Not sent
-- (count correction). The DEC-87 catalogue reload removes every head it does not list, system heads
-- included: run this AFTER the catalogue snippets (rms.ps1 install does), and again whenever the
-- DEC-87 catalogue snippet is re-run. Migration 20261226000100 runs it once on an existing database.
--   supabase db query -f supabase/snippets/release_20261226_dec100_system_heads.sql
select rms_private.ensure_system_outcome_heads() as system_heads_ensured;
