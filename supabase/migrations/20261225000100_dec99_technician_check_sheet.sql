-- =============================================================================================
-- DEC-99 (user request + answers 2026-12-25): Technician check sheet for Digital Thermometers.
--
-- Goods an Intermediate Store routes to the Technician (department REPAIR, DEC-92 handshake):
-- 1. Counted receipt (user answer: counts MUST match): for the sub-categories of setting
--    technician.count_check_subcategories (Digital Clinical Thermometers) the Technician counts
--    every line (= category of pieces) before acknowledging; each count must equal the pieces
--    outstanding on the line (public.department_ack_counts, trigger ACK_COUNT_MISMATCH), and the
--    acknowledgement needs a count for every line (trigger ACK_COUNT_REQUIRED).
-- 2. Check sheet (public.technician_check_sheets + _fixes) for the lines whose sub-category +
--    condition are listed in setting technician.check_sheet_conditions (user answer: Digital,
--    Visually Ok (no packing) only for now; Admin can extend it):
--      a) On-Off check: functional_qty + non_functional_qty = qty (the line's outstanding pieces);
--      b) functional pieces, visual screen test: battery_not_required_qty + battery_changed_qty
--         (low display -> battery changed) = functional_qty;
--      c) non-functional pieces: pieces made working per fix (option set TECH_REPAIR_FIX:
--         Battery Cleaning, Battery Change, Sensor Wire, Tip; Admin-editable) + not_repaired_qty
--         = non_functional_qty (user answer: count per fix + could not be repaired);
--      sellable_qty = functional_qty + (non_functional_qty - not_repaired_qty).
-- 3. Automatic completion report (user answer): a line with a sheet is reported ONLY as the sheet
--    says - sellable -> head SELLABLE, not repaired -> head NOT_REPAIRED of setting
--    technician.check_sheet_heads (Repaired Packed Pieces / Not-Repaired (Spare Parts Can Be
--    Used)); a report needs a sheet for every such line (deferred trigger SHEET_REQUIRED /
--    SHEET_REPORT_MISMATCH). The store confirms the report as today (DEC-92).
-- Configuration only decides WHICH lines; the arithmetic and the report match are enforced here
-- and in the service. No guard G-01...G-23 is weakened.
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- 1. Configuration
-- ---------------------------------------------------------------------------------------------
insert into public.system_settings (key, value, category, description, source_ref)
values
  ('technician.count_check_subcategories', '["DIGITAL_CLINICAL_THERMOMETERS"]'::jsonb, 'department',
   'DEC-99: sub-category codes whose goods the Technician counts per line (count = pieces sent) before acknowledging.',
   'DEC-99'),
  ('technician.check_sheet_conditions',
   '{"DIGITAL_CLINICAL_THERMOMETERS": ["COND_VISUALLY_OK_NO_PACKING"]}'::jsonb, 'department',
   'DEC-99: {sub-category code: [condition codes]} whose Technician lines are worked with the check sheet (On-Off, screen / battery, repairs).',
   'DEC-99'),
  ('technician.check_sheet_heads',
   '{"SELLABLE": "RTN_REPAIRED_PACKED", "NOT_REPAIRED": "RTN_NOT_REPAIRED_SPARES"}'::jsonb, 'department',
   'DEC-99: return heads the check sheet reports: sellable pieces and pieces that could not be repaired.',
   'DEC-99')
on conflict (key) do nothing;

insert into public.option_sets (code, name, description, control_type, source_kind, source_ref)
values ('TECH_REPAIR_FIX', 'Technician Repair Fix',
        'DEC-99: what the Technician did to make a non-functional piece work (check sheet).',
        'dropdown', 'STATIC', 'DEC-99')
on conflict (code) do nothing;

insert into public.option_items (option_set_id, code, label, sort_order, source_ref)
select s.id, v.code, v.label, v.sort_order, 'DEC-99'
  from public.option_sets s
 cross join (values ('BATTERY_CLEANING', 'Battery Cleaning', 10),
                    ('BATTERY_CHANGE',   'Battery Change',   20),
                    ('SENSOR_WIRE',      'Sensor Wire',      30),
                    ('TIP',              'Tip',              40)) v(code, label, sort_order)
 where s.code = 'TECH_REPAIR_FIX'
   and not exists (select 1 from public.option_items i where i.option_set_id = s.id and i.code = v.code);

-- Does this Technician routing need a counted receipt?
create or replace function rms_private.tech_routing_needs_count(p_routing_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1
      from public.department_routings r
      join public.department_routing_lines ln on ln.routing_id = r.id
      join public.gs_items gi on gi.id = ln.gs_item_id
      join public.products p on p.id = gi.product_id
      join public.product_subcategories s on s.id = p.subcategory_id
     where r.id = p_routing_id
       and r.department_code = 'REPAIR' and r.handshake_role_code is not null
       and coalesce((select st.value from public.system_settings st
                      where st.key = 'technician.count_check_subcategories'), '[]'::jsonb) ? s.code)
