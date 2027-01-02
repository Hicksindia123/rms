-- DEC-124 (management, 2 January 2027): Wrong Product under Our Product means we sent our product A
-- and received our product B. The return keeps A (order, Credit Note); each such piece records B and
-- its condition. From the slips on the piece is B by its condition: Good to Packaging and the Main
-- Store, Damaged to Intermediate Store RI or the vendor. Accounts: A is short (Received Wrong
-- Product), B is extra when it reaches the Main Store.

-- 1. What was received instead ---------------------------------------------------------------------
create table public.ecom_found_products (
  id           uuid primary key default gen_random_uuid(),
  return_id    uuid not null references public.ecommerce_returns (id) on delete restrict,
  item_id      uuid not null,                       -- the product we sent
  product_id   uuid not null references public.products (id) on delete restrict,   -- the product received
  product_code text not null,
  product_name text not null,
  quality_code text not null check (quality_code in ('GOOD', 'DAMAGED')),
  qty          integer not null check (qty > 0),
  recorded_at  timestamptz not null default now(),
  recorded_by  uuid default rms_private.current_actor() references public.profiles (id) on delete restrict,
  unique (item_id, product_id, quality_code),
  foreign key (item_id, return_id) references public.ecommerce_return_items (id, return_id) on delete cascade
);
create index ecom_found_products_return_idx on public.ecom_found_products (return_id);
create index ecom_found_products_product_idx on public.ecom_found_products (product_id);
comment on table public.ecom_found_products is
  'DEC-124: the WRONG_PRODUCT pieces of a product of ours: which other product of ours was received, and its condition.';

create function rms_private.ecom_found_products_guard() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_actor uuid := rms_private.current_actor();
  v_ret   record;
begin
  select r.status, r.batch_id, i.product_id into v_ret
    from public.ecommerce_return_items i join public.ecommerce_returns r on r.id = i.return_id
   where i.id = case tg_op when 'DELETE' then old.item_id else new.item_id end;
  if not found then return old; end if;       -- the item itself is being corrected away (DEC-116)
  if tg_op = 'UPDATE' then
    raise exception 'ECOM_IMMUTABLE: a received product is recorded again, not changed' using errcode = '42501';
  end if;
  if v_ret.status in ('VOIDED', 'CLOSED') then
    raise exception 'ECOM_INVALID_STATE: the goods of a % return cannot be changed', v_ret.status using errcode = '23514';
  end if;
  if v_ret.batch_id is not null and not rms_private.ecom_flow_may(v_actor, 'CORRECT') then
    raise exception 'ECOM_FORBIDDEN: the goods are on carton slips; only an authorised correction changes them' using errcode = '42501';
  end if;
  if not (rms_private.ecom_flow_may(v_actor, 'QUALITY') or rms_private.ecom_flow_may(v_actor, 'CORRECT')
          or (v_ret.status = 'DRAFT' and rms_private.ecom_flow_may(v_actor, 'GATE'))) then
    raise exception 'ECOM_FORBIDDEN: the quality is recorded by the Online Gate User (ecommerce_quality.edit)' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  if v_ret.product_id is null or v_ret.product_id = new.product_id then
    raise exception 'ECOM_FOUND_PRODUCT: Wrong Product is another product of ours than the one we sent' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger ecom_found_products_guard before insert or update or delete on public.ecom_found_products
  for each row execute function rms_private.ecom_found_products_guard();

-- At commit: every Wrong Product piece of a product of ours has its received product. Only a
-- correction after the handover may name an article that is not ours in words (found_desc).
create function rms_private.ecom_found_products_complete() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_item uuid := (case tg_op when 'DELETE' then to_jsonb(old) else to_jsonb(new) end ->> 'item_id')::uuid;
  v_wrong integer; v_found integer; v_batch uuid; v_ours boolean;
begin
  select r.batch_id, i.product_id is not null,
         coalesce((select q.qty from public.ecom_item_qualities q where q.item_id = i.id and q.quality_code = 'WRONG_PRODUCT'), 0),
         coalesce((select sum(f.qty) from public.ecom_found_products f where f.item_id = i.id), 0)
    into v_batch, v_ours, v_wrong, v_found
    from public.ecommerce_return_items i join public.ecommerce_returns r on r.id = i.return_id where i.id = v_item;
  if not found then return null; end if;
  if (not v_ours and v_found > 0) or (v_found > 0 and v_found <> v_wrong) then
    raise exception 'ECOM_FOUND_SUM: % piece(s) of a received product for % Wrong Product piece(s)', v_found, v_wrong using errcode = '23514';
  end if;
  if v_ours and v_wrong > 0 and v_found = 0 and v_batch is null then
    raise exception 'ECOM_FOUND_REQUIRED: choose the product of ours that was received instead' using errcode = '23514';
  end if;
  return null;
end $$;
create constraint trigger ecom_found_products_complete after insert or delete on public.ecom_found_products
  deferrable initially deferred for each row execute function rms_private.ecom_found_products_complete();
