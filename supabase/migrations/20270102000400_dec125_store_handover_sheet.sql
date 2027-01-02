-- DEC-125 (management, 2 January 2027): Packaging prints a handover sheet (A4) for every issue to
-- the Main Store; the Main Store signs it and then receives the goods in RMS.
-- Layout only. The template ECOM_STORE_SLIP (DEC-109) belonged to the earlier Technician flow and is
-- not printed by any screen since DEC-121. A published template is immutable (G-18): retire it and
-- publish the next version. No goods, stock or status change.
do $$
declare v_tpl public.print_templates%rowtype; v_layout jsonb;
begin
  select * into v_tpl from public.print_templates where code = 'ECOM_STORE_SLIP' and status = 'PUBLISHED';
  if not found then raise exception 'DEC-125: no published ECOM_STORE_SLIP template'; end if;
  v_layout := v_tpl.layout || jsonb_build_object(
    'header_subtitle', 'Goods Handover to Main Store',
    'footer_text', 'Count the goods, write the received quantity and sign. Then receive the goods in RMS.',
    'sections', '[{"id": "header", "title": "Handover", "fields": []}, {"id": "items", "title": "Goods", "fields": []}, {"id": "signatures", "title": "Signatures", "fields": ["signature_blocks"]}]'::jsonb,
    'signature_blocks', '[{"label": "Issued by", "role": "Packaging Department"}, {"label": "Received by", "role": "Main Store"}]'::jsonb);
  update public.print_templates set status = 'RETIRED' where id = v_tpl.id;
  insert into public.print_templates (code, name, version_no, layout, status, snapshot, published_at)
  select 'ECOM_STORE_SLIP', 'Online Returns Handover to Main Store', max(t.version_no) + 1, v_layout, 'PUBLISHED', v_layout, now()
    from public.print_templates t where t.code = 'ECOM_STORE_SLIP';
end $$;
