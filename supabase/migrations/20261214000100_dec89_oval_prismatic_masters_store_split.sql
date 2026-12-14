-- =============================================================================================
-- DEC-89 (user request 2026-12-14): Oval / Prismatic thermometer masters, Production department,
-- Non-Contact + Room thermometers to the RI store
--
-- 1. Department "Production" (PRODUCTION) with its own location DEPT_PRODUCTION (DEC-87 Send To
--    Vendor pattern: location + department.location_by_code entry).
-- 2. rms_private.apply_thermometer_masters_dec89() (runs on the DEC-87 catalogue):
--    * the Mercury / Glass Thermometers sub-category is split into
--        - Oval Thermometers (OVAL_THERMOMETERS): every product whose name contains "OVAL";
--        - Prismatic Thermometers (PRISMATIC_THERMOMETERS): every other product of it.
--      Product codes are kept (DEC-85 keep-code rule). The emptied Mercury / Glass sub-category is
--      deleted, or deactivated when history references it.
--    * their previous categorisation mapping is removed (sub-category and product scope) and
--      replaced, at sub-category scope, with exactly the user's lists:
--        Oval       - categorisation: Inner Broken, Body Broken, Visually Ok, Wastage
--        Prismatic  - categorisation: Visually Ok, Body Broken with Mercury (new
--                     COND_BODY_BROKEN_WITH_MERCURY), Wastage
--        both       - department routing: Grading, Mercury Extraction, Production, Waste Management
--                   - received-back heads: Packaged Goods (RTN_PACKAGED_GOODS, may be issued to
--                     the Main Store), Receive Mercury (in gms) (RTN_RECEIVE_MERCURY, weight in grams)
--                   - final actions: Send New, Issue CN, Not Allowed. Allowed = Send New; Issue CN
--                     goes through Management approval and the store may send Not Allowed / Send
--                     New pieces to Management with an Issue CN proposal (DEC-75 / DEC-85, store
--                     setting store_analysis.management_proposals; Issue CN stays refused to
--                     stores - DEC-69/70).
--    * stores: Oval + Prismatic -> OP; Infrared & Non-Contact and Room & Environmental -> RI (were
--      OP). Digital Clinical stays DT (the DT store has no non-contact / room thermometers).
--    Idempotent. Returns false when the DEC-87 catalogue is not loaded (fresh `supabase db reset`
--    with the test seed); after loading it run supabase/snippets/release_20261214_dec89_thermometer_masters.sql.
-- No guard G-01...G-23 is weakened: assignments, the head map and the store map are configuration
-- read by the existing guards (G-18 outcome scope, G-21 resolved profile).
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- 1. Production: location + location map
-- ---------------------------------------------------------------------------------------------
insert into public.inventory_locations (code, name, location_class, custodian_role_id)
select 'DEPT_PRODUCTION', 'Department: Production', 'TECHNICIAN', r.id
  from (select 1) x
  left join public.roles r on r.code = 'INTERMEDIATE_STORE_MANAGER'
on conflict (code) do nothing;

update public.system_settings
   set value = value || '{"PRODUCTION": "DEPT_PRODUCTION"}'::jsonb,
       source_ref = coalesce(source_ref || ', ', '') || 'DEC-89'
 where key = 'department.location_by_code'
   and jsonb_typeof(value) = 'object'
   and not (value ? 'PRODUCTION');

-- ---------------------------------------------------------------------------------------------
-- 2. Oval / Prismatic masters + store split
-- ---------------------------------------------------------------------------------------------
create or replace function rms_private.apply_thermometer_masters_dec89()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ref    constant text := 'DEC-89';
  v_cat    uuid;
  v_old    uuid;
  v_oval   uuid;
  v_prism  uuid;
  r        record;
