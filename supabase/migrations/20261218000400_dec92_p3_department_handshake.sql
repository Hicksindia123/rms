-- =============================================================================================
-- DEC-92 P3 (user spec + answers 2026-12-18): Technician / Production with sub-reasons and the
-- department handshake.
--
-- Applies to goods slips on the DEC-92 flow (goods_slips.verdict_required, P2); goods slips locked
-- before DEC-92 finish on the earlier rules (the store receives back directly, DEC-68).
--
-- 1. public.department_sub_reasons (configuration): the reasons a department is issued goods for.
--    Technician (code REPAIR): Repair, Inspection. Production (code PRODUCTION): Mercury
--    Extraction, Repackaging, Cleaning, Grading. A routing line to a department with active
--    sub-reasons names one (snapshot code + label, G-18), checked by trigger and service.
-- 2. Setting department.receiving_roles {department code: role code}: the user role that
--    acknowledges and works the goods (REPAIR -> TECHNICIAN, PRODUCTION -> PRODUCTION_USER).
--    Snapshotted on the Department Issue Note at issue (department_routings.handshake_role_code).
-- 3. Handshake on such a note: the department user ACKNOWLEDGES the goods
--    (dept_acknowledged_at / _by), then files a COMPLETION REPORT (department_completion_reports
--    + _lines): per routing line any number of return heads with their qty (fewer or more heads
--    than sent; returned qty <= outstanding qty, the rest stays as variance). The store confirms
--    a report: that books the receipt (department_receipts.completion_report_id) exactly as the
--    report says (deferred check), through the existing DEC-56 / DEC-68 receipt path (stock moves
--    via rms_move_stock). A store cannot receive such a note without a report (DB + service).
-- 4. Role PRODUCTION_USER, permission department_work (view / create), menu "Department Work"
--    for TECHNICIAN + PRODUCTION_USER, department_routing.view for the outcome heads.
-- 5. Live catalogue only: the standalone Grading / Mercury Extraction departments are replaced by
--    Production in the assignments (sub-reasons Grading / Mercury Extraction); pinned profile
--    versions of goods slips in flight are untouched (G-18). (PROVISIONAL D, DEC-92.)
-- rms_private.apply_offline_workflow_dec92_p3() is idempotent and also runs at the end of
-- seed.sql. No guard G-01...G-23 is weakened.
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- 1. Sub-reasons
-- ---------------------------------------------------------------------------------------------
create table public.department_sub_reasons (
  id               uuid primary key default gen_random_uuid(),
  department_code  text not null check (department_code ~ '^[A-Z][A-Z0-9_]*$'),
  code             text not null check (code ~ '^[A-Z][A-Z0-9_]*$'),
  label            text not null check (btrim(label) <> ''),
  sort_order       integer not null default 0,
  is_active        boolean not null default true,
  source_ref       text,
  created_at       timestamptz not null default now(),
  created_by       uuid default rms_private.current_actor() references public.profiles (id) on delete restrict,
  updated_at       timestamptz not null default now(),
  unique (department_code, code)
);
comment on table public.department_sub_reasons is
  'DEC-92: why goods are issued to a department (Technician: Repair, Inspection; Production: Mercury Extraction, Repackaging, Cleaning, Grading). Configuration; codes are immutable.';
alter table public.department_sub_reasons enable row level security;
revoke all on public.department_sub_reasons from anon, authenticated;
grant select on public.department_sub_reasons to rms_api;
select rms_private.attach_standard_triggers('public.department_sub_reasons');

create or replace function rms_private.department_sub_reasons_immutable_code()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'DEC-92: a department sub-reason is deactivated, never deleted' using errcode = '42501';
  end if;
  if new.code is distinct from old.code or new.department_code is distinct from old.department_code then
    raise exception 'DEC-92: a department sub-reason code is immutable (rule e)' using errcode = '42501';
  end if;
  return new;
end
$$;
revoke all on function rms_private.department_sub_reasons_immutable_code() from public, anon, authenticated;
create trigger department_sub_reasons_immutable_code
  before update or delete on public.department_sub_reasons
  for each row execute function rms_private.department_sub_reasons_immutable_code();

