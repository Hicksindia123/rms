-- =============================================================================================
-- DEC-109 (user request 2026-12-30): E-Commerce goods move DATE-WISE, one whole date at a time.
--
--   Gate User records the returns of a date (Amazon + Flipkart)
--   ISSUED             E-Commerce Executive issues the date to the Technician (handover slip)
--   AT_TECHNICIAN      Technician received the goods (qty per item)
--   CATEGORISED        Technician split every item: Good / Ok, Damaged / Wastage, Send To Vendor
--   ISSUED_TO_STORE    Intermediate Store RI took the goods over and issued the good ones
--   STORE_RECEIVED     Store user acknowledged the qty per item (Main Store)
--   ADJUSTED           E-Commerce Accounts compared it with the Credit Notes of the date:
--                      more than the CN qty -> added at 0 value; less -> removed from the inventory
--
-- * One handover per date (unique), every return of the date on it, nothing joins it later.
-- * The Refund / Free Replacement answer (money) and the goods run side by side; Accounts can only
--   adjust a date when every return of it is answered and every refund has its Credit Note.
-- * Stock moves only through rms_private.rms_move_stock; every step checks its movements here.
-- * Supersedes the DEC-102 receipt of single returns and its ledger (tables kept, menus hidden).
-- * The adjustment is a record for the accounts books: the RMS stock already holds the pieces the
--   store counted, and a Credit Note never moved RMS stock. So it moves no stock.
-- No guard G-01...G-23 changes.
-- =============================================================================================

-- 1. Numbering, labels, settings ---------------------------------------------------------------
insert into public.number_series (code, name, prefix, pattern, reset_policy, fy_start_month, fy_format)
values ('ECOM_HANDOVER', 'E-Commerce Goods Handover', 'EGH', '{PREFIX}/{FY}/{SEQ:4}', 'YEARLY_FY', 4, 'LONG')
on conflict (code) do nothing;

insert into public.option_sets (code, name, description, control_type, source_kind, master_ref_type, source_ref, is_system)
values
  ('ECOM_HANDOVER_STATUS', 'E-Commerce Goods Status', 'E-Commerce goods of one date - where they stand (the codes are the lifecycle).', 'dropdown', 'STATIC', null, 'DEC-109', true),
  ('ECOM_GOODS_RESULT', 'E-Commerce Goods Result', 'E-Commerce goods - what the Technician decides per item.', 'radio', 'STATIC', null, 'DEC-109', true)
on conflict (code) do nothing;
insert into public.option_items (option_set_id, code, label, allowed_status, rule_text, next_action_text,
                                 remarks, system_behavior, required_fields, sort_order, source_ref)
select os.id, v.code, v.label, 'YES', v.rule_text, null, null, null, '[]'::jsonb, v.sort_order, 'DEC-109'
  from (values
    ('ECOM_HANDOVER_STATUS', 'AT_GATE', 'To be issued to Technician', 'Recorded by the Gate User; the E-Commerce Executive issues the date', 10),
    ('ECOM_HANDOVER_STATUS', 'ISSUED', 'Issued to Technician', 'Waiting for the Technician to receive the goods', 20),
    ('ECOM_HANDOVER_STATUS', 'AT_TECHNICIAN', 'With Technician', 'The Technician splits every item', 30),
    ('ECOM_HANDOVER_STATUS', 'CATEGORISED', 'Checked, to Intermediate Store RI', 'Waiting for Intermediate Store RI to issue the good pieces', 40),
    ('ECOM_HANDOVER_STATUS', 'ISSUED_TO_STORE', 'Issued to Store', 'Waiting for the Store user to receive the goods', 50),
    ('ECOM_HANDOVER_STATUS', 'STORE_RECEIVED', 'In Store, Accounts to adjust', 'Waiting for the comparison with the Credit Notes of the date', 60),
    ('ECOM_HANDOVER_STATUS', 'ADJUSTED', 'Completed', 'Received in the store and adjusted by Accounts', 70),
    ('ECOM_GOODS_RESULT', 'GOOD', 'Good / Ok', 'Issued to the store', 10),
    ('ECOM_GOODS_RESULT', 'DAMAGED', 'Damaged / Wastage', 'Kept in the wastage location', 20),
    ('ECOM_GOODS_RESULT', 'VENDOR', 'Send To Vendor', 'Kept for the vendor', 30)
  ) v(set_code, code, label, rule_text, sort_order)
  join public.option_sets os on os.code = v.set_code
on conflict (option_set_id, code) do nothing;
update public.option_items i
   set label = 'Decision Recorded', rule_text = 'Refund / Free Replacement recorded; closes when the goods of its date are completed'
  from public.option_sets s
 where s.code = 'ECOM_RETURN_STATUS' and i.option_set_id = s.id
   and i.code = 'PENDING_UNBOXING' and i.label = 'Awaiting RI Receipt';

