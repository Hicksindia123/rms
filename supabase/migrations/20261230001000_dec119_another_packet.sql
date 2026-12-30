-- =============================================================================================
-- DEC-119 (user request 2026-12-30): pieces of one order can arrive in separate packets on different
-- days, also of the SAME item. DEC-105 refused the same item of an order a second time. It is now
-- accepted when the gate says so: "this is another packet of this order". Without that mark it is
-- still refused, so an entry made twice by mistake is stopped as before.
--
-- A credit note can never credit more pieces than the marketplace refunded: that check of
-- rms_private.issue_ecom_refund_cn counts every return of the order and is unchanged.
-- =============================================================================================

alter table public.ecommerce_return_items add column another_packet boolean not null default false;
comment on column public.ecommerce_return_items.another_packet is
  'DEC-119: the gate confirmed that the same item of this order was recorded before and this is another packet.';

create function rms_private.ecommerce_return_items_packet_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if not rms_private.ecom_correcting(old.return_id) then
    raise exception 'ECOM_RETURN_IMMUTABLE: the gate entry of an E-Commerce Return cannot be edited' using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function rms_private.ecommerce_return_items_packet_guard() from public, anon, authenticated;
create trigger ecommerce_return_items_packet_guard before update of another_packet on public.ecommerce_return_items
  for each row when (new.another_packet is distinct from old.another_packet)
  execute function rms_private.ecommerce_return_items_packet_guard();

-- Submit: the new entry itself must carry the mark.
create or replace function rms_private.ecommerce_returns_item_once() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_item text; v_no text;
begin
  -- Two gate users submitting the same order at once: the second waits and then sees the first.
  perform pg_advisory_xact_lock(hashtext('ecom_order:' || new.platform_code || ':' || upper(new.order_id)));
  select coalesce(i.product_name_snapshot, i.different_product_desc), r.return_no
    into v_item, v_no
    from public.ecommerce_return_items i
    join public.ecommerce_returns r
      on r.platform_code = new.platform_code and upper(r.order_id) = upper(new.order_id)
     and r.id <> new.id and r.status not in ('DRAFT', 'VOIDED')
    join public.ecommerce_return_items o
      on o.return_id = r.id
     and rms_private.ecom_item_key(o.product_id, o.different_product_desc)
       = rms_private.ecom_item_key(i.product_id, i.different_product_desc)
   where i.return_id = new.id and not i.another_packet
   order by i.line_no, r.created_at
   limit 1;
  if found then
    raise exception 'ECOM_ITEM_ALREADY_RECORDED: % is already recorded for this order in %; confirm that this is another packet of the order',
      v_item, v_no;
  end if;
  return new;
end $$;

-- Correction (DEC-116): one of the two entries carries the mark; the first packet has none.
create or replace function rms_private.ecommerce_corrected_item_once() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_id  uuid := case when tg_table_name = 'ecommerce_returns' then new.id
                     else (to_jsonb(new) ->> 'return_id')::uuid end;
  v_ret public.ecommerce_returns%rowtype;
  v_no  text;
  v_item text;
begin
  select * into v_ret from public.ecommerce_returns r where r.id = v_id;
  if v_ret.status in ('DRAFT', 'VOIDED') then
    return null;
  end if;
  perform pg_advisory_xact_lock(hashtext('ecom_order:' || v_ret.platform_code || ':' || upper(v_ret.order_id)));
  select coalesce(i.product_name_snapshot, i.different_product_desc), r.return_no into v_item, v_no
    from public.ecommerce_return_items i
    join public.ecommerce_returns r
      on r.platform_code = v_ret.platform_code and upper(r.order_id) = upper(v_ret.order_id)
     and r.id <> v_id and r.status not in ('DRAFT', 'VOIDED')
    join public.ecommerce_return_items o
      on o.return_id = r.id
     and rms_private.ecom_item_key(o.product_id, o.different_product_desc)
       = rms_private.ecom_item_key(i.product_id, i.different_product_desc)
   where i.return_id = v_id and not i.another_packet and not o.another_packet
   order by i.line_no, r.created_at
   limit 1;
  if found then
    raise exception 'ECOM_ITEM_ALREADY_RECORDED: % is already recorded for this order in %; confirm that this is another packet of the order',
      v_item, v_no;
  end if;
  return null;
end $$;