insert into public.department_sub_reasons (department_code, code, label, sort_order, source_ref)
values
  ('REPAIR',     'REPAIR',             'Repair',             10, 'DEC-92'),
  ('REPAIR',     'INSPECTION',         'Inspection',         20, 'DEC-92'),
  ('PRODUCTION', 'MERCURY_EXTRACTION', 'Mercury Extraction', 10, 'DEC-92'),
  ('PRODUCTION', 'REPACKAGING',        'Repackaging',        20, 'DEC-92'),
  ('PRODUCTION', 'CLEANING',           'Cleaning',           30, 'DEC-92'),
  ('PRODUCTION', 'GRADING',            'Grading',            40, 'DEC-92')
on conflict (department_code, code) do nothing;

-- ---------------------------------------------------------------------------------------------
-- 2. Receiving roles (setting)
-- ---------------------------------------------------------------------------------------------
insert into public.system_settings (key, value, category, description, source_ref)
values ('department.receiving_roles',
        '{"REPAIR": "TECHNICIAN", "PRODUCTION": "PRODUCTION_USER"}'::jsonb,
        'workflow',
        'DEC-92: department code -> role that acknowledges the goods issued to it and reports their completion (return heads + qty) before the Intermediate Store confirms the receipt. Goods slips on the DEC-92 flow only.',
        'DEC-92')
on conflict (key) do nothing;

