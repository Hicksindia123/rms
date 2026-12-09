-- =============================================================================================
-- DEC-83 (user request 2026-12-09): Product Registration (Customer Service Management, phase 1).
--
-- Every unit Hicks packs gets its own QR code, bound to the QR code of its carton:
--   * product_pack_sizes  : units per carton per product (Excel template upload / screen edit).
--   * qr_batches          : one generation run (product + number of cartons). The pack size is
--                           snapshotted, so a later change never alters printed batches.
--   * qr_cartons          : carton serial (number series QR_CARTON) + a random 10-char code.
--   * qr_units            : unit serial "<carton serial>-<nnnn>" + a random 12-char code; every
--                           code is different, even for the same product. Lengths differ, so a
--                           carton code can never equal a unit code.
--   * qr_dispatches       : cartons sent to a distributor (party) against an invoice / challan /
--                           warehouse-out document; a carton is in at most one active dispatch.
--   * registration_*      : the public registration (OTP-verified mobile), its customers, OTPs,
--                           verified sessions and the page texts in each language.
--   * districts           : official districts per state for the public form (the older
--                           `stations` master mixes towns and districts; it is not changed).
--
-- Rules are enforced here (CHECKs, unique indexes, triggers with coded errors QR_* / REG_*) AND
-- in the backend services (app/modules/product_registration). No guard G-01…G-22 changes.
-- Roles and menus are seed data (seed.sql + supabase/snippets/release_20261209_dec83_*).
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- 1. Permissions
-- ---------------------------------------------------------------------------------------------
insert into public.permissions (module_code, action, description)
values
  ('qr_codes',              'view',      'See QR batches, cartons, units and pack sizes (DEC-83)'),
  ('qr_codes',              'create',    'Generate and void QR batches, download labels (DEC-83)'),
  ('qr_codes',              'configure', 'Set units per carton (pack sizes) for products (DEC-83)'),
  ('qr_dispatch',           'view',      'See carton dispatches to distributors (DEC-83)'),
  ('qr_dispatch',           'create',    'Record and cancel carton dispatches to distributors (DEC-83)'),
  ('product_registrations', 'view',      'See customer product registrations (DEC-83)'),
  ('product_registrations', 'export',    'Export product registrations as CSV, full mobile numbers (DEC-83)')
on conflict (module_code, action) do nothing;

insert into public.role_permissions (role_id, permission_id, scope)
select r.id, p.id, 'all'
  from public.roles r
  join public.permissions p on p.module_code in ('qr_codes', 'qr_dispatch', 'product_registrations')
 where r.code = 'SUPER_ADMIN'
on conflict (role_id, permission_id) do nothing;

-- ---------------------------------------------------------------------------------------------
-- 2. Number series (editable in Admin → Numbering)
-- ---------------------------------------------------------------------------------------------
insert into public.number_series (code, name, prefix, pattern, reset_policy, fy_start_month, fy_format)
values
  ('QR_BATCH',             'QR Batch',             'QRB', '{PREFIX}/{FY}/{SEQ:5}', 'YEARLY_FY', 4, 'LONG'),
  ('QR_CARTON',            'QR Carton Serial',     'C',   '{PREFIX}{SEQ:7}',       'NEVER',     4, 'LONG'),
  ('QR_DISPATCH',          'QR Carton Dispatch',   'QRD', '{PREFIX}/{FY}/{SEQ:5}', 'YEARLY_FY', 4, 'LONG'),
  ('PRODUCT_REGISTRATION', 'Product Registration', 'PR',  '{PREFIX}/{FY}/{SEQ:6}', 'YEARLY_FY', 4, 'LONG')
on conflict (code) do nothing;

-- ---------------------------------------------------------------------------------------------
-- 3. Option set: dispatch document types (labels are configuration; codes are stable)
-- ---------------------------------------------------------------------------------------------
insert into public.option_sets (code, name, description, control_type, source_kind, master_ref_type, source_ref, is_system)
values ('QR_DISPATCH_DOC_TYPE', 'Carton Dispatch Document',
        'Product Registration · Carton Dispatch · the document the cartons leave the warehouse with.',
        'dropdown', 'STATIC', null, 'DEC-83', true)
on conflict (code) do nothing;

insert into public.option_items (option_set_id, code, label, allowed_status, rule_text, next_action_text,
                                 remarks, system_behavior, required_fields, sort_order, source_ref)
select os.id, v.code, v.label, 'YES', null, null, null, null, '[]'::jsonb, v.sort_order, 'DEC-83'
  from (values
    ('TAX_INVOICE',      'Tax Invoice',      10),
    ('DELIVERY_CHALLAN', 'Delivery Challan', 20),
    ('WAREHOUSE_OUT',    'Warehouse Out',    30)
  ) as v(code, label, sort_order)
  join public.option_sets os on os.code = 'QR_DISPATCH_DOC_TYPE'
