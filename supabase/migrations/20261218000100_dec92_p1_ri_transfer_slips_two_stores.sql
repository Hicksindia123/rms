-- =============================================================================================
-- DEC-92 P1 (user spec + answers 2026-12-18): Intermediate Store RI generates the transfer slips;
-- two Intermediate Stores (RI + "User 2" = DT with Digital, Oval, Prismatic).
--
-- Supersedes DEC-86 for the transfer slips: the Replacement Executive (INWARD_VERIFIER) stops at
-- the categorisation lock; the Intermediate Store user RI (ISTORE_RI) generates / voids /
-- regenerates the slips and sends the post-lock edit requests (permission transfer_slips.create).
--
-- rms_private.apply_offline_workflow_dec92_p1() (idempotent; also called at the end of seed.sql):
--   A. always (configuration rows): transfer_slips view/create -> ISTORE_RI, create revoked from
--      INWARD_VERIFIER (view kept); Transfer Slips menu moves Executive -> RI; slip alerts
--      (ready for slip, voided, edit request resolved, discrepancy) go to RI instead of the
--      Executive, "goods slip edited after the lock" to both; Transfer Slip PDF "Handed over by"
--      = Intermediate Store RI (new published template version, G-18).
--   B. only on the live catalogue (DEC-87/89 sub-categories present; the test seed keeps its three
--      stores as multi-store fixtures): Oval + Prismatic Thermometers -> DT; Veterinary
--      Thermometers -> RI (default store); every other OP mapping -> DT; DT renamed
--      "Intermediate Store User 2"; OP deactivated (never deleted, DEC-61) when nothing is open on
--      it (no GENERATED slip, no stock at its location, no open store routing) - otherwise it stays
--      active without any mapping and a NOTICE asks the Admin to deactivate it later.
-- Segregation of duties (user answer 2026-12-18): custody_transfers_g09_guard lets the initiator
-- accept a TRANSFER_SLIP transfer when they act for the destination store; all other transfers keep
-- segregation_of_duties_transfer. No guard G-01...G-23 is weakened otherwise.
-- =============================================================================================

create or replace function rms_private.apply_offline_workflow_dec92_p1()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_re      uuid;
  v_ri      uuid;
  v_tpl     record;
  v_sigs    jsonb;
  v_layout  jsonb;
  v_op      record;
  v_dt      uuid;
  v_busy    boolean;
