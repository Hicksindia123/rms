-- =============================================================================================
-- DEC-95 (user request + answers 2026-12-23): new condition set and automatic Allowed / Not
-- Allowed rules for 7 categories of the Category Default Decision Sheet
-- (docs/management/Category_Default_Decision_Sheet.pdf rows 1, 3, 4, 6, 10, 20, 22).
--
--   Sheet row                       -> live sub-category
--    1 Bandages                     -> BANDAGES (WOUND_CARE_DRESSINGS)
--    3 Gauze Swabs & Dressing Pads  -> GAUZE_SWABS_DRESSING_PADS (WOUND_CARE_DRESSINGS)
--    4 Cotton Swabs                 -> COTTON_SWABS (WOUND_CARE_DRESSINGS)
--    6 Skin Blades                  -> SKIN_PREP_BLADES (WOUND_CARE_DRESSINGS)
--   10 Antiseptic Solutions         -> ANTISEPTIC_SOLUTIONS (ANTISEPTICS_TOPICALS)
--   20 Pregnancy Test Kits          -> PREGNANCY_TEST_KITS (RAPID_DIAGNOSTIC_TESTS)
--   22 Blood Lancets                -> LANCETS (RAPID_DIAGNOSTIC_TESTS)
--
-- 1. Conditions (configuration, item_field_library CATEGORISATION): their old conditions are
--    removed and they get ONLY, in this order: Short Expiry (expiry date or time left), Expired,
--    Damaged/Dirty, Good Piece (Over 1 yr to expire), Packaging Damaged (piece is good).
--    New codes COND_DAMAGED_DIRTY, COND_GOOD_PIECE, COND_PACKAGING_DAMAGED; COND_SHORT_EXPIRY and
--    COND_EXPIRED are reused. Every other category keeps its conditions (user answer).
-- 2. Bandages keep only Flexi Crepe and CMS Cotton Crepe (= "HixCrepe", user answer); BANDAGE
--    (Other Brand), BANDAGE (REGULER), ELASTIC ADHESIVE BANDAGE and WASH PROOF BANDAGE leave the
--    catalogue (deleted when unused, deactivated when history references them).
-- 3. Short Expiry: gs_item_buckets.expiry_on (the expiry month, stored as its first day). When it
--    is given the DB computes expiry_months (months left from the business month, 0..120); the
--    Executive may instead give the time left (years / months -> expiry_months). 0 = expires in
--    the current month (the months check is widened from 1..120 to 0..120).
-- 4. public.verdict_rules (configuration, Admin Panel -> Verdict Rules): per category /
--    sub-category / product and condition, the verdict ALLOWED, NOT_ALLOWED or RI_DECIDES (an
--    exception that hands one product back to RI). The narrowest active rule wins.
--    rms_private.verdict_rule_for(product, condition) resolves it. A verdict line of a goods slip
--    (gs_item_verdicts, DEC-92) whose product + condition has a rule is decided by the system and
--    LOCKED (user answer): NOT_ALLOWED = every piece Not Allowed, ALLOWED = every piece Allowed;
--    trigger gs_item_verdicts_rule_guard refuses anything else (the backend fills these lines
--    itself and refuses a different value, 422 VERDICT_RULE_LOCKED) and stamps the rule on the
--    line. RI decides only lines without a rule. A rule change applies to verdicts finalised
--    after it; a finalised verdict never changes.
--    Seeded: the 7 sub-categories -> Short Expiry, Expired, Damaged/Dirty = NOT_ALLOWED; Good
--    Piece, Packaging Damaged = ALLOWED (new pieces are sent; a Credit Note is requested from
--    Management, DEC-92 P2b, unchanged).
-- rms_private.apply_condition_set_dec95() (idempotent; keeps Admin changes on a re-run) applies
-- 1, 2 and the seeded rules; false on a fresh reset before the catalogue snippets -> run
-- supabase/snippets/release_20261223_dec95_condition_set.sql after them.
-- No guard G-01...G-23 is weakened.
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- 3. Short Expiry: expiry date
-- ---------------------------------------------------------------------------------------------
alter table public.gs_item_buckets
  add column expiry_on date
    constraint gs_item_buckets_expiry_on_month_check
      check (expiry_on is null or extract(day from expiry_on) = 1);
alter table public.gs_item_buckets drop constraint gs_item_buckets_expiry_months_check;
alter table public.gs_item_buckets
  add constraint gs_item_buckets_expiry_months_check
    check (expiry_months is null or expiry_months between 0 and 120),
  add constraint gs_item_buckets_expiry_on_months_check
    check (expiry_on is null or expiry_months is not null);
