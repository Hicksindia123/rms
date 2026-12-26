-- =============================================================================================
-- DEC-100 (user request 2026-12-26): the store's correction step for a Technician count that does
-- not match (DEC-99: the Technician receives only when every count equals what was sent).
--
-- 1. The Technician reports the difference: public.department_count_disputes (+ _lines: per
--    routing line the pieces sent and the pieces counted). One OPEN report per note; while it is
--    open the note cannot be acknowledged (trigger ACK_COUNT_DISPUTE_OPEN). The store is notified.
-- 2. The store resolves it:
--    * CORRECTED: pieces the Technician did not get (counted < sent) are booked back to the store
--      with the system head COUNT_NOT_SENT ("Not sent (count correction)", returns to routing: the
--      pieces can be routed again) - a receipt that names the report (department_receipts.
--      count_dispute_id) instead of a completion report, allowed only before the acknowledgement,
--      and only for exactly the shortfall (deferred trigger COUNT_CORRECTION_MISMATCH). Extra
--      pieces the Technician got (counted > sent) are issued on a new note to the same department
--      and reason by the service (the usual store routing, rms_move_stock). Issued routing lines
--      are never edited (G-20).
--    * COUNTS_STAND: the store sent what is recorded; the Technician recounts (note required).
-- 3. System heads (Mercury Extraction (ledger) of DEC-92 P4 and COUNT_NOT_SENT) are (re)created by
--    rms_private.ensure_system_outcome_heads(): the DEC-87 catalogue reload removes every head it
--    does not list, system heads included. The release snippet runs it after the catalogue.
-- No guard G-01...G-23 is weakened.
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- 1. System heads
-- ---------------------------------------------------------------------------------------------
create or replace function rms_private.ensure_system_outcome_heads()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  insert into public.inventory_locations (code, name, location_class)
  values ('MERCURY_PENDING', 'Mercury Extraction: pending batch', 'NON_FUNCTIONAL')
  on conflict (code) do nothing;

  insert into public.department_outcome_heads
    (code, label, description, is_wastage, returns_to_routing, sort_order, is_active,
     destination_location_code, is_system)
  values
    ('MERCURY_PENDING', 'Mercury Extraction (ledger)',
     'DEC-92: booked to the mercury ledger; waits for a batch of its item type.',
     false, false, 900, true, 'MERCURY_PENDING', true),
    ('COUNT_NOT_SENT', 'Not sent (count correction)',
     'DEC-100: pieces the department did not get (count difference); back at the store to route again.',
     false, true, 910, true, null, true)
  on conflict (code) do update
     set is_system = true, is_active = true,
         destination_location_code = excluded.destination_location_code,
         returns_to_routing = excluded.returns_to_routing;
  get diagnostics v_count = row_count;
  return v_count;
end
$$;
revoke all on function rms_private.ensure_system_outcome_heads() from public, anon, authenticated;
comment on function rms_private.ensure_system_outcome_heads() is
  'DEC-100: (re)creates the system outcome heads MERCURY_PENDING (DEC-92 P4) and COUNT_NOT_SENT; run after a catalogue reload.';

select rms_private.ensure_system_outcome_heads();

-- ---------------------------------------------------------------------------------------------
-- 2. Count difference reports
-- ---------------------------------------------------------------------------------------------
create table public.department_count_disputes (
  id               uuid primary key default gen_random_uuid(),
  routing_id       uuid not null references public.department_routings (id) on delete restrict,
  status           text not null default 'OPEN'
                     check (status in ('OPEN', 'CORRECTED', 'COUNTS_STAND')),
  reported_by      uuid default rms_private.current_actor() references public.profiles (id) on delete restrict,
  reported_at      timestamptz not null default now(),
  resolved_by      uuid references public.profiles (id) on delete restrict,
  resolved_at      timestamptz,
  resolution_note  text,
  receipt_id       uuid references public.department_receipts (id) on delete restrict,
  extra_routing_id uuid references public.department_routings (id) on delete restrict,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint department_count_disputes_resolved
    check ((status = 'OPEN') = (resolved_at is null)),
  constraint department_count_disputes_note
    check (status <> 'COUNTS_STAND' or length(btrim(coalesce(resolution_note, ''))) >= 3)
);
comment on table public.department_count_disputes is
  'DEC-100: the Technician''s count did not match the note; the store corrects it (CORRECTED) or says the counts stand (COUNTS_STAND).';
