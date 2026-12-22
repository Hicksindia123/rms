-- DEC-93 pgTAP (migration 20261222000200): Party Invoice Finder.
--   * the invoice tables are readable by the API role only (not anon / authenticated)
--   * the data source (sheet + column headings) is configuration (setting invoice_finder.source)
--   * at most one ACTIVE dataset; an import's counts add up; quantities > 0, rates >= 0
--   * invoice_finder.view / create go to Accounts + E-Commerce Accounts only; menu step reads view
begin;
create extension if not exists pgtap with schema extensions;
select plan(19);

select ok(has_table_privilege('rms_api', 'public.invoice_finder_lines', 'select'),
  'DEC-93: the API reads the invoice lines');
select ok(not has_table_privilege('authenticated', 'public.invoice_finder_lines', 'select'),
  'DEC-93: signed-in browsers never read invoice lines directly (all business data via FastAPI)');
select ok(not has_table_privilege('anon', 'public.invoice_finder_lines', 'select'),
  'DEC-93: anonymous callers never read invoice lines (no public invoice data)');
select ok(not has_table_privilege('anon', 'public.invoice_finder_parties', 'select')
          and not has_table_privilege('authenticated', 'public.invoice_finder_parties', 'select')
          and not has_table_privilege('anon', 'public.invoice_finder_imports', 'select')
          and not has_table_privilege('authenticated', 'public.invoice_finder_imports', 'select'),
  'DEC-93: parties and imports are not readable by anon / authenticated either');
select ok(not has_table_privilege('rms_api', 'public.invoice_finder_lines', 'update'),
  'DEC-93: imported lines are never edited, only replaced by the next import');
select ok(not has_table_privilege('rms_api', 'public.invoice_finder_imports', 'delete'),
  'DEC-93: import history is never deleted by the API');

select is(
  (select value->'columns'->>'rate' from public.system_settings where key = 'invoice_finder.source'),
  'Rate',
  'DEC-93: the source column headings are configuration');

-- Fixtures: an actor for the default imported_by; a loaded dataset is retired inside this
-- rolled-back test transaction.
update public.invoice_finder_imports set status = 'SUPERSEDED' where status = 'ACTIVE';
select set_config('app.user_id', (select id::text from public.profiles order by created_at limit 1), true);

insert into public.invoice_finder_imports
  (source, source_ref, content_sha256, rows_read, lines_imported, rows_rejected, party_count, invoice_count)
values ('CSV_UPLOAD', 't.csv', repeat('a', 64), 2, 2, 0, 1, 1);

select throws_ok(
  $$insert into public.invoice_finder_imports
      (source, source_ref, content_sha256, rows_read, lines_imported, rows_rejected, party_count, invoice_count)
    values ('CSV_UPLOAD', 't2.csv', repeat('b', 64), 1, 1, 0, 1, 1)$$,
  '23505', null,
  'DEC-93: only one ACTIVE invoice dataset at a time');

select throws_ok(
  $$insert into public.invoice_finder_imports
      (source, source_ref, status, content_sha256, rows_read, lines_imported, rows_rejected, party_count, invoice_count)
    values ('CSV_UPLOAD', 't3.csv', 'SUPERSEDED', repeat('c', 64), 5, 3, 1, 1, 1)$$,
  '23514', null,
  'DEC-93: imported + rejected rows must add up to the rows read (no silent drop)');

select throws_ok(
  $$insert into public.invoice_finder_lines
      (import_id, line_key, source_row, bill_no, bill_date, party_name, party_key, product_name, product_key, quantity, rate)
    select id, repeat('a', 24) || '-1', 2, 'SI-1', date '2025-06-02', 'P', 'P', 'X', 'X', 0, 10
      from public.invoice_finder_imports where status = 'ACTIVE'$$,
  '23514', null,
  'DEC-93: an invoice line quantity must be above 0');

select throws_ok(
  $$insert into public.invoice_finder_lines
      (import_id, line_key, source_row, bill_no, bill_date, party_name, party_key, product_name, product_key, quantity, rate)
    select id, repeat('a', 24) || '-1', 2, 'SI-1', date '2025-06-02', 'P', 'P', 'X', 'X', 1, -1
      from public.invoice_finder_imports where status = 'ACTIVE'$$,
  '23514', null,
  'DEC-93: a rate is never negative');

select lives_ok(
  $$insert into public.invoice_finder_lines
      (import_id, line_key, source_row, bill_no, bill_date, party_name, party_key, product_name, product_key, quantity, rate)
    select id, repeat('a', 24) || '-1', 2, 'SI-1', date '2025-06-02', 'P', 'P', 'X', 'X', 500, null
      from public.invoice_finder_imports where status = 'ACTIVE'$$,
  'DEC-93: a line without a rate is kept (shown as Rate Not Available, never guessed)');

select is(
  (select array_agg(distinct r.code order by r.code)
     from public.role_permissions rp
     join public.roles r on r.id = rp.role_id
     join public.permissions p on p.id = rp.permission_id
    where p.module_code = 'invoice_finder' and p.action = 'view'),
  array['ACCOUNTS', 'ECOM_ACCOUNTS', 'SUPER_ADMIN'],
  'DEC-93: invoice_finder.view = Accounts, E-Commerce Accounts (+ Super Admin)');

select is(
  (select array_agg(distinct r.code order by r.code)
     from public.role_permissions rp
     join public.roles r on r.id = rp.role_id
     join public.permissions p on p.id = rp.permission_id
    where p.module_code = 'invoice_finder' and p.action = 'create'),
  array['ACCOUNTS', 'ECOM_ACCOUNTS', 'SUPER_ADMIN'],
  'DEC-93: invoice_finder.create (refresh / import) = the same Accounts roles');

select is(
  (select perm_module || '.' || perm_action from public.journey_steps where code = 'INVOICE_FINDER'),
  'invoice_finder.view',
  'DEC-93: the menu step needs invoice_finder.view');

select ok(not has_table_privilege('anon', 'public.invoice_finder_gst_rates', 'select')
          and not has_table_privilege('authenticated', 'public.invoice_finder_gst_rates', 'select'),
  'DEC-93 GST: the GST rates are read through FastAPI only');

select is(
  (select array_agg(distinct r.code order by r.code)
     from public.role_permissions rp
     join public.roles r on r.id = rp.role_id
     join public.permissions p on p.id = rp.permission_id
    where p.module_code = 'invoice_finder' and p.action = 'edit'),
  array['ACCOUNTS', 'ECOM_ACCOUNTS', 'SUPER_ADMIN'],
  'DEC-93 GST: invoice_finder.edit (GST % per product) = the Accounts roles');

insert into public.invoice_finder_gst_rates (product_key, product_name, period_start, gst_pct)
values ('PRODUCT X', 'Product X', null, 12);
select throws_ok(
  $$insert into public.invoice_finder_gst_rates (product_key, product_name, period_start, gst_pct)
    values ('PRODUCT X', 'Product X', null, 18)$$,
  '23505', null,
  'DEC-93 GST: one GST % per product and period (also for the first period, start null)');

select throws_ok(
  $$insert into public.invoice_finder_gst_rates (product_key, product_name, period_start, gst_pct)
    values ('PRODUCT Y', 'Product Y', null, 101)$$,
  '23514', null,
  'DEC-93 GST: a GST % is between 0 and 100');

select * from finish();
rollback;
