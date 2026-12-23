-- =============================================================================================
-- DEC-94 (user request 2026-12-23): remove 14 product categories of the Category Default Decision
-- Sheet (docs/management/Category_Default_Decision_Sheet.pdf, rows 2, 5, 9, 11-17, 19, 21, 24, 26)
-- from the product catalogue, completely. Nothing else changes.
--
--   Sheet row                    -> live sub-category (category)                      products
--    2 Surgical Tapes            -> TAPES (WOUND_CARE_DRESSINGS)                         5
--    5 IV Cannula Fixators       -> CANNULA_FIXATORS (WOUND_CARE_DRESSINGS)              5
--    9 Wipes                     -> WIPES (INCONTINENCE_BEDCARE)                         2
--   11 Antiseptic Ointment       -> OINTMENTS (ANTISEPTICS_TOPICALS)                     2
--   12 Disinfectant Spray  \
--   13 Mosquito Repellent  /     -> DISINFECTANTS_REPELLENTS (ANTISEPTICS_TOPICALS)      2
--   14 Medical Gels              -> MEDICAL_GELS (ANTISEPTICS_TOPICALS)                  2
--   15 Corn Plaster              -> PLASTERS_TOPICALS (ANTISEPTICS_TOPICALS)             1
--   16 IV Sets                   -> IV_SETS (IV_INFUSION)                                2
--   17 Plaster of Paris          -> PLASTER_OF_PARIS (IMMOBILIZATION_CASTING)            1
--   19 Surgical Caps             -> SURGICAL_CAPS (PPE)                                  1
--   21 Malaria Test Kits         -> INFECTIOUS_DISEASE_TESTS (RAPID_DIAGNOSTIC_TESTS)    1
--   24 Nebulizer Masks           -> NEBULIZER_MASKS_ACCESSORIES (RESPIRATORY_CARE)       2
--   26 Suction Machines          -> SUCTION_MACHINES (RESPIRATORY_CARE)                  2
--                                                                                  total 28
-- The categories IV_INFUSION and IMMOBILIZATION_CASTING held nothing else and are removed too.
--
-- rms_private.apply_catalogue_removal_dec94(): every product of these sub-categories, the
-- sub-categories, and the two emptied categories are deleted when unused; a row that history
-- references (goods slips, stock, registrations, ...) is deactivated instead, so past documents
-- stay intact (same pattern as DEC-85 / DEC-87). Their item-field profile assignments, store map
-- rows, received-back head map rows and unused rejection reasons go with them. Idempotent.
-- After a local `supabase db reset` (catalogue loaded by snippets) run
-- supabase/snippets/release_20261223_dec94_remove_categories.sql after the DEC-87 / DEC-89 / DEC-92
-- snippets. No guard G-01...G-23 is weakened.
-- =============================================================================================

create or replace function rms_private.apply_catalogue_removal_dec94()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  r          record;
  v_removed  integer := 0;