create unique index department_count_disputes_one_open
  on public.department_count_disputes (routing_id) where status = 'OPEN';
alter table public.department_count_disputes enable row level security;
revoke all on public.department_count_disputes from anon, authenticated;
grant select, insert, update on public.department_count_disputes to rms_api;
select rms_private.attach_standard_triggers('public.department_count_disputes');

create table public.department_count_dispute_lines (
  id               uuid primary key default gen_random_uuid(),
  dispute_id       uuid not null references public.department_count_disputes (id) on delete restrict,
  routing_line_id  uuid not null references public.department_routing_lines (id) on delete restrict,
  sent_qty         integer not null check (sent_qty >= 0),
  counted_qty      integer not null check (counted_qty >= 0),
  unique (dispute_id, routing_line_id)
);
comment on table public.department_count_dispute_lines is
  'DEC-100: per routing line the pieces outstanding (sent) and the pieces the Technician counted.';
alter table public.department_count_dispute_lines enable row level security;
revoke all on public.department_count_dispute_lines from anon, authenticated;
grant select, insert on public.department_count_dispute_lines to rms_api;
select rms_private.attach_standard_triggers('public.department_count_dispute_lines');

create or replace function rms_private.department_count_disputes_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_r  record;
begin
  if tg_op = 'DELETE' then
    raise exception 'DEC-100: a count difference report is never deleted' using errcode = '42501';
  end if;
  select r.dept_acknowledged_at, r.handshake_role_code, r.status
    into v_r from public.department_routings r where r.id = new.routing_id;
  if tg_op = 'INSERT' then
    if v_r.handshake_role_code is null or v_r.dept_acknowledged_at is not null
       or v_r.status not in ('DISPATCHED', 'PARTIALLY_RECEIVED') then
      raise exception 'DEC-100: a count difference is reported before the goods are acknowledged'
        using errcode = '23514';
    end if;
    if new.status <> 'OPEN' then
      raise exception 'DEC-100: a count difference report starts OPEN' using errcode = '23514';
    end if;
    return new;
  end if;
  if new.routing_id is distinct from old.routing_id or new.reported_by is distinct from old.reported_by
     or new.reported_at is distinct from old.reported_at then
    raise exception 'DEC-100: a count difference report cannot be changed' using errcode = '42501';
  end if;
  if old.status <> 'OPEN' then
    raise exception 'DEC-100: the count difference is already resolved (%)', old.status using errcode = '23514';
  end if;
  return new;
end
$$;
revoke all on function rms_private.department_count_disputes_guard() from public, anon, authenticated;
create trigger department_count_disputes_guard
  before insert or update or delete on public.department_count_disputes
  for each row execute function rms_private.department_count_disputes_guard();

create or replace function rms_private.department_count_dispute_lines_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_ok  boolean;
begin
  if tg_op <> 'INSERT' then
    raise exception 'DEC-100: a count difference line is never changed' using errcode = '42501';
  end if;
  select (ln.routing_id = d.routing_id and d.status = 'OPEN'
          and new.sent_qty = ln.qty_sent - ln.qty_received)
    into v_ok
    from public.department_count_disputes d, public.department_routing_lines ln
   where d.id = new.dispute_id and ln.id = new.routing_line_id;
  if not coalesce(v_ok, false) then
    raise exception 'DEC-100: the line must be on the reported note with its outstanding pieces as sent'
      using errcode = '23514';
  end if;
  return new;
