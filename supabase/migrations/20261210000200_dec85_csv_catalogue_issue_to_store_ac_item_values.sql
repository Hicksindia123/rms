-- =============================================================================================
-- DEC-85 (user request 2026-12-10)
--
-- 1. Received-back heads: `can_issue_to_store` (configuration). Pieces received back with such a
--    head (e.g. Finished Goods, Repaired) are ready-packed sellable goods the Intermediate Store
--    may issue to the Main Store. Receipt lines snapshot the flag (G-18).
-- 2. Issue To Store at the store analysis: table gs_store_issue_lines. With its analysis the store
--    marks, per item, how many of those pieces go to the Main Store; the pieces move Intermediate
--    Store -> Main Store through rms_move_stock in the same transaction (rule f, G-16). DB guard:
--    only a user of the item's store, GS in STORE_PROCESSING, before the store's submission,
--    qty <= pieces received back with an issuable head minus pieces already issued, the
--    movement is the matching Main Store movement of the item's lot. Append-only.
-- 3. Accounts per item (store flow, DEC-71 extended): table ac_gs_item_values = item-wise Amount
--    (rate per piece) + Invoice Date for every item of the Replacement Slip that needs a Credit
--    Note or a Challan. The DB computes ac_gs_entries.cn_value = sum(CN qty x amount) and the new
--    ac_gs_entries.challan_value = sum(Challan qty x amount); a client value is overwritten
--    (user: "system will auto calculate the CN value"). Completion needs every item value (G-22).
-- 4. Setting store_analysis.management_proposals += SEND_REPAIRED (user: Not Allowed pieces go to
--    Management to be reversed to Send New, Issue CN or Send Repaired).
-- 5. rms_private.apply_product_catalogue_dec85(): the product catalogue and its masters are
--    REPLACED by items_new.csv (1 category, 3 sub-categories, 17 products) - DEC-81 pattern.
--    Returns false on a fresh `supabase db reset` (library not seeded yet); after a reset run
--    supabase/snippets/release_20261210_dec85_catalogue.sql.
-- No guard G-01...G-22 is weakened.
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- 1. Heads that may be issued to the store
-- ---------------------------------------------------------------------------------------------
alter table public.department_outcome_heads
  add column can_issue_to_store boolean not null default false,
  add constraint department_outcome_heads_issue_to_store_check
    check (not can_issue_to_store
           or (not is_wastage and not returns_to_routing and not forces_not_allowed
               and not requires_weight
               and coalesce(destination_location_code, 'INTERMEDIATE_STORE') = 'INTERMEDIATE_STORE'));
comment on column public.department_outcome_heads.can_issue_to_store is
  'DEC-85: pieces received back with this head are ready-packed sellable goods the Intermediate Store may issue to the Main Store at its analysis.';

alter table public.department_receipt_lines
  add column can_issue_to_store boolean not null default false;
comment on column public.department_receipt_lines.can_issue_to_store is
  'DEC-85: snapshot of the head''s can_issue_to_store flag when the line was booked (G-18).';

create or replace function rms_private.department_receipt_lines_issue_flag()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    new.can_issue_to_store := old.can_issue_to_store;  -- G-18: the snapshot never changes
    return new;
  end if;
  new.can_issue_to_store := coalesce(
    (select h.can_issue_to_store from public.department_outcome_heads h where h.id = new.outcome_head_id),
    false);
  return new;
end;
$$;
revoke all on function rms_private.department_receipt_lines_issue_flag() from public, anon, authenticated;
create trigger department_receipt_lines_zz_issue_flag
  before insert or update on public.department_receipt_lines
  for each row execute function rms_private.department_receipt_lines_issue_flag();

-- ---------------------------------------------------------------------------------------------
-- 2. Issue To Store
-- ---------------------------------------------------------------------------------------------
create table public.gs_store_issue_lines (
  id                 uuid primary key default gen_random_uuid(),
  gs_id              uuid not null references public.goods_slips (id) on delete restrict,
  gs_item_id         uuid not null references public.gs_items (id) on delete restrict,
  store_id           uuid not null references public.intermediate_stores (id) on delete restrict,
  qty                integer not null check (qty > 0),
  stock_movement_id  uuid not null unique references public.stock_movements (id) on delete restrict,
  issued_by          uuid references public.profiles (id) on delete restrict
                       default rms_private.current_actor(),
  issued_at          timestamptz not null default now(),
  constraint gs_store_issue_lines_item_key unique (gs_item_id)
);
create index gs_store_issue_lines_gs_idx on public.gs_store_issue_lines (gs_id);
comment on table public.gs_store_issue_lines is
  'DEC-85: ready-packed sellable pieces an Intermediate Store issued to the Main Store with its analysis (one row per item, append-only).';

