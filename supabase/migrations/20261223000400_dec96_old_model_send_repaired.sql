-- =============================================================================================
-- DEC-96 follow-up (user answer 2026-12-23): Old Model pieces of Nebulizers, Steam Inhalers &
-- Vaporisers and BP Monitors go for repair and are fixed **Send Repaired** in the store Analysis
-- (not Send New). Only the seeded DEC-96 Old Model rules that still carry Send New change; a rule
-- the Admin changed is kept. rms_private.apply_condition_set_dec96b() is idempotent; the DEC-96
-- snippet calls it after apply_condition_set_dec96(). No guard G-01...G-23 is weakened.
-- =============================================================================================

create or replace function rms_private.apply_condition_set_dec96b()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  update public.verdict_rules r
     set fixed_action_code = 'SEND_REPAIRED'
    from public.item_field_library l, public.product_subcategories s
   where l.id = r.condition_field_id and l.field_group = 'CATEGORISATION' and l.code = 'COND_OLD_MODEL'
     and s.id = r.subcategory_id
     and s.code in ('COMPRESSOR_NEBULIZERS', 'MESH_NEBULIZERS', 'STEAM_INHALERS_VAPORISERS',
                    'DIGITAL_BP_MONITORS')
     and r.scope_type = 'SUBCATEGORY' and r.source_ref = 'DEC-96'
     and r.verdict = 'ALLOWED' and r.fixed_action_code = 'SEND_NEW';
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function rms_private.apply_condition_set_dec96b() from public, anon, authenticated;
comment on function rms_private.apply_condition_set_dec96b() is
  'DEC-96 follow-up: seeded Old Model rules (Nebulizers, Steam Inhalers & Vaporisers, BP Monitors) fixed Send Repaired; returns the rules changed.';

select rms_private.apply_condition_set_dec96b();
