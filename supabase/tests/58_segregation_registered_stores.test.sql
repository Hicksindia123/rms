-- =============================================================================
-- Test File: 58_segregation_registered_stores.test.sql
-- Segregation integrity check (BR-30) with the registered Intermediate Stores (DEC-62, DEC-80):
-- stock held by a registered store's own custodian role is NOT a violation; a FUNCTIONAL location
-- in any other custody still is.
-- =============================================================================

begin;
select plan(3);

insert into public.product_categories (id, code, name)
values ('00000000-0000-0000-0000-00000000f810', 'D80_PGTAP_CAT', 'DEC-80 pgTAP category')
on conflict do nothing;
insert into public.products (id, code, name, category_id)
values ('00000000-0000-0000-0000-00000000f811', 'D80-PGTAP', 'DEC-80 pgTAP product',
        '00000000-0000-0000-0000-00000000f810')
on conflict do nothing;
insert into public.stock_items (id, item_kind, product_id)
values ('00000000-0000-0000-0000-00000000f812', 'FINISHED_GOOD', '00000000-0000-0000-0000-00000000f811')
on conflict do nothing;
insert into public.stock_lots (id, stock_item_id, condition_class)
values ('00000000-0000-0000-0000-00000000f820', '00000000-0000-0000-0000-00000000f812', 'FUNCTIONAL_GOOD')
on conflict do nothing;

-- Into a registered Intermediate Store (its location's custodian = the store's own role).
select rms_private.rms_move_stock(
  '00000000-0000-0000-0000-00000000f820', null,
  (select location_id from public.intermediate_stores order by sort_order limit 1),
  2, 'INWARD', null, null, 'pgtap-dec80-fg', null, 'pgTAP fixture');

select ok(
  (select l.custodian_role_id = s.role_id
     from public.intermediate_stores s
     join public.inventory_locations l on l.id = s.location_id
    order by s.sort_order limit 1),
  'fixture store: the location custodian is the registered store role'
);

select is(
  (select count(*)::int from rms_private.inventory_segregation_violations()
    where lot_id = '00000000-0000-0000-0000-00000000f820'),
  0,
  'stock in a registered Intermediate Store raises no CUSTODIAN_MISMATCH'
);

-- Injected: the same FUNCTIONAL location handed to another custodian (raw SQL, triggers off).
set local session_replication_role = replica;
update public.inventory_locations
   set custodian_role_id = (select id from public.roles where code = 'SPARE_PARTS_MANAGER')
 where id = (select location_id from public.intermediate_stores order by sort_order limit 1);
set local session_replication_role = origin;

select ok(
  exists (select 1 from rms_private.inventory_segregation_violations()
           where lot_id = '00000000-0000-0000-0000-00000000f820'
             and rule_code = 'CUSTODIAN_MISMATCH' and guard_ref = 'BR-30'),
  'a FUNCTIONAL location outside Intermediate Store custody is still a violation'
);

select * from finish();
rollback;
