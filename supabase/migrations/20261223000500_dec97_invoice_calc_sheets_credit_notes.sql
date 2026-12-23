-- =============================================================================================
-- DEC-97 (user request + answers 2026-12-23): Party Invoice Finder -> Calculation Sheet -> Credit
-- Note.
--
-- 1. Accounts tick invoice lines that have a credit-note qty (kept in the browser across the
--    party's invoices) and "Generate Calculation Sheet": invoice_calc_sheets (number series
--    INVOICE_CALC_SHEET, CS/<FY>/nnnnn) + invoice_calc_sheet_lines. The SERVER recomputes every
--    amount from the active invoice data (net rate after the line discount, DEC-93; GST % of the
--    line or the one Accounts set). Taxable and GST are shown separately (user answer). Sheets and
--    their lines are insert-only; a deferred check proves the totals equal the lines.
-- 2. "Issue CN" in one click: invoice_finder_credit_notes (standalone: party + sheet, no goods
--    slip - user answer), one per sheet, CN No. unique (case-insensitive), CN Date. The value is
--    pre-filled with the sheet's TAXABLE total (user answer); Accounts may enter another value,
--    then a reason is required (user answer). sheet_value is copied from the sheet by the DB
--    (never trusted from the client); is_value_modified / value_difference are generated. The
--    Admin Panel lists them (Credit Notes from Calculation Sheets).
-- 3. Print template INVOICE_CALC_SHEET (title, sections, signatures: configuration, rule e) for
--    the server-side PDF.
-- Permissions: generating sheets and issuing CNs = invoice_finder.edit (ACCOUNTS, ECOM_ACCOUNTS,
-- SUPER_ADMIN, DEC-93); reading sheets = invoice_finder.view. No guard G-01...G-23 is weakened.
-- =============================================================================================

insert into public.number_series (code, name, prefix, pattern, reset_policy, fy_start_month, fy_format, start_value, is_active)
select 'INVOICE_CALC_SHEET', 'Invoice Finder Calculation Sheet', 'CS', pattern, reset_policy,
       fy_start_month, fy_format, 1, true
  from public.number_series where code = 'DEPT_ROUTING'
on conflict (code) do nothing;

-- ---------------------------------------------------------------------------------------------
-- 1. Calculation sheets
-- ---------------------------------------------------------------------------------------------
create table public.invoice_calc_sheets (
  id                 uuid primary key default gen_random_uuid(),
  sheet_no           text not null unique,
  party_key          text not null check (length(party_key) between 1 and 300),
  party_name         text not null check (length(party_name) between 1 and 300),
  import_id          uuid not null references public.invoice_finder_imports (id) on delete restrict,
  line_count         integer not null check (line_count between 1 and 500),
  total_qty          integer not null check (total_qty > 0),
  taxable_amount     numeric(14, 2) not null check (taxable_amount > 0),
  gst_amount         numeric(14, 2) not null check (gst_amount >= 0),
  total_amount       numeric(14, 2) not null,
  gst_missing_lines  integer not null default 0 check (gst_missing_lines >= 0),
  remarks            text check (remarks is null or length(remarks) <= 500),
  created_at         timestamptz not null default now(),
  created_by         uuid not null default rms_private.current_actor()
                       references public.profiles (id) on delete restrict,
  constraint invoice_calc_sheets_total check (total_amount = taxable_amount + gst_amount)
);
create index invoice_calc_sheets_party_idx on public.invoice_calc_sheets (party_key, created_at desc);
create index invoice_calc_sheets_created_by_idx on public.invoice_calc_sheets (created_by);
create index invoice_calc_sheets_import_idx on public.invoice_calc_sheets (import_id);
comment on table public.invoice_calc_sheets is
  'DEC-97: credit-note calculation sheet of a party from the Party Invoice Finder (amounts computed by the server, insert-only).';

