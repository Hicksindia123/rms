-- DEC-92 P2 pgTAP (migration 20261218000200): the Intermediate Store RI decides Allowed / Not
-- Allowed right after the categorisation lock - a hard gate before the transfer slips.
--   * the lock of a Replacement goods slip sets verdict_required; a CSR needs none
--   * only RI (item_verdicts.create) writes verdict lines; the line must match the current split
--   * no finalise stamp without a complete verdict (deferred check)
--   * no goods slip on a transfer slip before a complete verdict
--   * verdict_required is never changed by hand
begin;
create extension if not exists pgtap with schema extensions;
select plan(11);

insert into auth.users (id, email, raw_app_meta_data, raw_user_meta_data) values
  ('aaaaaaaa-0000-4000-8000-0000000092e1', 'pgtap-d92-re@example.test', '{"rms_activate": true}', '{"full_name": "D92 RE"}'),
  ('aaaaaaaa-0000-4000-8000-0000000092e2', 'pgtap-d92-ri@example.test', '{"rms_activate": true}', '{"full_name": "D92 RI"}');
insert into public.user_roles (user_id, role_id)
select 'aaaaaaaa-0000-4000-8000-0000000092e1'::uuid, id from public.roles where code = 'INWARD_VERIFIER'
union all
select 'aaaaaaaa-0000-4000-8000-0000000092e2'::uuid, id from public.roles where code = 'ISTORE_RI';

create temp table _d92 as
select v.id as wv,
       (select p.id from public.products p
          join public.product_categories c on c.id = p.category_id and c.code = 'DMT'
         where exists (select 1 from rms_private.resolve_item_field_profile(p.id) r
                        where r.field_group = 'CATEGORISATION') limit 1) as product,
       (select id from public.intermediate_stores where code = 'DT') as dt,
       (select location_id from public.intermediate_stores where code = 'DT') as dt_loc,
       (select id from public.inventory_locations where code = 'INWARD_STAGING') as staging
  from public.workflow_versions v
  join public.workflow_definitions d on d.id = v.workflow_definition_id and d.code = 'RMS_STANDARD'
 where v.status = 'PUBLISHED';

insert into public.goods_slips (gs_no, workflow_version_id, delivery_mode_code, courier_name, docket_no,
                                carton_count, status, category_code, original_category_code)
select g, wv, 'COURIER_PARCEL', 'A', g, 1, 'CATEGORISATION', 'RO', 'RO'
  from _d92, (values ('PGTAP-D92-A')) as v(g);
insert into public.gs_items (gs_id, line_no, product_id, category_id, documented_qty, received_qty)
select g.id, 1, p.id, p.category_id, 5, 5
  from public.goods_slips g, _d92 join public.products p on p.id = _d92.product
 where g.gs_no = 'PGTAP-D92-A';
insert into public.gs_item_buckets (gs_item_id, field_id, qty)
select i.id, (select r.field_id from rms_private.resolve_item_field_profile(i.product_id) r
               where r.field_group = 'CATEGORISATION' limit 1), 5
  from public.gs_items i join public.goods_slips g on g.id = i.gs_id where g.gs_no = 'PGTAP-D92-A';
update public.goods_slips set status = 'PENDING_TRANSFER_SLIP', categorisation_locked_at = now(),
       categorisation_locked_by = 'aaaaaaaa-0000-4000-8000-0000000092e1'
 where gs_no = 'PGTAP-D92-A';

create temp table _ids as
select g.id as gs_a, i.id as item_a, b.field_id as field_a
  from public.goods_slips g join public.gs_items i on i.gs_id = g.id
  join public.gs_item_buckets b on b.gs_item_id = i.id
 where g.gs_no = 'PGTAP-D92-A';

-- 1. The lock stamps verdict_required (Replacement); never changed by hand.
select is((select verdict_required from public.goods_slips where gs_no = 'PGTAP-D92-A'), true,
  'DEC-92: the categorisation lock of a Replacement goods slip requires RI''s verdict');
select throws_like(
  $$update public.goods_slips set verdict_required = false where gs_no = 'PGTAP-D92-A'$$,
  'DEC-92:%', 'DEC-92: verdict_required is never changed by hand');

