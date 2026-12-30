-- =============================================================================================
-- DEC-117 (user request 2026-12-30): a listing sold as a set with a free piece, for example
-- "Sphygmomanometer with free stethoscope". The gate records both pieces. The free piece is then no
-- wrong entry, takes the answer of the main product, and stands on the Credit Note with the value 0,
-- because the price of the set is credited with the main product.
--
-- Only when the main product of the set is in the same return, and only up to the pieces of the set.
-- =============================================================================================

create table public.marketplace_listing_free_items (
  marketplace     text not null,
  listing_id      text not null,
  sku             text not null,
  product_id      uuid not null references public.products (id) on delete restrict,
  pieces_per_unit integer not null default 1 check (pieces_per_unit between 1 and 1000),
  created_by      uuid default rms_private.current_actor() references public.profiles (id) on delete restrict,
  created_at      timestamptz not null default now(),
  primary key (marketplace, listing_id, sku, product_id),
  foreign key (marketplace, listing_id, sku)
    references public.marketplace_listing_map (marketplace, listing_id, sku) on delete cascade
);
create index marketplace_listing_free_items_product_idx on public.marketplace_listing_free_items (product_id);
create index marketplace_listing_free_items_by_idx on public.marketplace_listing_free_items (created_by);
comment on table public.marketplace_listing_free_items is
  'DEC-117: free products that come with one unit of a marketplace listing (the listing itself is matched to its main product).';

create trigger audit_row after insert or update or delete on public.marketplace_listing_free_items
  for each row execute function rms_private.audit_row('marketplace', 'listing_id', 'sku');
alter table public.marketplace_listing_free_items enable row level security;
create policy marketplace_listing_free_items_api_all on public.marketplace_listing_free_items
  for all to rms_api using (true) with check (true);
revoke all on public.marketplace_listing_free_items from public, anon, authenticated;
revoke all on public.marketplace_listing_free_items from rms_api;
grant select, insert, update, delete on public.marketplace_listing_free_items to rms_api;

-- The set the user named: Flipkart PG-001. Nothing happens in a database without this listing.
insert into public.marketplace_listing_free_items (marketplace, listing_id, sku, product_id)
select m.marketplace, m.listing_id, m.sku, f.id
  from public.marketplace_listing_map m
  join public.products p on p.id = m.product_id and p.code = 'ITM-00143'
  join public.products f on f.code = 'ITM-00137' and f.name = 'STETHOSCOPE MARK-II'
 where m.marketplace = 'FLIPKART' and m.listing_id = 'BPMGZJ8ANSRZFCFG' and m.sku = 'PG-001';

create function rms_private.marketplace_listing_free_items_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if not coalesce(rms_private.user_holds_permission(rms_private.current_actor(), 'ecommerce_accounts', 'edit'), false) then
    raise exception 'ECOM_FORBIDDEN: listings are matched by E-Commerce Accounts (ecommerce_accounts.edit)' using errcode = '42501';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
revoke all on function rms_private.marketplace_listing_free_items_guard() from public, anon, authenticated;
create trigger marketplace_listing_free_items_guard before insert or update or delete
  on public.marketplace_listing_free_items
  for each row execute function rms_private.marketplace_listing_free_items_guard();

-- The free pieces among the products of the returns: the main product they belong to and how many
-- pieces its sets hold. A product the order also sells on its own is not free.
create function rms_private.ecom_free_items(p_returns uuid[])
returns table (item_id uuid, main_item_id uuid, pieces integer)
language sql stable set search_path = '' as $$
  select distinct on (i.id) i.id, mi.id, mi.qty * f.pieces_per_unit / m.pieces_per_unit
    from public.ecommerce_returns r
    join public.ecommerce_return_items i on i.return_id = r.id
    join public.marketplace_listing_free_items f on f.marketplace = r.platform_code and f.product_id = i.product_id
    join public.marketplace_listing_map m
      on m.marketplace = f.marketplace and m.listing_id = f.listing_id and m.sku = f.sku
    join public.ecommerce_return_items mi on mi.return_id = r.id and mi.product_id = m.product_id and mi.id <> i.id
    cross join lateral (
      select bool_or((x.listing_id, x.sku) = (f.listing_id, f.sku)) as has_set,
             bool_or(xm.product_id = i.product_id) as sold_alone
        from (select t.listing_id, t.sku from public.marketplace_transactions t
               where t.marketplace = r.platform_code and t.order_id = r.order_id
              union
              select o.listing_id, o.sku from public.marketplace_order_items o
               where o.marketplace = r.platform_code and o.order_id = r.order_id) x
        left join public.marketplace_listing_map xm
          on xm.marketplace = r.platform_code and xm.listing_id = x.listing_id and xm.sku = x.sku) o
   where r.id = any (p_returns) and o.has_set and not coalesce(o.sold_alone, false)
   order by i.id, mi.qty * f.pieces_per_unit / m.pieces_per_unit desc, mi.id