create constraint trigger ecom_item_qualities_found after insert or update or delete on public.ecom_item_qualities
  deferrable initially deferred for each row execute function rms_private.ecom_found_products_complete();

-- 2. The pieces of a batch as goods: a received product takes the place of Wrong Product ------------
create function rms_private.ecom_batch_goods(p_batch uuid)
returns table (item_id uuid, product_id uuid, quality_code text, qty bigint)
language sql stable set search_path = '' as $$
  select q.item_id, i.product_id, q.quality_code, q.qty::bigint
    from public.ecommerce_returns r
    join public.ecom_item_qualities q on q.return_id = r.id
    join public.ecommerce_return_items i on i.id = q.item_id
   where r.batch_id = p_batch
     and not (q.quality_code = 'WRONG_PRODUCT' and exists (select 1 from public.ecom_found_products f where f.item_id = q.item_id))
  union all
  select f.item_id, f.product_id, f.quality_code, f.qty::bigint
    from public.ecommerce_returns r join public.ecom_found_products f on f.return_id = r.id where r.batch_id = p_batch
$$;

-- The received products of an item, for the API.
create function rms_private.ecom_found_json(p_item uuid) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('product_id', f.product_id, 'product_code', f.product_code,
                                               'product_name', f.product_name, 'quality_code', f.quality_code, 'qty', f.qty)
                            order by f.product_name, f.quality_code desc), '[]')
    from public.ecom_found_products f where f.item_id = p_item
$$;

-- At commit: the slips hold every classified piece of the date exactly once, under its own product.
create or replace function rms_private.ecom_batches_complete() returns trigger
language plpgsql set search_path = '' as $$
begin
  if exists (select 1 from public.ecommerce_returns r where r.entry_date = new.entry_date and r.unboxed_at is null
                and (r.status = 'DRAFT' or (r.status not in ('VOIDED', 'CLOSED') and r.batch_id is distinct from new.id)))
     or exists (select 1 from public.ecommerce_returns r join public.ecommerce_return_items i on i.return_id = r.id
                 where r.batch_id = new.id and not exists (select 1 from public.ecom_item_qualities q where q.item_id = i.id))
     or exists (select 1 from public.ecom_carton_slips s where s.batch_id = new.id
                 and s.qty <> (select coalesce(sum(x.qty), 0) from public.ecom_carton_slip_items x where x.slip_id = s.id))
     or exists (
       with goods as (select g.item_id, g.product_id, g.quality_code, g.qty from rms_private.ecom_batch_goods(new.id) g),
            slips as (select x.item_id, s.product_id, s.quality_code, sum(x.qty) as qty
                        from public.ecom_carton_slip_items x join public.ecom_carton_slips s on s.id = x.slip_id
                       where s.batch_id = new.id group by 1, 2, 3)
       (select * from goods except select * from slips) union all (select * from slips except select * from goods)) then
    raise exception 'ECOM_SLIPS_INCOMPLETE: the carton slips must hold every classified piece of the date once' using errcode = '23514';
  end if;
  return null;
end $$;

-- At commit: Packaging gets exactly the Good pieces of the slips, RI exactly the others.
create or replace function rms_private.ecom_goods_handovers_complete() returns trigger
language plpgsql set search_path = '' as $$
begin
  if not exists (select 1 from public.ecom_carton_slips s where s.handover_id = new.id)
     or exists (
       select 1 from (select s.product_id, sum(s.qty) as qty from public.ecom_carton_slips s where s.handover_id = new.id and s.quality_code = 'GOOD' group by 1) a
         full join (select l.product_id, l.handed_qty as qty from public.ecom_packaging_lines l where l.handover_id = new.id) b on b.product_id = a.product_id
        where a.qty is distinct from b.qty)
     or exists (
       with slips as (select x.item_id, s.product_id, s.quality_code, sum(x.qty) as qty
                        from public.ecom_carton_slips s join public.ecom_carton_slip_items x on x.slip_id = s.id
                       where s.handover_id = new.id and s.quality_code <> 'GOOD' group by 1, 2, 3),
            entries as (select e.item_id, e.product_id, e.quality_code, e.handed_qty::bigint as qty
                          from public.ecom_ri_entries e where e.handover_id = new.id)
       (select * from slips except select * from entries) union all (select * from entries except select * from slips)) then
    raise exception 'ECOM_HANDOVER_INCOMPLETE: Good pieces go to Packaging, all others to Intermediate Store RI' using errcode = '23514';
  end if;
  return null;
end $$;

-- One return can bring a damaged piece of the product we sent and one of another product.
drop index public.ecom_ri_entries_once;
create unique index ecom_ri_entries_once on public.ecom_ri_entries (handover_id, item_id, quality_code, product_id)
  nulls not distinct where handover_id is not null;