comment on column public.gs_item_buckets.expiry_on is
  'DEC-95: expiry month of the pieces (first day of the month) when the Executive entered the expiry date; expiry_months is then computed from it.';
comment on column public.gs_item_buckets.expiry_months is
  'DEC-87 / DEC-95: months until the pieces of this bucket expire (0..120, 0 = this month); required exactly when the condition requires_expiry_months and qty > 0.';

-- Runs before gs_item_buckets_zz_expiry_months (triggers fire in name order).
create or replace function rms_private.gs_item_buckets_expiry_on()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today   date;
  v_months  integer;
begin
  if new.expiry_on is null then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.expiry_on is not distinct from old.expiry_on
     and new.expiry_months is not null then
    return new;
  end if;
  v_today := rms_private.business_today();
  v_months := (extract(year from new.expiry_on)::integer * 12 + extract(month from new.expiry_on)::integer)
            - (extract(year from v_today)::integer * 12 + extract(month from v_today)::integer);
  if v_months < 0 then
    raise exception 'EXPIRY_DATE_PAST: expiry % is before the current month; book the pieces as Expired (DEC-95)',
      to_char(new.expiry_on, 'MM/YYYY') using errcode = 'P0001';
  end if;
  if v_months > 120 then
    raise exception 'EXPIRY_DATE_TOO_FAR: expiry % is more than 120 months away (DEC-95)',
      to_char(new.expiry_on, 'MM/YYYY') using errcode = 'P0001';
  end if;
  new.expiry_months := v_months;
  return new;
end;
$$;
revoke all on function rms_private.gs_item_buckets_expiry_on() from public, anon, authenticated;
create trigger gs_item_buckets_zy_expiry_on
  before insert or update on public.gs_item_buckets
  for each row execute function rms_private.gs_item_buckets_expiry_on();

-- ---------------------------------------------------------------------------------------------
-- 4. Verdict rules
-- ---------------------------------------------------------------------------------------------
create table public.verdict_rules (
  id                   uuid primary key default gen_random_uuid(),
  scope_type           text not null check (scope_type in ('CATEGORY', 'SUBCATEGORY', 'PRODUCT')),
  category_id          uuid references public.product_categories (id) on delete restrict,
  subcategory_id       uuid references public.product_subcategories (id) on delete restrict,
  product_id           uuid references public.products (id) on delete restrict,
  scope_id             uuid generated always as (coalesce(product_id, subcategory_id, category_id)) stored,
  condition_field_id   uuid not null,
  condition_group      text not null default 'CATEGORISATION' check (condition_group = 'CATEGORISATION'),
  verdict              text not null check (verdict in ('ALLOWED', 'NOT_ALLOWED', 'RI_DECIDES')),
  is_active            boolean not null default true,
  note                 text check (note is null or length(note) <= 500),
  source_ref           text,
  created_at           timestamptz not null default now(),
  created_by           uuid default rms_private.current_actor() references public.profiles (id) on delete restrict,
  updated_at           timestamptz not null default now(),
  updated_by           uuid default rms_private.current_actor() references public.profiles (id) on delete restrict,
  constraint verdict_rules_condition_fkey
    foreign key (condition_field_id, condition_group)
    references public.item_field_library (id, field_group) on update restrict on delete restrict,
  constraint verdict_rules_scope_check check (
    (scope_type = 'CATEGORY'    and category_id is not null and subcategory_id is null and product_id is null)
 or (scope_type = 'SUBCATEGORY' and subcategory_id is not null and category_id is null and product_id is null)
 or (scope_type = 'PRODUCT'     and product_id is not null and category_id is null and subcategory_id is null)),
  constraint verdict_rules_scope_condition_key unique (scope_type, scope_id, condition_field_id)
);
create index verdict_rules_condition_idx on public.verdict_rules (condition_field_id);
create index verdict_rules_category_idx on public.verdict_rules (category_id) where category_id is not null;
create index verdict_rules_subcategory_idx on public.verdict_rules (subcategory_id) where subcategory_id is not null;
create index verdict_rules_product_idx on public.verdict_rules (product_id) where product_id is not null;
create index verdict_rules_created_by_idx on public.verdict_rules (created_by);
create index verdict_rules_updated_by_idx on public.verdict_rules (updated_by);
comment on table public.verdict_rules is
  'DEC-95: automatic Allowed / Not Allowed per category / sub-category / product and condition; the narrowest active rule wins and locks RI''s verdict line (RI_DECIDES = no automatic verdict).';

alter table public.verdict_rules enable row level security;
revoke all on public.verdict_rules from anon, authenticated;
grant select, insert, update on public.verdict_rules to rms_api;
select rms_private.attach_standard_triggers('public.verdict_rules');

