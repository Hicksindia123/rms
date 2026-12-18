-- =============================================================================================
-- DEC-92 P5 (user spec 2026-12-18, sections 7-9): Not Repaired and Wastage ledgers, the
-- post-receipt disposition, Not Repaired mercury pieces to the mercury ledger.
--
-- 1. department_outcome_heads.disposition (configuration): FRESH (issuable to store), REPAIRED
--    (held for dispatch to the party) or NOT_REPAIRED (held for dismantling); NULL = other.
-- 2. Decision E (PROVISIONAL): on a goods slip of the DEC-92 flow, a piece received back with a
--    NOT_REPAIRED head of a mercury-bearing item goes to MERCURY_PENDING instead of the store
--    (trigger after the receipt guard) and is booked to the mercury ledger (P4 trigger widened
--    to destination-based bookings); every other Not Repaired piece stays in the store, held for
--    dismantling.
-- 3. Read-only ledgers (views): v_offline_not_repaired_ledger (pieces held for dismantling) and
--    v_offline_wastage_ledger (pieces destroyed: wastage heads at receipt + "no work" routing to a
--    wastage department). Item type = sub-category, else category (as the mercury ledger).
-- 4. Permission offline_ledgers.view (RI, User 2 = ISTORE_DT, Management, Super Admin) and menu
--    "Ledgers" (rms_private.apply_offline_workflow_dec92_p5, also at the end of seed.sql).
-- No guard G-01...G-23 is weakened; nothing here is part of a goods-slip gate.
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- 1. Disposition of the received-back heads
-- ---------------------------------------------------------------------------------------------
alter table public.department_outcome_heads
  add column if not exists disposition text
    check (disposition is null or disposition in ('FRESH', 'REPAIRED', 'NOT_REPAIRED'));
comment on column public.department_outcome_heads.disposition is
  'DEC-92: what a piece received back with this head is for: FRESH (issuable to store), REPAIRED (held for dispatch to the party), NOT_REPAIRED (held for dismantling); NULL = other.';

update public.department_outcome_heads set disposition = v.disp
  from (values ('REPAIRED', 'REPAIRED'), ('RTN_REPAIRED_PACKED', 'REPAIRED'),
               ('NOT_REPAIRED', 'NOT_REPAIRED'), ('RTN_NOT_REPAIRED_SPARES', 'NOT_REPAIRED'),
               ('RTN_FRESH_PACKED', 'FRESH'), ('RTN_PACKAGED_GOODS', 'FRESH'),
               ('CLEANED', 'FRESH')) as v(code, disp)
 where department_outcome_heads.code = v.code and department_outcome_heads.disposition is null;

-- ---------------------------------------------------------------------------------------------
-- 2. Not Repaired mercury pieces -> the mercury ledger
-- ---------------------------------------------------------------------------------------------
create or replace function rms_private.department_receipt_lines_mercury_not_repaired()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v record;
begin
  select h.disposition, r.gs_id, r.store_id, gi.product_id into v
    from public.department_outcome_heads h,
         public.department_routing_lines rl
    join public.department_routings r on r.id = rl.routing_id
    join public.gs_items gi on gi.id = rl.gs_item_id
   where h.id = new.outcome_head_id and rl.id = new.routing_line_id;
  if v.disposition = 'NOT_REPAIRED' and v.store_id is not null
     and rms_private.gs_on_dec92_flow(v.gs_id)
     and rms_private.product_contains_mercury(v.product_id) then
    new.destination_location_code := 'MERCURY_PENDING';
  end if;
  return new;
end
$$;
revoke all on function rms_private.department_receipt_lines_mercury_not_repaired() from public, anon, authenticated;
-- Named to run after the receipt-line guard (which sets the default destination).
create trigger trg_dept_receipt_lines_zz_mercury_not_repaired
  before insert on public.department_receipt_lines
  for each row execute function rms_private.department_receipt_lines_mercury_not_repaired();

create or replace function rms_private.mercury_ledger_book()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v record;
begin
  if new.outcome_code <> 'MERCURY_PENDING' and new.destination_location_code <> 'MERCURY_PENDING' then
    return null;
  end if;
  select gi.gs_id, gi.id as gs_item_id, gi.product_id, rl.lot_id,
         p.category_id, p.subcategory_id,
         coalesce(s.name, c.name) as label,
         case when p.subcategory_id is not null then 'S:' || p.subcategory_id::text
              else 'C:' || p.category_id::text end as type_key
    into v
    from public.department_routing_lines rl
    join public.gs_items gi on gi.id = rl.gs_item_id
    join public.products p on p.id = gi.product_id
    join public.product_categories c on c.id = p.category_id
    left join public.product_subcategories s on s.id = p.subcategory_id
   where rl.id = new.routing_line_id;
  insert into public.mercury_ledger_pieces
    (receipt_line_id, gs_id, gs_item_id, product_id, lot_id, item_type_key, category_id,
     subcategory_id, item_type_label, qty, booked_by)
  values (new.id, v.gs_id, v.gs_item_id, v.product_id, v.lot_id, v.type_key, v.category_id,
          v.subcategory_id, v.label, new.quantity, rms_private.current_actor());
  return null;
