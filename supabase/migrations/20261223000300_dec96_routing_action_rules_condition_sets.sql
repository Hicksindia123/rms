-- =============================================================================================
-- DEC-96 (user request + answers 2026-12-23): more Category Default Decision Sheet categories,
-- fixed routing and fixed final action on the verdict rules (DEC-95).
--
-- 1. Verdict rules gain two optional fixed values (configuration, Admin Panel -> Verdict Rules):
--    * fixed_action_code: the final action of the store Analysis for the pieces the rule Allowed
--      (an ACTION of setting store_analysis.verdicts -> allowed.actions, e.g. SEND_NEW). User
--      answer: system-Allowed pieces are FIXED Send New. Snapshot gs_item_verdicts.
--      fixed_action_code; per item the Analysis keeps at least min(fixed pieces, decided - Not
--      Allowed) pieces on that action (service 422 ACTION_RULE_LOCKED + deferred DB check
--      gs_store_analysis_action_rule_check). Management's later decisions (DEC-70/75) are not
--      bound by it.
--    * route_department_code (+ route_sub_reason_code): the department (and its reason) the store
--      MUST route the condition's pieces to. User answer: FIXED (the store cannot change it).
--      Service 422 ROUTING_RULE_LOCKED + triggers on department_routing_plan_lines (department)
--      and department_routing_lines (reason).
-- 2. Catalogue (rms_private.apply_condition_set_dec96, idempotent, Admin changes kept):
--    * rows 7 Diapers (ADULT_DIAPERS) + 8 Underpads & Bed Pads (UNDERPADS_BED_PADS): only
--      Packaging Damaged (COND_PACKAGING_DAMAGED, reused), Product Damaged (new
--      COND_PRODUCT_DAMAGED), Sellable Packaged Goods (new COND_SELLABLE_PACKAGED); Product
--      Damaged = NOT_ALLOWED, the other two ALLOWED + Send New;
--    * row 18 Face Masks: only N-95 MASK stays (user answer; 2 PLY FACE MASK - TIE, 3 LAYER
--      BREATHE DISPOSABLE MASK, N-95 AIR POLLUTION MASK, REUSABLE PROTECTION MASK leave the
--      catalogue); conditions + rules = the Bandages set of DEC-95;
--    * rows 23 Nebulizers (COMPRESSOR_NEBULIZERS, MESH_NEBULIZERS), 25 Steam Inhalers &
--      Vaporisers (STEAM_INHALERS_VAPORISERS), 27 BP Monitors (DIGITAL_BP_MONITORS): the
--      Executive records only Current Model (new COND_CURRENT_MODEL) or Old Model
--      (COND_OLD_MODEL); Current Model -> ALLOWED, Send New, routed to Send To Vendor; Old Model
--      -> ALLOWED (user answer), Send New (user answer: every system-Allowed piece), routed to
--      Technician (REPAIR) with reason Repair;
--    * the DEC-95 Allowed rules (Good Piece, Packaging Damaged) get fixed action Send New.
-- After a local reset run supabase/snippets/release_20261223_dec96_condition_sets.sql after the
-- DEC-95 snippet. No guard G-01...G-23 is weakened.
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- 1. Fixed action and routing on verdict rules
-- ---------------------------------------------------------------------------------------------
alter table public.verdict_rules
  add column fixed_action_code text,
  add column route_department_code text,
  add column route_sub_reason_code text,
  add constraint verdict_rules_fixed_action_allowed
    check (fixed_action_code is null or verdict = 'ALLOWED'),
  add constraint verdict_rules_route_reason_needs_department
    check (route_sub_reason_code is null or route_department_code is not null);
comment on column public.verdict_rules.fixed_action_code is
  'DEC-96: final action of the store Analysis for the pieces this rule Allowed (an allowed action of store_analysis.verdicts); null = the store chooses.';
comment on column public.verdict_rules.route_department_code is
  'DEC-96: department (DEPARTMENT code) the store must route this condition''s pieces to; null = the store chooses.';