create or replace function rms_private.gs_item_issuable_qty(p_gs_item_id uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select greatest(
           coalesce((select sum(rcl.quantity)
                       from public.department_receipt_lines rcl
                       join public.department_routing_lines rl on rl.id = rcl.routing_line_id
                       join public.department_routings r on r.id = rl.routing_id
                      where rl.gs_item_id = p_gs_item_id
                        and rcl.can_issue_to_store
                        and r.store_id is not distinct from rms_private.gs_item_store(p_gs_item_id)), 0)
         - coalesce((select sum(i.qty) from public.gs_store_issue_lines i
                      where i.gs_item_id = p_gs_item_id), 0),
         0)::integer
$$;

revoke all on function rms_private.gs_item_issuable_qty(uuid) from public, anon, authenticated;
grant execute on function rms_private.gs_item_issuable_qty(uuid) to rms_api;
comment on function rms_private.gs_item_issuable_qty(uuid) is
  'DEC-85: pieces of a GS item received back by its store with an issuable head, not yet issued to the Main Store.';

create or replace function rms_private.gs_store_issue_lines_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status    text;
  v_item_gs   uuid;
  v_store     uuid;
  v_actor     uuid := rms_private.current_actor();
  v_mv        record;
  v_free      integer;
begin
  if tg_op <> 'INSERT' then
    raise exception 'DEC-85: Issue To Store lines are never changed or deleted' using errcode = '42501';
  end if;
  select status into v_status from public.goods_slips where id = new.gs_id;
  if v_status is distinct from 'STORE_PROCESSING' then
    raise exception 'DEC-85: pieces are issued to the store only with the store analysis (goods slip status %)', v_status
      using errcode = 'P0001';
  end if;
  select gs_id into v_item_gs from public.gs_items where id = new.gs_item_id;
  if v_item_gs is distinct from new.gs_id then
    raise exception 'DEC-85: the item is not on this goods slip' using errcode = 'P0001';
  end if;
  v_store := rms_private.gs_item_store(new.gs_item_id);
  if v_store is distinct from new.store_id then
    raise exception 'DEC-85: only the Intermediate Store of the item issues its pieces' using errcode = '42501';
  end if;
  if v_actor is null or not rms_private.user_acts_for_store(v_actor, new.store_id) then
    raise exception 'DEC-85: only a user of the item''s Intermediate Store issues its pieces to the store'
      using errcode = '42501';
  end if;
  if exists (select 1 from public.gs_store_analyses a
              where a.gs_id = new.gs_id and a.store_id = new.store_id) then
    raise exception 'DEC-85: the store already submitted its analysis; pieces are issued with the submission'
      using errcode = 'P0001';
  end if;
  v_free := rms_private.gs_item_issuable_qty(new.gs_item_id);
  -- The row's own movement already happened, the row itself is not counted yet.
  if new.qty > v_free then
    raise exception 'DEC-85: % pc(s) cannot be issued to the store: only % pc(s) came back as ready sellable goods',
      new.qty, v_free using errcode = 'P0001';
  end if;
  select m.qty, m.movement_type, l.gs_item_id, tl.location_class as to_class,
         m.from_location_id, s.location_id as store_loc
    into v_mv
    from public.stock_movements m
    join public.stock_lots l on l.id = m.lot_id
    left join public.inventory_locations tl on tl.id = m.to_location_id
    left join public.intermediate_stores s on s.id = new.store_id
   where m.id = new.stock_movement_id;
  if not found or v_mv.gs_item_id is distinct from new.gs_item_id or v_mv.qty <> new.qty
     or v_mv.to_class is distinct from 'MAIN_STORE' or v_mv.from_location_id is distinct from v_mv.store_loc then
    raise exception 'DEC-85: an Issue To Store line needs its matching stock movement (store -> Main Store, same item and qty)'
      using errcode = 'P0001';
  end if;
  new.issued_by := v_actor;
  new.issued_at := now();
  return new;
end;
$$;
revoke all on function rms_private.gs_store_issue_lines_guard() from public, anon, authenticated;
create trigger gs_store_issue_lines_guard
  before insert or update or delete on public.gs_store_issue_lines
  for each row execute function rms_private.gs_store_issue_lines_guard();

alter table public.gs_store_issue_lines enable row level security;
create policy gs_store_issue_lines_api_all on public.gs_store_issue_lines
  for all to rms_api using (true) with check (true);
revoke all on public.gs_store_issue_lines from anon, authenticated;
grant select, insert on public.gs_store_issue_lines to rms_api;
select rms_private.attach_standard_triggers('public.gs_store_issue_lines');

-- ---------------------------------------------------------------------------------------------
-- 3. Accounts: item-wise Amount + Invoice Date, computed CN / Challan values
-- ---------------------------------------------------------------------------------------------
create table public.ac_gs_item_values (
  id                 uuid primary key default gen_random_uuid(),
  gs_id              uuid not null references public.goods_slips (id) on delete restrict,
  ac_action_slip_id  uuid not null references public.ac_action_slips (id) on delete restrict,
  gs_item_id         uuid not null references public.gs_items (id) on delete restrict,
  amount             numeric(14, 2) not null check (amount > 0),
  invoice_date       date not null,
  entered_by         uuid references public.profiles (id) on delete restrict,
  entered_at         timestamptz not null default now(),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint ac_gs_item_values_key unique (ac_action_slip_id, gs_item_id)
);
create index ac_gs_item_values_gs_idx on public.ac_gs_item_values (gs_id);
comment on table public.ac_gs_item_values is
  'DEC-85: Accounts per item of a store-flow Replacement Slip: Amount (per piece) + Invoice Date. CN / Challan values are computed from it (qty x amount).';
comment on column public.ac_gs_item_values.amount is 'DEC-85: amount per piece (Rs); item total = qty x amount.';

alter table public.ac_gs_entries
  add column challan_value numeric(14, 2) check (challan_value is null or challan_value > 0);
comment on column public.ac_gs_entries.cn_value is
  'DEC-71 / DEC-85: CN value, computed by the DB = sum over Issue CN lines of qty x item amount.';
comment on column public.ac_gs_entries.challan_value is
  'DEC-85: Challan value, computed by the DB = sum over Challan lines of qty x item amount.';

-- Items of a slip that need a value, and the computed totals (null when an item value is missing).
create or replace function rms_private.ac_gs_values(p_slip_id uuid)
returns table (cn_value numeric, challan_value numeric, items_needed integer, items_missing integer)
language sql
stable
security definer
set search_path = ''
as $$
  with needed as (
    select e.gs_item_id,
           sum(e.qty) filter (where e.requires_cn)      as cn_qty,
           sum(e.qty) filter (where e.requires_challan) as ch_qty
      from public.ac_entry_lines e
     where e.ac_action_slip_id = p_slip_id and (e.requires_cn or e.requires_challan)
     group by e.gs_item_id
  ), joined as (
    select n.*, v.amount from needed n
      left join public.ac_gs_item_values v
        on v.ac_action_slip_id = p_slip_id and v.gs_item_id = n.gs_item_id
  )
  select case when count(*) filter (where amount is null) = 0
              then nullif(round(coalesce(sum(cn_qty * amount), 0), 2), 0) end,
         case when count(*) filter (where amount is null) = 0
              then nullif(round(coalesce(sum(ch_qty * amount), 0), 2), 0) end,
         count(*)::integer,
         (count(*) filter (where amount is null))::integer
    from joined
$$;
revoke all on function rms_private.ac_gs_values(uuid) from public, anon, authenticated;
grant execute on function rms_private.ac_gs_values(uuid) to rms_api;

create or replace function rms_private.ac_gs_item_values_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_slip    record;
  v_status  text;
begin
  if tg_op = 'DELETE' then
    raise exception 'G-22: Accounts item values are never deleted' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' and (new.gs_id, new.ac_action_slip_id, new.gs_item_id)
                          is distinct from (old.gs_id, old.ac_action_slip_id, old.gs_item_id) then
    raise exception 'G-22: only the Amount and Invoice Date of an item value can change' using errcode = '42501';
  end if;
  select gs_id, status into v_slip from public.ac_action_slips where id = new.ac_action_slip_id;
  if not found or v_slip.gs_id <> new.gs_id then
    raise exception 'G-22: the item value belongs to a Replacement Slip of the same goods slip' using errcode = 'P0001';
  end if;
  if v_slip.status is distinct from 'CURRENT' then
    raise exception 'G-22: the Replacement Slip is superseded; enter the data on the current version' using errcode = 'P0001';
  end if;
  select status into v_status from public.goods_slips where id = new.gs_id for update;
  if v_status is distinct from 'ACCOUNTS_PENDING' then
    raise exception 'G-22: Accounts data changes only while the goods slip is at Accounts (status %)', v_status
      using errcode = 'P0001';
  end if;
  if exists (select 1 from public.ac_entry_completions c where c.ac_action_slip_id = new.ac_action_slip_id) then
    raise exception 'G-22: the Accounts entry of this Replacement Slip is complete and frozen' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.ac_entry_lines e
                  where e.ac_action_slip_id = new.ac_action_slip_id and e.gs_item_id = new.gs_item_id
                    and (e.requires_cn or e.requires_challan)) then
    raise exception 'G-22: this item needs no Credit Note or Challan on the Replacement Slip (DEC-85)' using errcode = 'P0001';
  end if;
  if new.invoice_date > current_date then
    raise exception 'G-22: the Invoice Date cannot be in the future' using errcode = 'P0001';
  end if;
  new.entered_by := rms_private.current_actor();
  new.entered_at := now();
  new.updated_at := now();
  return new;