end
$$;
revoke all on function rms_private.department_count_dispute_lines_guard() from public, anon, authenticated;
create trigger department_count_dispute_lines_guard
  before insert or update or delete on public.department_count_dispute_lines
  for each row execute function rms_private.department_count_dispute_lines_guard();

-- No acknowledgement while a count difference is open (wraps the DEC-99 count guard).
create or replace function rms_private.department_routings_ack_count_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.dept_acknowledged_at is null and new.dept_acknowledged_at is not null then
    if exists (select 1 from public.department_count_disputes d
                where d.routing_id = new.id and d.status = 'OPEN') then
      raise exception 'ACK_COUNT_DISPUTE_OPEN: DEC-100: the store has not resolved the count difference of % yet',
        new.routing_no using errcode = '23514';
    end if;
    if rms_private.tech_routing_needs_count(new.id)
       and exists (select 1 from public.department_routing_lines ln
                    where ln.routing_id = new.id
                      and not exists (select 1 from public.department_ack_counts c
                                       where c.routing_line_id = ln.id)) then
      raise exception 'ACK_COUNT_REQUIRED: DEC-99: count every line of % before acknowledging it', new.routing_no
        using errcode = '23514';
    end if;
  end if;
  return new;
end
$$;

-- ---------------------------------------------------------------------------------------------
-- 3. The correction receipt
-- ---------------------------------------------------------------------------------------------
alter table public.department_receipts
  add column count_dispute_id uuid references public.department_count_disputes (id) on delete restrict,
  add constraint department_receipts_one_source
    check (completion_report_id is null or count_dispute_id is null);
comment on column public.department_receipts.count_dispute_id is
  'DEC-100: the count difference this receipt corrects (pieces not sent go back to the store).';

create or replace function rms_private.department_receipts_handshake()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_r   record;
  v_rep record;
begin
  select r.routing_no, r.handshake_role_code, r.dept_acknowledged_at into v_r
    from public.department_routings r where r.id = new.routing_id;
  -- DEC-100: the store books the pieces the department did not get, before the acknowledgement.
  if new.count_dispute_id is not null then
    if not exists (select 1 from public.department_count_disputes d
                    where d.id = new.count_dispute_id and d.routing_id = new.routing_id
                      and d.status = 'OPEN')
       or v_r.dept_acknowledged_at is not null then
      raise exception 'DEC-100: a count correction books an OPEN count difference of the same note before the acknowledgement'
        using errcode = '23514';
    end if;
    return new;
  end if;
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

-- The correction receipt books exactly the shortfall with COUNT_NOT_SENT, and the report records it.
create or replace function rms_private.department_receipts_matches_count()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.count_dispute_id is null then
    return null;
  end if;
  if exists (
       (select dl.routing_line_id, dl.sent_qty - dl.counted_qty
          from public.department_count_dispute_lines dl
         where dl.dispute_id = new.count_dispute_id and dl.counted_qty < dl.sent_qty
        except
        select rl.routing_line_id, sum(rl.quantity)::integer
          from public.department_receipt_lines rl where rl.receipt_id = new.id
         group by 1)
       union all
       (select rl.routing_line_id, sum(rl.quantity)::integer
          from public.department_receipt_lines rl where rl.receipt_id = new.id
         group by 1
        except
        select dl.routing_line_id, dl.sent_qty - dl.counted_qty
          from public.department_count_dispute_lines dl
         where dl.dispute_id = new.count_dispute_id and dl.counted_qty < dl.sent_qty))
     or exists (select 1 from public.department_receipt_lines rl
                 where rl.receipt_id = new.id and rl.outcome_code <> 'COUNT_NOT_SENT') then
    raise exception 'COUNT_CORRECTION_MISMATCH: DEC-100: receipt % must book exactly the pieces not sent (Not sent (count correction))',
      new.receipt_no using errcode = '23514';
  end if;
  if not exists (select 1 from public.department_count_disputes d
                  where d.id = new.count_dispute_id and d.status = 'CORRECTED' and d.receipt_id = new.id) then
    raise exception 'DEC-100: receipt % resolves its count difference', new.receipt_no using errcode = '23514';
  end if;
  return null;
