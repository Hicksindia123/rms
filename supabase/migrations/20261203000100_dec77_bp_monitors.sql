-- =============================================================================================
-- DEC-77 (user request 2026-12-03): category "BP Monitors" wired through the four masters, the
-- same way as the thermometer categories (DEC-59 pattern: library entries + category assignments).
--
--   Catalogue      BP Monitors -> Digital BP Monitors (N-825, N-820, N-950, N-850)
--                              -> Old Model (discontinued items; product list left empty, the user
--                                 supplies it later)
--   Categorisation (BP-specific codes, user answer 2026-12-03 "all different category items")
--                  Broken / Damage - Body, Broken / Damage - Screen / Display (the "Body or
--                  Screen?" follow-up as two buckets, same as DMT_BROKEN_BODY / DMT_DISPLAY_ISSUE),
--                  Dirty, Scratched, Visually OK (Sellable Condition)
--                  + Packaging count (ITEM_COUNT PACKAGING = packaging recovery, AMD-11)
--   Departments    REUSED (shared codes; logic keys off them): Issue to Store (STORE, no work),
--                  Waste Management, Cleaning, Repairing / Technician (REPAIR). Missing entries
--                  are created, inactive ones re-activated; labels of existing entries are kept.
--   Received back  BP-specific outcome heads: Visually OK Working, Visually NOT OK but Working,
--                  Non-Working (back to the store's routing queue). See section 1.
--   Actions        REUSED: the DEC-75 verdicts Allowed (Send New / Send Repaired) and Not Allowed;
--                  Issue CN stays Management-only (store proposes it, DEC-70/75). Assigned to the
--                  category like every other category.
--   Store          BP Monitors -> Intermediate Store RI ("Rest of the Items"; RI is also the
--                  default store). The store is renamed "Intermediate Store RI (Rest of the
--                  Items)" only while it still carries the seeded name (admin renames win).
--
-- 1. department_outcome_head_categories (new): an outcome head can be limited to categories.
--    Rule (rms_private.outcome_head_ids_for_category): a category that has heads mapped to it is
--    received ONLY with those heads; any other category uses the heads that are mapped to no
--    category (all existing heads: thermometers are unchanged). Enforced in the DB (receipt-line
--    trigger, message "G-18: …" -> 409) and in the service; the API lists the allowed heads per
--    routing line.
-- 2. rms_private.apply_bp_monitor_masters(): idempotent. Returns false (does nothing) when the
--    ACTION library is not seeded yet (fresh `supabase db reset`: the library and categories are
--    seed data; supabase/seed_bp_monitors.sql calls it after the product seed). On an existing
--    database (local, Supabase Cloud) this migration applies it.
-- Existing BP products (catalogue import, category GENERAL) are MOVED into the sub-category
-- (codes kept, history keeps resolving); missing ones are created with the next ITM-nnnnn code.
-- No guard G-01…G-23 is changed or weakened.
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- 1. Outcome heads per category
-- ---------------------------------------------------------------------------------------------
create table public.department_outcome_head_categories (
  id               uuid primary key default gen_random_uuid(),
  outcome_head_id  uuid not null references public.department_outcome_heads (id) on delete cascade,
  category_id      uuid not null references public.product_categories (id) on delete cascade,
  created_at       timestamptz not null default now(),
  created_by       uuid default rms_private.current_actor() references public.profiles (id) on delete restrict,
  updated_at       timestamptz not null default now(),
  constraint department_outcome_head_categories_key unique (outcome_head_id, category_id)
);
create index department_outcome_head_categories_category_idx
  on public.department_outcome_head_categories (category_id);

comment on table public.department_outcome_head_categories is
  'DEC-77: limits a department outcome head (received-back head) to categories. A category with mapped heads uses only those; other categories use the unmapped heads.';

alter table public.department_outcome_head_categories enable row level security;
revoke all on public.department_outcome_head_categories from anon, authenticated;
grant select, insert, delete on public.department_outcome_head_categories to rms_api;
select rms_private.attach_standard_triggers('public.department_outcome_head_categories');

create or replace function rms_private.outcome_head_ids_for_category(p_category_id uuid)
returns setof uuid
language sql
stable
set search_path = ''
as $$
  select h.id
    from public.department_outcome_heads h
   where case
           when exists (select 1 from public.department_outcome_head_categories m
                         where m.category_id = p_category_id)
             then exists (select 1 from public.department_outcome_head_categories m
                           where m.category_id = p_category_id and m.outcome_head_id = h.id)
           else not exists (select 1 from public.department_outcome_head_categories m
                             where m.outcome_head_id = h.id)
         end
$$;
revoke all on function rms_private.outcome_head_ids_for_category(uuid) from public, anon, authenticated;
grant execute on function rms_private.outcome_head_ids_for_category(uuid) to rms_api;
comment on function rms_private.outcome_head_ids_for_category(uuid) is
  'DEC-77: outcome heads (active or not) a category may be received with: its mapped heads, else the heads mapped to no category.';

-- Receipt-line check (separate trigger, named to fire before the DEC-56/68 receipt-line guard,
-- which is unchanged).
create or replace function rms_private.department_receipt_lines_outcome_scope()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cat    uuid;
  v_line   integer;
  v_head   text;
begin
  select gi.category_id, gi.line_no into v_cat, v_line
    from public.department_routing_lines rl
    join public.gs_items gi on gi.id = rl.gs_item_id
   where rl.id = new.routing_line_id;
  if not found then
    return new;  -- the receipt-line guard reports the unknown routing line
  end if;
  if new.outcome_head_id not in (select rms_private.outcome_head_ids_for_category(v_cat)) then
    select code into v_head from public.department_outcome_heads where id = new.outcome_head_id;
    raise exception 'G-18: outcome % is not available for the category of item line % (DEC-77)',
      coalesce(v_head, new.outcome_head_id::text), v_line
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;
revoke all on function rms_private.department_receipt_lines_outcome_scope() from public, anon, authenticated;

create trigger trg_dept_receipt_lines_category_head
  before insert on public.department_receipt_lines
  for each row execute function rms_private.department_receipt_lines_outcome_scope();

-- ---------------------------------------------------------------------------------------------
-- 2. BP Monitors masters
-- ---------------------------------------------------------------------------------------------
create or replace function rms_private.apply_bp_monitor_masters()
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_ref    constant text := 'DEC-77';
  v_cat    uuid;
  v_sub    uuid;
  v_model  text;
  v_prod   uuid;
  v_next   integer;
begin
  -- Library not seeded yet (fresh reset, migrations run before seed.sql): nothing to do.
  if not exists (select 1 from public.item_field_library
                  where field_group = 'ACTION' and code = 'SEND_NEW') then
    return false;
  end if;

  -- Catalogue ------------------------------------------------------------------------------
  insert into public.product_categories (code, name)
  values ('BP_MONITORS', 'BP Monitors')
  on conflict (code) do nothing;
  select id into v_cat from public.product_categories where code = 'BP_MONITORS';

  insert into public.product_subcategories (category_id, code, name)
  values (v_cat, 'DIGITAL_BP_MONITORS', 'Digital BP Monitors'),
         (v_cat, 'OLD_MODEL',           'Old Model')
  on conflict (category_id, code) do nothing;
  select id into v_sub from public.product_subcategories
   where category_id = v_cat and code = 'DIGITAL_BP_MONITORS';

  -- Electronic Digital BP Monitors: move the catalogue entry when it exists (any category),
  -- otherwise create it. Codes of existing products are kept.
  foreach v_model in array array['N-825', 'N-820', 'N-950', 'N-850'] loop
    select p.id into v_prod
      from public.products p
     where upper(btrim(p.name)) in (v_model || ' DIGITAL BP MONITOR',
                                    v_model || ' ELECTRONIC DIGITAL BP MONITOR')
     order by p.created_at
     limit 1;
    if v_prod is null then
      select coalesce(max(substring(code from '^ITM-([0-9]+)$')::integer), 0) + 1 into v_next
        from public.products;
      insert into public.products (code, name, category_id, subcategory_id, uom)
      values ('ITM-' || lpad(v_next::text, 5, '0'), v_model || ' DIGITAL BP MONITOR',
              v_cat, v_sub, 'PCS');
    else
      update public.products
         set category_id = v_cat, subcategory_id = v_sub, is_active = true
       where id = v_prod
         and (category_id, subcategory_id, is_active) is distinct from (v_cat, v_sub, true);
    end if;
  end loop;

  -- Library --------------------------------------------------------------------------------
  insert into public.item_field_library
    (field_group, code, label, sort_order, is_active, is_wastage, source_ref)
  values
    ('CATEGORISATION', 'BPM_BROKEN_BODY',          'Broken / Damage - Body',             10, true, false, v_ref),
    ('CATEGORISATION', 'BPM_BROKEN_SCREEN',        'Broken / Damage - Screen / Display', 20, true, false, v_ref),
    ('CATEGORISATION', 'BPM_DIRTY',                'Dirty',                              30, true, false, v_ref),
    ('CATEGORISATION', 'BPM_SCRATCHED',            'Scratched',                          40, true, false, v_ref),
    ('CATEGORISATION', 'BPM_VISUALLY_OK_SELLABLE', 'Visually OK (Sellable Condition)',   50, true, false, v_ref),
    -- Shared departments: created only when missing (labels of existing entries are kept).
    ('DEPARTMENT',     'WASTE_MANAGEMENT',         'Waste Management',                   50, true, true,  v_ref),
    ('DEPARTMENT',     'REPAIR',                   'Repairing / Technician',             30, true, false, v_ref),
    ('DEPARTMENT',     'CLEANING',                 'Cleaning',                           40, true, false, v_ref),
    ('DEPARTMENT',     'STORE',                    'Issue to Store',                      5, true, false, v_ref)
  on conflict (field_group, code) do nothing;

  update public.item_field_library
     set is_active = true
   where not is_active
     and ((field_group = 'DEPARTMENT' and code in ('STORE', 'WASTE_MANAGEMENT', 'CLEANING', 'REPAIR'))
       or (field_group = 'ITEM_COUNT' and code = 'PACKAGING')
       or (field_group = 'CATEGORISATION' and code like 'BPM\_%'));

  -- Assignments (category scope) -----------------------------------------------------------
  create temporary table if not exists pg_temp.dec77_map (
    field_group text, code text, sort_order integer
  ) on commit drop;
  truncate pg_temp.dec77_map;
  insert into pg_temp.dec77_map values
    ('CATEGORISATION', 'BPM_BROKEN_BODY',          10),
    ('CATEGORISATION', 'BPM_BROKEN_SCREEN',        20),
    ('CATEGORISATION', 'BPM_DIRTY',                30),
    ('CATEGORISATION', 'BPM_SCRATCHED',            40),
    ('CATEGORISATION', 'BPM_VISUALLY_OK_SELLABLE', 50),
    ('DEPARTMENT',     'STORE',                    10),
    ('DEPARTMENT',     'WASTE_MANAGEMENT',         20),
    ('DEPARTMENT',     'CLEANING',                 30),
    ('DEPARTMENT',     'REPAIR',                   40),
    ('ITEM_COUNT',     'PACKAGING',                10),
    ('ACTION',         'SEND_NEW',                 10),
    ('ACTION',         'SEND_REPAIRED',            20),
    ('ACTION',         'ISSUE_CN',                 30),
    ('ACTION',         'NOT_ALLOWED',              40),
    ('ACTION',         'PENDING_BP',               50);

  -- Anything else on the category (e.g. the departments the category-insert trigger enabled,
  -- DEC-55) is removed, so BP Monitors carries exactly its own lists.
  delete from public.item_field_assignments a
   where a.scope_type = 'CATEGORY'
     and a.category_id = v_cat
     and not exists (
       select 1 from pg_temp.dec77_map m
         join public.item_field_library l on l.field_group = m.field_group and l.code = m.code
        where l.id = a.field_id and a.is_included and a.sort_order = m.sort_order);

  insert into public.item_field_assignments
    (field_id, field_group, scope_type, category_id, is_included, sort_order)
  select l.id, m.field_group, 'CATEGORY', v_cat, true, m.sort_order
    from pg_temp.dec77_map m
    join public.item_field_library l on l.field_group = m.field_group and l.code = m.code
   where l.is_active
  on conflict (scope_type, scope_id, field_id) do nothing;

  drop table pg_temp.dec77_map;

  -- Received-back heads (BP-specific, mapped to the category) -------------------------------
  insert into public.department_outcome_heads
    (code, label, description, is_wastage, returns_to_routing, sort_order)
  values
    ('BPM_VISUALLY_OK_WORKING',     'Visually OK Working',
     'BP Monitors: back from the department, looks fine and works; back to the store for analysis', false, false, 110),
    ('BPM_VISUALLY_NOT_OK_WORKING', 'Visually NOT OK but Working',
     'BP Monitors: works but does not look fine; back to the store for analysis',                   false, false, 120),
    ('BPM_NON_WORKING',             'Non-Working',
     'BP Monitors: does not work; back to the store''s routing queue (Waste Management or repair again)', false, true, 130)
  on conflict (code) do nothing;

  insert into public.department_outcome_head_categories (outcome_head_id, category_id)
  select h.id, v_cat
    from public.department_outcome_heads h
   where h.code in ('BPM_VISUALLY_OK_WORKING', 'BPM_VISUALLY_NOT_OK_WORKING', 'BPM_NON_WORKING')
  on conflict (outcome_head_id, category_id) do nothing;

  -- Intermediate Store RI ("Rest of the Items") --------------------------------------------
  insert into public.intermediate_store_category_map (store_id, category_id)
  select s.id, v_cat
    from public.intermediate_stores s
   where s.code = 'RI'
     and not exists (select 1 from public.intermediate_store_category_map m where m.category_id = v_cat)
  on conflict do nothing;

  update public.intermediate_stores
     set name = 'Intermediate Store RI (Rest of the Items)'
   where code = 'RI' and name = 'Intermediate Store RI';

  return true;
end;
$$;
revoke all on function rms_private.apply_bp_monitor_masters() from public, anon, authenticated;
comment on function rms_private.apply_bp_monitor_masters() is
  'DEC-77: BP Monitors category, sub-categories, products and masters (idempotent; false = library not seeded yet, nothing done).';

select rms_private.apply_bp_monitor_masters();