end;
$$;
revoke all on function rms_private.ac_gs_item_values_guard() from public, anon, authenticated;
create trigger ac_gs_item_values_guard
  before insert or update or delete on public.ac_gs_item_values
  for each row execute function rms_private.ac_gs_item_values_guard();

-- After an item value changes the entry's computed values follow (the entry guard recomputes).
create or replace function rms_private.ac_gs_item_values_refresh()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.ac_gs_entries e
     set updated_at = now()
   where e.ac_action_slip_id = new.ac_action_slip_id
     and (e.cn_no is not null or e.challan_no is not null);
  return null;
end;
$$;
revoke all on function rms_private.ac_gs_item_values_refresh() from public, anon, authenticated;
create trigger ac_gs_item_values_refresh
  after insert or update on public.ac_gs_item_values
  for each row execute function rms_private.ac_gs_item_values_refresh();

alter table public.ac_gs_item_values enable row level security;
create policy ac_gs_item_values_api_all on public.ac_gs_item_values
  for all to rms_api using (true) with check (true);
revoke all on public.ac_gs_item_values from anon, authenticated;
grant select, insert, update on public.ac_gs_item_values to rms_api;
select rms_private.attach_standard_triggers('public.ac_gs_item_values');

-- Completeness (used by the completion guard): the DEC-71 fields + every item value (DEC-85).
create or replace function rms_private.ac_gs_entry_complete(p public.ac_gs_entries)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (not p.requires_challan or (p.challan_no is not null and p.challan_date is not null))
     and (not p.requires_cn or (p.cn_no is not null and p.cn_date is not null and p.cn_value is not null))
     and coalesce((select v.items_missing = 0 from rms_private.ac_gs_values(p.ac_action_slip_id) v), true)
$$;

-- The DEC-71 entry guard, with the computed values (DEC-85). Unchanged otherwise.
create or replace function rms_private.ac_gs_entries_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_slip      record;
  v_status    text;
  v_flags     record;
  v_other_gs  text;
  v_vals      record;
