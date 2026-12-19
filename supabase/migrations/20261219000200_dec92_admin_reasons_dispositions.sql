-- =============================================================================================
-- DEC-92 (user request 2026-12-19): Admin screens for the department reasons and the head
-- dispositions.
--
-- 1. department_sub_reasons becomes editable by the API (Administration -> Department Reasons):
--    add a reason, relabel, reorder, activate / deactivate. The code and department stay immutable
--    and a reason is never deleted (existing trigger department_sub_reasons_immutable_code).
--    Routing lines keep their own code + label snapshot (G-18), so a relabel only affects new
--    routings. books_mercury_ledger stays as configured by the release (read-only on the screen).
-- 2. department_receipt_lines.disposition: snapshot of the head's disposition at receipt time,
--    like the other head flags already snapshotted on the line (is_wastage, returns_to_routing,
--    forces_not_allowed, can_issue_to_store). An Admin change of a head's disposition
--    (Administration -> Received-Back Heads) then affects future receipts only. Existing lines are
--    backfilled from their head.
-- 3. v_offline_not_repaired_ledger reads the snapshot (same columns).
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- 1. Department reasons: API may insert / update (never delete: trigger + no grant)
-- ---------------------------------------------------------------------------------------------
grant insert, update on public.department_sub_reasons to rms_api;
-- Deletes are refused by the trigger as well; the API role holds no delete right on the table.
revoke delete, truncate on public.department_sub_reasons from rms_api;

-- ---------------------------------------------------------------------------------------------
-- 2. Disposition snapshot on receipt lines
-- ---------------------------------------------------------------------------------------------
alter table public.department_receipt_lines
  add column if not exists disposition text
    check (disposition is null or disposition in ('FRESH', 'REPAIRED', 'NOT_REPAIRED'));
comment on column public.department_receipt_lines.disposition is
  'DEC-92: the head''s disposition when the line was received (snapshot, G-18): FRESH = issuable to store, REPAIRED = held for dispatch, NOT_REPAIRED = held for dismantling.';

-- Receipt lines are append-only; the snapshot is added once here.
alter table public.department_receipt_lines disable trigger user;
update public.department_receipt_lines rcl
   set disposition = h.disposition
  from public.department_outcome_heads h
 where h.id = rcl.outcome_head_id and rcl.disposition is distinct from h.disposition;
alter table public.department_receipt_lines enable trigger user;

create or replace function rms_private.department_receipt_lines_disposition_snapshot()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Always from the head: a caller cannot choose the disposition of a receipt line.
  new.disposition := (select h.disposition from public.department_outcome_heads h
                       where h.id = new.outcome_head_id);
  return new;
end
$$;
revoke all on function rms_private.department_receipt_lines_disposition_snapshot() from public, anon, authenticated;
create trigger trg_dept_receipt_lines_disposition_snapshot
  before insert on public.department_receipt_lines
  for each row execute function rms_private.department_receipt_lines_disposition_snapshot();

-- ---------------------------------------------------------------------------------------------
-- 3. Not Repaired ledger from the snapshot
-- ---------------------------------------------------------------------------------------------
create or replace view public.v_offline_not_repaired_ledger
with (security_invoker = true) as
select rcl.id as receipt_line_id, r.gs_id, g.gs_no, gi.id as gs_item_id, gi.line_no,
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
 where rcl.disposition = 'NOT_REPAIRED'
   and rcl.destination_location_code is distinct from 'MERCURY_PENDING';
comment on view public.v_offline_not_repaired_ledger is
  'DEC-92: pieces received back Not Repaired (disposition snapshot on the receipt line) and held for dismantling; mercury-bearing ones are in the mercury ledger instead.';
