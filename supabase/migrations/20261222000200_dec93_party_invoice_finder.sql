-- =============================================================================================
-- DEC-93 (user request 2026-12-22): Party Invoice Finder for the Accounts Department.
--
-- A read-only copy of the Google Sheet "Item wise" worksheet (one row per invoice product line) so
-- Accounts can search a party, see every historical invoice line and calculate a credit-note
-- amount = entered quantity x the line's original Rate (calculation helper only: nothing here posts
-- a credit note, moves stock or changes any goods slip; the Google Sheet is never written).
--
-- 1. Setting invoice_finder.source: which spreadsheet + worksheet (gid) to read and the source
--    column names (rule e: configuration, editable in Admin -> Settings, never code).
-- 2. Tables invoice_finder_imports (one row per refresh / upload; exactly one ACTIVE) and
--    invoice_finder_lines / invoice_finder_parties (the ACTIVE import's data). A refresh replaces
--    the dataset in ONE transaction (readers never see a half-loaded dataset).
--    Only the columns the finder needs are stored: the sheet's cost / GP / transport columns are
--    never imported.
-- 3. Permission invoice_finder.view / create (= refresh / import the dataset) + menu step INVOICE_FINDER (Accounts, E-Commerce
--    Accounts; Super Admin passes every permission check).
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- 1. Setting
-- ---------------------------------------------------------------------------------------------
insert into public.system_settings (key, value, category, description, source_ref)
values ('invoice_finder.source',
        jsonb_build_object(
          'spreadsheet_id', '1wO5t7pstFFQXK8A6mFEZwBRAvJuA9d9J0UftvPC9ugo',
          'gid', '248957347',
          'sheet_name', 'Item wise',
          'columns', jsonb_build_object(
            'bill_no', 'Bill No.',
            'bill_date', 'Bill Date',
            'bill_amount', 'Bill Amount',
            'party_name', 'Client Name',
            'product_name', 'Product',
            'quantity', 'Quantity',
            'rate', 'Rate',
            'discount', 'Discount',
            'line_value', 'Total value of order')),
        'integration',
        'DEC-93: Party Invoice Finder data source. The Google Sheet (spreadsheet_id + worksheet gid) is read as CSV through its "anyone with the link" export, read-only; columns = the source column heading of each field. bill_amount, discount and line_value are optional.',
        'DEC-93')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------------------------
-- 2. Tables
-- ---------------------------------------------------------------------------------------------
create table public.invoice_finder_imports (
  id               uuid primary key default gen_random_uuid(),
  source           text not null check (source in ('GOOGLE_SHEET', 'CSV_UPLOAD')),
  source_ref       text not null check (length(source_ref) between 1 and 300),
  status           text not null default 'ACTIVE' check (status in ('ACTIVE', 'SUPERSEDED')),
  content_sha256   text not null check (content_sha256 ~ '^[0-9a-f]{64}$'),
  rows_read        integer not null check (rows_read >= 0),
  lines_imported   integer not null check (lines_imported >= 0 and lines_imported <= rows_read),
  rows_rejected    integer not null check (rows_rejected >= 0),
  party_count      integer not null check (party_count >= 0),
  invoice_count    integer not null check (invoice_count >= 0),
  -- flag code -> number of lines carrying it (RATE_MISSING, DUPLICATE_ROW, INV_MULTI_PARTY, ...)
  issue_counts     jsonb not null default '{}'::jsonb check (jsonb_typeof(issue_counts) = 'object'),
  -- the first rejected source rows: [{row, reason}] (the import never drops a row silently)
  rejected_sample  jsonb not null default '[]'::jsonb check (jsonb_typeof(rejected_sample) = 'array'),
  imported_by      uuid not null default rms_private.current_actor() references public.profiles (id) on delete restrict,
  imported_at      timestamptz not null default now(),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint invoice_finder_imports_counts check (lines_imported + rows_rejected = rows_read)
);
create unique index invoice_finder_imports_one_active on public.invoice_finder_imports (status)
  where status = 'ACTIVE';
create index invoice_finder_imports_imported_by_idx on public.invoice_finder_imports (imported_by);
comment on table public.invoice_finder_imports is
  'DEC-93: one row per load of the invoice dataset (Google Sheet refresh or CSV upload); exactly one ACTIVE, older ones SUPERSEDED (history kept, their lines deleted).';

create table public.invoice_finder_lines (
  id             bigint generated always as identity primary key,
  import_id      uuid not null references public.invoice_finder_imports (id) on delete cascade,
  -- Stable line identifier: the source has no line id, so sha256 of the row's invoice fields
  -- (bill no, bill date, party, product, qty, rate, discount, line value) + its occurrence number
  -- among identical rows. The same source row keeps its key across refreshes.
  line_key       text not null check (line_key ~ '^[0-9a-f]{24}-[0-9]+$'),
  source_row     integer not null check (source_row >= 2),   -- sheet row number (row 1 = headings)
  bill_no        text not null check (length(bill_no) between 1 and 200),
  bill_date      date not null,
  bill_amount    numeric(16, 2),
  party_name     text not null check (length(party_name) between 1 and 300),
  -- upper case, single spaces: the search / grouping key (case and spacing only, never fuzzy)
  party_key      text not null check (length(party_key) between 1 and 300),
  product_name   text not null check (length(product_name) between 1 and 300),
  quantity       numeric(16, 3) not null check (quantity > 0),
  rate           numeric(18, 7) check (rate is null or rate >= 0),
  discount_pct   numeric(7, 3) check (discount_pct is null or (discount_pct >= 0 and discount_pct <= 100)),
  line_value     numeric(18, 2),
  flags          text[] not null default '{}'::text[],
  unique (import_id, line_key),
  unique (import_id, source_row)
);
create index invoice_finder_lines_party_idx
  on public.invoice_finder_lines (import_id, party_key, bill_date desc, bill_no, source_row);
create index invoice_finder_lines_bill_idx on public.invoice_finder_lines (import_id, bill_no);
comment on table public.invoice_finder_lines is
  'DEC-93: invoice product lines of an import (read-only copy of the sheet); rate is the line''s original Rate (null = not available in the source).';

create table public.invoice_finder_parties (
  import_id      uuid not null references public.invoice_finder_imports (id) on delete cascade,
  party_key      text not null,
  party_name     text not null,                 -- the most used spelling in the source
  name_variants  text[] not null default '{}',  -- other spellings (case / spacing only)
  invoice_count  integer not null check (invoice_count > 0),
  line_count     integer not null check (line_count > 0),
  first_bill_date date not null,
  last_bill_date  date not null,
  primary key (import_id, party_key)
);
comment on table public.invoice_finder_parties is
  'DEC-93: parties of an import (one row per party_key) for the party search.';

alter table public.invoice_finder_imports enable row level security;
alter table public.invoice_finder_lines enable row level security;
alter table public.invoice_finder_parties enable row level security;
revoke all on public.invoice_finder_imports from anon, authenticated;
revoke all on public.invoice_finder_lines from anon, authenticated;
revoke all on public.invoice_finder_parties from anon, authenticated;
grant select, insert, update on public.invoice_finder_imports to rms_api;
grant select, insert, delete on public.invoice_finder_lines to rms_api;
grant select, insert, delete on public.invoice_finder_parties to rms_api;
-- The schema's default privileges give rms_api every table right: take back what the finder never
-- does (lines / parties are replaced by the next import, never edited; imports are history).
revoke update on public.invoice_finder_lines, public.invoice_finder_parties from rms_api;
revoke delete on public.invoice_finder_imports from rms_api;
-- The import row is audited (G-17). The lines are a bulk copy of an external read-only source
-- (~30k rows per refresh): row-level audit would add ~30k audit rows per refresh, so the import
-- row (who, when, source, content hash, counts) is the audit record of the whole dataset.
select rms_private.attach_standard_triggers('public.invoice_finder_imports');

-- ---------------------------------------------------------------------------------------------
-- 3. Permission + menu
-- ---------------------------------------------------------------------------------------------
insert into public.permissions (module_code, action, description)
values ('invoice_finder', 'view',
        'Party Invoice Finder: search a party, see its historical invoice lines and calculate credit-note amounts (DEC-93)'),
       ('invoice_finder', 'create',
        'Party Invoice Finder: refresh the invoice dataset from the Google Sheet or a CSV upload (DEC-93)')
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
  'department-work', 'mercury-ledger', 'offline-ledgers', 'ac-action-sheet', 'invoice-finder'));