begin
  if tg_op = 'DELETE' then
    raise exception 'G-22: Accounts entries are never deleted' using errcode = '42501';
  end if;

  select gs_id, status into v_slip from public.ac_action_slips where id = new.ac_action_slip_id;
  if not found or v_slip.gs_id <> new.gs_id then
    raise exception 'G-22: the Accounts entry belongs to a Replacement Slip of the same goods slip'
      using errcode = 'P0001';
  end if;

  if tg_op = 'INSERT' then
    select coalesce(bool_or(e.requires_challan), false) as ch, coalesce(bool_or(e.requires_cn), false) as cn
      into v_flags
      from public.ac_entry_lines e where e.ac_action_slip_id = new.ac_action_slip_id;
    if new.requires_challan is distinct from v_flags.ch or new.requires_cn is distinct from v_flags.cn
       or new.challan_no is not null or new.cn_no is not null then
      raise exception 'G-22: the Accounts entry of a Replacement Slip starts empty with the slip''s Challan / CN needs'
        using errcode = 'P0001';
    end if;
    new.entered_by := null;
    new.entered_at := null;
    new.cn_value := null;
    new.challan_value := null;
    return new;
  end if;

  if (to_jsonb(new) - array['challan_no', 'challan_date', 'cn_no', 'cn_date', 'cn_value', 'challan_value',
                            'entered_by', 'entered_at', 'updated_at'])
     <> (to_jsonb(old) - array['challan_no', 'challan_date', 'cn_no', 'cn_date', 'cn_value', 'challan_value',
                               'entered_by', 'entered_at', 'updated_at']) then
    raise exception 'G-22: only the Challan / CN fields of an Accounts entry can change' using errcode = '42501';
  end if;
  select status into v_status from public.goods_slips where id = new.gs_id for update;
  if v_slip.status is distinct from 'CURRENT' then
    raise exception 'G-22: the Replacement Slip of this entry is superseded; enter the data on the current version'
      using errcode = 'P0001';
  end if;
  if v_status is distinct from 'ACCOUNTS_PENDING' then
    raise exception 'G-22: Accounts data changes only while the goods slip is at Accounts (status %)', v_status
      using errcode = 'P0001';
  end if;
  if exists (select 1 from public.ac_entry_completions c where c.ac_action_slip_id = new.ac_action_slip_id) then
    raise exception 'G-22: the Accounts entry of this Replacement Slip is complete and frozen'
      using errcode = 'P0001';
  end if;
  if new.cn_date > current_date or new.challan_date > current_date then
    raise exception 'G-22: CN / Challan dates cannot be in the future' using errcode = 'P0001';
  end if;
  if new.challan_no is not null and not new.requires_challan then
    raise exception 'G-22: this goods slip ships no goods; it takes no Challan (DEC-71)' using errcode = 'P0001';
  end if;
  if new.cn_no is not null and not new.requires_cn then
    raise exception 'G-22: this goods slip has no Issue CN; it takes no Credit Note (DEC-71)' using errcode = 'P0001';
  end if;

  -- DEC-85: values are computed from the item values, never typed.
  select * into v_vals from rms_private.ac_gs_values(new.ac_action_slip_id);
  if (new.cn_no is not null or new.challan_no is not null) and v_vals.items_missing > 0 then
    raise exception 'G-22: enter the Amount and Invoice Date of every item first (% item(s) missing, DEC-85)',
      v_vals.items_missing using errcode = 'P0001';
  end if;
  new.cn_value := case when new.cn_no is not null then v_vals.cn_value end;
  new.challan_value := case when new.challan_no is not null then v_vals.challan_value end;
  if new.cn_no is not null and new.cn_value is null then
    raise exception 'G-22: the CN value is zero; check the item amounts (DEC-85)' using errcode = 'P0001';
  end if;

  if new.cn_no is not null then
    perform pg_advisory_xact_lock(hashtext('ac_entry_cn_no:' || upper(btrim(new.cn_no))));
    select g.gs_no into v_other_gs
      from (select e.gs_id from public.ac_gs_entries e
             where upper(btrim(e.cn_no)) = upper(btrim(new.cn_no)) and e.gs_id <> new.gs_id
            union all
            select l.gs_id from public.ac_entry_lines l
             where upper(btrim(l.cn_no)) = upper(btrim(new.cn_no)) and l.gs_id <> new.gs_id) x
      join public.goods_slips g on g.id = x.gs_id
     limit 1;
    if found then
      raise exception 'G-22: CN No. % is already recorded on goods slip % (DEC-22)', new.cn_no, v_other_gs
        using errcode = 'P0001';
    end if;
    if exists (select 1 from public.credit_notes cn
                where upper(btrim(cn.cn_no)) = upper(btrim(new.cn_no))) then
      raise exception 'G-22: CN No. % is already recorded on a credit note (DEC-22)', new.cn_no
        using errcode = 'P0001';
    end if;
  end if;
  new.updated_at := now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 4. Management proposals: Send Repaired too
-- ---------------------------------------------------------------------------------------------
update public.system_settings
   set value = '["SEND_NEW", "SEND_REPAIRED", "ISSUE_CN"]'::jsonb,
       description = 'Store analysis: the actions a store may propose for pieces it sends for Management approval (e.g. Not Allowed pieces to be reversed). Management decides the final action.',
       source_ref = 'DEC-75, DEC-85'
 where key = 'store_analysis.management_proposals'
   and value = '["SEND_NEW", "ISSUE_CN"]'::jsonb;

-- ---------------------------------------------------------------------------------------------
-- 5. Product catalogue from items_new.csv
-- ---------------------------------------------------------------------------------------------
create or replace function rms_private.apply_product_catalogue_dec85()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ref   constant text := 'DEC-85';
  r       record;
  v_next  integer;