create table public.invoice_calc_sheet_lines (
  id               uuid primary key default gen_random_uuid(),
  sheet_id         uuid not null references public.invoice_calc_sheets (id) on delete restrict,
  line_no          integer not null check (line_no > 0),
  line_key         text not null check (line_key ~ '^[0-9a-f]{24}-[0-9]+$'),
  bill_no          text not null,
  bill_date        date not null,
  product_name     text not null,
  invoice_qty      numeric(18, 4) not null,
  cn_qty           integer not null check (cn_qty > 0),
  rate             numeric(18, 7) not null check (rate > 0),
  discount_pct     numeric(9, 4),
  net_rate         numeric(18, 7) not null check (net_rate >= 0),
  taxable_amount   numeric(14, 2) not null check (taxable_amount >= 0),
  gst_pct          numeric(5, 2) check (gst_pct is null or gst_pct between 0 and 100),
  gst_basis        text check (gst_basis is null or gst_basis in ('BILL', 'LEARNED', 'MANUAL')),
  gst_amount       numeric(14, 2) check (gst_amount is null or gst_amount >= 0),
  total_amount     numeric(14, 2) not null,
  qty_above_invoice boolean not null default false,
  constraint invoice_calc_sheet_lines_line_no_key unique (sheet_id, line_no),
  constraint invoice_calc_sheet_lines_line_key unique (sheet_id, line_key),
  constraint invoice_calc_sheet_lines_gst check ((gst_pct is null) = (gst_amount is null)),
  constraint invoice_calc_sheet_lines_total
    check (total_amount = taxable_amount + coalesce(gst_amount, 0))
);
create index invoice_calc_sheet_lines_sheet_idx on public.invoice_calc_sheet_lines (sheet_id);
comment on table public.invoice_calc_sheet_lines is
  'DEC-97: one invoice line of a calculation sheet: CN qty x net rate (snapshot of the invoice line at generation).';

alter table public.invoice_calc_sheets enable row level security;
alter table public.invoice_calc_sheet_lines enable row level security;
revoke all on public.invoice_calc_sheets, public.invoice_calc_sheet_lines from anon, authenticated;
grant select, insert on public.invoice_calc_sheets, public.invoice_calc_sheet_lines to rms_api;
select rms_private.attach_standard_triggers('public.invoice_calc_sheets');
select rms_private.attach_standard_triggers('public.invoice_calc_sheet_lines');

-- Insert-only, whatever the client (G-17 style).
create or replace function rms_private.invoice_calc_sheets_immutable()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'DEC-97: a calculation sheet is never changed or deleted; generate a new one'
    using errcode = '42501';
end
$$;
revoke all on function rms_private.invoice_calc_sheets_immutable() from public, anon, authenticated;
create trigger invoice_calc_sheets_immutable
  before update or delete on public.invoice_calc_sheets
  for each row execute function rms_private.invoice_calc_sheets_immutable();
create trigger invoice_calc_sheet_lines_immutable
  before update or delete on public.invoice_calc_sheet_lines
  for each row execute function rms_private.invoice_calc_sheets_immutable();

-- At commit: the sheet's figures are exactly the sum of its lines.
create or replace function rms_private.invoice_calc_sheets_totals_check()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v record;
begin
  select count(*)::int as n, coalesce(sum(cn_qty), 0)::int as qty,
         coalesce(sum(taxable_amount), 0) as taxable, coalesce(sum(gst_amount), 0) as gst,
         count(*) filter (where gst_pct is null)::int as missing
    into v
    from public.invoice_calc_sheet_lines where sheet_id = new.id;
  if v.n <> new.line_count or v.qty <> new.total_qty or v.taxable <> new.taxable_amount
     or v.gst <> new.gst_amount or v.missing <> new.gst_missing_lines then
    raise exception 'DEC-97: calculation sheet % does not add up to its lines', new.sheet_no
      using errcode = '23514';
  end if;
  return null;
end
$$;
revoke all on function rms_private.invoice_calc_sheets_totals_check() from public, anon, authenticated;
create constraint trigger invoice_calc_sheets_totals_check
  after insert on public.invoice_calc_sheets
  deferrable initially deferred
  for each row execute function rms_private.invoice_calc_sheets_totals_check();

-- ---------------------------------------------------------------------------------------------
-- 2. Credit notes from calculation sheets
-- ---------------------------------------------------------------------------------------------
create table public.invoice_finder_credit_notes (
  id                 uuid primary key default gen_random_uuid(),
  sheet_id           uuid not null unique references public.invoice_calc_sheets (id) on delete restrict,
  cn_no              text not null check (length(btrim(cn_no)) between 1 and 60),
  cn_date            date not null,
  sheet_value        numeric(14, 2) not null,
  cn_value           numeric(14, 2) not null check (cn_value > 0),
  is_value_modified  boolean generated always as (cn_value <> sheet_value) stored,
  value_difference   numeric(14, 2) generated always as (cn_value - sheet_value) stored,
  override_reason    text check (override_reason is null or length(btrim(override_reason)) between 3 and 500),
  created_at         timestamptz not null default now(),
  created_by         uuid not null default rms_private.current_actor()
                       references public.profiles (id) on delete restrict,
  constraint invoice_finder_credit_notes_reason
    check (cn_value = sheet_value or override_reason is not null)
);
create unique index invoice_finder_credit_notes_cn_no_key
  on public.invoice_finder_credit_notes (upper(btrim(cn_no)));