-- The scope and condition of a rule never change (a new rule is added instead); only verdict,
-- active and note do. Rules are never deleted (history: gs_item_verdicts.verdict_rule_id).
create or replace function rms_private.verdict_rules_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'DEC-95: a verdict rule is never deleted; deactivate it' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' and (
       new.scope_type is distinct from old.scope_type
       or new.category_id is distinct from old.category_id
       or new.subcategory_id is distinct from old.subcategory_id
       or new.product_id is distinct from old.product_id
       or new.condition_field_id is distinct from old.condition_field_id) then
    raise exception 'DEC-95: the scope and condition of a verdict rule never change; add a new rule'
      using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' then
    new.updated_by := coalesce(rms_private.current_actor(), old.updated_by);
  end if;
  return new;
end
$$;
revoke all on function rms_private.verdict_rules_guard() from public, anon, authenticated;
create trigger verdict_rules_guard
  before update or delete on public.verdict_rules
  for each row execute function rms_private.verdict_rules_guard();

-- Narrowest active rule for a product + condition (PRODUCT > SUBCATEGORY > CATEGORY).
create or replace function rms_private.verdict_rule_for(p_product_id uuid, p_condition_field_id uuid)
returns table (rule_id uuid, verdict text, scope_type text)
language sql
stable
set search_path = ''
as $$
  select r.id, r.verdict, r.scope_type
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

-- The rule on each verdict line (snapshot, history).
alter table public.gs_item_verdicts
  add column verdict_rule_id uuid references public.verdict_rules (id) on delete restrict,
  add column rule_verdict text check (rule_verdict is null or rule_verdict in ('ALLOWED', 'NOT_ALLOWED')),
  add constraint gs_item_verdicts_rule_snapshot check ((verdict_rule_id is null) = (rule_verdict is null)),
  add constraint gs_item_verdicts_rule_split check (
    rule_verdict is null
    or (rule_verdict = 'NOT_ALLOWED' and not_allowed_qty = qty)
    or (rule_verdict = 'ALLOWED' and not_allowed_qty = 0));
create index gs_item_verdicts_rule_idx on public.gs_item_verdicts (verdict_rule_id) where verdict_rule_id is not null;
comment on column public.gs_item_verdicts.verdict_rule_id is
  'DEC-95: the verdict rule that decided this line (system verdict, locked for RI); null = decided by RI.';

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
  return new;
end
$$;
revoke all on function rms_private.gs_item_verdicts_rule_guard() from public, anon, authenticated;
-- After gs_item_verdicts_guard (name order), which checks who writes and the line itself.
create trigger gs_item_verdicts_rule_guard
  before insert on public.gs_item_verdicts
  for each row execute function rms_private.gs_item_verdicts_rule_guard();

-- ---------------------------------------------------------------------------------------------
-- 1 + 2 + seeded rules: the live catalogue
-- ---------------------------------------------------------------------------------------------
create or replace function rms_private.apply_condition_set_dec95()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ref  constant text := 'DEC-95';
  r      record;
