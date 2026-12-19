-- DEC-92 admin screens pgTAP (migration 20261219000200): department reasons + head dispositions.
--   * the API may add / edit department reasons, never delete them; codes stay fixed (trigger)
--   * receipt lines carry a disposition snapshot, set by a trigger from the head
--   * the Not Repaired ledger reads the snapshot, not the head
begin;
create extension if not exists pgtap with schema extensions;
select plan(8);

select ok(has_table_privilege('rms_api', 'public.department_sub_reasons', 'insert')
          and has_table_privilege('rms_api', 'public.department_sub_reasons', 'update'),
  'DEC-92: the API adds and edits department reasons');
select ok(not has_table_privilege('rms_api', 'public.department_sub_reasons', 'delete'),
  'DEC-92: the API cannot delete a department reason');
select throws_like(
  $$delete from public.department_sub_reasons where code = 'INSPECTION'$$,
  '%never deleted%',
  'DEC-92: a department reason is deactivated, never deleted');
select throws_like(
  $$update public.department_sub_reasons set code = 'X' where code = 'INSPECTION'$$,
  '%immutable%',
  'DEC-92: a department reason code is immutable (rule e)');

select has_column('public', 'department_receipt_lines', 'disposition',
  'DEC-92: receipt lines keep the disposition they were received with (G-18)');
select has_trigger('public', 'department_receipt_lines', 'trg_dept_receipt_lines_disposition_snapshot',
  'DEC-92: the disposition snapshot is set by a trigger');
select is(
  (select count(*)::int from public.department_receipt_lines rcl
     join public.department_outcome_heads h on h.id = rcl.outcome_head_id
    where rcl.disposition is distinct from h.disposition), 0,
  'DEC-92: existing receipt lines were backfilled from their head');
select ok(
  pg_get_viewdef('public.v_offline_not_repaired_ledger'::regclass) like '%rcl.disposition%'
  and pg_get_viewdef('public.v_offline_not_repaired_ledger'::regclass) not like '%h.disposition%',
  'DEC-92: the Not Repaired ledger reads the receipt-line snapshot');

select * from finish();
rollback;