$$;
revoke all on function rms_private.tech_routing_needs_count(uuid) from public, anon, authenticated;
grant execute on function rms_private.tech_routing_needs_count(uuid) to rms_api;

-- Is this Technician routing line worked with the check sheet?
create or replace function rms_private.tech_line_needs_sheet(p_routing_line_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1
      from public.department_routing_lines ln
      join public.department_routings r on r.id = ln.routing_id
      join public.gs_items gi on gi.id = ln.gs_item_id
      join public.products p on p.id = gi.product_id
      join public.product_subcategories s on s.id = p.subcategory_id
      join public.item_field_library l on l.id = ln.source_bucket_field_id
     where ln.id = p_routing_line_id
       and r.department_code = 'REPAIR' and r.handshake_role_code is not null
       and coalesce((select st.value from public.system_settings st
                      where st.key = 'technician.check_sheet_conditions') -> s.code, '[]'::jsonb) ? l.code)
$$;
revoke all on function rms_private.tech_line_needs_sheet(uuid) from public, anon, authenticated;
grant execute on function rms_private.tech_line_needs_sheet(uuid) to rms_api;

-- ---------------------------------------------------------------------------------------------
-- 2. Counted receipt
-- ---------------------------------------------------------------------------------------------
create table public.department_ack_counts (
  routing_line_id  uuid primary key references public.department_routing_lines (id) on delete restrict,
  routing_id       uuid not null references public.department_routings (id) on delete restrict,
  counted_qty      integer not null check (counted_qty >= 0),
  created_at       timestamptz not null default now(),
  created_by       uuid default rms_private.current_actor() references public.profiles (id) on delete restrict
);
comment on table public.department_ack_counts is
  'DEC-99: pieces the Technician counted per routing line before acknowledging (must equal the pieces outstanding).';
alter table public.department_ack_counts enable row level security;
revoke all on public.department_ack_counts from anon, authenticated;
grant select, insert on public.department_ack_counts to rms_api;
select rms_private.attach_standard_triggers('public.department_ack_counts');

create or replace function rms_private.department_ack_counts_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_line  record;
begin
  if tg_op <> 'INSERT' then
    raise exception 'DEC-99: an acknowledgement count is never changed or deleted' using errcode = '42501';
  end if;
  select ln.routing_id, ln.qty_sent - ln.qty_received as pending, r.dept_acknowledged_at
    into v_line
    from public.department_routing_lines ln
    join public.department_routings r on r.id = ln.routing_id
   where ln.id = new.routing_line_id;
  if v_line.routing_id is distinct from new.routing_id then
    raise exception 'DEC-99: routing line % is not on routing %', new.routing_line_id, new.routing_id
      using errcode = '23514';
  end if;
  if v_line.dept_acknowledged_at is not null then
    raise exception 'ALREADY_ACKNOWLEDGED: DEC-99: the goods are already acknowledged' using errcode = '23514';
  end if;
  if new.counted_qty <> v_line.pending then
    raise exception 'ACK_COUNT_MISMATCH: DEC-99: counted % pc(s), % pc(s) were sent; the store corrects it before you receive',
      new.counted_qty, v_line.pending using errcode = '23514';
  end if;
  return new;
end
$$;
revoke all on function rms_private.department_ack_counts_guard() from public, anon, authenticated;
create trigger department_ack_counts_guard
  before insert or update or delete on public.department_ack_counts
  for each row execute function rms_private.department_ack_counts_guard();

create or replace function rms_private.department_routings_ack_count_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.dept_acknowledged_at is null and new.dept_acknowledged_at is not null
     and rms_private.tech_routing_needs_count(new.id)
     and exists (select 1 from public.department_routing_lines ln
                  where ln.routing_id = new.id
                    and not exists (select 1 from public.department_ack_counts c
                                     where c.routing_line_id = ln.id)) then
    raise exception 'ACK_COUNT_REQUIRED: DEC-99: count every line of % before acknowledging it', new.routing_no
      using errcode = '23514';
  end if;
  return new;
end
$$;
revoke all on function rms_private.department_routings_ack_count_guard() from public, anon, authenticated;
create trigger department_routings_ack_count_guard
  before update of dept_acknowledged_at on public.department_routings
  for each row execute function rms_private.department_routings_ack_count_guard();

