-- Release 2026-12-09 - Product Registration (DEC-83): role, grants and menus.
-- New role PRODUCT_REG_ADMIN (pack sizes, QR batches and labels, carton dispatch, registrations
-- and export); Management and Management Viewer see the registrations (masked mobiles).
--
-- Apply to production AFTER migrations 20261209000100 / 000200 / 000300 and after deploying the
-- backend + frontend. Idempotent; safe to re-run:
--   supabase db query --linked -f supabase/snippets/release_20261209_dec83_product_registration.sql
-- Same configuration as supabase/seed.sql.
begin;

insert into public.roles (code, name, description, is_system) values
  ('PRODUCT_REG_ADMIN', 'Product Registration Admin',
   'DEC-83: pack sizes, QR batches and labels, carton dispatch, customer registrations and export', true)
on conflict (code) do nothing;

insert into public.role_permissions (role_id, permission_id, scope)
select r.id, p.id, 'all'
  from (values
    ('PRODUCT_REG_ADMIN', 'dashboards',            'view'),
    ('PRODUCT_REG_ADMIN', 'notifications',         'view'),
    ('PRODUCT_REG_ADMIN', 'qr_codes',              'view'),
    ('PRODUCT_REG_ADMIN', 'qr_codes',              'create'),
    ('PRODUCT_REG_ADMIN', 'qr_codes',              'configure'),
    ('PRODUCT_REG_ADMIN', 'qr_dispatch',           'view'),
    ('PRODUCT_REG_ADMIN', 'qr_dispatch',           'create'),
    ('PRODUCT_REG_ADMIN', 'product_registrations', 'view'),
    ('PRODUCT_REG_ADMIN', 'product_registrations', 'export'),
    ('MANAGEMENT',        'product_registrations', 'view'),
    ('MANAGEMENT_VIEWER', 'product_registrations', 'view')
  ) as m(role_code, module_code, action)
  join public.roles r on r.code = m.role_code
  join public.permissions p on p.module_code = m.module_code and p.action = m.action
on conflict (role_id, permission_id) do nothing;

insert into public.role_journey_steps (role_id, journey_step_id, sort_order)
select r.id, s.id, m.ord
  from (values
    ('PRODUCT_REG_ADMIN', 'QR_CODES',              10),
    ('PRODUCT_REG_ADMIN', 'QR_DISPATCH',           20),
    ('PRODUCT_REG_ADMIN', 'PRODUCT_REGISTRATIONS', 30),
    ('MANAGEMENT',        'PRODUCT_REGISTRATIONS', 160),
    ('MANAGEMENT_VIEWER', 'PRODUCT_REGISTRATIONS', 160)
  ) as m(role_code, step_code, ord)
  join public.roles r on r.code = m.role_code
  join public.journey_steps s on s.code = m.step_code
on conflict (role_id, journey_step_id) do nothing;

do $$
declare
  v_menus integer;
  v_districts integer;
begin
  select count(*) into v_menus from public.role_journey_steps rjs
    join public.journey_steps s on s.id = rjs.journey_step_id
   where s.code in ('QR_CODES', 'QR_DISPATCH', 'PRODUCT_REGISTRATIONS');
  select count(*) into v_districts from public.districts;
  raise notice 'DEC-83: % product-registration menu entries; % districts', v_menus, v_districts;
end
$$;

commit;
