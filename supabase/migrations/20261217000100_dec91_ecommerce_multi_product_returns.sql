-- =============================================================================================
-- DEC-91 (user 2026-12-17): one E-Commerce Return (= one platform order id) can hold SEVERAL
-- products. Until now the product, its portal resolution and its unboxing result were columns of
-- public.ecommerce_returns, so a second product of the same order could not be recorded.
--
--   ecommerce_returns            the order: platform, order id, QC routing, ticket, status, action
--                                sheet, and the TOTALS of its products (qty, good / repair /
--                                wastage / cn qty).
--   ecommerce_return_items (new) one row per product of the order: product type, product, qty, the
--                                portal resolution (Free Replacement / Refund + qty) and the
--                                unboxing result (store / repair / wastage, department, note,
--                                Qty Issue CN).
--   ecommerce_repairs, ecommerce_store_receipts   now belong to a product line (item_id).
--
-- The lifecycle, the roles and the permissions do not change: one ticket, one action sheet and one
-- status per order; the whole order is resolved in one step and unboxed in one step. Every
-- platform (Amazon, Flipkart, Website, …) works the same way.
--
-- Existing returns become one-line returns (their values are copied to line 1, checked below)
-- before the moved columns are dropped. No guard G-01…G-23 changes.
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- 1. Product lines
-- ---------------------------------------------------------------------------------------------
create table public.ecommerce_return_items (
  id                      uuid primary key default gen_random_uuid(),
  return_id               uuid not null references public.ecommerce_returns (id) on delete restrict,
  line_no                 integer not null check (line_no >= 1),
  product_type_code       text not null check (product_type_code in ('COMPANY_PRODUCT', 'DIFFERENT_PRODUCT')),
  product_type_label      text not null check (btrim(product_type_label) <> ''),      -- G-18 snapshot
  product_id              uuid references public.products (id) on delete restrict,
  product_code_snapshot   text,
  product_name_snapshot   text,
  different_product_desc  text check (different_product_desc is null
                                      or (btrim(different_product_desc) <> '' and length(different_product_desc) <= 500)),
  qty                     integer not null check (qty >= 1),
  -- The E-Commerce Executive's portal resolution of this product (DEC-76).
  resolution_code         text check (resolution_code is null or resolution_code ~ '^[A-Z][A-Z0-9_]*$'),
  resolution_label        text,
  resolution_qty          integer,
  -- The unboxing result of this product (DEC-76).
  good_qty                integer,
  repair_qty              integer,
  wastage_qty             integer,
  cn_qty                  integer,
  repair_location_id      uuid references public.inventory_locations (id) on delete restrict,
  unbox_note              text check (unbox_note is null or (btrim(unbox_note) <> '' and length(unbox_note) <= 300)),
  created_at              timestamptz not null default now(),
  created_by              uuid default rms_private.current_actor() references public.profiles (id) on delete restrict,
  updated_at              timestamptz not null default now(),
  constraint ecommerce_return_items_line unique (return_id, line_no),
  constraint ecommerce_return_items_id_return unique (id, return_id),   -- target of the composite FKs below
  constraint ecommerce_return_items_product_shape check (
    (product_type_code = 'COMPANY_PRODUCT' and product_id is not null and different_product_desc is null
       and product_code_snapshot is not null and product_name_snapshot is not null)
    or (product_type_code = 'DIFFERENT_PRODUCT' and product_id is null and different_product_desc is not null
       and product_code_snapshot is null and product_name_snapshot is null)),
  constraint ecommerce_return_items_resolution_shape check (
    (resolution_code is null) = (resolution_label is null)
    and (resolution_code is null) = (resolution_qty is null)
    and (resolution_qty is null or resolution_qty between 1 and qty)),
  constraint ecommerce_return_items_unboxing_shape check (
    (good_qty is null) = (repair_qty is null)
    and (good_qty is null) = (wastage_qty is null)
    and (good_qty is null) = (cn_qty is null)
    and (good_qty is null or resolution_code is not null)
    and (unbox_note is null or good_qty is not null)
    and (good_qty is null or (good_qty >= 0 and repair_qty >= 0 and wastage_qty >= 0
                              and good_qty + repair_qty + wastage_qty = qty))
    -- Repair pieces go to exactly one department location.
    and ((coalesce(repair_qty, 0) > 0) = (repair_location_id is not null))
    -- A different product is not in the product master: nothing can be stocked.
    and (product_id is not null or good_qty is null or (good_qty = 0 and repair_qty = 0))),
  -- The CN rule (DEC-76): a free replacement never gets a credit note; a refund gets one for the
  -- executive's qty. Keys off the stable code REFUND.
  constraint ecommerce_return_items_cn_qty_rule check (
    cn_qty is null
    or cn_qty = case when resolution_code = 'REFUND' then resolution_qty else 0 end)
);
-- The same product is entered once per order, with its qty.
create unique index ecommerce_return_items_one_product
  on public.ecommerce_return_items (return_id, product_id) where product_id is not null;
