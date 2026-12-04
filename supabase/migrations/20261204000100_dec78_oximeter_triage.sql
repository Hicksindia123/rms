-- =============================================================================================
-- DEC-78 (user request 2026-12-04): Oximeter visual-quality triage through the existing offline
-- flow (categorisation lock -> store routing DEC-67 -> store receiving DEC-68 -> store analysis
-- DEC-75 -> Management / CN DEC-75), plus two generic, configurable rules every category may use.
--
--   Catalogue      Oximeter -> Pulse Oximeter: YK-82 FINGER TIPS PULSE OXIMETER (created) and
--                  the catalogue products YK-81A FINGERTIP PULSE OXIMETER / PULSE OXIMETER
--                  HM-P0101 (moved from GENERAL, codes kept).
--   Categorisation (Oximeter-specific OXI_* codes, DEC-77 "each category its own records"):
--                  Damaged / Broken - Body Broken, Damaged / Broken - Screen Damaged (the required
--                  Body / Screen follow-up = two codes, as BPM_BROKEN_BODY / BPM_BROKEN_SCREEN),
--                  Battery Missing, Dirty, Scratched, Visually Okay but Packaging Damaged,
--                  Visually Okay and Sellable.
--   Departments    REUSED shared codes: Issue to Store (STORE, no work), Cleaning, Repairing /
--                  Technician (REPAIR), Repackaging. Created when missing, re-activated when
--                  inactive; labels of existing entries are kept (admin relabels win).
--   Received back  Oximeter-only heads (DEC-77 table): Working, Non-Working.
--   Actions        the DEC-75 verdicts: Allowed (Send New / Send Repaired) / Not Allowed;
--                  Issue CN through Management (the RI store proposes it, DEC-75).
--   Store          Oximeter -> Intermediate Store RI (Rest of the Items).
--
-- 1. item_field_library.default_department_id (configuration, Admin -> Field Profiles): the
--    department a CATEGORISATION condition is SUGGESTED to at store routing. Only a suggestion:
--    the store user may route the pieces anywhere the profile allows (user answer 2026-12-04,
--    Q1). Reads the live library (not the GS's pinned profile version); a suggestion that is not
--    among the item's allowed departments is not offered.
-- 2. department_outcome_heads.forces_not_allowed (configuration) + department_receipt_lines
--    .forces_not_allowed (snapshot taken by the DB at insert, G-18 pattern; a later change of the
--    head does not rewrite history): pieces received back with such a head (Oximeter
--    "Non-Working") are Not Allowed, locked. Enforced at commit for every writer of decisions
--    (store analysis, Management changes) by a deferred trigger on rm_item_actions, and on the
--    pieces a store sends to Management (a locked piece cannot be proposed for another action).
--    The Not Allowed actions are those of the setting store_analysis.verdicts (DEC-75); emptying
--    that list can only block, never bypass, the lock. Error code NON_WORKING_NOT_ALLOWED (409).
-- 3. rms_private.apply_oximeter_masters(): idempotent, DEC-77 pattern. Returns false (does
--    nothing) on a fresh `supabase db reset` before the seed; supabase/seed_oximeters.sql runs it
--    after the product seed. On an existing database this migration applies it.
-- No guard G-01…G-22 is changed or weakened; no new G-number is invented (rule codes, DEC-61).
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- 1. Default department per condition
-- ---------------------------------------------------------------------------------------------
alter table public.item_field_library
  add column default_department_id uuid references public.item_field_library (id) on delete restrict,
  add constraint item_field_library_default_department_check
    check (default_department_id is null or field_group = 'CATEGORISATION');
create index item_field_library_default_department_idx
  on public.item_field_library (default_department_id);

comment on column public.item_field_library.default_department_id is
  'DEC-78: CATEGORISATION only — department suggested for this condition at store routing (the store user may override). Must be a DEPARTMENT entry.';

create or replace function rms_private.item_field_library_default_department_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.default_department_id is not null and not exists (
       select 1 from public.item_field_library d
        where d.id = new.default_department_id and d.field_group = 'DEPARTMENT') then
    raise exception 'DEFAULT_DEPARTMENT_INVALID: the default department of % must be a Department entry (DEC-78)',
      new.code using errcode = '23514';
  end if;
  return new;
end
$$;
revoke all on function rms_private.item_field_library_default_department_guard() from public, anon, authenticated;

create trigger item_field_library_default_department_guard
  before insert or update of default_department_id on public.item_field_library
  for each row execute function rms_private.item_field_library_default_department_guard();

-- ---------------------------------------------------------------------------------------------
-- 2. "Forces Not Allowed" outcome heads
-- ---------------------------------------------------------------------------------------------
alter table public.department_outcome_heads
  add column forces_not_allowed boolean not null default false,
  add constraint department_outcome_heads_forces_not_allowed_check
    check (not forces_not_allowed or (not is_wastage and not returns_to_routing));
comment on column public.department_outcome_heads.forces_not_allowed is
  'DEC-78: pieces received back with this head (e.g. Non-Working) are Not Allowed in the store analysis, locked (DB + service). Not for wastage or return-to-routing heads (those pieces are not analysed).';

alter table public.department_receipt_lines
  add column forces_not_allowed boolean not null default false;
comment on column public.department_receipt_lines.forces_not_allowed is
  'DEC-78: snapshot of department_outcome_heads.forces_not_allowed, set by the DB at insert (G-18).';

create or replace function rms_private.department_receipt_lines_forces_not_allowed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if new.forces_not_allowed is distinct from old.forces_not_allowed then
      raise exception 'G-18: the Not Allowed lock of a receipt line is history (DEC-78)'
        using errcode = '42501';
    end if;
    return new;
  end if;
  -- The caller's value is ignored: the head decides (no API or SQL caller can unlock pieces).
  new.forces_not_allowed := coalesce(
    (select h.forces_not_allowed from public.department_outcome_heads h
      where h.id = new.outcome_head_id), false);
  return new;
end
$$;
revoke all on function rms_private.department_receipt_lines_forces_not_allowed() from public, anon, authenticated;

create trigger trg_dept_receipt_lines_forces_not_allowed
  before insert or update on public.department_receipt_lines
  for each row execute function rms_private.department_receipt_lines_forces_not_allowed();

-- The Not Allowed actions of the store analysis (setting store_analysis.verdicts, DEC-75).
create or replace function rms_private.store_not_allowed_actions()
returns text[]
language sql
stable
set search_path = ''
as $$
  select coalesce(array(
           select jsonb_array_elements_text(s.value -> 'not_allowed' -> 'actions')
             from public.system_settings s
            where s.key = 'store_analysis.verdicts'), '{}'::text[])
$$;
revoke all on function rms_private.store_not_allowed_actions() from public, anon, authenticated;
grant execute on function rms_private.store_not_allowed_actions() to rms_api;

-- Locked pieces per GS item + condition they came back in.
create or replace function rms_private.gs_locked_not_allowed(p_gs_id uuid)
returns table (gs_item_id uuid, condition_field_id uuid, locked_qty integer)
language sql
stable
set search_path = ''
as $$
  select rl.gs_item_id, rcl.condition_field_id, sum(rcl.quantity)::integer
    from public.department_receipt_lines rcl
    join public.department_routing_lines rl on rl.id = rcl.routing_line_id
    join public.gs_items gi on gi.id = rl.gs_item_id
   where gi.gs_id = p_gs_id and rcl.forces_not_allowed
   group by rl.gs_item_id, rcl.condition_field_id
$$;
revoke all on function rms_private.gs_locked_not_allowed(uuid) from public, anon, authenticated;
grant execute on function rms_private.gs_locked_not_allowed(uuid) to rms_api;
comment on function rms_private.gs_locked_not_allowed(uuid) is
  'DEC-78: pieces per GS item + condition received back with a "forces Not Allowed" head (e.g. Non-Working).';

-- Every decided group keeps at least its locked pieces under a Not Allowed action.
create or replace function rms_private.validate_locked_not_allowed(p_gs_id uuid)
returns void
language plpgsql
stable
set search_path = ''
as $$
declare
  v_na  text[] := rms_private.store_not_allowed_actions();
  v_bad record;
begin
  select gi.line_no, coalesce(gi.product_name_snapshot, pr.name, 'Item') as item_name,
         (select c.label from public.item_field_library c where c.id = l.condition_field_id) as cond,
         l.locked_qty,
         coalesce(sum(a.qty) filter (where a.action_code = any (v_na)), 0)::integer as na_qty
    into v_bad
    from rms_private.gs_locked_not_allowed(p_gs_id) l
    join public.gs_items gi on gi.id = l.gs_item_id
    left join public.products pr on pr.id = gi.product_id
    join public.rm_item_actions a
      on a.gs_item_id = l.gs_item_id and a.is_current
     and a.condition_field_id is not distinct from l.condition_field_id
   group by gi.line_no, pr.name, gi.product_name_snapshot, l.condition_field_id, l.locked_qty
  having coalesce(sum(a.qty) filter (where a.action_code = any (v_na)), 0) < l.locked_qty
   order by gi.line_no
   limit 1;
  if found then
    raise exception 'NON_WORKING_NOT_ALLOWED: item line % (%)%: % pc(s) came back Non-Working and are Not Allowed (locked); the decisions give Not Allowed to % pc(s) (DEC-78)',
      v_bad.line_no, v_bad.item_name,
      case when v_bad.cond is null then '' else ' condition ' || v_bad.cond end,
      v_bad.locked_qty, v_bad.na_qty
      using errcode = 'P0001';
  end if;
end
$$;
revoke all on function rms_private.validate_locked_not_allowed(uuid) from public, anon, authenticated;
grant execute on function rms_private.validate_locked_not_allowed(uuid) to rms_api;

create or replace function rms_private.rm_item_actions_locked_not_allowed()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_gs_id uuid;
begin
  select gi.gs_id into v_gs_id from public.gs_items gi where gi.id = new.gs_item_id;
  if v_gs_id is not null and rms_private.gs_on_store_flow(v_gs_id) then
    perform rms_private.validate_locked_not_allowed(v_gs_id);
  end if;
  return null;
end
$$;
revoke all on function rms_private.rm_item_actions_locked_not_allowed() from public, anon, authenticated;

-- Deferred: the store / Management write a whole group (retire + insert) before it is checked.
create constraint trigger rm_item_actions_locked_not_allowed
  after insert or update on public.rm_item_actions
  deferrable initially deferred
  for each row execute function rms_private.rm_item_actions_locked_not_allowed();

-- Locked pieces are not sent to Management for another action (fires after the DEC-75 guard).
create or replace function rms_private.gs_management_request_lines_locked_na()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_na     text[] := rms_private.store_not_allowed_actions();
  v_locked integer;
  v_current integer;
  v_open   integer;
  v_line   integer;
begin
  if not (new.from_action_code = any (v_na)) then
    return new;
  end if;
  select coalesce(sum(l.locked_qty), 0)::integer into v_locked
    from public.gs_items gi
    cross join lateral rms_private.gs_locked_not_allowed(gi.gs_id) l
   where gi.id = new.gs_item_id and l.gs_item_id = new.gs_item_id
     and l.condition_field_id is not distinct from new.condition_field_id;
  if v_locked = 0 then
    return new;
  end if;
  select coalesce(sum(a.qty), 0)::integer into v_current
    from public.rm_item_actions a
   where a.gs_item_id = new.gs_item_id and a.is_current
     and a.condition_field_id is not distinct from new.condition_field_id
     and a.action_code = any (v_na);
  select coalesce(sum(l.qty), 0)::integer into v_open
    from public.gs_management_request_lines l
    join public.gs_management_approval_requests r on r.id = l.request_id
   where r.status = 'OPEN' and l.gs_item_id = new.gs_item_id
     and l.condition_field_id is not distinct from new.condition_field_id
     and l.from_action_code = any (v_na);
  if new.qty > v_current - v_open - v_locked then
    select line_no into v_line from public.gs_items where id = new.gs_item_id;
    raise exception 'NON_WORKING_NOT_ALLOWED: item line %: % pc(s) came back Non-Working and stay Not Allowed; % Not Allowed pc(s) are free to send to Management, not % (DEC-78)',
      v_line, v_locked, greatest(v_current - v_open - v_locked, 0), new.qty
      using errcode = 'P0001';
  end if;
  return new;
end
$$;
revoke all on function rms_private.gs_management_request_lines_locked_na() from public, anon, authenticated;
create trigger gs_management_request_lines_locked_na
  before insert on public.gs_management_request_lines
  for each row execute function rms_private.gs_management_request_lines_locked_na();

-- ---------------------------------------------------------------------------------------------
-- 3. Oximeter masters
-- ---------------------------------------------------------------------------------------------
create or replace function rms_private.apply_oximeter_masters()
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_ref   constant text := 'DEC-78';
  v_cat   uuid;
  v_sub   uuid;
  v_name  text;
  v_prod  uuid;
  v_next  integer;
begin
  -- Library not seeded yet (fresh reset, migrations run before seed.sql): nothing to do.
  if not exists (select 1 from public.item_field_library
                  where field_group = 'ACTION' and code = 'SEND_NEW') then
    return false;
  end if;

  -- Catalogue ------------------------------------------------------------------------------
  insert into public.product_categories (code, name)
  values ('OXIMETER', 'Oximeter')
  on conflict (code) do nothing;
  select id into v_cat from public.product_categories where code = 'OXIMETER';

  insert into public.product_subcategories (category_id, code, name)
  values (v_cat, 'PULSE_OXIMETER', 'Pulse Oximeter')
  on conflict (category_id, code) do nothing;
  select id into v_sub from public.product_subcategories
   where category_id = v_cat and code = 'PULSE_OXIMETER';

  -- Existing catalogue entries are moved (codes kept); missing ones are created.
  foreach v_name in array array['YK-82 FINGER TIPS PULSE OXIMETER',
                                'YK-81A FINGERTIP PULSE OXIMETER',
                                'PULSE OXIMETER HM-P0101'] loop
    v_prod := null;
    select p.id into v_prod
      from public.products p
     where upper(regexp_replace(btrim(p.name), '\s+', ' ', 'g')) = v_name
     order by p.created_at
     limit 1;
    if v_prod is null then
      if v_name like 'YK-82 %' then  -- the user's new product; the others only move if present
        select coalesce(max(substring(code from '^ITM-([0-9]+)$')::integer), 0) + 1 into v_next
          from public.products;
        insert into public.products (code, name, category_id, subcategory_id, uom)
        values ('ITM-' || lpad(v_next::text, 5, '0'), v_name, v_cat, v_sub, 'PCS');
      end if;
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
    ('DEPARTMENT', 'STORE',       'Issue to Store',            5, true, false, v_ref),
    ('DEPARTMENT', 'REPAIR',      'Repairing / Technician',   30, true, false, v_ref),
    ('DEPARTMENT', 'REPACKAGING', 'Repackaging (Production)', 30, true, false, v_ref),
    ('DEPARTMENT', 'CLEANING',    'Cleaning',                 40, true, false, v_ref)
  on conflict (field_group, code) do nothing;

  update public.item_field_library
     set is_active = true
   where not is_active
     and field_group = 'DEPARTMENT' and code in ('STORE', 'REPAIR', 'REPACKAGING', 'CLEANING');

  -- Conditions with their suggested department (user answers 2026-12-04, Q1 / Q5).
  insert into public.item_field_library
    (field_group, code, label, sort_order, is_active, is_wastage, source_ref, default_department_id)
  select 'CATEGORISATION', v.code, v.label, v.sort_order, true, false, v_ref, d.id
    from (values
      ('OXI_BROKEN_BODY',          'Damaged / Broken - Body Broken',      10, 'REPAIR'),
      ('OXI_BROKEN_SCREEN',        'Damaged / Broken - Screen Damaged',   20, 'REPAIR'),
      ('OXI_BATTERY_MISSING',      'Battery Missing',                     30, 'REPAIR'),
      ('OXI_DIRTY',                'Dirty',                               40, 'CLEANING'),
      ('OXI_SCRATCHED',            'Scratched',                           50, 'REPAIR'),
      ('OXI_OK_PACKAGING_DAMAGED', 'Visually Okay but Packaging Damaged', 60, 'REPACKAGING'),
      ('OXI_VISUALLY_OK_SELLABLE', 'Visually Okay and Sellable',          70, 'STORE')
    ) as v(code, label, sort_order, dept)
    join public.item_field_library d on d.field_group = 'DEPARTMENT' and d.code = v.dept
  on conflict (field_group, code) do nothing;  -- admin edits (labels, defaults) win on re-runs

  update public.item_field_library
     set is_active = true
   where not is_active and field_group = 'CATEGORISATION' and code like 'OXI\_%';

  -- Assignments (category scope): exactly these lists on the category -------------------------
  create temporary table if not exists pg_temp.dec78_map (
    field_group text, code text, sort_order integer
  ) on commit drop;
  truncate pg_temp.dec78_map;
  insert into pg_temp.dec78_map values
    ('CATEGORISATION', 'OXI_BROKEN_BODY',          10),
    ('CATEGORISATION', 'OXI_BROKEN_SCREEN',        20),
    ('CATEGORISATION', 'OXI_BATTERY_MISSING',      30),
    ('CATEGORISATION', 'OXI_DIRTY',                40),
    ('CATEGORISATION', 'OXI_SCRATCHED',            50),
    ('CATEGORISATION', 'OXI_OK_PACKAGING_DAMAGED', 60),
    ('CATEGORISATION', 'OXI_VISUALLY_OK_SELLABLE', 70),
    ('DEPARTMENT',     'STORE',                    10),
    ('DEPARTMENT',     'CLEANING',                 20),
    ('DEPARTMENT',     'REPAIR',                   30),
    ('DEPARTMENT',     'REPACKAGING',              40),
    ('ACTION',         'SEND_NEW',                 10),
    ('ACTION',         'SEND_REPAIRED',            20),
    ('ACTION',         'ISSUE_CN',                 30),
    ('ACTION',         'NOT_ALLOWED',              40),
    ('ACTION',         'PENDING_BP',               50);

  delete from public.item_field_assignments a
   where a.scope_type = 'CATEGORY'
     and a.category_id = v_cat
     and not exists (
       select 1 from pg_temp.dec78_map m
         join public.item_field_library l on l.field_group = m.field_group and l.code = m.code
        where l.id = a.field_id and a.is_included and a.sort_order = m.sort_order);

  insert into public.item_field_assignments
    (field_id, field_group, scope_type, category_id, is_included, sort_order)
  select l.id, m.field_group, 'CATEGORY', v_cat, true, m.sort_order
    from pg_temp.dec78_map m
    join public.item_field_library l on l.field_group = m.field_group and l.code = m.code
   where l.is_active
     and not exists (select 1 from public.item_field_assignments a
                      where a.scope_type = 'CATEGORY' and a.category_id = v_cat
                        and a.field_id = l.id);
  drop table pg_temp.dec78_map;

  -- Received-back heads (Oximeter only) ------------------------------------------------------
  insert into public.department_outcome_heads
    (code, label, description, is_wastage, returns_to_routing, forces_not_allowed, sort_order)
  values
    ('OXI_WORKING',     'Working',
     'Oximeter: back from the department and working; back to the store for analysis (Allowed / Not Allowed)', false, false, false, 210),
    ('OXI_NON_WORKING', 'Non-Working',
     'Oximeter: back from the department, not working; back to the store and Not Allowed (locked, DEC-78)',   false, false, true,  220)
  on conflict (code) do nothing;

  insert into public.department_outcome_head_categories (outcome_head_id, category_id)
  select h.id, v_cat
    from public.department_outcome_heads h
   where h.code in ('OXI_WORKING', 'OXI_NON_WORKING')
  on conflict (outcome_head_id, category_id) do nothing;

  -- Intermediate Store RI ("Rest of the Items") ----------------------------------------------
  insert into public.intermediate_store_category_map (store_id, category_id)
  select s.id, v_cat
    from public.intermediate_stores s
   where s.code = 'RI'
     and not exists (select 1 from public.intermediate_store_category_map m where m.category_id = v_cat)
  on conflict do nothing;

  return true;
end;
$$;
revoke all on function rms_private.apply_oximeter_masters() from public, anon, authenticated;
comment on function rms_private.apply_oximeter_masters() is
  'DEC-78: Oximeter category, sub-category, products and masters (idempotent; false = library not seeded yet, nothing done).';

select rms_private.apply_oximeter_masters();
