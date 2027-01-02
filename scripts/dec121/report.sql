-- DEC-121: reconciliation report of 28-12-2026 and 29-12-2026 (reads only).
\pset null '-'
\echo
\echo '1. GS and pieces per date'
select x.entry_date, count(distinct x.return_id) as gs, sum(x.qty) as pieces, coalesce(sum(x.q_qty) filter (where x.quality_code = 'GOOD'), 0) as good,
       coalesce(sum(x.q_qty) filter (where x.quality_code = 'DAMAGED'), 0) as damaged,
       coalesce(sum(x.q_qty) filter (where x.quality_code = 'OTHER_BRAND'), 0) as other_brand,
       coalesce(sum(x.q_qty) filter (where x.quality_code = 'WRONG_PRODUCT'), 0) as wrong_different,
       coalesce(sum(x.qty) filter (where x.quality_code is null), 0) as without_quality
  from (select r.entry_date, r.id as return_id, case when row_number() over (partition by i.id order by q.quality_code) = 1 then i.qty else 0 end as qty, q.quality_code, q.qty as q_qty
          from public.ecommerce_returns r join public.ecommerce_return_items i on i.return_id = r.id left join public.ecom_item_qualities q on q.item_id = i.id
         where r.entry_date in ('2026-12-28', '2026-12-29') and r.status <> 'VOIDED') x
 group by 1 order by 1;
\echo '2. Old status -> new status'
select b.entry_date, h.handover_no, os.label as old_status, h.superseded_at is not null as moved, b.stage as new_status, b.received, b.unclassified as without_quality, b.unanswered as without_portal_check
  from rms_private.ecom_date_board('2026-12-28', '2026-12-29') b
  join public.ecommerce_handovers h on h.entry_date = b.entry_date
  left join public.option_items os on os.code = h.status and os.option_set_id = (select id from public.option_sets where code = 'ECOM_HANDOVER_STATUS') order by 1;
\echo '3. Per product: Technician result and recorded quality'
select h.entry_date, l.product_code, l.product_name, l.qty as received, l.good_qty as tech_good, l.damaged_qty as tech_damaged, l.vendor_qty as tech_vendor,
       coalesce(sum(q.qty) filter (where q.quality_code = 'GOOD'), 0) as good_recorded,
       l.qty - coalesce(sum(q.qty), 0) as staff_to_record,
       case when l.good_qty is null then 'Technician gave no result' when l.good_qty <> l.qty then 'Technician split is per product, not per GS' end as why
  from public.ecommerce_handovers h join public.ecommerce_handover_lines l on l.handover_id = h.id
  left join public.ecommerce_returns r on r.handover_id = h.id
  left join public.ecommerce_return_items i on i.return_id = r.id and i.product_id = l.product_id
  left join public.ecom_item_qualities q on q.item_id = i.id
 where l.product_id is not null and h.entry_date in ('2026-12-28', '2026-12-29')
 group by h.entry_date, l.id order by 1, 3;
\echo '4. Records for manual review: staff look at the goods and record the quality in RMS'
select r.entry_date, r.return_no, r.order_id, coalesce(i.product_code_snapshot, 'different product') as product, coalesce(i.product_name_snapshot, i.different_product_desc) as name, i.qty
  from public.ecommerce_returns r join public.ecommerce_return_items i on i.return_id = r.id
 where r.entry_date in ('2026-12-28', '2026-12-29') and r.status <> 'VOIDED' and not exists (select 1 from public.ecom_item_qualities q where q.item_id = i.id) order by 1, 2;
\echo '5. Stock of the two dates by location (none = not yet counted in by Packaging or RI)'
select l.code as location, sum(b.qty) as pieces from public.stock_balances b join public.inventory_locations l on l.id = b.location_id
 where b.qty > 0 and b.lot_id in (select hl.lot_id from public.ecommerce_handover_lines hl join public.ecommerce_handovers h on h.id = hl.handover_id where h.entry_date in ('2026-12-28', '2026-12-29')) group by 1;
\echo '6. Movements written by the migration'
select count(*) as movements, coalesce(sum(qty), 0) as pieces, count(distinct idempotency_key) as distinct_keys from public.stock_movements where reference_type = 'ECOM_DEC121_MIGRATION';
\echo '7. Duplicate GS numbers (must be 0)'
select count(*) as duplicates from (select return_no from public.ecommerce_returns group by 1 having count(*) > 1) d;