begin
  if not exists (select 1 from public.item_field_library
                  where field_group = 'ACTION' and code = 'SEND_NEW') then
    return false;
  end if;

  create temporary table if not exists pg_temp.dec85_cat (code text, name text, hazard boolean) on commit drop;
  create temporary table if not exists pg_temp.dec85_sub (cat text, code text, name text) on commit drop;
  create temporary table if not exists pg_temp.dec85_prod (cat text, sub text, name text, seq integer) on commit drop;
  create temporary table if not exists pg_temp.dec85_field (
    scope text, cat text, sub text, field_group text, code text, label text, sort_order integer,
    default_department text) on commit drop;
  create temporary table if not exists pg_temp.dec85_head (
    sub text, code text, label text, is_wastage boolean, requires_weight boolean,
    can_issue_to_store boolean, sort_order integer) on commit drop;
  create temporary table if not exists pg_temp.dec85_store (cat text, sub text, store text) on commit drop;
  truncate pg_temp.dec85_cat, pg_temp.dec85_sub, pg_temp.dec85_prod, pg_temp.dec85_field,
           pg_temp.dec85_head, pg_temp.dec85_store;

  insert into pg_temp.dec85_cat values ('THERMOMETER', 'Thermometer', true);
  insert into pg_temp.dec85_sub values
    ('THERMOMETER', 'DIGITAL_THERMOMETER', 'Digital Thermometer'),
    ('THERMOMETER', 'PRISMATIC_THERMOMETER', 'Prismatic Thermometer'),
    ('THERMOMETER', 'OVAL_THERMOMETER', 'Oval Thermometer');
  insert into pg_temp.dec85_prod values
    ('THERMOMETER', 'DIGITAL_THERMOMETER', 'DMT-102 Digital (with Beeper Alarm)', 1),
    ('THERMOMETER', 'DIGITAL_THERMOMETER', 'DMT-106A Candy Digital Thermometer (Bucket)', 2),
    ('THERMOMETER', 'DIGITAL_THERMOMETER', 'MT-401R Digital Fast Read', 3),
    ('THERMOMETER', 'DIGITAL_THERMOMETER', 'DMT-423 Flexible Digital Thermometer', 4),
    ('THERMOMETER', 'DIGITAL_THERMOMETER', 'DMT-437 Baby Digital Thermometer', 5),
    ('THERMOMETER', 'DIGITAL_THERMOMETER', 'DT-10 Digital Thermometer', 6),
    ('THERMOMETER', 'DIGITAL_THERMOMETER', 'DMT-425T Akutem Digital Thermometer', 7),
    ('THERMOMETER', 'DIGITAL_THERMOMETER', 'MT-201 Oval Digital Thermometer', 8),
    ('THERMOMETER', 'DIGITAL_THERMOMETER', 'DT-12 Digital Thermometer', 9),
    ('THERMOMETER', 'DIGITAL_THERMOMETER', 'ECO XL Mercury Free Thermometer', 10),
    ('THERMOMETER', 'DIGITAL_THERMOMETER', 'NT-Infra Infrared Non-Contact Thermometer', 11),
    ('THERMOMETER', 'PRISMATIC_THERMOMETER', 'A-01 Akutem Thermometer', 12),
    ('THERMOMETER', 'PRISMATIC_THERMOMETER', 'A-02 Dumark (Blister Pack)', 13),
    ('THERMOMETER', 'PRISMATIC_THERMOMETER', 'A-03 Optima (Inblister Pack)', 14),
    ('THERMOMETER', 'PRISMATIC_THERMOMETER', 'A-05 Rectal (Blister Pack)', 15),
    ('THERMOMETER', 'PRISMATIC_THERMOMETER', 'A-06 Veterinary (Blister Pack)', 16),
    ('THERMOMETER', 'OVAL_THERMOMETER', 'O-01 Oval Thermometers', 17);
  -- Categorization + Department Routing per sub-category; the suggested department per condition
  -- (DEC-78 configuration) follows the CSV hints "Waste Management (Wastage), Mercury Extraction
  -- (Inner Broken/Body Broken), Grading (Visually Ok)".
  insert into pg_temp.dec85_field values
    ('SUBCATEGORY', 'THERMOMETER', 'DIGITAL_THERMOMETER', 'CATEGORISATION', 'THD_VISUALLY_OK', 'Visually Ok', 10, null),
    ('SUBCATEGORY', 'THERMOMETER', 'DIGITAL_THERMOMETER', 'CATEGORISATION', 'THD_DIRTY_SCRATCHED', 'Dirty/Scratched', 20, null),
    ('SUBCATEGORY', 'THERMOMETER', 'DIGITAL_THERMOMETER', 'CATEGORISATION', 'THD_DAMAGED', 'Damaged', 30, null),
    ('SUBCATEGORY', 'THERMOMETER', 'DIGITAL_THERMOMETER', 'DEPARTMENT', 'REPAIR', null, 10, null),
    ('SUBCATEGORY', 'THERMOMETER', 'DIGITAL_THERMOMETER', 'DEPARTMENT', 'WASTE_MANAGEMENT', null, 20, null),
    ('SUBCATEGORY', 'THERMOMETER', 'PRISMATIC_THERMOMETER', 'CATEGORISATION', 'THP_VISUALLY_OK', 'Visually Ok', 10, 'GRADING'),
    ('SUBCATEGORY', 'THERMOMETER', 'PRISMATIC_THERMOMETER', 'CATEGORISATION', 'THP_BULB_BROKEN_WITHOUT_MERCURY', 'Bulb Broken without Mercury', 20, 'WASTE_MANAGEMENT'),
    ('SUBCATEGORY', 'THERMOMETER', 'PRISMATIC_THERMOMETER', 'CATEGORISATION', 'THP_BROKEN_WITH_MERCURY', 'Broken with Mercury', 30, 'MERCURY_EXTRACTION'),
    ('SUBCATEGORY', 'THERMOMETER', 'PRISMATIC_THERMOMETER', 'DEPARTMENT', 'WASTE_MANAGEMENT', null, 10, null),
    ('SUBCATEGORY', 'THERMOMETER', 'PRISMATIC_THERMOMETER', 'DEPARTMENT', 'MERCURY_EXTRACTION', null, 20, null),
    ('SUBCATEGORY', 'THERMOMETER', 'PRISMATIC_THERMOMETER', 'DEPARTMENT', 'GRADING', null, 30, null),
    ('SUBCATEGORY', 'THERMOMETER', 'OVAL_THERMOMETER', 'CATEGORISATION', 'THO_INNER_BROKEN', 'Inner Broken', 10, 'MERCURY_EXTRACTION'),
    ('SUBCATEGORY', 'THERMOMETER', 'OVAL_THERMOMETER', 'CATEGORISATION', 'THO_BODY_BROKEN', 'Body Broken', 20, 'MERCURY_EXTRACTION'),
    ('SUBCATEGORY', 'THERMOMETER', 'OVAL_THERMOMETER', 'CATEGORISATION', 'THO_VISUALLY_OK', 'Visually Ok', 30, 'GRADING'),
    ('SUBCATEGORY', 'THERMOMETER', 'OVAL_THERMOMETER', 'CATEGORISATION', 'THO_WASTAGE', 'Wastage', 40, 'WASTE_MANAGEMENT'),
    ('SUBCATEGORY', 'THERMOMETER', 'OVAL_THERMOMETER', 'DEPARTMENT', 'WASTE_MANAGEMENT', null, 10, null),
    ('SUBCATEGORY', 'THERMOMETER', 'OVAL_THERMOMETER', 'DEPARTMENT', 'MERCURY_EXTRACTION', null, 20, null),
    ('SUBCATEGORY', 'THERMOMETER', 'OVAL_THERMOMETER', 'DEPARTMENT', 'GRADING', null, 30, null),
    -- Final Actions: Allowed (Send New, Send Repaired) / Not Allowed; Issue CN for Management.
    ('CATEGORY', 'THERMOMETER', null, 'ACTION', 'SEND_NEW', null, 10, null),
    ('CATEGORY', 'THERMOMETER', null, 'ACTION', 'SEND_REPAIRED', null, 20, null),
    ('CATEGORY', 'THERMOMETER', null, 'ACTION', 'ISSUE_CN', null, 30, null),
    ('CATEGORY', 'THERMOMETER', null, 'ACTION', 'NOT_ALLOWED', null, 40, null);
  -- Receiving Back From Departments (Heads), per sub-category.
  insert into pg_temp.dec85_head values
    ('DIGITAL_THERMOMETER', 'THD_REPAIRED', 'Repaired', false, false, true, 10),
    ('DIGITAL_THERMOMETER', 'THD_FINISHED_GOODS', 'Finished Goods', false, false, true, 20),
    ('DIGITAL_THERMOMETER', 'THD_WASTAGE', 'Wastage', true, false, false, 30),
    ('PRISMATIC_THERMOMETER', 'THP_RECORD_MERCURY', 'Record Mercury (in Grams)', false, true, false, 110),
    ('PRISMATIC_THERMOMETER', 'THP_FINISHED_GOODS', 'Finished Goods', false, false, true, 120),
    ('PRISMATIC_THERMOMETER', 'THP_WASTAGE', 'Wastage', true, false, false, 130),
    ('PRISMATIC_THERMOMETER', 'THP_NON_REPAIRABLE_LOOSE', 'Non-Repairable (Loose)', false, false, false, 140),
    ('PRISMATIC_THERMOMETER', 'THP_NON_REPAIRABLE_HARD', 'Non-Repairable (Hard)', false, false, false, 150),
    ('PRISMATIC_THERMOMETER', 'THP_REPAIRABLE_MERCURY_CRACK', 'Repairable (Mercury Crack)', false, false, false, 160),
    ('PRISMATIC_THERMOMETER', 'THP_REPAIRABLE_SLIP', 'Repairable (Slip)', false, false, false, 170),
    ('OVAL_THERMOMETER', 'THO_RECORD_MERCURY', 'Record Mercury (in Grams)', false, true, false, 210),
    ('OVAL_THERMOMETER', 'THO_FINISHED_GOODS', 'Finished Goods', false, false, true, 220),
    ('OVAL_THERMOMETER', 'THO_WASTAGE', 'Wastage', true, false, false, 230),
    ('OVAL_THERMOMETER', 'THO_NON_REPAIRABLE_LOOSE', 'Non-Repairable (Loose)', false, false, false, 240),
    ('OVAL_THERMOMETER', 'THO_NON_REPAIRABLE_HARD', 'Non-Repairable (Hard)', false, false, false, 250),
    ('OVAL_THERMOMETER', 'THO_REPAIRABLE_MERCURY_CRACK', 'Repairable (Mercury Crack)', false, false, false, 260),
    ('OVAL_THERMOMETER', 'THO_REPAIRABLE_SLIP', 'Repairable (Slip)', false, false, false, 270);
  insert into pg_temp.dec85_store values
    ('THERMOMETER', 'DIGITAL_THERMOMETER', 'DT'),
    ('THERMOMETER', 'PRISMATIC_THERMOMETER', 'OP'),
    ('THERMOMETER', 'OVAL_THERMOMETER', 'OP');

  -- Departments of the list (shared codes) ------------------------------------------------------
  insert into public.item_field_library
    (field_group, code, label, sort_order, is_active, is_wastage, source_ref)
  values
    ('DEPARTMENT', 'REPAIR',             'Technician',         10, true, false, v_ref),
    ('DEPARTMENT', 'MERCURY_EXTRACTION', 'Mercury Extraction', 20, true, false, v_ref),
    ('DEPARTMENT', 'GRADING',            'Grading',            30, true, false, v_ref),
    ('DEPARTMENT', 'WASTE_MANAGEMENT',   'Waste Management',   40, true, true,  v_ref)
  on conflict (field_group, code) do update
     set label = excluded.label, sort_order = excluded.sort_order, is_active = true,
         is_wastage = excluded.is_wastage, source_ref = excluded.source_ref;

  -- Conditions (each sub-category its own codes) + suggested department.
  insert into public.item_field_library
    (field_group, code, label, sort_order, is_active, is_wastage, source_ref, default_department_id)
  select 'CATEGORISATION', f.code, f.label, f.sort_order, true, false, v_ref, d.id
    from pg_temp.dec85_field f
    left join public.item_field_library d on d.field_group = 'DEPARTMENT' and d.code = f.default_department
   where f.field_group = 'CATEGORISATION'
  on conflict (field_group, code) do update
     set label = excluded.label, sort_order = excluded.sort_order, is_active = true,
         source_ref = excluded.source_ref, default_department_id = excluded.default_department_id;

  update public.item_field_library
     set is_active = true
   where not is_active and field_group = 'ACTION'
     and code in (select code from pg_temp.dec85_field where field_group = 'ACTION');

  -- Received-back heads -------------------------------------------------------------------------
  insert into public.department_outcome_heads
    (code, label, description, is_wastage, returns_to_routing, forces_not_allowed,
     requires_weight, can_issue_to_store, sort_order, is_active, destination_location_code)
  select h.code, h.label,
         s.name || ': ' || h.label
           || case when h.can_issue_to_store then ' (ready sellable: may be issued to the Main Store)' else '' end,
         h.is_wastage, false, false, h.requires_weight, h.can_issue_to_store, h.sort_order, true, null
    from pg_temp.dec85_head h
    join pg_temp.dec85_sub s on s.code = h.sub
  on conflict (code) do update
     set label = excluded.label, description = excluded.description,
         is_wastage = excluded.is_wastage, returns_to_routing = false, forces_not_allowed = false,
         requires_weight = excluded.requires_weight, can_issue_to_store = excluded.can_issue_to_store,
         sort_order = excluded.sort_order, is_active = true, destination_location_code = null;

  -- Waste Management: no receiving (DEC-81 user answer kept).
  update public.system_settings
     set value = (select jsonb_agg(distinct x order by x)
                    from jsonb_array_elements_text(value || '["WASTE_MANAGEMENT"]'::jsonb) x)
   where key = 'department.no_work_codes' and jsonb_typeof(value) = 'array'
     and not (value ? 'WASTE_MANAGEMENT');

  -- Categories + sub-categories ------------------------------------------------------------------
  insert into public.product_categories
    (code, name, requires_full_opening, supports_battery, supports_dismantling, hazard_capable, is_active)
  select code, name, false, false, false, hazard, true from pg_temp.dec85_cat
  on conflict (code) do update
     set name = excluded.name, requires_full_opening = false, supports_battery = false,
         supports_dismantling = false, hazard_capable = excluded.hazard_capable, is_active = true;

  insert into public.product_subcategories (category_id, code, name, is_active)
  select c.id, s.code, s.name, true
    from pg_temp.dec85_sub s join public.product_categories c on c.code = s.cat
  on conflict (category_id, code) do update set name = excluded.name, is_active = true;

  -- Remove everything else: deleted when unused, deactivated when history references it -----------
  for r in
    select p.id from public.products p
      join public.product_categories c on c.id = p.category_id
      left join public.product_subcategories s on s.id = p.subcategory_id
     where not exists (select 1 from pg_temp.dec85_prod d
                        where d.cat = c.code and d.sub is not distinct from s.code and d.name = p.name)
  loop
    begin
      delete from public.item_field_assignments where product_id = r.id;
      delete from public.product_pack_sizes where product_id = r.id;
      delete from public.stock_items where product_id = r.id;
      delete from public.products where id = r.id;
    exception when foreign_key_violation then
      update public.products set is_active = false where id = r.id and is_active;
      delete from public.item_field_assignments where product_id = r.id;
    end;
  end loop;

  delete from public.item_field_assignments a
   where a.category_id in (select c.id from public.product_categories c
                            where c.code not in (select code from pg_temp.dec85_cat))
      or a.subcategory_id in (select s.id from public.product_subcategories s
                                join public.product_categories c on c.id = s.category_id
                               where (c.code, s.code) not in (select cat, code from pg_temp.dec85_sub));
  delete from public.intermediate_store_category_map m
   where m.category_id in (select c.id from public.product_categories c
                            where c.code not in (select code from pg_temp.dec85_cat))
      or m.subcategory_id in (select s.id from public.product_subcategories s
                                join public.product_categories c on c.id = s.category_id
                               where (c.code, s.code) not in (select cat, code from pg_temp.dec85_sub));
  delete from public.department_outcome_head_categories m
   where m.category_id in (select c.id from public.product_categories c
                            where c.code not in (select code from pg_temp.dec85_cat))
      or m.subcategory_id in (select s.id from public.product_subcategories s
                                join public.product_categories c on c.id = s.category_id
                               where (c.code, s.code) not in (select cat, code from pg_temp.dec85_sub));

  for r in
    select s.id from public.product_subcategories s
      join public.product_categories c on c.id = s.category_id
     where (c.code, s.code) not in (select cat, code from pg_temp.dec85_sub)
  loop
    begin
      delete from public.product_subcategories where id = r.id;
    exception when foreign_key_violation then
      update public.product_subcategories set is_active = false where id = r.id and is_active;
    end;
  end loop;

  for r in
    select c.id from public.product_categories c
     where c.code not in (select code from pg_temp.dec85_cat)
  loop
    begin
      delete from public.product_categories where id = r.id;
    exception when foreign_key_violation then
      update public.product_categories set is_active = false where id = r.id and is_active;
    end;
  end loop;

  -- Conditions and departments that are not listed (conditions first: their suggested department
  -- may be one of the departments).
  update public.item_field_library l
     set is_active = false
   where l.field_group in ('CATEGORISATION', 'DEPARTMENT') and l.is_active
     and l.code not in (select f.code from pg_temp.dec85_field f where f.field_group = l.field_group);
  update public.item_field_library l
     set default_department_id = null
   where l.default_department_id in (select d.id from public.item_field_library d
                                      where d.field_group = 'DEPARTMENT' and not d.is_active);
  delete from public.item_field_assignments a
   where a.field_id in (select l.id from public.item_field_library l
                         where l.field_group in ('CATEGORISATION', 'DEPARTMENT') and not l.is_active);
  for r in
    select l.id from public.item_field_library l
     where l.field_group in ('CATEGORISATION', 'DEPARTMENT') and not l.is_active
     order by (l.field_group = 'DEPARTMENT'), l.code
  loop
    begin
      delete from public.item_field_library where id = r.id;
    exception when foreign_key_violation then
      null;  -- referenced by history: stays, inactive
    end;
  end loop;

  -- Received-back heads that are not listed.
  update public.department_outcome_heads h
     set is_active = false
   where h.is_active and h.code not in (select code from pg_temp.dec85_head);
  delete from public.department_outcome_head_categories m
   where m.outcome_head_id in (select id from public.department_outcome_heads where not is_active);
  for r in select h.id from public.department_outcome_heads h where not h.is_active loop
    begin
      delete from public.department_outcome_heads where id = r.id;
    exception when foreign_key_violation then
      null;  -- referenced by receipts: stays, inactive
    end;
  end loop;

  -- Products of the list (codes continue the ITM-nnnnn series; ITM-00001 on an empty table) -------
  for r in
    select d.name, c.id as cat_id, s.id as sub_id
      from pg_temp.dec85_prod d
      join public.product_categories c on c.code = d.cat
      join public.product_subcategories s on s.category_id = c.id and s.code = d.sub
     order by d.seq
  loop
    update public.products
       set subcategory_id = r.sub_id, is_active = true
     where category_id = r.cat_id and name = r.name
       and (subcategory_id, is_active) is distinct from (r.sub_id, true);
    if not exists (select 1 from public.products where category_id = r.cat_id and name = r.name) then
      select coalesce(max(substring(code from '^ITM-([0-9]+)$')::integer), 0) + 1 into v_next
        from public.products;
      insert into public.products (code, name, category_id, subcategory_id, uom)
      values ('ITM-' || lpad(v_next::text, 5, '0'), r.name, r.cat_id, r.sub_id, 'PCS');
    end if;
  end loop;

  -- Assignments: exactly the list ----------------------------------------------------------------
  create temporary table if not exists pg_temp.dec85_asg (
    scope text, category_id uuid, subcategory_id uuid, field_id uuid, field_group text,
    sort_order integer) on commit drop;
  truncate pg_temp.dec85_asg;
  insert into pg_temp.dec85_asg
  select f.scope,
         case when f.scope = 'CATEGORY' then c.id end,
         case when f.scope = 'SUBCATEGORY' then s.id end,
         l.id, f.field_group, f.sort_order
    from pg_temp.dec85_field f
    join public.product_categories c on c.code = f.cat
    left join public.product_subcategories s on s.category_id = c.id and s.code = f.sub
    join public.item_field_library l on l.field_group = f.field_group and l.code = f.code;

  delete from public.item_field_assignments a
   where (a.category_id in (select c.id from public.product_categories c
                             where c.code in (select code from pg_temp.dec85_cat))
          or a.subcategory_id in (select s.id from public.product_subcategories s
                                    join public.product_categories c on c.id = s.category_id
                                   where c.code in (select code from pg_temp.dec85_cat))
          or a.product_id in (select p.id from public.products p
                                join public.product_categories c on c.id = p.category_id
                               where c.code in (select code from pg_temp.dec85_cat)))
     and not exists (
       select 1 from pg_temp.dec85_asg d
        where d.scope = a.scope_type and d.field_id = a.field_id and a.is_included
          and d.sort_order = a.sort_order
          and d.category_id is not distinct from a.category_id
          and d.subcategory_id is not distinct from a.subcategory_id);

  insert into public.item_field_assignments
    (field_id, field_group, scope_type, category_id, subcategory_id, is_included, sort_order)
  select d.field_id, d.field_group, d.scope, d.category_id, d.subcategory_id, true, d.sort_order
    from pg_temp.dec85_asg d
  on conflict (scope_type, scope_id, field_id) do nothing;

  -- Head map (sub-category scope) -------------------------------------------------------------------
  delete from public.department_outcome_head_categories m
   where m.category_id in (select c.id from public.product_categories c
                            where c.code in (select code from pg_temp.dec85_cat))
      or m.subcategory_id in (select s.id from public.product_subcategories s
                                join public.product_categories c on c.id = s.category_id
                               where c.code in (select code from pg_temp.dec85_cat));
  insert into public.department_outcome_head_categories (outcome_head_id, category_id, subcategory_id)
  select oh.id, null, s.id
    from pg_temp.dec85_head h
    join public.department_outcome_heads oh on oh.code = h.code
    join public.product_subcategories s on s.code = h.sub
    join public.product_categories c on c.id = s.category_id and c.code = 'THERMOMETER';

  -- Intermediate stores ---------------------------------------------------------------------------
  delete from public.intermediate_store_category_map m
   where m.category_id in (select c.id from public.product_categories c
                            where c.code in (select code from pg_temp.dec85_cat))
      or m.subcategory_id in (select s.id from public.product_subcategories s
                                join public.product_categories c on c.id = s.category_id
                               where c.code in (select code from pg_temp.dec85_cat));
  insert into public.intermediate_store_category_map (store_id, category_id, subcategory_id)
  select st.id, case when m.sub is null then c.id end, s.id
    from pg_temp.dec85_store m
    join public.intermediate_stores st on st.code = m.store
    join public.product_categories c on c.code = m.cat
    left join public.product_subcategories s on s.category_id = c.id and s.code = m.sub;

  drop table pg_temp.dec85_asg, pg_temp.dec85_cat, pg_temp.dec85_sub, pg_temp.dec85_prod,
             pg_temp.dec85_field, pg_temp.dec85_head, pg_temp.dec85_store;
  return true;
end;
$$;
revoke all on function rms_private.apply_product_catalogue_dec85() from public, anon, authenticated;
comment on function rms_private.apply_product_catalogue_dec85() is
  'DEC-85: replaces the product catalogue and its masters with items_new.csv (idempotent; false = library not seeded yet, nothing done).';

select rms_private.apply_product_catalogue_dec85();
