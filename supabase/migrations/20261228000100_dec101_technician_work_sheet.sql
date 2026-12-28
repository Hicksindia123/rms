-- =============================================================================================
-- DEC-101 (management change request, 2026-12-28): Technician work sheet for Digital Thermometers
-- (Visually Ok) - Inspection -> Repair -> Cleaning & Packaging, every step counted.
--
-- 1. Routing: Visually Ok (no packing) Digital Clinical Thermometers are routed to the Technician
--    by default: the DEC-98 verdict rule gets the fixed department REPAIR + reason INSPECTION
--    (DEC-96 mechanism: the store cannot route them elsewhere, it only reviews and issues them).
--    rms_private.apply_technician_routing_dec101() (also run by the release snippet after the
--    catalogue snippets) keeps an Admin's own routing on the rule.
-- 2. Work sheet (public.technician_work_sheets + children) REPLACES the DEC-99 check sheet for
--    new work (DEC-99 sheets already filled are still reported as they are):
--    a) Inspection (always the first step; nobody chooses inspection / repair): On/Off or Battery
--       Test, pieces per result (option set TECH_INSPECTION_RESULT: OK, Not Working, On with
--       Error, Low Battery); the results add up to the pieces on the line.
--    b) Repair of every result other than OK, step by step: the repair steps of a result are
--       configuration (setting technician.work_sheet -> repair_steps: Not Working = Battery Clean,
--       Battery Replace, Sensor Wire Check, Tip Check; On with Error = Sensor Wire Check; Low
--       Battery = Battery Clean, Battery Replace; option set TECH_REPAIR_FIX). Pieces made working
--       per step; what no step made work is Non-Repairable.
--       working pieces = OK + repaired (decided by the system).
--    c) Cleaning & Packaging of every working piece: pieces per cleaning method (option set
--       TECH_CLEANING_METHOD: Water / Soap, Chemical) = working pieces; packed pieces = working.
-- 3. The completion report of a work-sheet line is generated from it: packed -> head SELLABLE,
--    Non-Repairable -> head NOT_REPAIRED of setting technician.check_sheet_heads (Repaired Packed
--    Pieces / Not-Repaired (Spare Parts Can Be Used) = Not Repaired ledger, pending dismantling).
-- Configuration decides WHICH lines, results, steps and methods; the arithmetic, the step order
-- of the stages and the report match are enforced here and in the service. No guard
-- G-01...G-23 is weakened.
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- 1. Configuration
-- ---------------------------------------------------------------------------------------------
insert into public.option_sets (code, name, description, control_type, source_kind, source_ref)
values
  ('TECH_INSPECTION_RESULT', 'Technician Inspection Result',
   'DEC-101: result of the On/Off or Battery Test of a piece (Technician work sheet).',
   'dropdown', 'STATIC', 'DEC-101'),
  ('TECH_CLEANING_METHOD', 'Technician Cleaning Method',
   'DEC-101: how a working piece was cleaned before packaging (Technician work sheet).',
   'dropdown', 'STATIC', 'DEC-101')
on conflict (code) do nothing;

insert into public.option_items (option_set_id, code, label, sort_order, source_ref)
select s.id, v.code, v.label, v.sort_order, 'DEC-101'
  from public.option_sets s
  join (values ('TECH_INSPECTION_RESULT', 'OK',            'OK',            10),
               ('TECH_INSPECTION_RESULT', 'NOT_WORKING',   'Not Working',   20),
               ('TECH_INSPECTION_RESULT', 'ON_WITH_ERROR', 'On with Error', 30),
               ('TECH_INSPECTION_RESULT', 'LOW_BATTERY',   'Low Battery',   40),
               ('TECH_CLEANING_METHOD',   'WATER_SOAP',    'Water / Soap',  10),
               ('TECH_CLEANING_METHOD',   'CHEMICAL',      'Chemical',      20))
       v(set_code, code, label, sort_order) on v.set_code = s.code
 where not exists (select 1 from public.option_items i where i.option_set_id = s.id and i.code = v.code);