-- The fixed values must name live configuration (checked on every write).
create or replace function rms_private.verdict_rules_values_check()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_allowed text[];
begin
  if new.fixed_action_code is not null then
    v_allowed := coalesce(
      array(select jsonb_array_elements_text(s.value -> 'allowed' -> 'actions')
              from public.system_settings s where s.key = 'store_analysis.verdicts'),
      array[]::text[]);
    if not (new.fixed_action_code = any (v_allowed))
       or not exists (select 1 from public.item_field_library l
                       where l.field_group = 'ACTION' and l.code = new.fixed_action_code) then
      raise exception 'DEC-96: % is not an Allowed final action (store_analysis.verdicts)', new.fixed_action_code
        using errcode = '23514';
    end if;
  end if;
  if new.route_department_code is not null
     and not exists (select 1 from public.item_field_library l
                      where l.field_group = 'DEPARTMENT' and l.code = new.route_department_code) then
    raise exception 'DEC-96: % is not a department', new.route_department_code using errcode = '23514';
  end if;
  if new.route_sub_reason_code is not null
     and not exists (select 1 from public.department_sub_reasons r
                      where r.department_code = new.route_department_code
                        and r.code = new.route_sub_reason_code) then
    raise exception 'DEC-96: % is not a reason of department %', new.route_sub_reason_code, new.route_department_code
      using errcode = '23514';
  end if;
  return new;
end
$$;
revoke all on function rms_private.verdict_rules_values_check() from public, anon, authenticated;
create trigger verdict_rules_values_check
  before insert or update on public.verdict_rules
  for each row execute function rms_private.verdict_rules_values_check();

-- Resolver with the fixed values (return type changes: drop + create).
drop function if exists rms_private.verdict_rule_for(uuid, uuid);
create function rms_private.verdict_rule_for(p_product_id uuid, p_condition_field_id uuid)
returns table (rule_id uuid, verdict text, scope_type text, fixed_action_code text,
               route_department_code text, route_sub_reason_code text)
language sql
stable
set search_path = ''
as $$
  select r.id, r.verdict, r.scope_type, r.fixed_action_code, r.route_department_code,
         r.route_sub_reason_code
    from public.products p
    join public.verdict_rules r
      on r.is_active and r.condition_field_id = p_condition_field_id
     and ((r.scope_type = 'PRODUCT' and r.product_id = p.id)
          or (r.scope_type = 'SUBCATEGORY' and r.subcategory_id = p.subcategory_id)
          or (r.scope_type = 'CATEGORY' and r.category_id = p.category_id))
   where p.id = p_product_id and p_condition_field_id is not null
   order by case r.scope_type when 'PRODUCT' then 1 when 'SUBCATEGORY' then 2 else 3 end
   limit 1
$$;
revoke all on function rms_private.verdict_rule_for(uuid, uuid) from public, anon, authenticated;
grant execute on function rms_private.verdict_rule_for(uuid, uuid) to rms_api;

-- Verdict lines keep the fixed action of their rule.
alter table public.gs_item_verdicts
  add column fixed_action_code text,
  add constraint gs_item_verdicts_fixed_action_rule
    check (fixed_action_code is null or rule_verdict = 'ALLOWED');

create or replace function rms_private.gs_item_verdicts_rule_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_product  uuid;
  v_rule     record;
begin
  select gi.product_id into v_product from public.gs_items gi where gi.id = new.gs_item_id;
  select * into v_rule from rms_private.verdict_rule_for(v_product, new.condition_field_id);
  if v_rule.rule_id is null or v_rule.verdict = 'RI_DECIDES' then
    new.verdict_rule_id := null;
    new.rule_verdict := null;
    new.fixed_action_code := null;
    return new;
  end if;
  if (v_rule.verdict = 'NOT_ALLOWED' and new.not_allowed_qty <> new.qty)
     or (v_rule.verdict = 'ALLOWED' and new.not_allowed_qty <> 0) then
    raise exception 'VERDICT_RULE_LOCKED: condition % of this item is % by a system rule (DEC-95)',
      coalesce(new.condition_label_snapshot, new.condition_code_snapshot), v_rule.verdict
      using errcode = '23514';
  end if;
  new.verdict_rule_id := v_rule.rule_id;
  new.rule_verdict := v_rule.verdict;
  new.fixed_action_code := case when v_rule.verdict = 'ALLOWED' then v_rule.fixed_action_code end;
  return new;
end
$$;

-- Fixed department: every store routing plan line of a ruled condition goes to its department.
create or replace function rms_private.department_routing_plan_lines_rule_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_rule  record;
  v_dept  text;
