-- DEC-86 pgTAP (migration 20261211000300): the Replacement Executive generates the transfer slips;
-- the Replacement Manager role is retired (no grant to generate, no menu, no alert rule), and the
-- retirement deactivates only-RM accounts while other users just lose the role.
begin;
select plan(8);

select is((select is_active from public.roles where code = 'REPLACEMENT_MANAGER'), false,
  'DEC-86: the Replacement Manager role is retired');
select ok(exists (select 1 from public.role_permissions rp
                    join public.roles r on r.id = rp.role_id
                    join public.permissions p on p.id = rp.permission_id
                   where r.code = 'ISTORE_RI' and p.module_code = 'transfer_slips'
                     and p.action = 'create'),
  'DEC-92 (was DEC-86 Executive): the Intermediate Store RI holds transfer_slips.create');
select ok(not exists (select 1 from public.role_permissions rp
                        join public.roles r on r.id = rp.role_id
                        join public.permissions p on p.id = rp.permission_id
                       where r.code = 'REPLACEMENT_MANAGER' and p.module_code = 'transfer_slips'),
  'DEC-86: the retired role has no transfer slip rights');
select ok(exists (select 1 from public.role_journey_steps rj
                    join public.roles r on r.id = rj.role_id
                    join public.journey_steps s on s.id = rj.journey_step_id
                   where r.code = 'ISTORE_RI' and s.code = 'TRANSFER_SLIPS'),
  'DEC-92 (was DEC-86 Executive): Transfer Slips is on the RI menu');
select is((select count(*)::int from public.notification_rules
            where 'REPLACEMENT_MANAGER' = any (recipient_role_codes)), 0,
  'DEC-86 Q2: no alert rule names the retired role');
select is((select count(*)::int from public.notification_rules
            where (event_type in ('STORE_ANALYSIS_SUBMITTED', 'GS_ANALYSIS_COMPLETED')
                   and recipient_role_codes @> array['INWARD_VERIFIER', 'SUPER_ADMIN'])
               or (event_type in ('TRANSFER_SLIP_VOIDED', 'TRANSFER_SLIP_DISCREPANCY')
                   and recipient_role_codes @> array['ISTORE_RI', 'SUPER_ADMIN'])), 4,
  'DEC-86 Q2 / DEC-92: former RM alerts go to the Executive and the Admin; slip alerts to RI');

-- Q3: an only-RM account is deactivated; a user with another role keeps the account.
insert into auth.users (id, email, raw_app_meta_data, raw_user_meta_data) values
  ('aaaaaaaa-0000-4000-8000-0000000086e1', 'pgtap-dec86-rm@example.test', '{"rms_activate": true}', '{"full_name": "DEC86 RM"}'),
  ('aaaaaaaa-0000-4000-8000-0000000086e2', 'pgtap-dec86-both@example.test', '{"rms_activate": true}', '{"full_name": "DEC86 Both"}');
insert into public.user_roles (user_id, role_id)
select v.u::uuid, r.id
  from (values ('aaaaaaaa-0000-4000-8000-0000000086e1', 'REPLACEMENT_MANAGER'),
               ('aaaaaaaa-0000-4000-8000-0000000086e2', 'REPLACEMENT_MANAGER'),
               ('aaaaaaaa-0000-4000-8000-0000000086e2', 'ACCOUNTS')) as v(u, role)
  join public.roles r on r.code = v.role;
select rms_private.retire_replacement_manager_dec86();

select is((select is_active from public.profiles where id = 'aaaaaaaa-0000-4000-8000-0000000086e1'),
  false, 'DEC-86 Q3: an only-RM account is deactivated');
select is((select array_agg(r.code order by r.code) from public.user_roles ur
             join public.roles r on r.id = ur.role_id
            where ur.user_id = 'aaaaaaaa-0000-4000-8000-0000000086e2'),
  array['ACCOUNTS'], 'DEC-86 Q3: a user with other roles keeps them and loses the retired role');

select * from finish();
rollback;