begin
  select id into v_re from public.roles where code = 'INWARD_VERIFIER';
  select id into v_ri from public.roles where code = 'ISTORE_RI';
  if v_re is null or v_ri is null then
    return false;  -- roles are seed data: a bare migration run (before the seed) has nothing to move
  end if;

  -- A1. Transfer slips belong to RI (DEC-92; was DEC-86 Executive).
  insert into public.role_permissions (role_id, permission_id, scope)
  select v_ri, p.id, 'all'
    from public.permissions p
   where p.module_code = 'transfer_slips' and p.action in ('view', 'create')
  on conflict (role_id, permission_id) do nothing;
  delete from public.role_permissions rp
   using public.permissions p
   where rp.role_id = v_re and rp.permission_id = p.id
     and p.module_code = 'transfer_slips' and p.action = 'create';
  update public.permissions
     set description = 'Generate transfer slips and send edit requests (Intermediate Store RI, DEC-92)'
   where module_code = 'transfer_slips' and action = 'create';

  -- A2. Menu: Transfer Slips leaves the Executive's journey and opens RI's.
  delete from public.role_journey_steps rjs
   using public.journey_steps s
   where rjs.role_id = v_re and rjs.journey_step_id = s.id and s.code = 'TRANSFER_SLIPS';
  insert into public.role_journey_steps (role_id, journey_step_id, sort_order)
  select v_ri, s.id, 5
    from public.journey_steps s
   where s.code = 'TRANSFER_SLIPS'
  on conflict (role_id, journey_step_id) do nothing;

  -- A3. Slip alerts: the Executive -> RI (Admin / Management kept). "Edited after the lock" goes
  --     to both (the Executive locked the goods slip).
  update public.notification_rules r
     set recipient_role_codes = (
           select array_agg(distinct c order by c)
             from unnest(case when r.event_type = 'LOCKED_GS_EDITED'
                              then r.recipient_role_codes
                              else array_remove(r.recipient_role_codes, 'INWARD_VERIFIER') end
                         || array['ISTORE_RI']) as c),
         name = case
                  when r.name like 'Executive, Admin & %' then 'RI, Admin & ' || substr(r.name, 20)
                  when r.name like 'Executive & Admin: %' then 'RI & Admin: ' || substr(r.name, 20)
                  else r.name
                end,
         updated_at = now()
   where r.event_type in ('CATEGORISATION_LOCKED', 'TRANSFER_SLIP_VOIDED', 'GS_EDIT_REQUEST_RESOLVED',
                          'TRANSFER_SLIP_DISCREPANCY', 'LOCKED_GS_EDITED')
     and not ('ISTORE_RI' = any (r.recipient_role_codes));

  -- A4. Transfer Slip PDF: "Handed over by" = Intermediate Store RI (published templates are
  --     immutable, G-18: a new published version replaces the current one).
  for v_tpl in
    select id, code, name, coalesce(snapshot, layout) as layout
      from public.print_templates
     where code = 'TRANSFER_SLIP' and status = 'PUBLISHED'
       and coalesce(snapshot, layout) -> 'signature_blocks' @> '[{"role": "Replacement Executive"}]'
  loop
    select jsonb_agg(case when b ->> 'role' = 'Replacement Executive'
                          then b || jsonb_build_object('role', 'Intermediate Store RI')
                          else b end order by ord)
      into v_sigs
      from jsonb_array_elements(v_tpl.layout -> 'signature_blocks') with ordinality as e(b, ord);
    v_layout := jsonb_set(v_tpl.layout, '{signature_blocks}', v_sigs);
    update public.print_templates set status = 'RETIRED' where id = v_tpl.id;
    insert into public.print_templates (code, name, version_no, layout, status, snapshot, published_at)
    values (v_tpl.code, v_tpl.name,
            (select max(version_no) + 1 from public.print_templates where code = v_tpl.code),
            v_layout, 'PUBLISHED', v_layout, now());
  end loop;

  -- B. Two stores - live catalogue only.
  if not exists (select 1 from public.product_subcategories
                  where code in ('OVAL_THERMOMETERS', 'PRISMATIC_THERMOMETERS')) then
    return true;
  end if;
  select id into v_dt from public.intermediate_stores where code = 'DT';
  select * into v_op from public.intermediate_stores where code = 'OP';
  if v_dt is null then
    raise notice 'DEC-92: store DT not found; store merge skipped';
    return true;
  end if;

  -- Veterinary thermometers fall back to the default store RI.
  delete from public.intermediate_store_category_map m
   using public.product_subcategories sc
   where m.subcategory_id = sc.id and sc.code = 'VETERINARY_THERMOMETERS';
  -- Oval + Prismatic (and anything else still on OP) -> DT = User 2.
  insert into public.intermediate_store_category_map (store_id, subcategory_id)
  select v_dt, sc.id
    from public.product_subcategories sc
   where sc.code in ('OVAL_THERMOMETERS', 'PRISMATIC_THERMOMETERS')
  on conflict (subcategory_id) where subcategory_id is not null
  do update set store_id = excluded.store_id, updated_at = now();
  if v_op.id is not null then
    update public.intermediate_store_category_map
       set store_id = v_dt, updated_at = now()
     where store_id = v_op.id;
  end if;

  update public.intermediate_stores
     set name = 'Intermediate Store User 2', updated_at = now()
   where id = v_dt and name = 'Intermediate Store DT';
  update public.roles
     set name = 'Intermediate Store User 2',
         description = 'DEC-92: Digital, Enclosed Oval and Prismatic thermometers (one slip, one user)',
         updated_at = now()
   where code = 'ISTORE_DT' and name = 'Intermediate Store DT';

  if v_op.id is not null and v_op.is_active then
    v_busy := exists (select 1 from public.transfer_slips t
                       where t.store_id = v_op.id and t.status = 'GENERATED')
           or exists (select 1 from public.stock_balances b
                       where b.location_id = v_op.location_id and b.qty > 0)
           or exists (select 1 from public.department_routings d
                       where d.store_id = v_op.id
                         and d.status in ('DISPATCHED', 'PARTIALLY_RECEIVED'));
    if v_busy then
      raise notice 'DEC-92: store OP still has open work; it keeps no mapping - deactivate it in Admin -> Intermediate Stores once it is empty';
    else
      update public.intermediate_stores
         set is_active = false, is_default = false, updated_at = now()
       where id = v_op.id;
    end if;
  end if;
  return true;
end
$$;
revoke all on function rms_private.apply_offline_workflow_dec92_p1() from public, anon, authenticated;

-- Segregation of duties exemption for transfer slips (copy of the P6 guard + DEC-92 branch).
create or replace function rms_private.custody_transfers_g09_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_sod         boolean;
  v_slip_status text;
  v_slip_no     text;
  v_exempt      boolean := false;
