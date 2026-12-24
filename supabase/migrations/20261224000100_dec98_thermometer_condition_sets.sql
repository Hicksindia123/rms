-- =============================================================================================
-- DEC-98 (user request + answers 2026-12-24, docs/management/Thermometer_Default_Decision_Sheet.pdf):
-- system default decisions for the 36 thermometers of the sheet.
--
-- 1. Old Model asks for the Model No. (configuration): item_field_library.requires_model_no marks
--    a CATEGORISATION condition whose pieces are booked with the model number the Executive types
--    (user answer: typed, free text). gs_item_buckets.model_no holds it; the DB trigger
--    gs_item_buckets_zz_model_no requires it exactly when the condition asks for it and qty > 0
--    (the service checks the same: MODEL_NO_REQUIRED / MODEL_NO_NOT_APPLICABLE).
-- 2. Catalogue (rms_private.apply_thermometer_conditions_dec98, idempotent, Admin changes kept):
--    * A. Digital Clinical Thermometers (DIGITAL_CLINICAL_THERMOMETERS, the sheet's 25 products;
--      user answer: only these): ONE shared condition group, in this order:
--        Dirty/Scratched (COND_DIRTY_SCRATCHED)                     -> ALLOWED, Send New
--        Visually Ok (no packing) (new COND_VISUALLY_OK_NO_PACKING) -> ALLOWED, Send New
--        New Pcs (packed) (new COND_NEW_PCS_IN_PACK)                -> ALLOWED, Send New
--        Damaged / Other Brand (new COND_DAMAGED_OTHER_BRAND)       -> NOT_ALLOWED
--        Old Model (new COND_OLD_MODEL_WITH_MODEL_NO, asks Model No.) -> ALLOWED, Send New (user answer)
--      New codes, because COND_VISUALLY_OK / COND_NEW_PCS_PACKED / COND_DAMAGED / COND_OLD_MODEL
--      are shared by ~30 other sub-categories whose labels and behaviour must not change.
--      The product-scope condition lists of 3 products (DMT-423 (FLEXIBLE THERM), DT-10 DIGITAL
--      THERMOMETER (JITO), OVAL DIGITAL THERMOMETER (1053)) are removed: all 25 share the group.
--    * B. Oval Thermometers (OVAL_THERMOMETERS): Inner Broken, Body Broken, Visually Ok -> ALLOWED,
--      Send New; Wastage -> NOT_ALLOWED. Conditions unchanged (DEC-89).
--    * C. Prismatic Thermometers (PRISMATIC_THERMOMETERS): Visually Ok, Body Broken with Mercury
--      -> ALLOWED, Send New; Wastage -> NOT_ALLOWED. Conditions unchanged (DEC-89).
--    All rules are DEC-95/96 verdict rules: LOCKED for the RI (user answer), fixed Send New in the
--    store Analysis; only the Admin (Admin Panel -> Verdict Rules) changes them.
-- After a local reset run supabase/snippets/release_20261224_dec98_thermometer_conditions.sql after
-- the DEC-96 snippet. No guard G-01...G-23 is weakened.
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- 1. Model No. on Old Model pieces
-- ---------------------------------------------------------------------------------------------
alter table public.item_field_library
  add column requires_model_no boolean not null default false,
  add constraint item_field_library_model_no_check
    check (not requires_model_no or field_group = 'CATEGORISATION');
comment on column public.item_field_library.requires_model_no is
  'DEC-98: CATEGORISATION only. Pieces booked with this condition (e.g. Old Model of a digital thermometer) carry the Model No. the Executive types.';

alter table public.gs_item_buckets
  add column model_no text
    constraint gs_item_buckets_model_no_check
      check (model_no is null or char_length(model_no) between 1 and 60);
comment on column public.gs_item_buckets.model_no is
  'DEC-98: model number of the pieces of this bucket (typed by the Executive); required exactly when the condition requires_model_no and qty > 0.';

create or replace function rms_private.gs_item_buckets_model_no()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_required  boolean;
  v_code      text;
