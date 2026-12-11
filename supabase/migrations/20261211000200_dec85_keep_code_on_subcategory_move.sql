-- =============================================================================================
-- DEC-85 fix (2026-12-11): moving the non-contact product to its own sub-category (migration
-- 20261211000100) deleted the unused product and re-created it with the next code (ITM-00018)
-- because the clean-up step matched products by category + sub-category + name. The clean-up
-- now matches by category + name, so a listed product that changes sub-category is moved and
-- keeps its code. The product gets back its catalogue code ITM-00011 (only when that code is free
-- and the product is unused; the guard on ITM-00010 limits it to the DEC-85 catalogue).
-- =============================================================================================

create or replace function rms_private.apply_product_catalogue_dec85()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ref   constant text := 'DEC-85';
  r       record;
  v_next  integer;
begin
  if not exists (select 1 from public.item_field_library
                  where field_group = 'ACTION' and code = 'SEND_NEW') then
    return false;
  end if;

  create temporary table if not exists pg_temp.dec85_cat (code text, name text, hazard boolean) on commit drop;
  create temporary table if not exists pg_temp.dec85_sub (cat text, code text, name text) on commit drop;
  create temporary table if not exists pg_temp.dec85_prod (cat text, sub text, name text, seq integer) on commit drop;
  create temporary table if not exists pg_temp.dec85_field (
    scope text, cat text, sub text, field_group text, code text, label text, sort_order integer,
    default_department text) on commit drop;
  create temporary table if not exists pg_temp.dec85_head (
    sub text, code text, label text, is_wastage boolean, requires_weight boolean,
    can_issue_to_store boolean, sort_order integer) on commit drop;
  create temporary table if not exists pg_temp.dec85_store (cat text, sub text, store text) on commit drop;
  truncate pg_temp.dec85_cat, pg_temp.dec85_sub, pg_temp.dec85_prod, pg_temp.dec85_field,
           pg_temp.dec85_head, pg_temp.dec85_store;

  insert into pg_temp.dec85_cat values ('THERMOMETER', 'Thermometer', true);
  insert into pg_temp.dec85_sub values
    ('THERMOMETER', 'DIGITAL_THERMOMETER', 'Digital Thermometer'),
    ('THERMOMETER', 'PRISMATIC_THERMOMETER', 'Prismatic Thermometer'),
    ('THERMOMETER', 'OVAL_THERMOMETER', 'Oval Thermometer'),
    ('THERMOMETER', 'NON_CONTACT_THERMOMETER', 'Non Contact Thermometer');
  insert into pg_temp.dec85_prod values
    ('THERMOMETER', 'DIGITAL_THERMOMETER', 'DMT-102 Digital (with Beeper Alarm)', 1),
    ('THERMOMETER', 'DIGITAL_THERMOMETER', 'DMT-106A Candy Digital Thermometer (Bucket)', 2),
    ('THERMOMETER', 'DIGITAL_THERMOMETER', 'MT-401R Digital Fast Read', 3),
    ('THERMOMETER', 'DIGITAL_THERMOMETER', 'DMT-423 Flexible Digital Thermometer', 4),
    ('THERMOMETER', 'DIGITAL_THERMOMETER', 'DMT-437 Baby Digital Thermometer', 5),
    ('THERMOMETER', 'DIGITAL_THERMOMETER', 'DT-10 Digital Thermometer', 6),
    ('THERMOMETER', 'DIGITAL_THERMOMETER', 'DMT-425T Akutem Digital Thermometer', 7),
    ('THERMOMETER', 'DIGITAL_THERMOMETER', 'MT-201 Oval Digital Thermometer', 8),
    ('THERMOMETER', 'DIGITAL_THERMOMETER', 'DT-12 Digital Thermometer', 9),
    ('THERMOMETER', 'DIGITAL_THERMOMETER', 'ECO XL Mercury Free Thermometer', 10),
    ('THERMOMETER', 'NON_CONTACT_THERMOMETER', 'NT-Infra Infrared Non-Contact Thermometer', 11),
    ('THERMOMETER', 'PRISMATIC_THERMOMETER', 'A-01 Akutem Thermometer', 12),
    ('THERMOMETER', 'PRISMATIC_THERMOMETER', 'A-02 Dumark (Blister Pack)', 13),
    ('THERMOMETER', 'PRISMATIC_THERMOMETER', 'A-03 Optima (Inblister Pack)', 14),
    ('THERMOMETER', 'PRISMATIC_THERMOMETER', 'A-05 Rectal (Blister Pack)', 15),
    ('THERMOMETER', 'PRISMATIC_THERMOMETER', 'A-06 Veterinary (Blister Pack)', 16),
    ('THERMOMETER', 'OVAL_THERMOMETER', 'O-01 Oval Thermometers', 17);
  -- Categorization + Department Routing per sub-category; the suggested department per condition
  -- (DEC-78 configuration) follows the CSV hints "Waste Management (Wastage), Mercury Extraction
  -- (Inner Broken/Body Broken), Grading (Visually Ok)".
  insert into pg_temp.dec85_field values
    ('SUBCATEGORY', 'THERMOMETER', 'DIGITAL_THERMOMETER', 'CATEGORISATION', 'THD_VISUALLY_OK', 'Visually Ok', 10, null),
    ('SUBCATEGORY', 'THERMOMETER', 'DIGITAL_THERMOMETER', 'CATEGORISATION', 'THD_DIRTY_SCRATCHED', 'Dirty/Scratched', 20, null),
    ('SUBCATEGORY', 'THERMOMETER', 'DIGITAL_THERMOMETER', 'CATEGORISATION', 'THD_DAMAGED', 'Damaged', 30, null),
    ('SUBCATEGORY', 'THERMOMETER', 'DIGITAL_THERMOMETER', 'DEPARTMENT', 'REPAIR', null, 10, null),
    ('SUBCATEGORY', 'THERMOMETER', 'DIGITAL_THERMOMETER', 'DEPARTMENT', 'WASTE_MANAGEMENT', null, 20, null),
    -- Non Contact (DEC-85 follow-up): the CSV's Digital masters, its own sub-category (store OP).
    ('SUBCATEGORY', 'THERMOMETER', 'NON_CONTACT_THERMOMETER', 'CATEGORISATION', 'THD_VISUALLY_OK', 'Visually Ok', 10, null),
    ('SUBCATEGORY', 'THERMOMETER', 'NON_CONTACT_THERMOMETER', 'CATEGORISATION', 'THD_DIRTY_SCRATCHED', 'Dirty/Scratched', 20, null),
    ('SUBCATEGORY', 'THERMOMETER', 'NON_CONTACT_THERMOMETER', 'CATEGORISATION', 'THD_DAMAGED', 'Damaged', 30, null),
    ('SUBCATEGORY', 'THERMOMETER', 'NON_CONTACT_THERMOMETER', 'DEPARTMENT', 'REPAIR', null, 10, null),
    ('SUBCATEGORY', 'THERMOMETER', 'NON_CONTACT_THERMOMETER', 'DEPARTMENT', 'WASTE_MANAGEMENT', null, 20, null),
    ('SUBCATEGORY', 'THERMOMETER', 'PRISMATIC_THERMOMETER', 'CATEGORISATION', 'THP_VISUALLY_OK', 'Visually Ok', 10, 'GRADING'),
    ('SUBCATEGORY', 'THERMOMETER', 'PRISMATIC_THERMOMETER', 'CATEGORISATION', 'THP_BULB_BROKEN_WITHOUT_MERCURY', 'Bulb Broken without Mercury', 20, 'WASTE_MANAGEMENT'),
    ('SUBCATEGORY', 'THERMOMETER', 'PRISMATIC_THERMOMETER', 'CATEGORISATION', 'THP_BROKEN_WITH_MERCURY', 'Broken with Mercury', 30, 'MERCURY_EXTRACTION'),
    ('SUBCATEGORY', 'THERMOMETER', 'PRISMATIC_THERMOMETER', 'DEPARTMENT', 'WASTE_MANAGEMENT', null, 10, null),
    ('SUBCATEGORY', 'THERMOMETER', 'PRISMATIC_THERMOMETER', 'DEPARTMENT', 'MERCURY_EXTRACTION', null, 20, null),
    ('SUBCATEGORY', 'THERMOMETER', 'PRISMATIC_THERMOMETER', 'DEPARTMENT', 'GRADING', null, 30, null),
    ('SUBCATEGORY', 'THERMOMETER', 'OVAL_THERMOMETER', 'CATEGORISATION', 'THO_INNER_BROKEN', 'Inner Broken', 10, 'MERCURY_EXTRACTION'),
    ('SUBCATEGORY', 'THERMOMETER', 'OVAL_THERMOMETER', 'CATEGORISATION', 'THO_BODY_BROKEN', 'Body Broken', 20, 'MERCURY_EXTRACTION'),
    ('SUBCATEGORY', 'THERMOMETER', 'OVAL_THERMOMETER', 'CATEGORISATION', 'THO_VISUALLY_OK', 'Visually Ok', 30, 'GRADING'),
    ('SUBCATEGORY', 'THERMOMETER', 'OVAL_THERMOMETER', 'CATEGORISATION', 'THO_WASTAGE', 'Wastage', 40, 'WASTE_MANAGEMENT'),
    ('SUBCATEGORY', 'THERMOMETER', 'OVAL_THERMOMETER', 'DEPARTMENT', 'WASTE_MANAGEMENT', null, 10, null),
    ('SUBCATEGORY', 'THERMOMETER', 'OVAL_THERMOMETER', 'DEPARTMENT', 'MERCURY_EXTRACTION', null, 20, null),
    ('SUBCATEGORY', 'THERMOMETER', 'OVAL_THERMOMETER', 'DEPARTMENT', 'GRADING', null, 30, null),
    -- Final Actions: Allowed (Send New, Send Repaired) / Not Allowed; Issue CN for Management.
    ('CATEGORY', 'THERMOMETER', null, 'ACTION', 'SEND_NEW', null, 10, null),
    ('CATEGORY', 'THERMOMETER', null, 'ACTION', 'SEND_REPAIRED', null, 20, null),
    ('CATEGORY', 'THERMOMETER', null, 'ACTION', 'ISSUE_CN', null, 30, null),
    ('CATEGORY', 'THERMOMETER', null, 'ACTION', 'NOT_ALLOWED', null, 40, null);
  -- Receiving Back From Departments (Heads), per sub-category.
  insert into pg_temp.dec85_head values
    ('DIGITAL_THERMOMETER', 'THD_REPAIRED', 'Repaired', false, false, true, 10),
    ('DIGITAL_THERMOMETER', 'THD_FINISHED_GOODS', 'Finished Goods', false, false, true, 20),
    ('DIGITAL_THERMOMETER', 'THD_WASTAGE', 'Wastage', true, false, false, 30),
    ('NON_CONTACT_THERMOMETER', 'THD_REPAIRED', 'Repaired', false, false, true, 10),
    ('NON_CONTACT_THERMOMETER', 'THD_FINISHED_GOODS', 'Finished Goods', false, false, true, 20),
    ('NON_CONTACT_THERMOMETER', 'THD_WASTAGE', 'Wastage', true, false, false, 30),
    ('PRISMATIC_THERMOMETER', 'THP_RECORD_MERCURY', 'Record Mercury (in Grams)', false, true, false, 110),
    ('PRISMATIC_THERMOMETER', 'THP_FINISHED_GOODS', 'Finished Goods', false, false, true, 120),
    ('PRISMATIC_THERMOMETER', 'THP_WASTAGE', 'Wastage', true, false, false, 130),
    ('PRISMATIC_THERMOMETER', 'THP_NON_REPAIRABLE_LOOSE', 'Non-Repairable (Loose)', false, false, false, 140),
    ('PRISMATIC_THERMOMETER', 'THP_NON_REPAIRABLE_HARD', 'Non-Repairable (Hard)', false, false, false, 150),
    ('PRISMATIC_THERMOMETER', 'THP_REPAIRABLE_MERCURY_CRACK', 'Repairable (Mercury Crack)', false, false, false, 160),
    ('PRISMATIC_THERMOMETER', 'THP_REPAIRABLE_SLIP', 'Repairable (Slip)', false, false, false, 170),
    ('OVAL_THERMOMETER', 'THO_RECORD_MERCURY', 'Record Mercury (in Grams)', false, true, false, 210),
    ('OVAL_THERMOMETER', 'THO_FINISHED_GOODS', 'Finished Goods', false, false, true, 220),
    ('OVAL_THERMOMETER', 'THO_WASTAGE', 'Wastage', true, false, false, 230),
    ('OVAL_THERMOMETER', 'THO_NON_REPAIRABLE_LOOSE', 'Non-Repairable (Loose)', false, false, false, 240),
    ('OVAL_THERMOMETER', 'THO_NON_REPAIRABLE_HARD', 'Non-Repairable (Hard)', false, false, false, 250),
    ('OVAL_THERMOMETER', 'THO_REPAIRABLE_MERCURY_CRACK', 'Repairable (Mercury Crack)', false, false, false, 260),
    ('OVAL_THERMOMETER', 'THO_REPAIRABLE_SLIP', 'Repairable (Slip)', false, false, false, 270);
  insert into pg_temp.dec85_store values
    ('THERMOMETER', 'DIGITAL_THERMOMETER', 'DT'),
    ('THERMOMETER', 'PRISMATIC_THERMOMETER', 'OP'),
    ('THERMOMETER', 'OVAL_THERMOMETER', 'OP'),
    ('THERMOMETER', 'NON_CONTACT_THERMOMETER', 'OP');

  -- Departments of the list (shared codes) ------------------------------------------------------
  insert into public.item_field_library
    (field_group, code, label, sort_order, is_active, is_wastage, source_ref)
  values
    ('DEPARTMENT', 'REPAIR',             'Technician',         10, true, false, v_ref),
    ('DEPARTMENT', 'MERCURY_EXTRACTION', 'Mercury Extraction', 20, true, false, v_ref),
    ('DEPARTMENT', 'GRADING',            'Grading',            30, true, false, v_ref),
    ('DEPARTMENT', 'WASTE_MANAGEMENT',   'Waste Management',   40, true, true,  v_ref)
  on conflict (field_group, code) do update
     set label = excluded.label, sort_order = excluded.sort_order, is_active = true,
         is_wastage = excluded.is_wastage, source_ref = excluded.source_ref;

  -- Conditions (each sub-category its own codes) + suggested department.
  insert into public.item_field_library
    (field_group, code, label, sort_order, is_active, is_wastage, source_ref, default_department_id)
  select distinct on (f.code) 'CATEGORISATION', f.code, f.label, f.sort_order, true, false, v_ref, d.id
    from pg_temp.dec85_field f
    left join public.item_field_library d on d.field_group = 'DEPARTMENT' and d.code = f.default_department
   where f.field_group = 'CATEGORISATION'
   order by f.code, f.sub
  on conflict (field_group, code) do update
     set label = excluded.label, sort_order = excluded.sort_order, is_active = true,
         source_ref = excluded.source_ref, default_department_id = excluded.default_department_id;

  update public.item_field_library
     set is_active = true
   where not is_active and field_group = 'ACTION'
     and code in (select code from pg_temp.dec85_field where field_group = 'ACTION');

  -- Received-back heads -------------------------------------------------------------------------
  insert into public.department_outcome_heads
    (code, label, description, is_wastage, returns_to_routing, forces_not_allowed,
     requires_weight, can_issue_to_store, sort_order, is_active, destination_location_code)
  select distinct on (h.code) h.code, h.label,
         case when h.code like 'THD\_%' then 'Digital / Non Contact Thermometer' else s.name end || ': ' || h.label
           || case when h.can_issue_to_store then ' (ready sellable: may be issued to the Main Store)' else '' end,
         h.is_wastage, false, false, h.requires_weight, h.can_issue_to_store, h.sort_order, true, null
    from pg_temp.dec85_head h
    join pg_temp.dec85_sub s on s.code = h.sub
   order by h.code, h.sub
  on conflict (code) do update
     set label = excluded.label, description = excluded.description,
         is_wastage = excluded.is_wastage, returns_to_routing = false, forces_not_allowed = false,
         requires_weight = excluded.requires_weight, can_issue_to_store = excluded.can_issue_to_store,
         sort_order = excluded.sort_order, is_active = true, destination_location_code = null;

  -- Waste Management: no receiving (DEC-81 user answer kept).
  update public.system_settings
     set value = (select jsonb_agg(distinct x order by x)
                    from jsonb_array_elements_text(value || '["WASTE_MANAGEMENT"]'::jsonb) x)
   where key = 'department.no_work_codes' and jsonb_typeof(value) = 'array'
     and not (value ? 'WASTE_MANAGEMENT');

  -- Categories + sub-categories ------------------------------------------------------------------
  insert into public.product_categories
    (code, name, requires_full_opening, supports_battery, supports_dismantling, hazard_capable, is_active)
  select code, name, false, false, false, hazard, true from pg_temp.dec85_cat
  on conflict (code) do update
     set name = excluded.name, requires_full_opening = false, supports_battery = false,
         supports_dismantling = false, hazard_capable = excluded.hazard_capable, is_active = true;

  insert into public.product_subcategories (category_id, code, name, is_active)
  select c.id, s.code, s.name, true
    from pg_temp.dec85_sub s join public.product_categories c on c.code = s.cat
  on conflict (category_id, code) do update set name = excluded.name, is_active = true;

  -- Remove everything else: deleted when unused, deactivated when history references it -----------
  for r in
    select p.id from public.products p
      join public.product_categories c on c.id = p.category_id
      left join public.product_subcategories s on s.id = p.subcategory_id
     -- Matched on category + name: a listed product that changes sub-category is MOVED by the
     -- product loop below (code kept), never deleted and re-created (fix 20261211000200).
     where not exists (select 1 from pg_temp.dec85_prod d
                        where d.cat = c.code and d.name = p.name)
  loop
    begin
      delete from public.item_field_assignments where product_id = r.id;
      delete from public.product_pack_sizes where product_id = r.id;
      delete from public.stock_items where product_id = r.id;
      delete from public.products where id = r.id;
    exception when foreign_key_violation then
      update public.products set is_active = false where id = r.id and is_active;
      delete from public.item_field_assignments where product_id = r.id;
    end;
  end loop;

  delete from public.item_field_assignments a
   where a.category_id in (select c.id from public.product_categories c
                            where c.code not in (select code from pg_temp.dec85_cat))
      or a.subcategory_id in (select s.id from public.product_subcategories s
                                join public.product_categories c on c.id = s.category_id
                               where (c.code, s.code) not in (select cat, code from pg_temp.dec85_sub));
  delete from public.intermediate_store_category_map m
   where m.category_id in (select c.id from public.product_categories c
                            where c.code not in (select code from pg_temp.dec85_cat))
      or m.subcategory_id in (select s.id from public.product_subcategories s
                                join public.product_categories c on c.id = s.category_id
                               where (c.code, s.code) not in (select cat, code from pg_temp.dec85_sub));
  delete from public.department_outcome_head_categories m
   where m.category_id in (select c.id from public.product_categories c
                            where c.code not in (select code from pg_temp.dec85_cat))
      or m.subcategory_id in (select s.id from public.product_subcategories s
                                join public.product_categories c on c.id = s.category_id
                               where (c.code, s.code) not in (select cat, code from pg_temp.dec85_sub));

  for r in
    select s.id from public.product_subcategories s
      join public.product_categories c on c.id = s.category_id
     where (c.code, s.code) not in (select cat, code from pg_temp.dec85_sub)
  loop
    begin
      delete from public.product_subcategories where id = r.id;
    exception when foreign_key_violation then
      update public.product_subcategories set is_active = false where id = r.id and is_active;
    end;
  end loop;

  for r in
    select c.id from public.product_categories c
     where c.code not in (select code from pg_temp.dec85_cat)
  loop
    begin
      delete from public.product_categories where id = r.id;
    exception when foreign_key_violation then
      update public.product_categories set is_active = false where id = r.id and is_active;
    end;
  end loop;

  -- Conditions and departments that are not listed (conditions first: their suggested department
  -- may be one of the departments).
  update public.item_field_library l
     set is_active = false
   where l.field_group in ('CATEGORISATION', 'DEPARTMENT') and l.is_active
     and l.code not in (select f.code from pg_temp.dec85_field f where f.field_group = l.field_group);
  update public.item_field_library l
     set default_department_id = null
   where l.default_department_id in (select d.id from public.item_field_library d
                                      where d.field_group = 'DEPARTMENT' and not d.is_active);
  delete from public.item_field_assignments a
   where a.field_id in (select l.id from public.item_field_library l
                         where l.field_group in ('CATEGORISATION', 'DEPARTMENT') and not l.is_active);
  for r in
    select l.id from public.item_field_library l
     where l.field_group in ('CATEGORISATION', 'DEPARTMENT') and not l.is_active
     order by (l.field_group = 'DEPARTMENT'), l.code
  loop
    begin
      delete from public.item_field_library where id = r.id;
    exception when foreign_key_violation then
      null;  -- referenced by history: stays, inactive
    end;
  end loop;

  -- Received-back heads that are not listed.
  update public.department_outcome_heads h
     set is_active = false
   where h.is_active and h.code not in (select code from pg_temp.dec85_head);
  delete from public.department_outcome_head_categories m
   where m.outcome_head_id in (select id from public.department_outcome_heads where not is_active);
  for r in select h.id from public.department_outcome_heads h where not h.is_active loop
    begin
      delete from public.department_outcome_heads where id = r.id;
    exception when foreign_key_violation then
      null;  -- referenced by receipts: stays, inactive
    end;
  end loop;

  -- Products of the list (codes continue the ITM-nnnnn series; ITM-00001 on an empty table) -------
  for r in
    select d.name, c.id as cat_id, s.id as sub_id
      from pg_temp.dec85_prod d
      join public.product_categories c on c.code = d.cat
      join public.product_subcategories s on s.category_id = c.id and s.code = d.sub
     order by d.seq
  loop
    update public.products
       set subcategory_id = r.sub_id, is_active = true
     where category_id = r.cat_id and name = r.name
       and (subcategory_id, is_active) is distinct from (r.sub_id, true);
    if not exists (select 1 from public.products where category_id = r.cat_id and name = r.name) then
      select coalesce(max(substring(code from '^ITM-([0-9]+)$')::integer), 0) + 1 into v_next
        from public.products;
      insert into public.products (code, name, category_id, subcategory_id, uom)
      values ('ITM-' || lpad(v_next::text, 5, '0'), r.name, r.cat_id, r.sub_id, 'PCS');
    end if;
  end loop;

  -- Assignments: exactly the list ----------------------------------------------------------------
  create temporary table if not exists pg_temp.dec85_asg (
    scope text, category_id uuid, subcategory_id uuid, field_id uuid, field_group text,
    sort_order integer) on commit drop;
  truncate pg_temp.dec85_asg;
  insert into pg_temp.dec85_asg
  select f.scope,
         case when f.scope = 'CATEGORY' then c.id end,
         case when f.scope = 'SUBCATEGORY' then s.id end,
         l.id, f.field_group, f.sort_order
    from pg_temp.dec85_field f
    join public.product_categories c on c.code = f.cat
    left join public.product_subcategories s on s.category_id = c.id and s.code = f.sub
    join public.item_field_library l on l.field_group = f.field_group and l.code = f.code;

  delete from public.item_field_assignments a
   where (a.category_id in (select c.id from public.product_categories c
                             where c.code in (select code from pg_temp.dec85_cat))
          or a.subcategory_id in (select s.id from public.product_subcategories s
                                    join public.product_categories c on c.id = s.category_id
                                   where c.code in (select code from pg_temp.dec85_cat))
          or a.product_id in (select p.id from public.products p
                                join public.product_categories c on c.id = p.category_id
                               where c.code in (select code from pg_temp.dec85_cat)))
     and not exists (
       select 1 from pg_temp.dec85_asg d
        where d.scope = a.scope_type and d.field_id = a.field_id and a.is_included
          and d.sort_order = a.sort_order
          and d.category_id is not distinct from a.category_id
          and d.subcategory_id is not distinct from a.subcategory_id);

  insert into public.item_field_assignments
    (field_id, field_group, scope_type, category_id, subcategory_id, is_included, sort_order)
  select d.field_id, d.field_group, d.scope, d.category_id, d.subcategory_id, true, d.sort_order
    from pg_temp.dec85_asg d
  on conflict (scope_type, scope_id, field_id) do nothing;

  -- Head map (sub-category scope) -------------------------------------------------------------------
  delete from public.department_outcome_head_categories m
   where m.category_id in (select c.id from public.product_categories c
                            where c.code in (select code from pg_temp.dec85_cat))
      or m.subcategory_id in (select s.id from public.product_subcategories s
                                join public.product_categories c on c.id = s.category_id
                               where c.code in (select code from pg_temp.dec85_cat));
  insert into public.department_outcome_head_categories (outcome_head_id, category_id, subcategory_id)
  select oh.id, null, s.id
    from pg_temp.dec85_head h
    join public.department_outcome_heads oh on oh.code = h.code
    join public.product_subcategories s on s.code = h.sub
    join public.product_categories c on c.id = s.category_id and c.code = 'THERMOMETER';

  -- Intermediate stores ---------------------------------------------------------------------------
  delete from public.intermediate_store_category_map m
   where m.category_id in (select c.id from public.product_categories c
                            where c.code in (select code from pg_temp.dec85_cat))
      or m.subcategory_id in (select s.id from public.product_subcategories s
                                join public.product_categories c on c.id = s.category_id
                               where c.code in (select code from pg_temp.dec85_cat));
  insert into public.intermediate_store_category_map (store_id, category_id, subcategory_id)
  select st.id, case when m.sub is null then c.id end, s.id
    from pg_temp.dec85_store m
    join public.intermediate_stores st on st.code = m.store
    join public.product_categories c on c.code = m.cat
    left join public.product_subcategories s on s.category_id = c.id and s.code = m.sub;

  drop table pg_temp.dec85_asg, pg_temp.dec85_cat, pg_temp.dec85_sub, pg_temp.dec85_prod,
             pg_temp.dec85_field, pg_temp.dec85_head, pg_temp.dec85_store;
  return true;
end;
$$;
revoke all on function rms_private.apply_product_catalogue_dec85() from public, anon, authenticated;
comment on function rms_private.apply_product_catalogue_dec85() is
  'DEC-85: replaces the product catalogue and its masters with items_new.csv; Non Contact Thermometer is its own sub-category (store OP) with the Digital masters (idempotent; false = library not seeded yet, nothing done).';

-- The product moved by 20261211000100 was re-created with the next code; give it back its CSV
-- code ITM-00011 when that code is free and the product was never used (no goods slip line).
update public.products p
   set code = 'ITM-00011'
 where p.name = 'NT-Infra Infrared Non-Contact Thermometer'
   and p.code <> 'ITM-00011'
   and not exists (select 1 from public.products x where x.code = 'ITM-00011')
   and not exists (select 1 from public.gs_items gi where gi.product_id = p.id)
   and exists (select 1 from public.products y where y.code = 'ITM-00010'
                  and y.name = 'ECO XL Mercury Free Thermometer');

select rms_private.apply_product_catalogue_dec85();
