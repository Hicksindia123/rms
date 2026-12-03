-- DEC-77 · migration 20261203000100 + seed_bp_monitors.sql: BP Monitors category and masters.
--   * catalogue: BP Monitors -> Digital BP Monitors (4 products) + Old Model (empty)
--   * category lists: 5 BP conditions, 4 shared departments, Packaging count, DEC-75 actions
--   * received-back heads: a category with its own heads uses only those; others keep the shared
--     heads (rms_private.outcome_head_ids_for_category); the receipt-line trigger enforces it
-- Everything is rolled back.

begin;
select plan(9);

create function pg_temp.cat(p_code text) returns uuid language sql as $$
  select id from public.product_categories where code = p_code
$$;
create function pg_temp.codes(p_group text) returns text[] language sql as $$
  select array_agg(l.code order by a.sort_order)
    from public.item_field_assignments a
    join public.item_field_library l on l.id = a.field_id
   where a.scope_type = 'CATEGORY' and a.category_id = pg_temp.cat('BP_MONITORS')
     and a.field_group = p_group and a.is_included
$$;
create function pg_temp.heads(p_cat text) returns text[] language sql as $$
  select array_agg(h.code order by h.code)
    from public.department_outcome_heads h
   where h.id in (select rms_private.outcome_head_ids_for_category(pg_temp.cat(p_cat)))
$$;

select results_eq(
  $$ select s.code, count(p.id)::int
       from public.product_subcategories s
       left join public.products p on p.subcategory_id = s.id
      where s.category_id = pg_temp.cat('BP_MONITORS')
      group by s.code order by s.code $$,
  $$ values ('DIGITAL_BP_MONITORS', 4), ('OLD_MODEL', 0) $$,
  'BP Monitors: Digital BP Monitors (4 products) + Old Model (empty)');

select is(pg_temp.codes('CATEGORISATION'),
  array['BPM_BROKEN_BODY','BPM_BROKEN_SCREEN','BPM_DIRTY','BPM_SCRATCHED','BPM_VISUALLY_OK_SELLABLE'],
  'BP categorisation list');
select is(pg_temp.codes('DEPARTMENT'), array['STORE','WASTE_MANAGEMENT','CLEANING','REPAIR'],
  'BP departments (shared codes)');
select is(pg_temp.codes('ITEM_COUNT'), array['PACKAGING'], 'packaging recovery count');
select is(pg_temp.codes('ACTION'), array['SEND_NEW','SEND_REPAIRED','ISSUE_CN','NOT_ALLOWED','PENDING_BP'],
  'actions as every other category');

select is(pg_temp.heads('BP_MONITORS'),
  array['BPM_NON_WORKING','BPM_VISUALLY_NOT_OK_WORKING','BPM_VISUALLY_OK_WORKING'],
  'BP Monitors are received back only with their own heads');
select ok(not (pg_temp.heads('DMT') && array['BPM_NON_WORKING','BPM_VISUALLY_NOT_OK_WORKING','BPM_VISUALLY_OK_WORKING']),
  'other categories do not see the BP heads');
select ok('REPAIRED' = any (pg_temp.heads('DMT')), 'other categories keep the shared heads');

select is(rms_private.apply_bp_monitor_masters(), true, 'apply_bp_monitor_masters is re-runnable');

select * from finish();
rollback;