-- The DEC-92 flow: the goods slip of a store routing needs RI's verdict (P2).
create or replace function rms_private.gs_on_dec92_flow(p_gs_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce((select g.verdict_required from public.goods_slips g where g.id = p_gs_id), false)
$$;
revoke all on function rms_private.gs_on_dec92_flow(uuid) from public, anon, authenticated;
grant execute on function rms_private.gs_on_dec92_flow(uuid) to rms_api;

-- ---------------------------------------------------------------------------------------------
-- 3a. Routing lines: sub-reason
-- ---------------------------------------------------------------------------------------------
alter table public.department_routing_lines
  add column if not exists sub_reason_code text,
  add column if not exists sub_reason_label text;
comment on column public.department_routing_lines.sub_reason_code is
  'DEC-92: why the pieces were issued (department_sub_reasons.code); label snapshot in sub_reason_label (G-18).';

create or replace function rms_private.department_routing_lines_sub_reason()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_r     record;
  v_label text;
begin
  select r.gs_id, r.department_code, r.store_id into v_r
    from public.department_routings r where r.id = new.routing_id;
  if v_r.store_id is null or not rms_private.gs_on_dec92_flow(v_r.gs_id)
     or not exists (select 1 from public.department_sub_reasons s
                     where s.department_code = v_r.department_code and s.is_active) then
    if new.sub_reason_code is not null then
      raise exception 'SUB_REASON_NOT_APPLICABLE: DEC-92: department % takes no sub-reason here', v_r.department_code
        using errcode = '23514';
    end if;
    new.sub_reason_label := null;
    return new;
  end if;
  select s.label into v_label from public.department_sub_reasons s
   where s.department_code = v_r.department_code and s.code = new.sub_reason_code and s.is_active;
  if v_label is null then
    raise exception 'SUB_REASON_REQUIRED: DEC-92: goods issued to department % name one of its active sub-reasons',
      v_r.department_code using errcode = '23514';
  end if;
  new.sub_reason_label := v_label;
  return new;
end
$$;
revoke all on function rms_private.department_routing_lines_sub_reason() from public, anon, authenticated;
create trigger department_routing_lines_sub_reason
  before insert on public.department_routing_lines
  for each row execute function rms_private.department_routing_lines_sub_reason();

-- ---------------------------------------------------------------------------------------------
-- 3b. Department Issue Note: handshake role (snapshot) + acknowledgement
-- ---------------------------------------------------------------------------------------------
alter table public.department_routings
  add column if not exists handshake_role_code text,
  add column if not exists dept_acknowledged_at timestamptz,
  add column if not exists dept_acknowledged_by uuid references public.profiles (id) on delete restrict;
alter table public.department_routings
  add constraint department_routings_dept_ack_pair
    check ((dept_acknowledged_at is null) = (dept_acknowledged_by is null)),
  add constraint department_routings_dept_ack_needs_handshake
    check (dept_acknowledged_at is null or handshake_role_code is not null);
create index if not exists department_routings_dept_ack_by_idx
  on public.department_routings (dept_acknowledged_by) where dept_acknowledged_by is not null;
comment on column public.department_routings.handshake_role_code is
  'DEC-92: role that acknowledges and reports completion (setting department.receiving_roles at issue); NULL = the store receives directly (DEC-68).';

create or replace function rms_private.department_routings_handshake()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_actor uuid := rms_private.current_actor();
begin
  if tg_op = 'INSERT' then
    new.dept_acknowledged_at := null;
    new.dept_acknowledged_by := null;
    if new.store_id is not null and rms_private.gs_on_dec92_flow(new.gs_id) then
      new.handshake_role_code := (select s.value ->> new.department_code
                                    from public.system_settings s
                                   where s.key = 'department.receiving_roles');
    else
      new.handshake_role_code := null;
    end if;
    return new;
  end if;
  if new.handshake_role_code is distinct from old.handshake_role_code then
    raise exception 'DEC-92: the handshake role of a Department Issue Note is fixed at issue' using errcode = '42501';
  end if;
  if new.dept_acknowledged_at is distinct from old.dept_acknowledged_at
     or new.dept_acknowledged_by is distinct from old.dept_acknowledged_by then
    if old.dept_acknowledged_at is not null then
      raise exception 'DEC-92: % is already acknowledged by the department', old.routing_no using errcode = '23514';
    end if;
    if old.handshake_role_code is null then
      raise exception 'DEC-92: % is received by the store directly (no department acknowledgement)', old.routing_no
        using errcode = '23514';
    end if;
    if old.status not in ('DISPATCHED', 'PARTIALLY_RECEIVED') then
      raise exception 'DEC-92: % is %; nothing to acknowledge', old.routing_no, old.status using errcode = '23514';
    end if;
    if new.dept_acknowledged_by is distinct from v_actor
       or not rms_private.user_works_for_department_role(v_actor, old.handshake_role_code) then
      raise exception 'DEPT_ROLE_REQUIRED: DEC-92: only a user of role % acknowledges %', old.handshake_role_code, old.routing_no
        using errcode = '42501';
    end if;
  end if;
  return new;
end
$$;
revoke all on function rms_private.department_routings_handshake() from public, anon, authenticated;

-- A user works for a department role: holds the role (and department_work.create), or Super Admin.
create or replace function rms_private.user_works_for_department_role(p_user uuid, p_role text)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p
     where p.id = p_user and p.is_active
       and (p.is_super_admin
            or (exists (select 1 from public.user_roles ur join public.roles r on r.id = ur.role_id
                         where ur.user_id = p.id and r.code = p_role)
                and rms_private.user_holds_permission(p.id, 'department_work', 'create'))))
$$;
revoke all on function rms_private.user_works_for_department_role(uuid, text) from public, anon, authenticated;
grant execute on function rms_private.user_works_for_department_role(uuid, text) to rms_api;

create trigger department_routings_handshake
  before insert or update on public.department_routings
  for each row execute function rms_private.department_routings_handshake();

-- ---------------------------------------------------------------------------------------------
-- 3c. Completion reports
-- ---------------------------------------------------------------------------------------------
create table public.department_completion_reports (
  id                    uuid primary key default gen_random_uuid(),
  routing_id            uuid not null references public.department_routings (id) on delete restrict,
  status                text not null default 'OPEN' check (status in ('OPEN', 'CONFIRMED')),
  remarks               text check (remarks is null or length(remarks) <= 500),
  reported_by           uuid not null default rms_private.current_actor()
                          references public.profiles (id) on delete restrict,
  reported_at           timestamptz not null default now(),
  receipt_id            uuid references public.department_receipts (id) on delete restrict,
  confirmed_by          uuid references public.profiles (id) on delete restrict,
  confirmed_at          timestamptz,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint department_completion_reports_confirm_shape check (
    (status = 'OPEN' and receipt_id is null and confirmed_by is null and confirmed_at is null)
    or (status = 'CONFIRMED' and receipt_id is not null and confirmed_by is not null and confirmed_at is not null))
);
create unique index department_completion_reports_one_open
  on public.department_completion_reports (routing_id) where status = 'OPEN';