-- 3. Accounts: the received product has its own row of the date --------------------------------------
-- It counts in no received or quality total (the piece is Wrong Product of the product we sent);
-- `found` says how many pieces came instead of another product.
drop function rms_private.ecom_date_products(date, date);
create function rms_private.ecom_date_products(p_from date, p_to date)
returns table (entry_date date, batch_id uuid, product_id uuid, other_key text, product_code text, product_name text,
               received integer, good integer, damaged integer, other_brand integer, wrong_product integer, unclassified integer,
               cn integer, store integer, adjusted integer, cn_damaged integer, cn_other integer, cn_wrong integer, found integer)
language sql stable set search_path = '' as $$
  with items as (
    select r.entry_date, r.batch_id, i.product_id,
           case when i.product_id is null then lower(btrim(i.different_product_desc)) end as other_key,
           i.product_code_snapshot as code, coalesce(i.product_name_snapshot, i.different_product_desc) as name, i.qty,
           q.good, q.damaged, q.other_brand, q.wrong,
           case when c.id is not null and rms_private.ecom_item_needs_cn(i.resolution_code, i.return_id) then i.resolution_qty else 0 end as cn,
           0 as found
      from public.ecommerce_returns r
      join public.ecommerce_return_items i on i.return_id = r.id
      left join public.ecommerce_refund_credit_notes c on c.return_id = r.id
      cross join lateral (
        select coalesce(sum(x.qty) filter (where x.quality_code = 'GOOD'), 0)::integer as good,
               coalesce(sum(x.qty) filter (where x.quality_code = 'DAMAGED'), 0)::integer as damaged,
               coalesce(sum(x.qty) filter (where x.quality_code = 'OTHER_BRAND'), 0)::integer as other_brand,
               coalesce(sum(x.qty) filter (where x.quality_code = 'WRONG_PRODUCT'), 0)::integer as wrong
          from public.ecom_item_qualities x where x.item_id = i.id) q
     where r.entry_date between p_from and p_to and r.unboxed_at is null and r.status not in ('DRAFT', 'VOIDED')
    union all
    select r.entry_date, r.batch_id, f.product_id, null, f.product_code, f.product_name, 0, 0, 0, 0, 0, 0, f.qty
      from public.ecommerce_returns r join public.ecom_found_products f on f.return_id = r.id
     where r.entry_date between p_from and p_to and r.unboxed_at is null and r.status not in ('DRAFT', 'VOIDED')),
  goods as (
    select i.entry_date, (array_agg(i.batch_id) filter (where i.batch_id is not null))[1] as batch_id, i.product_id, i.other_key,
           max(i.code) as code, max(i.name) as name, sum(i.qty)::integer as received, sum(i.good)::integer as good,
           sum(i.damaged)::integer as damaged, sum(i.other_brand)::integer as other_brand, sum(i.wrong)::integer as wrong,
           sum(i.cn)::integer as cn,
           sum(least(i.cn, i.damaged))::integer as cn_damaged,
           sum(least(greatest(i.cn - i.damaged, 0), i.other_brand))::integer as cn_other,
           sum(least(greatest(i.cn - i.damaged - i.other_brand, 0), i.wrong))::integer as cn_wrong,
           sum(i.found)::integer as found
      from items i group by i.entry_date, i.product_id, i.other_key)
  select g.entry_date, g.batch_id, g.product_id, g.other_key, g.code, g.name, g.received, g.good, g.damaged, g.other_brand, g.wrong,
         g.received - g.good - g.damaged - g.other_brand - g.wrong, g.cn,
         coalesce((select sum(p.stored_qty) from public.ecom_packaging_lines p
                    where p.batch_id = g.batch_id and p.product_id = g.product_id), 0)::integer,
         coalesce((select sum(l.qty) from public.ecom_adjustment_lines l join public.ecom_adjustments a on a.id = l.adjustment_id
                    where a.batch_id = g.batch_id and l.product_id is not distinct from g.product_id
                      and l.other_key is not distinct from g.other_key), 0)::integer,
         g.cn_damaged, g.cn_other, g.cn_wrong, g.found
    from goods g
$$;

-- 4. Rights and texts ------------------------------------------------------------------------------
alter table public.ecom_found_products enable row level security;
revoke all on public.ecom_found_products from anon, authenticated;
grant select, insert, delete on public.ecom_found_products to rms_api;
select rms_private.attach_standard_triggers('public.ecom_found_products'::regclass);
do $$
declare f text;
begin
  for f in select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'rms_private' and p.proname in ('ecom_found_products_guard', 'ecom_found_products_complete', 'ecom_batch_goods',
                                                              'ecom_found_json', 'ecom_date_products') loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    if f !~ 'guard|complete' then execute format('grant execute on function %s to rms_api', f); end if;
  end loop;
end $$;
update public.option_items i set rule_text = 'We sent this product and received another product of ours; it goes by its own condition'
  from public.option_sets s where s.id = i.option_set_id and s.code = 'ECOM_QUALITY_OURS' and i.code = 'WRONG_PRODUCT';
