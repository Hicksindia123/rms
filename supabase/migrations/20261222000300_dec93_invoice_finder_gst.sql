-- =============================================================================================
-- DEC-93 GST (user request 2026-12-22): tax details on the Party Invoice Finder.
--
-- The invoice sheet has no GST column: Rate and the line value are before tax; only the invoice's
-- Bill Amount includes GST, and only on some bills. The import LEARNS the GST % per product and
-- per GST period from those bills (Bill Amount / sum of the line values = 1 + GST%, a configured
-- slab within the round-off tolerance; a bill with several products teaches the rate of its one
-- product still unknown). The periods start at the configured rate-change dates (default the GST
-- rate cut of 22 Sep 2025). Accounts enter the GST % of a product + period that cannot be learned
-- (or override a learned one) in invoice_finder_gst_rates (user decision: GST % per product in
-- RMS). Calculation helper only: nothing is posted.
--
-- 1. Setting invoice_finder.gst (rate-change dates, slabs, tolerance): configuration (rule e).
-- 2. invoice_finder_lines: product_key, gst_period_start, gst_pct + gst_basis (BILL = this line's
--    own bill shows it, LEARNED = other bills of the same product + period).
-- 3. Table invoice_finder_gst_rates (manual GST % per product + period, audited).
-- 4. Permission invoice_finder.edit (maintain the GST rates): Accounts, E-Commerce Accounts.
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- 1. Setting
-- ---------------------------------------------------------------------------------------------
insert into public.system_settings (key, value, category, description, source_ref)
values ('invoice_finder.gst',
        jsonb_build_object(
          'rate_change_dates', jsonb_build_array('2025-09-22'),
          'slabs', jsonb_build_array('5', '12', '18', '28', '40'),
          'tolerance_rupees', '1'),
        'integration',
        'DEC-93: GST on the Party Invoice Finder. rate_change_dates = first day of each GST period (a product may have another GST % in each period); slabs = the GST % a Bill Amount may show over its lines; tolerance_rupees = round-off allowed when matching a slab.',
        'DEC-93')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------------------------
-- 2. Lines
-- ---------------------------------------------------------------------------------------------
alter table public.invoice_finder_lines
  add column product_key      text,
  add column gst_period_start date,                -- null = the period before the first change date
  add column gst_pct          numeric(5, 2) check (gst_pct is null or (gst_pct >= 0 and gst_pct <= 100)),
  add column gst_basis        text check (gst_basis in ('BILL', 'LEARNED'));
update public.invoice_finder_lines
   set product_key = upper(regexp_replace(btrim(product_name), '\s+', ' ', 'g'))
 where product_key is null;
alter table public.invoice_finder_lines
  alter column product_key set not null,
  add constraint invoice_finder_lines_product_key_check check (length(product_key) between 1 and 300),
  add constraint invoice_finder_lines_gst_basis check ((gst_pct is null) = (gst_basis is null));
create index invoice_finder_lines_product_idx
  on public.invoice_finder_lines (import_id, product_key, gst_period_start);
comment on column public.invoice_finder_lines.gst_pct is
  'DEC-93: GST % learned from the Bill Amounts (BILL = own bill, LEARNED = same product + period); null = not known (Accounts may set it in invoice_finder_gst_rates).';

-- ---------------------------------------------------------------------------------------------
-- 3. Manual GST % per product + period
-- ---------------------------------------------------------------------------------------------
create table public.invoice_finder_gst_rates (
  id            uuid primary key default gen_random_uuid(),
  product_key   text not null check (length(product_key) between 1 and 300),
  product_name  text not null check (length(product_name) between 1 and 300),
  period_start  date,                                  -- null = before the first change date
  gst_pct       numeric(5, 2) not null check (gst_pct >= 0 and gst_pct <= 100),
  created_by    uuid default rms_private.current_actor() references public.profiles (id) on delete restrict,
  updated_by    uuid default rms_private.current_actor() references public.profiles (id) on delete restrict,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint invoice_finder_gst_rates_one unique nulls not distinct (product_key, period_start)
);
create index invoice_finder_gst_rates_created_by_idx on public.invoice_finder_gst_rates (created_by);
create index invoice_finder_gst_rates_updated_by_idx on public.invoice_finder_gst_rates (updated_by);
comment on table public.invoice_finder_gst_rates is
  'DEC-93: GST % entered by Accounts per product (case / spacing-insensitive key) and GST period; wins over the learned rate.';

alter table public.invoice_finder_gst_rates enable row level security;
revoke all on public.invoice_finder_gst_rates from anon, authenticated;
grant select, insert, update, delete on public.invoice_finder_gst_rates to rms_api;
select rms_private.attach_standard_triggers('public.invoice_finder_gst_rates');

-- ---------------------------------------------------------------------------------------------
-- 4. Permission
-- ---------------------------------------------------------------------------------------------
insert into public.permissions (module_code, action, description)
values ('invoice_finder', 'edit',
        'Party Invoice Finder: set the GST % of a product per GST period (DEC-93)')
on conflict (module_code, action) do nothing;

create or replace function rms_private.apply_invoice_finder_gst_dec93()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.role_permissions (role_id, permission_id, scope)
  select r.id, p.id, 'all'
    from public.roles r
    join public.permissions p on p.module_code = 'invoice_finder' and p.action = 'edit'
   where r.code in ('SUPER_ADMIN', 'ACCOUNTS', 'ECOM_ACCOUNTS')
  on conflict (role_id, permission_id) do nothing;
  return true;
end
$$;
revoke all on function rms_private.apply_invoice_finder_gst_dec93() from public, anon, authenticated;

select rms_private.apply_invoice_finder_gst_dec93();