$$;
revoke all on function rms_private.ecom_free_items(uuid[]) from public, anon, authenticated;
grant execute on function rms_private.ecom_free_items(uuid[]) to rms_api;

alter table public.ecommerce_refund_cn_lines
  drop constraint ecommerce_refund_cn_lines_basis_check,
  drop constraint ecommerce_refund_cn_lines_basis,
  add constraint ecommerce_refund_cn_lines_basis_check
    check (basis in ('REFUND_ROW', 'SALE_ROW', 'MANUAL', 'FREE_ITEM')),
  add constraint ecommerce_refund_cn_lines_basis
    check ((basis in ('MANUAL', 'FREE_ITEM')) = (transaction_id is null)
           and (basis = 'REFUND_ROW' or reason is not null)
           and (basis <> 'FREE_ITEM' or total_value = 0));

CREATE OR REPLACE FUNCTION rms_private.issue_ecom_refund_cn(p_return_id uuid, p_cn_no text, p_cn_date date, p_remarks text, p_expected_total numeric, p_lines jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_ret record; v_id uuid := gen_random_uuid(); v_total numeric := 0; r record; t public.marketplace_transactions;
  v_pieces integer; v_free text; v_item record; v_map record; v_basis text;
  v_taxable numeric; v_cgst numeric; v_sgst numeric; v_igst numeric; v_pct numeric;
begin
  if not coalesce(rms_private.user_holds_permission(rms_private.current_actor(), 'ecommerce_accounts', 'edit'), false) then
    raise exception 'ECOM_FORBIDDEN: refund credit notes are issued by E-Commerce Accounts (ecommerce_accounts.edit)' using errcode = '42501';
  end if;
  select id, order_id, platform_code into v_ret from public.ecommerce_returns where id = p_return_id for update;
  if not found then raise exception 'ECOM_INVALID_STATE: no such return' using errcode = 'P0001'; end if;
  -- Every refunded item is covered by exactly its refunded pieces.
  if exists (
      select 1 from (select i.id, i.resolution_qty from public.ecommerce_return_items i
                      where i.return_id = p_return_id and rms_private.ecom_item_needs_cn(i.resolution_code, i.return_id) and i.resolution_qty > 0) n
        full join (select (x->>'item_id')::uuid as id, sum((x->>'pieces')::integer) as pieces
                     from jsonb_array_elements(p_lines) x group by 1) l on l.id = n.id
       where n.resolution_qty is distinct from l.pieces) then
    raise exception 'ECOM_CN_INCOMPLETE: the credit note must cover exactly the refunded pieces of every item' using errcode = '23514';
  end if;

  create temporary table if not exists pg_temp.ecom_cn_lines (like public.ecommerce_refund_cn_lines including defaults) on commit drop;
  truncate pg_temp.ecom_cn_lines;
  for r in select (x->>'item_id')::uuid as item_id, (x->>'transaction_id')::uuid as transaction_id,
                  (x->>'pieces')::integer as pieces, (x->>'taxable')::numeric as taxable,
                  (x->>'gst_pct')::numeric as gst_pct, (x->>'inter_state')::boolean as inter_state,
                  nullif(btrim(x->>'reason'), '') as reason, coalesce((x->>'free')::boolean, false) as free
             from jsonb_array_elements(p_lines) x
            order by 2 nulls last, 1 loop      -- fixed lock order
    if coalesce(r.pieces, 0) <= 0 then
      raise exception 'ECOM_CN_INCOMPLETE: every line needs its pieces' using errcode = '23514';
    end if;
    select product_id into v_item from public.ecommerce_return_items where id = r.item_id;
    if r.free then
      -- DEC-117: the free piece of a set; its price is inside the credited main product.
      select 'Free with ' || mi.product_name_snapshot into v_free
        from rms_private.ecom_free_items(array[p_return_id]) f
        join public.ecommerce_return_items mi on mi.id = f.main_item_id
       where f.item_id = r.item_id and r.pieces <= f.pieces and r.transaction_id is null
         and rms_private.ecom_item_needs_cn(mi.resolution_code, mi.return_id) and mi.resolution_qty > 0;
      if not found then
        raise exception 'ECOM_CN_WRONG_ITEM: this item is not a free piece of a credited set' using errcode = '23514';
      end if;
      insert into pg_temp.ecom_cn_lines (credit_note_id, item_id, basis, pieces, reason, taxable_value, gst_pct,
                                         cgst_amount, sgst_amount, igst_amount, total_value)
      values (v_id, r.item_id, 'FREE_ITEM', r.pieces, v_free, 0, 0, 0, 0, 0, 0);
      continue;
    end if;
    if r.transaction_id is null then
      if r.taxable is null or r.taxable <= 0 or r.gst_pct is null or r.inter_state is null or r.reason is null then
        raise exception 'ECOM_CN_INCOMPLETE: a manual value needs its taxable value, GST and reason' using errcode = '23514';
      end if;
      v_taxable := round(r.taxable, 2); v_pct := r.gst_pct;
      v_igst := case when r.inter_state then round(v_taxable * v_pct / 100, 2) else 0 end;
      v_cgst := case when r.inter_state then 0 else round(v_taxable * v_pct / 200, 2) end;
      v_sgst := v_cgst;
      insert into pg_temp.ecom_cn_lines (credit_note_id, item_id, basis, pieces, reason, taxable_value, gst_pct,
                                         cgst_amount, sgst_amount, igst_amount, total_value)
      values (v_id, r.item_id, 'MANUAL', r.pieces, r.reason, v_taxable, v_pct, v_cgst, v_sgst, v_igst,
              v_taxable + v_cgst + v_sgst + v_igst);
      v_total := v_total + v_taxable + v_cgst + v_sgst + v_igst;
      continue;
    end if;

    select * into t from public.marketplace_transactions where id = r.transaction_id for update;
    if not found or t.marketplace <> v_ret.platform_code or t.order_id <> v_ret.order_id then
      raise exception 'ECOM_CN_WRONG_ORDER: the marketplace record is not of this order' using errcode = '23514';
    end if;
    if t.event_type not in ('REFUND', 'SALE') then
      raise exception 'ECOM_CN_WRONG_ORDER: only a refund (or the sale) of the order gives a credit value' using errcode = '23514';
    end if;
    select product_id, pieces_per_unit into v_map from public.marketplace_listing_map m
     where m.marketplace = t.marketplace and m.listing_id = t.listing_id and m.sku = t.sku;
    -- The buyer may send back another article than the one refunded: only with a written reason.
    if not found or (v_map.product_id is distinct from v_item.product_id and r.reason is null) then
      raise exception 'ECOM_CN_WRONG_ITEM: the listing of the marketplace record is not confirmed as this product' using errcode = '23514';
    end if;
    v_pieces := t.qty * v_map.pieces_per_unit;
    if r.pieces + rms_private.marketplace_pieces_used(t.id)
       + coalesce((select sum(l.pieces) from pg_temp.ecom_cn_lines l where l.transaction_id = t.id), 0) > v_pieces then
      raise exception 'ECOM_CN_ALREADY_CREDITED: the marketplace record has only % piece(s), some already credited', v_pieces using errcode = '23514';
    end if;
    v_basis := case t.event_type when 'REFUND' then 'REFUND_ROW' else 'SALE_ROW' end;
    if v_basis = 'SALE_ROW' and r.reason is null then
      raise exception 'ECOM_CN_INCOMPLETE: a value taken from the sale needs a reason' using errcode = '23514';
    end if;
    v_taxable := round(t.taxable_value * r.pieces / v_pieces, 2);
    v_cgst := round(t.cgst_amount * r.pieces / v_pieces, 2);
    v_sgst := round(t.sgst_amount * r.pieces / v_pieces, 2);
    v_igst := round(t.igst_amount * r.pieces / v_pieces, 2);
    insert into pg_temp.ecom_cn_lines (credit_note_id, item_id, basis, pieces, transaction_id, row_pieces, reason,
                                       taxable_value, gst_pct, cgst_amount, sgst_amount, igst_amount, total_value, source)
    values (v_id, r.item_id, v_basis, r.pieces, t.id, v_pieces, r.reason, v_taxable, t.gst_pct, v_cgst, v_sgst, v_igst,
            v_taxable + v_cgst + v_sgst + v_igst, to_jsonb(t) - array['content_hash', 'created_at', 'updated_at']);
    v_total := v_total + v_taxable + v_cgst + v_sgst + v_igst;
  end loop;

  if v_total is distinct from p_expected_total then
    raise exception 'ECOM_CN_VALUE_CHANGED: the calculated value is now % (the sheet showed %); reload and check it again',
      v_total, p_expected_total using errcode = '23514';
  end if;
  insert into public.ecommerce_refund_credit_notes (id, return_id, cn_qty, cn_no, cn_date, cn_value, remarks)
  values (v_id, p_return_id, rms_private.ecom_refund_qty(p_return_id), btrim(p_cn_no), p_cn_date, v_total, p_remarks);
  insert into public.ecommerce_refund_cn_lines select * from pg_temp.ecom_cn_lines;
  return v_id;
end $function$;
