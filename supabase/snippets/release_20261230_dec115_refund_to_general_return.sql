-- DEC-115 (user request 2026-12-30), ONE TIME, own server only: six returns were recorded as Refund before
-- General Return existed. Flipkart's reports of 30 Dec 2026 show them as courier returns without a
-- delivery date. A recorded answer is immutable, so the guard is off for this one update; the audit
-- trigger stays on and each return gets an event. All six or nothing; a second run changes nothing.
begin;
alter table public.ecommerce_return_items disable trigger ecommerce_return_items_guard;
do $$
declare
  v_nos text[] := array['ECR/2026-27/00002', 'ECR/2026-27/00004', 'ECR/2026-27/00080',
                        'ECR/2026-27/00090', 'ECR/2026-27/00095', 'ECR/2026-27/00096'];
  v_label text; v_ids uuid[]; v_n integer;
begin
  perform 1 from public.ecommerce_returns where return_no = any(v_nos) order by id for update;
  select oi.label into strict v_label from public.option_items oi join public.option_sets s on s.id = oi.option_set_id
   where s.code = 'ECOM_PORTAL_RESOLUTION' and oi.code = 'GENERAL_RETURN' and oi.is_active;
  select array_agg(i.id) into v_ids
    from public.ecommerce_returns r join public.ecommerce_return_items i on i.return_id = r.id
   where r.return_no = any(v_nos) and r.platform_code = 'FLIPKART' and r.status = 'PENDING_UNBOXING'
     and r.handover_id is null and i.resolution_code = 'REFUND' and i.line_no = 1
     and not exists (select 1 from public.ecommerce_refund_credit_notes c where c.return_id = r.id);
  if coalesce(cardinality(v_ids), 0) = 0 then raise notice 'DEC-115: nothing to correct'; return; end if;
  if cardinality(v_ids) <> 6 then raise exception 'DEC-115: % of 6 returns are as expected, nothing is changed', cardinality(v_ids); end if;
  update public.ecommerce_return_items set resolution_code = 'GENERAL_RETURN', resolution_label = v_label where id = any(v_ids);
  get diagnostics v_n = row_count;
  insert into public.ecommerce_return_events (return_id, event_code, from_status, to_status, details)
  select i.return_id, 'RESOLUTION_CORRECTED', r.status, r.status,
         jsonb_build_object('from', 'REFUND', 'to', 'GENERAL_RETURN', 'decision', 'DEC-115',
                            'note', 'Flipkart reports: courier return, never delivered to the customer')
    from public.ecommerce_return_items i join public.ecommerce_returns r on r.id = i.return_id where i.id = any(v_ids);
  raise notice 'DEC-115: % returns corrected', v_n;
end $$;
set constraints all immediate;  -- the deferred checks run now; the table cannot be altered before
alter table public.ecommerce_return_items enable trigger ecommerce_return_items_guard;
commit;
