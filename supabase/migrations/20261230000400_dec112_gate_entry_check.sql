-- =============================================================================================
-- DEC-112 (user request 2026-12-30): the Admin checks with one button whether the E-Commerce gate
-- entries were typed correctly (order id, platform, product, quantity, date) against the imported
-- marketplace reports. Read only: the check changes no return, so no guard is touched.
-- =============================================================================================

-- Only the Super Admin holds it; it can be given to another role in the Permission Matrix.
insert into public.permissions (module_code, action, description) values
  ('ecommerce_entry_check', 'view', 'E-Commerce gate entries: check them against the marketplace reports (Admin, DEC-112)')
on conflict (module_code, action) do nothing;

insert into public.role_permissions (role_id, permission_id, scope)
select r.id, p.id, 'all'
  from public.roles r
  join public.permissions p on p.module_code = 'ecommerce_entry_check' and p.action = 'view'
 where r.code = 'SUPER_ADMIN'
on conflict (role_id, permission_id) do nothing;

insert into public.system_settings (key, value, category, description, source_ref) values
  ('ecommerce_entry_check',
   '{"order_id_formats": {"FLIPKART": "^OD[0-9]{18}$", "AMAZON": "^[0-9]{3}-[0-9]{7}-[0-9]{7}$"}}'::jsonb,
   'ecommerce', 'Gate entry check. order_id_formats: the form of an order number per platform code.', 'DEC-112')
on conflict (key) do nothing;