-- ---------------------------------------------------------------------------------------------
-- 3. Check sheet
-- ---------------------------------------------------------------------------------------------
create table public.technician_check_sheets (
  id                        uuid primary key default gen_random_uuid(),
  routing_line_id           uuid not null unique references public.department_routing_lines (id) on delete restrict,
  routing_id                uuid not null references public.department_routings (id) on delete restrict,
  qty                       integer not null check (qty > 0),
  functional_qty            integer not null check (functional_qty >= 0),
  non_functional_qty        integer not null check (non_functional_qty >= 0),
  battery_not_required_qty  integer not null check (battery_not_required_qty >= 0),
  battery_changed_qty       integer not null check (battery_changed_qty >= 0),
  not_repaired_qty          integer not null check (not_repaired_qty >= 0),
  sellable_qty              integer generated always as
                              (functional_qty + non_functional_qty - not_repaired_qty) stored,
  remarks                   text,
  created_at                timestamptz not null default now(),
  created_by                uuid default rms_private.current_actor() references public.profiles (id) on delete restrict,
  constraint technician_check_sheets_on_off check (functional_qty + non_functional_qty = qty),
  constraint technician_check_sheets_screen
    check (battery_not_required_qty + battery_changed_qty = functional_qty),
  constraint technician_check_sheets_not_repaired check (not_repaired_qty <= non_functional_qty)
);
comment on table public.technician_check_sheets is
  'DEC-99: Technician check sheet of a routing line: On-Off check, screen test / battery, repairs, sellable pieces.';
alter table public.technician_check_sheets enable row level security;
revoke all on public.technician_check_sheets from anon, authenticated;
grant select, insert, delete on public.technician_check_sheets to rms_api;
select rms_private.attach_standard_triggers('public.technician_check_sheets');

create table public.technician_check_sheet_fixes (
  id                  uuid primary key default gen_random_uuid(),
  sheet_id            uuid not null references public.technician_check_sheets (id) on delete cascade,
  fix_code            text not null,
  fix_label_snapshot  text not null,
  qty                 integer not null check (qty > 0),
  unique (sheet_id, fix_code)
);
comment on table public.technician_check_sheet_fixes is
  'DEC-99: non-functional pieces made working, per fix (option set TECH_REPAIR_FIX; label snapshot, G-18).';
alter table public.technician_check_sheet_fixes enable row level security;
revoke all on public.technician_check_sheet_fixes from anon, authenticated;
grant select, insert, delete on public.technician_check_sheet_fixes to rms_api;
select rms_private.attach_standard_triggers('public.technician_check_sheet_fixes');

create or replace function rms_private.technician_check_sheets_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_line  record;
  v_id    uuid := case when tg_op = 'DELETE' then old.routing_id else new.routing_id end;
begin
  if tg_op = 'UPDATE' then
    raise exception 'DEC-99: a check sheet is replaced, never edited' using errcode = '42501';
  end if;
  if exists (select 1 from public.department_completion_reports rep where rep.routing_id = v_id) then
    raise exception 'SHEET_LOCKED: DEC-99: the work of this routing is already reported' using errcode = '23514';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  select ln.routing_id, ln.qty_sent - ln.qty_received as pending, r.dept_acknowledged_at
    into v_line
    from public.department_routing_lines ln
    join public.department_routings r on r.id = ln.routing_id
   where ln.id = new.routing_line_id;
  if v_line.routing_id is distinct from new.routing_id then
    raise exception 'DEC-99: routing line % is not on routing %', new.routing_line_id, new.routing_id
      using errcode = '23514';
  end if;
  if not rms_private.tech_line_needs_sheet(new.routing_line_id) then
    raise exception 'SHEET_NOT_APPLICABLE: DEC-99: this line is not worked with the check sheet' using errcode = '23514';
  end if;
  if v_line.dept_acknowledged_at is null then
    raise exception 'DEPT_NOT_ACKNOWLEDGED: DEC-99: acknowledge the goods before the check sheet' using errcode = '23514';
  end if;
  if new.qty <> v_line.pending then
    raise exception 'SHEET_QTY_MISMATCH: DEC-99: the check sheet covers % pc(s), % pc(s) are on the line',
      new.qty, v_line.pending using errcode = '23514';
  end if;
  return new;
end
$$;
revoke all on function rms_private.technician_check_sheets_guard() from public, anon, authenticated;
create trigger technician_check_sheets_guard
  before insert or update or delete on public.technician_check_sheets
  for each row execute function rms_private.technician_check_sheets_guard();

create or replace function rms_private.technician_check_sheet_fixes_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    raise exception 'DEC-99: a check sheet is replaced, never edited' using errcode = '42501';
  end if;
  if not exists (select 1 from public.option_items i
                   join public.option_sets s on s.id = i.option_set_id
                  where s.code = 'TECH_REPAIR_FIX' and i.code = new.fix_code and i.is_active) then
    raise exception 'FIX_NOT_FOUND: DEC-99: % is not an active repair fix (TECH_REPAIR_FIX)', new.fix_code
      using errcode = '23514';
  end if;
  return new;
