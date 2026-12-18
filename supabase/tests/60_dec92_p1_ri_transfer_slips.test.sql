-- DEC-92 P1 pgTAP (migration 20261218000100): the Intermediate Store RI generates the transfer
-- slips (not the Executive); a slip transfer may be accepted by its initiator only when the
-- acceptor acts for the destination store (segregation of duties kept for every other transfer).
begin;
select plan(6);

select ok(exists (select 1 from public.role_permissions rp
                    join public.roles r on r.id = rp.role_id
                    join public.permissions p on p.id = rp.permission_id
                   where r.code = 'ISTORE_RI' and p.module_code = 'transfer_slips'
                     and p.action = 'create'),
  'DEC-92: RI holds transfer_slips.create');
select ok(not exists (select 1 from public.role_permissions rp
                        join public.roles r on r.id = rp.role_id
                        join public.permissions p on p.id = rp.permission_id
                       where r.code = 'INWARD_VERIFIER' and p.module_code = 'transfer_slips'
                         and p.action = 'create'),
  'DEC-92: the Executive no longer generates transfer slips');
select ok(not exists (select 1 from public.role_journey_steps rj
                        join public.roles r on r.id = rj.role_id
                        join public.journey_steps s on s.id = rj.journey_step_id
                       where r.code = 'INWARD_VERIFIER' and s.code = 'TRANSFER_SLIPS'),
  'DEC-92: Transfer Slips left the Executive menu');
select is((select count(*)::int from public.print_templates t,
                  jsonb_array_elements(coalesce(t.snapshot, t.layout) -> 'signature_blocks') b
            where t.code = 'TRANSFER_SLIP' and t.status = 'PUBLISHED'
              and b ->> 'role' = 'Intermediate Store RI'), 1,
  'DEC-92: the Transfer Slip PDF is handed over by the Intermediate Store RI');
select matches(pg_get_functiondef('rms_private.custody_transfers_g09_guard'::regproc),
  'new\.purpose_code = ''TRANSFER_SLIP''.*user_acts_for_store\(new\.accepted_by',
  'DEC-92: the slip exemption is limited to an acceptor acting for the destination store');
select matches(pg_get_functiondef('rms_private.custody_transfers_g09_guard'::regproc),
  'SEGREGATION_OF_DUTIES: the initiator of transfer',
  'DEC-92: segregation of duties stays for every other custody transfer');

select * from finish();
rollback;