begin
  if not exists (select 1 from public.product_subcategories s
                   join public.product_categories c on c.id = s.category_id
                  where c.code = 'WOUND_CARE_DRESSINGS' and s.code = 'BANDAGES')
     or not exists (select 1 from public.item_field_library
                     where field_group = 'CATEGORISATION' and code = 'COND_SHORT_EXPIRY') then
    return false;
  end if;

  create temporary table if not exists pg_temp.dec95_sub (cat text, code text) on commit drop;
  create temporary table if not exists pg_temp.dec95_cond (code text, sort_order integer, verdict text) on commit drop;
  truncate pg_temp.dec95_sub, pg_temp.dec95_cond;
  insert into pg_temp.dec95_sub values
    ('WOUND_CARE_DRESSINGS', 'BANDAGES'),
    ('WOUND_CARE_DRESSINGS', 'GAUZE_SWABS_DRESSING_PADS'),
    ('WOUND_CARE_DRESSINGS', 'COTTON_SWABS'),
    ('WOUND_CARE_DRESSINGS', 'SKIN_PREP_BLADES'),
    ('ANTISEPTICS_TOPICALS', 'ANTISEPTIC_SOLUTIONS'),
    ('RAPID_DIAGNOSTIC_TESTS', 'PREGNANCY_TEST_KITS'),
    ('RAPID_DIAGNOSTIC_TESTS', 'LANCETS');
  insert into pg_temp.dec95_cond values
    ('COND_SHORT_EXPIRY',      10, 'NOT_ALLOWED'),
    ('COND_EXPIRED',           20, 'NOT_ALLOWED'),
    ('COND_DAMAGED_DIRTY',     30, 'NOT_ALLOWED'),
    ('COND_GOOD_PIECE',        40, 'ALLOWED'),
    ('COND_PACKAGING_DAMAGED', 50, 'ALLOWED');

  -- New conditions; the suggested department follows the nearest existing condition (a hint for
  -- the store's routing, never a lock). An existing row (Admin relabel) is kept.
  insert into public.item_field_library
    (field_group, code, label, sort_order, is_active, is_wastage, returns_to_routing,
     requires_expiry_months, source_ref, default_department_id)
  select 'CATEGORISATION', c.code, c.label, c.sort_order, true, false, false, false, v_ref,
         (select l.default_department_id from public.item_field_library l
           where l.field_group = 'CATEGORISATION' and l.code = c.like_code)
    from (values
      ('COND_DAMAGED_DIRTY',     'Damaged/Dirty',                     45, 'COND_DAMAGED'),
      ('COND_GOOD_PIECE',        'Good Piece (Over 1 yr to expire)',  46, 'COND_NEW_PCS_PACKED'),
      ('COND_PACKAGING_DAMAGED', 'Packaging Damaged (piece is good)', 47, 'COND_NEW_PCS_PACKED')
    ) as c(code, label, sort_order, like_code)
  on conflict (field_group, code) do update set is_active = true;

  -- Bandages: only Flexi Crepe and CMS Cotton Crepe stay ----------------------------------------
  for r in
    select p.id, p.is_active from public.products p
      join public.product_subcategories s on s.id = p.subcategory_id
      join public.product_categories c on c.id = s.category_id
     where c.code = 'WOUND_CARE_DRESSINGS' and s.code = 'BANDAGES'
       and p.name in ('BANDAGE (Other Brand)', 'BANDAGE (REGULER)', 'ELASTIC ADHESIVE BANDAGE',
                      'WASH PROOF BANDAGE')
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

  -- Conditions of the 7 sub-categories: exactly the five (sub-category scope; product-scope
  -- condition lists of their products are removed so the sub-category list applies) ------------
  delete from public.item_field_assignments a
   where a.field_group = 'CATEGORISATION'
     and (a.subcategory_id in (select s.id from public.product_subcategories s
                                 join public.product_categories c on c.id = s.category_id
                                where (c.code, s.code) in (select cat, code from pg_temp.dec95_sub))
          or a.product_id in (select p.id from public.products p
                                join public.product_subcategories s on s.id = p.subcategory_id
                                join public.product_categories c on c.id = s.category_id
                               where (c.code, s.code) in (select cat, code from pg_temp.dec95_sub)))
     and not exists (select 1 from pg_temp.dec95_cond d
                       join public.item_field_library l
                         on l.field_group = 'CATEGORISATION' and l.code = d.code
                      where a.scope_type = 'SUBCATEGORY' and l.id = a.field_id
                        and a.is_included and a.sort_order = d.sort_order);
  insert into public.item_field_assignments
    (field_id, field_group, scope_type, subcategory_id, is_included, sort_order)
  select l.id, 'CATEGORISATION', 'SUBCATEGORY', s.id, true, d.sort_order
    from pg_temp.dec95_sub x
    join public.product_categories c on c.code = x.cat
    join public.product_subcategories s on s.category_id = c.id and s.code = x.code
    cross join pg_temp.dec95_cond d
    join public.item_field_library l on l.field_group = 'CATEGORISATION' and l.code = d.code
  on conflict (scope_type, scope_id, field_id) do nothing;

  -- Seeded verdict rules (an existing rule, e.g. changed by the Admin, is kept) -----------------
  insert into public.verdict_rules (scope_type, subcategory_id, condition_field_id, verdict, source_ref)
  select 'SUBCATEGORY', s.id, l.id, d.verdict, v_ref
    from pg_temp.dec95_sub x
    join public.product_categories c on c.code = x.cat
    join public.product_subcategories s on s.category_id = c.id and s.code = x.code
    cross join pg_temp.dec95_cond d
    join public.item_field_library l on l.field_group = 'CATEGORISATION' and l.code = d.code
  on conflict (scope_type, scope_id, condition_field_id) do nothing;

  drop table pg_temp.dec95_sub, pg_temp.dec95_cond;
  return true;
end;
$$;
revoke all on function rms_private.apply_condition_set_dec95() from public, anon, authenticated;
comment on function rms_private.apply_condition_set_dec95() is
  'DEC-95: 5-condition set + seeded verdict rules for 7 Decision Sheet categories, Bandages trimmed to Flexi / Cotton Crepe (idempotent; false = catalogue not loaded yet).';

select rms_private.apply_condition_set_dec95();