end
$$;
revoke all on function rms_private.technician_check_sheet_fixes_guard() from public, anon, authenticated;
create trigger technician_check_sheet_fixes_guard
  before insert or update on public.technician_check_sheet_fixes
  for each row execute function rms_private.technician_check_sheet_fixes_guard();

-- The fixes add up to the repaired pieces (checked at commit: the sheet and its fixes are written
-- in one transaction).
create or replace function rms_private.technician_check_sheet_total_check()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_sheet  record;
  v_fixed  integer;
  v_id     uuid;
begin
  -- (two statements: PL/pgSQL resolves every field of NEW in one expression)
  if tg_table_name = 'technician_check_sheets' then
    v_id := new.id;
  else
    v_id := new.sheet_id;
  end if;
  select * into v_sheet from public.technician_check_sheets where id = v_id;
  if not found then
    return null;
  end if;
  select coalesce(sum(f.qty), 0)::integer into v_fixed
    from public.technician_check_sheet_fixes f where f.sheet_id = v_sheet.id;
  if v_fixed <> v_sheet.non_functional_qty - v_sheet.not_repaired_qty then
    raise exception 'SHEET_FIX_TOTAL: DEC-99: % non-functional pc(s): % repaired by the fixes + % not repaired must add up',
      v_sheet.non_functional_qty, v_fixed, v_sheet.not_repaired_qty using errcode = '23514';
  end if;
  return null;
end
$$;
revoke all on function rms_private.technician_check_sheet_total_check() from public, anon, authenticated;
create constraint trigger technician_check_sheets_total_check
  after insert on public.technician_check_sheets
  deferrable initially deferred
  for each row execute function rms_private.technician_check_sheet_total_check();
create constraint trigger technician_check_sheet_fixes_total_check
  after insert on public.technician_check_sheet_fixes
  deferrable initially deferred
  for each row execute function rms_private.technician_check_sheet_total_check();

-- ---------------------------------------------------------------------------------------------
-- 4. The completion report of a sheet line is exactly the sheet
-- ---------------------------------------------------------------------------------------------
create or replace function rms_private.department_completion_sheet_check()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_heads  jsonb := coalesce((select s.value from public.system_settings s
                               where s.key = 'technician.check_sheet_heads'), '{}'::jsonb);
  r        record;
begin
  for r in
    select ln.id, ln.qty_sent, sh.id as sheet_id, sh.sellable_qty, sh.not_repaired_qty,
           coalesce((select sum(cl.quantity) from public.department_completion_lines cl
                       join public.department_outcome_heads h on h.id = cl.outcome_head_id
                      where cl.report_id = new.id and cl.routing_line_id = ln.id
                        and h.code = v_heads ->> 'SELLABLE'), 0)::integer as sellable_rep,
           coalesce((select sum(cl.quantity) from public.department_completion_lines cl
                       join public.department_outcome_heads h on h.id = cl.outcome_head_id
                      where cl.report_id = new.id and cl.routing_line_id = ln.id
                        and h.code = v_heads ->> 'NOT_REPAIRED'), 0)::integer as nr_rep,
           coalesce((select sum(cl.quantity) from public.department_completion_lines cl
                      where cl.report_id = new.id and cl.routing_line_id = ln.id), 0)::integer as all_rep
      from public.department_routing_lines ln
      left join public.technician_check_sheets sh on sh.routing_line_id = ln.id
     where ln.routing_id = new.routing_id
       and rms_private.tech_line_needs_sheet(ln.id)
       -- a line an earlier report already covered is not reported again (nothing outstanding)
       and not exists (select 1 from public.department_completion_lines cl
                         where cl.routing_line_id = ln.id and cl.report_id <> new.id)
  loop
    if r.sheet_id is null then
      raise exception 'SHEET_REQUIRED: DEC-99: fill the check sheet of every line before reporting'
        using errcode = '23514';
    end if;
    if r.sellable_rep <> r.sellable_qty or r.nr_rep <> r.not_repaired_qty
       or r.all_rep <> r.sellable_rep + r.nr_rep then
      raise exception 'SHEET_REPORT_MISMATCH: DEC-99: the report must be the check sheet (% sellable, % not repaired)',
        r.sellable_qty, r.not_repaired_qty using errcode = '23514';
    end if;
  end loop;
  return null;
end
$$;
revoke all on function rms_private.department_completion_sheet_check() from public, anon, authenticated;
create constraint trigger department_completion_sheet_check
  after insert on public.department_completion_reports
  deferrable initially deferred
  for each row execute function rms_private.department_completion_sheet_check();