create index department_completion_reports_routing_idx on public.department_completion_reports (routing_id);
create index department_completion_reports_reported_by_idx on public.department_completion_reports (reported_by);
create index department_completion_reports_confirmed_by_idx on public.department_completion_reports (confirmed_by);
create index department_completion_reports_receipt_idx on public.department_completion_reports (receipt_id);
comment on table public.department_completion_reports is
  'DEC-92: the department (Technician / Production) reports the work done on a Department Issue Note: return heads + qty per line; the Intermediate Store confirms it as its receipt.';

create table public.department_completion_lines (
  id                uuid primary key default gen_random_uuid(),
  report_id         uuid not null references public.department_completion_reports (id) on delete restrict,
  routing_line_id   uuid not null references public.department_routing_lines (id) on delete restrict,
  outcome_head_id   uuid not null references public.department_outcome_heads (id) on delete restrict,
  outcome_code      text not null default '',
  outcome_label     text not null default '',
  quantity          integer not null check (quantity > 0),
  condition_field_id uuid references public.item_field_library (id) on delete restrict,
  weight_grams      numeric(12, 3) check (weight_grams is null or weight_grams > 0),
  remarks           text check (remarks is null or length(remarks) <= 500),
  created_at        timestamptz not null default now()
);
create index department_completion_lines_report_idx on public.department_completion_lines (report_id);
create index department_completion_lines_routing_line_idx on public.department_completion_lines (routing_line_id);
create index department_completion_lines_head_idx on public.department_completion_lines (outcome_head_id);
create index department_completion_lines_condition_idx on public.department_completion_lines (condition_field_id);
comment on table public.department_completion_lines is
  'DEC-92: one return head + qty of a routing line in a completion report (a line may come back in any number of heads; the total stays <= its outstanding qty).';

alter table public.department_completion_reports enable row level security;
alter table public.department_completion_lines enable row level security;
revoke all on public.department_completion_reports from anon, authenticated;
revoke all on public.department_completion_lines from anon, authenticated;
grant select, insert, update on public.department_completion_reports to rms_api;
grant select, insert on public.department_completion_lines to rms_api;
select rms_private.attach_standard_triggers('public.department_completion_reports');
select rms_private.attach_standard_triggers('public.department_completion_lines');

create or replace function rms_private.department_completion_reports_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_actor  uuid := rms_private.current_actor();
  v_r      record;
  v_status text;
begin
  if tg_op = 'DELETE' then
    raise exception 'DEC-92: a completion report is history' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' then
    -- Only OPEN -> CONFIRMED, by the receipt that books it (the store user, its own receipt).
    if old.status <> 'OPEN' or new.status <> 'CONFIRMED'
       or (to_jsonb(new) - array['status', 'receipt_id', 'confirmed_by', 'confirmed_at', 'updated_at'])
          <> (to_jsonb(old) - array['status', 'receipt_id', 'confirmed_by', 'confirmed_at', 'updated_at']) then
      raise exception 'DEC-92: a completion report is only confirmed (OPEN -> CONFIRMED) by its receipt' using errcode = '42501';
    end if;
    if not exists (select 1 from public.department_receipts d
                    where d.id = new.receipt_id and d.completion_report_id = new.id
                      and d.routing_id = old.routing_id) then
      raise exception 'DEC-92: the completion report is confirmed by the receipt that books it' using errcode = '23514';
    end if;
    new.confirmed_by := v_actor;
    new.confirmed_at := now();
    return new;
  end if;
  select r.routing_no, r.gs_id, r.status, r.handshake_role_code, r.dept_acknowledged_at into v_r
    from public.department_routings r where r.id = new.routing_id for update;
  if v_r.handshake_role_code is null then
    raise exception 'DEC-92: % is received by the store directly (no completion report)', v_r.routing_no
      using errcode = '23514';
  end if;
  if v_r.dept_acknowledged_at is null then
    raise exception 'DEPT_NOT_ACKNOWLEDGED: DEC-92: acknowledge % before reporting its completion', v_r.routing_no
      using errcode = '23514';
  end if;
  if v_r.status not in ('DISPATCHED', 'PARTIALLY_RECEIVED') then
    raise exception 'DEC-92: % is % (nothing outstanding)', v_r.routing_no, v_r.status using errcode = '23514';
  end if;
  select status into v_status from public.goods_slips where id = v_r.gs_id;
  if v_status is distinct from 'STORE_PROCESSING' then
    raise exception 'DEC-92: completion is reported while the goods slip is in store processing (status %)',
      coalesce(v_status, 'missing') using errcode = '23514';
  end if;
  if not rms_private.user_works_for_department_role(v_actor, v_r.handshake_role_code) then
    raise exception 'DEPT_ROLE_REQUIRED: DEC-92: only a user of role % reports the completion of %',
      v_r.handshake_role_code, v_r.routing_no using errcode = '42501';
  end if;
  new.status := 'OPEN';
  new.reported_by := v_actor;
  new.reported_at := now();
  new.receipt_id := null;
  new.confirmed_by := null;
  new.confirmed_at := null;
  return new;