create index invoice_finder_credit_notes_created_idx on public.invoice_finder_credit_notes (created_at desc);
create index invoice_finder_credit_notes_created_by_idx on public.invoice_finder_credit_notes (created_by);
comment on table public.invoice_finder_credit_notes is
  'DEC-97: credit note issued from a calculation sheet (standalone); a value other than the sheet''s taxable total needs a reason and is listed in the Admin Panel.';

alter table public.invoice_finder_credit_notes enable row level security;
revoke all on public.invoice_finder_credit_notes from anon, authenticated;
grant select, insert on public.invoice_finder_credit_notes to rms_api;
select rms_private.attach_standard_triggers('public.invoice_finder_credit_notes');

-- The sheet value comes from the sheet (taxable total), never from the client; insert-only.
create or replace function rms_private.invoice_finder_credit_notes_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op <> 'INSERT' then
    raise exception 'DEC-97: an issued credit note is never changed or deleted' using errcode = '42501';
  end if;
  select s.taxable_amount into new.sheet_value
    from public.invoice_calc_sheets s where s.id = new.sheet_id;
  if new.sheet_value is null then
    raise exception 'DEC-97: unknown calculation sheet' using errcode = '23503';
  end if;
  new.cn_no := btrim(new.cn_no);
  if new.cn_value = new.sheet_value then
    new.override_reason := null;
  elsif new.override_reason is null or length(btrim(new.override_reason)) < 3 then
    raise exception 'CN_VALUE_REASON_REQUIRED: the CN value differs from the sheet value %; give a reason (DEC-97)',
      new.sheet_value using errcode = '23514';
  end if;
  return new;
end
$$;
revoke all on function rms_private.invoice_finder_credit_notes_guard() from public, anon, authenticated;
create trigger invoice_finder_credit_notes_guard
  before insert or update or delete on public.invoice_finder_credit_notes
  for each row execute function rms_private.invoice_finder_credit_notes_guard();

-- ---------------------------------------------------------------------------------------------
-- 3. Print template
-- ---------------------------------------------------------------------------------------------
alter table public.print_templates drop constraint print_templates_code_check;
alter table public.print_templates add constraint print_templates_code_check check (code = any (array[
  'REPLACEMENT_SLIP', 'GS_TAG', 'CN_SUMMARY', 'TRANSFER_NOTE', 'STORE_ISSUE', 'AC_ACTIONS_SLIP',
  'DISPATCH_SLIP', 'TRANSFER_SLIP', 'INVOICE_CALC_SHEET']));

insert into public.print_templates (code, name, version_no, layout, status, snapshot, published_at)
select 'INVOICE_CALC_SHEET', 'Credit Note Calculation Sheet', 1, l, 'PUBLISHED', l, now()
  from (select jsonb_build_object(
          'header_title', coalesce((select value #>> '{}' from public.system_settings
                                     where key = 'branding_company_name'),
                                   'HICKS THERMOMETERS (INDIA) LIMITED'),
          'header_subtitle', 'Credit Note Calculation Sheet',
          'paper_size', 'A4',
          'orientation', 'landscape',
          'show_logo', true,
          'sections', jsonb_build_array(
            jsonb_build_object('id', 'sheet', 'title', 'Calculation Sheet'),
            jsonb_build_object('id', 'credit_note', 'title', 'Credit Note'),
            jsonb_build_object('id', 'items', 'title', 'Items')),
          'signature_blocks', jsonb_build_array(
            jsonb_build_object('label', 'Prepared By', 'role', 'Accounts'),
            jsonb_build_object('label', 'Checked By', 'role', 'Accounts'),
            jsonb_build_object('label', 'Approved By', 'role', 'Management')),
          'footer_text',
          'Amounts = credit-note qty x net rate (invoice rate less the line discount); GST shown separately. Computer generated.'
        ) as l) t
 where not exists (select 1 from public.print_templates where code = 'INVOICE_CALC_SHEET');
