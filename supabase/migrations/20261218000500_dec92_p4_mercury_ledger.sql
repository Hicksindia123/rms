-- =============================================================================================
-- DEC-92 P4 (user spec + answers 2026-12-18): Mercury Extraction as a deferred ledger.
--
-- 1. Mercury-bearing item types (configuration): product_categories / product_subcategories
--    .contains_mercury (live catalogue: Oval, Prismatic and Veterinary thermometers; test seed:
--    ENCLOSED_OVAL, PRISMATIC). rms_private.product_contains_mercury(product): sub-category wins.
-- 2. The Production sub-reason Mercury Extraction is flagged books_mercury_ledger. A store routing
--    line with it is NOT dispatched to work: the store's routing books the pieces on a
--    "mercury booking" Department Issue Note (department_routings.is_mercury_booking, no handshake)
--    that is received at once with the system head MERCURY_PENDING (destination location
--    MERCURY_PENDING). Quantity conservation (G-20) and the analysis stay as for any receipt; the
--    pieces leave the goods slip's store (the settlement leaves pieces in a terminal location
--    where they are) while the store still decides the party's action for them.
--    Only mercury-bearing items; the head only on such a note and such a note only with it.
-- 3. Ledger: public.mercury_ledger_pieces (one row per booked receipt line, written by trigger:
--    item type = sub-category, else category; qty; batch_id NULL = pending) and
--    public.mercury_batches: RI sends ONE item type once its pending qty reaches the threshold
--    (setting mercury.batch_threshold, default 500) - all its pending pieces -> SENT (stock
--    MERCURY_PENDING -> DEPT_PRODUCTION); Production acknowledges with the grams extracted ->
--    ACKNOWLEDGED; RI confirms the grams received -> RECEIVED (stock DEPT_PRODUCTION ->
--    SCRAP_DISPOSED). Grams are recorded, never stock. Append-only history.
-- 4. Never part of any goods-slip gate (G-03 exits, gs_management_gate_problem, closure).
-- 5. Permission mercury_ledger: view / create (RI: send, confirm receipt) / approve (Production:
--    acknowledge with grams); menu "Mercury Ledger".
-- rms_private.apply_offline_workflow_dec92_p4() is idempotent and also runs at the end of
-- seed.sql. No guard G-01...G-23 is weakened.
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- 1. Mercury-bearing item types
-- ---------------------------------------------------------------------------------------------
alter table public.product_categories add column if not exists contains_mercury boolean not null default false;
alter table public.product_subcategories add column if not exists contains_mercury boolean not null default false;
comment on column public.product_categories.contains_mercury is
  'DEC-92: items of this category contain mercury (Not Repaired / Mercury Extraction pieces go to the mercury ledger).';
comment on column public.product_subcategories.contains_mercury is
  'DEC-92: items of this sub-category contain mercury (wins over the category).';