-- The DEC-99 fixes are the repair steps (codes kept: G-18); the management wording, unless the
-- Admin already relabelled them.
update public.option_items i
   set label = v.label
  from public.option_sets s,
       (values ('BATTERY_CLEANING', 'Battery Cleaning', 'Battery Clean'),
               ('BATTERY_CHANGE',   'Battery Change',   'Battery Replace'),
               ('SENSOR_WIRE',      'Sensor Wire',      'Sensor Wire Check'),
               ('TIP',              'Tip',              'Tip Check')) v(code, old_label, label)
 where s.code = 'TECH_REPAIR_FIX' and i.option_set_id = s.id
   and i.code = v.code and i.label = v.old_label;

insert into public.system_settings (key, value, category, description, source_ref)
values
  ('technician.work_sheet',
   '{"ok_result": "OK",
     "repair_steps": {"NOT_WORKING":   ["BATTERY_CLEANING", "BATTERY_CHANGE", "SENSOR_WIRE", "TIP"],
                      "ON_WITH_ERROR": ["SENSOR_WIRE"],
                      "LOW_BATTERY":   ["BATTERY_CLEANING", "BATTERY_CHANGE"]}}'::jsonb,
   'department',
   'DEC-101: Technician work sheet. ok_result = the TECH_INSPECTION_RESULT code of a working piece (no repair); repair_steps = {result code: [TECH_REPAIR_FIX codes, in the order they are tried]}; a result without steps goes straight to Non-Repairable.',
   'DEC-101')
on conflict (key) do nothing;

-- Repair steps of an inspection result (configuration, in order).
create or replace function rms_private.tech_repair_steps(p_result_code text)
returns text[]
language sql
stable
set search_path = ''
as $$
  select coalesce(array(select jsonb_array_elements_text(s.value -> 'repair_steps' -> p_result_code)
                          from public.system_settings s where s.key = 'technician.work_sheet'),
                  array[]::text[])
$$;
revoke all on function rms_private.tech_repair_steps(text) from public, anon, authenticated;
grant execute on function rms_private.tech_repair_steps(text) to rms_api;

create or replace function rms_private.tech_ok_result()
returns text
language sql
stable
set search_path = ''
as $$
  select coalesce((select s.value ->> 'ok_result' from public.system_settings s
                    where s.key = 'technician.work_sheet'), 'OK')
$$;
revoke all on function rms_private.tech_ok_result() from public, anon, authenticated;
grant execute on function rms_private.tech_ok_result() to rms_api;

-- ---------------------------------------------------------------------------------------------
-- 2. Work sheet tables (a save replaces the sheet of the line as a whole: never edited)
-- ---------------------------------------------------------------------------------------------
create table public.technician_work_sheets (
  id                   uuid primary key default gen_random_uuid(),
  routing_line_id      uuid not null unique references public.department_routing_lines (id) on delete restrict,
  routing_id           uuid not null references public.department_routings (id) on delete restrict,
  qty                  integer not null check (qty > 0),
  -- a) Inspection
  ok_qty               integer not null check (ok_qty >= 0),
  fault_qty            integer not null check (fault_qty >= 0),
  inspected_at         timestamptz not null,
  inspected_by         uuid not null references public.profiles (id) on delete restrict,
  -- b) Repair (null until the repair step is done)
  repaired_qty         integer check (repaired_qty >= 0),
  non_repairable_qty   integer check (non_repairable_qty >= 0),
  repair_done_at       timestamptz,
  repair_done_by       uuid references public.profiles (id) on delete restrict,
  working_qty          integer generated always as (ok_qty + repaired_qty) stored,
  -- c) Cleaning & Packaging (null until packed)
  packed_qty           integer check (packed_qty >= 0),
  packed_at            timestamptz,
  packed_by            uuid references public.profiles (id) on delete restrict,
  remarks              text check (remarks is null or length(remarks) <= 500),
  created_at           timestamptz not null default now(),
  created_by           uuid default rms_private.current_actor() references public.profiles (id) on delete restrict,
  constraint technician_work_sheets_inspection check (ok_qty + fault_qty = qty),
  constraint technician_work_sheets_repair check (
    (repaired_qty is null and non_repairable_qty is null and repair_done_at is null and repair_done_by is null)
    or (repaired_qty is not null and non_repairable_qty is not null and repair_done_at is not null
        and repair_done_by is not null and repaired_qty + non_repairable_qty = fault_qty)),
  constraint technician_work_sheets_packing check (
    (packed_qty is null and packed_at is null and packed_by is null)
    or (packed_qty is not null and packed_at is not null and packed_by is not null
        and repaired_qty is not null and packed_qty = ok_qty + repaired_qty))
);
comment on table public.technician_work_sheets is
  'DEC-101: Technician work sheet of a routing line: Inspection (On/Off or Battery Test) -> Repair (steps per result) -> Cleaning & Packaging; working pieces = OK + repaired.';