begin
  if tg_op = 'INSERT' then
    if new.status <> 'INITIATED' then
      raise exception 'G-09: a custody transfer starts INITIATED' using errcode = '23514';
    end if;
    return new;
  end if;

  if old.stock_moved and not new.stock_moved then
    raise exception 'G-09: stock of transfer % has moved; stock_moved cannot be reset', old.transfer_no
      using errcode = '23514';
  end if;
  if new.stock_moved and not old.stock_moved and old.status <> 'INITIATED' then
    raise exception 'G-09: only an INITIATED transfer can move its stock to TRANSIT' using errcode = '23514';
  end if;
  if new.status is not distinct from old.status then
    return new;
  end if;

  if not ((old.status = 'INITIATED' and new.status in ('ACCEPTED','DISCREPANCY','CANCELLED'))
          or (old.status = 'DISCREPANCY' and new.status = 'RECONCILED')) then
    raise exception 'G-09: custody transfer % cannot go from % to %', old.transfer_no, old.status, new.status
      using errcode = '23514';
  end if;

  -- DEC-66: the custody transfer behind a transfer slip follows the slip. Accepted only with the
  -- slip acknowledgement, cancelled only with the slip void, never a discrepancy (Q13).
  select s.status, s.slip_no into v_slip_status, v_slip_no
    from public.transfer_slips s where s.custody_transfer_id = new.id;
  if v_slip_status is not null then
    if new.status = 'ACCEPTED' and v_slip_status <> 'ACKNOWLEDGED' then
      raise exception 'DEC-66: transfer slip % is received by acknowledging the slip, not the custody transfer', v_slip_no
        using errcode = '23514';
    end if;
    if new.status = 'CANCELLED' and v_slip_status <> 'VOIDED' then
      raise exception 'DEC-66: transfer slip % is cancelled only by voiding the slip (Q10)', v_slip_no
        using errcode = '23514';
    end if;
    if new.status = 'DISCREPANCY' then
      raise exception 'DEC-66 (Q13): transfer slip % is acknowledged in full; report a discrepancy on the slip', v_slip_no
        using errcode = '23514';
    end if;
  end if;

  if new.status in ('ACCEPTED','DISCREPANCY') then
    if not new.stock_moved then
      raise exception 'G-09: transfer % has not been dispatched to TRANSIT yet', new.transfer_no
        using errcode = '23514';
    end if;
    if new.accepted_by is null or new.accepted_at is null then
      raise exception 'G-09: the receiver and the count time are required' using errcode = '23514';
    end if;
    -- §9.3 segregation of duties (setting; checked by the service too).
    -- DEC-34: technician coordinators allot and receive on behalf of the technician.
    -- DEC-21: store issue auto-acknowledgement on behalf of main store.
    -- DEC-66: the return of a voided, acknowledged transfer slip (Q10) is accepted on behalf of
    -- Inward Staging by the Super Admin / Management who voided it, and only store → staging.
    if new.purpose_code = 'TRANSFER_SLIP_VOID' then
      v_exempt := rms_private.user_holds_permission(new.accepted_by, 'itemization', 'configure')
              and new.to_location_id = (select id from public.inventory_locations where code = 'INWARD_STAGING')
              and exists (select 1 from public.intermediate_stores s where s.location_id = new.from_location_id);
      if not v_exempt then
        raise exception 'DEC-66: a TRANSFER_SLIP_VOID return goes from an Intermediate Store to Inward Staging, by Super Admin / Management'
          using errcode = '42501';
      end if;
    end if;
    -- DEC-92 (user answer 2026-12-18): the Intermediate Store user RI generates every transfer slip
    -- and acknowledges the slips addressed to his own store. A TRANSFER_SLIP transfer may therefore
    -- be accepted by its initiator when the acceptor acts for the destination store (the slip's
    -- store). Every other custody transfer keeps segregation_of_duties_transfer.
    if new.purpose_code = 'TRANSFER_SLIP' then
      v_exempt := exists (select 1 from public.intermediate_stores s
                           where s.location_id = new.to_location_id
                             and rms_private.user_acts_for_store(new.accepted_by, s.id));
    end if;
    if coalesce(new.purpose_code, '') not in ('TECHNICIAN_ALLOTMENT', 'TECHNICIAN_RECEIVING', 'STORE_ISSUE')
       and not v_exempt then
      select coalesce((s.value #>> '{}')::boolean, true) into v_sod
        from public.system_settings s where s.key = 'segregation_of_duties_transfer';
      if coalesce(v_sod, true) and new.accepted_by = new.initiated_by then
        raise exception 'SEGREGATION_OF_DUTIES: the initiator of transfer % cannot accept it', new.transfer_no
          using errcode = '42501';
      end if;
    end if;
  end if;

  if new.status = 'ACCEPTED' then
    if new.acceptance_code is distinct from 'ACCEPTED_VERIFIED' then
      raise exception 'G-09: an accepted transfer needs acceptance code ACCEPTED_VERIFIED' using errcode = '23514';
    end if;
    -- DD r45: counts match → accepted. Any mismatch is a discrepancy (DD r46).
    if exists (select 1 from public.custody_transfer_lines l
                where l.transfer_id = new.id and l.qty_counted <> l.qty_sent) then
      raise exception 'G-09: transfer % has a count that differs from the quantity sent', new.transfer_no
        using errcode = '23514';
    end if;
  elsif new.status = 'DISCREPANCY' then
    if new.acceptance_code is distinct from 'DISCREPANCY' then
      raise exception 'G-09: a discrepancy needs acceptance code DISCREPANCY' using errcode = '23514';
    end if;
  elsif new.status = 'RECONCILED' then
    if not exists (select 1 from public.custody_reconciliations r
                    where r.transfer_id = new.id and r.status = 'APPLIED') then
      raise exception 'G-09: transfer % has no applied reconciliation', new.transfer_no
        using errcode = '23514';
    end if;
  end if;
  return new;
end
$$;
revoke all on function rms_private.custody_transfers_g09_guard() from public, anon, authenticated;


select rms_private.apply_offline_workflow_dec92_p1();