begin
  select id into v_cat from public.product_categories where code = 'THERMOMETERS';
  if v_cat is null
     or not exists (select 1 from public.item_field_library
                     where field_group = 'ACTION' and code = 'SEND_NEW') then
    return false;  -- DEC-87 catalogue not loaded
  end if;

  -- Department Production (shared code; label = user wording).
  insert into public.item_field_library
    (field_group, code, label, sort_order, is_active, is_wastage, returns_to_routing, source_ref)
  values ('DEPARTMENT', 'PRODUCTION', 'Production', 60, true, false, false, v_ref)
  on conflict (field_group, code) do update
     set label = excluded.label, is_active = true, is_wastage = false, returns_to_routing = false;

  -- Conditions: the four existing ones are reused (re-activated if needed); one new one.
  update public.item_field_library
     set is_active = true
   where field_group = 'CATEGORISATION' and not is_active
     and code in ('COND_INNER_BROKEN', 'COND_BODY_BROKEN', 'COND_VISUALLY_OK', 'COND_WASTAGE');
  insert into public.item_field_library
    (field_group, code, label, sort_order, is_active, is_wastage, returns_to_routing,
     requires_expiry_months, source_ref, default_department_id)
  select 'CATEGORISATION', 'COND_BODY_BROKEN_WITH_MERCURY', 'Body Broken with Mercury', 35, true,
         false, false, false, v_ref, d.id
    from (select 1) x
    left join public.item_field_library d
      on d.field_group = 'DEPARTMENT' and d.code = 'MERCURY_EXTRACTION'
  on conflict (field_group, code) do update
     set label = excluded.label, is_active = true;

  -- Final actions used here (shared codes).
  update public.item_field_library
     set is_active = true
   where not is_active and field_group = 'ACTION'
     and code in ('SEND_NEW', 'ISSUE_CN', 'NOT_ALLOWED');

  -- Received-back heads.
  insert into public.department_outcome_heads
    (code, label, description, is_wastage, returns_to_routing, forces_not_allowed,
     requires_weight, can_issue_to_store, sort_order, is_active, destination_location_code)
  values
    ('RTN_PACKAGED_GOODS', 'Packaged Goods',
     'Packaged sellable pieces: may be issued to the Main Store.',
     false, false, false, false, true, 60, true, null),
    ('RTN_RECEIVE_MERCURY', 'Receive Mercury (in gms)',
     'Mercury recovered from the pieces, booked with its weight in grams.',
     false, false, false, true, false, 70, true, null)
  on conflict (code) do update
     set label = excluded.label, is_active = true;

  -- Sub-categories.
  insert into public.product_subcategories (category_id, code, name, is_active)
  values (v_cat, 'OVAL_THERMOMETERS', 'Oval Thermometers', true),
         (v_cat, 'PRISMATIC_THERMOMETERS', 'Prismatic Thermometers', true)
  on conflict (category_id, code) do update set is_active = true;
  select id into v_oval from public.product_subcategories
   where category_id = v_cat and code = 'OVAL_THERMOMETERS';
  select id into v_prism from public.product_subcategories
   where category_id = v_cat and code = 'PRISMATIC_THERMOMETERS';
  select id into v_old from public.product_subcategories
   where category_id = v_cat and code = 'MERCURY_GLASS_THERMOMETERS';

  -- Products of Mercury / Glass: "OVAL" in the name -> Oval, every other one -> Prismatic.
  if v_old is not null then
    update public.products
       set subcategory_id = case when upper(name) like '%OVAL%' then v_oval else v_prism end
     where subcategory_id = v_old;
    delete from public.item_field_assignments where subcategory_id = v_old;
    delete from public.department_outcome_head_categories where subcategory_id = v_old;
    delete from public.intermediate_store_category_map where subcategory_id = v_old;
    begin
      delete from public.product_subcategories where id = v_old;
    exception when foreign_key_violation then
      update public.product_subcategories set is_active = false where id = v_old and is_active;
    end;
  end if;

  -- Previous mapping of these products removed: no product-scope override of the lists below.
  delete from public.item_field_assignments a
   where a.field_group in ('CATEGORISATION', 'DEPARTMENT', 'ACTION')
     and a.product_id in (select p.id from public.products p
                           where p.subcategory_id in (v_oval, v_prism));

  -- Sub-category lists: exactly the user's (CATEGORISATION / DEPARTMENT / ACTION groups).
  create temporary table if not exists pg_temp.dec89_asg (
    sub_id uuid, field_group text, code text, sort_order integer) on commit drop;
  truncate pg_temp.dec89_asg;
  insert into pg_temp.dec89_asg values
    (v_oval,  'CATEGORISATION', 'COND_INNER_BROKEN', 10),
    (v_oval,  'CATEGORISATION', 'COND_BODY_BROKEN', 20),
    (v_oval,  'CATEGORISATION', 'COND_VISUALLY_OK', 30),
    (v_oval,  'CATEGORISATION', 'COND_WASTAGE', 40),
    (v_prism, 'CATEGORISATION', 'COND_VISUALLY_OK', 10),
    (v_prism, 'CATEGORISATION', 'COND_BODY_BROKEN_WITH_MERCURY', 20),
    (v_prism, 'CATEGORISATION', 'COND_WASTAGE', 30);
  insert into pg_temp.dec89_asg
  select s.id, x.field_group, x.code, x.sort_order
    from (values (v_oval), (v_prism)) s(id)
   cross join (values
     ('DEPARTMENT', 'GRADING', 10),
     ('DEPARTMENT', 'MERCURY_EXTRACTION', 20),
     ('DEPARTMENT', 'PRODUCTION', 30),
     ('DEPARTMENT', 'WASTE_MANAGEMENT', 40),
     ('ACTION', 'SEND_NEW', 10),
     ('ACTION', 'ISSUE_CN', 20),
     ('ACTION', 'NOT_ALLOWED', 30)) as x(field_group, code, sort_order);

  if (select count(*) from pg_temp.dec89_asg a
        join public.item_field_library l on l.field_group = a.field_group and l.code = a.code
                                        and l.is_active)
     <> (select count(*) from pg_temp.dec89_asg) then
    raise exception 'DEC-89: a condition, department or action of the lists is missing from the library';
  end if;

  delete from public.item_field_assignments a
   where a.subcategory_id in (v_oval, v_prism)
     and a.field_group in ('CATEGORISATION', 'DEPARTMENT', 'ACTION')
     and not exists (
       select 1 from pg_temp.dec89_asg d
         join public.item_field_library l on l.field_group = d.field_group and l.code = d.code
        where d.sub_id = a.subcategory_id and l.id = a.field_id
          and a.is_included and a.sort_order = d.sort_order);
  insert into public.item_field_assignments
    (field_id, field_group, scope_type, category_id, subcategory_id, product_id, is_included, sort_order)
  select l.id, d.field_group, 'SUBCATEGORY', null, d.sub_id, null, true, d.sort_order
    from pg_temp.dec89_asg d
    join public.item_field_library l on l.field_group = d.field_group and l.code = d.code
  on conflict (scope_type, scope_id, field_id) do nothing;
  drop table pg_temp.dec89_asg;

  -- Received-back heads of the two sub-categories (sub-category heads replace the category's).
  delete from public.department_outcome_head_categories
   where subcategory_id in (v_oval, v_prism)
     and outcome_head_id not in (select id from public.department_outcome_heads
                                  where code in ('RTN_PACKAGED_GOODS', 'RTN_RECEIVE_MERCURY'));
  insert into public.department_outcome_head_categories (outcome_head_id, category_id, subcategory_id)
  select h.id, null, s.id
    from public.department_outcome_heads h
   cross join (values (v_oval), (v_prism)) s(id)
   where h.code in ('RTN_PACKAGED_GOODS', 'RTN_RECEIVE_MERCURY')
     and not exists (select 1 from public.department_outcome_head_categories m
                      where m.subcategory_id = s.id and m.outcome_head_id = h.id);

  -- Intermediate stores: Oval + Prismatic -> OP; Non-Contact + Room -> RI.
  for r in
    select s.id as sub_id, st.id as store_id
      from (values ('OVAL_THERMOMETERS', 'OP'), ('PRISMATIC_THERMOMETERS', 'OP'),
                   ('INFRARED_NON_CONTACT', 'RI'), ('ROOM_ENVIRONMENTAL', 'RI')) m(sub, store)
      join public.product_subcategories s on s.category_id = v_cat and s.code = m.sub
      join public.intermediate_stores st on st.code = m.store
  loop
    delete from public.intermediate_store_category_map
     where subcategory_id = r.sub_id and store_id <> r.store_id;
    insert into public.intermediate_store_category_map (store_id, category_id, subcategory_id)
    select r.store_id, null, r.sub_id
     where not exists (select 1 from public.intermediate_store_category_map
                        where subcategory_id = r.sub_id and store_id = r.store_id);
  end loop;

  return true;
end;
$$;
revoke all on function rms_private.apply_thermometer_masters_dec89() from public, anon, authenticated;
comment on function rms_private.apply_thermometer_masters_dec89() is
  'DEC-89: Oval / Prismatic thermometer sub-categories with their own categorisation, departments (incl. Production), received-back heads and actions; Non-Contact + Room thermometers to store RI (idempotent; false = DEC-87 catalogue not loaded).';

select rms_private.apply_thermometer_masters_dec89();