begin
  create temporary table if not exists pg_temp.dec94_sub (cat text, code text) on commit drop;
  create temporary table if not exists pg_temp.dec94_cat (code text) on commit drop;
  truncate pg_temp.dec94_sub, pg_temp.dec94_cat;

  insert into pg_temp.dec94_sub values
    ('WOUND_CARE_DRESSINGS', 'TAPES'),
    ('WOUND_CARE_DRESSINGS', 'CANNULA_FIXATORS'),
    ('INCONTINENCE_BEDCARE', 'WIPES'),
    ('ANTISEPTICS_TOPICALS', 'OINTMENTS'),
    ('ANTISEPTICS_TOPICALS', 'DISINFECTANTS_REPELLENTS'),
    ('ANTISEPTICS_TOPICALS', 'MEDICAL_GELS'),
    ('ANTISEPTICS_TOPICALS', 'PLASTERS_TOPICALS'),
    ('IV_INFUSION', 'IV_SETS'),
    ('IMMOBILIZATION_CASTING', 'PLASTER_OF_PARIS'),
    ('PPE', 'SURGICAL_CAPS'),
    ('RAPID_DIAGNOSTIC_TESTS', 'INFECTIOUS_DISEASE_TESTS'),
    ('RESPIRATORY_CARE', 'NEBULIZER_MASKS_ACCESSORIES'),
    ('RESPIRATORY_CARE', 'SUCTION_MACHINES');
  -- Removed only while no product or other sub-category is left in them.
  insert into pg_temp.dec94_cat values ('IV_INFUSION'), ('IMMOBILIZATION_CASTING');

  -- Products: deleted when unused, deactivated when history references them --------------------
  for r in
    select p.id, p.is_active from public.products p
      join public.product_subcategories s on s.id = p.subcategory_id
      join public.product_categories c on c.id = s.category_id
     where (c.code, s.code) in (select cat, code from pg_temp.dec94_sub)
  loop
    begin
      delete from public.item_field_assignments where product_id = r.id;
      delete from public.product_pack_sizes where product_id = r.id;
      delete from public.stock_items where product_id = r.id;
      delete from public.products where id = r.id;
      v_removed := v_removed + 1;
    exception when foreign_key_violation then
      update public.products set is_active = false where id = r.id and is_active;
      delete from public.item_field_assignments where product_id = r.id;
      if r.is_active then
        v_removed := v_removed + 1;
      end if;
    end;
  end loop;

  -- Masters of the sub-categories and categories ------------------------------------------------
  delete from public.item_field_assignments a
   where a.subcategory_id in (select s.id from public.product_subcategories s
                                join public.product_categories c on c.id = s.category_id
                               where (c.code, s.code) in (select cat, code from pg_temp.dec94_sub));
  delete from public.intermediate_store_category_map m
   where m.subcategory_id in (select s.id from public.product_subcategories s
                                join public.product_categories c on c.id = s.category_id
                               where (c.code, s.code) in (select cat, code from pg_temp.dec94_sub));
  delete from public.department_outcome_head_categories m
   where m.subcategory_id in (select s.id from public.product_subcategories s
                                join public.product_categories c on c.id = s.category_id
                               where (c.code, s.code) in (select cat, code from pg_temp.dec94_sub));

  for r in
    select s.id from public.product_subcategories s
      join public.product_categories c on c.id = s.category_id
     where (c.code, s.code) in (select cat, code from pg_temp.dec94_sub)
  loop
    begin
      delete from public.product_subcategories where id = r.id;
    exception when foreign_key_violation then
      update public.product_subcategories set is_active = false where id = r.id and is_active;
    end;
  end loop;

  for r in
    select c.id from public.product_categories c
     where c.code in (select code from pg_temp.dec94_cat)
       and not exists (select 1 from public.products p where p.category_id = c.id and p.is_active)
       and not exists (select 1 from public.product_subcategories s
                        where s.category_id = c.id and s.is_active)
  loop
    delete from public.item_field_assignments where category_id = r.id;
    delete from public.intermediate_store_category_map where category_id = r.id;
    delete from public.department_outcome_head_categories where category_id = r.id;
    begin
      delete from public.rejection_reasons where applies_to_category_id = r.id;
    exception when foreign_key_violation then
      null;  -- a reason a rejection used stays (its category then stays, inactive)
    end;
    begin
      delete from public.product_categories where id = r.id;
    exception when foreign_key_violation then
      update public.product_categories set is_active = false where id = r.id and is_active;
    end;
  end loop;

  drop table pg_temp.dec94_sub, pg_temp.dec94_cat;
  return v_removed;
end;
$$;
revoke all on function rms_private.apply_catalogue_removal_dec94() from public, anon, authenticated;
comment on function rms_private.apply_catalogue_removal_dec94() is
  'DEC-94: removes the 13 sub-categories (14 Decision Sheet categories) and their products; deleted when unused, deactivated when referenced. Idempotent; returns the number of products taken out of the catalogue.';

select rms_private.apply_catalogue_removal_dec94();
