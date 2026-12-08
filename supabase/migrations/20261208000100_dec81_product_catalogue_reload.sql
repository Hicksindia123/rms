-- =============================================================================================
-- DEC-81 (user request 2026-12-08): the product catalogue and its masters are REPLACED by the
-- business list PRODUCTS.xlsx (65 products, 14 categories, 25 sub-categories):
--   Category -> Sub-Category -> Product, Categorization, Department Routing, Receiving Back From
--   Departments (Heads) and Final Actions (Allowed / Not Allowed: Send New, Send Repaired,
--   Issue CN — the DEC-75 verdicts + Management CN, unchanged).
--
-- User answers 2026-12-08:
--   * "Waste" is a no-receiving department (like Issue To Store): department.no_work_codes gets
--     WASTE_MANAGEMENT; categories with receiving "SKIP" get no received-back heads.
--   * "Mercury Receiving (with Weight)": a real weight field (section 2).
--   * Hot Water Bottle "Technician" and "Repair" are two departments (REPAIR / new REPAIR_UNIT).
--   * Room Thermometer "NR" = new department NOT_REPAIRABLE "NR (Not Repairable)", no receiving.
--
-- 1. Received-back heads per SUB-CATEGORY (Thermometer and BP Monitor differ per sub-category).
--    department_outcome_head_categories gets subcategory_id (exactly one of category /
--    sub-category). Rule rms_private.outcome_head_ids_for_item(category, sub-category): the heads
--    mapped to the sub-category; else those mapped to the category; else the heads mapped to
--    nothing (DEC-77 rule unchanged for categories). The DB receipt-line trigger and the API use
--    the product's sub-category.
-- 2. department_outcome_heads.requires_weight (configuration) + department_receipt_lines
--    .weight_grams: a head that requires a weight is received only with weight_grams > 0, any
--    other head only without (DB trigger WEIGHT_REQUIRED / WEIGHT_NOT_APPLICABLE + service 422);
--    the weight of a booked line cannot change (G-18, history).
-- 3. rms_private.apply_product_catalogue_dec81(): idempotent, DEC-59 / DEC-77 pattern.
--    "Remove all existing products and their categorisation masters": every product, category,
--    sub-category, CATEGORISATION / DEPARTMENT library entry and outcome head that is not in the
--    list is DELETED when nothing references it, otherwise DEACTIVATED (history keeps resolving,
--    AMD-10 / G-18). Each category keeps its own condition and head codes (DEC-77 user answer);
--    departments are shared codes. Sub-category scope where the list differs per sub-category
--    (Thermometer, BP Monitor), category scope elsewhere; actions on every category.
--    Stores: Digital + Non Contact Thermometer -> DT, Prismatic / Oval / Room Thermometer -> OP
--    (the old DMT / mercury mapping), every other category -> RI.
--    Returns false (does nothing) on a fresh `supabase db reset` (library not seeded yet when
--    migrations run): the repo seed keeps the catalogue the automated tests are written against
--    (as DEC-59). supabase/snippets/release_20261208_dec81_catalogue.sql applies it to a local
--    database after a reset.
-- No guard G-01…G-22 is changed or weakened.
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- 1. Received-back heads per sub-category
-- ---------------------------------------------------------------------------------------------
alter table public.department_outcome_head_categories
  alter column category_id drop not null,
  add column subcategory_id uuid references public.product_subcategories (id) on delete cascade,
  add constraint department_outcome_head_categories_one_target
    check (num_nonnulls(category_id, subcategory_id) = 1),
  add constraint department_outcome_head_categories_sub_key unique (outcome_head_id, subcategory_id);
create index department_outcome_head_categories_subcategory_idx
  on public.department_outcome_head_categories (subcategory_id);

comment on table public.department_outcome_head_categories is
  'DEC-77 / DEC-81: limits a received-back head to a category or a sub-category. Sub-category mapping wins, then category mapping; unmapped heads serve categories without any.';

create or replace function rms_private.outcome_head_ids_for_item(
  p_category_id uuid, p_subcategory_id uuid)
returns setof uuid
language sql
stable
set search_path = ''
as $$
  select h.id
    from public.department_outcome_heads h
   where case
           when p_subcategory_id is not null
                and exists (select 1 from public.department_outcome_head_categories m
                             where m.subcategory_id = p_subcategory_id)
             then exists (select 1 from public.department_outcome_head_categories m
                           where m.subcategory_id = p_subcategory_id and m.outcome_head_id = h.id)
           when exists (select 1 from public.department_outcome_head_categories m
                         where m.category_id = p_category_id)
             then exists (select 1 from public.department_outcome_head_categories m
                           where m.category_id = p_category_id and m.outcome_head_id = h.id)
           else not exists (select 1 from public.department_outcome_head_categories m
                             where m.outcome_head_id = h.id)
         end
$$;
revoke all on function rms_private.outcome_head_ids_for_item(uuid, uuid) from public, anon, authenticated;
grant execute on function rms_private.outcome_head_ids_for_item(uuid, uuid) to rms_api;
comment on function rms_private.outcome_head_ids_for_item(uuid, uuid) is
  'DEC-81: received-back heads (active or not) for a category + sub-category: sub-category heads, else category heads, else the heads mapped to nothing.';

-- Same answer as before for a category (no sub-category given).
create or replace function rms_private.outcome_head_ids_for_category(p_category_id uuid)
returns setof uuid
language sql
stable
set search_path = ''
as $$
  select rms_private.outcome_head_ids_for_item(p_category_id, null)
$$;

create or replace function rms_private.department_receipt_lines_outcome_scope()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cat    uuid;
  v_sub    uuid;
  v_line   integer;
  v_head   text;
begin
  select gi.category_id, p.subcategory_id, gi.line_no into v_cat, v_sub, v_line
    from public.department_routing_lines rl
    join public.gs_items gi on gi.id = rl.gs_item_id
    left join public.products p on p.id = gi.product_id
   where rl.id = new.routing_line_id;
  if not found then
    return new;  -- the receipt-line guard reports the unknown routing line
  end if;
  if new.outcome_head_id not in (select rms_private.outcome_head_ids_for_item(v_cat, v_sub)) then
    select code into v_head from public.department_outcome_heads where id = new.outcome_head_id;
    raise exception 'G-18: outcome % is not available for the category of item line % (DEC-77, DEC-81)',
      coalesce(v_head, new.outcome_head_id::text), v_line
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 2. Weight on receiving (Mercury Receiving)
-- ---------------------------------------------------------------------------------------------
alter table public.department_outcome_heads
  add column requires_weight boolean not null default false;
comment on column public.department_outcome_heads.requires_weight is
  'DEC-81: pieces received back with this head are booked with their weight in grams (e.g. Mercury Receiving).';

alter table public.department_receipt_lines
  add column weight_grams numeric(12, 3)
    constraint department_receipt_lines_weight_grams_check check (weight_grams is null or weight_grams > 0);
comment on column public.department_receipt_lines.weight_grams is
  'DEC-81: weight in grams, required exactly when the outcome head requires a weight.';

create or replace function rms_private.department_receipt_lines_weight()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_required boolean;
  v_code     text;
begin
  if tg_op = 'UPDATE' then
    if new.weight_grams is distinct from old.weight_grams then
      raise exception 'G-18: the weight of a receipt line is history (DEC-81)' using errcode = '42501';
    end if;
    return new;
  end if;
  select h.requires_weight, h.code into v_required, v_code
    from public.department_outcome_heads h where h.id = new.outcome_head_id;
  if coalesce(v_required, false) and new.weight_grams is null then
    raise exception 'WEIGHT_REQUIRED: outcome % is received with its weight in grams (DEC-81)', v_code
      using errcode = 'P0001';
  end if;
  if not coalesce(v_required, false) and new.weight_grams is not null then
    raise exception 'WEIGHT_NOT_APPLICABLE: outcome % takes no weight (DEC-81)', v_code
      using errcode = 'P0001';
  end if;
  return new;
end
$$;
revoke all on function rms_private.department_receipt_lines_weight() from public, anon, authenticated;

create trigger trg_dept_receipt_lines_weight
  before insert or update on public.department_receipt_lines
  for each row execute function rms_private.department_receipt_lines_weight();

