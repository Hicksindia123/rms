-- DEC-92 P6 pgTAP (migration 20261219000100): Accounts Action Sheet of the offline returns.
--   * the view is readable by the API role only (not anon / authenticated)
--   * the column mapping is configuration (setting accounts.action_sheet_columns, ACTION codes)
--   * ac_action_sheet.view / export go to Accounts, RI, Management (not the Executive)
--   * the menu step reads ac_action_sheet.view
begin;
create extension if not exists pgtap with schema extensions;
select plan(8);

select ok(has_table_privilege('rms_api', 'public.v_offline_ac_action_sheet_items', 'select'),
  'DEC-92: the API reads the Accounts Action Sheet view');
select ok(not has_table_privilege('authenticated', 'public.v_offline_ac_action_sheet_items', 'select'),
  'DEC-92: signed-in browsers never read the view directly (all business data via FastAPI)');
select ok(not has_table_privilege('anon', 'public.v_offline_ac_action_sheet_items', 'select'),
  'DEC-92: anonymous callers never read the view');

select is(
  (select array_agg(c->>'key' order by ord)
     from public.system_settings s,
          jsonb_array_elements(s.value->'columns') with ordinality as x(c, ord)
    where s.key = 'accounts.action_sheet_columns'),
  array['SEND_NEW', 'ISSUE_CN', 'SEND_REPAIRED'],
  'DEC-92: the sheet columns are configuration keyed by ACTION codes');

select is(
  (select array_agg(distinct r.code order by r.code)
     from public.role_permissions rp
     join public.roles r on r.id = rp.role_id
     join public.permissions p on p.id = rp.permission_id
    where p.module_code = 'ac_action_sheet' and p.action = 'view'),
  array['ACCOUNTS', 'ISTORE_RI', 'MANAGEMENT', 'SUPER_ADMIN'],
  'DEC-92: Accounts, RI and Management (and Super Admin) see the sheet');
select ok(not exists (
  select 1 from public.role_permissions rp
    join public.roles r on r.id = rp.role_id
    join public.permissions p on p.id = rp.permission_id
   where p.module_code = 'ac_action_sheet' and r.code = 'INWARD_VERIFIER'),
  'DEC-92: the Executive does not see the sheet');
select is(
  (select count(*)::int from public.permissions where module_code = 'ac_action_sheet'), 2,
  'DEC-92: ac_action_sheet has view + export');
select is(
  (select perm_module || '.' || perm_action from public.journey_steps
    where code = 'ACCOUNTS_ACTION_SHEET'),
  'ac_action_sheet.view',
  'DEC-92: the menu step needs ac_action_sheet.view');

select * from finish();
rollback;