end
$$;
revoke all on function rms_private.department_completion_reports_guard() from public, anon, authenticated;
create trigger department_completion_reports_guard
  before insert or update or delete on public.department_completion_reports
  for each row execute function rms_private.department_completion_reports_guard();

create or replace function rms_private.department_completion_lines_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_rep    record;
  v_line   record;
  v_head   record;
  v_open   integer;
begin
  if tg_op <> 'INSERT' then
    raise exception 'DEC-92: a completion report line is history' using errcode = '42501';
  end if;
  select c.routing_id, c.status, c.reported_by into v_rep
    from public.department_completion_reports c where c.id = new.report_id;
  if not found or v_rep.status <> 'OPEN' then
    raise exception 'DEC-92: lines are added to an OPEN completion report' using errcode = '23514';
  end if;
  if v_rep.reported_by is distinct from rms_private.current_actor() then
    raise exception 'DEC-92: the reporter adds the lines of the report' using errcode = '42501';
  end if;
  select l.routing_id, l.qty_sent, l.qty_received into v_line
    from public.department_routing_lines l where l.id = new.routing_line_id;
  if not found or v_line.routing_id <> v_rep.routing_id then
    raise exception 'DEC-92: the line is not on the Department Issue Note of the report' using errcode = '23514';
  end if;
  select h.code, h.label, h.is_active into v_head
    from public.department_outcome_heads h where h.id = new.outcome_head_id;
  if not found or not v_head.is_active then
    raise exception 'DEC-92: the return head is not an active received-back head' using errcode = '23514';
  end if;
  select coalesce(sum(cl.quantity), 0) into v_open
    from public.department_completion_lines cl where cl.report_id = new.report_id
     and cl.routing_line_id = new.routing_line_id;
  if v_open + new.quantity > v_line.qty_sent - v_line.qty_received then
    raise exception 'G-20: DEC-92: the report returns % pc(s) of a line with % pc(s) outstanding',
      v_open + new.quantity, v_line.qty_sent - v_line.qty_received using errcode = '23514';
  end if;
  new.outcome_code := v_head.code;
  new.outcome_label := v_head.label;
  return new;
end
$$;
revoke all on function rms_private.department_completion_lines_guard() from public, anon, authenticated;
create trigger department_completion_lines_guard
  before insert or update or delete on public.department_completion_lines
  for each row execute function rms_private.department_completion_lines_guard();

-- ---------------------------------------------------------------------------------------------
-- 3d. The store's receipt of a handshake note = the confirmation of its OPEN report
-- ---------------------------------------------------------------------------------------------
alter table public.department_receipts
  add column if not exists completion_report_id uuid references public.department_completion_reports (id) on delete restrict;
create unique index if not exists department_receipts_completion_report_key
  on public.department_receipts (completion_report_id) where completion_report_id is not null;

create or replace function rms_private.department_receipts_handshake()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_r   record;
  v_rep record;