create or replace function rms_private.product_contains_mercury(p_product_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce((select case when s.id is not null then s.contains_mercury or c.contains_mercury
                               else c.contains_mercury end
                     from public.products p
                     join public.product_categories c on c.id = p.category_id
                     left join public.product_subcategories s on s.id = p.subcategory_id
                    where p.id = p_product_id), false)
$$;
revoke all on function rms_private.product_contains_mercury(uuid) from public, anon, authenticated;
grant execute on function rms_private.product_contains_mercury(uuid) to rms_api;

-- ---------------------------------------------------------------------------------------------
-- 2. Sub-reason flag, system head, location, mercury-booking note
-- ---------------------------------------------------------------------------------------------
alter table public.department_sub_reasons add column if not exists books_mercury_ledger boolean not null default false;
update public.department_sub_reasons set books_mercury_ledger = true
 where department_code = 'PRODUCTION' and code = 'MERCURY_EXTRACTION' and not books_mercury_ledger;

alter table public.department_outcome_heads add column if not exists is_system boolean not null default false;
comment on column public.department_outcome_heads.is_system is
  'DEC-92: a head the system books (Mercury Pending); never offered for a receipt and not edited in Admin.';

insert into public.inventory_locations (code, name, location_class)
values ('MERCURY_PENDING', 'Mercury Extraction: pending batch', 'NON_FUNCTIONAL')
on conflict (code) do nothing;

insert into public.department_outcome_heads
  (code, label, description, is_wastage, returns_to_routing, sort_order, is_active,
   destination_location_code, is_system)
values ('MERCURY_PENDING', 'Mercury Extraction (ledger)',
        'DEC-92: booked to the mercury ledger; waits for a batch of its item type.',
        false, false, 900, true, 'MERCURY_PENDING', true)
on conflict (code) do update set is_system = true, destination_location_code = 'MERCURY_PENDING';

-- System heads are never part of an item's selectable heads.
create or replace function rms_private.outcome_head_ids_for_item(p_category_id uuid, p_subcategory_id uuid)
returns setof uuid
language sql
stable
set search_path = ''
as $$
  select h.id
    from public.department_outcome_heads h
   where not h.is_system
     and case
           when p_subcategory_id is not null
                and exists (select 1 from public.department_outcome_head_categories m
                             where m.subcategory_id = p_subcategory_id)
             then exists (select 1 from public.department_outcome_head_categories m
                           where m.subcategory_id = p_subcategory_id and m.outcome_head_id = h.id)
           when exists (select 1 from public.department_outcome_head_categories m
                         where m.category_id = p_category_id)
             then exists (select 1 from public.department_outcome_head_categories m
                           where m.category_id = p_category_id and m.outcome_head_id = h.id)
           else not exists (select 1 from public.department_outcome_head_categories m
                             where m.outcome_head_id = h.id)
         end
$$;

alter table public.department_routings add column if not exists is_mercury_booking boolean not null default false;
comment on column public.department_routings.is_mercury_booking is
  'DEC-92: a note that books Mercury Extraction pieces to the mercury ledger (received at once with MERCURY_PENDING; no department handshake).';

-- The handshake snapshot (P3) skips a mercury-booking note; the flag is fixed at issue.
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
    if new.is_mercury_booking and (new.store_id is null or not rms_private.gs_on_dec92_flow(new.gs_id)) then
      raise exception 'DEC-92: only a store routing on the DEC-92 flow books pieces to the mercury ledger'
        using errcode = '23514';
    end if;
    if new.store_id is not null and rms_private.gs_on_dec92_flow(new.gs_id) and not new.is_mercury_booking then
      new.handshake_role_code := (select s.value ->> new.department_code
                                    from public.system_settings s
                                   where s.key = 'department.receiving_roles');
    else
      new.handshake_role_code := null;
    end if;
    return new;
  end if;
  if new.is_mercury_booking is distinct from old.is_mercury_booking then
    raise exception 'DEC-92: a mercury booking is fixed at issue' using errcode = '42501';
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

-- Lines: a Mercury Extraction line is on a mercury booking (and vice versa), mercury-bearing only.
create or replace function rms_private.department_routing_lines_mercury()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_r       record;
  v_ledger  boolean;
  v_product uuid;
begin
  select r.department_code, r.is_mercury_booking into v_r
    from public.department_routings r where r.id = new.routing_id;
  v_ledger := coalesce((select s.books_mercury_ledger from public.department_sub_reasons s
                         where s.department_code = v_r.department_code and s.code = new.sub_reason_code), false);
  if v_ledger is distinct from v_r.is_mercury_booking then
    raise exception 'MERCURY_BOOKING_MISMATCH: DEC-92: a Mercury Extraction line is booked to the mercury ledger on its own note (and only such lines)'
      using errcode = '23514';
  end if;
  if v_ledger then
    select gi.product_id into v_product from public.gs_items gi where gi.id = new.gs_item_id;
    if not rms_private.product_contains_mercury(v_product) then
      raise exception 'MERCURY_NOT_APPLICABLE: DEC-92: only mercury-bearing items go to the mercury ledger'
        using errcode = '23514';
    end if;
  end if;
  return new;
end
$$;
revoke all on function rms_private.department_routing_lines_mercury() from public, anon, authenticated;
create trigger department_routing_lines_mercury
  before insert on public.department_routing_lines
  for each row execute function rms_private.department_routing_lines_mercury();

-- Receipt lines: the system head only on a mercury booking, a mercury booking only with it.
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
-- 3. Ledger
-- ---------------------------------------------------------------------------------------------
insert into public.system_settings (key, value, category, description, source_ref)
values ('mercury.batch_threshold', '500'::jsonb, 'workflow',
        'DEC-92: pending pieces of one item type needed before the Intermediate Store RI sends them for mercury extraction (one batch = one item type).',
        'DEC-92')
on conflict (key) do nothing;

insert into public.number_series (code, name, prefix, pattern, reset_policy, fy_start_month, fy_format, start_value, is_active)
select 'MERCURY_BATCH', 'Mercury Extraction Batch', 'MXB', pattern, reset_policy, fy_start_month, fy_format, 1, true
  from public.number_series where code = 'DEPT_ROUTING'
on conflict (code) do nothing;

create table public.mercury_batches (
  id                  uuid primary key default gen_random_uuid(),
  batch_no            text not null unique,
  item_type_key       text not null,
  category_id         uuid references public.product_categories (id) on delete restrict,
  subcategory_id      uuid references public.product_subcategories (id) on delete restrict,
  item_type_label     text not null,
  qty                 integer not null check (qty > 0),
  status              text not null default 'SENT' check (status in ('SENT', 'ACKNOWLEDGED', 'RECEIVED')),
  sent_by             uuid not null default rms_private.current_actor() references public.profiles (id) on delete restrict,
  sent_at             timestamptz not null default now(),
  acknowledged_by     uuid references public.profiles (id) on delete restrict,
  acknowledged_at     timestamptz,
  grams_extracted     numeric(12, 3) check (grams_extracted is null or grams_extracted > 0),
  received_by         uuid references public.profiles (id) on delete restrict,
  received_at         timestamptz,
  grams_received      numeric(12, 3) check (grams_received is null or grams_received >= 0),
  remarks             text check (remarks is null or length(remarks) <= 500),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint mercury_batches_shape check (
    (status = 'SENT' and acknowledged_at is null and grams_extracted is null and received_at is null)
    or (status = 'ACKNOWLEDGED' and acknowledged_at is not null and grams_extracted is not null and received_at is null)
    or (status = 'RECEIVED' and acknowledged_at is not null and grams_extracted is not null
        and received_at is not null and grams_received is not null))
);
create index mercury_batches_item_type_idx on public.mercury_batches (item_type_key);
create index mercury_batches_category_idx on public.mercury_batches (category_id);
create index mercury_batches_subcategory_idx on public.mercury_batches (subcategory_id);
create index mercury_batches_sent_by_idx on public.mercury_batches (sent_by);
create index mercury_batches_ack_by_idx on public.mercury_batches (acknowledged_by);
create index mercury_batches_received_by_idx on public.mercury_batches (received_by);
comment on table public.mercury_batches is
  'DEC-92: one batch of ONE item type sent for mercury extraction: SENT (RI) -> ACKNOWLEDGED with grams extracted (Production) -> RECEIVED with grams received (RI).';

create table public.mercury_ledger_pieces (
  id                  uuid primary key default gen_random_uuid(),
  receipt_line_id     uuid not null unique references public.department_receipt_lines (id) on delete restrict,
  gs_id               uuid not null references public.goods_slips (id) on delete restrict,
  gs_item_id          uuid not null references public.gs_items (id) on delete restrict,
  product_id          uuid not null references public.products (id) on delete restrict,
  lot_id              uuid references public.stock_lots (id) on delete restrict,
  item_type_key       text not null,
  category_id         uuid references public.product_categories (id) on delete restrict,
  subcategory_id      uuid references public.product_subcategories (id) on delete restrict,
  item_type_label     text not null,
  qty                 integer not null check (qty > 0),
  booked_by           uuid references public.profiles (id) on delete restrict,
  booked_at           timestamptz not null default now(),
  batch_id            uuid references public.mercury_batches (id) on delete restrict,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
create index mercury_ledger_pieces_pending_idx on public.mercury_ledger_pieces (item_type_key) where batch_id is null;
create index mercury_ledger_pieces_batch_idx on public.mercury_ledger_pieces (batch_id);
create index mercury_ledger_pieces_gs_idx on public.mercury_ledger_pieces (gs_id);
create index mercury_ledger_pieces_item_idx on public.mercury_ledger_pieces (gs_item_id);
create index mercury_ledger_pieces_product_idx on public.mercury_ledger_pieces (product_id);
create index mercury_ledger_pieces_lot_idx on public.mercury_ledger_pieces (lot_id);
create index mercury_ledger_pieces_category_idx on public.mercury_ledger_pieces (category_id);
create index mercury_ledger_pieces_subcategory_idx on public.mercury_ledger_pieces (subcategory_id);
create index mercury_ledger_pieces_booked_by_idx on public.mercury_ledger_pieces (booked_by);
comment on table public.mercury_ledger_pieces is
  'DEC-92: pieces booked to the mercury ledger (one row per receipt line with MERCURY_PENDING); batch_id NULL = pending.';

alter table public.mercury_batches enable row level security;
alter table public.mercury_ledger_pieces enable row level security;
revoke all on public.mercury_batches from anon, authenticated;
revoke all on public.mercury_ledger_pieces from anon, authenticated;
grant select, insert, update on public.mercury_batches to rms_api;
grant select, update on public.mercury_ledger_pieces to rms_api;
select rms_private.attach_standard_triggers('public.mercury_batches');
select rms_private.attach_standard_triggers('public.mercury_ledger_pieces');

-- Booking: written by the receipt line itself (security definer: the store's receipt).
create or replace function rms_private.mercury_ledger_book()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v record;
begin
  if new.outcome_code <> 'MERCURY_PENDING' then
    return null;
  end if;
  select gi.gs_id, gi.id as gs_item_id, gi.product_id, rl.lot_id,
         p.category_id, p.subcategory_id,
         coalesce(s.name, c.name) as label,
         case when p.subcategory_id is not null then 'S:' || p.subcategory_id::text
              else 'C:' || p.category_id::text end as type_key
    into v
    from public.department_routing_lines rl
    join public.gs_items gi on gi.id = rl.gs_item_id
    join public.products p on p.id = gi.product_id
    join public.product_categories c on c.id = p.category_id
    left join public.product_subcategories s on s.id = p.subcategory_id
   where rl.id = new.routing_line_id;
  insert into public.mercury_ledger_pieces
    (receipt_line_id, gs_id, gs_item_id, product_id, lot_id, item_type_key, category_id,
     subcategory_id, item_type_label, qty, booked_by)
  values (new.id, v.gs_id, v.gs_item_id, v.product_id, v.lot_id, v.type_key, v.category_id,
          v.subcategory_id, v.label, new.quantity, rms_private.current_actor());
  return null;
end
$$;
revoke all on function rms_private.mercury_ledger_book() from public, anon, authenticated;
create trigger mercury_ledger_book
  after insert on public.department_receipt_lines
  for each row execute function rms_private.mercury_ledger_book();

create or replace function rms_private.mercury_ledger_pieces_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_batch record;
begin
  if tg_op = 'DELETE' then
    raise exception 'DEC-92: the mercury ledger is history' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' then
    if not exists (select 1 from public.department_receipt_lines rl
                    where rl.id = new.receipt_line_id and rl.outcome_code = 'MERCURY_PENDING') then
      raise exception 'DEC-92: pieces enter the mercury ledger only through a Mercury Extraction receipt' using errcode = '42501';
    end if;
    return new;
  end if;
  -- UPDATE: only pending -> a SENT batch of the same item type.
  if old.batch_id is not null or new.batch_id is null
     or (to_jsonb(new) - array['batch_id', 'updated_at']) <> (to_jsonb(old) - array['batch_id', 'updated_at']) then
    raise exception 'DEC-92: a pending ledger line only joins a batch' using errcode = '42501';
  end if;
  select b.status, b.item_type_key into v_batch from public.mercury_batches b where b.id = new.batch_id;
  if v_batch.status is distinct from 'SENT' or v_batch.item_type_key <> old.item_type_key then
    raise exception 'DEC-92: pieces join a SENT batch of their own item type' using errcode = '23514';
  end if;
  return new;
end
$$;
revoke all on function rms_private.mercury_ledger_pieces_guard() from public, anon, authenticated;
create trigger mercury_ledger_pieces_guard
  before insert or update or delete on public.mercury_ledger_pieces
  for each row execute function rms_private.mercury_ledger_pieces_guard();

create or replace function rms_private.mercury_pending_qty(p_item_type_key text)
returns integer
language sql
stable
set search_path = ''
as $$
  select coalesce(sum(qty), 0)::int from public.mercury_ledger_pieces
   where item_type_key = p_item_type_key and batch_id is null
$$;
revoke all on function rms_private.mercury_pending_qty(text) from public, anon, authenticated;
grant execute on function rms_private.mercury_pending_qty(text) to rms_api;

create or replace function rms_private.mercury_batches_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_actor     uuid := rms_private.current_actor();
  v_threshold integer;
  v_pending   integer;
begin
  if tg_op = 'DELETE' then
    raise exception 'DEC-92: a mercury batch is history' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' then
    if not coalesce(rms_private.user_holds_permission(v_actor, 'mercury_ledger', 'create'), false) then
      raise exception 'DEC-92: only the Intermediate Store RI sends a mercury extraction batch' using errcode = '42501';
    end if;
    v_threshold := coalesce((select (s.value #>> '{}')::integer from public.system_settings s
                              where s.key = 'mercury.batch_threshold'), 500);
    v_pending := rms_private.mercury_pending_qty(new.item_type_key);
    if v_pending < v_threshold then
      raise exception 'MERCURY_BELOW_THRESHOLD: DEC-92: % pc(s) of % are pending; a batch needs %',
        v_pending, new.item_type_label, v_threshold using errcode = '23514';
    end if;
    if new.qty <> v_pending then
      raise exception 'DEC-92: a batch takes every pending piece of its item type (% pc(s))', v_pending
        using errcode = '23514';
    end if;
    new.status := 'SENT';
    new.sent_by := v_actor;
    new.sent_at := now();
    new.acknowledged_by := null; new.acknowledged_at := null; new.grams_extracted := null;
    new.received_by := null; new.received_at := null; new.grams_received := null;
    return new;
  end if;
  if (to_jsonb(new) - array['status', 'acknowledged_by', 'acknowledged_at', 'grams_extracted',
                            'received_by', 'received_at', 'grams_received', 'remarks', 'updated_at'])
     <> (to_jsonb(old) - array['status', 'acknowledged_by', 'acknowledged_at', 'grams_extracted',
                               'received_by', 'received_at', 'grams_received', 'remarks', 'updated_at']) then
    raise exception 'DEC-92: a mercury batch only moves on (SENT -> ACKNOWLEDGED -> RECEIVED)' using errcode = '42501';
  end if;
  if old.status = 'SENT' and new.status = 'ACKNOWLEDGED' then
    if not coalesce(rms_private.user_holds_permission(v_actor, 'mercury_ledger', 'approve'), false) then
      raise exception 'DEC-92: Production acknowledges a mercury batch' using errcode = '42501';
    end if;
    new.acknowledged_by := v_actor;
    new.acknowledged_at := now();
    return new;
  end if;
  if old.status = 'ACKNOWLEDGED' and new.status = 'RECEIVED' then
    if not coalesce(rms_private.user_holds_permission(v_actor, 'mercury_ledger', 'create'), false) then
      raise exception 'DEC-92: the Intermediate Store RI confirms the mercury received' using errcode = '42501';
    end if;
    if new.grams_extracted is distinct from old.grams_extracted then
      raise exception 'DEC-92: the grams extracted are Production''s figure' using errcode = '42501';
    end if;
    new.received_by := v_actor;
    new.received_at := now();
    return new;
  end if;
  raise exception 'DEC-92: a mercury batch goes SENT -> ACKNOWLEDGED -> RECEIVED (not % -> %)', old.status, new.status
    using errcode = '23514';
end
$$;
revoke all on function rms_private.mercury_batches_guard() from public, anon, authenticated;
create trigger mercury_batches_guard
  before insert or update or delete on public.mercury_batches
  for each row execute function rms_private.mercury_batches_guard();

-- At commit: a batch holds exactly its qty of pieces.
create or replace function rms_private.mercury_batches_complete()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (select coalesce(sum(p.qty), 0) from public.mercury_ledger_pieces p where p.batch_id = new.id) <> new.qty then
    raise exception 'DEC-92: batch % must hold exactly % pc(s) of pending pieces', new.batch_no, new.qty
      using errcode = '23514';
  end if;
  return null;
end
$$;
revoke all on function rms_private.mercury_batches_complete() from public, anon, authenticated;
create constraint trigger mercury_batches_complete
  after insert on public.mercury_batches
  deferrable initially deferred
  for each row execute function rms_private.mercury_batches_complete();

-- ---------------------------------------------------------------------------------------------
-- 5. Permission, menu, catalogue flags
-- ---------------------------------------------------------------------------------------------
insert into public.permissions (module_code, action, description)
values
  ('mercury_ledger', 'view', 'See the mercury extraction ledger (pending, batches, grams) (DEC-92)'),
  ('mercury_ledger', 'create', 'Send a mercury extraction batch and confirm the grams received (Intermediate Store RI, DEC-92)'),
  ('mercury_ledger', 'approve', 'Acknowledge a mercury extraction batch with the grams extracted (Production, DEC-92)')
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
  'department-work', 'mercury-ledger'));

insert into public.journey_steps
  (code, label, hint, kind, screen_key, item_screen_key, queue_code, feature_code,
   perm_module, perm_action, sort_order, source_ref)
values
  ('MERCURY_LEDGER', 'Mercury Ledger',
   'Pieces waiting for mercury extraction per item type, batches sent, grams extracted and received',
   'TOOL', 'mercury-ledger', null, null, null, 'mercury_ledger', 'view', 70, 'DEC-92')
on conflict (code) do nothing;

create or replace function rms_private.apply_offline_workflow_dec92_p4()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.role_permissions (role_id, permission_id, scope)
  select r.id, p.id, 'all'
    from public.roles r
    join public.permissions p on p.module_code = 'mercury_ledger'
   where r.code = 'SUPER_ADMIN'
      or (r.code = 'ISTORE_RI' and p.action in ('view', 'create'))
      or (r.code = 'PRODUCTION_USER' and p.action in ('view', 'approve'))
      or (r.code = 'MANAGEMENT' and p.action = 'view')
  on conflict (role_id, permission_id) do nothing;

  insert into public.role_journey_steps (role_id, journey_step_id, sort_order)
  select r.id, s.id, 70
    from public.roles r cross join public.journey_steps s
   where r.code in ('ISTORE_RI', 'PRODUCTION_USER') and s.code = 'MERCURY_LEDGER'
  on conflict (role_id, journey_step_id) do nothing;

  -- The pending pieces are in RI's custody (RI sends the batches).
  update public.inventory_locations l
     set custodian_role_id = r.id
    from public.roles r
   where l.code = 'MERCURY_PENDING' and r.code = 'ISTORE_RI' and l.custodian_role_id is null;

  -- Mercury-bearing item types: every thermometer except digital, non-contact and room (spec).
  update public.product_categories set contains_mercury = true
   where code in ('ENCLOSED_OVAL', 'PRISMATIC') and not contains_mercury;
  update public.product_subcategories set contains_mercury = true
   where code in ('OVAL_THERMOMETERS', 'PRISMATIC_THERMOMETERS', 'VETERINARY_THERMOMETERS')
     and not contains_mercury;
  return true;
end
$$;
revoke all on function rms_private.apply_offline_workflow_dec92_p4() from public, anon, authenticated;

-- In-app alerts of the batch steps (catalogue + the default email template every event has; email
-- itself stays deferred, Q22).
insert into public.notification_event_types
  (code, label, description, category, default_priority, is_mandatory, source_ref, sort_order)
values
  ('MERCURY_BATCH_SENT', 'Mercury extraction batch sent',
   'DEC-92: the Intermediate Store RI sent a batch of one item type for mercury extraction.',
   'WORKFLOW', 'NORMAL', false, 'DEC-92', 620),
  ('MERCURY_BATCH_ACKNOWLEDGED', 'Mercury extraction batch acknowledged',
   'DEC-92: Production acknowledged a mercury extraction batch with the grams extracted.',
   'WORKFLOW', 'NORMAL', false, 'DEC-92', 622)
on conflict (code) do update
  set label = excluded.label, description = excluded.description, source_ref = excluded.source_ref;

insert into public.notification_templates (event_type, channel, version_no, subject, body, change_reason)
select v.event_type, 'EMAIL', 1,
       '[{app_name}] {title}',
       E'Hello {recipient_name},\n\n{title}\n\n{body}\n\nEvent: {event_label}\nPriority: {priority}\nOpen in RMS: {link}\n\n— {app_name} (automated message; manage email preferences in RMS)',
       'DEC-92 default'
  from (values ('MERCURY_BATCH_SENT'), ('MERCURY_BATCH_ACKNOWLEDGED')) as v(event_type)
 where not exists (select 1 from public.notification_templates t
                    where t.event_type = v.event_type and t.channel = 'EMAIL');

select rms_private.apply_offline_workflow_dec92_p4();