end
$$;

create or replace function rms_private.mercury_ledger_pieces_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_batch record;
begin
  if tg_op = 'DELETE' then
    raise exception 'DEC-92: the mercury ledger is history' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' then
    if not exists (select 1 from public.department_receipt_lines rl
                    where rl.id = new.receipt_line_id
                      and (rl.outcome_code = 'MERCURY_PENDING'
                           or rl.destination_location_code = 'MERCURY_PENDING')) then
      raise exception 'DEC-92: pieces enter the mercury ledger only through a Mercury Extraction receipt' using errcode = '42501';
    end if;
    return new;
  end if;
  if old.batch_id is not null or new.batch_id is null
     or (to_jsonb(new) - array['batch_id', 'updated_at']) <> (to_jsonb(old) - array['batch_id', 'updated_at']) then
    raise exception 'DEC-92: a pending ledger line only joins a batch' using errcode = '42501';
  end if;
  select b.status, b.item_type_key into v_batch from public.mercury_batches b where b.id = new.batch_id;
  if v_batch.status is distinct from 'SENT' or v_batch.item_type_key <> old.item_type_key then
    raise exception 'DEC-92: pieces join a SENT batch of their own item type' using errcode = '23514';
  end if;
  return new;
end
$$;

-- ---------------------------------------------------------------------------------------------
-- 3. Ledgers (read-only views)
-- ---------------------------------------------------------------------------------------------
create or replace view public.v_offline_not_repaired_ledger
with (security_invoker = true) as
select rl.id as receipt_line_id, r.gs_id, g.gs_no, gi.id as gs_item_id, gi.line_no,
       coalesce(gi.product_name_snapshot, p.name) as product_name,
       case when p.subcategory_id is not null then 'S:' || p.subcategory_id::text
            else 'C:' || p.category_id::text end as item_type_key,
       coalesce(sc.name, c.name) as item_type_label,
       r.store_id, s.name as store_name, rcl.quantity, rcl.outcome_label,
       rc.received_at
  from public.department_receipt_lines rcl
  join public.department_receipts rc on rc.id = rcl.receipt_id
  join public.department_routing_lines rl on rl.id = rcl.routing_line_id
  join public.department_routings r on r.id = rl.routing_id
  join public.goods_slips g on g.id = r.gs_id
  join public.gs_items gi on gi.id = rl.gs_item_id
  join public.products p on p.id = gi.product_id
  join public.product_categories c on c.id = p.category_id
  left join public.product_subcategories sc on sc.id = p.subcategory_id
  left join public.intermediate_stores s on s.id = r.store_id
  join public.department_outcome_heads h on h.id = rcl.outcome_head_id
 where h.disposition = 'NOT_REPAIRED'
   and rcl.destination_location_code is distinct from 'MERCURY_PENDING';
comment on view public.v_offline_not_repaired_ledger is
  'DEC-92: pieces received back Not Repaired and held for dismantling (mercury-bearing ones are in the mercury ledger instead).';

create or replace view public.v_offline_wastage_ledger
with (security_invoker = true) as
select 'RECEIPT'::text as source, rcl.id as source_id, r.gs_id, g.gs_no, gi.id as gs_item_id,
       gi.line_no, coalesce(gi.product_name_snapshot, p.name) as product_name,
       case when p.subcategory_id is not null then 'S:' || p.subcategory_id::text
            else 'C:' || p.category_id::text end as item_type_key,
       coalesce(sc.name, c.name) as item_type_label,
       r.store_id, rcl.quantity, rcl.outcome_label as reason, rc.received_at as at
  from public.department_receipt_lines rcl
  join public.department_receipts rc on rc.id = rcl.receipt_id
  join public.department_routing_lines rl on rl.id = rcl.routing_line_id
  join public.department_routings r on r.id = rl.routing_id
  join public.goods_slips g on g.id = r.gs_id
  join public.gs_items gi on gi.id = rl.gs_item_id
  join public.products p on p.id = gi.product_id
  join public.product_categories c on c.id = p.category_id
  left join public.product_subcategories sc on sc.id = p.subcategory_id
 where rcl.is_wastage
