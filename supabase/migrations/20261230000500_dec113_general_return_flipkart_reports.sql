-- =============================================================================================
-- DEC-113 (user request 2026-12-30): General Return as a third portal answer, taken with Refund and
-- Free Replacement from two Flipkart reports: the Orders Report and the Returns Report.
--
--   1. option GENERAL_RETURN: the parcel was never delivered and came back
--   2. setting ecommerce_general_return_cn: does a General Return need a credit note? (OPEN)
--   3. order items and return items of the reports (status records: the newest state is kept)
-- No customer data is stored (both reports hold none that is read).
-- =============================================================================================

insert into public.option_items (option_set_id, code, label, allowed_status, rule_text, required_fields, sort_order, source_ref)
select s.id, 'GENERAL_RETURN', 'General Return', 'YES', 'The parcel was never delivered and came back; no replacement was asked for',
       '[]'::jsonb, 30, 'DEC-113'
  from public.option_sets s where s.code = 'ECOM_PORTAL_RESOLUTION'
on conflict (option_set_id, code) do nothing;

insert into public.system_settings (key, value, category, description, source_ref) values
  ('ecommerce_general_return_cn', 'true'::jsonb, 'ecommerce',
   'true = Accounts issues a credit note for a General Return like for a Refund (the sale was invoiced); false = none. '
   'A credit note already issued stays.', 'DEC-113')
on conflict (key) do nothing;

-- The Sales Report alone cannot tell a replacement from a second shipment after a failed delivery
-- (69 of 101 such cases in Nov / Dec 2026), so its waiting period decides nothing any more.
update public.system_settings
   set value = value - 'wait_days',
       description = 'Portal check from the reports. after_import: record the proven answers after every import. '
                     'Flipkart answers come from the Returns Report (DEC-113).'
 where key = 'marketplace.portal_check';

-- 2. Credit note -----------------------------------------------------------------------------------
create or replace function rms_private.ecom_item_needs_cn(p_code text, p_return_id uuid)
returns boolean language sql stable set search_path = ''
as $$
  select coalesce(p_code = 'REFUND'
      or (p_code = 'GENERAL_RETURN'
          and (coalesce((select s.value = 'true'::jsonb from public.system_settings s
                          where s.key = 'ecommerce_general_return_cn'), true)
               or exists (select 1 from public.ecommerce_refund_credit_notes c where c.return_id = p_return_id))), false)
$$;
revoke all on function rms_private.ecom_item_needs_cn(text, uuid) from public, anon, authenticated;
grant execute on function rms_private.ecom_item_needs_cn(text, uuid) to rms_api;

create or replace function rms_private.ecom_refund_qty(p_return_id uuid)
returns integer language sql stable set search_path = ''
as $$
  select coalesce(sum(i.resolution_qty) filter (where rms_private.ecom_item_needs_cn(i.resolution_code, i.return_id)), 0)::integer
    from public.ecommerce_return_items i where i.return_id = p_return_id
$$;

drop function rms_private.ecom_date_answers(date);
create function rms_private.ecom_date_answers(p_date date)
returns table (product_id uuid, other_key text, refund_qty integer, replacement_qty integer, general_qty integer,
               open_qty integer, cn_qty integer)
language sql stable set search_path = ''
as $$
  select i.product_id, case when i.product_id is null then lower(btrim(i.different_product_desc)) end,
         coalesce(sum(i.resolution_qty) filter (where i.resolution_code = 'REFUND'), 0)::integer,
         coalesce(sum(i.resolution_qty) filter (where i.resolution_code = 'FREE_REPLACEMENT'), 0)::integer,
         coalesce(sum(i.resolution_qty) filter (where i.resolution_code = 'GENERAL_RETURN'), 0)::integer,
         coalesce(sum(i.qty) filter (where i.resolution_code is null), 0)::integer,
         coalesce(sum(i.resolution_qty) filter (where c.id is not null
           and rms_private.ecom_item_needs_cn(i.resolution_code, i.return_id)), 0)::integer
    from public.ecommerce_returns r
    join public.ecommerce_return_items i on i.return_id = r.id
    left join public.ecommerce_refund_credit_notes c on c.return_id = r.id
   where r.entry_date = p_date and r.unboxed_at is null and r.status not in ('DRAFT', 'VOIDED')
     and (r.status <> 'CLOSED' or r.handover_id is not null)
   group by 1, 2
$$;
revoke all on function rms_private.ecom_date_answers(date) from public, anon, authenticated;
grant execute on function rms_private.ecom_date_answers(date) to rms_api;

-- The credit note function: the same rule for the pieces it must cover.
do $$
declare
  v_def  text := pg_get_functiondef('rms_private.issue_ecom_refund_cn(uuid, text, date, text, numeric, jsonb)'::regprocedure);
  v_old  text := 'i.resolution_code = ''REFUND'' and i.resolution_qty > 0';
begin
  if position(v_old in v_def) = 0 then raise exception 'issue_ecom_refund_cn: anchor not found'; end if;
  execute replace(v_def, v_old, 'rms_private.ecom_item_needs_cn(i.resolution_code, i.return_id) and i.resolution_qty > 0');
end $$;