insert into public.system_settings (key, value, category, description, source_ref) values
  ('ecommerce_technician_location_code', '"DEPT_TECHNICIAN_REPAIR"'::jsonb, 'ecommerce',
   'Inventory location of E-Commerce goods while the Technician checks them.', 'DEC-109'),
  ('ecommerce_vendor_location_code', '"DEPT_SEND_TO_VENDOR"'::jsonb, 'ecommerce',
   'Inventory location of E-Commerce goods the Technician marked Send To Vendor.', 'DEC-109')
on conflict (key) do nothing;

-- 2. Tables ------------------------------------------------------------------------------------
create or replace function rms_private.ecom_handover_rank(p_status text)
returns integer language sql immutable set search_path = ''
as $$ select array_position(array['ISSUED','AT_TECHNICIAN','CATEGORISED','ISSUED_TO_STORE','STORE_RECEIVED','ADJUSTED'], p_status) $$;
-- Issue of a date and gate entries for the same date wait for each other.
create or replace function rms_private.ecom_lock_date(p_date date)
returns void language sql set search_path = ''
as $$ select pg_catalog.pg_advisory_xact_lock(109, (p_date - date '2000-01-01')) $$;
revoke all on function rms_private.ecom_handover_rank(text), rms_private.ecom_lock_date(date) from public, anon, authenticated;
grant execute on function rms_private.ecom_handover_rank(text), rms_private.ecom_lock_date(date) to rms_api;

create table public.ecommerce_handovers (
  id                 uuid primary key default gen_random_uuid(),
  handover_no        text not null unique check (btrim(handover_no) <> ''),
  entry_date         date not null unique,                    -- one date, one handover, never split
  status             text not null default 'ISSUED'
                     check (rms_private.ecom_handover_rank(status) is not null),
  orders             integer not null check (orders > 0),
  qty                integer not null check (qty > 0),
  issued_at          timestamptz not null default now(),
  issued_by          uuid not null references public.profiles (id) on delete restrict,
  received_at        timestamptz,
  received_by        uuid references public.profiles (id) on delete restrict,
  categorised_at     timestamptz,
  categorised_by     uuid references public.profiles (id) on delete restrict,
  store_issued_at    timestamptz,
  store_issued_by    uuid references public.profiles (id) on delete restrict,
  store_received_at  timestamptz,
  store_received_by  uuid references public.profiles (id) on delete restrict,
  adjusted_at        timestamptz,
  adjusted_by        uuid references public.profiles (id) on delete restrict,
  adjust_note        text check (adjust_note is null or (btrim(adjust_note) <> '' and length(adjust_note) <= 300)),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint ecommerce_handovers_stamps check (
        (received_at is not null)       = (rms_private.ecom_handover_rank(status) >= 2)
    and (categorised_at is not null)    = (rms_private.ecom_handover_rank(status) >= 3)
    and (store_issued_at is not null)   = (rms_private.ecom_handover_rank(status) >= 4)
    and (store_received_at is not null) = (rms_private.ecom_handover_rank(status) >= 5)
    and (adjusted_at is not null)       = (rms_private.ecom_handover_rank(status) >= 6)
    and (received_at is null) = (received_by is null)
    and (categorised_at is null) = (categorised_by is null)
    and (store_issued_at is null) = (store_issued_by is null)
    and (store_received_at is null) = (store_received_by is null)
    and (adjusted_at is null) = (adjusted_by is null))
);
comment on table public.ecommerce_handovers is
  'DEC-109: the E-Commerce goods of ONE date (all platforms) on their way gate -> Technician -> RI -> Store -> Accounts.';

create table public.ecommerce_handover_lines (
  id                  uuid primary key default gen_random_uuid(),
  handover_id         uuid not null references public.ecommerce_handovers (id) on delete restrict,
  line_no             integer not null check (line_no > 0),
  product_id          uuid references public.products (id) on delete restrict,   -- null = not our product
  product_code        text,
  product_name        text not null check (btrim(product_name) <> ''),
  platform_qty        jsonb not null check (jsonb_typeof(platform_qty) = 'object'),
  qty                 integer not null check (qty > 0),
  lot_id              uuid references public.stock_lots (id) on delete restrict,
  tech_received_qty   integer check (tech_received_qty between 0 and qty),
  tech_note           text check (tech_note is null or (btrim(tech_note) <> '' and length(tech_note) <= 300)),
  good_qty            integer check (good_qty >= 0),
  damaged_qty         integer check (damaged_qty >= 0),
  vendor_qty          integer check (vendor_qty >= 0),
  store_received_qty  integer check (store_received_qty between 0 and good_qty),
  store_note          text check (store_note is null or (btrim(store_note) <> '' and length(store_note) <= 300)),
  cn_qty              integer check (cn_qty >= 0),
  -- > 0: add to the accounts inventory at 0 value; < 0: remove; 0: nothing to do
  adjust_qty          integer generated always as (store_received_qty - cn_qty) stored,
  unique (handover_id, line_no),
  constraint ecommerce_handover_lines_short_tech check (tech_received_qty is null or tech_received_qty = qty or tech_note is not null),
  constraint ecommerce_handover_lines_short_store check (store_received_qty is null or store_received_qty = good_qty or store_note is not null),
  constraint ecommerce_handover_lines_split check (
    (good_qty is null) = (damaged_qty is null) and (good_qty is null) = (vendor_qty is null)
    and (good_qty is null or (tech_received_qty is not null and good_qty + damaged_qty + vendor_qty = tech_received_qty))),
  -- an item that is not ours never enters the inventory
  constraint ecommerce_handover_lines_not_ours check (
    product_id is not null or (coalesce(good_qty, 0) = 0 and lot_id is null))
);
create unique index ecommerce_handover_lines_product on public.ecommerce_handover_lines (handover_id, product_id) where product_id is not null;
create index ecommerce_handover_lines_product_idx on public.ecommerce_handover_lines (product_id);
create index ecommerce_handover_lines_lot_idx on public.ecommerce_handover_lines (lot_id);
comment on table public.ecommerce_handover_lines is
  'DEC-109: the items of one date in aggregate: gate qty, Technician count + split, store count, Credit Note qty and the adjustment.';