on conflict (option_set_id, code) do nothing;

-- ---------------------------------------------------------------------------------------------
-- 4. Settings (category product_registration)
-- ---------------------------------------------------------------------------------------------
insert into public.system_settings (key, value, category, description, source_ref) values
  ('qr_public_base_url', '""'::jsonb, 'product_registration',
   'Web address printed inside every QR code (e.g. https://hicks.in). It must never change once labels are printed. Empty = the API''s APP_PUBLIC_URL.', 'DEC-83'),
  ('qr_max_cartons_per_batch', '500'::jsonb, 'product_registration',
   'Most cartons one QR batch may generate.', 'DEC-83'),
  ('qr_max_units_per_batch', '100000'::jsonb, 'product_registration',
   'Most unit QR codes one batch may generate (cartons × units per carton).', 'DEC-83'),
  ('registration_languages', '["en", "hi", "ta", "te", "kn", "ml"]'::jsonb, 'product_registration',
   'Languages offered on the public registration page (labels and instructions only; answers are typed in English letters).', 'DEC-83'),
  ('registration_otp_ttl_seconds', '300'::jsonb, 'product_registration',
   'How long an OTP stays valid (seconds).', 'DEC-83'),
  ('registration_otp_max_attempts', '5'::jsonb, 'product_registration',
   'Wrong OTP entries allowed before the OTP is blocked.', 'DEC-83'),
  ('registration_otp_resend_seconds', '30'::jsonb, 'product_registration',
   'Wait before another OTP can be sent to the same mobile number (seconds).', 'DEC-83'),
  ('registration_otp_max_per_hour', '5'::jsonb, 'product_registration',
   'Most OTPs sent to one mobile number per hour.', 'DEC-83'),
  ('registration_session_minutes', '30'::jsonb, 'product_registration',
   'After an OTP is verified, more units can be registered with the same mobile for this many minutes.', 'DEC-83'),
  ('registration_consent_version', '"2026-12-09"'::jsonb, 'product_registration',
   'Version of the consent text shown on the public page; stored with every registration (DPDP Act 2023).', 'DEC-83')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------------------------
-- 5. Districts (official list per state; seeded by the next migration, editable by upload later)
-- ---------------------------------------------------------------------------------------------
create table public.districts (
  id          uuid primary key default gen_random_uuid(),
  state_id    uuid not null references public.states (id) on delete restrict,
  name        text not null check (btrim(name) <> '' and name = btrim(name)),
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  created_by  uuid default rms_private.current_actor() references public.profiles (id) on delete restrict,
  updated_at  timestamptz not null default now(),
  unique (state_id, name)
);
create index districts_state_idx on public.districts (state_id) where is_active;

-- ---------------------------------------------------------------------------------------------
-- 6. Random codes
-- ---------------------------------------------------------------------------------------------
-- Crockford base32 (no I, L, O, U): 5 random bits per character from pgcrypto, unbiased (256 % 32 = 0).
create or replace function rms_private.qr_random_token(p_len integer)
returns text
language sql
volatile
set search_path = ''
as $$
  select string_agg(substr('0123456789ABCDEFGHJKMNPQRSTVWXYZ', (get_byte(b.bytes, g.i) % 32) + 1, 1), ''
                    order by g.i)
    from (select extensions.gen_random_bytes(p_len) as bytes) b
   cross join generate_series(0, p_len - 1) as g(i)
$$;
revoke all on function rms_private.qr_random_token(integer) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 7. Pack sizes, batches, cartons, units
-- ---------------------------------------------------------------------------------------------
create table public.product_pack_sizes (
  product_id         uuid primary key references public.products (id) on delete restrict,
  units_per_carton   integer not null check (units_per_carton between 1 and 9999),
  created_at         timestamptz not null default now(),
  created_by         uuid default rms_private.current_actor() references public.profiles (id) on delete restrict,
  updated_at         timestamptz not null default now(),
  updated_by         uuid default rms_private.current_actor() references public.profiles (id) on delete restrict
);

create table public.qr_batches (
  id                 uuid primary key default gen_random_uuid(),
  batch_no           text not null unique check (btrim(batch_no) <> ''),
  product_id         uuid not null references public.products (id) on delete restrict,
  product_code       text not null,                                    -- snapshot
  product_name       text not null,                                    -- snapshot
  units_per_carton   integer not null check (units_per_carton between 1 and 9999),
  carton_count       integer not null check (carton_count >= 1),
  unit_count         integer not null check (unit_count = carton_count * units_per_carton),
  first_carton_serial text not null,
  last_carton_serial  text not null,
  status             text not null default 'ACTIVE' check (status in ('ACTIVE', 'VOID')),
  remarks            text check (remarks is null or length(remarks) <= 500),
  void_reason        text check (void_reason is null or length(btrim(void_reason)) between 3 and 500),
  voided_at          timestamptz,
  voided_by          uuid references public.profiles (id) on delete restrict,
  created_at         timestamptz not null default now(),
  created_by         uuid default rms_private.current_actor() references public.profiles (id) on delete restrict,
  updated_at         timestamptz not null default now(),
  check ((status = 'VOID') = (void_reason is not null and voided_at is not null))
);
create index qr_batches_product_idx on public.qr_batches (product_id, created_at desc);
create index qr_batches_created_idx on public.qr_batches (created_at desc);