insert into public.journey_steps
  (code, label, hint, kind, screen_key, item_screen_key, queue_code, feature_code,
   perm_module, perm_action, sort_order, source_ref)
values
  ('INVOICE_FINDER', 'Party Invoice Finder',
   'Search a party, find the invoice line and calculate the credit-note amount from its original rate',
   'TOOL', 'invoice-finder', null, null, null, 'invoice_finder', 'view', 75, 'DEC-93')
on conflict (code) do nothing;

create or replace function rms_private.apply_invoice_finder_dec93()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.role_permissions (role_id, permission_id, scope)
  select r.id, p.id, 'all'
    from public.roles r
    join public.permissions p on p.module_code = 'invoice_finder'
   where r.code in ('SUPER_ADMIN', 'ACCOUNTS', 'ECOM_ACCOUNTS')
  on conflict (role_id, permission_id) do nothing;
  insert into public.role_journey_steps (role_id, journey_step_id, sort_order)
  select r.id, s.id, 75
    from public.roles r cross join public.journey_steps s
   where r.code in ('ACCOUNTS', 'ECOM_ACCOUNTS') and s.code = 'INVOICE_FINDER'
  on conflict (role_id, journey_step_id) do nothing;
  return true;
end
$$;
revoke all on function rms_private.apply_invoice_finder_dec93() from public, anon, authenticated;

select rms_private.apply_invoice_finder_dec93();