begin
  select r.routing_no, r.handshake_role_code into v_r
    from public.department_routings r where r.id = new.routing_id;
  if v_r.handshake_role_code is null then
    if new.completion_report_id is not null then
      raise exception 'DEC-92: % has no completion report (the store receives it directly)', v_r.routing_no
        using errcode = '23514';
    end if;
    return new;
  end if;
  if new.completion_report_id is null then
    raise exception 'HANDSHAKE_REQUIRED: DEC-92: % is received by confirming the department''s completion report', v_r.routing_no
      using errcode = '23514';
  end if;
  select c.routing_id, c.status into v_rep
    from public.department_completion_reports c where c.id = new.completion_report_id;
  if not found or v_rep.routing_id <> new.routing_id or v_rep.status <> 'OPEN' then
    raise exception 'DEC-92: the receipt confirms an OPEN completion report of the same note' using errcode = '23514';
  end if;
  return new;
end
$$;
revoke all on function rms_private.department_receipts_handshake() from public, anon, authenticated;
create trigger department_receipts_handshake
  before insert on public.department_receipts
  for each row execute function rms_private.department_receipts_handshake();

-- At commit: the receipt books exactly what the report says (line, head, qty, condition, weight)
-- and the report is confirmed by it.
create or replace function rms_private.department_receipts_matches_report()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.completion_report_id is null then
    return null;
  end if;
  if exists (
       (select cl.routing_line_id, cl.outcome_head_id, cl.condition_field_id, cl.weight_grams, sum(cl.quantity)
          from public.department_completion_lines cl where cl.report_id = new.completion_report_id
         group by 1, 2, 3, 4
        except
        select rl.routing_line_id, rl.outcome_head_id, rl.condition_field_id, rl.weight_grams, sum(rl.quantity)
          from public.department_receipt_lines rl where rl.receipt_id = new.id
         group by 1, 2, 3, 4)
       union all
       (select rl.routing_line_id, rl.outcome_head_id, rl.condition_field_id, rl.weight_grams, sum(rl.quantity)
          from public.department_receipt_lines rl where rl.receipt_id = new.id
         group by 1, 2, 3, 4
        except
        select cl.routing_line_id, cl.outcome_head_id, cl.condition_field_id, cl.weight_grams, sum(cl.quantity)
          from public.department_completion_lines cl where cl.report_id = new.completion_report_id
         group by 1, 2, 3, 4)) then
    raise exception 'DEC-92: receipt % must book exactly the completion report it confirms', new.receipt_no
      using errcode = '23514';
  end if;
  if not exists (select 1 from public.department_completion_reports c
                  where c.id = new.completion_report_id and c.status = 'CONFIRMED' and c.receipt_id = new.id) then
    raise exception 'DEC-92: receipt % confirms its completion report', new.receipt_no using errcode = '23514';
  end if;
  return null;
end
$$;
revoke all on function rms_private.department_receipts_matches_report() from public, anon, authenticated;
create constraint trigger department_receipts_matches_report
  after insert on public.department_receipts
  deferrable initially deferred
  for each row execute function rms_private.department_receipts_matches_report();

-- ---------------------------------------------------------------------------------------------
-- 4 + 5. Roles, permission, menu, live-catalogue department remap
-- ---------------------------------------------------------------------------------------------
insert into public.permissions (module_code, action, description)
values
  ('department_work', 'view', 'See the goods issued to the user''s department (DEC-92)'),
  ('department_work', 'create',
   'Acknowledge goods issued to the department and report their completion in return heads (Technician / Production, DEC-92)')
on conflict (module_code, action) do nothing;

alter table public.journey_steps drop constraint if exists journey_steps_screen_key_check;
alter table public.journey_steps add constraint journey_steps_screen_key_check check (screen_key in (
  'journey-queue', 'gs-new', 'gs-list', 'dashboard', 'pendencies',
  'container-audit', 'reports', 'audit', 'custody', 'inventory', 'store-issues',
  'servicing', 'batteries', 'dismantling', 'scrap', 'credit-notes', 'approvals',
  'dispatch-queue', 'department-routing', 'department-receiving', 'department-issue',
  'accounts-entry', 'accounts-docs', 'dispatch-slips', 'transfer-slips', 'transfer-slip-acks',
  'store-routing', 'store-receiving', 'store-analysis', 'management-approval', 'ecom-return-new',
  'ecom-returns', 'ecom-tickets', 'ecom-portal-check', 'ecom-unboxing', 'ecom-store-receipts',
  'ecom-action-sheets', 'qr-codes', 'qr-dispatch', 'product-registrations',
  'department-work'));