alter table public.technician_work_sheets enable row level security;
revoke all on public.technician_work_sheets from anon, authenticated;
grant select, insert, delete on public.technician_work_sheets to rms_api;
select rms_private.attach_standard_triggers('public.technician_work_sheets');

create table public.technician_work_sheet_results (
  id                    uuid primary key default gen_random_uuid(),
  sheet_id              uuid not null references public.technician_work_sheets (id) on delete cascade,
  result_code           text not null,
  result_label_snapshot text not null,
  qty                   integer not null check (qty > 0),
  unique (sheet_id, result_code)
);
comment on table public.technician_work_sheet_results is
  'DEC-101: pieces per inspection result (option set TECH_INSPECTION_RESULT; label snapshot, G-18).';

create table public.technician_work_sheet_repairs (
  id                    uuid primary key default gen_random_uuid(),
  sheet_id              uuid not null references public.technician_work_sheets (id) on delete cascade,
  result_code           text not null,
  step_code             text not null,
  step_label_snapshot   text not null,
  qty                   integer not null check (qty > 0),
  unique (sheet_id, result_code, step_code)
);
comment on table public.technician_work_sheet_repairs is
  'DEC-101: pieces of an inspection result made working by a repair step (option set TECH_REPAIR_FIX; steps per result = setting technician.work_sheet).';

create table public.technician_work_sheet_cleaning (
  id                    uuid primary key default gen_random_uuid(),
  sheet_id              uuid not null references public.technician_work_sheets (id) on delete cascade,
  method_code           text not null,
  method_label_snapshot text not null,
  qty                   integer not null check (qty > 0),
  unique (sheet_id, method_code)
);
comment on table public.technician_work_sheet_cleaning is
  'DEC-101: working pieces per cleaning method before packaging (option set TECH_CLEANING_METHOD).';