-- ---------------------------------------------------------------------------------------------
-- 3. The catalogue
-- ---------------------------------------------------------------------------------------------
create or replace function rms_private.apply_product_catalogue_dec81()
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_ref   constant text := 'DEC-81';
  r       record;
  v_cat   uuid;
  v_sub   uuid;
  v_next  integer;
begin
  -- Library not seeded yet (fresh reset, migrations run before seed.sql): nothing to do.
  if not exists (select 1 from public.item_field_library
                  where field_group = 'ACTION' and code = 'SEND_NEW') then
    return false;
  end if;

  -- The list (generated from PRODUCTS.xlsx) -------------------------------------------------
  create temporary table if not exists pg_temp.dec81_cat (
    code text, name text, hazard boolean) on commit drop;
  create temporary table if not exists pg_temp.dec81_sub (
    cat text, code text, name text) on commit drop;
  create temporary table if not exists pg_temp.dec81_prod (
    cat text, sub text, name text, seq integer) on commit drop;
  create temporary table if not exists pg_temp.dec81_field (
    scope text, cat text, sub text, field_group text, code text, label text, sort_order integer)
    on commit drop;
  create temporary table if not exists pg_temp.dec81_head (
    scope text, cat text, sub text, code text, label text, is_wastage boolean,
    requires_weight boolean, sort_order integer) on commit drop;
  create temporary table if not exists pg_temp.dec81_store (
    cat text, sub text, store text) on commit drop;
  truncate pg_temp.dec81_cat, pg_temp.dec81_sub, pg_temp.dec81_prod, pg_temp.dec81_field,
           pg_temp.dec81_head, pg_temp.dec81_store;

  insert into pg_temp.dec81_cat values
    ('THERMOMETER', 'Thermometer', true),
    ('BP_MONITOR', 'BP Monitor', false),
    ('NEBULIZER', 'Nebulizer', false),
    ('OXIMETER', 'Oximeter', false),
    ('VAPORIZER', 'Vaporizer', false),
    ('PREGNANCY_TEST_KIT', 'Pregnancy Test Kit', false),
    ('CREPE_BANDAGES', 'Crepe Bandages', false),
    ('HOT_WATER_BOTTLE', 'Hot Water Bottle', false),
    ('TAPE_DIAPERS', 'Tape Diapers', false),
    ('PANT_DIAPERS', 'Pant Diapers', false),
    ('STETHOSCOPE', 'Stethoscope', false),
    ('AIR_MATTRESS', 'Air Mattress', false),
    ('WEIGHING_SCALE', 'Weighing Scale', false),
    ('SPHYGMOMANOMETER', 'Sphygmomanometer', false);
  insert into pg_temp.dec81_sub values
    ('THERMOMETER', 'DIGITAL_THERMOMETER', 'Digital Thermometer'),
    ('THERMOMETER', 'PRISMATIC_THERMOMETER', 'Prismatic Thermometer'),
    ('THERMOMETER', 'OVAL_THERMOMETER', 'Oval Thermometer'),
    ('THERMOMETER', 'ROOM_THERMOMETER', 'Room Thermometer'),
    ('THERMOMETER', 'NON_CONTACT_THERMOMETER', 'Non Contact Thermometer'),
    ('BP_MONITOR', 'DIGITAL_BP_MONITOR', 'Digital BP Monitor'),
    ('NEBULIZER', 'COMPRESSOR_NEBULIZER', 'Compressor Nebulizer'),
    ('OXIMETER', 'PULSE_OXIMETER', 'Pulse Oximeter'),
    ('VAPORIZER', 'VAPORIZER', 'Vaporizer'),
    ('PREGNANCY_TEST_KIT', 'PREGNANCY_TEST_STRIP', 'Pregnancy Test Strip'),
    ('PREGNANCY_TEST_KIT', 'PREGNANCY_TEST_CARD', 'Pregnancy Test Card'),
    ('CREPE_BANDAGES', 'CREPE_BANDAGE_HICKS', 'Crepe Bandage (Hicks)'),
    ('CREPE_BANDAGES', 'CREPE_BANDAGE_REGULAR_FLEXI', 'Crepe Bandage (Regular) Flexi'),
    ('HOT_WATER_BOTTLE', 'HOT_WATER_BOTTLE', 'Hot Water Bottle'),
    ('HOT_WATER_BOTTLE', 'ELECTRIC_HOT_WATER_BOTTLE', 'Electric Hot Water Bottle'),
    ('HOT_WATER_BOTTLE', 'HOT_WATER_BOTTLE_WITH_COVER', 'Hot Water Bottle with Cover'),
    ('TAPE_DIAPERS', 'ADULT_TAPE_DIAPERS', 'Adult Tape Diapers'),
    ('PANT_DIAPERS', 'ADULT_DIAPER_PANT', 'Adult Diaper Pant'),
    ('STETHOSCOPE', 'STETHOSCOPE', 'Stethoscope'),
    ('BP_MONITOR', 'ANEROID_BP_MONITOR', 'Aneroid BP Monitor'),
    ('AIR_MATTRESS', 'AIR_MATTRESS', 'Air Mattress'),
    ('WEIGHING_SCALE', 'DIGITAL_WEIGHING_SCALE', 'Digital Weighing Scale'),
    ('WEIGHING_SCALE', 'MECHANICAL_WEIGHING_SCALE', 'Mechanical Weighing Scale'),
    ('WEIGHING_SCALE', 'PERSONAL_WEIGHING_SCALE', 'Personal Weighing Scale'),
    ('SPHYGMOMANOMETER', 'SPHYGMOMANOMETER', 'Sphygmomanometer');
  insert into pg_temp.dec81_prod values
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
    ('THERMOMETER', 'DIGITAL_THERMOMETER', 'NT-Infra Infrared Non-Contact Thermometer', 11),
    ('THERMOMETER', 'PRISMATIC_THERMOMETER', 'A-01 Akutem Thermometer', 12),
    ('THERMOMETER', 'PRISMATIC_THERMOMETER', 'A-02 Dumark (Blister Pack)', 13),
    ('THERMOMETER', 'PRISMATIC_THERMOMETER', 'A-03 Optima (Inblister Pack)', 14),
    ('THERMOMETER', 'PRISMATIC_THERMOMETER', 'A-05 Rectal (Blister Pack)', 15),
    ('THERMOMETER', 'PRISMATIC_THERMOMETER', 'A-06 Veterinary (Blister Pack)', 16),
    ('THERMOMETER', 'OVAL_THERMOMETER', 'O-01 Oval Thermometers', 17),
    ('THERMOMETER', 'ROOM_THERMOMETER', 'Large Room Thermometer', 18),
    ('THERMOMETER', 'ROOM_THERMOMETER', 'Big Room Thermometer', 19),
    ('THERMOMETER', 'NON_CONTACT_THERMOMETER', 'NC-201 Non Contact Thermometer', 20),
    ('BP_MONITOR', 'DIGITAL_BP_MONITOR', 'N-825 Digital BP Monitor', 21),
    ('BP_MONITOR', 'DIGITAL_BP_MONITOR', 'N-820 Digital BP Monitor', 22),
    ('BP_MONITOR', 'DIGITAL_BP_MONITOR', 'N-950 Digital BP Monitor', 23),
    ('BP_MONITOR', 'DIGITAL_BP_MONITOR', 'N-850 Digital BP Monitor', 24),
    ('NEBULIZER', 'COMPRESSOR_NEBULIZER', 'NEB-220 Compressor Nebulizer', 25),
    ('NEBULIZER', 'COMPRESSOR_NEBULIZER', 'NEB-210 Compressor Nebulizer', 26),
    ('NEBULIZER', 'COMPRESSOR_NEBULIZER', 'NEB-215 Compressor Nebulizer', 27),
    ('NEBULIZER', 'COMPRESSOR_NEBULIZER', 'NEB-222 Compressor Nebulizer', 28),
    ('OXIMETER', 'PULSE_OXIMETER', 'YK-82 Finger Tips Pulse Oximeter', 29),
    ('OXIMETER', 'PULSE_OXIMETER', 'Y-81 Finger Tips Pulse Oximeter', 30),
    ('VAPORIZER', 'VAPORIZER', 'VP-001 Hicks Vaporizer', 31),
    ('VAPORIZER', 'VAPORIZER', 'VP-002 Hicks Vaporizer Classic', 32),
    ('VAPORIZER', 'VAPORIZER', 'VP-50 Hicks Steam Vaporizer (Modern Design)', 33),
    ('PREGNANCY_TEST_KIT', 'PREGNANCY_TEST_STRIP', 'PT-02 Pregnancy Test Strip', 34),
    ('PREGNANCY_TEST_KIT', 'PREGNANCY_TEST_CARD', 'PT-03 Pregnancy Test Card / Easy Check', 35),
    ('PREGNANCY_TEST_KIT', 'PREGNANCY_TEST_CARD', 'PT-04 Pregnancy Test Card (Sleek)', 36),
    ('CREPE_BANDAGES', 'CREPE_BANDAGE_HICKS', 'CR-06 Hicks Crepe (Fast Edge)', 37),
    ('CREPE_BANDAGES', 'CREPE_BANDAGE_HICKS', 'CR-08 Hicks Crepe (Fast Edge)', 38),
    ('CREPE_BANDAGES', 'CREPE_BANDAGE_HICKS', 'CR-10 Hicks Crepe (Fast Edge)', 39),
    ('CREPE_BANDAGES', 'CREPE_BANDAGE_HICKS', 'CR-15 Hicks Crepe (Fast Edge)', 40),
    ('CREPE_BANDAGES', 'CREPE_BANDAGE_REGULAR_FLEXI', 'FC-02 Flexi Crepe BP C-2', 41),
    ('CREPE_BANDAGES', 'CREPE_BANDAGE_REGULAR_FLEXI', 'FC-03 Flexi Crepe BP C-3', 42),
    ('CREPE_BANDAGES', 'CREPE_BANDAGE_REGULAR_FLEXI', 'FC-04 Flexi Crepe BP C-4', 43),
    ('CREPE_BANDAGES', 'CREPE_BANDAGE_REGULAR_FLEXI', 'FC-06 Flexi Crepe BP C-6', 44),
    ('HOT_WATER_BOTTLE', 'HOT_WATER_BOTTLE', 'C-18 Hicks Comfort (Plain)', 45),
    ('HOT_WATER_BOTTLE', 'HOT_WATER_BOTTLE', 'C-19 Hicks Comfort (Super Deluxe)', 46),
    ('HOT_WATER_BOTTLE', 'HOT_WATER_BOTTLE', 'C-20 Hicks Comfort (Super Deluxe Plus)', 47),
    ('HOT_WATER_BOTTLE', 'HOT_WATER_BOTTLE', 'C-21 Hicks Comfort (Super Deluxe + Metal Cap)', 48),
    ('HOT_WATER_BOTTLE', 'ELECTRIC_HOT_WATER_BOTTLE', 'RW-30 Hicks Comfort Plus Electric (Premium)', 49),
    ('HOT_WATER_BOTTLE', 'HOT_WATER_BOTTLE_WITH_COVER', 'C-23 Hicks Comfort Plus Hot Water Bottle', 50),
    ('TAPE_DIAPERS', 'ADULT_TAPE_DIAPERS', 'FM-10A Adult Diaper Tape (Medium)', 51),
    ('TAPE_DIAPERS', 'ADULT_TAPE_DIAPERS', 'FL-10 Adult Diaper Tape (Large)', 52),
    ('TAPE_DIAPERS', 'ADULT_TAPE_DIAPERS', 'FXL-10 Adult Diaper Tape (Extra Large)', 53),
    ('PANT_DIAPERS', 'ADULT_DIAPER_PANT', 'PM-10 Adult Diaper Pant (Medium)', 54),
    ('PANT_DIAPERS', 'ADULT_DIAPER_PANT', 'PL-10 Adult Diaper Pant (Large)', 55),
    ('PANT_DIAPERS', 'ADULT_DIAPER_PANT', 'PXL-10 Adult Diaper Pant (Extra Large)', 56),
    ('STETHOSCOPE', 'STETHOSCOPE', 'V-510 Victor-Stethoscope', 57),
    ('STETHOSCOPE', 'STETHOSCOPE', 'M-10 Stethoscope Mark-II', 58),
    ('STETHOSCOPE', 'STETHOSCOPE', 'V-520 Victor Stethoscope Ultra IV', 59),
    ('BP_MONITOR', 'ANEROID_BP_MONITOR', 'PG-01 Pressure Guard', 60),
    ('AIR_MATTRESS', 'AIR_MATTRESS', 'AM-08 Anti Decubitus Mattress (Airbed) Regular', 61),
    ('WEIGHING_SCALE', 'DIGITAL_WEIGHING_SCALE', 'DIGITAL WEIGHING SCALE(WS--101)', 62),
    ('WEIGHING_SCALE', 'MECHANICAL_WEIGHING_SCALE', 'MECHANICAL SCALE BR (9011)', 63),
    ('WEIGHING_SCALE', 'PERSONAL_WEIGHING_SCALE', 'PERSONAL WEIGHING SCALE(BR-2201)', 64),
    ('SPHYGMOMANOMETER', 'SPHYGMOMANOMETER', 'SPHYGMOMANOMETER (ANEROID)', 65);
  insert into pg_temp.dec81_field values
    ('SUBCATEGORY', 'THERMOMETER', 'DIGITAL_THERMOMETER', 'CATEGORISATION', 'THD_VISUALLY_OK', 'Visually Ok', 10),
    ('SUBCATEGORY', 'THERMOMETER', 'DIGITAL_THERMOMETER', 'CATEGORISATION', 'THD_DIRTY_SCRATCHED', 'Dirty/Scratched', 20),
    ('SUBCATEGORY', 'THERMOMETER', 'DIGITAL_THERMOMETER', 'CATEGORISATION', 'THD_DAMAGED', 'Damaged', 30),
    ('SUBCATEGORY', 'THERMOMETER', 'DIGITAL_THERMOMETER', 'DEPARTMENT', 'CLEANING', null, 10),
    ('SUBCATEGORY', 'THERMOMETER', 'DIGITAL_THERMOMETER', 'DEPARTMENT', 'REPAIR', null, 20),
    ('SUBCATEGORY', 'THERMOMETER', 'DIGITAL_THERMOMETER', 'DEPARTMENT', 'WASTE_MANAGEMENT', null, 30),
    ('SUBCATEGORY', 'THERMOMETER', 'PRISMATIC_THERMOMETER', 'CATEGORISATION', 'THP_VISUALLY_OK', 'Visually Ok', 10),
    ('SUBCATEGORY', 'THERMOMETER', 'PRISMATIC_THERMOMETER', 'CATEGORISATION', 'THP_BULB_BROKEN_WITHOUT_MERCURY', 'Bulb Broken without Mercury', 20),
    ('SUBCATEGORY', 'THERMOMETER', 'PRISMATIC_THERMOMETER', 'CATEGORISATION', 'THP_BROKEN_WITH_MERCURY', 'Broken with Mercury', 30),
    ('SUBCATEGORY', 'THERMOMETER', 'PRISMATIC_THERMOMETER', 'DEPARTMENT', 'STORE', null, 10),
    ('SUBCATEGORY', 'THERMOMETER', 'PRISMATIC_THERMOMETER', 'DEPARTMENT', 'WASTE_MANAGEMENT', null, 20),
    ('SUBCATEGORY', 'THERMOMETER', 'PRISMATIC_THERMOMETER', 'DEPARTMENT', 'MERCURY_EXTRACTION', null, 30),
    ('SUBCATEGORY', 'THERMOMETER', 'OVAL_THERMOMETER', 'CATEGORISATION', 'THO_INNER_BROKEN', 'Inner Broken', 10),
    ('SUBCATEGORY', 'THERMOMETER', 'OVAL_THERMOMETER', 'CATEGORISATION', 'THO_BODY_BROKEN', 'Body Broken', 20),
    ('SUBCATEGORY', 'THERMOMETER', 'OVAL_THERMOMETER', 'CATEGORISATION', 'THO_GOOD_PIECE', 'Good Piece', 30),
    ('SUBCATEGORY', 'THERMOMETER', 'OVAL_THERMOMETER', 'CATEGORISATION', 'THO_WASTAGE', 'Wastage', 40),
    ('SUBCATEGORY', 'THERMOMETER', 'OVAL_THERMOMETER', 'DEPARTMENT', 'STORE', null, 10),
    ('SUBCATEGORY', 'THERMOMETER', 'OVAL_THERMOMETER', 'DEPARTMENT', 'MERCURY_EXTRACTION', null, 20),
    ('SUBCATEGORY', 'THERMOMETER', 'OVAL_THERMOMETER', 'DEPARTMENT', 'GRADING', null, 30),
    ('SUBCATEGORY', 'THERMOMETER', 'ROOM_THERMOMETER', 'CATEGORISATION', 'THR_PLASTIC_BODY_BROKEN_DAMAGED', 'Plastic Body Broken / Damaged', 10),
    ('SUBCATEGORY', 'THERMOMETER', 'ROOM_THERMOMETER', 'CATEGORISATION', 'THR_THERMOMETER_TUBE_BROKEN', 'Thermometer Tube Broken', 20),
    ('SUBCATEGORY', 'THERMOMETER', 'ROOM_THERMOMETER', 'CATEGORISATION', 'THR_VISUALLY_OK', 'Visually Ok (Can be Dirty)', 30),
    ('SUBCATEGORY', 'THERMOMETER', 'ROOM_THERMOMETER', 'DEPARTMENT', 'NOT_REPAIRABLE', null, 10),
    ('SUBCATEGORY', 'THERMOMETER', 'ROOM_THERMOMETER', 'DEPARTMENT', 'STORE', null, 20),
    ('SUBCATEGORY', 'THERMOMETER', 'ROOM_THERMOMETER', 'DEPARTMENT', 'REPAIR', null, 30),
    ('SUBCATEGORY', 'THERMOMETER', 'NON_CONTACT_THERMOMETER', 'CATEGORISATION', 'THN_BODY_BROKEN', 'Body Broken', 10),
    ('SUBCATEGORY', 'THERMOMETER', 'NON_CONTACT_THERMOMETER', 'CATEGORISATION', 'THN_FRESH', 'Fresh', 20),
    ('SUBCATEGORY', 'THERMOMETER', 'NON_CONTACT_THERMOMETER', 'CATEGORISATION', 'THN_OLD_MODEL', 'Old Model (Short Remark)', 30),
    ('SUBCATEGORY', 'THERMOMETER', 'NON_CONTACT_THERMOMETER', 'DEPARTMENT', 'REPAIR', null, 10),
    ('SUBCATEGORY', 'THERMOMETER', 'NON_CONTACT_THERMOMETER', 'DEPARTMENT', 'STORE', null, 20),
    ('SUBCATEGORY', 'BP_MONITOR', 'DIGITAL_BP_MONITOR', 'CATEGORISATION', 'BPD_FRESH', 'Fresh', 10),
    ('SUBCATEGORY', 'BP_MONITOR', 'DIGITAL_BP_MONITOR', 'CATEGORISATION', 'BPD_PART_MISSING', 'Part Missing', 20),
    ('SUBCATEGORY', 'BP_MONITOR', 'DIGITAL_BP_MONITOR', 'CATEGORISATION', 'BPD_BODY_BROKEN', 'Body Broken', 30),
    ('SUBCATEGORY', 'BP_MONITOR', 'DIGITAL_BP_MONITOR', 'CATEGORISATION', 'BPD_OLD_MODEL', 'Old Model (Short Remark)', 40),
    ('SUBCATEGORY', 'BP_MONITOR', 'DIGITAL_BP_MONITOR', 'DEPARTMENT', 'REPAIR', null, 10),
    ('SUBCATEGORY', 'BP_MONITOR', 'DIGITAL_BP_MONITOR', 'DEPARTMENT', 'STORE', null, 20),
    ('CATEGORY', 'NEBULIZER', null, 'CATEGORISATION', 'NEB_OLD_MODEL', 'Old Model (Short Remark)', 10),
    ('CATEGORY', 'NEBULIZER', null, 'CATEGORISATION', 'NEB_RETURN_TO_VENDOR', 'Return To Vendor', 20),
    ('CATEGORY', 'NEBULIZER', null, 'DEPARTMENT', 'REPAIR', null, 10),
    ('CATEGORY', 'OXIMETER', null, 'CATEGORISATION', 'OXM_BODY_BROKEN', 'Body Broken', 10),
    ('CATEGORY', 'OXIMETER', null, 'CATEGORISATION', 'OXM_OLD_MODEL', 'Old Model', 20),
    ('CATEGORY', 'OXIMETER', null, 'CATEGORISATION', 'OXM_GOOD_PIECE', 'Good Piece', 30),
    ('CATEGORY', 'OXIMETER', null, 'DEPARTMENT', 'REPAIR', null, 10),
    ('CATEGORY', 'OXIMETER', null, 'DEPARTMENT', 'STORE', null, 20),
    ('CATEGORY', 'VAPORIZER', null, 'CATEGORISATION', 'VAP_VISUALLY_OKAY', 'Visually Okay', 10),
    ('CATEGORY', 'VAPORIZER', null, 'CATEGORISATION', 'VAP_DAMAGE', 'Damage', 20),
    ('CATEGORY', 'VAPORIZER', null, 'DEPARTMENT', 'REPAIR', null, 10),
    ('CATEGORY', 'VAPORIZER', null, 'DEPARTMENT', 'STORE', null, 20),
    ('CATEGORY', 'PREGNANCY_TEST_KIT', null, 'CATEGORISATION', 'PTK_EXPIRED', 'Expired', 10),
    ('CATEGORY', 'PREGNANCY_TEST_KIT', null, 'CATEGORISATION', 'PTK_SHORT_EXPIRY', 'Short Expiry', 20),
    ('CATEGORY', 'PREGNANCY_TEST_KIT', null, 'CATEGORISATION', 'PTK_GOOD', 'Good', 30),
    ('CATEGORY', 'PREGNANCY_TEST_KIT', null, 'DEPARTMENT', 'WASTE_MANAGEMENT', null, 10),
    ('CATEGORY', 'PREGNANCY_TEST_KIT', null, 'DEPARTMENT', 'STORE', null, 20),
    ('CATEGORY', 'CREPE_BANDAGES', null, 'CATEGORISATION', 'CRB_EXPIRED', 'Expired', 10),
    ('CATEGORY', 'CREPE_BANDAGES', null, 'CATEGORISATION', 'CRB_SHORT_EXPIRY', 'Short Expiry', 20),
    ('CATEGORY', 'CREPE_BANDAGES', null, 'CATEGORISATION', 'CRB_GOOD', 'Good', 30),
    ('CATEGORY', 'CREPE_BANDAGES', null, 'DEPARTMENT', 'WASTE_MANAGEMENT', null, 10),
    ('CATEGORY', 'CREPE_BANDAGES', null, 'DEPARTMENT', 'STORE', null, 20),
    ('CATEGORY', 'HOT_WATER_BOTTLE', null, 'CATEGORISATION', 'HWB_DIRTY', 'Dirty', 10),
    ('CATEGORY', 'HOT_WATER_BOTTLE', null, 'CATEGORISATION', 'HWB_DAMAGED_LEAKED', 'Damaged/Leaked', 20),
    ('CATEGORY', 'HOT_WATER_BOTTLE', null, 'CATEGORISATION', 'HWB_GOOD', 'Good', 30),
    ('CATEGORY', 'HOT_WATER_BOTTLE', null, 'DEPARTMENT', 'REPAIR', null, 10),
    ('CATEGORY', 'HOT_WATER_BOTTLE', null, 'DEPARTMENT', 'REPAIR_UNIT', null, 20),
    ('CATEGORY', 'HOT_WATER_BOTTLE', null, 'DEPARTMENT', 'STORE', null, 30),
    ('CATEGORY', 'TAPE_DIAPERS', null, 'CATEGORISATION', 'TDP_EXPIRED', 'Expired', 10),
    ('CATEGORY', 'TAPE_DIAPERS', null, 'CATEGORISATION', 'TDP_SHORT_EXPIRY', 'Short Expiry', 20),
    ('CATEGORY', 'TAPE_DIAPERS', null, 'CATEGORISATION', 'TDP_DAMAGED', 'Damaged', 30),
    ('CATEGORY', 'TAPE_DIAPERS', null, 'CATEGORISATION', 'TDP_GOOD', 'Good', 40),
    ('CATEGORY', 'TAPE_DIAPERS', null, 'DEPARTMENT', 'STORE', null, 10),
    ('CATEGORY', 'PANT_DIAPERS', null, 'CATEGORISATION', 'PDP_EXPIRED', 'Expired', 10),
    ('CATEGORY', 'PANT_DIAPERS', null, 'CATEGORISATION', 'PDP_SHORT_EXPIRY', 'Short Expiry', 20),
    ('CATEGORY', 'PANT_DIAPERS', null, 'CATEGORISATION', 'PDP_DAMAGED', 'Damaged', 30),
    ('CATEGORY', 'PANT_DIAPERS', null, 'CATEGORISATION', 'PDP_GOOD', 'Good', 40),
    ('CATEGORY', 'PANT_DIAPERS', null, 'DEPARTMENT', 'STORE', null, 10),
    ('CATEGORY', 'STETHOSCOPE', null, 'CATEGORISATION', 'STH_PART_MISSING', 'Part Missing', 10),
    ('CATEGORY', 'STETHOSCOPE', null, 'CATEGORISATION', 'STH_GOOD', 'Good', 20),
    ('CATEGORY', 'STETHOSCOPE', null, 'CATEGORISATION', 'STH_DIRTY', 'Dirty', 30),
    ('CATEGORY', 'STETHOSCOPE', null, 'DEPARTMENT', 'STORE', null, 10),
    ('CATEGORY', 'STETHOSCOPE', null, 'DEPARTMENT', 'ADD_SPARE_PART', null, 20),
    ('CATEGORY', 'STETHOSCOPE', null, 'DEPARTMENT', 'REPAIR', null, 30),
    ('SUBCATEGORY', 'BP_MONITOR', 'ANEROID_BP_MONITOR', 'CATEGORISATION', 'BPA_GOOD', 'Good', 10),
    ('SUBCATEGORY', 'BP_MONITOR', 'ANEROID_BP_MONITOR', 'CATEGORISATION', 'BPA_DAMAGED', 'Damaged', 20),
    ('SUBCATEGORY', 'BP_MONITOR', 'ANEROID_BP_MONITOR', 'CATEGORISATION', 'BPA_DIRTY', 'Dirty', 30),
    ('SUBCATEGORY', 'BP_MONITOR', 'ANEROID_BP_MONITOR', 'DEPARTMENT', 'STORE', null, 10),
    ('SUBCATEGORY', 'BP_MONITOR', 'ANEROID_BP_MONITOR', 'DEPARTMENT', 'REPAIR', null, 20),
    ('CATEGORY', 'AIR_MATTRESS', null, 'CATEGORISATION', 'AMT_GOOD', 'Good', 10),
    ('CATEGORY', 'AIR_MATTRESS', null, 'CATEGORISATION', 'AMT_DAMAGED', 'Damaged', 20),
    ('CATEGORY', 'AIR_MATTRESS', null, 'DEPARTMENT', 'REPAIR', null, 10),
    ('CATEGORY', 'AIR_MATTRESS', null, 'DEPARTMENT', 'SEND_TO_VENDOR', null, 20),
    ('CATEGORY', 'WEIGHING_SCALE', null, 'CATEGORISATION', 'WSC_VISUALLY_OKAY', 'Visually Okay', 10),
    ('CATEGORY', 'WEIGHING_SCALE', null, 'CATEGORISATION', 'WSC_DAMAGE', 'Damage', 20),
    ('CATEGORY', 'WEIGHING_SCALE', null, 'CATEGORISATION', 'WSC_PART_MISSING', 'Part Missing', 30),
    ('CATEGORY', 'WEIGHING_SCALE', null, 'DEPARTMENT', 'STORE', null, 10),
    ('CATEGORY', 'WEIGHING_SCALE', null, 'DEPARTMENT', 'REPAIR', null, 20),
    ('CATEGORY', 'SPHYGMOMANOMETER', null, 'CATEGORISATION', 'SPH_VISUALLY_OKAY', 'Visually Okay', 10),
    ('CATEGORY', 'SPHYGMOMANOMETER', null, 'CATEGORISATION', 'SPH_PART_MISSING', 'Part Missing', 20),
    ('CATEGORY', 'SPHYGMOMANOMETER', null, 'CATEGORISATION', 'SPH_DAMAGE', 'Damage', 30),
    ('CATEGORY', 'SPHYGMOMANOMETER', null, 'DEPARTMENT', 'STORE', null, 10),
    ('CATEGORY', 'SPHYGMOMANOMETER', null, 'DEPARTMENT', 'REPAIR', null, 20),
    ('CATEGORY', 'THERMOMETER', null, 'ACTION', 'SEND_NEW', null, 10),
    ('CATEGORY', 'THERMOMETER', null, 'ACTION', 'SEND_REPAIRED', null, 20),
    ('CATEGORY', 'THERMOMETER', null, 'ACTION', 'ISSUE_CN', null, 30),
    ('CATEGORY', 'THERMOMETER', null, 'ACTION', 'NOT_ALLOWED', null, 40),
    ('CATEGORY', 'THERMOMETER', null, 'ACTION', 'PENDING_BP', null, 50),
    ('CATEGORY', 'BP_MONITOR', null, 'ACTION', 'SEND_NEW', null, 10),
    ('CATEGORY', 'BP_MONITOR', null, 'ACTION', 'SEND_REPAIRED', null, 20),
    ('CATEGORY', 'BP_MONITOR', null, 'ACTION', 'ISSUE_CN', null, 30),
    ('CATEGORY', 'BP_MONITOR', null, 'ACTION', 'NOT_ALLOWED', null, 40),
    ('CATEGORY', 'BP_MONITOR', null, 'ACTION', 'PENDING_BP', null, 50),
    ('CATEGORY', 'NEBULIZER', null, 'ACTION', 'SEND_NEW', null, 10),
    ('CATEGORY', 'NEBULIZER', null, 'ACTION', 'SEND_REPAIRED', null, 20),
    ('CATEGORY', 'NEBULIZER', null, 'ACTION', 'ISSUE_CN', null, 30),
    ('CATEGORY', 'NEBULIZER', null, 'ACTION', 'NOT_ALLOWED', null, 40),
    ('CATEGORY', 'NEBULIZER', null, 'ACTION', 'PENDING_BP', null, 50),
    ('CATEGORY', 'OXIMETER', null, 'ACTION', 'SEND_NEW', null, 10),
    ('CATEGORY', 'OXIMETER', null, 'ACTION', 'SEND_REPAIRED', null, 20),
    ('CATEGORY', 'OXIMETER', null, 'ACTION', 'ISSUE_CN', null, 30),
    ('CATEGORY', 'OXIMETER', null, 'ACTION', 'NOT_ALLOWED', null, 40),
    ('CATEGORY', 'OXIMETER', null, 'ACTION', 'PENDING_BP', null, 50),
    ('CATEGORY', 'VAPORIZER', null, 'ACTION', 'SEND_NEW', null, 10),
    ('CATEGORY', 'VAPORIZER', null, 'ACTION', 'SEND_REPAIRED', null, 20),
    ('CATEGORY', 'VAPORIZER', null, 'ACTION', 'ISSUE_CN', null, 30),
    ('CATEGORY', 'VAPORIZER', null, 'ACTION', 'NOT_ALLOWED', null, 40),
    ('CATEGORY', 'VAPORIZER', null, 'ACTION', 'PENDING_BP', null, 50),
    ('CATEGORY', 'PREGNANCY_TEST_KIT', null, 'ACTION', 'SEND_NEW', null, 10),
    ('CATEGORY', 'PREGNANCY_TEST_KIT', null, 'ACTION', 'SEND_REPAIRED', null, 20),
    ('CATEGORY', 'PREGNANCY_TEST_KIT', null, 'ACTION', 'ISSUE_CN', null, 30),
    ('CATEGORY', 'PREGNANCY_TEST_KIT', null, 'ACTION', 'NOT_ALLOWED', null, 40),
    ('CATEGORY', 'PREGNANCY_TEST_KIT', null, 'ACTION', 'PENDING_BP', null, 50),
    ('CATEGORY', 'CREPE_BANDAGES', null, 'ACTION', 'SEND_NEW', null, 10),
    ('CATEGORY', 'CREPE_BANDAGES', null, 'ACTION', 'SEND_REPAIRED', null, 20),
    ('CATEGORY', 'CREPE_BANDAGES', null, 'ACTION', 'ISSUE_CN', null, 30),
    ('CATEGORY', 'CREPE_BANDAGES', null, 'ACTION', 'NOT_ALLOWED', null, 40),
    ('CATEGORY', 'CREPE_BANDAGES', null, 'ACTION', 'PENDING_BP', null, 50),
    ('CATEGORY', 'HOT_WATER_BOTTLE', null, 'ACTION', 'SEND_NEW', null, 10),
    ('CATEGORY', 'HOT_WATER_BOTTLE', null, 'ACTION', 'SEND_REPAIRED', null, 20),
    ('CATEGORY', 'HOT_WATER_BOTTLE', null, 'ACTION', 'ISSUE_CN', null, 30),
    ('CATEGORY', 'HOT_WATER_BOTTLE', null, 'ACTION', 'NOT_ALLOWED', null, 40),
    ('CATEGORY', 'HOT_WATER_BOTTLE', null, 'ACTION', 'PENDING_BP', null, 50),
    ('CATEGORY', 'TAPE_DIAPERS', null, 'ACTION', 'SEND_NEW', null, 10),
    ('CATEGORY', 'TAPE_DIAPERS', null, 'ACTION', 'SEND_REPAIRED', null, 20),
    ('CATEGORY', 'TAPE_DIAPERS', null, 'ACTION', 'ISSUE_CN', null, 30),
    ('CATEGORY', 'TAPE_DIAPERS', null, 'ACTION', 'NOT_ALLOWED', null, 40),
    ('CATEGORY', 'TAPE_DIAPERS', null, 'ACTION', 'PENDING_BP', null, 50),
    ('CATEGORY', 'PANT_DIAPERS', null, 'ACTION', 'SEND_NEW', null, 10),
    ('CATEGORY', 'PANT_DIAPERS', null, 'ACTION', 'SEND_REPAIRED', null, 20),
    ('CATEGORY', 'PANT_DIAPERS', null, 'ACTION', 'ISSUE_CN', null, 30),
    ('CATEGORY', 'PANT_DIAPERS', null, 'ACTION', 'NOT_ALLOWED', null, 40),
    ('CATEGORY', 'PANT_DIAPERS', null, 'ACTION', 'PENDING_BP', null, 50),
    ('CATEGORY', 'STETHOSCOPE', null, 'ACTION', 'SEND_NEW', null, 10),
    ('CATEGORY', 'STETHOSCOPE', null, 'ACTION', 'SEND_REPAIRED', null, 20),
    ('CATEGORY', 'STETHOSCOPE', null, 'ACTION', 'ISSUE_CN', null, 30),
    ('CATEGORY', 'STETHOSCOPE', null, 'ACTION', 'NOT_ALLOWED', null, 40),
    ('CATEGORY', 'STETHOSCOPE', null, 'ACTION', 'PENDING_BP', null, 50),
    ('CATEGORY', 'AIR_MATTRESS', null, 'ACTION', 'SEND_NEW', null, 10),
    ('CATEGORY', 'AIR_MATTRESS', null, 'ACTION', 'SEND_REPAIRED', null, 20),
    ('CATEGORY', 'AIR_MATTRESS', null, 'ACTION', 'ISSUE_CN', null, 30),
    ('CATEGORY', 'AIR_MATTRESS', null, 'ACTION', 'NOT_ALLOWED', null, 40),
    ('CATEGORY', 'AIR_MATTRESS', null, 'ACTION', 'PENDING_BP', null, 50),
    ('CATEGORY', 'WEIGHING_SCALE', null, 'ACTION', 'SEND_NEW', null, 10),
    ('CATEGORY', 'WEIGHING_SCALE', null, 'ACTION', 'SEND_REPAIRED', null, 20),
    ('CATEGORY', 'WEIGHING_SCALE', null, 'ACTION', 'ISSUE_CN', null, 30),
    ('CATEGORY', 'WEIGHING_SCALE', null, 'ACTION', 'NOT_ALLOWED', null, 40),
    ('CATEGORY', 'WEIGHING_SCALE', null, 'ACTION', 'PENDING_BP', null, 50),
    ('CATEGORY', 'SPHYGMOMANOMETER', null, 'ACTION', 'SEND_NEW', null, 10),
    ('CATEGORY', 'SPHYGMOMANOMETER', null, 'ACTION', 'SEND_REPAIRED', null, 20),
    ('CATEGORY', 'SPHYGMOMANOMETER', null, 'ACTION', 'ISSUE_CN', null, 30),
    ('CATEGORY', 'SPHYGMOMANOMETER', null, 'ACTION', 'NOT_ALLOWED', null, 40),
    ('CATEGORY', 'SPHYGMOMANOMETER', null, 'ACTION', 'PENDING_BP', null, 50);
  insert into pg_temp.dec81_head values
    ('SUBCATEGORY', 'THERMOMETER', 'DIGITAL_THERMOMETER', 'THD_VISUALLY_OKAY_BUT_NOT_WORKING', 'Visually Okay but Not Working', false, false, 1010),
    ('SUBCATEGORY', 'THERMOMETER', 'DIGITAL_THERMOMETER', 'THD_DIRTY_SCRATCHED_WORKING', 'Dirty / Scratched Working', false, false, 1020),
    ('SUBCATEGORY', 'THERMOMETER', 'DIGITAL_THERMOMETER', 'THD_DIRTY_SCRATCHED_NOT_WORKING', 'Dirty / Scratched Not Working', false, false, 1030),
    ('SUBCATEGORY', 'THERMOMETER', 'DIGITAL_THERMOMETER', 'THD_VISUALLY_OKAY_AND_WORKING', 'Visually Okay and Working', false, false, 1040),
    ('SUBCATEGORY', 'THERMOMETER', 'PRISMATIC_THERMOMETER', 'THP_MERCURY_RECEIVING', 'Mercury Receiving', false, true, 1050),
    ('SUBCATEGORY', 'THERMOMETER', 'OVAL_THERMOMETER', 'THO_MERCURY_RECEIVING', 'Mercury Receiving', false, true, 1060),
    ('SUBCATEGORY', 'THERMOMETER', 'OVAL_THERMOMETER', 'THO_WASTAGE', 'Wastage', true, false, 1070),
    ('SUBCATEGORY', 'THERMOMETER', 'OVAL_THERMOMETER', 'THO_ISSUE_TO_STORE', 'Issue To Store', false, false, 1080),
    ('SUBCATEGORY', 'THERMOMETER', 'ROOM_THERMOMETER', 'THR_NR', 'NR', false, false, 1090),
    ('SUBCATEGORY', 'THERMOMETER', 'ROOM_THERMOMETER', 'THR_ISSUE_TO_STORE', 'Issue To Store', false, false, 1100),
    ('SUBCATEGORY', 'THERMOMETER', 'ROOM_THERMOMETER', 'THR_REPAIRED_CLEANED', 'Repaired/Cleaned', false, false, 1110),
    ('SUBCATEGORY', 'THERMOMETER', 'NON_CONTACT_THERMOMETER', 'THN_REPAIRED', 'Repaired', false, false, 1120),
    ('SUBCATEGORY', 'THERMOMETER', 'NON_CONTACT_THERMOMETER', 'THN_NR', 'NR', false, false, 1130),
    ('SUBCATEGORY', 'THERMOMETER', 'NON_CONTACT_THERMOMETER', 'THN_ISSUE_TO_STORE', 'Issue To Store', false, false, 1140),
    ('SUBCATEGORY', 'BP_MONITOR', 'DIGITAL_BP_MONITOR', 'BPD_REPAIRED', 'Repaired', false, false, 1150),
    ('SUBCATEGORY', 'BP_MONITOR', 'DIGITAL_BP_MONITOR', 'BPD_NR', 'NR', false, false, 1160),
    ('SUBCATEGORY', 'BP_MONITOR', 'DIGITAL_BP_MONITOR', 'BPD_ISSUE_TO_STORE', 'Issue To Store', false, false, 1170),
    ('CATEGORY', 'NEBULIZER', null, 'NEB_REPAIRED', 'Repaired', false, false, 1180),
    ('CATEGORY', 'NEBULIZER', null, 'NEB_NR', 'NR', false, false, 1190),
    ('CATEGORY', 'OXIMETER', null, 'OXM_REPAIRED', 'Repaired', false, false, 1200),
    ('CATEGORY', 'OXIMETER', null, 'OXM_NR', 'NR', false, false, 1210),
    ('CATEGORY', 'OXIMETER', null, 'OXM_ISSUE_TO_STORE', 'Issue To Store', false, false, 1220),
    ('CATEGORY', 'VAPORIZER', null, 'VAP_REPAIR', 'Repair', false, false, 1230),
    ('CATEGORY', 'VAPORIZER', null, 'VAP_NR', 'NR', false, false, 1240),
    ('CATEGORY', 'VAPORIZER', null, 'VAP_ISSUE_TO_STORE', 'Issue To Store', false, false, 1250),
    ('CATEGORY', 'HOT_WATER_BOTTLE', null, 'HWB_REPAIRED', 'Repaired', false, false, 1260),
    ('CATEGORY', 'HOT_WATER_BOTTLE', null, 'HWB_NR', 'NR', false, false, 1270),
    ('CATEGORY', 'HOT_WATER_BOTTLE', null, 'HWB_ISSUE_TO_STORE', 'Issue To Store', false, false, 1280),
    ('CATEGORY', 'STETHOSCOPE', null, 'STH_NR', 'NR', false, false, 1290),
    ('CATEGORY', 'STETHOSCOPE', null, 'STH_ISSUE_TO_STORE', 'Issue To Store', false, false, 1300),
    ('CATEGORY', 'STETHOSCOPE', null, 'STH_REPAIRED_CLEANED', 'Repaired/Cleaned', false, false, 1310),
    ('SUBCATEGORY', 'BP_MONITOR', 'ANEROID_BP_MONITOR', 'BPA_NR', 'NR', false, false, 1320),
    ('SUBCATEGORY', 'BP_MONITOR', 'ANEROID_BP_MONITOR', 'BPA_REPAIRED_CLEANED', 'Repaired/Cleaned', false, false, 1330),
    ('SUBCATEGORY', 'BP_MONITOR', 'ANEROID_BP_MONITOR', 'BPA_ISSUE_TO_STORE', 'Issue To Store', false, false, 1340),
    ('CATEGORY', 'AIR_MATTRESS', null, 'AMT_ISSUE_TO_STORE', 'Issue To Store', false, false, 1350),
    ('CATEGORY', 'WEIGHING_SCALE', null, 'WSC_REPAIRED', 'Repaired', false, false, 1360),
    ('CATEGORY', 'WEIGHING_SCALE', null, 'WSC_NR', 'NR', false, false, 1370),
    ('CATEGORY', 'WEIGHING_SCALE', null, 'WSC_ISSUE_TO_STORE', 'Issue To Store', false, false, 1380),
    ('CATEGORY', 'SPHYGMOMANOMETER', null, 'SPH_REPAIRED', 'Repaired', false, false, 1390),
    ('CATEGORY', 'SPHYGMOMANOMETER', null, 'SPH_NR', 'NR', false, false, 1400),
    ('CATEGORY', 'SPHYGMOMANOMETER', null, 'SPH_ISSUE_TO_STORE', 'Issue To Store', false, false, 1410);
  insert into pg_temp.dec81_store values
    ('THERMOMETER', 'DIGITAL_THERMOMETER', 'DT'),
    ('THERMOMETER', 'PRISMATIC_THERMOMETER', 'OP'),
    ('THERMOMETER', 'OVAL_THERMOMETER', 'OP'),
    ('THERMOMETER', 'ROOM_THERMOMETER', 'OP'),
    ('THERMOMETER', 'NON_CONTACT_THERMOMETER', 'DT'),
    ('BP_MONITOR', null, 'RI'),
    ('NEBULIZER', null, 'RI'),
    ('OXIMETER', null, 'RI'),
    ('VAPORIZER', null, 'RI'),
    ('PREGNANCY_TEST_KIT', null, 'RI'),
    ('CREPE_BANDAGES', null, 'RI'),
    ('HOT_WATER_BOTTLE', null, 'RI'),
    ('TAPE_DIAPERS', null, 'RI'),
    ('PANT_DIAPERS', null, 'RI'),
    ('STETHOSCOPE', null, 'RI'),
    ('AIR_MATTRESS', null, 'RI'),
    ('WEIGHING_SCALE', null, 'RI'),
    ('SPHYGMOMANOMETER', null, 'RI');

  -- Departments (shared codes; labels as in the list) ---------------------------------------
  insert into public.item_field_library
    (field_group, code, label, sort_order, is_active, is_wastage, source_ref)
  values
    ('DEPARTMENT', 'STORE',              'Issue To Store',       5, true, false, v_ref),
    ('DEPARTMENT', 'REPAIR',             'Technician',          10, true, false, v_ref),
    ('DEPARTMENT', 'REPAIR_UNIT',        'Repair',              15, true, false, v_ref),
    ('DEPARTMENT', 'CLEANING',           'Cleaning',            20, true, false, v_ref),
    ('DEPARTMENT', 'MERCURY_EXTRACTION', 'Mercury Extraction',  30, true, false, v_ref),
    ('DEPARTMENT', 'GRADING',            'Production',          40, true, false, v_ref),
    ('DEPARTMENT', 'ADD_SPARE_PART',     'Add Spare Part',      50, true, false, v_ref),
    ('DEPARTMENT', 'SEND_TO_VENDOR',     'Send To Vendor',      60, true, false, v_ref),
    ('DEPARTMENT', 'WASTE_MANAGEMENT',   'Waste',               70, true, true,  v_ref),
    ('DEPARTMENT', 'NOT_REPAIRABLE',     'NR (Not Repairable)', 80, true, true,  v_ref)
  on conflict (field_group, code) do update
     set label = excluded.label, sort_order = excluded.sort_order, is_active = true,
         is_wastage = excluded.is_wastage, source_ref = excluded.source_ref;

  -- Conditions (each category its own codes, DEC-77) ----------------------------------------
  insert into public.item_field_library
    (field_group, code, label, sort_order, is_active, is_wastage, source_ref)
  select distinct on (f.code) 'CATEGORISATION', f.code, f.label, f.sort_order, true, false, v_ref
    from pg_temp.dec81_field f
   where f.field_group = 'CATEGORISATION'
  on conflict (field_group, code) do update
     set label = excluded.label, sort_order = excluded.sort_order, is_active = true,
         source_ref = excluded.source_ref;

  update public.item_field_library
     set is_active = true
   where not is_active and field_group = 'ACTION'
     and code in (select code from pg_temp.dec81_field where field_group = 'ACTION');

  -- Received-back heads ------------------------------------------------------------------------
  insert into public.department_outcome_heads
    (code, label, description, is_wastage, returns_to_routing, forces_not_allowed,
     requires_weight, sort_order, is_active)
  select h.code, h.label,
         coalesce(s.name, c.name) || ': ' || h.label
           || case when h.requires_weight then ' (weight in grams)' else '' end,
         h.is_wastage, false, false, h.requires_weight, h.sort_order, true
    from pg_temp.dec81_head h
    join pg_temp.dec81_cat c on c.code = h.cat
    left join pg_temp.dec81_sub s on s.cat = h.cat and s.code = h.sub
  on conflict (code) do update
     set label = excluded.label, description = excluded.description,
         is_wastage = excluded.is_wastage, returns_to_routing = false,
         forces_not_allowed = false, requires_weight = excluded.requires_weight,
         sort_order = excluded.sort_order, is_active = true;

  -- Stock locations of the new work departments + settings (admin entries win) --------------
  insert into public.inventory_locations (code, name, location_class, custodian_role_id)
  select v.code, v.name, 'TECHNICIAN', ro.id
    from (values
      ('DEPT_REPAIR_UNIT',     'Department: Repair'),
      ('DEPT_ADD_SPARE_PART',  'Department: Add Spare Part'),
      ('DEPT_SEND_TO_VENDOR',  'Department: Send To Vendor')
    ) as v(code, name)
    left join public.roles ro on ro.code = 'INTERMEDIATE_STORE_MANAGER'
  on conflict (code) do nothing;

  update public.system_settings
     set value = '{"REPAIR_UNIT": "DEPT_REPAIR_UNIT", "ADD_SPARE_PART": "DEPT_ADD_SPARE_PART", "SEND_TO_VENDOR": "DEPT_SEND_TO_VENDOR"}'::jsonb
                 || value
   where key = 'department.location_by_code' and jsonb_typeof(value) = 'object';

  -- Waste and NR: no receiving (user answers 2026-12-08), as Issue To Store.
  update public.system_settings
     set value = (select jsonb_agg(distinct x order by x)
                    from jsonb_array_elements_text(value || '["WASTE_MANAGEMENT", "NOT_REPAIRABLE"]'::jsonb) x)
   where key = 'department.no_work_codes' and jsonb_typeof(value) = 'array'
     and not (value ? 'WASTE_MANAGEMENT' and value ? 'NOT_REPAIRABLE');

  -- Categories + sub-categories ---------------------------------------------------------------
  insert into public.product_categories
    (code, name, requires_full_opening, supports_battery, supports_dismantling, hazard_capable, is_active)
  select code, name, false, false, false, hazard, true from pg_temp.dec81_cat
  on conflict (code) do update
     set name = excluded.name, requires_full_opening = false, supports_battery = false,
         supports_dismantling = false, hazard_capable = excluded.hazard_capable, is_active = true;

  insert into public.product_subcategories (category_id, code, name, is_active)
  select c.id, s.code, s.name, true
    from pg_temp.dec81_sub s join public.product_categories c on c.code = s.cat
  on conflict (category_id, code) do update set name = excluded.name, is_active = true;

  -- Remove everything else ------------------------------------------------------------------
  -- Products: deleted when unused, deactivated when history references them.
  for r in
    select p.id from public.products p
      join public.product_categories c on c.id = p.category_id
      left join public.product_subcategories s on s.id = p.subcategory_id
     where not exists (select 1 from pg_temp.dec81_prod d
                        where d.cat = c.code and d.sub is not distinct from s.code and d.name = p.name)
  loop
    begin
      delete from public.item_field_assignments where product_id = r.id;
      delete from public.stock_items where product_id = r.id;
      delete from public.products where id = r.id;
    exception when foreign_key_violation then
      update public.products set is_active = false where id = r.id and is_active;
      delete from public.item_field_assignments where product_id = r.id;
    end;
  end loop;

  -- Assignments, store map and head map of categories / sub-categories that are not listed.
  delete from public.item_field_assignments a
   where a.category_id in (select c.id from public.product_categories c
                            where c.code not in (select code from pg_temp.dec81_cat))
      or a.subcategory_id in (select s.id from public.product_subcategories s
                                join public.product_categories c on c.id = s.category_id
                               where (c.code, s.code) not in (select cat, code from pg_temp.dec81_sub));
  delete from public.intermediate_store_category_map m
   where m.category_id in (select c.id from public.product_categories c
                            where c.code not in (select code from pg_temp.dec81_cat))
      or m.subcategory_id in (select s.id from public.product_subcategories s
                                join public.product_categories c on c.id = s.category_id
                               where (c.code, s.code) not in (select cat, code from pg_temp.dec81_sub));

  for r in
    select s.id from public.product_subcategories s
      join public.product_categories c on c.id = s.category_id
     where (c.code, s.code) not in (select cat, code from pg_temp.dec81_sub)
  loop
    begin
      delete from public.product_subcategories where id = r.id;
    exception when foreign_key_violation then
      update public.product_subcategories set is_active = false where id = r.id and is_active;
    end;
  end loop;

  for r in
    select c.id from public.product_categories c
     where c.code not in (select code from pg_temp.dec81_cat)
  loop
    begin
      delete from public.product_categories where id = r.id;
    exception when foreign_key_violation then
      update public.product_categories set is_active = false where id = r.id and is_active;
    end;
  end loop;

  -- Conditions and departments that are not listed (conditions first: their default
  -- department may be one of the departments).
  update public.item_field_library l
     set is_active = false
   where l.field_group in ('CATEGORISATION', 'DEPARTMENT') and l.is_active
     and l.code not in (select f.code from pg_temp.dec81_field f where f.field_group = l.field_group);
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
   where h.is_active and h.code not in (select code from pg_temp.dec81_head);
  delete from public.department_outcome_head_categories m
   where m.outcome_head_id in (select id from public.department_outcome_heads where not is_active);
  for r in select h.id from public.department_outcome_heads h where not h.is_active loop
    begin
      delete from public.department_outcome_heads where id = r.id;
    exception when foreign_key_violation then
      null;  -- referenced by receipts: stays, inactive
    end;
  end loop;

  -- Products of the list (codes continue the ITM-nnnnn series) ---------------------------------
  for r in
    select d.name, c.id as cat_id, s.id as sub_id
      from pg_temp.dec81_prod d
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

  -- Assignments: exactly the list on each category / sub-category ----------------------------
  create temporary table if not exists pg_temp.dec81_asg (
    scope text, category_id uuid, subcategory_id uuid, field_id uuid, field_group text,
    sort_order integer) on commit drop;
  truncate pg_temp.dec81_asg;
  insert into pg_temp.dec81_asg
  select f.scope,
         case when f.scope = 'CATEGORY' then c.id end,
         case when f.scope = 'SUBCATEGORY' then s.id end,
         l.id, f.field_group, f.sort_order
    from pg_temp.dec81_field f
    join public.product_categories c on c.code = f.cat
    left join public.product_subcategories s on s.category_id = c.id and s.code = f.sub
    join public.item_field_library l on l.field_group = f.field_group and l.code = f.code;

  delete from public.item_field_assignments a
   where (a.category_id in (select c.id from public.product_categories c
                             where c.code in (select code from pg_temp.dec81_cat))
          or a.subcategory_id in (select s.id from public.product_subcategories s
                                    join public.product_categories c on c.id = s.category_id
                                   where c.code in (select code from pg_temp.dec81_cat))
          or a.product_id in (select p.id from public.products p
                                join public.product_categories c on c.id = p.category_id
                               where c.code in (select code from pg_temp.dec81_cat)))
     and not exists (
       select 1 from pg_temp.dec81_asg d
        where d.scope = a.scope_type and d.field_id = a.field_id and a.is_included
          and d.sort_order = a.sort_order
          and d.category_id is not distinct from a.category_id
          and d.subcategory_id is not distinct from a.subcategory_id);

  insert into public.item_field_assignments
    (field_id, field_group, scope_type, category_id, subcategory_id, is_included, sort_order)
  select d.field_id, d.field_group, d.scope, d.category_id, d.subcategory_id, true, d.sort_order
    from pg_temp.dec81_asg d
  on conflict (scope_type, scope_id, field_id) do nothing;

  -- Head map ---------------------------------------------------------------------------------
  delete from public.department_outcome_head_categories m
   where m.category_id in (select c.id from public.product_categories c
                            where c.code in (select code from pg_temp.dec81_cat))
      or m.subcategory_id in (select s.id from public.product_subcategories s
                                join public.product_categories c on c.id = s.category_id
                               where c.code in (select code from pg_temp.dec81_cat));
  insert into public.department_outcome_head_categories (outcome_head_id, category_id, subcategory_id)
  select oh.id,
         case when h.scope = 'CATEGORY' then c.id end,
         case when h.scope = 'SUBCATEGORY' then s.id end
    from pg_temp.dec81_head h
    join public.department_outcome_heads oh on oh.code = h.code
    join public.product_categories c on c.code = h.cat
    left join public.product_subcategories s on s.category_id = c.id and s.code = h.sub;

  -- Intermediate stores ----------------------------------------------------------------------
  delete from public.intermediate_store_category_map m
   where m.category_id in (select c.id from public.product_categories c
                            where c.code in (select code from pg_temp.dec81_cat))
      or m.subcategory_id in (select s.id from public.product_subcategories s
                                join public.product_categories c on c.id = s.category_id
                               where c.code in (select code from pg_temp.dec81_cat));
  insert into public.intermediate_store_category_map (store_id, category_id, subcategory_id)
  select st.id,
         case when m.sub is null then c.id end,
         s.id
    from pg_temp.dec81_store m
    join public.intermediate_stores st on st.code = m.store
    join public.product_categories c on c.code = m.cat
    left join public.product_subcategories s on s.category_id = c.id and s.code = m.sub;

  drop table pg_temp.dec81_asg, pg_temp.dec81_cat, pg_temp.dec81_sub, pg_temp.dec81_prod,
             pg_temp.dec81_field, pg_temp.dec81_head, pg_temp.dec81_store;
  return true;
end;
$$;
revoke all on function rms_private.apply_product_catalogue_dec81() from public, anon, authenticated;
comment on function rms_private.apply_product_catalogue_dec81() is
  'DEC-81: replaces the product catalogue and its masters with PRODUCTS.xlsx (idempotent; false = library not seeded yet, nothing done).';

select rms_private.apply_product_catalogue_dec81();