insert into public.journey_steps
  (code, label, hint, kind, screen_key, item_screen_key, queue_code, feature_code,
   perm_module, perm_action, sort_order, source_ref)
values
  ('DEPT_WORK', 'Department Work',
   'Goods issued to your department: acknowledge them, then report what came out of the work',
   'TOOL', 'department-work', null, null, null, 'department_work', 'view', 5, 'DEC-92')
on conflict (code) do nothing;

create or replace function rms_private.apply_offline_workflow_dec92_p3()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_prod  uuid;
  v_old   uuid[];
begin
  insert into public.roles (code, name, description, is_system)
  values ('PRODUCTION_USER', 'Production User',
          'DEC-92: acknowledges goods issued to Production and reports their completion (Mercury Extraction, Repackaging, Cleaning, Grading)', true)
  on conflict (code) do nothing;

  insert into public.role_permissions (role_id, permission_id, scope)
  select r.id, p.id, 'all'
    from public.roles r
    join public.permissions p
      on (p.module_code = 'department_work')
      or (p.module_code = 'department_routing' and p.action = 'view')
      or (p.module_code in ('dashboards', 'notifications') and p.action = 'view')
   where r.code in ('TECHNICIAN', 'PRODUCTION_USER')
  on conflict (role_id, permission_id) do nothing;
  insert into public.role_permissions (role_id, permission_id, scope)
  select r.id, p.id, 'all'
    from public.roles r join public.permissions p on p.module_code = 'department_work'
   where r.code = 'SUPER_ADMIN' or (r.code = 'MANAGEMENT' and p.action = 'view')
  on conflict (role_id, permission_id) do nothing;

  insert into public.role_journey_steps (role_id, journey_step_id, sort_order)
  select r.id, s.id, 5
    from public.roles r cross join public.journey_steps s
   where r.code in ('TECHNICIAN', 'PRODUCTION_USER') and s.code = 'DEPT_WORK'
  on conflict (role_id, journey_step_id) do nothing;

  -- Live catalogue: Grading / Mercury Extraction become Production (with those sub-reasons).
  select id into v_prod from public.item_field_library where field_group = 'DEPARTMENT' and code = 'PRODUCTION';
  if v_prod is null then
    return true;  -- test seed: no Production department
  end if;
  select array_agg(id) into v_old from public.item_field_library
   where field_group = 'DEPARTMENT' and code in ('GRADING', 'MERCURY_EXTRACTION');
  if v_old is null then
    return true;
  end if;
  insert into public.item_field_assignments
    (field_id, field_group, scope_type, category_id, subcategory_id, product_id, is_included, sort_order)
  select distinct on (a.scope_type, a.category_id, a.subcategory_id, a.product_id)
         v_prod, 'DEPARTMENT', a.scope_type, a.category_id, a.subcategory_id, a.product_id, true, a.sort_order
    from public.item_field_assignments a
   where a.field_id = any (v_old) and a.is_included
     and not exists (select 1 from public.item_field_assignments b
                      where b.field_id = v_prod and b.scope_type = a.scope_type
                        and b.category_id is not distinct from a.category_id
                        and b.subcategory_id is not distinct from a.subcategory_id
                        and b.product_id is not distinct from a.product_id)
   order by a.scope_type, a.category_id, a.subcategory_id, a.product_id, a.sort_order;
  delete from public.item_field_assignments where field_id = any (v_old);
  update public.item_field_library
     set default_department_id = v_prod
   where field_group = 'CATEGORISATION' and default_department_id = any (v_old);
  return true;
end
$$;
revoke all on function rms_private.apply_offline_workflow_dec92_p3() from public, anon, authenticated;

select rms_private.apply_offline_workflow_dec92_p3();