create table public.qr_cartons (
  id           uuid primary key default gen_random_uuid(),
  batch_id     uuid not null references public.qr_batches (id) on delete restrict,
  product_id   uuid not null references public.products (id) on delete restrict,
  carton_no    integer not null check (carton_no >= 1),                -- position in the batch
  serial_no    text not null unique check (btrim(serial_no) <> '' and serial_no !~ '\s'),
  token        text not null unique check (token ~ '^[0-9A-HJKMNP-TV-Z]{10}$'),
  status       text not null default 'ACTIVE' check (status in ('ACTIVE', 'VOID')),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (batch_id, carton_no)
);
create index qr_cartons_product_idx on public.qr_cartons (product_id);

create table public.qr_units (
  id           uuid primary key default gen_random_uuid(),
  carton_id    uuid not null references public.qr_cartons (id) on delete restrict,
  batch_id     uuid not null references public.qr_batches (id) on delete restrict,
  product_id   uuid not null references public.products (id) on delete restrict,
  unit_no      integer not null check (unit_no between 1 and 9999),   -- position in the carton
  serial_no    text not null unique check (btrim(serial_no) <> '' and serial_no !~ '\s'),
  token        text not null unique check (token ~ '^[0-9A-HJKMNP-TV-Z]{12}$'),
  status       text not null default 'ACTIVE' check (status in ('ACTIVE', 'REGISTERED', 'VOID')),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (carton_id, unit_no)
);
create index qr_units_batch_idx on public.qr_units (batch_id);
create index qr_units_product_status_idx on public.qr_units (product_id, status);

-- Codes, serials and parents never change once generated (they are printed). Status moves only
-- ACTIVE → REGISTERED (by a registration) or ACTIVE → VOID (batch void); both are final.
create or replace function rms_private.qr_units_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'QR_IMMUTABLE: QR units are never deleted (void the batch instead)' using errcode = '42501';
  end if;
  if new.token is distinct from old.token or new.serial_no is distinct from old.serial_no
     or new.carton_id is distinct from old.carton_id or new.batch_id is distinct from old.batch_id
     or new.product_id is distinct from old.product_id or new.unit_no is distinct from old.unit_no then
    raise exception 'QR_IMMUTABLE: a printed QR unit cannot change its code, serial, carton or product'
      using errcode = '42501';
  end if;
  if new.status is distinct from old.status then
    if old.status <> 'ACTIVE' then
      raise exception 'QR_STATUS_FINAL: unit % is % and cannot change', old.serial_no, old.status
        using errcode = '42501';
    end if;
    if new.status = 'REGISTERED' and not exists (
         select 1 from public.product_registrations r where r.unit_id = new.id) then
      raise exception 'QR_STATUS_FINAL: unit % is registered only by a product registration', old.serial_no
        using errcode = '42501';
    end if;
  end if;
  return new;
end
$$;
revoke all on function rms_private.qr_units_guard() from public, anon, authenticated;

create or replace function rms_private.qr_cartons_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'QR_IMMUTABLE: QR cartons are never deleted (void the batch instead)' using errcode = '42501';
  end if;
  if new.token is distinct from old.token or new.serial_no is distinct from old.serial_no
     or new.batch_id is distinct from old.batch_id or new.product_id is distinct from old.product_id
     or new.carton_no is distinct from old.carton_no then
    raise exception 'QR_IMMUTABLE: a printed QR carton cannot change its code, serial, batch or product'
      using errcode = '42501';
  end if;
  if new.status is distinct from old.status then
    if old.status <> 'ACTIVE' then
      raise exception 'QR_STATUS_FINAL: carton % is % and cannot change', old.serial_no, old.status
        using errcode = '42501';
    end if;
    if exists (select 1 from public.qr_dispatch_cartons dc where dc.carton_id = new.id and dc.is_active) then
      raise exception 'QR_VOID_BLOCKED: carton % is dispatched; cancel the dispatch first', old.serial_no
        using errcode = '42501';
    end if;
    if exists (select 1 from public.qr_units u where u.carton_id = new.id and u.status = 'REGISTERED') then
      raise exception 'QR_VOID_BLOCKED: carton % has registered units', old.serial_no using errcode = '42501';
    end if;
  end if;
  return new;
end
$$;
revoke all on function rms_private.qr_cartons_guard() from public, anon, authenticated;

