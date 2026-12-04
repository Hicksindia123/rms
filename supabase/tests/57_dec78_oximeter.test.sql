-- DEC-78 · migration 20261204000100 + seed_oximeters.sql: Oximeter triage and two generic rules.
--   * catalogue: Oximeter -> Pulse Oximeter (YK-82, YK-81A, HM-P0101) -> Intermediate Store RI
--   * category lists: 7 Oximeter conditions, 4 shared departments, DEC-75 actions
--   * default department per condition (configuration; only CATEGORISATION -> DEPARTMENT)
--   * received-back heads Working / Non-Working; Non-Working forces Not Allowed
--   * the lock functions and triggers exist (behaviour: backend/tests/integration/gate_v4/
--     test_dec78_oximeter.py drives a whole goods slip through them)
-- Everything is rolled back.

begin;
select plan(16);

create function pg_temp.cat(p_code text) returns uuid language sql as $$
  select id from public.product_categories where code = p_code
$$;
create function pg_temp.codes(p_group text) returns text[] language sql as $$
  select array_agg(l.code order by a.sort_order)
    from public.item_field_assignments a
    join public.item_field_library l on l.id = a.field_id
   where a.scope_type = 'CATEGORY' and a.category_id = pg_temp.cat('OXIMETER')
     and a.field_group = p_group and a.is_included
$$;
create function pg_temp.lib(p_group text, p_code text) returns uuid language sql as $$
  select id from public.item_field_library where field_group = p_group and code = p_code
$$;

select results_eq(
  $$ select s.code, p.name
       from public.products p
       join public.product_subcategories s on s.id = p.subcategory_id
      where p.category_id = pg_temp.cat('OXIMETER')
      order by p.name $$,
  $$ values ('PULSE_OXIMETER', 'PULSE OXIMETER HM-P0101'),
            ('PULSE_OXIMETER', 'YK-81A FINGERTIP PULSE OXIMETER'),
            ('PULSE_OXIMETER', 'YK-82 FINGER TIPS PULSE OXIMETER') $$,
  'Oximeter -> Pulse Oximeter: YK-82 created, YK-81A and HM-P0101 moved');

select is(
  (select s.code from public.intermediate_store_category_map m
     join public.intermediate_stores s on s.id = m.store_id
    where m.category_id = pg_temp.cat('OXIMETER')),
  'RI', 'Oximeter goods go to Intermediate Store RI');

select is(pg_temp.codes('CATEGORISATION'),
  array['OXI_BROKEN_BODY','OXI_BROKEN_SCREEN','OXI_BATTERY_MISSING','OXI_DIRTY','OXI_SCRATCHED',
        'OXI_OK_PACKAGING_DAMAGED','OXI_VISUALLY_OK_SELLABLE'],
  'Oximeter categorisation list (Damaged -> Body / Screen as two codes)');
select is(pg_temp.codes('DEPARTMENT'), array['STORE','CLEANING','REPAIR','REPACKAGING'],
  'Oximeter departments (shared codes)');
select is(pg_temp.codes('ACTION'), array['SEND_NEW','SEND_REPAIRED','ISSUE_CN','NOT_ALLOWED','PENDING_BP'],
  'actions as every other category');

select results_eq(
  $$ select l.code, d.code from public.item_field_library l
       join public.item_field_library d on d.id = l.default_department_id
      where l.code like 'OXI\_%' order by l.sort_order $$,
  $$ values ('OXI_BROKEN_BODY', 'REPAIR'), ('OXI_BROKEN_SCREEN', 'REPAIR'),
            ('OXI_BATTERY_MISSING', 'REPAIR'), ('OXI_DIRTY', 'CLEANING'),
            ('OXI_SCRATCHED', 'REPAIR'), ('OXI_OK_PACKAGING_DAMAGED', 'REPACKAGING'),
            ('OXI_VISUALLY_OK_SELLABLE', 'STORE') $$,
  'suggested department per condition (user answer 2026-12-04)');

select throws_like(
  $$ update public.item_field_library set default_department_id = pg_temp.lib('ACTION', 'SEND_NEW')
      where id = pg_temp.lib('CATEGORISATION', 'OXI_DIRTY') $$,
  '%DEFAULT_DEPARTMENT_INVALID%', 'a default department must be a Department entry');
select throws_ok(
  $$ update public.item_field_library set default_department_id = pg_temp.lib('DEPARTMENT', 'REPAIR')
      where id = pg_temp.lib('DEPARTMENT', 'CLEANING') $$,
  '23514', null, 'only a condition carries a default department');

select results_eq(
  $$ select h.code, h.forces_not_allowed from public.department_outcome_heads h
      where h.id in (select rms_private.outcome_head_ids_for_category(pg_temp.cat('OXIMETER')))
      order by h.code $$,
  $$ values ('OXI_NON_WORKING', true), ('OXI_WORKING', false) $$,
  'Oximeter is received back only as Working / Non-Working; Non-Working forces Not Allowed');
select ok(not exists (
    select 1 from public.department_outcome_heads h
     where h.code like 'OXI\_%'
       and h.id in (select rms_private.outcome_head_ids_for_category(pg_temp.cat('DMT')))),
  'other categories do not see the Oximeter heads');
select throws_ok(
  $$ update public.department_outcome_heads set returns_to_routing = true where code = 'OXI_NON_WORKING' $$,
  '23514', null, 'a forcing head is not a return-to-routing head');

select is(rms_private.store_not_allowed_actions(), array['NOT_ALLOWED'],
  'Not Allowed actions come from store_analysis.verdicts');
select has_trigger('public', 'rm_item_actions', 'rm_item_actions_locked_not_allowed',
  'deferred lock check on every decision');
select has_trigger('public', 'gs_management_request_lines', 'gs_management_request_lines_locked_na',
  'locked pieces are not sent to Management');
select has_trigger('public', 'department_receipt_lines', 'trg_dept_receipt_lines_forces_not_allowed',
  'receipt lines take the lock from the head');

select is(rms_private.apply_oximeter_masters(), true, 'apply_oximeter_masters is re-runnable');

select * from finish();
rollback;