alter table public.ecommerce_returns
  add column handover_id uuid references public.ecommerce_handovers (id) on delete restrict;
create index ecommerce_returns_handover_idx on public.ecommerce_returns (handover_id);
alter table public.ecommerce_returns drop constraint ecommerce_returns_closed_route;
alter table public.ecommerce_returns add constraint ecommerce_returns_closed_route check (
  status <> 'CLOSED' or unboxed_at is not null or handover_id is not null
  or (qc_routing_code = 'TICKET_RAISE' and resolved_at is null));

alter table public.stock_lots
  add column ecommerce_handover_id uuid references public.ecommerce_handovers (id) on delete restrict;
create index stock_lots_ecommerce_handover_idx on public.stock_lots (ecommerce_handover_id) where ecommerce_handover_id is not null;
alter table public.stock_lots add constraint stock_lots_ecommerce_handover_only check (
  ecommerce_handover_id is null or (gs_id is null and gs_item_id is null and ecommerce_return_id is null));

-- 3. Read helpers ------------------------------------------------------------------------------
-- Items of a date in aggregate, from the gate entries (drafts and voided returns do not count).
create or replace function rms_private.ecom_date_items(p_date date)
returns table (product_id uuid, product_code text, product_name text, platform_qty jsonb, qty integer)
language sql stable set search_path = ''
as $$
  with per_platform as (
    select i.product_id,
           case when i.product_id is null then lower(btrim(i.different_product_desc)) end as other_key,
           r.platform_label,
           max(i.product_code_snapshot) as code,
           max(coalesce(i.product_name_snapshot, i.different_product_desc)) as name,
           sum(i.qty)::integer as qty
      from public.ecommerce_returns r
      join public.ecommerce_return_items i on i.return_id = r.id
     where r.entry_date = p_date and r.unboxed_at is null and r.status not in ('DRAFT', 'VOIDED')
       and (r.status <> 'CLOSED' or r.handover_id is not null)
     group by i.product_id, 2, r.platform_label)
  select p.product_id, max(p.code), max(p.name), jsonb_object_agg(p.platform_label, p.qty), sum(p.qty)::integer
    from per_platform p group by p.product_id, p.other_key
$$;

-- Refund / Free Replacement / not answered and Credit Note pieces of a date, per item.
create or replace function rms_private.ecom_date_answers(p_date date)
returns table (product_id uuid, other_key text, refund_qty integer, replacement_qty integer, open_qty integer, cn_qty integer)
language sql stable set search_path = ''
as $$
  select i.product_id, case when i.product_id is null then lower(btrim(i.different_product_desc)) end,
         coalesce(sum(i.resolution_qty) filter (where i.resolution_code = 'REFUND'), 0)::integer,
         coalesce(sum(i.resolution_qty) filter (where i.resolution_code = 'FREE_REPLACEMENT'), 0)::integer,
         coalesce(sum(i.qty) filter (where i.resolution_code is null), 0)::integer,
         coalesce(sum(i.resolution_qty) filter (where i.resolution_code = 'REFUND' and c.id is not null), 0)::integer
    from public.ecommerce_returns r
    join public.ecommerce_return_items i on i.return_id = r.id
    left join public.ecommerce_refund_credit_notes c on c.return_id = r.id
   where r.entry_date = p_date and r.unboxed_at is null and r.status not in ('DRAFT', 'VOIDED')
     and (r.status <> 'CLOSED' or r.handover_id is not null)
   group by 1, 2
$$;

-- What still keeps Accounts from adjusting the date: returns not answered, refunds without a CN.
create or replace function rms_private.ecom_date_open(p_date date)
returns table (drafts integer, unanswered integer, cn_open integer)
language sql stable set search_path = ''
as $$
  select (count(*) filter (where r.status = 'DRAFT'))::integer,
         (count(*) filter (where r.status in ('IN_CHECKING', 'PENDING_TICKET', 'TICKET_RAISED')))::integer,
         (count(*) filter (where r.status = 'PENDING_UNBOXING' and rms_private.ecom_refund_qty(r.id) > 0
            and not exists (select 1 from public.ecommerce_refund_credit_notes c where c.return_id = r.id)))::integer
    from public.ecommerce_returns r where r.entry_date = p_date and r.unboxed_at is null