create index ecommerce_return_items_product_idx on public.ecommerce_return_items (product_id);
create index ecommerce_return_items_repair_loc_idx on public.ecommerce_return_items (repair_location_id)
  where repair_location_id is not null;
comment on table public.ecommerce_return_items is
  'DEC-91: the products of an E-Commerce Return (one order id can hold several), each with its own qty, portal resolution and unboxing result. Totals are kept on ecommerce_returns and checked at commit.';

-- ---------------------------------------------------------------------------------------------
-- 2. Existing returns → one line each
-- ---------------------------------------------------------------------------------------------
insert into public.ecommerce_return_items
  (return_id, line_no, product_type_code, product_type_label, product_id, product_code_snapshot,
   product_name_snapshot, different_product_desc, qty, resolution_code, resolution_label,
   resolution_qty, good_qty, repair_qty, wastage_qty, cn_qty, repair_location_id, unbox_note,
   created_at, created_by)
select r.id, 1, r.product_type_code, r.product_type_label, r.product_id, r.product_code_snapshot,
       r.product_name_snapshot, r.different_product_desc, r.qty, r.resolution_code, r.resolution_label,
       r.resolution_qty, r.good_qty, r.repair_qty, r.wastage_qty, r.cn_qty, r.repair_location_id,
       r.unbox_note, r.created_at, r.created_by
  from public.ecommerce_returns r;

alter table public.ecommerce_repairs add column item_id uuid;
alter table public.ecommerce_store_receipts add column item_id uuid;
-- The guards only let a repair / receipt change its own step; the line reference is added once here.
alter table public.ecommerce_repairs disable trigger user;
alter table public.ecommerce_store_receipts disable trigger user;
update public.ecommerce_repairs p
   set item_id = i.id from public.ecommerce_return_items i where i.return_id = p.return_id;
update public.ecommerce_store_receipts x
   set item_id = i.id from public.ecommerce_return_items i where i.return_id = x.return_id;
alter table public.ecommerce_repairs enable trigger user;
alter table public.ecommerce_store_receipts enable trigger user;

do $$
declare
  v_returns bigint;
  v_same    bigint;
begin
  select count(*) into v_returns from public.ecommerce_returns;
  select count(*) into v_same
    from public.ecommerce_returns r
    join public.ecommerce_return_items i on i.return_id = r.id and i.line_no = 1
   where (i.product_type_code, i.product_type_label, i.product_id, i.product_code_snapshot,
          i.product_name_snapshot, i.different_product_desc, i.qty, i.resolution_code,
          i.resolution_label, i.resolution_qty, i.good_qty, i.repair_qty, i.wastage_qty, i.cn_qty,
          i.repair_location_id, i.unbox_note)
         is not distinct from
         (r.product_type_code, r.product_type_label, r.product_id, r.product_code_snapshot,
          r.product_name_snapshot, r.different_product_desc, r.qty, r.resolution_code,
          r.resolution_label, r.resolution_qty, r.good_qty, r.repair_qty, r.wastage_qty, r.cn_qty,
          r.repair_location_id, r.unbox_note);
  if v_returns <> v_same then
    raise exception 'DEC-91: % of % E-Commerce Returns were copied to a product line', v_same, v_returns;
  end if;
end
$$;

-- Repairs and store receipts belong to a product line of their own return.
alter table public.ecommerce_repairs
  alter column item_id set not null,
  drop constraint ecommerce_repairs_return_id_key,
  add constraint ecommerce_repairs_item_key unique (item_id),
  add constraint ecommerce_repairs_item_fk foreign key (item_id, return_id)
    references public.ecommerce_return_items (id, return_id) on delete restrict;
create index ecommerce_repairs_return_idx on public.ecommerce_repairs (return_id);
drop index public.ecommerce_store_receipts_one_per_source;
alter table public.ecommerce_store_receipts
  alter column item_id set not null,
  add constraint ecommerce_store_receipts_item_fk foreign key (item_id, return_id)
    references public.ecommerce_return_items (id, return_id) on delete restrict;
create unique index ecommerce_store_receipts_one_per_source
  on public.ecommerce_store_receipts (item_id, source);

-- ---------------------------------------------------------------------------------------------
-- 3. The return keeps the order and the totals
-- ---------------------------------------------------------------------------------------------
alter table public.ecommerce_returns
  drop constraint ecommerce_returns_product_shape,
  drop constraint ecommerce_returns_closed_route,
  drop constraint ecommerce_returns_resolution_shape,
  drop constraint ecommerce_returns_unboxing_shape,
  drop constraint ecommerce_returns_cn_qty_rule;
alter table public.ecommerce_returns
  drop column product_type_code,
  drop column product_type_label,
  drop column product_id,
  drop column product_code_snapshot,
  drop column product_name_snapshot,
  drop column different_product_desc,
  drop column resolution_code,
  drop column resolution_label,
  drop column resolution_qty,
  drop column repair_location_id,
  drop column unbox_note;