-- 2. No transfer slip before the verdict.
select set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-0000000092e2', true);
insert into public.custody_transfers (transfer_no, from_location_id, to_location_id, status)
select 'PGTAP-D92-CT', staging, dt_loc, 'INITIATED' from _d92;
insert into public.transfer_slips (slip_no, store_id, store_code_snapshot, store_name_snapshot,
       custody_transfer_id, relevant_qty, grand_total_qty, template_version_no)
select 'PGTAP-D92-TRF', dt, '', '', (select id from public.custody_transfers where transfer_no = 'PGTAP-D92-CT'),
       5, 5, 1 from _d92;
select throws_like(
  $$insert into public.transfer_slip_gs (slip_id, gs_id, gs_no_snapshot, relevant_qty, total_qty)
    select s.id, i.gs_a, '', 5, 5 from public.transfer_slips s, _ids i where s.slip_no = 'PGTAP-D92-TRF'$$,
  'VERDICT_NOT_FINALISED: DEC-92:%no finalised Allowed / Not Allowed%', 'DEC-92: no goods slip on a transfer slip before RI''s verdict');

-- 3. Only RI writes verdict lines.
select set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-0000000092e1', true);
select throws_like(
  $$insert into public.gs_item_verdicts (gs_id, gs_item_id, condition_field_id, condition_code_snapshot,
       qty, allowed_qty, not_allowed_qty)
    select gs_a, item_a, field_a, 'X', 5, 5, 0 from _ids$$,
  'DEC-92: only the Intermediate Store RI%', 'DEC-92: the Replacement Executive cannot decide Allowed / Not Allowed');

select set_config('app.user_id', 'aaaaaaaa-0000-4000-8000-0000000092e2', true);
select throws_like(
  $$insert into public.gs_item_verdicts (gs_id, gs_item_id, condition_field_id, condition_code_snapshot,
       qty, allowed_qty, not_allowed_qty)
    select gs_a, item_a, field_a, 'X', 4, 4, 0 from _ids$$,
  'DEC-92 / G-19:%', 'DEC-92: a verdict line must match the current split qty');
select throws_ok(
  $$insert into public.gs_item_verdicts (gs_id, gs_item_id, condition_field_id, condition_code_snapshot,
       qty, allowed_qty, not_allowed_qty)
    select gs_a, item_a, field_a, 'X', 5, 3, 3 from _ids$$,
  '23514', null, 'DEC-92: Allowed + Not Allowed = the line qty');

-- 4. No finalise stamp without a complete verdict (deferred check fired at once here).
set constraints goods_slips_verdict_finalised_check immediate;
select throws_like(
  $$update public.goods_slips set verdict_finalised_at = now(),
       verdict_finalised_by = 'aaaaaaaa-0000-4000-8000-0000000092e2' where gs_no = 'PGTAP-D92-A'$$,
  'DEC-92:%without an Allowed / Not Allowed verdict%', 'DEC-92: no finalise stamp without a verdict on every line');

-- 5. RI decides (3 Allowed, 2 Not Allowed) and finalises: the slip gate opens.
select lives_ok(
  $$insert into public.gs_item_verdicts (gs_id, gs_item_id, condition_field_id, condition_code_snapshot,
       qty, allowed_qty, not_allowed_qty)
    select gs_a, item_a, field_a, 'X', 5, 3, 2 from _ids$$,
  'DEC-92: RI records 3 Allowed / 2 Not Allowed');
select lives_ok(
  $$update public.goods_slips set verdict_finalised_at = now(),
       verdict_finalised_by = 'aaaaaaaa-0000-4000-8000-0000000092e2' where gs_no = 'PGTAP-D92-A'$$,
  'DEC-92: RI finalises a complete verdict');
select ok(rms_private.gs_verdict_complete((select gs_a from _ids)), 'DEC-92: the verdict is complete');
select lives_ok(
  $$insert into public.transfer_slip_gs (slip_id, gs_id, gs_no_snapshot, relevant_qty, total_qty)
    select s.id, i.gs_a, '', 5, 5 from public.transfer_slips s, _ids i where s.slip_no = 'PGTAP-D92-TRF'$$,
  'DEC-92: after the verdict the goods slip goes on its transfer slip');

select * from finish();
rollback;
