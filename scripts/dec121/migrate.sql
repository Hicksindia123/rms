-- DEC-121: moves the online returns of 28-12-2026 and 29-12-2026 (and no other date) from the retired
-- Technician flow into the new goods flow. Run through scripts/dec121/migrate.sh, which adds BEGIN and
-- then ROLLBACK (preview) or COMMIT (apply): the preview runs exactly these statements.
--   * nothing is deleted; the old handovers stay and are marked superseded
--   * a second run finds nothing to do
--   * a quality is written only where the Technician's result is certain: every piece of that product
--     and date was received and Good. Everything else is left for the staff to look at and record.
--   * the pieces leave the Technician location in the books; Packaging / RI count them in again, so a
--     piece is never in two stock locations. No goods are marked as handed over.
\set ON_ERROR_STOP on
set local statement_timeout = '60s';
set local lock_timeout = '10s';

create temp table m_dates on commit drop as select unnest(array[date '2026-12-28', date '2026-12-29']) as d;

create temp view m_figures as
  select x.d as entry_date,
         (select count(*) from public.ecommerce_returns r where r.entry_date = x.d and r.status <> 'VOIDED') as returns,
         (select coalesce(sum(i.qty), 0) from public.ecommerce_return_items i join public.ecommerce_returns r on r.id = i.return_id
           where r.entry_date = x.d and r.status <> 'VOIDED') as pieces,
         (select md5(coalesce(string_agg(concat_ws('|', r.id, r.return_no, r.status, r.order_id, r.handover_id, i.id, i.product_id, i.qty, i.resolution_code, i.resolution_qty), ',' order by i.id), ''))
            from public.ecommerce_returns r join public.ecommerce_return_items i on i.return_id = r.id where r.entry_date = x.d) as entries_hash,
         (select coalesce(sum(b.qty), 0) from public.stock_balances b
            join public.inventory_locations l on l.id = b.location_id and l.code = 'DEPT_TECHNICIAN_REPAIR'
           where b.lot_id in (select hl.lot_id from public.ecommerce_handover_lines hl join public.ecommerce_handovers h on h.id = hl.handover_id where h.entry_date = x.d)) as technician_stock
    from m_dates x;
create temp table m_before on commit drop as select * from m_figures;
create temp table m_other on commit drop as
  select (select count(*) from public.ecommerce_returns where entry_date not in (select d from m_dates)) as returns,
         (select count(*) from public.ecom_item_qualities q join public.ecommerce_returns r on r.id = q.return_id where r.entry_date not in (select d from m_dates)) as qualities,
         (select coalesce(sum(qty), 0) from public.stock_balances) as all_stock;

do $$
declare
  v_actor uuid; v_loc uuid; h record; l record; i record; v_bal integer;