do $$
declare t text;
begin
  foreach t in array array['technician_work_sheet_results', 'technician_work_sheet_repairs',
                           'technician_work_sheet_cleaning'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select, insert, delete on public.%I to rms_api', t);
    perform rms_private.attach_standard_triggers('public.' || t);
  end loop;
end
$$;

-- Header guard: the line is a work-sheet line, acknowledged, not reported; qty = pieces outstanding.
create or replace function rms_private.technician_work_sheets_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_line  record;
  v_id    uuid := case when tg_op = 'DELETE' then old.routing_id else new.routing_id end;
begin
  if tg_op = 'UPDATE' then
    raise exception 'WORKSHEET_LOCKED: DEC-101: a work sheet is replaced, never edited' using errcode = '42501';
  end if;
  if exists (select 1 from public.department_completion_reports rep where rep.routing_id = v_id) then
    raise exception 'WORKSHEET_LOCKED: DEC-101: the work of this routing is already reported' using errcode = '23514';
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
    raise exception 'WORKSHEET_LINE: DEC-101: routing line % is not on routing %', new.routing_line_id, new.routing_id
      using errcode = '23514';
  end if;
  if not rms_private.tech_line_needs_sheet(new.routing_line_id) then
    raise exception 'WORKSHEET_NOT_APPLICABLE: DEC-101: this line is not worked with the work sheet' using errcode = '23514';
  end if;
  if v_line.dept_acknowledged_at is null then
    raise exception 'WORKSHEET_NOT_ACKNOWLEDGED: DEC-101: acknowledge the goods before the work sheet' using errcode = '23514';
  end if;
  if new.qty <> v_line.pending then
    raise exception 'WORKSHEET_QTY_MISMATCH: DEC-101: the work sheet covers % pc(s), % pc(s) are on the line',
      new.qty, v_line.pending using errcode = '23514';
  end if;
  return new;
end
$$;
revoke all on function rms_private.technician_work_sheets_guard() from public, anon, authenticated;
create trigger technician_work_sheets_guard
  before insert or update or delete on public.technician_work_sheets
  for each row execute function rms_private.technician_work_sheets_guard();

-- Child rows: active option codes; a repair step belongs to its result (configuration) and the
-- result is not OK; children follow their stage.
create or replace function rms_private.technician_work_sheet_children_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_sheet  record;
  v_set    text;
  v_code   text;
begin
  if tg_op = 'UPDATE' then
    raise exception 'WORKSHEET_LOCKED: DEC-101: a work sheet is replaced, never edited' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then
    return old;  -- only by the cascade of a replaced sheet (header guard checks the report)
  end if;
  select * into v_sheet from public.technician_work_sheets where id = new.sheet_id;
  -- (one assignment per branch: PL/pgSQL resolves every field of NEW in one expression)
  if tg_table_name = 'technician_work_sheet_results' then
    v_set := 'TECH_INSPECTION_RESULT';
    v_code := new.result_code;
  elsif tg_table_name = 'technician_work_sheet_repairs' then
    v_set := 'TECH_REPAIR_FIX';
    v_code := new.step_code;
  else
    v_set := 'TECH_CLEANING_METHOD';
    v_code := new.method_code;
  end if;
  if not exists (select 1 from public.option_items i
                   join public.option_sets s on s.id = i.option_set_id
                  where s.code = v_set and i.code = v_code and i.is_active) then
    raise exception 'WORKSHEET_CODE_NOT_FOUND: DEC-101: % is not an active option of %', v_code, v_set
      using errcode = '23514';
  end if;
  if tg_table_name = 'technician_work_sheet_repairs' then
    if v_sheet.repair_done_at is null then
      raise exception 'WORKSHEET_STAGE: DEC-101: repairs are recorded with the repair step' using errcode = '23514';
    end if;
    if new.result_code = rms_private.tech_ok_result() then
      raise exception 'WORKSHEET_REPAIR_STEP: DEC-101: OK pieces are not repaired' using errcode = '23514';
    end if;
    if not (new.step_code = any (rms_private.tech_repair_steps(new.result_code))) then
      raise exception 'WORKSHEET_REPAIR_STEP: DEC-101: % is not a repair step of % (setting technician.work_sheet)',
        new.step_code, new.result_code using errcode = '23514';
    end if;
  elsif tg_table_name = 'technician_work_sheet_cleaning' then
    if v_sheet.packed_at is null then
      raise exception 'WORKSHEET_STAGE: DEC-101: cleaning is recorded with the packaging' using errcode = '23514';
    end if;
  end if;
  return new;
end
$$;
revoke all on function rms_private.technician_work_sheet_children_guard() from public, anon, authenticated;
do $$
declare t text;
begin
  foreach t in array array['technician_work_sheet_results', 'technician_work_sheet_repairs',
                           'technician_work_sheet_cleaning'] loop
    execute format('create trigger %I before insert or update or delete on public.%I
                    for each row execute function rms_private.technician_work_sheet_children_guard()',
                   t || '_guard', t);
  end loop;
end
$$;

-- Totals, checked at commit (the sheet and its rows are written in one transaction).
create or replace function rms_private.technician_work_sheet_total_check()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_id     uuid;
  v_sheet  record;
  v_ok     text := rms_private.tech_ok_result();
  v_total  integer;
  v_okq    integer;
  r        record;
begin
  if tg_table_name = 'technician_work_sheets' then
    v_id := new.id;
  else
    v_id := new.sheet_id;
  end if;
  select * into v_sheet from public.technician_work_sheets where id = v_id;
  if not found then
    return null;  -- replaced in the same transaction
  end if;
  select coalesce(sum(x.qty), 0)::integer,
         coalesce(sum(x.qty) filter (where x.result_code = v_ok), 0)::integer
    into v_total, v_okq
    from public.technician_work_sheet_results x where x.sheet_id = v_id;
  if v_total <> v_sheet.qty or v_okq <> v_sheet.ok_qty then
    raise exception 'WORKSHEET_INSPECTION_TOTAL: DEC-101: inspection results % pc(s) (% OK) must be the % pc(s) of the line (% OK)',
      v_total, v_okq, v_sheet.qty, v_sheet.ok_qty using errcode = '23514';
  end if;
  -- every repaired count stays within its result
  for r in
    select rp.result_code, sum(rp.qty)::integer as fixed,
           coalesce((select x.qty from public.technician_work_sheet_results x
                      where x.sheet_id = v_id and x.result_code = rp.result_code), 0) as found
      from public.technician_work_sheet_repairs rp
     where rp.sheet_id = v_id
     group by rp.result_code
  loop
    if r.fixed > r.found then
      raise exception 'WORKSHEET_REPAIR_TOTAL: DEC-101: % pc(s) repaired of % but only % pc(s) had it',
        r.fixed, r.result_code, r.found using errcode = '23514';
    end if;
  end loop;
  select coalesce(sum(rp.qty), 0)::integer into v_total
    from public.technician_work_sheet_repairs rp where rp.sheet_id = v_id;
  if v_total <> coalesce(v_sheet.repaired_qty, 0) then
    raise exception 'WORKSHEET_REPAIR_TOTAL: DEC-101: the repair steps made % pc(s) work, the sheet says %',
      v_total, coalesce(v_sheet.repaired_qty, 0) using errcode = '23514';
  end if;
  select coalesce(sum(c.qty), 0)::integer into v_total
    from public.technician_work_sheet_cleaning c where c.sheet_id = v_id;
  if v_total <> coalesce(v_sheet.packed_qty, 0) then
    raise exception 'WORKSHEET_CLEANING_TOTAL: DEC-101: % pc(s) cleaned, % pc(s) packed: every working piece is cleaned',
      v_total, coalesce(v_sheet.packed_qty, 0) using errcode = '23514';
  end if;
  return null;
end
$$;
revoke all on function rms_private.technician_work_sheet_total_check() from public, anon, authenticated;
do $$
declare t text;
begin
  foreach t in array array['technician_work_sheets', 'technician_work_sheet_results',
                           'technician_work_sheet_repairs', 'technician_work_sheet_cleaning'] loop
    execute format('create constraint trigger %I after insert on public.%I
                    deferrable initially deferred
                    for each row execute function rms_private.technician_work_sheet_total_check()',
                   t || '_total_check', t);
  end loop;
end
$$;

-- ---------------------------------------------------------------------------------------------
-- 3. DEC-99 sheets: no new ones (the work sheet replaces them); filled ones are still reported
-- ---------------------------------------------------------------------------------------------
create or replace function rms_private.technician_check_sheets_retired()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'WORKSHEET_REPLACES_CHECK_SHEET: DEC-101: the check sheet is replaced by the work sheet (Inspection, Repair, Cleaning & Packaging)'
    using errcode = '23514';
end
$$;
revoke all on function rms_private.technician_check_sheets_retired() from public, anon, authenticated;
create trigger technician_check_sheets_retired
  before insert on public.technician_check_sheets
  for each row execute function rms_private.technician_check_sheets_retired();

-- The completion report of a sheet line is exactly its work sheet (packed / Non-Repairable), or
-- (legacy) its DEC-99 check sheet when no work sheet was started.
create or replace function rms_private.department_completion_sheet_check()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_heads  jsonb := coalesce((select s.value from public.system_settings s
                               where s.key = 'technician.check_sheet_heads'), '{}'::jsonb);
  r        record;
  v_sell   integer;
  v_nr     integer;
begin
  for r in
    select ln.id,
           ws.id as ws_id, ws.packed_qty, ws.non_repairable_qty,
           sh.id as sheet_id, sh.sellable_qty, sh.not_repaired_qty,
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
      left join public.technician_work_sheets ws on ws.routing_line_id = ln.id
      left join public.technician_check_sheets sh on sh.routing_line_id = ln.id
     where ln.routing_id = new.routing_id
       and rms_private.tech_line_needs_sheet(ln.id)
       -- a line an earlier report already covered is not reported again (nothing outstanding)
       and not exists (select 1 from public.department_completion_lines cl
                         where cl.routing_line_id = ln.id and cl.report_id <> new.id)
  loop
    if r.ws_id is not null then
      if r.packed_qty is null then
        raise exception 'WORKSHEET_INCOMPLETE: DEC-101: finish the work sheet (inspection, repair, cleaning & packaging) of every line before reporting'
          using errcode = '23514';
      end if;
      v_sell := r.packed_qty;
      v_nr := r.non_repairable_qty;
    elsif r.sheet_id is not null then
      v_sell := r.sellable_qty;
      v_nr := r.not_repaired_qty;
    else
      raise exception 'WORKSHEET_INCOMPLETE: DEC-101: fill the work sheet of every line before reporting'
        using errcode = '23514';
    end if;
    if r.sellable_rep <> v_sell or r.nr_rep <> v_nr or r.all_rep <> r.sellable_rep + r.nr_rep then
      raise exception 'WORKSHEET_REPORT_MISMATCH: DEC-101: the report must be the work sheet (% packed, % non-repairable)',
        v_sell, v_nr using errcode = '23514';
    end if;
  end loop;
  return null;
end
$$;
revoke all on function rms_private.department_completion_sheet_check() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. Visually Ok Digital Thermometers -> Technician (fixed routing on the DEC-98 rule)
-- ---------------------------------------------------------------------------------------------
create or replace function rms_private.apply_technician_routing_dec101()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_n  integer;
begin
  update public.verdict_rules r
     set route_department_code = 'REPAIR',
         route_sub_reason_code = 'INSPECTION'
    from public.product_subcategories s, public.item_field_library l
   where r.is_active
     and r.scope_type = 'SUBCATEGORY' and r.subcategory_id = s.id
     and s.code = 'DIGITAL_CLINICAL_THERMOMETERS'
     and r.condition_field_id = l.id and l.code = 'COND_VISUALLY_OK_NO_PACKING'
     and r.verdict = 'ALLOWED'
     and r.route_department_code is null   -- an Admin's own routing is kept
     and exists (select 1 from public.item_field_library d
                  where d.field_group = 'DEPARTMENT' and d.code = 'REPAIR')
     and exists (select 1 from public.department_sub_reasons sr
                  where sr.department_code = 'REPAIR' and sr.code = 'INSPECTION');
  get diagnostics v_n = row_count;
  return v_n;
end
$$;
revoke all on function rms_private.apply_technician_routing_dec101() from public, anon, authenticated;

select rms_private.apply_technician_routing_dec101();