-- A CLOSED return without unboxing is a DEC-73 return closed by its ticket (before DEC-76).
alter table public.ecommerce_returns add constraint ecommerce_returns_closed_route check (
  status <> 'CLOSED' or unboxed_at is not null
  or (qc_routing_code = 'TICKET_RAISE' and resolved_at is null));
alter table public.ecommerce_returns add constraint ecommerce_returns_resolution_shape check (
  (resolved_at is null) = (resolved_by is null)
  and (resolution_note is null or resolved_at is not null)
  and (status not in ('PENDING_UNBOXING', 'UNBOXED') or resolved_at is not null));
alter table public.ecommerce_returns add constraint ecommerce_returns_unboxing_shape check (
  (unboxed_at is null) = (unboxed_by is null)
  and (unboxed_at is null) = (action_sheet_id is null)
  and (unboxed_at is null) = (good_qty is null)
  and (unboxed_at is null) = (repair_qty is null)
  and (unboxed_at is null) = (wastage_qty is null)
  and (unboxed_at is null) = (cn_qty is null)
  and (status <> 'UNBOXED' or unboxed_at is not null)
  and (unboxed_at is null or (status in ('UNBOXED', 'CLOSED') and resolved_at is not null))
  and (unboxed_at is null or (good_qty >= 0 and repair_qty >= 0 and wastage_qty >= 0
                              and good_qty + repair_qty + wastage_qty = qty
                              and cn_qty between 0 and qty)));
comment on column public.ecommerce_returns.qty is 'DEC-91: total pieces of the order = sum of its product lines (ecommerce_return_items.qty).';

