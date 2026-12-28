-- DEC-101 (2026-12-28): Visually Ok (no packing) Digital Clinical Thermometers are routed to the
-- Technician by default (fixed department REPAIR + reason Inspection on the DEC-98 verdict rule).
-- On an existing database migration 20261228000100 applies it. After a local `supabase db reset`
-- (or a fresh own-server install) run it AFTER the DEC-98 snippet, and again whenever the DEC-87,
-- DEC-89 or DEC-98 catalogue snippet is re-run:
--   supabase db query -f supabase/snippets/release_20261228_dec101_technician_routing.sql
select rms_private.apply_technician_routing_dec101() as dec101_rules_routed;
