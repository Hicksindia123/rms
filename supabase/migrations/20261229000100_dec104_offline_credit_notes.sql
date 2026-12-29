-- =============================================================================
-- DEC-104 (user request 2026-12-29): Credit Note and Challan of an offline goods slip are
-- independent, and the Credit Note is computed on a CN Review Sheet from the GP sheet.
--
--   1. one CN number, one Credit Note: rms_private.cn_no_holder over every CN table
--   2. GP names -> RMS party / product (exact name automatically, everything else confirmed)
--   3. the review calculation (rms_private.gs_cn_review_lines): ONE function for preview and issue
--   4. gs_credit_notes + lines: immutable snapshot, written only by rms_private.issue_gs_credit_note
--   5. Accounts completes the goods part with the Challan; the CN is issued before or after it.
--      Closure still needs the CN (checklist row GS_CN_ISSUED).
--   6. GP auto refresh (setting invoice_finder.auto_refresh, worker job)
-- =============================================================================

create or replace function rms_private.norm_key(p text)
returns text language sql immutable strict parallel safe set search_path = ''
as $$ select upper(btrim(regexp_replace(p, '\s+', ' ', 'g'))) $$;
revoke all on function rms_private.norm_key(text) from public, anon, authenticated;
grant execute on function rms_private.norm_key(text) to rms_api;

-- ---------------------------------------------------------------------------------------------
-- 1. GP name mapping
-- ---------------------------------------------------------------------------------------------
create table public.gp_party_map (
  party_key    text primary key check (length(party_key) between 1 and 300),
  party_id     uuid not null references public.parties (id) on delete restrict,
  created_by   uuid default rms_private.current_actor() references public.profiles (id) on delete restrict,
  created_at   timestamptz not null default now()
);
create index gp_party_map_party_idx on public.gp_party_map (party_id);
create index gp_party_map_created_by_idx on public.gp_party_map (created_by);
comment on table public.gp_party_map is
  'DEC-104: a client name of the GP sheet confirmed by Accounts as one RMS party (never guessed).';

create table public.gp_product_map (
  product_key  text primary key check (length(product_key) between 1 and 300),
  product_id   uuid not null references public.products (id) on delete restrict,
  created_by   uuid default rms_private.current_actor() references public.profiles (id) on delete restrict,
  created_at   timestamptz not null default now()
);
create index gp_product_map_product_idx on public.gp_product_map (product_id);
create index gp_product_map_created_by_idx on public.gp_product_map (created_by);
comment on table public.gp_product_map is
  'DEC-104: a product name of the GP sheet confirmed by Accounts as one RMS product (never guessed).';

create index parties_norm_name_idx on public.parties (rms_private.norm_key(name));
create index products_norm_name_idx on public.products (rms_private.norm_key(name));
create index products_norm_code_idx on public.products (rms_private.norm_key(code));

-- Exact name = automatic, but only when one RMS record has it and nobody mapped it elsewhere.
create or replace function rms_private.gp_party_keys(p_party_id uuid)
returns setof text language sql stable security definer set search_path = ''
as $$
  select m.party_key from public.gp_party_map m where m.party_id = p_party_id
  union
  select k.key
    from (select rms_private.norm_key(p.name) as key from public.parties p where p.id = p_party_id) k
   where not exists (select 1 from public.gp_party_map m where m.party_key = k.key)
     and (select count(*) from public.parties q where rms_private.norm_key(q.name) = k.key) = 1
$$;

create or replace function rms_private.gp_product_keys(p_product_id uuid)
returns setof text language sql stable security definer set search_path = ''
as $$
  select m.product_key from public.gp_product_map m where m.product_id = p_product_id
  union
  select k.key
    from (select rms_private.norm_key(p.code) as key from public.products p where p.id = p_product_id
          union
          select rms_private.norm_key(p.name) from public.products p where p.id = p_product_id) k
   where k.key is not null
     and not exists (select 1 from public.gp_product_map m where m.product_key = k.key)
     and (select count(*) from public.products q
           where rms_private.norm_key(q.name) = k.key or rms_private.norm_key(q.code) = k.key) = 1
$$;
revoke all on function rms_private.gp_party_keys(uuid), rms_private.gp_product_keys(uuid)
  from public, anon, authenticated;
grant execute on function rms_private.gp_party_keys(uuid), rms_private.gp_product_keys(uuid) to rms_api;