-- ---------------------------------------------------------------------------------------------
-- 4. Settled: every product line of the return
-- ---------------------------------------------------------------------------------------------
create or replace function rms_private.ecom_return_settled(p_return_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select r.unboxed_at is not null
     and exists (select 1 from public.ecommerce_action_sheets s
                  where s.id = r.action_sheet_id and s.status = 'COMPLETED')
     and not exists (
       select 1 from public.ecommerce_return_items i
        where i.return_id = r.id
          and not (
            i.good_qty = coalesce((select sum(x.qty) from public.ecommerce_store_receipts x
                                    where x.item_id = i.id and x.source = 'UNBOXING'
                                      and x.status = 'ACKNOWLEDGED'), 0)
            and (i.repair_qty = 0
                 or exists (select 1 from public.ecommerce_repairs p
                             where p.item_id = i.id and p.status = 'RETURNED'
                               and p.qty_ok = coalesce((select sum(x.qty) from public.ecommerce_store_receipts x
                                                         where x.item_id = i.id and x.source = 'REPAIR'
                                                           and x.status = 'ACKNOWLEDGED'), 0)))))
    from public.ecommerce_returns r
   where r.id = p_return_id
$$;

-- ---------------------------------------------------------------------------------------------
-- 5. Guards
-- ---------------------------------------------------------------------------------------------

-- 5a. Product line: recorded with the gate entry, resolved once, unboxed once, never deleted.
create or replace function rms_private.ecommerce_return_items_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_actor uuid := rms_private.current_actor();
  v_ret   public.ecommerce_returns%rowtype;
  v_class text;
begin
  if tg_op = 'DELETE' then
    raise exception 'ECOM_RETURN_IMMUTABLE: a product of an E-Commerce Return is never deleted' using errcode = '42501';
  end if;
  select * into v_ret from public.ecommerce_returns r where r.id = new.return_id;

  if tg_op = 'INSERT' then
    if not coalesce(rms_private.user_holds_permission(v_actor, 'ecommerce_returns', 'create'), false) then
      raise exception 'ECOM_FORBIDDEN: recording a product needs ecommerce_returns.create' using errcode = '42501';
    end if;
    -- No edits after the gate entry (DEC-73 Q6): the lines come in the transaction of their return.
    if v_ret.status <> 'DRAFT' or v_ret.created_at <> now() then
      raise exception 'ECOM_RETURN_IMMUTABLE: the products are recorded with the gate entry' using errcode = '42501';
    end if;
    if new.resolution_code is not null or new.good_qty is not null then
      raise exception 'ECOM_INVALID_STATE: a product starts without a resolution and without an unboxing result'
        using errcode = '23514';
    end if;
    if new.product_id is not null and not exists (
         select 1 from public.products p where p.id = new.product_id and p.is_active) then
      raise exception 'ECOM_PRODUCT_INACTIVE: the product is not active in the product master' using errcode = '23514';
    end if;
    return new;
  end if;

  if (new.id, new.return_id, new.line_no, new.product_type_code, new.product_type_label, new.product_id,
      new.product_code_snapshot, new.product_name_snapshot, new.different_product_desc, new.qty,
      new.created_at, new.created_by)
     is distinct from
     (old.id, old.return_id, old.line_no, old.product_type_code, old.product_type_label, old.product_id,
      old.product_code_snapshot, old.product_name_snapshot, old.different_product_desc, old.qty,
      old.created_at, old.created_by) then
    raise exception 'ECOM_RETURN_IMMUTABLE: the gate entry of an E-Commerce Return cannot be edited' using errcode = '42501';
  end if;

  if (new.resolution_code, new.resolution_label, new.resolution_qty)
     is distinct from (old.resolution_code, old.resolution_label, old.resolution_qty) then
    if old.resolution_code is not null then
      raise exception 'ECOM_RETURN_IMMUTABLE: the portal resolution cannot be changed' using errcode = '42501';
    end if;
    if not coalesce(rms_private.user_holds_permission(v_actor, 'ecommerce_tickets', 'edit'), false) then
      raise exception 'ECOM_FORBIDDEN: only the E-Commerce Executive records the portal resolution' using errcode = '42501';
    end if;
    if v_ret.status not in ('IN_CHECKING', 'TICKET_RAISED') then
      raise exception 'ECOM_INVALID_STATE: a % return is not waiting for the portal resolution', v_ret.status
        using errcode = '23514';
    end if;
    if not rms_private.ecom_option_active('ECOM_PORTAL_RESOLUTION', new.resolution_code) then
      raise exception 'ECOM_RESOLUTION_REQUIRED: choose an active portal resolution (Free Replacement / Refund)'
        using errcode = '23514';
    end if;
  end if;

  if (new.good_qty, new.repair_qty, new.wastage_qty, new.cn_qty, new.repair_location_id, new.unbox_note)
     is distinct from
     (old.good_qty, old.repair_qty, old.wastage_qty, old.cn_qty, old.repair_location_id, old.unbox_note) then
    if old.good_qty is not null then
      raise exception 'ECOM_RETURN_IMMUTABLE: the unboxing result cannot be changed' using errcode = '42501';
    end if;
    if not coalesce(rms_private.user_holds_permission(v_actor, 'ecommerce_unboxing', 'create'), false) then
      raise exception 'ECOM_FORBIDDEN: unboxing needs ecommerce_unboxing.create' using errcode = '42501';
    end if;
    if v_ret.status <> 'PENDING_UNBOXING' then
      raise exception 'ECOM_INVALID_STATE: a % return is not waiting for unboxing', v_ret.status using errcode = '23514';
    end if;
    if new.repair_location_id is not null then
      select l.location_class into v_class from public.inventory_locations l
       where l.id = new.repair_location_id and l.is_active;
      if v_class is distinct from 'TECHNICIAN' then
        raise exception 'ECOM_REPAIR_LOCATION: repair pieces go to an active department location' using errcode = '23514';
      end if;
    end if;
  end if;
  return new;
end
$$;
revoke all on function rms_private.ecommerce_return_items_guard() from public, anon, authenticated;
create trigger ecommerce_return_items_guard
  before insert or update or delete on public.ecommerce_return_items
  for each row execute function rms_private.ecommerce_return_items_guard();

-- 5b. The order and its lines agree (at commit): totals, and all lines move together.
create or replace function rms_private.ecommerce_return_items_consistent()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_id  uuid := case when tg_table_name = 'ecommerce_returns' then new.id
                     else (to_jsonb(new) ->> 'return_id')::uuid end;
  v_ret public.ecommerce_returns%rowtype;
  v     record;
begin
  select * into v_ret from public.ecommerce_returns r where r.id = v_id;
  select count(*) as lines, coalesce(sum(i.qty), 0) as qty, count(i.resolution_code) as resolved,
         count(i.good_qty) as unboxed, sum(i.good_qty) as good, sum(i.repair_qty) as repair,
         sum(i.wastage_qty) as wastage, sum(i.cn_qty) as cn
    into v from public.ecommerce_return_items i where i.return_id = v_id;
  if v.lines = 0 or v.qty <> v_ret.qty then
    raise exception 'ECOM_ITEMS_MISMATCH: return % has qty % but its % product(s) add up to %',
      v_ret.return_no, v_ret.qty, v.lines, v.qty using errcode = '23514';
  end if;
  if v.resolved <> (case when v_ret.resolved_at is null then 0 else v.lines end) then
    raise exception 'ECOM_ITEMS_MISMATCH: every product of return % is resolved together', v_ret.return_no
      using errcode = '23514';
  end if;
  if v.unboxed <> (case when v_ret.unboxed_at is null then 0 else v.lines end)
     or (v.good, v.repair, v.wastage, v.cn)
        is distinct from (v_ret.good_qty::bigint, v_ret.repair_qty::bigint, v_ret.wastage_qty::bigint, v_ret.cn_qty::bigint) then
    raise exception 'ECOM_ITEMS_MISMATCH: the unboxing totals of return % differ from its products', v_ret.return_no
      using errcode = '23514';
  end if;
  return null;
end
$$;
revoke all on function rms_private.ecommerce_return_items_consistent() from public, anon, authenticated;
create constraint trigger ecommerce_return_items_consistent
  after insert or update on public.ecommerce_return_items
  deferrable initially deferred
  for each row execute function rms_private.ecommerce_return_items_consistent();
create constraint trigger ecommerce_returns_items_consistent
  after insert or update of status on public.ecommerce_returns
  deferrable initially deferred
  for each row execute function rms_private.ecommerce_return_items_consistent();

-- 5c. Return (full body, last defined in 20261215000100; the product rules moved to 5a, the
--     transitions now look at every product line).
create or replace function rms_private.ecommerce_returns_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_actor   uuid := rms_private.current_actor();
  v_pattern text;
  v_ticket  public.ecommerce_tickets%rowtype;
  v_sheet   public.ecommerce_action_sheets%rowtype;
  v_qty     bigint;
begin
  if tg_op = 'DELETE' then
    raise exception 'ECOM_RETURN_IMMUTABLE: an E-Commerce Return is never deleted; void it instead'
      using errcode = '42501';
  end if;

  if tg_op = 'INSERT' then
    if not coalesce(rms_private.user_holds_permission(v_actor, 'ecommerce_returns', 'create'), false) then
      raise exception 'ECOM_FORBIDDEN: recording an E-Commerce Return needs ecommerce_returns.create'
        using errcode = '42501';
    end if;
    if new.status <> 'DRAFT' or new.submitted_at is not null or new.voided_at is not null
       or new.closed_at is not null or new.resolved_at is not null or new.unboxed_at is not null then
      raise exception 'ECOM_INVALID_STATE: an E-Commerce Return starts as DRAFT' using errcode = '23514';
    end if;
    if new.entry_date > rms_private.business_today() then
      raise exception 'ECOM_ENTRY_DATE_FUTURE: the entry date cannot be later than today' using errcode = '23514';
    end if;
    if not rms_private.ecom_option_active('ECOM_PLATFORM', new.platform_code) then
      raise exception 'ECOM_PLATFORM_UNKNOWN: platform % is not an active ECOM_PLATFORM option', new.platform_code
        using errcode = '23514';
    end if;
    select s.value #>> '{}' into v_pattern from public.system_settings s
     where s.key = 'ecommerce_order_id_pattern' and jsonb_typeof(s.value) = 'string';
    if new.order_id !~ coalesce(v_pattern, '^[A-Za-z0-9-]{3,40}$') then
      raise exception 'ECOM_ORDER_ID_INVALID: order id % does not match the configured pattern', new.order_id
        using errcode = '23514';
    end if;
    return new;
  end if;

  -- UPDATE: the gate data never changes (no edits after creation, DEC-73 Q6).
  if (new.id, new.return_no, new.entry_date, new.platform_code, new.platform_label, new.order_id,
      new.qty, new.qc_routing_code, new.qc_routing_label, new.created_at, new.created_by)
     is distinct from
     (old.id, old.return_no, old.entry_date, old.platform_code, old.platform_label, old.order_id,
      old.qty, old.qc_routing_code, old.qc_routing_label, old.created_at, old.created_by) then
    raise exception 'ECOM_RETURN_IMMUTABLE: the gate entry of an E-Commerce Return cannot be edited'
      using errcode = '42501';
  end if;

  -- The executive's resolution is written once (on the way to PENDING_UNBOXING), the unboxing once
  -- (on the way to UNBOXED); neither changes afterwards.
  if old.resolved_at is not null
     and (new.resolution_note, new.resolved_at, new.resolved_by)
         is distinct from (old.resolution_note, old.resolved_at, old.resolved_by) then
    raise exception 'ECOM_RETURN_IMMUTABLE: the portal resolution cannot be changed' using errcode = '42501';
  end if;
  if old.unboxed_at is not null
     and (new.action_sheet_id, new.good_qty, new.repair_qty, new.wastage_qty, new.cn_qty,
          new.unboxed_at, new.unboxed_by)
         is distinct from
         (old.action_sheet_id, old.good_qty, old.repair_qty, old.wastage_qty, old.cn_qty,
          old.unboxed_at, old.unboxed_by) then
    raise exception 'ECOM_RETURN_IMMUTABLE: the unboxing result cannot be changed' using errcode = '42501';
  end if;

  if new.status = old.status then
    if (new.submitted_at, new.submitted_by, new.void_reason, new.voided_at, new.voided_by, new.closed_at,
        new.resolved_at, new.unboxed_at)
       is distinct from
       (old.submitted_at, old.submitted_by, old.void_reason, old.voided_at, old.voided_by, old.closed_at,
        old.resolved_at, old.unboxed_at) then
      raise exception 'ECOM_RETURN_IMMUTABLE: lifecycle stamps change only with the status' using errcode = '42501';
    end if;
    return new;
  end if;

  if old.status in ('CLOSED', 'VOIDED') then
    raise exception 'ECOM_INVALID_TRANSITION: % is final', old.status using errcode = '23514';
  end if;

  if new.status = 'VOIDED' then
    if not coalesce(rms_private.user_holds_permission(v_actor, 'ecommerce_returns', 'delete'), false) then
      raise exception 'ECOM_FORBIDDEN: voiding needs ecommerce_returns.delete (Super Admin / Management)'
        using errcode = '42501';
    end if;
    -- DEC-76: an unboxed return carries stock and sits on an action sheet.
    if old.status = 'UNBOXED' then
      raise exception 'ECOM_INVALID_STATE: an unboxed return cannot be voided' using errcode = '23514';
    end if;
    return new;
  end if;

  if old.status = 'DRAFT' then
    -- Submit: no file is still uploading (DEC-90: no package-opening video is required).
    if not coalesce(rms_private.user_holds_permission(v_actor, 'ecommerce_returns', 'create'), false) then
      raise exception 'ECOM_FORBIDDEN: submitting needs ecommerce_returns.create' using errcode = '42501';
    end if;
    if exists (select 1 from public.ecommerce_return_media m
                where m.return_id = new.id and m.status = 'PENDING_UPLOAD') then
      raise exception 'ECOM_MEDIA_PENDING: a file is still uploading; finish or remove it' using errcode = '23514';
    end if;
    -- DEC-91: at least one product, and the order's qty is the total of its products.
    select sum(i.qty) into v_qty from public.ecommerce_return_items i where i.return_id = new.id;
    if v_qty is distinct from new.qty::bigint then
      raise exception 'ECOM_ITEMS_MISMATCH: the products of the order add up to %, not %', coalesce(v_qty, 0), new.qty
        using errcode = '23514';
    end if;
    if (old.qc_routing_code = 'ISSUE_TO_CHECKING' and new.status = 'IN_CHECKING')
       or (old.qc_routing_code = 'TICKET_RAISE' and new.status = 'PENDING_TICKET') then
      return new;
    end if;
    raise exception 'ECOM_INVALID_TRANSITION: DRAFT → % does not match QC routing %', new.status, old.qc_routing_code
      using errcode = '23514';
  end if;

  select * into v_ticket from public.ecommerce_tickets t where t.return_id = new.id;

  -- DEC-76: the E-Commerce Executive finishes (portal check, or ticket closed) with the resolution.
  if new.status = 'PENDING_UNBOXING' then
    if old.status not in ('IN_CHECKING', 'TICKET_RAISED') then
      raise exception 'ECOM_INVALID_TRANSITION: % → PENDING_UNBOXING is not allowed', old.status
        using errcode = '23514';
    end if;
    if not coalesce(rms_private.user_holds_permission(v_actor, 'ecommerce_tickets', 'edit'), false) then
      raise exception 'ECOM_FORBIDDEN: only the E-Commerce Executive records the portal resolution'
        using errcode = '42501';
    end if;
    if old.status = 'TICKET_RAISED' and v_ticket.closed_at is null then
      raise exception 'ECOM_TICKET_OPEN: close the ticket with the platform response first' using errcode = '23514';
    end if;
    -- DEC-91: every product of the order has its resolution (active option: 5a).
    if exists (select 1 from public.ecommerce_return_items i
                where i.return_id = new.id and i.resolution_code is null) then
      raise exception 'ECOM_RESOLUTION_REQUIRED: record the portal resolution of every product of the order'
        using errcode = '23514';
    end if;
    if new.resolved_by is distinct from v_actor then
      raise exception 'ECOM_INVALID_STATE: the resolution is recorded by the acting user' using errcode = '23514';
    end if;
    return new;
  end if;

  -- DEC-76: unboxing puts the return on an action sheet of its platform, created in this transaction.
  if new.status = 'UNBOXED' then
    if old.status <> 'PENDING_UNBOXING' then
      raise exception 'ECOM_INVALID_TRANSITION: % → UNBOXED is not allowed', old.status using errcode = '23514';
    end if;
    if not coalesce(rms_private.user_holds_permission(v_actor, 'ecommerce_unboxing', 'create'), false) then
      raise exception 'ECOM_FORBIDDEN: unboxing needs ecommerce_unboxing.create' using errcode = '42501';
    end if;
    select * into v_sheet from public.ecommerce_action_sheets s where s.id = new.action_sheet_id;
    if v_sheet.id is null or v_sheet.status <> 'PENDING_ACCOUNTS' or v_sheet.created_at <> now() then
      raise exception 'ECOM_SHEET_INVALID: a return joins only the action sheet created by its unboxing'
        using errcode = '23514';
    end if;
    if v_sheet.platform_code <> new.platform_code then
      raise exception 'ECOM_SHEET_PLATFORM: one action sheet holds one platform (% ≠ %)', new.platform_code, v_sheet.platform_code
        using errcode = '23514';
    end if;
    -- DEC-91: every product is unboxed, and the order carries their totals (Qty Issue CN included).
    if exists (select 1 from public.ecommerce_return_items i
                where i.return_id = new.id and i.good_qty is null)
       or (select (sum(i.good_qty), sum(i.repair_qty), sum(i.wastage_qty), sum(i.cn_qty))
                  is distinct from
                  (new.good_qty::bigint, new.repair_qty::bigint, new.wastage_qty::bigint, new.cn_qty::bigint)
             from public.ecommerce_return_items i where i.return_id = new.id) then
      raise exception 'ECOM_ITEMS_MISMATCH: the unboxing totals differ from the products of the order'
        using errcode = '23514';
    end if;
    if new.unboxed_by is distinct from v_actor then
      raise exception 'ECOM_INVALID_STATE: the unboxing is recorded by the acting user' using errcode = '23514';
    end if;
    return new;
  end if;

  -- DEC-76: closed once settled.
  if new.status = 'CLOSED' then
    if old.status <> 'UNBOXED' then
      raise exception 'ECOM_INVALID_TRANSITION: % → CLOSED is not allowed', old.status using errcode = '23514';
    end if;
    if not rms_private.ecom_return_settled(new.id) then
      raise exception 'ECOM_NOT_SETTLED: the action sheet, the store receipts or the repair are still open'
        using errcode = '23514';
    end if;
    if new.closed_at is null then
      raise exception 'ECOM_INVALID_STATE: closed_at is required' using errcode = '23514';
    end if;
    return new;
  end if;

  if old.status = 'IN_CHECKING' then
    raise exception 'ECOM_INVALID_TRANSITION: IN_CHECKING → % is not allowed', new.status using errcode = '23514';
  end if;

  -- Ticket route: the return follows its ticket.
  if old.status = 'PENDING_TICKET' and new.status = 'TICKET_RAISED' and v_ticket.raised_at is not null then
    return new;
  end if;
  raise exception 'ECOM_INVALID_TRANSITION: % → % is not allowed', old.status, new.status using errcode = '23514';
end
$$;
revoke all on function rms_private.ecommerce_returns_guard() from public, anon, authenticated;
comment on function rms_private.ecommerce_returns_guard() is
  'DEC-73/76/90/91: E-Commerce Return lifecycle guard; DEC-91 checks every product line of the order.';

-- 5d. Unboxed returns carry the repair and the store receipt of every product line (at commit).
create or replace function rms_private.ecommerce_returns_unboxing_complete()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_ret  public.ecommerce_returns%rowtype;
  v_item public.ecommerce_return_items%rowtype;
begin
  select * into v_ret from public.ecommerce_returns r where r.id = new.id;
  if v_ret.status <> 'UNBOXED' then
    return null;
  end if;
  for v_item in select * from public.ecommerce_return_items i where i.return_id = v_ret.id loop
    if (v_item.repair_qty > 0) <> exists (select 1 from public.ecommerce_repairs p
                                           where p.item_id = v_item.id and p.qty_sent = v_item.repair_qty
                                             and p.location_id = v_item.repair_location_id) then
      raise exception 'ECOM_REPAIR_MISSING: return % line % must send exactly its repair pieces', v_ret.return_no, v_item.line_no
        using errcode = '23514';
    end if;
    if (v_item.good_qty > 0) <> exists (select 1 from public.ecommerce_store_receipts x
                                         where x.item_id = v_item.id and x.source = 'UNBOXING'
                                           and x.qty = v_item.good_qty) then
      raise exception 'ECOM_RECEIPT_MISSING: return % line % must issue exactly its good pieces to the store', v_ret.return_no, v_item.line_no
        using errcode = '23514';
    end if;
  end loop;
  return null;
end
$$;

-- 5e. Repair of one product line.
create or replace function rms_private.ecommerce_repairs_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_actor  uuid := rms_private.current_actor();
  v_status text;
  v_item   public.ecommerce_return_items%rowtype;
begin
  if tg_op = 'DELETE' then
    raise exception 'ECOM_RETURN_IMMUTABLE: a repair record is never deleted' using errcode = '42501';
  end if;
  if not coalesce(rms_private.user_holds_permission(v_actor, 'ecommerce_unboxing', 'create'), false) then
    raise exception 'ECOM_FORBIDDEN: repairs are recorded by the unboxing user' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' then
    select r.status into v_status from public.ecommerce_returns r where r.id = new.return_id;
    select * into v_item from public.ecommerce_return_items i where i.id = new.item_id;
    if v_status <> 'UNBOXED' or v_item.return_id is distinct from new.return_id
       or v_item.repair_qty is distinct from new.qty_sent
       or v_item.repair_location_id is distinct from new.location_id then
      raise exception 'ECOM_INVALID_STATE: a repair carries the unboxed repair pieces of its product' using errcode = '23514';
    end if;
    if new.status <> 'AT_DEPARTMENT' then
      raise exception 'ECOM_INVALID_STATE: a repair starts at the department' using errcode = '23514';
    end if;
    if not exists (select 1 from public.stock_lots l join public.stock_items s on s.id = l.stock_item_id
                    where l.id = new.lot_id and l.ecommerce_return_id = new.return_id
                      and s.product_id = v_item.product_id) then
      raise exception 'ECOM_LOT_MISMATCH: the repair lot belongs to another return or product' using errcode = '23514';
    end if;
    return new;
  end if;
  if (new.id, new.return_id, new.item_id, new.location_id, new.lot_id, new.qty_sent, new.created_at, new.created_by)
     is distinct from (old.id, old.return_id, old.item_id, old.location_id, old.lot_id, old.qty_sent, old.created_at, old.created_by) then
    raise exception 'ECOM_RETURN_IMMUTABLE: the repair header cannot be changed' using errcode = '42501';
  end if;
  if old.status = 'RETURNED' then
    raise exception 'ECOM_REPAIR_RETURNED: the repair pieces already came back' using errcode = '23514';
  end if;
  if new.returned_by is distinct from v_actor then
    raise exception 'ECOM_INVALID_STATE: recorded by the acting user' using errcode = '23514';
  end if;
  return new;
end
$$;

-- 5f. Store receipt of one product line.
create or replace function rms_private.ecommerce_store_receipts_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_actor  uuid := rms_private.current_actor();
  v_status text;
  v_item   public.ecommerce_return_items%rowtype;
  v_repair public.ecommerce_repairs%rowtype;
  v_loc    uuid;
begin
  if tg_op = 'DELETE' then
    raise exception 'ECOM_RETURN_IMMUTABLE: a store receipt is never deleted' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' then
    if not coalesce(rms_private.user_holds_permission(v_actor, 'ecommerce_unboxing', 'create'), false) then
      raise exception 'ECOM_FORBIDDEN: pieces are issued to the store by the unboxing user' using errcode = '42501';
    end if;
    select r.status into v_status from public.ecommerce_returns r where r.id = new.return_id;
    select * into v_item from public.ecommerce_return_items i where i.id = new.item_id;
    if v_status <> 'UNBOXED' or v_item.return_id is distinct from new.return_id or v_item.product_id is null then
      raise exception 'ECOM_INVALID_STATE: only unboxed pieces of our product go to the store' using errcode = '23514';
    end if;
    if new.status <> 'PENDING' then
      raise exception 'ECOM_INVALID_STATE: a store receipt starts pending' using errcode = '23514';
    end if;
    if new.store_id is distinct from rms_private.store_for_product(v_item.product_id) then
      raise exception 'ECOM_STORE_MISMATCH: pieces go to the store of the product (DEC-61 mapping)' using errcode = '23514';
    end if;
    if not exists (select 1 from public.stock_lots l join public.stock_items s on s.id = l.stock_item_id
                    where l.id = new.lot_id and l.ecommerce_return_id = new.return_id
                      and s.product_id = v_item.product_id) then
      raise exception 'ECOM_LOT_MISMATCH: the lot belongs to another return or product' using errcode = '23514';
    end if;
    if new.source = 'UNBOXING' and new.qty <> v_item.good_qty then
      raise exception 'ECOM_QTY_MISMATCH: % good pieces were unboxed', v_item.good_qty using errcode = '23514';
    end if;
    if new.source = 'REPAIR' then
      select * into v_repair from public.ecommerce_repairs p where p.item_id = new.item_id;
      if v_repair.status is distinct from 'RETURNED' or v_repair.qty_ok <> new.qty
         or v_repair.location_id <> new.from_location_id then
        raise exception 'ECOM_QTY_MISMATCH: the store receives the repaired pieces that came back' using errcode = '23514';
      end if;
    end if;
    return new;
  end if;

  if (new.id, new.return_id, new.item_id, new.source, new.store_id, new.lot_id, new.from_location_id, new.qty,
      new.created_at, new.created_by)
     is distinct from
     (old.id, old.return_id, old.item_id, old.source, old.store_id, old.lot_id, old.from_location_id, old.qty,
      old.created_at, old.created_by) then
    raise exception 'ECOM_RETURN_IMMUTABLE: a store receipt only changes its acknowledgement' using errcode = '42501';
  end if;
  if old.status = 'ACKNOWLEDGED' then
    raise exception 'ECOM_RECEIPT_ACKNOWLEDGED: already acknowledged' using errcode = '23514';
  end if;
  if not coalesce(rms_private.user_holds_permission(v_actor, 'ecommerce_store_receipts', 'create'), false)
     or not rms_private.user_acts_for_store(v_actor, new.store_id) then
    raise exception 'ECOM_FORBIDDEN: only a user of the receiving store acknowledges' using errcode = '42501';
  end if;
  select s.location_id into v_loc from public.intermediate_stores s where s.id = new.store_id;
  if not exists (select 1 from public.stock_movements m
                  where m.id = new.movement_id and m.lot_id = new.lot_id and m.qty = new.qty
                    and m.from_location_id = new.from_location_id and m.to_location_id = v_loc) then
    raise exception 'ECOM_MOVEMENT_MISMATCH: the acknowledgement needs the stock movement into the store'
      using errcode = '23514';
  end if;
  if new.acknowledged_by is distinct from v_actor then
    raise exception 'ECOM_INVALID_STATE: acknowledged by the acting user' using errcode = '23514';
  end if;
  return new;
end
$$;

-- ---------------------------------------------------------------------------------------------
-- 6. RLS, grants, audit (G-17). Business data flows through the API (rms_api) only.
-- ---------------------------------------------------------------------------------------------
alter table public.ecommerce_return_items enable row level security;
revoke all on public.ecommerce_return_items from anon, authenticated;
grant select, insert, update on public.ecommerce_return_items to rms_api;
select rms_private.attach_standard_triggers('public.ecommerce_return_items');