$$;

-- Pieces of a lot moved from one location to another.
create or replace function rms_private.ecom_lot_moved(p_lot uuid, p_from uuid, p_to uuid)
returns integer language sql stable set search_path = ''
as $$
  select coalesce(sum(m.qty), 0)::integer from public.stock_movements m
   where m.lot_id = p_lot and m.from_location_id is not distinct from p_from and m.to_location_id = p_to
$$;
revoke all on function rms_private.ecom_date_items(date), rms_private.ecom_date_answers(date),
  rms_private.ecom_date_open(date), rms_private.ecom_lot_moved(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function rms_private.ecom_date_items(date), rms_private.ecom_date_answers(date),
  rms_private.ecom_date_open(date), rms_private.ecom_lot_moved(uuid, uuid, uuid) to rms_api;

-- 4. Guards ------------------------------------------------------------------------------------
-- May the user do the step that leaves this status?
create or replace function rms_private.ecom_handover_may(p_user uuid, p_status text)
returns boolean language sql stable set search_path = ''
as $$
  select coalesce(case p_status
    when 'AT_GATE'         then rms_private.user_holds_permission(p_user, 'ecommerce_handover', 'create')
    when 'ISSUED'          then rms_private.user_holds_permission(p_user, 'ecommerce_goods_check', 'create')
    when 'AT_TECHNICIAN'   then rms_private.user_holds_permission(p_user, 'ecommerce_goods_check', 'create')
    when 'CATEGORISED'     then rms_private.user_holds_permission(p_user, 'ecommerce_ri', 'create')
                                and rms_private.user_acts_for_store(p_user, rms_private.ecom_ri_store())
    when 'ISSUED_TO_STORE' then rms_private.user_holds_permission(p_user, 'ecommerce_goods_store', 'create')
    when 'STORE_RECEIVED'  then rms_private.user_holds_permission(p_user, 'ecommerce_accounts', 'edit')
  end, false)
$$;
revoke all on function rms_private.ecom_handover_may(uuid, text) from public, anon, authenticated;
grant execute on function rms_private.ecom_handover_may(uuid, text) to rms_api;

create or replace function rms_private.ecommerce_handover_lines_guard()
returns trigger language plpgsql set search_path = ''
as $$
declare
  v_actor uuid := rms_private.current_actor();
  v_h     public.ecommerce_handovers%rowtype;
begin
  if tg_op = 'DELETE' then
    raise exception 'ECOM_HANDOVER_IMMUTABLE: the items of a handover are never deleted' using errcode = '42501';
  end if;
  select * into v_h from public.ecommerce_handovers h where h.id = new.handover_id;
  if tg_op = 'INSERT' then
    if v_h.status <> 'ISSUED' or v_h.created_at <> now() or not rms_private.ecom_handover_may(v_actor, 'AT_GATE') then
      raise exception 'ECOM_FORBIDDEN: the items are written when the E-Commerce Executive issues the date' using errcode = '42501';
    end if;
    if new.tech_received_qty is not null or new.good_qty is not null or new.store_received_qty is not null
       or new.cn_qty is not null or new.lot_id is not null then
      raise exception 'ECOM_INVALID_STATE: a new item has no results yet' using errcode = '23514';
    end if;
    return new;
  end if;
  if not rms_private.ecom_handover_may(v_actor, v_h.status) then
    raise exception 'ECOM_FORBIDDEN: this step (%) belongs to another role', v_h.status using errcode = '42501';
  end if;
  if (new.id, new.handover_id, new.line_no, new.product_id, new.product_code, new.product_name, new.platform_qty, new.qty)
     is distinct from
     (old.id, old.handover_id, old.line_no, old.product_id, old.product_code, old.product_name, old.platform_qty, old.qty)
     -- each step writes only its own columns
     or (v_h.status <> 'ISSUED' and (new.tech_received_qty, new.tech_note, new.lot_id)
                                    is distinct from (old.tech_received_qty, old.tech_note, old.lot_id))
     or (v_h.status <> 'AT_TECHNICIAN' and (new.good_qty, new.damaged_qty, new.vendor_qty)
                                    is distinct from (old.good_qty, old.damaged_qty, old.vendor_qty))
     or (v_h.status <> 'ISSUED_TO_STORE' and (new.store_received_qty, new.store_note)
                                    is distinct from (old.store_received_qty, old.store_note))
     or (v_h.status <> 'STORE_RECEIVED' and new.cn_qty is distinct from old.cn_qty) then
    raise exception 'ECOM_HANDOVER_IMMUTABLE: a finished step cannot be changed' using errcode = '42501';
  end if;
  if new.lot_id is not null and not exists (
       select 1 from public.stock_lots l join public.stock_items s on s.id = l.stock_item_id
        where l.id = new.lot_id and l.ecommerce_handover_id = new.handover_id and s.product_id = new.product_id) then
    raise exception 'ECOM_LOT_MISMATCH: the lot belongs to another handover or product' using errcode = '23514';
  end if;
  return new;
end $$;

create or replace function rms_private.ecommerce_handovers_guard()
returns trigger language plpgsql set search_path = ''
as $$
declare
  v_actor uuid := rms_private.current_actor();
  v_tech  uuid := rms_private.ecom_setting_location('ecommerce_technician_location_code', 'DEPT_TECHNICIAN_REPAIR');
  v_vend  uuid := rms_private.ecom_setting_location('ecommerce_vendor_location_code', 'DEPT_SEND_TO_VENDOR');
  v_waste uuid := rms_private.ecom_setting_location('ecommerce_wastage_location_code', 'REJECTED_HOLD');
  v_store uuid := rms_private.ecom_setting_location('ecommerce_issue_location_code', 'MAIN_STORE');
  v_ri    uuid;
  v_open  record;
  v_bad   boolean;
begin
  if tg_op = 'DELETE' then
    raise exception 'ECOM_HANDOVER_IMMUTABLE: a handover is never deleted' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' then
    if not rms_private.ecom_handover_may(v_actor, 'AT_GATE') or new.issued_by is distinct from v_actor then
      raise exception 'ECOM_FORBIDDEN: only the E-Commerce Executive issues the goods of a date (ecommerce_handover.create)'
        using errcode = '42501';
    end if;
    if new.status <> 'ISSUED' then
      raise exception 'ECOM_INVALID_STATE: a handover starts as ISSUED' using errcode = '23514';
    end if;
    if new.entry_date > rms_private.business_today() then
      raise exception 'ECOM_ENTRY_DATE_FUTURE: the date cannot be later than today' using errcode = '23514';
    end if;
    return new;
  end if;

  if (new.id, new.handover_no, new.entry_date, new.orders, new.qty, new.issued_at, new.issued_by, new.created_at)
     is distinct from
     (old.id, old.handover_no, old.entry_date, old.orders, old.qty, old.issued_at, old.issued_by, old.created_at)
     or (old.received_at is not null and (new.received_at, new.received_by) is distinct from (old.received_at, old.received_by))
     or (old.categorised_at is not null and (new.categorised_at, new.categorised_by) is distinct from (old.categorised_at, old.categorised_by))
     or (old.store_issued_at is not null and (new.store_issued_at, new.store_issued_by) is distinct from (old.store_issued_at, old.store_issued_by))
     or (old.store_received_at is not null and (new.store_received_at, new.store_received_by) is distinct from (old.store_received_at, old.store_received_by))
     or new.status = old.status then
    raise exception 'ECOM_HANDOVER_IMMUTABLE: a handover only moves to its next step' using errcode = '42501';
  end if;
  if rms_private.ecom_handover_rank(new.status) <> rms_private.ecom_handover_rank(old.status) + 1 then
    raise exception 'ECOM_INVALID_TRANSITION: % -> % is not allowed', old.status, new.status using errcode = '23514';
  end if;
  if not rms_private.ecom_handover_may(v_actor, old.status) then
    raise exception 'ECOM_FORBIDDEN: this step (%) belongs to another role', old.status using errcode = '42501';
  end if;
  if v_actor is distinct from (case new.status
       when 'AT_TECHNICIAN' then new.received_by when 'CATEGORISED' then new.categorised_by
       when 'ISSUED_TO_STORE' then new.store_issued_by when 'STORE_RECEIVED' then new.store_received_by
       else new.adjusted_by end) then
    raise exception 'ECOM_INVALID_STATE: the step is recorded by the acting user' using errcode = '23514';
  end if;
  select st.location_id into v_ri from public.intermediate_stores st where st.id = rms_private.ecom_ri_store();

  -- Every item of the date is worked in the same step, and its stock really moved.
  select bool_or(case new.status
      when 'AT_TECHNICIAN' then l.tech_received_qty is null
        or (l.product_id is not null and l.tech_received_qty > 0
            and (l.lot_id is null or rms_private.ecom_lot_moved(l.lot_id, null, v_tech) <> l.tech_received_qty))
      when 'CATEGORISED' then l.good_qty is null
      when 'ISSUED_TO_STORE' then l.lot_id is not null
        and (rms_private.ecom_lot_moved(l.lot_id, v_tech, v_ri) <> l.good_qty
             or rms_private.ecom_lot_moved(l.lot_id, v_tech, v_waste) <> l.damaged_qty
             or rms_private.ecom_lot_moved(l.lot_id, v_tech, v_vend) <> l.vendor_qty)
      when 'STORE_RECEIVED' then l.store_received_qty is null
        or (l.lot_id is not null and rms_private.ecom_lot_moved(l.lot_id, v_ri, v_store) <> l.store_received_qty)
      else l.cn_qty is distinct from coalesce((
             select a.cn_qty from rms_private.ecom_date_answers(new.entry_date) a
              where a.product_id is not distinct from l.product_id
                and (l.product_id is not null or a.other_key = lower(btrim(l.product_name)))), 0)
    end) into v_bad
    from public.ecommerce_handover_lines l where l.handover_id = new.id;
  if v_bad is distinct from false then
    raise exception 'ECOM_HANDOVER_INCOMPLETE: every item of the date is worked in one step, with its stock movement'
      using errcode = '23514';
  end if;
  if new.status = 'ADJUSTED' then
    select * into v_open from rms_private.ecom_date_open(new.entry_date);
    if v_open.unanswered > 0 or v_open.cn_open > 0 then
      raise exception 'ECOM_DATE_OPEN: % return(s) wait for Refund / Free Replacement and % refund(s) for their Credit Note',
        v_open.unanswered, v_open.cn_open using errcode = '23514';
    end if;
  end if;
  return new;
end $$;

-- At commit: the whole date is on the handover, and its items add up to the gate entries.
create or replace function rms_private.ecommerce_handovers_whole_date()
returns trigger language plpgsql set search_path = ''
as $$
begin
  if exists (select 1 from public.ecommerce_returns r
              where r.entry_date = new.entry_date and r.unboxed_at is null
                and (r.status = 'DRAFT' or (r.status not in ('VOIDED', 'CLOSED') and r.handover_id is distinct from new.id)))
     or new.orders is distinct from (select count(*)::integer from public.ecommerce_returns r where r.handover_id = new.id)
     or new.qty is distinct from (select sum(r.qty)::integer from public.ecommerce_returns r where r.handover_id = new.id)
     or exists (
       (select i.product_id, i.platform_qty, i.qty from rms_private.ecom_date_items(new.entry_date) i
        except all
        select l.product_id, l.platform_qty, l.qty from public.ecommerce_handover_lines l where l.handover_id = new.id)
       union all
       (select l.product_id, l.platform_qty, l.qty from public.ecommerce_handover_lines l where l.handover_id = new.id
        except all
        select i.product_id, i.platform_qty, i.qty from rms_private.ecom_date_items(new.entry_date) i)) then
    raise exception 'ECOM_HANDOVER_INCOMPLETE: a handover holds every return of its date' using errcode = '23514';
  end if;
  return null;
end $$;
revoke all on function rms_private.ecommerce_handover_lines_guard(), rms_private.ecommerce_handovers_guard(),
  rms_private.ecommerce_handovers_whole_date() from public, anon, authenticated;

create trigger ecommerce_handovers_guard before insert or update or delete on public.ecommerce_handovers
  for each row execute function rms_private.ecommerce_handovers_guard();
create trigger ecommerce_handover_lines_guard before insert or update or delete on public.ecommerce_handover_lines
  for each row execute function rms_private.ecommerce_handover_lines_guard();
create constraint trigger ecommerce_handovers_whole_date after insert on public.ecommerce_handovers
  deferrable initially deferred for each row execute function rms_private.ecommerce_handovers_whole_date();

alter table public.ecommerce_handovers enable row level security;
alter table public.ecommerce_handover_lines enable row level security;
revoke all on public.ecommerce_handovers, public.ecommerce_handover_lines from anon, authenticated;
grant select, insert, update on public.ecommerce_handovers, public.ecommerce_handover_lines to rms_api;
select rms_private.attach_standard_triggers('public.ecommerce_handovers');
select rms_private.attach_standard_triggers('public.ecommerce_handover_lines');

-- 5. Return lifecycle (current bodies + the DEC-109 rules) -------------------------------------
create or replace function rms_private.ecom_return_settled(p_return_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  -- DEC-109: goods of a handover: Accounts adjusted the date and a refund has its credit note.
  select case when r.handover_id is not null then
       exists (select 1 from public.ecommerce_handovers h where h.id = r.handover_id and h.status = 'ADJUSTED')
       and (rms_private.ecom_refund_qty(r.id) = 0
            or exists (select 1 from public.ecommerce_refund_credit_notes c where c.return_id = r.id))
     else r.unboxed_at is not null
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
     end
    from public.ecommerce_returns r
   where r.id = p_return_id
$function$;

create or replace function rms_private.ecommerce_returns_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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
    -- DEC-109: one date is handed over once and as a whole; nothing joins it afterwards.
    perform rms_private.ecom_lock_date(new.entry_date);
    if exists (select 1 from public.ecommerce_handovers h where h.entry_date = new.entry_date) then
      raise exception 'ECOM_DATE_HANDED_OVER: the goods of % are already issued to the Technician; record this parcel on another date',
        to_char(new.entry_date, 'DD-MM-YYYY') using errcode = '23514';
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

  -- DEC-109: a return joins the handover of its own date, once, when the date is issued.
  if new.handover_id is distinct from old.handover_id then
    if old.handover_id is not null then
      raise exception 'ECOM_RETURN_IMMUTABLE: the handover of a return cannot be changed' using errcode = '42501';
    end if;
    if not coalesce(rms_private.user_holds_permission(v_actor, 'ecommerce_handover', 'create'), false) then
      raise exception 'ECOM_FORBIDDEN: only the E-Commerce Executive issues the goods of a date' using errcode = '42501';
    end if;
    if new.status is distinct from old.status
       or old.status not in ('IN_CHECKING', 'PENDING_TICKET', 'TICKET_RAISED', 'PENDING_UNBOXING')
       or not exists (select 1 from public.ecommerce_handovers h
                       where h.id = new.handover_id and h.entry_date = old.entry_date and h.status = 'ISSUED') then
      raise exception 'ECOM_INVALID_STATE: a % return cannot join this handover', old.status using errcode = '23514';
    end if;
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
    if new.handover_id is not null then
      raise exception 'ECOM_INVALID_STATE: the goods of this return are handed over; it cannot be voided' using errcode = '23514';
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

  -- DEC-109: the receipt of single returns by RI (DEC-102) is retired; goods move date-wise.
  if new.status = 'UNBOXED' then
    raise exception 'ECOM_STEP_RETIRED: E-Commerce goods are handed over date-wise (DEC-109)' using errcode = '23514';
  end if;

  if new.status = 'CLOSED' then
    if old.status <> 'UNBOXED' and not (old.status = 'PENDING_UNBOXING' and new.handover_id is not null) then
      raise exception 'ECOM_INVALID_TRANSITION: % → CLOSED is not allowed', old.status using errcode = '23514';
    end if;
    if not rms_private.ecom_return_settled(new.id) then
      raise exception 'ECOM_NOT_SETTLED: the goods of the date are not adjusted yet, or the refund credit note is open'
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
$function$;

-- 6. Print templates (black and white documents of a date) --------------------------------------
alter table public.print_templates drop constraint print_templates_code_check;
alter table public.print_templates add constraint print_templates_code_check check (
  code in ('REPLACEMENT_SLIP', 'GS_TAG', 'CN_SUMMARY', 'TRANSFER_NOTE', 'STORE_ISSUE', 'AC_ACTIONS_SLIP',
           'DISPATCH_SLIP', 'TRANSFER_SLIP', 'INVOICE_CALC_SHEET',
           'ECOM_GOODS_LIST', 'ECOM_TECHNICIAN_SLIP', 'ECOM_STORE_SLIP', 'ECOM_ADJUSTMENT_SLIP'));
insert into public.print_templates (code, name, version_no, layout, status, snapshot, published_at)
select v.code, v.name, 1, l.layout, 'PUBLISHED', l.layout, now()
  from (values
    ('ECOM_GOODS_LIST', 'E-Commerce Goods List', 'All E-Commerce goods received at the gate on this date.',
     '[{"label": "Prepared by", "role": "E-Commerce Executive"}]'),
    ('ECOM_TECHNICIAN_SLIP', 'E-Commerce Technician Slip', 'Good + Damaged + Vendor must equal the received quantity of every item.',
     '[{"label": "Issued by", "role": "E-Commerce Executive"}, {"label": "Received and checked by", "role": "Technician"}]'),
    ('ECOM_STORE_SLIP', 'E-Commerce Store Issue Slip', 'Only Good / Ok pieces are issued to the store.',
     '[{"label": "Issued by", "role": "Intermediate Store RI"}, {"label": "Received by", "role": "Store"}]'),
    ('ECOM_ADJUSTMENT_SLIP', 'E-Commerce Inventory Adjustment Slip', 'Add = received more than the Credit Note quantity, at 0 value. Remove = received less.',
     '[{"label": "Received by", "role": "Store"}, {"label": "Adjusted by", "role": "Accounts (E-Commerce)"}]')
  ) v(code, name, footer, signatures)
  cross join lateral (select jsonb_build_object(
    'paper_size', 'A4', 'orientation', 'portrait', 'show_logo', true,
    'header_title', 'HICKS THERMOMETERS (INDIA) LIMITED', 'header_subtitle', v.name, 'footer_text', v.footer,
    'sections', '[{"id": "header", "title": "Details", "fields": []}, {"id": "items", "title": "Items", "fields": []}, {"id": "signatures", "title": "Signatures", "fields": ["signature_blocks"]}]'::jsonb,
    'signature_blocks', v.signatures::jsonb) as layout) l
 where not exists (select 1 from public.print_templates t where t.code = v.code);

-- 7. Permissions + menu -------------------------------------------------------------------------
insert into public.permissions (module_code, action, description) values
  ('ecommerce_handover', 'view', 'E-Commerce goods date-wise: where each date stands, its items and slips (DEC-109)'),
  ('ecommerce_handover', 'create', 'E-Commerce goods: issue a date to the Technician (DEC-109)'),
  ('ecommerce_goods_check', 'create', 'E-Commerce goods: receive a date and split it Good / Damaged / Vendor (Technician, DEC-109)'),
  ('ecommerce_goods_store', 'create', 'E-Commerce goods: receive the issued goods of a date in the store (Store user, DEC-109)')
on conflict (module_code, action) do nothing;

do $$
declare v_def text;
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint
   where conrelid = 'public.journey_steps'::regclass and conname = 'journey_steps_screen_key_check';
  if position('''cn-overview''::text' in v_def) = 0 then raise exception 'journey_steps_screen_key_check: anchor not found'; end if;
  alter table public.journey_steps drop constraint journey_steps_screen_key_check;
  execute 'alter table public.journey_steps add constraint journey_steps_screen_key_check '
    || replace(v_def, '''cn-overview''::text', '''cn-overview''::text, ''ecom-handover''::text');
  select pg_get_constraintdef(oid) into v_def from pg_constraint
   where conrelid = 'public.journey_steps'::regclass and conname = 'journey_steps_queue_code_check';
  if position('''ECOM_REFUND_CN''::text' in v_def) = 0 then raise exception 'journey_steps_queue_code_check: anchor not found'; end if;
  alter table public.journey_steps drop constraint journey_steps_queue_code_check;
  execute 'alter table public.journey_steps add constraint journey_steps_queue_code_check '
    || replace(v_def, '''ECOM_REFUND_CN''::text', '''ECOM_REFUND_CN''::text, ''ECOM_HANDOVER''::text');
  select pg_get_constraintdef(oid) into v_def from pg_constraint
   where conrelid = 'public.journey_steps'::regclass and conname = 'journey_steps_item_screen_key_check';
  if position('''ecom-return''::text' in v_def) = 0 then raise exception 'journey_steps_item_screen_key_check: anchor not found'; end if;
  alter table public.journey_steps drop constraint journey_steps_item_screen_key_check;
  execute 'alter table public.journey_steps add constraint journey_steps_item_screen_key_check '
    || replace(v_def, '''ecom-return''::text', '''ecom-return''::text, ''ecom-handover''::text');
end $$;

insert into public.journey_steps
  (code, label, hint, kind, screen_key, item_screen_key, queue_code, feature_code, perm_module, perm_action, sort_order, source_ref)
values ('ECOM_HANDOVER', 'E-Commerce Goods', 'E-Commerce goods date-wise: Technician, Intermediate Store RI, Store, Accounts',
        'STEP', 'ecom-handover', 'ecom-handover', 'ECOM_HANDOVER', null, 'ecommerce_handover', 'view', 13, 'DEC-109')
on conflict (code) do nothing;

create or replace function rms_private.apply_ecommerce_handover_dec109()
returns boolean language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.role_permissions (role_id, permission_id, scope)
  select r.id, p.id, 'all'
    from (values ('SUPER_ADMIN', 'ecommerce_handover', 'view'), ('SUPER_ADMIN', 'ecommerce_handover', 'create'),
                 ('SUPER_ADMIN', 'ecommerce_goods_check', 'create'), ('SUPER_ADMIN', 'ecommerce_goods_store', 'create'),
                 ('TICKET_HANDLER', 'ecommerce_handover', 'view'), ('TICKET_HANDLER', 'ecommerce_handover', 'create'),
                 ('TECHNICIAN', 'ecommerce_handover', 'view'), ('TECHNICIAN', 'ecommerce_goods_check', 'create'),
                 ('ISTORE_RI', 'ecommerce_handover', 'view'),
                 ('MAIN_STORE', 'ecommerce_handover', 'view'), ('MAIN_STORE', 'ecommerce_goods_store', 'create'),
                 ('ECOM_ACCOUNTS', 'ecommerce_handover', 'view'),
                 ('MANAGEMENT', 'ecommerce_handover', 'view'), ('MANAGEMENT_VIEWER', 'ecommerce_handover', 'view')) v(role_code, module_code, action)
    join public.roles r on r.code = v.role_code
    join public.permissions p on p.module_code = v.module_code and p.action = v.action
  on conflict (role_id, permission_id) do nothing;
  insert into public.role_journey_steps (role_id, journey_step_id, sort_order)
  select r.id, s.id, v.sort_order
    from (values ('TICKET_HANDLER', 25), ('TECHNICIAN', 6), ('ISTORE_RI', 45), ('MAIN_STORE', 5),
                 ('ECOM_ACCOUNTS', 19), ('MANAGEMENT', 16), ('MANAGEMENT_VIEWER', 16)) v(role_code, sort_order)
    join public.roles r on r.code = v.role_code
    join public.journey_steps s on s.code = 'ECOM_HANDOVER'
  on conflict (role_id, journey_step_id) do nothing;
  -- The DEC-102 receipt of single returns and its ledger: hidden, not deleted.
  delete from public.role_journey_steps rj using public.journey_steps s
   where s.id = rj.journey_step_id and s.code in ('ECOM_RI_RECEIPT', 'ECOM_RI_LEDGER');
  update public.journey_steps set is_active = false where code in ('ECOM_RI_RECEIPT', 'ECOM_RI_LEDGER') and is_active;
  return true;
end $$;
revoke all on function rms_private.apply_ecommerce_handover_dec109() from public, anon, authenticated;
select rms_private.apply_ecommerce_handover_dec109();

-- Goods already received by the retired DEC-102 step would be stranded: refuse to continue.
do $$
begin
  if exists (select 1 from public.ecommerce_returns where status = 'UNBOXED' and action_sheet_id is null) then
    raise exception 'DEC-109: finish the E-Commerce returns at Intermediate Store RI first (E-Commerce Ledger)';
  end if;
end $$;