-- ---------------------------------------------------------------------------------------------
-- 2. Credit note tables
-- ---------------------------------------------------------------------------------------------
create table public.gs_credit_notes (
  id                 uuid primary key default gen_random_uuid(),
  gs_id              uuid not null unique references public.goods_slips (id) on delete restrict,
  ac_action_slip_id  uuid not null references public.ac_action_slips (id) on delete restrict,
  cn_no              text not null check (btrim(cn_no) <> '' and length(cn_no) <= 60),
  cn_date            date not null,
  party_id           uuid references public.parties (id) on delete restrict,
  party_name         text not null,
  state_code         text not null,
  is_inter_state     boolean not null,
  taxable_value      numeric(14,2) not null check (taxable_value > 0),
  cgst_amount        numeric(14,2) not null check (cgst_amount >= 0),
  sgst_amount        numeric(14,2) not null check (sgst_amount >= 0),
  igst_amount        numeric(14,2) not null check (igst_amount >= 0),
  total_value        numeric(14,2) not null,
  issued_by          uuid not null references public.profiles (id) on delete restrict,
  issued_at          timestamptz not null default now(),
  constraint gs_credit_notes_total check (total_value = taxable_value + cgst_amount + sgst_amount + igst_amount),
  constraint gs_credit_notes_tax_split check (case when is_inter_state then cgst_amount = 0 and sgst_amount = 0
                                                   else igst_amount = 0 end)
);
create unique index gs_credit_notes_cn_no on public.gs_credit_notes (upper(btrim(cn_no)));
create index gs_credit_notes_slip_idx on public.gs_credit_notes (ac_action_slip_id);
create index gs_credit_notes_party_idx on public.gs_credit_notes (party_id);
create index gs_credit_notes_issued_by_idx on public.gs_credit_notes (issued_by);
comment on table public.gs_credit_notes is
  'DEC-104: the one Credit Note of an offline goods slip, value incl. GST computed on the CN Review Sheet. Immutable.';

create table public.gs_credit_note_lines (
  id                 uuid primary key default gen_random_uuid(),
  credit_note_id     uuid not null references public.gs_credit_notes (id) on delete restrict,
  gs_item_id         uuid not null references public.gs_items (id) on delete restrict,
  line_no            integer not null,
  product_id         uuid references public.products (id) on delete restrict,
  product_code       text,
  product_name       text not null,
  qty                integer not null check (qty > 0),
  rate_source        text not null check (rate_source in ('GP_LATEST', 'GP_CHOSEN', 'MANUAL')),
  rate_reason        text,
  source_import_id   uuid,
  source_line_key    text,
  source_bill_no     text,
  source_bill_date   date,
  source_party_name  text,
  source_product_name text,
  rate               numeric(18,7) not null check (rate > 0),
  discount_pct       numeric(7,3) not null default 0,
  net_rate           numeric(18,7) not null check (net_rate > 0),
  taxable_value      numeric(14,2) not null check (taxable_value > 0),
  gst_pct            numeric(5,2) not null check (gst_pct between 0 and 100),
  gst_basis          text not null,
  cgst_amount        numeric(14,2) not null,
  sgst_amount        numeric(14,2) not null,
  igst_amount        numeric(14,2) not null,
  total_value        numeric(14,2) not null check (total_value = taxable_value + cgst_amount + sgst_amount + igst_amount),
  warnings           text[] not null default '{}',
  unique (credit_note_id, gs_item_id),
  constraint gs_credit_note_lines_source check (rate_source = 'GP_LATEST' or rate_reason is not null)
);
create index gs_credit_note_lines_item_idx on public.gs_credit_note_lines (gs_item_id);
create index gs_credit_note_lines_product_idx on public.gs_credit_note_lines (product_id);
comment on table public.gs_credit_note_lines is
  'DEC-104: calculation snapshot per item (GP invoice, rate, discount, GST). Later GP refreshes never change it.';

-- Accounts' audited choice where the GP sheet alone cannot decide the rate.
create table public.gs_cn_rate_choices (
  gs_item_id     uuid primary key references public.gs_items (id) on delete restrict,
  line_key       text,
  manual_rate    numeric(14,4) check (manual_rate > 0),
  manual_gst_pct numeric(5,2) check (manual_gst_pct between 0 and 100),
  reason         text not null check (length(btrim(reason)) between 5 and 500),
  chosen_by      uuid default rms_private.current_actor() references public.profiles (id) on delete restrict,
  updated_at     timestamptz not null default now(),
  constraint gs_cn_rate_choices_one check (
    (line_key is not null and manual_rate is null and manual_gst_pct is null)
    or (line_key is null and manual_rate is not null and manual_gst_pct is not null))
);
create index gs_cn_rate_choices_by_idx on public.gs_cn_rate_choices (chosen_by);

create or replace function rms_private.gs_cn_rate_choices_guard()
returns trigger language plpgsql set search_path = ''
as $$
declare v_item uuid := coalesce(new.gs_item_id, old.gs_item_id);
begin
  if not coalesce(rms_private.user_holds_permission(rms_private.current_actor(), 'ac_entry', 'edit'), false) then
    raise exception 'G-22: only Accounts chooses a Credit Note rate (ac_entry.edit)' using errcode = '42501';
  end if;
  if exists (select 1 from public.gs_credit_notes c join public.gs_items i on i.gs_id = c.gs_id where i.id = v_item) then
    raise exception 'G-22: the Credit Note of this goods slip is issued; its rates are frozen' using errcode = 'P0001';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  new.chosen_by := rms_private.current_actor();
  return new;
end $$;
create trigger gs_cn_rate_choices_guard before insert or update or delete on public.gs_cn_rate_choices
  for each row execute function rms_private.gs_cn_rate_choices_guard();

create or replace function rms_private.insert_only_guard()
returns trigger language plpgsql set search_path = ''
as $$ begin
  raise exception 'G-22: an issued Credit Note is never changed or deleted' using errcode = '42501';