create or replace function rms_private.qr_batches_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'QR_IMMUTABLE: QR batches are never deleted (void instead)' using errcode = '42501';
  end if;
  if new.batch_no is distinct from old.batch_no or new.product_id is distinct from old.product_id
     or new.units_per_carton is distinct from old.units_per_carton
     or new.carton_count is distinct from old.carton_count or new.unit_count is distinct from old.unit_count
     or new.first_carton_serial is distinct from old.first_carton_serial
     or new.last_carton_serial is distinct from old.last_carton_serial then
    raise exception 'QR_IMMUTABLE: a generated batch cannot change its product, pack size or serials'
      using errcode = '42501';
  end if;
  if old.status = 'VOID' and new.status is distinct from old.status then
    raise exception 'QR_STATUS_FINAL: batch % is void', old.batch_no using errcode = '42501';
  end if;
  return new;
end
$$;
revoke all on function rms_private.qr_batches_guard() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 8. Carton dispatches to distributors
-- ---------------------------------------------------------------------------------------------
create table public.qr_dispatches (
  id              uuid primary key default gen_random_uuid(),
  dispatch_no     text not null unique check (btrim(dispatch_no) <> ''),
  party_id        uuid not null references public.parties (id) on delete restrict,
  party_code      text not null,                                       -- snapshot
  party_name      text not null,                                       -- snapshot
  doc_type_code   text not null check (doc_type_code ~ '^[A-Z][A-Z0-9_]*$'),
  doc_type_label  text not null check (btrim(doc_type_label) <> ''),   -- G-18 snapshot
  doc_no          text not null check (doc_no = btrim(doc_no) and length(doc_no) between 1 and 60),
  doc_date        date not null,
  remarks         text check (remarks is null or length(remarks) <= 500),
  carton_count    integer not null check (carton_count >= 1),
  status          text not null default 'ACTIVE' check (status in ('ACTIVE', 'CANCELLED')),
  cancel_reason   text check (cancel_reason is null or length(btrim(cancel_reason)) between 3 and 500),
  cancelled_at    timestamptz,
  cancelled_by    uuid references public.profiles (id) on delete restrict,
  created_at      timestamptz not null default now(),
  created_by      uuid default rms_private.current_actor() references public.profiles (id) on delete restrict,
  updated_at      timestamptz not null default now(),
  check ((status = 'CANCELLED') = (cancel_reason is not null and cancelled_at is not null))
);
create index qr_dispatches_party_idx on public.qr_dispatches (party_id, doc_date desc);
create index qr_dispatches_created_idx on public.qr_dispatches (created_at desc);

create table public.qr_dispatch_cartons (
  dispatch_id  uuid not null references public.qr_dispatches (id) on delete restrict,
  carton_id    uuid not null references public.qr_cartons (id) on delete restrict,
  is_active    boolean not null default true,
  created_at   timestamptz not null default now(),
  primary key (dispatch_id, carton_id)
);
-- A carton is in at most one active dispatch.
create unique index qr_dispatch_cartons_one_active on public.qr_dispatch_cartons (carton_id) where is_active;

create or replace function rms_private.qr_dispatch_cartons_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_status text;
  v_serial text;
begin
  if tg_op = 'DELETE' then
    raise exception 'QR_IMMUTABLE: dispatch lines are never deleted (cancel the dispatch)' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' then
    if new.dispatch_id is distinct from old.dispatch_id or new.carton_id is distinct from old.carton_id
       or (new.is_active and not old.is_active) then
      raise exception 'QR_IMMUTABLE: a dispatch line can only be cancelled' using errcode = '42501';
    end if;
    return new;
  end if;
  select c.status, c.serial_no into v_status, v_serial from public.qr_cartons c where c.id = new.carton_id;
  if v_status is distinct from 'ACTIVE' then
    raise exception 'QR_CARTON_VOID: carton % is void and cannot be dispatched', v_serial using errcode = '42501';
  end if;
  if exists (select 1 from public.qr_dispatch_cartons dc
              where dc.carton_id = new.carton_id and dc.is_active) then
    raise exception 'QR_ALREADY_DISPATCHED: carton % is already dispatched', v_serial using errcode = '23505';
  end if;
  return new;
end
$$;
revoke all on function rms_private.qr_dispatch_cartons_guard() from public, anon, authenticated;

create or replace function rms_private.qr_dispatches_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'QR_IMMUTABLE: dispatches are never deleted (cancel instead)' using errcode = '42501';
  end if;
  if new.dispatch_no is distinct from old.dispatch_no or new.party_id is distinct from old.party_id
     or new.doc_type_code is distinct from old.doc_type_code or new.doc_no is distinct from old.doc_no
     or new.doc_date is distinct from old.doc_date or new.carton_count is distinct from old.carton_count then
    raise exception 'QR_IMMUTABLE: a dispatch cannot be edited; cancel it and record a new one'
      using errcode = '42501';
  end if;
  if old.status = 'CANCELLED' and new.status is distinct from old.status then
    raise exception 'QR_STATUS_FINAL: dispatch % is cancelled', old.dispatch_no using errcode = '42501';
  end if;
  return new;