begin
  if new.source_bucket_field_id is null then
    return new;
  end if;
  select r.* into v_rule
    from public.gs_items gi,
         lateral rms_private.verdict_rule_for(gi.product_id, new.source_bucket_field_id) r
   where gi.id = new.gs_item_id;
  if v_rule.route_department_code is null then
    return new;
  end if;
  select l.code into v_dept from public.item_field_library l where l.id = new.department_field_id;
  if v_dept is distinct from v_rule.route_department_code then
    raise exception 'ROUTING_RULE_LOCKED: these pieces go to department % by a system rule (DEC-96), not %',
      v_rule.route_department_code, coalesce(v_dept, '-') using errcode = '23514';
  end if;
  return new;
end
$$;
revoke all on function rms_private.department_routing_plan_lines_rule_guard() from public, anon, authenticated;
create trigger department_routing_plan_lines_rule_guard
  before insert on public.department_routing_plan_lines
  for each row execute function rms_private.department_routing_plan_lines_rule_guard();

-- Fixed reason: a routing line of a ruled condition that names a reason names the rule's one
-- (whether a reason is required at all stays the DEC-92 rule: SUB_REASON_REQUIRED).
create or replace function rms_private.department_routing_lines_rule_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_rule  record;
begin
  if new.source_bucket_field_id is null or new.sub_reason_code is null then
    return new;
  end if;
  select r.* into v_rule
    from public.gs_items gi,
         lateral rms_private.verdict_rule_for(gi.product_id, new.source_bucket_field_id) r
   where gi.id = new.gs_item_id;
  if v_rule.route_sub_reason_code is not null
     and new.sub_reason_code <> v_rule.route_sub_reason_code then
    raise exception 'ROUTING_RULE_LOCKED: these pieces go with reason % by a system rule (DEC-96), not %',
      v_rule.route_sub_reason_code, new.sub_reason_code using errcode = '23514';
  end if;
  return new;
end
$$;
revoke all on function rms_private.department_routing_lines_rule_guard() from public, anon, authenticated;
create trigger department_routing_lines_rule_guard
  before insert on public.department_routing_lines
  for each row execute function rms_private.department_routing_lines_rule_guard();

-- Fixed final action: per item of the submitting store, at least min(fixed pieces, decided -
-- Not Allowed) pieces carry the fixed action (lenient like VERDICT_NOT_KEPT: pieces that went to
-- wastage / mercury or came back Non-Working may reduce it).
create or replace function rms_private.gs_store_analysis_action_rule_check()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_na_codes text[] := coalesce(
    array(select jsonb_array_elements_text(s.value -> 'not_allowed' -> 'actions')
            from public.system_settings s where s.key = 'store_analysis.verdicts'),
    array['NOT_ALLOWED']);
  r record;
begin
  for r in
    select gi.line_no, f.fixed_action_code, f.fixed_qty,
           coalesce((select sum(a.qty) from public.rm_item_actions a
                      where a.gs_item_id = gi.id and a.is_current and a.round_no = 1), 0)::int as decided,
           coalesce((select sum(a.qty) from public.rm_item_actions a
                      where a.gs_item_id = gi.id and a.is_current and a.round_no = 1
                        and a.action_code = any (v_na_codes)), 0)::int as na,
           coalesce((select sum(a.qty) from public.rm_item_actions a
                      where a.gs_item_id = gi.id and a.is_current and a.round_no = 1
                        and a.action_code = f.fixed_action_code), 0)::int as on_action
      from public.gs_items gi
      join lateral (select v.fixed_action_code, sum(v.allowed_qty)::int as fixed_qty
                      from public.gs_item_verdicts v
                     where v.gs_item_id = gi.id and v.fixed_action_code is not null
                     group by v.fixed_action_code) f on true
     where gi.gs_id = new.gs_id
       and exists (select 1 from public.transfer_slip_lines tl
                     join public.transfer_slips t on t.id = tl.slip_id
                    where tl.gs_item_id = gi.id and tl.is_relevant and t.status <> 'VOIDED'
                      and tl.belongs_store_id = new.store_id)
  loop
    if r.on_action < least(r.fixed_qty, greatest(r.decided - r.na, 0)) then
      raise exception 'ACTION_RULE_LOCKED: DEC-96: item #% - % pc(s) are % by a system rule; the analysis has % pc(s) on it',
        r.line_no, r.fixed_qty, r.fixed_action_code, r.on_action using errcode = '23514';
    end if;
  end loop;
  return null;