end $$;
create trigger gs_credit_notes_immutable before update or delete on public.gs_credit_notes
  for each row execute function rms_private.insert_only_guard();
create trigger gs_credit_note_lines_immutable before update or delete on public.gs_credit_note_lines
  for each row execute function rms_private.insert_only_guard();
revoke all on function rms_private.insert_only_guard(), rms_private.gs_cn_rate_choices_guard()
  from public, anon, authenticated;

do $$
declare t text;
begin
  foreach t in array array['gp_party_map', 'gp_product_map', 'gs_credit_notes', 'gs_credit_note_lines', 'gs_cn_rate_choices'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for all to rms_api using (true) with check (true)', t || '_api_all', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    perform rms_private.attach_standard_triggers(format('public.%I', t)::regclass);
  end loop;
end $$;
revoke all on public.gs_credit_notes, public.gs_credit_note_lines from rms_api;
grant select on public.gs_credit_notes, public.gs_credit_note_lines to rms_api;   -- written by the locked function only
grant select, insert, update, delete on public.gp_party_map, public.gp_product_map, public.gs_cn_rate_choices to rms_api;

-- ---------------------------------------------------------------------------------------------
-- 3. One CN number = one Credit Note (DEC-22 extended to every CN of the app)
--    The Invoice Finder calculation sheets are a free tool without a goods slip link; a CN worked
--    out there may be recorded here, so they are not part of the check.
-- ---------------------------------------------------------------------------------------------
create or replace function rms_private.cn_no_holder(
  p_cn_no text, p_gs_id uuid default null, p_credit_note_id uuid default null, p_return_id uuid default null)
returns text language plpgsql security definer set search_path = ''
as $$
declare v_key text := upper(btrim(p_cn_no)); v_holder text;
begin
  if v_key is null or v_key = '' then return null; end if;
  perform pg_advisory_xact_lock(hashtext('ac_entry_cn_no:' || v_key));
  select x.holder into v_holder from (
    select g.gs_no as holder from public.gs_credit_notes c join public.goods_slips g on g.id = c.gs_id
     where upper(btrim(c.cn_no)) = v_key and c.gs_id is distinct from p_gs_id
    union all
    select g.gs_no from public.ac_gs_entries e join public.goods_slips g on g.id = e.gs_id
     where upper(btrim(e.cn_no)) = v_key and e.gs_id is distinct from p_gs_id
    union all
    select g.gs_no from public.ac_entry_lines e join public.goods_slips g on g.id = e.gs_id
     where upper(btrim(e.cn_no)) = v_key and e.gs_id is distinct from p_gs_id
    union all
    select 'credit note ' || c.cn_no from public.credit_notes c
     where upper(btrim(c.cn_no)) = v_key and c.id is distinct from p_credit_note_id
    union all
    select 'E-Commerce return ' || r.return_no from public.ecommerce_refund_credit_notes c
      join public.ecommerce_returns r on r.id = c.return_id
     where upper(btrim(c.cn_no)) = v_key and c.return_id is distinct from p_return_id) x
   limit 1;
  return v_holder;
end $$;
revoke all on function rms_private.cn_no_holder(text, uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function rms_private.cn_no_holder(text, uuid, uuid, uuid) to rms_api;

create or replace function rms_private.cn_no_unique_guard()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare v_holder text; r jsonb := to_jsonb(new);
begin
  if new.cn_no is null then return new; end if;
  if tg_op = 'UPDATE' and new.cn_no is not distinct from old.cn_no then return new; end if;
  v_holder := rms_private.cn_no_holder(new.cn_no, (r->>'gs_id')::uuid,
    case when tg_table_name = 'credit_notes' then (r->>'id')::uuid end, (r->>'return_id')::uuid);
  if v_holder is not null then
    raise exception 'VOUCHER_NUMBER_TAKEN: CN No. % is already recorded on % (DEC-22)', new.cn_no, v_holder using errcode = 'P0001';
  end if;
  return new;
end $$;
revoke all on function rms_private.cn_no_unique_guard() from public, anon, authenticated;
create trigger zz_cn_no_unique before insert or update of cn_no on public.credit_notes
  for each row execute function rms_private.cn_no_unique_guard();
create trigger zz_cn_no_unique before insert or update of cn_no on public.ac_entry_lines
  for each row execute function rms_private.cn_no_unique_guard();
create trigger zz_cn_no_unique before insert on public.ecommerce_refund_credit_notes
  for each row execute function rms_private.cn_no_unique_guard();
create trigger zz_cn_no_unique before insert on public.gs_credit_notes
  for each row execute function rms_private.cn_no_unique_guard();

-- ---------------------------------------------------------------------------------------------
-- 4. CN Review Sheet: quantity from the approved slip, rate from the party's latest GP invoice of
--    the product on / before the goods slip date, net of that invoice's discount (user answer 2).
-- ---------------------------------------------------------------------------------------------
create or replace function rms_private.gs_cn_header(p_slip_id uuid)
returns table (gs_id uuid, gs_date date, party_id uuid, party_name text, state_code text, is_inter_state boolean)
language sql stable security definer set search_path = ''
as $$
  select g.id, coalesce(g.gate_entry_date, (g.created_at at time zone 'Asia/Kolkata')::date),
         g.party_id, p.name, s.code,
         s.code is distinct from (select x.value #>> '{}' from public.system_settings x where x.key = 'company_state_code')
    from public.ac_action_slips a
    join public.goods_slips g on g.id = a.gs_id
    left join public.parties p on p.id = g.party_id
    left join public.states s on s.id = coalesce(g.state_id, p.state_id)
   where a.id = p_slip_id
$$;

create or replace function rms_private.gs_cn_review_lines(p_slip_id uuid)
returns table (
  gs_item_id uuid, line_no integer, product_id uuid, product_code text, product_name text, qty integer,
  rate_source text, rate_reason text, import_id uuid, line_key text, bill_no text, bill_date date,
  gp_party_name text, gp_product_name text, rate numeric, discount_pct numeric, net_rate numeric,
  gst_pct numeric, gst_basis text, purchased_qty numeric,
  taxable_value numeric, cgst_amount numeric, sgst_amount numeric, igst_amount numeric, total_value numeric,
  problem text, warnings text[], candidates jsonb)
language sql stable security definer set search_path = ''
as $$
  with h as (select * from rms_private.gs_cn_header(p_slip_id)),
  imp as (select i.id from public.invoice_finder_imports i where i.status = 'ACTIVE'),
  need as (
    select e.gs_item_id, sum(e.qty)::integer as qty
      from public.ac_entry_lines e
     where e.ac_action_slip_id = p_slip_id and e.requires_cn
     group by e.gs_item_id),
  party_keys as materialized (
    select f.party_key from h cross join lateral rms_private.gp_party_keys(h.party_id) k(key)
      join public.invoice_finder_parties f on f.party_key = k.key and f.import_id = (select id from imp)),
  item as (
    select n.gs_item_id, n.qty, gi.line_no, gi.product_id,
           coalesce(gi.product_code_snapshot, pr.code) as product_code,
           coalesce(gi.product_name_snapshot, pr.name, 'Item') as product_name,
           array(select rms_private.gp_product_keys(gi.product_id)) as keys
      from need n
      join public.gs_items gi on gi.id = n.gs_item_id
      left join public.products pr on pr.id = gi.product_id),
  inv as materialized (                          -- every invoice line of the party + product up to the GS date
    select i.gs_item_id, l.*,
           l.rate * (100 - coalesce(l.discount_pct, 0)) / 100 as net,
           coalesce(m.gst_pct, l.gst_pct) as gst,
           case when m.gst_pct is not null then 'MANUAL' else l.gst_basis end as basis
      from item i cross join h
      join public.invoice_finder_lines l
        on l.import_id = (select id from imp) and l.product_key = any(i.keys)
       and l.party_key in (select party_key from party_keys) and l.bill_date <= h.gs_date
      left join public.invoice_finder_gst_rates m
        on m.product_key = l.product_key and m.period_start is not distinct from l.gst_period_start),
  priced as (select * from inv where inv.net > 0),
  latest as (
    select p.gs_item_id, max(p.bill_date) as on_date from priced p group by p.gs_item_id),
  picked as (
    select i.*, c.line_key as c_key, c.manual_rate, c.manual_gst_pct, c.reason,
           lt.on_date,
           (select count(distinct round(p.net, 7)) from priced p
             where p.gs_item_id = i.gs_item_id and p.bill_date = lt.on_date) as rates_on_date,
           (select max(v.bill_date) from inv v where v.gs_item_id = i.gs_item_id) as last_any,
           (select sum(v.quantity) from inv v where v.gs_item_id = i.gs_item_id) as purchased,
           exists (select 1 from public.invoice_finder_lines l
                    where l.import_id = (select id from imp) and l.product_key = any(i.keys)) as product_known
      from item i
      left join public.gs_cn_rate_choices c on c.gs_item_id = i.gs_item_id
      left join latest lt on lt.gs_item_id = i.gs_item_id),
  src as (
    select k.*, s.import_id as s_import, s.line_key as s_key, s.bill_no as s_bill, s.bill_date as s_date,
           s.party_name as s_party, s.product_name as s_product, s.flags as s_flags,
           case when k.manual_rate is not null then 'MANUAL' when s.line_key = k.c_key then 'GP_CHOSEN'
                when s.line_key is not null then 'GP_LATEST' end as source,
           coalesce(k.manual_rate, s.rate) as use_rate,
           case when k.manual_rate is not null then 0 else coalesce(s.discount_pct, 0) end as use_disc,
           coalesce(k.manual_rate, s.net) as use_net,
           coalesce(k.manual_gst_pct, s.gst) as use_gst,
           case when k.manual_rate is not null then 'MANUAL' else s.basis end as use_basis
      from picked k
      left join lateral (
        select p.* from priced p
         where p.gs_item_id = k.gs_item_id and k.manual_rate is null
           and (p.line_key = k.c_key or p.bill_date = k.on_date)
         order by (p.line_key = k.c_key) desc nulls last, p.bill_date desc, p.bill_no desc, p.source_row desc
         limit 1) s on true),
  verdict as (
    select s.*, h.is_inter_state,
           case
             when h.state_code is null then 'STATE_MISSING'
             when s.source = 'MANUAL' then null
             when not exists (select 1 from imp) then 'GP_NOT_LOADED'
             when not exists (select 1 from party_keys) then 'PARTY_NOT_MATCHED'
             when not s.product_known then 'PRODUCT_NOT_MATCHED'
             when s.last_any is null then 'NO_INVOICE'
             when s.source is null then 'NO_RATE'
             when s.source = 'GP_LATEST' and s.rates_on_date > 1 then 'RATE_CONFLICT'
             when s.use_gst is null then 'GST_MISSING'
           end as problem
      from src s cross join h),
  money as (
    select v.*, round(v.qty * v.use_net, 2) as taxable
      from verdict v)
  select m.gs_item_id, m.line_no, m.product_id, m.product_code, m.product_name, m.qty,
         m.source, m.reason, m.s_import, m.s_key, m.s_bill, m.s_date, m.s_party, m.s_product,
         m.use_rate, m.use_disc::numeric, round(m.use_net, 7), m.use_gst, m.use_basis, m.purchased,
         a.taxable, a.cgst, a.sgst, a.igst, a.taxable + a.cgst + a.sgst + a.igst,
         m.problem,
         array_remove(array[
           case when m.purchased is not null and m.qty > m.purchased then 'QTY_ABOVE_PURCHASE' end,
           case when m.source like 'GP%' and m.last_any > m.s_date then 'LATER_INVOICE_EXISTS' end,
           case when 'VALUE_MISMATCH' = any(m.s_flags) then 'GP_VALUE_MISMATCH' end,
           case when m.source = 'MANUAL' then 'MANUAL_RATE' end], null),
         coalesce((select jsonb_agg(to_jsonb(c)) from (
           select p.line_key, p.bill_no, p.bill_date, p.product_name, p.quantity, p.rate,
                  coalesce(p.discount_pct, 0) as discount_pct, round(p.net, 4) as net_rate, p.gst as gst_pct
             from priced p where p.gs_item_id = m.gs_item_id
            order by p.bill_date desc, p.bill_no desc, p.source_row desc limit 10) c), '[]'::jsonb)
    from money m
    cross join lateral (
      select case when m.problem is null then m.taxable end as taxable,
             case when m.problem is null then case when m.is_inter_state then 0 else round(m.taxable * m.use_gst / 200, 2) end end as cgst,
             case when m.problem is null then case when m.is_inter_state then 0 else round(m.taxable * m.use_gst / 200, 2) end end as sgst,
             case when m.problem is null then case when m.is_inter_state then round(m.taxable * m.use_gst / 100, 2) else 0 end end as igst) a
   order by m.line_no
$$;
revoke all on function rms_private.gs_cn_header(uuid), rms_private.gs_cn_review_lines(uuid)
  from public, anon, authenticated;
grant execute on function rms_private.gs_cn_header(uuid), rms_private.gs_cn_review_lines(uuid) to rms_api;

-- The only writer of gs_credit_notes. p_expected_total = the value Accounts saw on the sheet.
create or replace function rms_private.issue_gs_credit_note(
  p_slip_id uuid, p_cn_no text, p_cn_date date, p_expected_total numeric)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := rms_private.current_actor();
  v_slip record; v_gs record; v_entry public.ac_gs_entries; h record; v_sum record; v_id uuid;
begin
  if not coalesce(rms_private.user_holds_permission(v_actor, 'ac_entry', 'edit'), false) then
    raise exception 'G-22: Credit Notes are issued by Accounts (ac_entry.edit)' using errcode = '42501';
  end if;
  select gs_id into v_slip from public.ac_action_slips where id = p_slip_id;
  if not found then raise exception 'G-22: no such Replacement Slip' using errcode = 'P0001'; end if;
  select id, gs_no, status into v_gs from public.goods_slips where id = v_slip.gs_id for update;
  if not exists (select 1 from public.ac_action_slips where id = p_slip_id and status = 'CURRENT') then
    raise exception 'G-22: the Replacement Slip was revised; reload the CN Review Sheet' using errcode = 'P0001';
  end if;
  if v_gs.status in ('CLOSED', 'CANCELLED') then
    raise exception 'G-22: goods slip % is %; no Credit Note can be issued', v_gs.gs_no, v_gs.status using errcode = 'P0001';
  end if;
  select * into v_entry from public.ac_gs_entries where ac_action_slip_id = p_slip_id for update;
  if not found or not v_entry.requires_cn then
    raise exception 'G-22: goods slip % has no quantity approved for a Credit Note', v_gs.gs_no using errcode = 'P0001';
  end if;
  if v_entry.cn_no is not null or exists (select 1 from public.gs_credit_notes where gs_id = v_gs.id) then
    raise exception 'G-22: the Credit Note of goods slip % is already issued', v_gs.gs_no using errcode = 'P0001';
  end if;
  if p_cn_date is null or p_cn_date > rms_private.business_today() then
    raise exception 'G-22: the CN date cannot be in the future' using errcode = 'P0001';
  end if;

  select * into h from rms_private.gs_cn_header(p_slip_id);
  create temporary table if not exists pg_temp.cn_review (like public.gs_credit_note_lines) on commit drop;
  truncate pg_temp.cn_review;
  if exists (select 1 from rms_private.gs_cn_review_lines(p_slip_id) r where r.problem is not null) then
    raise exception 'G-22: the CN Review Sheet still has items without a confirmed price or GST' using errcode = 'P0001';
  end if;
  v_id := gen_random_uuid();
  insert into pg_temp.cn_review
  select gen_random_uuid(), v_id, r.gs_item_id, r.line_no, r.product_id, r.product_code, r.product_name, r.qty,
         r.rate_source, case when r.rate_source <> 'GP_LATEST' then r.rate_reason end, r.import_id, r.line_key,
         r.bill_no, r.bill_date, r.gp_party_name, r.gp_product_name, r.rate, r.discount_pct, r.net_rate,
         r.taxable_value, r.gst_pct, r.gst_basis, r.cgst_amount, r.sgst_amount, r.igst_amount, r.total_value, r.warnings
    from rms_private.gs_cn_review_lines(p_slip_id) r;
  select sum(taxable_value) as taxable, sum(cgst_amount) as cgst, sum(sgst_amount) as sgst,
         sum(igst_amount) as igst, sum(total_value) as total into v_sum from pg_temp.cn_review;
  if v_sum.total is null then
    raise exception 'G-22: goods slip % has nothing to credit', v_gs.gs_no using errcode = 'P0001';
  end if;
  if v_sum.total is distinct from p_expected_total then
    raise exception 'G-22: the calculated value is now % (the sheet showed %); reload and check it again',
      v_sum.total, p_expected_total using errcode = 'P0001';
  end if;
  insert into public.gs_credit_notes (id, gs_id, ac_action_slip_id, cn_no, cn_date, party_id, party_name, state_code,
      is_inter_state, taxable_value, cgst_amount, sgst_amount, igst_amount, total_value, issued_by)
  values (v_id, v_gs.id, p_slip_id, btrim(p_cn_no), p_cn_date, h.party_id, coalesce(h.party_name, ''), h.state_code,
      h.is_inter_state, v_sum.taxable, v_sum.cgst, v_sum.sgst, v_sum.igst, v_sum.total, v_actor);
  insert into public.gs_credit_note_lines select * from pg_temp.cn_review;
  -- The Accounts entry mirrors the CN, so party emails, search and closure read it as before.
  update public.ac_gs_entries set cn_no = btrim(p_cn_no), cn_date = p_cn_date, cn_value = v_sum.total,
         entered_by = v_actor, entered_at = now()
   where id = v_entry.id;
  return v_id;
end $$;
revoke all on function rms_private.issue_gs_credit_note(uuid, text, date, numeric) from public, anon, authenticated;
grant execute on function rms_private.issue_gs_credit_note(uuid, text, date, numeric) to rms_api;

-- ---------------------------------------------------------------------------------------------
-- 5. Accounts entry: Challan part and CN part are independent
-- ---------------------------------------------------------------------------------------------
-- Goods ship: the Challan completes the entry (the CN may still be pending). CN only: the CN does.
create or replace function rms_private.ac_gs_entry_complete(p public.ac_gs_entries)
returns boolean language sql stable security definer set search_path = ''
as $$
  select case
    when p.requires_challan then
      p.challan_no is not null and p.challan_date is not null
      and not exists (
        select 1 from public.ac_entry_lines e
         where e.ac_action_slip_id = p.ac_action_slip_id and e.requires_challan
           and not exists (select 1 from public.ac_gs_item_values v
                            where v.ac_action_slip_id = p.ac_action_slip_id and v.gs_item_id = e.gs_item_id))
    when p.requires_cn then p.cn_no is not null and p.cn_date is not null and p.cn_value is not null
    else true end
$$;

-- DEC-85 item values now belong to the Challan only (the CN is priced on the CN Review Sheet).
create or replace function rms_private.ac_gs_values(p_slip_id uuid)
returns table (cn_value numeric, challan_value numeric, items_needed integer, items_missing integer)
language sql stable security definer set search_path = ''
as $$
  with joined as (
    select n.gs_item_id, n.qty, v.amount
      from (select e.gs_item_id, sum(e.qty) as qty from public.ac_entry_lines e
             where e.ac_action_slip_id = p_slip_id and e.requires_challan group by e.gs_item_id) n
      left join public.ac_gs_item_values v on v.ac_action_slip_id = p_slip_id and v.gs_item_id = n.gs_item_id)
  select (select c.total_value from public.gs_credit_notes c
            join public.ac_action_slips s on s.gs_id = c.gs_id where s.id = p_slip_id),
         case when count(*) filter (where amount is null) = 0
              then nullif(round(coalesce(sum(qty * amount), 0), 2), 0) end,
         count(*)::integer, (count(*) filter (where amount is null))::integer
    from joined
$$;

create or replace function rms_private.ac_gs_entries_guard()
returns trigger language plpgsql set search_path = ''
as $$
declare
  v_slip   record;
  v_status text;
  v_flags  record;
  v_vals   record;
  v_missing integer;
begin
  if tg_op = 'DELETE' then
    raise exception 'G-22: Accounts entries are never deleted' using errcode = '42501';
  end if;
  select gs_id, status into v_slip from public.ac_action_slips where id = new.ac_action_slip_id;
  if not found or v_slip.gs_id <> new.gs_id then
    raise exception 'G-22: the Accounts entry belongs to a Replacement Slip of the same goods slip' using errcode = 'P0001';
  end if;

  -- A CN on the entry is always the mirror of the issued Credit Note (DEC-104), never typed.
  if (tg_op = 'INSERT' and (new.cn_no, new.cn_date, new.cn_value) is distinct from (null::text, null::date, null::numeric))
     or (tg_op = 'UPDATE' and (new.cn_no, new.cn_date, new.cn_value) is distinct from (old.cn_no, old.cn_date, old.cn_value)) then
    if tg_op = 'UPDATE' and old.cn_no is not null then
      raise exception 'G-22: an issued Credit Note is never changed' using errcode = 'P0001';
    end if;
    if not new.requires_cn then
      raise exception 'G-22: this goods slip has no Issue CN; it takes no Credit Note (DEC-71)' using errcode = 'P0001';
    end if;
    if not exists (select 1 from public.gs_credit_notes c
                    where c.gs_id = new.gs_id and c.cn_no = new.cn_no and c.cn_date = new.cn_date
                      and c.total_value = new.cn_value) then
      raise exception 'G-22: the Credit Note is issued from the CN Review Sheet, never typed (DEC-104)' using errcode = 'P0001';
    end if;
    if v_slip.status is distinct from 'CURRENT' then
      raise exception 'G-22: the Replacement Slip of this entry is superseded' using errcode = 'P0001';
    end if;
  end if;

  if tg_op = 'INSERT' then
    select coalesce(bool_or(e.requires_challan), false) as ch, coalesce(bool_or(e.requires_cn), false) as cn
      into v_flags from public.ac_entry_lines e where e.ac_action_slip_id = new.ac_action_slip_id;
    if new.requires_challan is distinct from v_flags.ch or new.requires_cn is distinct from v_flags.cn
       or new.challan_no is not null then
      raise exception 'G-22: the Accounts entry of a Replacement Slip starts empty with the slip''s Challan / CN needs'
        using errcode = 'P0001';
    end if;
    new.entered_by := null;
    new.entered_at := null;
    new.challan_value := null;
    return new;
  end if;

  if (to_jsonb(new) - array['challan_no', 'challan_date', 'cn_no', 'cn_date', 'cn_value', 'challan_value',
                            'entered_by', 'entered_at', 'updated_at'])
     <> (to_jsonb(old) - array['challan_no', 'challan_date', 'cn_no', 'cn_date', 'cn_value', 'challan_value',
                               'entered_by', 'entered_at', 'updated_at']) then
    raise exception 'G-22: only the Challan / CN fields of an Accounts entry can change' using errcode = '42501';
  end if;

  if (new.cn_no, new.cn_date, new.cn_value) is distinct from (old.cn_no, old.cn_date, old.cn_value) then
    -- Issuing the CN touches nothing of the Challan (independent, DEC-104).
    if (new.challan_no, new.challan_date) is distinct from (old.challan_no, old.challan_date) then
      raise exception 'G-22: Credit Note and Challan are recorded separately (DEC-104)' using errcode = 'P0001';
    end if;
    new.challan_value := old.challan_value;
    new.updated_at := now();
    return new;
  end if;

  select status into v_status from public.goods_slips where id = new.gs_id for update;
  if v_slip.status is distinct from 'CURRENT' then
    raise exception 'G-22: the Replacement Slip of this entry is superseded; enter the data on the current version' using errcode = 'P0001';
  end if;
  if v_status is distinct from 'ACCOUNTS_PENDING' then
    raise exception 'G-22: Accounts data changes only while the goods slip is at Accounts (status %)', v_status using errcode = 'P0001';
  end if;
  if exists (select 1 from public.ac_entry_completions c where c.ac_action_slip_id = new.ac_action_slip_id) then
    raise exception 'G-22: the Accounts entry of this Replacement Slip is complete and frozen' using errcode = 'P0001';
  end if;
  if new.challan_date > current_date then
    raise exception 'G-22: CN / Challan dates cannot be in the future' using errcode = 'P0001';
  end if;
  if new.challan_no is not null and not new.requires_challan then
    raise exception 'G-22: this goods slip ships no goods; it takes no Challan (DEC-71)' using errcode = 'P0001';
  end if;
  -- DEC-85: the Challan value is computed from the item values of the shipping items, never typed.
  if new.challan_no is not null then
    select count(distinct e.gs_item_id) into v_missing from public.ac_entry_lines e
     where e.ac_action_slip_id = new.ac_action_slip_id and e.requires_challan
       and not exists (select 1 from public.ac_gs_item_values v
                        where v.ac_action_slip_id = e.ac_action_slip_id and v.gs_item_id = e.gs_item_id);
    if v_missing > 0 then
      raise exception 'G-22: enter the Amount and Invoice Date of every item first (% item(s) missing, DEC-85)', v_missing
        using errcode = 'P0001';
    end if;
  end if;
  select * into v_vals from rms_private.ac_gs_values(new.ac_action_slip_id);
  new.challan_value := case when new.challan_no is not null then v_vals.challan_value end;
  new.updated_at := now();
  return new;
end $$;

-- A new slip version after a Management change keeps the issued CN, so its quantities must agree.
create or replace function rms_private.ac_action_slips_create_gs_entry()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare cn public.gs_credit_notes;
begin
  if not rms_private.gs_on_store_flow(new.gs_id) then return null; end if;
  select * into cn from public.gs_credit_notes where gs_id = new.gs_id;
  if cn.id is not null and exists (
       select 1
         from (select e.gs_item_id, sum(e.qty) as qty from public.ac_entry_lines e
                where e.ac_action_slip_id = new.id and e.requires_cn group by e.gs_item_id) n
         full join (select l.gs_item_id, l.qty from public.gs_credit_note_lines l where l.credit_note_id = cn.id) l
           on l.gs_item_id = n.gs_item_id
        where n.qty is distinct from l.qty) then
    raise exception 'G-22: Credit Note % is already issued for this goods slip; the credited quantities cannot change', cn.cn_no
      using errcode = 'P0001';
  end if;
  insert into public.ac_gs_entries (gs_id, ac_action_slip_id, requires_challan, requires_cn, cn_no, cn_date, cn_value)
  select new.gs_id, new.id, coalesce(bool_or(e.requires_challan), false), coalesce(bool_or(e.requires_cn), false),
         cn.cn_no, cn.cn_date, cn.total_value
    from public.ac_entry_lines e
   where e.ac_action_slip_id = new.id;
  return null;
end $$;

create or replace function rms_private.goods_slips_issued_cn_guard()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if new.status in ('NOT_ALLOWED_HOLD', 'CANCELLED') and new.status is distinct from old.status
     and exists (select 1 from public.gs_credit_notes c where c.gs_id = new.id) then
    raise exception 'G-22: a Credit Note is already issued for goods slip %; it cannot become %', new.gs_no, new.status
      using errcode = 'P0001';
  end if;
  return new;
end $$;
revoke all on function rms_private.goods_slips_issued_cn_guard() from public, anon, authenticated;
create trigger goods_slips_issued_cn_guard before update of status on public.goods_slips
  for each row execute function rms_private.goods_slips_issued_cn_guard();

-- Closure (G-15): the CN pending after dispatch keeps the goods slip open. One added row.
alter function rms_private.gs_closure_checklist(uuid) rename to gs_closure_checklist_dec88;
create or replace function rms_private.gs_closure_checklist(p_gs_id uuid)
returns table (sort_order integer, code text, rule_ref text, applicable boolean, passed boolean, explanation text, details jsonb)
language sql stable security definer set search_path = ''
as $$
  with e as (
    select x.requires_cn, x.cn_no from public.ac_gs_entries x
      join public.ac_action_slips s on s.id = x.ac_action_slip_id
     where x.gs_id = p_gs_id and s.status = 'CURRENT')
  select * from rms_private.gs_closure_checklist_dec88(p_gs_id)
  union all
  select 67, 'GS_CN_ISSUED', 'DEC-104', coalesce((select e.requires_cn from e), false),
         not exists (select 1 from e where e.requires_cn and e.cn_no is null),
         case when not coalesce((select e.requires_cn from e), false) then 'No quantity is approved for a Credit Note'
              when exists (select 1 from e where e.cn_no is null) then 'The Credit Note is not issued yet (CN Review Sheet)'
              else 'Credit Note ' || (select e.cn_no from e) || ' is issued' end,
         jsonb_build_object('cn_no', (select e.cn_no from e))
  order by 1
$$;
revoke all on function rms_private.gs_closure_checklist(uuid) from public, anon, authenticated;
do $$
begin   -- same callers as before
  if has_function_privilege('rms_api', 'rms_private.gs_closure_checklist_dec88(uuid)', 'execute') then
    grant execute on function rms_private.gs_closure_checklist(uuid) to rms_api;
  end if;
end $$;

-- ---------------------------------------------------------------------------------------------
-- 6. GP auto refresh (worker job; Super Admin changes the interval at any time in Settings)
-- ---------------------------------------------------------------------------------------------
alter table public.invoice_finder_imports alter column imported_by drop not null;   -- null = automatic
insert into public.system_settings (key, value, category, description, source_ref) values
  ('invoice_finder.auto_refresh', '{"enabled": true, "interval_minutes": 60}'::jsonb, 'accounts',
   'Automatic refresh of the GP sheet: on / off and the interval in minutes (5 to 1440). Takes effect within a minute.',
   'DEC-104')
on conflict (key) do nothing;

create table public.gp_refresh_state (
  id          boolean primary key default true check (id),
  checked_at  timestamptz not null default now(),
  outcome     text not null check (outcome in ('RUNNING', 'IMPORTED', 'UNCHANGED', 'FAILED')),
  message     text
);
alter table public.gp_refresh_state enable row level security;
create policy gp_refresh_state_api_all on public.gp_refresh_state for all to rms_api using (true) with check (true);
revoke all on public.gp_refresh_state from anon, authenticated;
grant select, insert, update on public.gp_refresh_state to rms_api;