end
$$;
revoke all on function rms_private.qr_dispatches_guard() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 9. Customers, registrations, OTPs, verified sessions, page texts
-- ---------------------------------------------------------------------------------------------
-- Roman script only (user decision 2026-12-09): names are letters, spaces and dots.
create table public.registration_customers (
  id                  uuid primary key default gen_random_uuid(),
  mobile              text not null unique check (mobile ~ '^[6-9][0-9]{9}$'),
  full_name           text not null check (full_name ~ '^[A-Za-z][A-Za-z .]{0,78}[A-Za-z.]$'),
  state_id            uuid not null references public.states (id) on delete restrict,
  district_id         uuid not null references public.districts (id) on delete restrict,
  first_registered_at timestamptz not null default now(),
  last_registered_at  timestamptz not null default now(),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
create index registration_customers_region_idx on public.registration_customers (state_id, district_id);

create table public.product_registrations (
  id                 uuid primary key default gen_random_uuid(),
  registration_no    text not null unique check (btrim(registration_no) <> ''),
  unit_id            uuid not null unique references public.qr_units (id) on delete restrict,
  carton_id          uuid not null references public.qr_cartons (id) on delete restrict,
  batch_id           uuid not null references public.qr_batches (id) on delete restrict,
  product_id         uuid not null references public.products (id) on delete restrict,
  product_code       text not null,                                    -- snapshots
  product_name       text not null,
  unit_serial        text not null,
  carton_serial      text not null,
  customer_id        uuid not null references public.registration_customers (id) on delete restrict,
  full_name          text not null check (full_name ~ '^[A-Za-z][A-Za-z .]{0,78}[A-Za-z.]$'),
  mobile             text not null check (mobile ~ '^[6-9][0-9]{9}$'),
  state_id           uuid not null references public.states (id) on delete restrict,
  state_name         text not null,
  district_id        uuid not null references public.districts (id) on delete restrict,
  district_name      text not null,
  dispatch_id        uuid references public.qr_dispatches (id) on delete restrict,  -- distributor at registration time
  party_id           uuid references public.parties (id) on delete restrict,
  party_name         text,
  language           text not null check (language ~ '^[a-z]{2}$'),
  consent_version    text not null check (btrim(consent_version) <> ''),
  consented_at       timestamptz not null,
  client_ip          text check (client_ip is null or length(client_ip) <= 64),
  user_agent         text check (user_agent is null or length(user_agent) <= 300),
  created_at         timestamptz not null default now()
);
create index product_registrations_created_idx on public.product_registrations (created_at desc);
create index product_registrations_customer_idx on public.product_registrations (customer_id);
create index product_registrations_product_idx on public.product_registrations (product_id, created_at desc);
create index product_registrations_region_idx on public.product_registrations (state_id, district_id);
create index product_registrations_party_idx on public.product_registrations (party_id);

-- A unit is registered once (unique unit_id), only while ACTIVE; registering marks it REGISTERED.
-- Registrations are a permanent record: no update, no delete.
create or replace function rms_private.product_registrations_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_status text;
  v_serial text;
begin
  if tg_op <> 'INSERT' then
    raise exception 'REG_IMMUTABLE: a product registration cannot be changed or deleted' using errcode = '42501';
  end if;
  select u.status, u.serial_no into v_status, v_serial from public.qr_units u where u.id = new.unit_id for update;
  if v_status = 'REGISTERED' then
    raise exception 'REG_ALREADY_REGISTERED: unit % is already registered', v_serial using errcode = '23505';
  end if;
  if v_status is distinct from 'ACTIVE' then
    raise exception 'REG_UNIT_VOID: unit % is not valid for registration', v_serial using errcode = '42501';
  end if;
  return new;
end
$$;
revoke all on function rms_private.product_registrations_guard() from public, anon, authenticated;

create or replace function rms_private.product_registrations_mark_unit()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  update public.qr_units set status = 'REGISTERED' where id = new.unit_id;
  return new;
end
$$;
revoke all on function rms_private.product_registrations_mark_unit() from public, anon, authenticated;

create table public.registration_otps (
  id            uuid primary key default gen_random_uuid(),
  mobile        text not null check (mobile ~ '^[6-9][0-9]{9}$'),
  code_hash     text not null check (code_hash ~ '^[0-9a-f]{64}$'),
  expires_at    timestamptz not null,
  attempts      integer not null default 0 check (attempts >= 0),
  max_attempts  integer not null check (max_attempts >= 1),
  verified_at   timestamptz,
  channel       text not null check (channel ~ '^[A-Z][A-Z0-9_]*$'),
  client_ip     text check (client_ip is null or length(client_ip) <= 64),
  created_at    timestamptz not null default now()
);
create index registration_otps_mobile_idx on public.registration_otps (mobile, created_at desc);

create table public.registration_sessions (
  id           uuid primary key default gen_random_uuid(),
  token_hash   text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  mobile       text not null check (mobile ~ '^[6-9][0-9]{9}$'),
  otp_id       uuid not null references public.registration_otps (id) on delete restrict,
  expires_at   timestamptz not null,
  created_at   timestamptz not null default now()
);

create table public.registration_texts (
  lang        text not null check (lang ~ '^[a-z]{2}$'),
  key         text not null check (key ~ '^[a-z][a-z0-9_.]*$'),
  text        text not null check (btrim(text) <> ''),
  updated_at  timestamptz not null default now(),
  primary key (lang, key)
);

-- ---------------------------------------------------------------------------------------------
-- 10. Batch generation (one transaction; called by the backend service)
-- ---------------------------------------------------------------------------------------------
-- p_expected_units_per_carton = the pack size the admin saw; a change since then is refused
-- (QR_PACK_SIZE_CHANGED), so nobody prints a batch with a pack size they did not confirm.
create or replace function rms_private.qr_generate_batch(
  p_product_id uuid,
  p_cartons integer,
  p_expected_units_per_carton integer,
  p_remarks text
)
returns uuid
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_product     record;
  v_upc         integer;
  v_max_cartons integer;
  v_max_units   integer;
  v_batch_id    uuid;
  v_batch_no    text;
  v_carton_id   uuid;
  v_serial      text;
  v_first       text;
  v_last        text;
  v_inserted    integer;
  v_try         integer;
begin
  select p.id, p.code, p.name, p.is_active into v_product from public.products p where p.id = p_product_id;
  if not found then
    raise exception 'QR_PRODUCT_NOT_FOUND: unknown product' using errcode = 'P0002';
  end if;
  if not v_product.is_active then
    raise exception 'QR_PRODUCT_INACTIVE: product % is inactive', v_product.code using errcode = '42501';
  end if;
  select ps.units_per_carton into v_upc from public.product_pack_sizes ps
   where ps.product_id = p_product_id for share;
  if v_upc is null then
    raise exception 'QR_PACK_SIZE_MISSING: set units per carton for % first', v_product.code using errcode = '42501';
  end if;
  if p_expected_units_per_carton is distinct from v_upc then
    raise exception 'QR_PACK_SIZE_CHANGED: units per carton for % is now %', v_product.code, v_upc
      using errcode = '40001';
  end if;
  select (value #>> '{}')::integer into v_max_cartons from public.system_settings where key = 'qr_max_cartons_per_batch';
  select (value #>> '{}')::integer into v_max_units from public.system_settings where key = 'qr_max_units_per_batch';
  if p_cartons is null or p_cartons < 1 or p_cartons > coalesce(v_max_cartons, 500) then
    raise exception 'QR_BATCH_TOO_LARGE: cartons must be between 1 and %', coalesce(v_max_cartons, 500)
      using errcode = '22023';
  end if;
  if p_cartons * v_upc > coalesce(v_max_units, 100000) then
    raise exception 'QR_BATCH_TOO_LARGE: % units exceed the limit of % per batch',
      p_cartons * v_upc, coalesce(v_max_units, 100000) using errcode = '22023';
  end if;

  v_batch_no := rms_private.next_number('QR_BATCH', rms_private.business_today());
  insert into public.qr_batches (batch_no, product_id, product_code, product_name, units_per_carton,
                                 carton_count, unit_count, first_carton_serial, last_carton_serial, remarks)
  values (v_batch_no, v_product.id, v_product.code, v_product.name, v_upc,
          p_cartons, p_cartons * v_upc, '-', '-', nullif(btrim(coalesce(p_remarks, '')), ''))
  returning id into v_batch_id;

  for i in 1..p_cartons loop
    v_serial := rms_private.next_number('QR_CARTON', rms_private.business_today());
    if i = 1 then v_first := v_serial; end if;
    v_last := v_serial;
    v_carton_id := null;
    v_try := 0;
    while v_carton_id is null loop
      v_try := v_try + 1;
      if v_try > 5 then
        raise exception 'QR_TOKEN_EXHAUSTED: could not draw a unique carton code' using errcode = '40001';
      end if;
      insert into public.qr_cartons (batch_id, product_id, carton_no, serial_no, token)
      values (v_batch_id, v_product.id, i, v_serial, rms_private.qr_random_token(10))
      on conflict (token) do nothing
      returning id into v_carton_id;
    end loop;

    -- Units in series inside the carton; a (very unlikely) duplicate random code is redrawn.
    v_try := 0;
    loop
      v_try := v_try + 1;
      insert into public.qr_units (carton_id, batch_id, product_id, unit_no, serial_no, token)
      select v_carton_id, v_batch_id, v_product.id, g, v_serial || '-' || lpad(g::text, 4, '0'),
             rms_private.qr_random_token(12)
        from generate_series(1, v_upc) as g
       where not exists (select 1 from public.qr_units u where u.carton_id = v_carton_id and u.unit_no = g)
      on conflict (token) do nothing;
      select count(*) into v_inserted from public.qr_units u where u.carton_id = v_carton_id;
      exit when v_inserted = v_upc;
      if v_try >= 5 then
        raise exception 'QR_TOKEN_EXHAUSTED: could not draw unique unit codes' using errcode = '40001';
      end if;
    end loop;
  end loop;

  update public.qr_batches set first_carton_serial = v_first, last_carton_serial = v_last where id = v_batch_id;
  return v_batch_id;
end
$$;
revoke all on function rms_private.qr_generate_batch(uuid, integer, integer, text) from public, anon, authenticated;
grant execute on function rms_private.qr_generate_batch(uuid, integer, integer, text) to rms_api;

-- The batch guard allows the one-time fill of the serial range inside qr_generate_batch only
-- (placeholder '-' → real serial).
create or replace function rms_private.qr_batches_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'QR_IMMUTABLE: QR batches are never deleted (void instead)' using errcode = '42501';
  end if;
  if new.batch_no is distinct from old.batch_no or new.product_id is distinct from old.product_id
     or new.units_per_carton is distinct from old.units_per_carton
     or new.carton_count is distinct from old.carton_count or new.unit_count is distinct from old.unit_count
     or (old.first_carton_serial <> '-' and new.first_carton_serial is distinct from old.first_carton_serial)
     or (old.last_carton_serial <> '-' and new.last_carton_serial is distinct from old.last_carton_serial) then
    raise exception 'QR_IMMUTABLE: a generated batch cannot change its product, pack size or serials'
      using errcode = '42501';
  end if;
  if old.status = 'VOID' and new.status is distinct from old.status then
    raise exception 'QR_STATUS_FINAL: batch % is void', old.batch_no using errcode = '42501';
  end if;
  return new;
end
$$;
revoke all on function rms_private.qr_batches_guard() from public, anon, authenticated;

-- Void a whole batch (misprint): refused once any carton is dispatched or any unit registered.
create or replace function rms_private.qr_void_batch(p_batch_id uuid, p_reason text)
returns void
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_status text;
  v_no     text;
begin
  select b.status, b.batch_no into v_status, v_no from public.qr_batches b where b.id = p_batch_id for update;
  if not found then
    raise exception 'QR_BATCH_NOT_FOUND: unknown batch' using errcode = 'P0002';
  end if;
  if v_status <> 'ACTIVE' then
    raise exception 'QR_STATUS_FINAL: batch % is already void', v_no using errcode = '42501';
  end if;
  if exists (select 1 from public.qr_dispatch_cartons dc join public.qr_cartons c on c.id = dc.carton_id
              where c.batch_id = p_batch_id and dc.is_active) then
    raise exception 'QR_VOID_BLOCKED: batch % has dispatched cartons; cancel those dispatches first', v_no
      using errcode = '42501';
  end if;
  if exists (select 1 from public.qr_units u where u.batch_id = p_batch_id and u.status = 'REGISTERED') then
    raise exception 'QR_VOID_BLOCKED: batch % has registered units', v_no using errcode = '42501';
  end if;
  update public.qr_units set status = 'VOID' where batch_id = p_batch_id and status = 'ACTIVE';
  update public.qr_cartons set status = 'VOID' where batch_id = p_batch_id and status = 'ACTIVE';
  update public.qr_batches
     set status = 'VOID', void_reason = btrim(p_reason), voided_at = now(), voided_by = rms_private.current_actor()
   where id = p_batch_id;
end
$$;
revoke all on function rms_private.qr_void_batch(uuid, text) from public, anon, authenticated;
grant execute on function rms_private.qr_void_batch(uuid, text) to rms_api;

-- ---------------------------------------------------------------------------------------------
-- 11. Triggers, RLS, grants, audit. Business data flows through the API (rms_api) only.
-- ---------------------------------------------------------------------------------------------
create trigger qr_units_guard before update or delete on public.qr_units
  for each row execute function rms_private.qr_units_guard();
create trigger qr_cartons_guard before update or delete on public.qr_cartons
  for each row execute function rms_private.qr_cartons_guard();
create trigger qr_batches_guard before update or delete on public.qr_batches
  for each row execute function rms_private.qr_batches_guard();
create trigger qr_dispatches_guard before update or delete on public.qr_dispatches
  for each row execute function rms_private.qr_dispatches_guard();
create trigger qr_dispatch_cartons_guard before insert or update or delete on public.qr_dispatch_cartons
  for each row execute function rms_private.qr_dispatch_cartons_guard();
create trigger product_registrations_guard before insert or update or delete on public.product_registrations
  for each row execute function rms_private.product_registrations_guard();
create trigger product_registrations_mark_unit after insert on public.product_registrations
  for each row execute function rms_private.product_registrations_mark_unit();

alter table public.districts               enable row level security;
alter table public.product_pack_sizes      enable row level security;
alter table public.qr_batches              enable row level security;
alter table public.qr_cartons              enable row level security;
alter table public.qr_units                enable row level security;
alter table public.qr_dispatches           enable row level security;
alter table public.qr_dispatch_cartons     enable row level security;
alter table public.registration_customers  enable row level security;
alter table public.product_registrations   enable row level security;
alter table public.registration_otps       enable row level security;
alter table public.registration_sessions   enable row level security;
alter table public.registration_texts      enable row level security;

revoke all on public.districts, public.product_pack_sizes, public.qr_batches, public.qr_cartons,
              public.qr_units, public.qr_dispatches, public.qr_dispatch_cartons,
              public.registration_customers, public.product_registrations, public.registration_otps,
              public.registration_sessions, public.registration_texts
  from anon, authenticated;

grant select, insert, update on public.districts              to rms_api;
grant select, insert, update on public.product_pack_sizes     to rms_api;
grant select, insert, update on public.qr_batches             to rms_api;
grant select, insert, update on public.qr_cartons             to rms_api;
grant select, insert, update on public.qr_units               to rms_api;
grant select, insert, update on public.qr_dispatches          to rms_api;
grant select, insert, update on public.qr_dispatch_cartons    to rms_api;
grant select, insert, update on public.registration_customers to rms_api;
grant select, insert         on public.product_registrations  to rms_api;
grant select, insert, update on public.registration_otps      to rms_api;
grant select, insert         on public.registration_sessions  to rms_api;
grant select, insert, update on public.registration_texts     to rms_api;

-- Audited (G-17): masters, batches, dispatches, customers, registrations. Not audited: the bulk
-- code rows (thousands per batch; their batch row is audited and they are immutable), OTPs and
-- sessions (hashes only, short-lived).
select rms_private.attach_standard_triggers('public.districts');
select rms_private.attach_standard_triggers('public.product_pack_sizes');
select rms_private.attach_standard_triggers('public.qr_batches');
select rms_private.attach_standard_triggers('public.qr_dispatches');
select rms_private.attach_standard_triggers('public.registration_customers');
select rms_private.attach_standard_triggers('public.product_registrations');
select rms_private.attach_standard_triggers('public.registration_texts');
select rms_private.attach_standard_triggers('public.qr_cartons', false);
select rms_private.attach_standard_triggers('public.qr_units', false);

-- ---------------------------------------------------------------------------------------------
-- 12. Journey catalogue (menus per role: seed + release snippet)
-- ---------------------------------------------------------------------------------------------
alter table public.journey_steps drop constraint if exists journey_steps_screen_key_check;
alter table public.journey_steps add constraint journey_steps_screen_key_check check (screen_key in (
  'journey-queue', 'gs-new', 'gs-list', 'dashboard', 'pendencies',
  'container-audit', 'reports', 'audit', 'custody', 'inventory', 'store-issues',
  'servicing', 'batteries', 'dismantling', 'scrap', 'credit-notes', 'approvals',
  'dispatch-queue', 'department-routing', 'department-receiving', 'department-issue',
  'accounts-entry', 'accounts-docs', 'dispatch-slips', 'transfer-slips', 'transfer-slip-acks',
  'store-routing', 'store-receiving', 'store-analysis', 'management-approval',
  'ecom-return-new', 'ecom-returns', 'ecom-tickets',
  'ecom-portal-check', 'ecom-unboxing', 'ecom-store-receipts', 'ecom-action-sheets',
  'qr-codes', 'qr-dispatch', 'product-registrations'));

insert into public.journey_steps
  (code, label, hint, kind, screen_key, item_screen_key, queue_code, feature_code,
   perm_module, perm_action, sort_order, source_ref)
values
  ('QR_CODES', 'QR Codes', 'Pack sizes, generate carton and unit QR codes, labels, lookup',
   'TOOL', 'qr-codes', null, null, null, 'qr_codes', 'view', 300, 'DEC-83'),
  ('QR_DISPATCH', 'Carton Dispatch', 'Record the cartons sent to each distributor',
   'TOOL', 'qr-dispatch', null, null, null, 'qr_dispatch', 'view', 310, 'DEC-83'),
  ('PRODUCT_REGISTRATIONS', 'Product Registrations', 'Customer registrations by customer, region, product and distributor',
   'TOOL', 'product-registrations', null, null, null, 'product_registrations', 'view', 320, 'DEC-83')
on conflict (code) do nothing;
