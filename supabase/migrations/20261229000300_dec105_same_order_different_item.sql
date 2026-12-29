-- =============================================================================
-- DEC-105 (user request 2026-12-29): products of one order can arrive in separate packets. The
-- E-Commerce gate records the same order id again, but only with a different item.
--
-- An item counts once its return is submitted. A DRAFT does not count (an interrupted upload must
-- not block the real entry) and neither does a VOIDED return. The check runs when a return leaves
-- DRAFT; returns recorded before this migration are not touched.
-- =============================================================================

create or replace function rms_private.ecom_item_key(p_product uuid, p_desc text)
returns text language sql immutable parallel safe set search_path = ''
as $$ select coalesce(p_product::text, 'text:' || rms_private.norm_key(p_desc)) $$;
revoke all on function rms_private.ecom_item_key(uuid, text) from public, anon, authenticated;
grant execute on function rms_private.ecom_item_key(uuid, text) to rms_api;

create function rms_private.ecommerce_returns_item_once()
returns trigger language plpgsql security definer set search_path = '' as $$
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
   where i.return_id = new.id
   order by i.line_no, r.created_at
   limit 1;
  if found then
    raise exception 'ECOM_ITEM_ALREADY_RECORDED: % is already recorded for this order in %; the same order can be recorded again only with a different item',
      v_item, v_no;
  end if;
  return new;
end $$;
revoke all on function rms_private.ecommerce_returns_item_once() from public, anon, authenticated;

create trigger ecommerce_returns_item_once
  before update of status on public.ecommerce_returns
  for each row when (old.status = 'DRAFT' and new.status not in ('DRAFT', 'VOIDED'))
  execute function rms_private.ecommerce_returns_item_once();