union all
select 'ROUTING'::text, pl.id, pl.gs_id, g.gs_no, gi.id, gi.line_no,
       coalesce(gi.product_name_snapshot, p.name),
       case when p.subcategory_id is not null then 'S:' || p.subcategory_id::text
            else 'C:' || p.category_id::text end,
       coalesce(sc.name, c.name),
       pl.store_id, pl.qty, pl.department_label, pl.planned_at
  from public.department_routing_plan_lines pl
  join public.item_field_library d on d.id = pl.department_field_id and d.is_wastage
  join public.goods_slips g on g.id = pl.gs_id
  join public.gs_items gi on gi.id = pl.gs_item_id
  join public.products p on p.id = gi.product_id
  join public.product_categories c on c.id = p.category_id
  left join public.product_subcategories sc on sc.id = p.subcategory_id
 where pl.status <> 'CANCELLED';
comment on view public.v_offline_wastage_ledger is
  'DEC-92: pieces destroyed - received back with a wastage head, or routed with no work to a wastage department.';

revoke all on public.v_offline_not_repaired_ledger from anon, authenticated;
revoke all on public.v_offline_wastage_ledger from anon, authenticated;
grant select on public.v_offline_not_repaired_ledger to rms_api;
grant select on public.v_offline_wastage_ledger to rms_api;

-- ---------------------------------------------------------------------------------------------
-- 4. Permission + menu
-- ---------------------------------------------------------------------------------------------
insert into public.permissions (module_code, action, description)
values ('offline_ledgers', 'view',
        'See the offline-return ledgers: received, wastage, not repaired, mercury (DEC-92)')
on conflict (module_code, action) do nothing;

alter table public.journey_steps drop constraint if exists journey_steps_screen_key_check;
alter table public.journey_steps add constraint journey_steps_screen_key_check check (screen_key in (
  'journey-queue', 'gs-new', 'gs-list', 'dashboard', 'pendencies',
  'container-audit', 'reports', 'audit', 'custody', 'inventory', 'store-issues',
  'servicing', 'batteries', 'dismantling', 'scrap', 'credit-notes', 'approvals',
  'dispatch-queue', 'department-routing', 'department-receiving', 'department-issue',
  'accounts-entry', 'accounts-docs', 'dispatch-slips', 'transfer-slips', 'transfer-slip-acks',
  'store-routing', 'store-receiving', 'store-analysis', 'management-approval', 'ecom-return-new',
  'ecom-returns', 'ecom-tickets', 'ecom-portal-check', 'ecom-unboxing', 'ecom-store-receipts',
  'ecom-action-sheets', 'qr-codes', 'qr-dispatch', 'product-registrations',
  'department-work', 'mercury-ledger', 'offline-ledgers'));

insert into public.journey_steps
  (code, label, hint, kind, screen_key, item_screen_key, queue_code, feature_code,
   perm_module, perm_action, sort_order, source_ref)
values
  ('OFFLINE_LEDGERS', 'Ledgers',
   'Per item type: pieces received, destroyed (wastage), held for dismantling (not repaired), mercury pending / sent / received',
   'TOOL', 'offline-ledgers', null, null, null, 'offline_ledgers', 'view', 72, 'DEC-92')
on conflict (code) do nothing;

create or replace function rms_private.apply_offline_workflow_dec92_p5()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.role_permissions (role_id, permission_id, scope)
  select r.id, p.id, 'all'
    from public.roles r
    join public.permissions p on p.module_code = 'offline_ledgers'
   where r.code in ('SUPER_ADMIN', 'ISTORE_RI', 'ISTORE_DT', 'MANAGEMENT')
  on conflict (role_id, permission_id) do nothing;
  -- Head dispositions (the live catalogue's heads are created by its own functions).
  update public.department_outcome_heads set disposition = v.disp
    from (values ('REPAIRED', 'REPAIRED'), ('RTN_REPAIRED_PACKED', 'REPAIRED'),
                 ('NOT_REPAIRED', 'NOT_REPAIRED'), ('RTN_NOT_REPAIRED_SPARES', 'NOT_REPAIRED'),
                 ('RTN_FRESH_PACKED', 'FRESH'), ('RTN_PACKAGED_GOODS', 'FRESH'),
                 ('CLEANED', 'FRESH')) as v(code, disp)
   where department_outcome_heads.code = v.code and department_outcome_heads.disposition is null;
  insert into public.role_journey_steps (role_id, journey_step_id, sort_order)
  select r.id, s.id, 72
    from public.roles r cross join public.journey_steps s
   where r.code in ('ISTORE_RI', 'ISTORE_DT') and s.code = 'OFFLINE_LEDGERS'
  on conflict (role_id, journey_step_id) do nothing;
  return true;
end
$$;
revoke all on function rms_private.apply_offline_workflow_dec92_p5() from public, anon, authenticated;

select rms_private.apply_offline_workflow_dec92_p5();