begin
  new.model_no := nullif(btrim(new.model_no), '');
  select l.requires_model_no, l.code into v_required, v_code
    from public.item_field_library l where l.id = new.field_id;
  if coalesce(v_required, false) and new.qty > 0 and new.model_no is null then
    raise exception 'MODEL_NO_REQUIRED: condition % is booked with the Model No. (DEC-98)', v_code
      using errcode = 'P0001';
  end if;
  if new.model_no is not null and not (coalesce(v_required, false) and new.qty > 0) then
    raise exception 'MODEL_NO_NOT_APPLICABLE: condition % takes no Model No. (DEC-98)', v_code
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;
revoke all on function rms_private.gs_item_buckets_model_no() from public, anon, authenticated;
create trigger gs_item_buckets_zz_model_no
  before insert or update on public.gs_item_buckets
  for each row execute function rms_private.gs_item_buckets_model_no();

-- ---------------------------------------------------------------------------------------------
-- 2. Catalogue: condition group + verdict / action rules
-- ---------------------------------------------------------------------------------------------
create or replace function rms_private.apply_thermometer_conditions_dec98()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ref  constant text := 'DEC-98';
begin
  if (select count(*) from public.product_subcategories s
        join public.product_categories c on c.id = s.category_id
       where c.code = 'THERMOMETERS'
         and s.code in ('DIGITAL_CLINICAL_THERMOMETERS', 'OVAL_THERMOMETERS',
                        'PRISMATIC_THERMOMETERS')) < 3
     or not exists (select 1 from public.item_field_library
                     where field_group = 'CATEGORISATION' and code = 'COND_BODY_BROKEN_WITH_MERCURY') then
    return false;
  end if;

  create temporary table if not exists pg_temp.dec98_set (
    sub text, cond text, sort_order integer, verdict text, action text,
    set_conditions boolean) on commit drop;
  truncate pg_temp.dec98_set;
  insert into pg_temp.dec98_set values
    ('DIGITAL_CLINICAL_THERMOMETERS', 'COND_DIRTY_SCRATCHED',        10, 'ALLOWED',     'SEND_NEW', true),
    ('DIGITAL_CLINICAL_THERMOMETERS', 'COND_VISUALLY_OK_NO_PACKING', 20, 'ALLOWED',     'SEND_NEW', true),
    ('DIGITAL_CLINICAL_THERMOMETERS', 'COND_NEW_PCS_IN_PACK',        30, 'ALLOWED',     'SEND_NEW', true),
    ('DIGITAL_CLINICAL_THERMOMETERS', 'COND_DAMAGED_OTHER_BRAND',    40, 'NOT_ALLOWED', null,       true),
    ('DIGITAL_CLINICAL_THERMOMETERS', 'COND_OLD_MODEL_WITH_MODEL_NO',50, 'ALLOWED',     'SEND_NEW', true),
    ('OVAL_THERMOMETERS',      'COND_INNER_BROKEN',             10, 'ALLOWED',     'SEND_NEW', false),
    ('OVAL_THERMOMETERS',      'COND_BODY_BROKEN',              20, 'ALLOWED',     'SEND_NEW', false),
    ('OVAL_THERMOMETERS',      'COND_VISUALLY_OK',              30, 'ALLOWED',     'SEND_NEW', false),
    ('OVAL_THERMOMETERS',      'COND_WASTAGE',                  40, 'NOT_ALLOWED', null,       false),
    ('PRISMATIC_THERMOMETERS', 'COND_VISUALLY_OK',              10, 'ALLOWED',     'SEND_NEW', false),
    ('PRISMATIC_THERMOMETERS', 'COND_BODY_BROKEN_WITH_MERCURY', 20, 'ALLOWED',     'SEND_NEW', false),
    ('PRISMATIC_THERMOMETERS', 'COND_WASTAGE',                  30, 'NOT_ALLOWED', null,       false);

  -- New conditions (an existing row, e.g. relabelled by the Admin, is kept); suggested department
  -- = that of the condition they replace for the digital thermometers.
  insert into public.item_field_library
    (field_group, code, label, sort_order, is_active, is_wastage, returns_to_routing,
     requires_expiry_months, requires_model_no, source_ref, default_department_id)
  select 'CATEGORISATION', c.code, c.label, c.sort_order, true, false, false, false, c.model_no,
         v_ref,
         (select l.default_department_id from public.item_field_library l
           where l.field_group = 'CATEGORISATION' and l.code = c.like_code)
    from (values
      ('COND_VISUALLY_OK_NO_PACKING',  'Visually Ok (no packing)', 21, 'COND_VISUALLY_OK',    false),
      ('COND_NEW_PCS_IN_PACK',         'New Pcs (packed)',         31, 'COND_NEW_PCS_PACKED', false),
      ('COND_DAMAGED_OTHER_BRAND',     'Damaged / Other Brand',    41, 'COND_DAMAGED',        false),
      ('COND_OLD_MODEL_WITH_MODEL_NO', 'Old Model',                51, 'COND_OLD_MODEL',      true)
    ) as c(code, label, sort_order, like_code, model_no)
  on conflict (field_group, code) do update set is_active = true;

  -- Digital: exactly the shared group (sub-category scope; product-scope lists removed) ---------
  delete from public.item_field_assignments a
   where a.field_group = 'CATEGORISATION'
     and (a.subcategory_id in (select s.id from public.product_subcategories s
                                 join public.product_categories c on c.id = s.category_id
                                where c.code = 'THERMOMETERS'
                                  and s.code = 'DIGITAL_CLINICAL_THERMOMETERS')
          or a.product_id in (select p.id from public.products p
                                join public.product_subcategories s on s.id = p.subcategory_id
                                join public.product_categories c on c.id = s.category_id
                               where c.code = 'THERMOMETERS'
                                 and s.code in ('DIGITAL_CLINICAL_THERMOMETERS', 'OVAL_THERMOMETERS',
                                                'PRISMATIC_THERMOMETERS')))
     and not exists (select 1 from pg_temp.dec98_set d
                       join public.product_subcategories s on s.code = d.sub
                       join public.product_categories c on c.id = s.category_id and c.code = 'THERMOMETERS'
                       join public.item_field_library l
                         on l.field_group = 'CATEGORISATION' and l.code = d.cond
                      where d.set_conditions
                        and a.scope_type = 'SUBCATEGORY' and a.subcategory_id = s.id
                        and l.id = a.field_id and a.is_included and a.sort_order = d.sort_order);
  insert into public.item_field_assignments
    (field_id, field_group, scope_type, subcategory_id, is_included, sort_order)
  select l.id, 'CATEGORISATION', 'SUBCATEGORY', s.id, true, d.sort_order
    from pg_temp.dec98_set d
    join public.product_categories c on c.code = 'THERMOMETERS'
    join public.product_subcategories s on s.category_id = c.id and s.code = d.sub
    join public.item_field_library l on l.field_group = 'CATEGORISATION' and l.code = d.cond
   where d.set_conditions
  on conflict (scope_type, scope_id, field_id) do nothing;

  -- Rules (an existing rule, e.g. changed by the Admin, is kept) --------------------------------
  insert into public.verdict_rules
    (scope_type, subcategory_id, condition_field_id, verdict, fixed_action_code, source_ref)
  select 'SUBCATEGORY', s.id, l.id, d.verdict, d.action, v_ref
    from pg_temp.dec98_set d
    join public.product_categories c on c.code = 'THERMOMETERS'
    join public.product_subcategories s on s.category_id = c.id and s.code = d.sub
    join public.item_field_library l on l.field_group = 'CATEGORISATION' and l.code = d.cond
  on conflict (scope_type, scope_id, condition_field_id) do nothing;

  drop table pg_temp.dec98_set;
  return true;
end;
$$;
revoke all on function rms_private.apply_thermometer_conditions_dec98() from public, anon, authenticated;
comment on function rms_private.apply_thermometer_conditions_dec98() is
  'DEC-98: Digital Clinical Thermometers shared condition group (Old Model asks Model No.) + verdict / Send New rules for Digital, Oval and Prismatic thermometers (idempotent; false = catalogue not loaded yet).';

select rms_private.apply_thermometer_conditions_dec98();