end
$$;
revoke all on function rms_private.department_receipts_matches_count() from public, anon, authenticated;
create constraint trigger department_receipts_matches_count
  after insert on public.department_receipts
  deferrable initially deferred
  for each row execute function rms_private.department_receipts_matches_count();

-- COUNT_NOT_SENT only on a count correction; MERCURY_PENDING only on a mercury booking.
create or replace function rms_private.department_receipt_lines_outcome_scope()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cat     uuid;
  v_sub     uuid;
  v_line    integer;
  v_head    record;
  v_booking boolean;
  v_count   boolean;
begin
  select gi.category_id, p.subcategory_id, gi.line_no, r.is_mercury_booking
    into v_cat, v_sub, v_line, v_booking
    from public.department_routing_lines rl
    join public.department_routings r on r.id = rl.routing_id
    join public.gs_items gi on gi.id = rl.gs_item_id
    left join public.products p on p.id = gi.product_id
   where rl.id = new.routing_line_id;
  if not found then
    return new;  -- the receipt-line guard reports the unknown routing line
  end if;
  select h.code, h.is_system into v_head from public.department_outcome_heads h where h.id = new.outcome_head_id;
  select rc.count_dispute_id is not null into v_count
    from public.department_receipts rc where rc.id = new.receipt_id;
  if coalesce(v_count, false) or v_head.code = 'COUNT_NOT_SENT' then
    if not (coalesce(v_count, false) and v_head.code = 'COUNT_NOT_SENT') then
      raise exception 'COUNT_CORRECTION_MISMATCH: DEC-100: a count correction is received only with Not sent (count correction), and that head only on a count correction'
        using errcode = '23514';
    end if;
    return new;
  end if;
  if v_booking or coalesce(v_head.is_system, false) then
    if not (v_booking and v_head.code = 'MERCURY_PENDING') then
      raise exception 'MERCURY_BOOKING_MISMATCH: DEC-92: a mercury booking is received only with Mercury Extraction (ledger), and that head only on a booking'
        using errcode = '23514';
    end if;
    return new;
  end if;
  if new.outcome_head_id not in (select rms_private.outcome_head_ids_for_item(v_cat, v_sub)) then
    raise exception 'G-18: outcome % is not available for the category of item line % (DEC-77, DEC-81)',
      coalesce(v_head.code, new.outcome_head_id::text), v_line
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 4. Alerts
-- ---------------------------------------------------------------------------------------------
insert into public.notification_event_types
  (code, label, description, category, default_priority, is_mandatory, source_ref, sort_order)
values
  ('DEPT_COUNT_DISPUTE', 'Department count does not match',
   'DEC-100: the Technician counted a different number of pieces than the note; the store resolves it.',
   'WORKFLOW', 'HIGH', false, 'DEC-100', 630),
  ('DEPT_COUNT_DISPUTE_RESOLVED', 'Count difference resolved',
   'DEC-100: the store corrected the note or confirmed the counts stand; the Technician counts again.',
   'WORKFLOW', 'NORMAL', false, 'DEC-100', 632)
on conflict (code) do update
  set label = excluded.label, description = excluded.description, source_ref = excluded.source_ref;

insert into public.notification_templates (event_type, channel, version_no, subject, body, change_reason)
select v.event_type, 'EMAIL', 1,
       '[{app_name}] {title}',
       E'Hello {recipient_name},\n\n{title}\n\n{body}\n\nEvent: {event_label}\nPriority: {priority}\nOpen in RMS: {link}\n\n— {app_name} (automated message; manage email preferences in RMS)',
       'DEC-100 default'
  from (values ('DEPT_COUNT_DISPUTE'), ('DEPT_COUNT_DISPUTE_RESOLVED')) as v(event_type)
 where not exists (select 1 from public.notification_templates t
                    where t.event_type = v.event_type and t.channel = 'EMAIL');