begin
  select ur.user_id into v_actor from public.user_roles ur
    join public.roles r on r.id = ur.role_id and r.code = 'SUPER_ADMIN'
    join public.profiles p on p.id = ur.user_id and p.is_active order by p.created_at limit 1;
  if v_actor is null then raise exception 'DEC-121 migration: no active Super Admin to record as the user'; end if;
  perform set_config('app.user_id', v_actor::text, true);
  select id into strict v_loc from public.inventory_locations where code = 'DEPT_TECHNICIAN_REPAIR';

  for h in select * from public.ecommerce_handovers where entry_date in (select d from m_dates) order by entry_date for update loop
    perform rms_private.ecom_lock_date(h.entry_date);
    if h.superseded_at is not null then
      raise notice '% (%) is already moved: nothing to do', h.handover_no, h.entry_date;
      continue;
    end if;
    if h.status not in ('ISSUED', 'AT_TECHNICIAN', 'CATEGORISED') then
      raise exception 'DEC-121 migration: % is %; its goods already left the Technician. Stop and look at it by hand', h.handover_no, h.status;
    end if;
    if exists (select 1 from public.ecommerce_returns r where r.entry_date = h.entry_date and r.status = 'DRAFT') then
      raise exception 'DEC-121 migration: unfinished gate entries on %; finish or void them first', h.entry_date;
    end if;
    if (select coalesce(sum(i2.qty), 0) from public.ecommerce_return_items i2 join public.ecommerce_returns r on r.id = i2.return_id
         where r.handover_id = h.id and i2.product_id is not null)
       <> (select coalesce(sum(hl.qty), 0) from public.ecommerce_handover_lines hl where hl.handover_id = h.id and hl.product_id is not null) then
      raise exception 'DEC-121 migration: the returns of % do not add up to its handover', h.entry_date;
    end if;

    -- 1. certain qualities
    for i in
      select it.id, it.return_id, it.qty from public.ecommerce_return_items it
        join public.ecommerce_returns r on r.id = it.return_id
        join public.ecommerce_handover_lines hl on hl.handover_id = h.id and hl.product_id = it.product_id
       where r.handover_id = h.id and r.status not in ('VOIDED', 'CLOSED') and h.status = 'CATEGORISED'
         and hl.tech_received_qty = hl.qty and hl.good_qty = hl.qty
         and not exists (select 1 from public.ecom_item_qualities q where q.item_id = it.id) loop
      insert into public.ecom_item_qualities (return_id, item_id, quality_code, qty) values (i.return_id, i.id, 'GOOD', i.qty);
      insert into public.ecom_quality_changes (return_id, item_id, source, before, after, reason)
      values (i.return_id, i.id, 'TECHNICIAN_MIGRATED', '[]',
              jsonb_build_array(jsonb_build_object('quality_code', 'GOOD', 'qty', i.qty, 'found_desc', null)),
              format('DEC-121 migration: the Technician found every piece of this product Good (%s)', h.handover_no));
    end loop;

    -- 2. out of the Technician location, through the stock function and once only (G-16)
    for l in select hl.* from public.ecommerce_handover_lines hl where hl.handover_id = h.id and hl.lot_id is not null order by hl.line_no loop
      select b.qty into v_bal from public.stock_balances b where b.lot_id = l.lot_id and b.location_id = v_loc;
      if coalesce(v_bal, 0) <> coalesce(l.tech_received_qty, l.qty) then
        raise exception 'DEC-121 migration: % % has % pc in stock, % expected', h.handover_no, l.product_code, coalesce(v_bal, 0), coalesce(l.tech_received_qty, l.qty);
      end if;
      if v_bal > 0 then
        perform rms_private.rms_move_stock(l.lot_id, v_loc, null, v_bal, 'ADJUST', 'ECOM_DEC121_MIGRATION', h.id,
          format('ecom-dec121-migration:%s:%s', h.id, l.id), v_actor,
          format('Technician flow of %s replaced (DEC-121); Packaging or RI counts the pieces in again', h.handover_no));
      end if;
    end loop;

    -- 3. the old handover stays as history
    update public.ecommerce_handovers set superseded_at = now(),
           superseded_reason = 'Technician flow replaced by the online returns workflow (DEC-121)' where id = h.id;
  end loop;
end $$;
set constraints all immediate;

-- Safety: the entries themselves and every other date are untouched.
do $$
begin
  if exists (select 1 from m_before b join m_figures f using (entry_date)
              where (b.returns, b.pieces, b.entries_hash) is distinct from (f.returns, f.pieces, f.entries_hash)) then
    raise exception 'DEC-121 migration: a gate entry changed; nothing is saved';
  end if;
  if (select returns from m_other) <> (select count(*) from public.ecommerce_returns where entry_date not in (select d from m_dates))
     or (select qualities from m_other) <> (select count(*) from public.ecom_item_qualities q join public.ecommerce_returns r on r.id = q.return_id where r.entry_date not in (select d from m_dates))
     or (select all_stock from m_other) - (select coalesce(sum(technician_stock), 0) from m_before) <> (select coalesce(sum(qty), 0) from public.stock_balances) then
    raise exception 'DEC-121 migration: something outside the two dates changed; nothing is saved';
  end if;
  if exists (select 1 from m_figures where technician_stock <> 0) then
    raise exception 'DEC-121 migration: pieces are still at the Technician; nothing is saved';
  end if;
end $$;