-- 3. The two reports ------------------------------------------------------------------------------
alter table public.marketplace_import_batches drop constraint marketplace_import_batches_report_kind_check;
alter table public.marketplace_import_batches add constraint marketplace_import_batches_report_kind_check
  check (report_kind in ('AMAZON_MTR_B2C', 'AMAZON_MTR_B2B', 'FLIPKART_SALES', 'FLIPKART_ORDERS', 'FLIPKART_RETURNS'));

create table public.marketplace_order_items (
  marketplace    text not null default 'FLIPKART' check (marketplace = 'FLIPKART'),
  item_ref       text not null check (item_ref <> ''),
  order_id       text not null check (order_id = btrim(order_id) and length(order_id) between 3 and 60),
  listing_id     text not null default '',
  sku            text not null default '',
  product_title  text not null default '',
  order_date     date not null,
  qty            integer not null check (qty >= 0),
  item_status    text not null check (item_status <> ''),
  dispatched_on  date,
  delivered_on   date,
  return_qty     jsonb not null default '{}' check (jsonb_typeof(return_qty) = 'object'),
  first_batch_id uuid not null references public.marketplace_import_batches (id) on delete restrict,
  last_batch_id  uuid not null references public.marketplace_import_batches (id) on delete restrict,
  updated_at     timestamptz not null default now(),
  primary key (marketplace, item_ref)
);
create index marketplace_order_items_order_idx on public.marketplace_order_items (marketplace, order_id);
-- A Flipkart order number grows with the order time (from its 4th character on): the orders next to
-- a number tell when it was placed (DEC-112).
create index marketplace_order_items_time_idx on public.marketplace_order_items (marketplace, substr(order_id, 4));
create index marketplace_order_items_first_batch_idx on public.marketplace_order_items (first_batch_id);
create index marketplace_order_items_last_batch_idx on public.marketplace_order_items (last_batch_id);
comment on table public.marketplace_order_items is
  'DEC-113: one order item of the Flipkart Orders Report. qty = pieces not cancelled; return_qty = pieces per return id.';

create table public.marketplace_return_items (
  marketplace    text not null default 'FLIPKART' check (marketplace = 'FLIPKART'),
  return_ref     text not null check (return_ref <> ''),
  item_ref       text not null check (item_ref <> ''),
  return_type    text not null check (return_type in ('COURIER', 'CUSTOMER')),
  return_result  text not null check (return_result in ('REFUND', 'REPLACE', 'EXCHANGE', 'RESHIP')),
  return_status  text not null check (return_status in ('OPEN', 'COMPLETED', 'CANCELLED')),
  reason         text not null default '',
  sku            text not null default '',
  product_title  text not null default '',
  approved_on    date not null,
  completed_on   date,
  first_batch_id uuid not null references public.marketplace_import_batches (id) on delete restrict,
  last_batch_id  uuid not null references public.marketplace_import_batches (id) on delete restrict,
  updated_at     timestamptz not null default now(),
  primary key (marketplace, return_ref)
);
create index marketplace_return_items_item_idx on public.marketplace_return_items (marketplace, item_ref);
create index marketplace_return_items_first_batch_idx on public.marketplace_return_items (first_batch_id);
create index marketplace_return_items_last_batch_idx on public.marketplace_return_items (last_batch_id);
comment on table public.marketplace_return_items is
  'DEC-113: one return of the Flipkart Returns Report. COURIER = never delivered; CUSTOMER = returned after delivery.';

create index marketplace_transactions_item_idx on public.marketplace_transactions (marketplace, item_ref);

create or replace function rms_private.marketplace_status_guard()
returns trigger language plpgsql set search_path = ''
as $$ begin
  if tg_op = 'DELETE' then
    raise exception 'ECOM_IMPORT_IMMUTABLE: imported marketplace records are never deleted' using errcode = '42501';
  end if;
  if not coalesce(rms_private.user_holds_permission(rms_private.current_actor(), 'marketplace_import', 'create'), false) then
    raise exception 'ECOM_FORBIDDEN: marketplace files are imported by the E-Commerce Executive (marketplace_import.create)'
      using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' then
    if (new.marketplace, new.item_ref, new.first_batch_id) is distinct from (old.marketplace, old.item_ref, old.first_batch_id)
       or (tg_table_name = 'marketplace_order_items' and to_jsonb(new)->'order_id' is distinct from to_jsonb(old)->'order_id')
       or (tg_table_name = 'marketplace_return_items' and to_jsonb(new)->'return_ref' is distinct from to_jsonb(old)->'return_ref') then
      raise exception 'ECOM_IMPORT_IMMUTABLE: the identity of a marketplace record cannot change' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;
revoke all on function rms_private.marketplace_status_guard() from public, anon, authenticated;

do $$
declare t text;
begin
  foreach t in array array['marketplace_order_items', 'marketplace_return_items'] loop
    execute format('create trigger %I before insert or update or delete on public.%I for each row execute function rms_private.marketplace_status_guard()', t || '_guard', t);
    execute format('create trigger set_updated_at before update on public.%I for each row execute function rms_private.set_updated_at()', t);
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for all to rms_api using (true) with check (true)', t || '_api_all', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('revoke all on public.%I from rms_api', t);
    execute format('grant select, insert, update on public.%I to rms_api', t);
  end loop;
end $$;
