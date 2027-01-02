-- DEC-122 (management, 2 January 2027): one thermal slip per category for the online returns of a
-- date - Good, Damaged / Wastage, Different / Wrong - instead of one A5 slip per product.
-- The carton slip rows stay: the handover, Packaging and the RI ledger count by product.
-- Also: pieces recorded as a different product that turn out to be ours (after the handover).

-- 1. Configuration -------------------------------------------------------------------------------
insert into public.option_sets (code, name, description, control_type, source_kind, master_ref_type, source_ref, is_system) values
  ('ECOM_SLIP_CATEGORY', 'Online Returns Slip', 'Online Returns - the printed slips of a date, one per category.', 'dropdown', 'STATIC', null, 'DEC-122', true)
on conflict (code) do nothing;
insert into public.option_items (option_set_id, code, label, allowed_status, rule_text, next_action_text,
                                 remarks, system_behavior, required_fields, sort_order, source_ref)
select os.id, v.code, v.label, 'YES', v.rule_text, null, null, null, '[]'::jsonb, v.sort_order, 'DEC-122'
  from (values
    ('GOOD', 'Good', 'Good pieces, to Packaging', 10),
    ('DAMAGED', 'Damaged / Wastage', 'Damaged pieces, to Intermediate Store RI; Send To Vendor is marked on the slip', 20),
    ('DIFFERENT', 'Different / Wrong', 'Other Brand and Wrong/Different Product, to Intermediate Store RI', 30)
  ) v(code, label, rule_text, sort_order)
  join public.option_sets os on os.code = 'ECOM_SLIP_CATEGORY'
 where not exists (select 1 from public.option_items i where i.option_set_id = os.id and i.code = v.code);

insert into public.system_settings (key, value, category, description, source_ref) values
  ('ecommerce_slip_width_mm', '80'::jsonb, 'ecommerce', 'Paper width of the thermal slips of online returns in mm (50 to 110).', 'DEC-122')
on conflict (key) do nothing;

-- A published template is immutable (G-18): retire it and publish the next version.
do $$
declare v_tpl public.print_templates%rowtype; v_layout jsonb;
begin
  select * into v_tpl from public.print_templates where code = 'ECOM_CARTON_SLIP' and status = 'PUBLISHED';
  if not found then raise exception 'DEC-122: no published ECOM_CARTON_SLIP template'; end if;
  v_layout := v_tpl.layout || jsonb_build_object('paper_size', 'LABEL', 'header_subtitle', 'Online Returns',
                                                 'footer_text', 'One slip per category. Keep it with the goods.');
  update public.print_templates set status = 'RETIRED' where id = v_tpl.id;
  insert into public.print_templates (code, name, version_no, layout, status, snapshot, published_at)
  select 'ECOM_CARTON_SLIP', 'Online Returns Slip', max(t.version_no) + 1, v_layout, 'PUBLISHED', v_layout, now()
    from public.print_templates t where t.code = 'ECOM_CARTON_SLIP';
end $$;

-- 2. Every print of a category slip --------------------------------------------------------------
create table public.ecom_category_slip_prints (
  id            uuid primary key default gen_random_uuid(),
  batch_id      uuid not null references public.ecom_batches (id) on delete restrict,
  category_code text not null check (category_code in ('GOOD', 'DAMAGED', 'DIFFERENT')),
  copy_no       integer not null check (copy_no > 0),
  qty           integer not null check (qty > 0),
  created_at    timestamptz not null default now(),
  created_by    uuid not null default rms_private.current_actor() references public.profiles (id) on delete restrict,
  unique (batch_id, category_code, copy_no)
);
comment on table public.ecom_category_slip_prints is
  'DEC-122: every print of a category slip with the pieces it showed. Printing never changes a status.';
create trigger aa_flow_guard before insert or update or delete on public.ecom_category_slip_prints
  for each row execute function rms_private.ecom_flow_guard('EXECUTIVE', '');
alter table public.ecom_category_slip_prints enable row level security;
revoke all on public.ecom_category_slip_prints from anon, authenticated;
grant select, insert, update on public.ecom_category_slip_prints to rms_api;
select rms_private.attach_standard_triggers('public.ecom_category_slip_prints'::regclass);

-- 3. A "different product" that is ours ----------------------------------------------------------
-- After the handover the product of a return is fixed. One exception: the whole line was recorded as
-- not ours and the correction has already taken every piece out of the RI ledger.
create function rms_private.ecom_found_ours(o public.ecommerce_return_items, n public.ecommerce_return_items)
returns boolean language sql stable set search_path = '' as $$
  select o.product_id is null and n.product_id is not null and n.qty = o.qty
     and exists (select 1 from public.ecommerce_returns r where r.id = o.return_id and r.batch_id is not null)
     and exists (select 1 from public.ecom_ri_entries e where e.item_id = o.id)
     and not exists (select 1 from public.ecom_ri_entries e cross join lateral rms_private.ecom_ri_balances(e.id) b
                      where e.item_id = o.id and (e.received_qty is null or b.available + b.at_vendor + b.to_check > 0))
$$;
revoke all on function rms_private.ecom_found_ours(public.ecommerce_return_items, public.ecommerce_return_items) from public, anon, authenticated;
grant execute on function rms_private.ecom_found_ours(public.ecommerce_return_items, public.ecommerce_return_items) to rms_api;

do $$
declare v text; v_old text := 'perform rms_private.ecom_assert_correctable(old.return_id,
      (new.product_type_code';
begin
  v := replace(pg_get_functiondef('rms_private.ecommerce_return_items_guard'::regproc), chr(13), '');
  v_old := replace(v_old, chr(13), '');
  if position(v_old in v) = 0 then raise exception 'DEC-122: anchor not found in ecommerce_return_items_guard'; end if;
  execute replace(v, v_old, 'perform rms_private.ecom_assert_correctable(old.return_id,
      not rms_private.ecom_found_ours(old, new) and (new.product_type_code');
end $$;
