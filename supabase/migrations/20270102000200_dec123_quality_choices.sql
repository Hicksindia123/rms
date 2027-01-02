-- DEC-123 (management, 2 January 2027): the GS form of online returns offers the qualities that fit
-- the product type. Our Product: Good, Damage, Wrong Product. Different Product: Other Brand,
-- Different Product. The codes stay those of ECOM_ITEM_QUALITY (rule e); only the choice and its
-- label depend on the product type, so ledgers, slips and reports keep counting as before.
insert into public.option_sets (code, name, description, control_type, source_kind, master_ref_type, source_ref, is_system) values
  ('ECOM_QUALITY_OURS', 'Item Quality: Our Product', 'Online Returns - qualities offered for a product of ours.', 'radio', 'STATIC', null, 'DEC-123', true),
  ('ECOM_QUALITY_DIFFERENT', 'Item Quality: Different Product', 'Online Returns - qualities offered for a different product.', 'radio', 'STATIC', null, 'DEC-123', true)
on conflict (code) do nothing;
insert into public.option_items (option_set_id, code, label, allowed_status, rule_text, next_action_text,
                                 remarks, system_behavior, required_fields, sort_order, source_ref)
select os.id, v.code, v.label, 'YES', v.rule_text, null, null, null, '[]'::jsonb, v.sort_order, 'DEC-123'
  from (values
    ('ECOM_QUALITY_OURS', 'GOOD', 'Good', 'Goes to Packaging, then to the Main Store', 10),
    ('ECOM_QUALITY_OURS', 'DAMAGED', 'Damage', 'Goes to Intermediate Store RI; eligible products are sent to the vendor', 20),
    ('ECOM_QUALITY_OURS', 'WRONG_PRODUCT', 'Wrong Product', 'Another item was in the packet; goes to Intermediate Store RI', 30),
    ('ECOM_QUALITY_DIFFERENT', 'OTHER_BRAND', 'Other Brand', 'Goes to Intermediate Store RI', 10),
    ('ECOM_QUALITY_DIFFERENT', 'WRONG_PRODUCT', 'Different Product', 'Goes to Intermediate Store RI', 20)
  ) v(set_code, code, label, rule_text, sort_order)
  join public.option_sets os on os.code = v.set_code
 where not exists (select 1 from public.option_items i where i.option_set_id = os.id and i.code = v.code);

-- The same rule in the database: another brand is always recorded as a different product.
do $$
declare v text; v_old text := 'if v_ret.product_id is not null and new.quality_code in (''OTHER_BRAND'', ''WRONG_PRODUCT'')';
begin
  v := replace(pg_get_functiondef('rms_private.ecom_item_qualities_guard'::regproc), chr(13), '');
  if position(v_old in v) = 0 then raise exception 'DEC-123: anchor not found in ecom_item_qualities_guard'; end if;
  execute replace(v, v_old, 'if v_ret.product_id is not null and new.quality_code = ''OTHER_BRAND'' then
    raise exception ''ECOM_QUALITY_OURS: a product of ours is Good, Damaged or Wrong Product; record another brand as a different product'' using errcode = ''23514'';
  end if;
  ' || v_old);
end $$;