end
$$;
revoke all on function rms_private.gs_store_analysis_action_rule_check() from public, anon, authenticated;
create constraint trigger gs_store_analysis_action_rule_check
  after insert on public.gs_store_analyses
  deferrable initially deferred
  for each row execute function rms_private.gs_store_analysis_action_rule_check();

-- ---------------------------------------------------------------------------------------------
-- 2. Catalogue
-- ---------------------------------------------------------------------------------------------
create or replace function rms_private.apply_condition_set_dec96()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ref  constant text := 'DEC-96';
  r      record;
begin
  if not exists (select 1 from public.product_subcategories s
                   join public.product_categories c on c.id = s.category_id
                  where c.code = 'PPE' and s.code = 'FACE_MASKS')
     or not exists (select 1 from public.item_field_library
                     where field_group = 'CATEGORISATION' and code = 'COND_PACKAGING_DAMAGED') then
    return false;
  end if;

  create temporary table if not exists pg_temp.dec96_set (
    cat text, sub text, cond text, sort_order integer, verdict text, action text, dept text,
    reason text) on commit drop;
  truncate pg_temp.dec96_set;
  insert into pg_temp.dec96_set
  select x.cat, x.sub, c.cond, c.sort_order, c.verdict, c.action, c.dept, c.reason
    from (values ('INCONTINENCE_BEDCARE', 'ADULT_DIAPERS'),
                 ('INCONTINENCE_BEDCARE', 'UNDERPADS_BED_PADS')) x(cat, sub)
   cross join (values
      ('COND_PACKAGING_DAMAGED', 10, 'ALLOWED',     'SEND_NEW', null::text, null::text),
      ('COND_PRODUCT_DAMAGED',   20, 'NOT_ALLOWED', null,       null,       null),
      ('COND_SELLABLE_PACKAGED', 30, 'ALLOWED',     'SEND_NEW', null,       null)
   ) c(cond, sort_order, verdict, action, dept, reason)
  union all
  select 'PPE', 'FACE_MASKS', c.cond, c.sort_order, c.verdict, c.action, null, null
    from (values
      ('COND_SHORT_EXPIRY',      10, 'NOT_ALLOWED', null::text),
      ('COND_EXPIRED',           20, 'NOT_ALLOWED', null),
      ('COND_DAMAGED_DIRTY',     30, 'NOT_ALLOWED', null),
      ('COND_GOOD_PIECE',        40, 'ALLOWED',     'SEND_NEW'),
      ('COND_PACKAGING_DAMAGED', 50, 'ALLOWED',     'SEND_NEW')
   ) c(cond, sort_order, verdict, action)
  union all
  select x.cat, x.sub, c.cond, c.sort_order, 'ALLOWED', 'SEND_NEW', c.dept, c.reason
    from (values ('RESPIRATORY_CARE', 'COMPRESSOR_NEBULIZERS'),
                 ('RESPIRATORY_CARE', 'MESH_NEBULIZERS'),
                 ('RESPIRATORY_CARE', 'STEAM_INHALERS_VAPORISERS'),
                 ('BP_MONITORING', 'DIGITAL_BP_MONITORS')) x(cat, sub)
   cross join (values
      ('COND_CURRENT_MODEL', 10, 'SEND_TO_VENDOR', null::text),
      ('COND_OLD_MODEL',     20, 'REPAIR',         'REPAIR')
   ) c(cond, sort_order, dept, reason);

  -- New conditions (an existing row, e.g. relabelled by the Admin, is kept); suggested department
  -- = a hint like the nearest existing condition (the routing rule is what binds).
  insert into public.item_field_library
    (field_group, code, label, sort_order, is_active, is_wastage, returns_to_routing,
     requires_expiry_months, source_ref, default_department_id)
  select 'CATEGORISATION', c.code, c.label, c.sort_order, true, false, false, false, v_ref,
         (select l.default_department_id from public.item_field_library l
           where l.field_group = 'CATEGORISATION' and l.code = c.like_code)
    from (values
      ('COND_PRODUCT_DAMAGED',   'Product Damaged',         48, 'COND_DAMAGED'),
      ('COND_SELLABLE_PACKAGED', 'Sellable Packaged Goods', 49, 'COND_NEW_PCS_PACKED'),
      ('COND_CURRENT_MODEL',     'Current Model',           49, null)
    ) as c(code, label, sort_order, like_code)
  on conflict (field_group, code) do update set is_active = true;
  update public.item_field_library
     set default_department_id = (select d.id from public.item_field_library d
                                   where d.field_group = 'DEPARTMENT' and d.code = 'SEND_TO_VENDOR')
   where field_group = 'CATEGORISATION' and code = 'COND_CURRENT_MODEL'
     and default_department_id is null;

  -- Face Masks: only N-95 MASK stays ------------------------------------------------------------
  for r in
    select p.id from public.products p
      join public.product_subcategories s on s.id = p.subcategory_id
      join public.product_categories c on c.id = s.category_id
     where c.code = 'PPE' and s.code = 'FACE_MASKS'
       and p.name in ('2 PLY FACE MASK - TIE', '3 LAYER BREATHE DISPOSABLE MASK',
                      'N-95 AIR POLLUTION MASK', 'REUSABLE PROTECTION MASK')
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

  -- Conditions: exactly the set per sub-category (product-scope lists removed) -----------------
  delete from public.item_field_assignments a
   where a.field_group = 'CATEGORISATION'
     and (a.subcategory_id in (select s.id from public.product_subcategories s
                                 join public.product_categories c on c.id = s.category_id
                                where (c.code, s.code) in (select cat, sub from pg_temp.dec96_set))
          or a.product_id in (select p.id from public.products p
                                join public.product_subcategories s on s.id = p.subcategory_id
                                join public.product_categories c on c.id = s.category_id
                               where (c.code, s.code) in (select cat, sub from pg_temp.dec96_set)))
     and not exists (select 1 from pg_temp.dec96_set d
                       join public.product_subcategories s on s.code = d.sub
                       join public.product_categories c on c.id = s.category_id and c.code = d.cat
                       join public.item_field_library l
                         on l.field_group = 'CATEGORISATION' and l.code = d.cond
                      where a.scope_type = 'SUBCATEGORY' and a.subcategory_id = s.id
                        and l.id = a.field_id and a.is_included and a.sort_order = d.sort_order);
  insert into public.item_field_assignments
    (field_id, field_group, scope_type, subcategory_id, is_included, sort_order)
  select l.id, 'CATEGORISATION', 'SUBCATEGORY', s.id, true, d.sort_order
    from pg_temp.dec96_set d
    join public.product_categories c on c.code = d.cat
    join public.product_subcategories s on s.category_id = c.id and s.code = d.sub
    join public.item_field_library l on l.field_group = 'CATEGORISATION' and l.code = d.cond
  on conflict (scope_type, scope_id, field_id) do nothing;

  -- Rules (an existing rule, e.g. changed by the Admin, is kept) --------------------------------
  insert into public.verdict_rules
    (scope_type, subcategory_id, condition_field_id, verdict, fixed_action_code,
     route_department_code, route_sub_reason_code, source_ref)
  select 'SUBCATEGORY', s.id, l.id, d.verdict, d.action, d.dept,
         case when exists (select 1 from public.department_sub_reasons sr
                            where sr.department_code = d.dept and sr.code = d.reason)
              then d.reason end,
         v_ref
    from pg_temp.dec96_set d
    join public.product_categories c on c.code = d.cat
    join public.product_subcategories s on s.category_id = c.id and s.code = d.sub
    join public.item_field_library l on l.field_group = 'CATEGORISATION' and l.code = d.cond
  on conflict (scope_type, scope_id, condition_field_id) do nothing;

  -- DEC-95's own Allowed rules: system-Allowed pieces are Send New (user answer).
  update public.verdict_rules
     set fixed_action_code = 'SEND_NEW'
   where source_ref = 'DEC-95' and verdict = 'ALLOWED' and fixed_action_code is null;

  drop table pg_temp.dec96_set;
  return true;
end;
$$;
revoke all on function rms_private.apply_condition_set_dec96() from public, anon, authenticated;
comment on function rms_private.apply_condition_set_dec96() is
  'DEC-96: condition sets + verdict / routing / action rules for Diapers, Underpads, Face Masks (N-95 MASK only), Nebulizers, Steam Inhalers & Vaporisers, BP Monitors (idempotent; false = catalogue not loaded yet).';

select rms_private.apply_condition_set_dec96();
