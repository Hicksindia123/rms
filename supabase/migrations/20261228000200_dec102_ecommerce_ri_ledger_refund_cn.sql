-- =============================================================================================
-- DEC-102 (user request + answers 2026-12-28): E-Commerce Returns - only the E-Commerce
-- Executive's action matters; Intermediate Store RI handles every e-commerce piece with a ledger.
--
-- 1. The executive's portal resolution decides the money:
--      FREE_REPLACEMENT -> nothing further (no credit note, ever);
--      REFUND           -> E-Commerce Accounts issues ONE credit note per order, right after the
--                          resolution (it does not wait for the goods) - public.ecommerce_refund_credit_notes.
-- 2. The goods: every return the executive finished (PENDING_UNBOXING, now "Awaiting RI Receipt")
--    is received by Intermediate Store RI (setting ecommerce_ri_store_code): the pieces of our
--    products go into RI's stock location (RECEIPT through rms_move_stock) and into the
--    E-Commerce ledger (public.ecommerce_ri_movements); a "different product" is wastage at once
--    (not in the product master, nothing stocked). The return becomes UNBOXED ("At Intermediate
--    Store RI"). The unboxing split by the Replacement Executive, the action sheet and the store
--    acknowledgement (DEC-76) are retired for new returns.
-- 3. From the ledger RI sends pieces to repair (a department location), records them back (OK ->
--    RI, scrap -> wastage), issues pieces to the store (setting ecommerce_issue_location_code,
--    Main Store) or books wastage. Balances per product line never go negative.
-- 4. A return is CLOSED when all its pieces left RI (issued / wastage, none at repair) and, for a
--    refund, its credit note is issued.
-- Every rule here is enforced in the DB and in the service; configuration only names the store and
-- the locations. No guard G-01...G-23 changes.
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- 1. Configuration + labels
-- ---------------------------------------------------------------------------------------------
insert into public.system_settings (key, value, category, description, source_ref)
values
  ('ecommerce_ri_store_code', '"RI"'::jsonb, 'ecommerce',
   'DEC-102: code of the Intermediate Store that receives and manages every E-Commerce piece (ledger, repair, issue to store).',
   'DEC-102'),
  ('ecommerce_issue_location_code', '"MAIN_STORE"'::jsonb, 'ecommerce',
   'DEC-102: inventory location E-Commerce pieces go to when RI issues them to the store.',
   'DEC-102')
on conflict (key) do nothing;

update public.option_items i
   set label = v.label, rule_text = v.description
  from public.option_sets s,
       (values ('PENDING_UNBOXING', 'Awaiting Unboxing', 'Awaiting RI Receipt',
                'The E-Commerce Executive finished; waiting for Intermediate Store RI to receive the pieces'),
               ('UNBOXED', 'In Process', 'At Intermediate Store RI',
                'Received by Intermediate Store RI; pieces in its E-Commerce ledger (repair, issue to store, wastage) or the refund credit note open'))
       v(code, old_label, label, description)
 where s.code = 'ECOM_RETURN_STATUS' and i.option_set_id = s.id
   and i.code = v.code and i.label = v.old_label;

-- A location named by a setting (JSON string), active.
create or replace function rms_private.ecom_setting_location(p_key text, p_default text)
returns uuid
language sql
stable
set search_path = ''
as $$
  select l.id from public.inventory_locations l
   where l.is_active
     and l.code = coalesce((select s.value #>> '{}' from public.system_settings s
                             where s.key = p_key and jsonb_typeof(s.value) = 'string'), p_default)
$$;
revoke all on function rms_private.ecom_setting_location(text, text) from public, anon, authenticated;
grant execute on function rms_private.ecom_setting_location(text, text) to rms_api;

-- The Intermediate Store that handles E-Commerce goods (setting ecommerce_ri_store_code).
create or replace function rms_private.ecom_ri_store()
returns uuid
language sql
stable
set search_path = ''
as $$
  select st.id from public.intermediate_stores st
   where st.is_active
     and st.code = coalesce((select s.value #>> '{}' from public.system_settings s
                              where s.key = 'ecommerce_ri_store_code' and jsonb_typeof(s.value) = 'string'), 'RI')
$$;
revoke all on function rms_private.ecom_ri_store() from public, anon, authenticated;
grant execute on function rms_private.ecom_ri_store() to rms_api;

-- ---------------------------------------------------------------------------------------------
-- 2. E-Commerce ledger at RI
-- ---------------------------------------------------------------------------------------------
create table public.ecommerce_ri_movements (
  id                 uuid primary key default gen_random_uuid(),
  return_id          uuid not null references public.ecommerce_returns (id) on delete restrict,
  item_id            uuid not null,
  product_id         uuid not null references public.products (id) on delete restrict,
  kind               text not null check (kind in ('RECEIVED', 'TO_REPAIR', 'REPAIR_OK', 'REPAIR_SCRAP',
                                                   'ISSUED_TO_STORE', 'WASTAGE')),
  qty                integer not null check (qty > 0),
  location_id        uuid references public.inventory_locations (id) on delete restrict,
  lot_id             uuid not null references public.stock_lots (id) on delete restrict,
  stock_movement_id  uuid not null references public.stock_movements (id) on delete restrict,
  note               text check (note is null or (btrim(note) <> '' and length(note) <= 300)),
  created_at         timestamptz not null default clock_timestamp(),  -- ledger order within one transaction
  created_by         uuid default rms_private.current_actor() references public.profiles (id) on delete restrict,
  constraint ecommerce_ri_movements_item_fk foreign key (item_id, return_id)
    references public.ecommerce_return_items (id, return_id) on delete restrict,
  -- repair rows name their department location; the others do not
  constraint ecommerce_ri_movements_location_shape check (
    (kind in ('TO_REPAIR', 'REPAIR_OK', 'REPAIR_SCRAP')) = (location_id is not null))
);
create unique index ecommerce_ri_movements_one_receipt
  on public.ecommerce_ri_movements (item_id) where kind = 'RECEIVED';
create index ecommerce_ri_movements_item_idx on public.ecommerce_ri_movements (item_id);
create index ecommerce_ri_movements_product_idx on public.ecommerce_ri_movements (product_id);
create index ecommerce_ri_movements_return_idx on public.ecommerce_ri_movements (return_id);
comment on table public.ecommerce_ri_movements is
  'DEC-102: E-Commerce ledger of Intermediate Store RI per product line: received, to repair, back from repair (OK / scrap), issued to the store, wastage. Append-only; each row is backed by its stock movement.';

-- Balances of one product line: pieces at RI, at repair (all departments).
create or replace function rms_private.ecom_ri_balance(p_item_id uuid)
returns table (at_ri integer, at_repair integer, issued integer, wastage integer)
language sql
stable
set search_path = ''
as $$
  select coalesce(sum(case m.kind when 'RECEIVED' then m.qty when 'REPAIR_OK' then m.qty
                                  when 'TO_REPAIR' then -m.qty when 'ISSUED_TO_STORE' then -m.qty
                                  when 'WASTAGE' then -m.qty else 0 end), 0)::integer,
         coalesce(sum(case m.kind when 'TO_REPAIR' then m.qty when 'REPAIR_OK' then -m.qty
                                  when 'REPAIR_SCRAP' then -m.qty else 0 end), 0)::integer,
         coalesce(sum(m.qty) filter (where m.kind = 'ISSUED_TO_STORE'), 0)::integer,
         coalesce(sum(m.qty) filter (where m.kind in ('WASTAGE', 'REPAIR_SCRAP')), 0)::integer
    from public.ecommerce_ri_movements m
   where m.item_id = p_item_id
$$;
revoke all on function rms_private.ecom_ri_balance(uuid) from public, anon, authenticated;
grant execute on function rms_private.ecom_ri_balance(uuid) to rms_api;

create or replace function rms_private.ecommerce_ri_movements_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_actor    uuid := rms_private.current_actor();
  v_store    uuid := rms_private.ecom_ri_store();
  v_ri_loc   uuid;
  v_status   text;
  v_item     public.ecommerce_return_items%rowtype;
  v_bal      record;
  v_at_loc   integer;
  v_from     uuid;
  v_to       uuid;
  v_class    text;
begin
  if tg_op <> 'INSERT' then
    raise exception 'ECOM_RETURN_IMMUTABLE: the E-Commerce ledger is append-only' using errcode = '42501';
  end if;
  if not coalesce(rms_private.user_holds_permission(v_actor, 'ecommerce_ri', 'create'), false) then
    raise exception 'ECOM_FORBIDDEN: the E-Commerce ledger is kept by Intermediate Store RI (ecommerce_ri.create)'
      using errcode = '42501';
  end if;
  if v_store is null then
    raise exception 'ECOM_RI_STORE_MISSING: setting ecommerce_ri_store_code names no active Intermediate Store'
      using errcode = '23514';
  end if;
  if not rms_private.user_acts_for_store(v_actor, v_store) then
    raise exception 'ECOM_FORBIDDEN: only a user of the E-Commerce store (RI) keeps its ledger' using errcode = '42501';
  end if;
  select st.location_id into v_ri_loc from public.intermediate_stores st where st.id = v_store;
  select r.status into v_status from public.ecommerce_returns r where r.id = new.return_id;
  select * into v_item from public.ecommerce_return_items i where i.id = new.item_id;
  if v_status is distinct from 'UNBOXED' then
    raise exception 'ECOM_INVALID_STATE: only a return received by RI has ledger entries (it is %)', v_status
      using errcode = '23514';
  end if;
  if v_item.product_id is null or v_item.product_id <> new.product_id then
    raise exception 'ECOM_INVALID_STATE: ledger rows carry our product of the line' using errcode = '23514';
  end if;
  if not exists (select 1 from public.stock_lots l join public.stock_items s on s.id = l.stock_item_id
                  where l.id = new.lot_id and l.ecommerce_return_id = new.return_id
                    and s.product_id = v_item.product_id) then
    raise exception 'ECOM_LOT_MISMATCH: the lot belongs to another return or product' using errcode = '23514';
  end if;
  select * into v_bal from rms_private.ecom_ri_balance(new.item_id);

  if new.kind = 'RECEIVED' then
    if new.qty is distinct from v_item.good_qty then
      raise exception 'ECOM_QTY_MISMATCH: RI receives the % piece(s) of the line', v_item.good_qty using errcode = '23514';
    end if;
    v_from := null; v_to := v_ri_loc;
  else
    if not exists (select 1 from public.ecommerce_ri_movements m where m.item_id = new.item_id and m.kind = 'RECEIVED') then
      raise exception 'ECOM_INVALID_STATE: receive the pieces before moving them' using errcode = '23514';
    end if;
    if new.kind in ('TO_REPAIR', 'ISSUED_TO_STORE', 'WASTAGE') and new.qty > v_bal.at_ri then
      raise exception 'ECOM_RI_BALANCE: only % piece(s) of this line are at RI', v_bal.at_ri using errcode = '23514';
    end if;
    if new.kind in ('REPAIR_OK', 'REPAIR_SCRAP') then
      select coalesce(sum(case m.kind when 'TO_REPAIR' then m.qty else -m.qty end), 0)::integer into v_at_loc
        from public.ecommerce_ri_movements m
       where m.item_id = new.item_id and m.location_id = new.location_id
         and m.kind in ('TO_REPAIR', 'REPAIR_OK', 'REPAIR_SCRAP');
      if new.qty > v_at_loc then
        raise exception 'ECOM_RI_BALANCE: only % piece(s) of this line are at that repair department', v_at_loc
          using errcode = '23514';
      end if;
    end if;
    if new.kind = 'TO_REPAIR' then
      select l.location_class into v_class from public.inventory_locations l
       where l.id = new.location_id and l.is_active;
      if v_class is distinct from 'TECHNICIAN' then
        raise exception 'ECOM_REPAIR_LOCATION: repair pieces go to an active department location' using errcode = '23514';
      end if;
    end if;
    case new.kind
      when 'TO_REPAIR' then v_from := v_ri_loc; v_to := new.location_id;
      when 'REPAIR_OK' then v_from := new.location_id; v_to := v_ri_loc;
      when 'REPAIR_SCRAP' then v_from := new.location_id;
        v_to := rms_private.ecom_setting_location('ecommerce_wastage_location_code', 'REJECTED_HOLD');
      when 'ISSUED_TO_STORE' then v_from := v_ri_loc;
        v_to := rms_private.ecom_setting_location('ecommerce_issue_location_code', 'MAIN_STORE');
      else v_from := v_ri_loc;
        v_to := rms_private.ecom_setting_location('ecommerce_wastage_location_code', 'REJECTED_HOLD');
    end case;
  end if;
  if not exists (select 1 from public.stock_movements m
                  where m.id = new.stock_movement_id and m.lot_id = new.lot_id and m.qty = new.qty
                    and m.from_location_id is not distinct from v_from and m.to_location_id = v_to) then
    raise exception 'ECOM_MOVEMENT_MISMATCH: a % entry needs its stock movement (lot, qty, locations)', new.kind
      using errcode = '23514';
  end if;
  return new;
end
$$;
revoke all on function rms_private.ecommerce_ri_movements_guard() from public, anon, authenticated;
create trigger ecommerce_ri_movements_guard
  before insert or update or delete on public.ecommerce_ri_movements
  for each row execute function rms_private.ecommerce_ri_movements_guard();

-- ---------------------------------------------------------------------------------------------
-- 3. Refund credit note: one per order
-- ---------------------------------------------------------------------------------------------
create table public.ecommerce_refund_credit_notes (
  id          uuid primary key default gen_random_uuid(),
  return_id   uuid not null unique references public.ecommerce_returns (id) on delete restrict,
  cn_qty      integer not null check (cn_qty > 0),
  cn_no       text not null check (btrim(cn_no) <> '' and length(cn_no) <= 60),
  cn_date     date not null,
  cn_value    numeric(14, 2) not null check (cn_value > 0),
  remarks     text check (remarks is null or (btrim(remarks) <> '' and length(remarks) <= 500)),
  created_at  timestamptz not null default now(),
  created_by  uuid default rms_private.current_actor() references public.profiles (id) on delete restrict
);
create unique index ecommerce_refund_credit_notes_cn_no
  on public.ecommerce_refund_credit_notes (lower(btrim(cn_no)));
comment on table public.ecommerce_refund_credit_notes is
  'DEC-102: the credit note E-Commerce Accounts issues for a refunded order (qty = the executive''s refund qty). A free replacement never has one.';

create or replace function rms_private.ecom_refund_qty(p_return_id uuid)
returns integer
language sql
stable
set search_path = ''
as $$
  select coalesce(sum(i.resolution_qty) filter (where i.resolution_code = 'REFUND'), 0)::integer
    from public.ecommerce_return_items i where i.return_id = p_return_id
$$;
revoke all on function rms_private.ecom_refund_qty(uuid) from public, anon, authenticated;
grant execute on function rms_private.ecom_refund_qty(uuid) to rms_api;

create or replace function rms_private.ecommerce_refund_credit_notes_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_actor  uuid := rms_private.current_actor();
  v_status text;
begin
  if tg_op <> 'INSERT' then
    raise exception 'ECOM_RETURN_IMMUTABLE: a refund credit note is never changed or deleted' using errcode = '42501';
  end if;
  if not coalesce(rms_private.user_holds_permission(v_actor, 'ecommerce_accounts', 'edit'), false) then
    raise exception 'ECOM_FORBIDDEN: refund credit notes are issued by E-Commerce Accounts (ecommerce_accounts.edit)'
      using errcode = '42501';
  end if;
  select r.status into v_status from public.ecommerce_returns r where r.id = new.return_id;
  if v_status not in ('PENDING_UNBOXING', 'UNBOXED') then
    raise exception 'ECOM_INVALID_STATE: a % return gets no credit note (the executive''s refund comes first)', v_status
      using errcode = '23514';
  end if;
  if new.cn_qty <> rms_private.ecom_refund_qty(new.return_id) then
    raise exception 'ECOM_CN_NOT_NEEDED: the credit note is for the executive''s refund qty (%); a free replacement gets none',
      rms_private.ecom_refund_qty(new.return_id) using errcode = '23514';
  end if;
  if new.cn_date > rms_private.business_today() then
    raise exception 'ECOM_CN_DATE_FUTURE: the credit note date cannot be later than today' using errcode = '23514';
  end if;
  return new;
end
$$;
revoke all on function rms_private.ecommerce_refund_credit_notes_guard() from public, anon, authenticated;
create trigger ecommerce_refund_credit_notes_guard
  before insert or update or delete on public.ecommerce_refund_credit_notes
  for each row execute function rms_private.ecommerce_refund_credit_notes_guard();

alter table public.ecommerce_ri_movements enable row level security;
alter table public.ecommerce_refund_credit_notes enable row level security;
revoke all on public.ecommerce_ri_movements, public.ecommerce_refund_credit_notes from anon, authenticated;
grant select, insert on public.ecommerce_ri_movements, public.ecommerce_refund_credit_notes to rms_api;
select rms_private.attach_standard_triggers('public.ecommerce_ri_movements');
select rms_private.attach_standard_triggers('public.ecommerce_refund_credit_notes');

-- ---------------------------------------------------------------------------------------------
-- 4. Retired DEC-76 steps: no new action sheets, store receipts or unboxing repairs
-- ---------------------------------------------------------------------------------------------
create or replace function rms_private.ecommerce_dec76_step_retired()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'ECOM_STEP_RETIRED: % is retired (DEC-102: Intermediate Store RI receives the goods; refunds get a credit note per order)',
    tg_table_name using errcode = '23514';
end
$$;
revoke all on function rms_private.ecommerce_dec76_step_retired() from public, anon, authenticated;
create trigger ecommerce_action_sheets_aa_retired before insert on public.ecommerce_action_sheets
  for each row execute function rms_private.ecommerce_dec76_step_retired();
create trigger ecommerce_store_receipts_aa_retired before insert on public.ecommerce_store_receipts
  for each row execute function rms_private.ecommerce_dec76_step_retired();
create trigger ecommerce_repairs_aa_retired before insert on public.ecommerce_repairs
  for each row execute function rms_private.ecommerce_dec76_step_retired();

-- ---------------------------------------------------------------------------------------------
-- 5. Return lifecycle: RI receipt replaces the unboxing (fix forward of DEC-76 / DEC-91)
-- ---------------------------------------------------------------------------------------------
alter table public.ecommerce_returns drop constraint ecommerce_returns_unboxing_shape;
alter table public.ecommerce_returns add constraint ecommerce_returns_unboxing_shape check (
  (unboxed_at is null) = (unboxed_by is null)
  and (action_sheet_id is null or unboxed_at is not null)       -- DEC-102: no sheet for new returns
  and (unboxed_at is null) = (good_qty is null)
  and (unboxed_at is null) = (repair_qty is null)
  and (unboxed_at is null) = (wastage_qty is null)
  and (unboxed_at is null) = (cn_qty is null)
  and (status <> 'UNBOXED' or unboxed_at is not null)
  and (unboxed_at is null or (status in ('UNBOXED', 'CLOSED') and resolved_at is not null))
  and (unboxed_at is null or (good_qty >= 0 and repair_qty >= 0 and wastage_qty >= 0
                              and good_qty + repair_qty + wastage_qty = qty
                              and cn_qty between 0 and qty)));

-- Settled: legacy (DEC-76 sheet) returns as before; DEC-102 returns when RI holds none of their
-- pieces (none at repair) and a refund has its credit note.
create or replace function rms_private.ecom_return_settled(p_return_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select r.unboxed_at is not null
     and case when r.action_sheet_id is not null then
       exists (select 1 from public.ecommerce_action_sheets s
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
     else
       not exists (
         select 1 from public.ecommerce_return_items i
           cross join lateral rms_private.ecom_ri_balance(i.id) b
          where i.return_id = r.id and coalesce(i.good_qty, 0) > 0
            and (b.at_ri > 0 or b.at_repair > 0
                 or not exists (select 1 from public.ecommerce_ri_movements m
                                 where m.item_id = i.id and m.kind = 'RECEIVED')))
       and (rms_private.ecom_refund_qty(r.id) = 0
            or exists (select 1 from public.ecommerce_refund_credit_notes c where c.return_id = r.id))
     end
    from public.ecommerce_returns r
   where r.id = p_return_id
$$;

-- Product line guard (DEC-91 body; the receipt result is written by RI, ecommerce_ri.create).
create or replace function rms_private.ecommerce_return_items_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_actor uuid := rms_private.current_actor();
  v_ret   public.ecommerce_returns%rowtype;
begin
  if tg_op = 'DELETE' then
    raise exception 'ECOM_RETURN_IMMUTABLE: a product of an E-Commerce Return is never deleted' using errcode = '42501';
  end if;
  select * into v_ret from public.ecommerce_returns r where r.id = new.return_id;

  if tg_op = 'INSERT' then
    if not coalesce(rms_private.user_holds_permission(v_actor, 'ecommerce_returns', 'create'), false) then
      raise exception 'ECOM_FORBIDDEN: recording a product needs ecommerce_returns.create' using errcode = '42501';
    end if;
    if v_ret.status <> 'DRAFT' or v_ret.created_at <> now() then
      raise exception 'ECOM_RETURN_IMMUTABLE: the products are recorded with the gate entry' using errcode = '42501';
    end if;
    if new.resolution_code is not null or new.good_qty is not null then
      raise exception 'ECOM_INVALID_STATE: a product starts without a resolution and without a receipt result'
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
      raise exception 'ECOM_RETURN_IMMUTABLE: the receipt result cannot be changed' using errcode = '42501';
    end if;
    if not coalesce(rms_private.user_holds_permission(v_actor, 'ecommerce_ri', 'create'), false) then
      raise exception 'ECOM_FORBIDDEN: E-Commerce goods are received by Intermediate Store RI (ecommerce_ri.create)'
        using errcode = '42501';
    end if;
    if v_ret.status <> 'PENDING_UNBOXING' then
      raise exception 'ECOM_INVALID_STATE: a % return is not waiting for the RI receipt', v_ret.status using errcode = '23514';
    end if;
    -- DEC-102: RI receives every piece of our product (repair comes later from the ledger); a
    -- different product is wastage at once.
    if new.repair_qty <> 0 or new.repair_location_id is not null
       or (new.product_id is not null and (new.good_qty <> new.qty or new.wastage_qty <> 0))
       or (new.product_id is null and (new.good_qty <> 0 or new.wastage_qty <> new.qty)) then
      raise exception 'ECOM_RI_RECEIPT_SHAPE: RI receives all % piece(s) of our product; a different product is wastage', new.qty
        using errcode = '23514';
    end if;
  end if;
  return new;
end
$$;

-- Return guard (DEC-91 body; UNBOXED = received by RI, without an action sheet).
create or replace function rms_private.ecommerce_returns_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_actor   uuid := rms_private.current_actor();
  v_pattern text;
  v_ticket  public.ecommerce_tickets%rowtype;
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

  if (new.id, new.return_no, new.entry_date, new.platform_code, new.platform_label, new.order_id,
      new.qty, new.qc_routing_code, new.qc_routing_label, new.created_at, new.created_by)
     is distinct from
     (old.id, old.return_no, old.entry_date, old.platform_code, old.platform_label, old.order_id,
      old.qty, old.qc_routing_code, old.qc_routing_label, old.created_at, old.created_by) then
    raise exception 'ECOM_RETURN_IMMUTABLE: the gate entry of an E-Commerce Return cannot be edited'
      using errcode = '42501';
  end if;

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
    raise exception 'ECOM_RETURN_IMMUTABLE: the receipt result cannot be changed' using errcode = '42501';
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
    if old.status = 'UNBOXED' then
      raise exception 'ECOM_INVALID_STATE: a return received by RI carries stock and cannot be voided' using errcode = '23514';
    end if;
    if exists (select 1 from public.ecommerce_refund_credit_notes c where c.return_id = new.id) then
      raise exception 'ECOM_INVALID_STATE: a return with a refund credit note cannot be voided' using errcode = '23514';
    end if;
    return new;
  end if;

  if old.status = 'DRAFT' then
    if not coalesce(rms_private.user_holds_permission(v_actor, 'ecommerce_returns', 'create'), false) then
      raise exception 'ECOM_FORBIDDEN: submitting needs ecommerce_returns.create' using errcode = '42501';
    end if;
    if exists (select 1 from public.ecommerce_return_media m
                where m.return_id = new.id and m.status = 'PENDING_UPLOAD') then
      raise exception 'ECOM_MEDIA_PENDING: a file is still uploading; finish or remove it' using errcode = '23514';
    end if;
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

  -- DEC-102: Intermediate Store RI receives the pieces (no action sheet).
  if new.status = 'UNBOXED' then
    if old.status <> 'PENDING_UNBOXING' then
      raise exception 'ECOM_INVALID_TRANSITION: % → UNBOXED is not allowed', old.status using errcode = '23514';
    end if;
    if not coalesce(rms_private.user_holds_permission(v_actor, 'ecommerce_ri', 'create'), false)
       or rms_private.ecom_ri_store() is null
       or not rms_private.user_acts_for_store(v_actor, rms_private.ecom_ri_store()) then
      raise exception 'ECOM_FORBIDDEN: E-Commerce goods are received by a user of Intermediate Store RI'
        using errcode = '42501';
    end if;
    if new.action_sheet_id is not null then
      raise exception 'ECOM_STEP_RETIRED: action sheets are retired (DEC-102)' using errcode = '23514';
    end if;
    if exists (select 1 from public.ecommerce_return_items i
                where i.return_id = new.id and i.good_qty is null)
       or (select (sum(i.good_qty), sum(i.repair_qty), sum(i.wastage_qty), sum(i.cn_qty))
                  is distinct from
                  (new.good_qty::bigint, new.repair_qty::bigint, new.wastage_qty::bigint, new.cn_qty::bigint)
             from public.ecommerce_return_items i where i.return_id = new.id) then
      raise exception 'ECOM_ITEMS_MISMATCH: the receipt totals differ from the products of the order'
        using errcode = '23514';
    end if;
    if new.unboxed_by is distinct from v_actor then
      raise exception 'ECOM_INVALID_STATE: the receipt is recorded by the acting user' using errcode = '23514';
    end if;
    return new;
  end if;

  if new.status = 'CLOSED' then
    if old.status <> 'UNBOXED' then
      raise exception 'ECOM_INVALID_TRANSITION: % → CLOSED is not allowed', old.status using errcode = '23514';
    end if;
    if not rms_private.ecom_return_settled(new.id) then
      raise exception 'ECOM_NOT_SETTLED: pieces are still at RI / repair, or the refund credit note is open'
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

  if old.status = 'PENDING_TICKET' and new.status = 'TICKET_RAISED' and v_ticket.raised_at is not null then
    return new;
  end if;
  raise exception 'ECOM_INVALID_TRANSITION: % → % is not allowed', old.status, new.status using errcode = '23514';
end
$$;
comment on function rms_private.ecommerce_returns_guard() is
  'DEC-73/76/90/91/102: E-Commerce Return lifecycle guard; DEC-102 UNBOXED = received by Intermediate Store RI.';

-- Received returns carry the ledger receipt of every piece of our products (at commit).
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
    if v_ret.action_sheet_id is not null then
      -- legacy DEC-76 return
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
    elsif (v_item.good_qty > 0) <> exists (select 1 from public.ecommerce_ri_movements m
                                            where m.item_id = v_item.id and m.kind = 'RECEIVED'
                                              and m.qty = v_item.good_qty) then
      raise exception 'ECOM_RECEIPT_MISSING: return % line % must enter its % piece(s) into the RI ledger',
        v_ret.return_no, v_item.line_no, v_item.good_qty using errcode = '23514';
    end if;
  end loop;
  return null;
end
$$;

-- ---------------------------------------------------------------------------------------------
-- 6. Permissions + menus
-- ---------------------------------------------------------------------------------------------
insert into public.permissions (module_code, action, description)
values ('ecommerce_ri', 'view',
        'E-Commerce goods at Intermediate Store RI: receipts waiting and the E-Commerce ledger (DEC-102)'),
       ('ecommerce_ri', 'create',
        'E-Commerce goods at Intermediate Store RI: receive returns, send to repair / record back, issue to store, wastage (DEC-102)')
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
  'department-work', 'mercury-ledger', 'offline-ledgers', 'ac-action-sheet', 'invoice-finder',
  'ecom-ri-receipts', 'ecom-ri-ledger', 'ecom-refund-cns'));

alter table public.journey_steps drop constraint if exists journey_steps_queue_code_check;
alter table public.journey_steps add constraint journey_steps_queue_code_check check (
  queue_code is null or queue_code in (
    'CARTON_OPENING', 'COUNTING', 'CATEGORISATION', 'INSPECTION', 'RM_REVIEW', 'STORE_ACCEPT',
    'DEPT_ROUTING', 'DEPT_ISSUE', 'DEPT_RECEIVING', 'FINAL_ACTIONS', 'ACCOUNTS_DOCS',
    'ACCOUNTS_ENTRY', 'DISPATCH_SLIP', 'PARTY_EMAIL', 'PENDING_TRANSFER_SLIP', 'EDIT_REQUESTS',
    'STORE_ACK', 'STORE_ROUTING', 'STORE_RECEIVING', 'STORE_ANALYSIS', 'MANAGEMENT_APPROVAL',
    'ECOM_PORTAL_CHECK', 'ECOM_UNBOXING', 'ECOM_STORE_RECEIPTS', 'ECOM_ACTION_SHEETS',
    'ECOM_RI_RECEIPT', 'ECOM_REFUND_CN'));

insert into public.journey_steps
  (code, label, hint, kind, screen_key, item_screen_key, queue_code, feature_code,
   perm_module, perm_action, sort_order, source_ref)
values
  ('ECOM_RI_RECEIPT', 'E-Commerce Receipt',
   'Returns the E-Commerce Executive finished: receive the pieces into the E-Commerce ledger',
   'STEP', 'ecom-ri-receipts', 'ecom-return', 'ECOM_RI_RECEIPT', null, 'ecommerce_ri', 'view', 15, 'DEC-102'),
  ('ECOM_RI_LEDGER', 'E-Commerce Ledger',
   'E-Commerce pieces at Intermediate Store RI per item: send to repair, issue to store, wastage',
   'TOOL', 'ecom-ri-ledger', null, null, null, 'ecommerce_ri', 'view', 16, 'DEC-102'),
  ('ECOM_REFUND_CN', 'E-Commerce Refund CN',
   'Orders the E-Commerce Executive marked Refund: issue the credit note (one per order)',
   'STEP', 'ecom-refund-cns', 'ecom-return', 'ECOM_REFUND_CN', null, 'ecommerce_accounts', 'view', 17, 'DEC-102')
on conflict (code) do nothing;

create or replace function rms_private.apply_ecommerce_ri_dec102()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.role_permissions (role_id, permission_id, scope)
  select r.id, p.id, 'all'
    from public.roles r
    join public.permissions p on p.module_code = 'ecommerce_ri'
   where r.code in ('SUPER_ADMIN', 'ISTORE_RI')
  on conflict (role_id, permission_id) do nothing;
  insert into public.role_permissions (role_id, permission_id, scope)
  select r.id, p.id, 'all'
    from public.roles r
    join public.permissions p on p.module_code = 'ecommerce_ri' and p.action = 'view'
   where r.code in ('MANAGEMENT', 'MANAGEMENT_VIEWER')
  on conflict (role_id, permission_id) do nothing;
  -- RI opens the returns it receives.
  insert into public.role_permissions (role_id, permission_id, scope)
  select r.id, p.id, 'all'
    from public.roles r
    join public.permissions p on p.module_code = 'ecommerce_returns' and p.action = 'view'
   where r.code = 'ISTORE_RI'
  on conflict (role_id, permission_id) do nothing;

  -- Menus: RI gets the receipt + ledger; Accounts / Management the refund CNs.
  insert into public.role_journey_steps (role_id, journey_step_id, sort_order)
  select r.id, s.id, v.sort_order
    from (values ('ISTORE_RI', 'ECOM_RI_RECEIPT', 45),       -- after the store steps
                 ('ISTORE_RI', 'ECOM_RI_LEDGER', 73),
                 ('ISTORE_RI', 'ECOM_RETURNS', 98),
                 ('MANAGEMENT', 'ECOM_REFUND_CN', 17), ('MANAGEMENT', 'ECOM_RI_LEDGER', 16),
                 ('MANAGEMENT_VIEWER', 'ECOM_REFUND_CN', 17), ('MANAGEMENT_VIEWER', 'ECOM_RI_LEDGER', 16),
                 ('ECOM_ACCOUNTS', 'ECOM_REFUND_CN', 17)) v(role_code, step_code, sort_order)
    join public.roles r on r.code = v.role_code
    join public.journey_steps s on s.code = v.step_code
  on conflict (role_id, journey_step_id) do nothing;
  -- Retired DEC-76 steps (hidden, not deleted).
  delete from public.role_journey_steps rj
   using public.journey_steps s
   where s.id = rj.journey_step_id and s.code in ('ECOM_UNBOXING', 'ECOM_STORE_RECEIPTS', 'ECOM_ACTION_SHEETS');
  update public.journey_steps set is_active = false
   where code in ('ECOM_UNBOXING', 'ECOM_STORE_RECEIPTS', 'ECOM_ACTION_SHEETS') and is_active;
  -- The unboxing / store acknowledgement are no longer anyone's work.
  delete from public.role_permissions rp
   using public.permissions p, public.roles r
   where p.id = rp.permission_id and r.id = rp.role_id
     and r.code <> 'SUPER_ADMIN'
     and ((p.module_code = 'ecommerce_unboxing' and p.action = 'create')
          or (p.module_code = 'ecommerce_store_receipts' and p.action = 'create'));
  return true;
end
$$;
revoke all on function rms_private.apply_ecommerce_ri_dec102() from public, anon, authenticated;

select rms_private.apply_ecommerce_ri_dec102();
