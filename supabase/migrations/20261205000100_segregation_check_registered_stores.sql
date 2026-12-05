-- =============================================================================
-- Segregation integrity check: accept the registered Intermediate Stores (fix forward).
--
-- rms_private.inventory_segregation_violations() (P3-04, BR-30) required every FUNCTIONAL
-- location to be in INTERMEDIATE_STORE_MANAGER custody. The multi-store redesign (DEC-62 / P0,
-- public.intermediate_stores) gives each Intermediate Store its own location AND custodian role
-- (ISTORE_RI / ISTORE_DT / ISTORE_OP), so every piece correctly held in those stores was reported
-- as CUSTODIAN_MISMATCH (98 false rows on a local DB, 2026-12-05).
--
-- Change: a FUNCTIONAL location is correctly held when its custodian role is
-- INTERMEDIATE_STORE_MANAGER (legacy store) OR it is a registered Intermediate Store whose
-- location custodian is that store's own role (intermediate_stores.role_id). Every other rule
-- is unchanged, verbatim. Read-only check: no guard, trigger, movement or workflow changes.
-- Sources: BR-30, G-12, DEC-62; decision log DEC-80.
-- =============================================================================

create or replace function rms_private.inventory_segregation_violations()
returns table (
  rule_code       text,
  guard_ref       text,
  lot_id          uuid,
  location_id     uuid,
  qty             integer,
  condition_class text,
  location_class  text,
  detail          text
)
language sql
stable
security definer
set search_path = ''
as $$
  with pos as (
    select b.lot_id, b.location_id, b.qty, lot.condition_class, lot.is_pending,
           si.item_kind, l.location_class, l.code as location_code, r.code as custodian_role,
           (ist.id is not null and ist.role_id = l.custodian_role_id) as is_registered_store
      from public.stock_balances b
      join public.stock_lots lot on lot.id = b.lot_id
      join public.stock_items si on si.id = lot.stock_item_id
      join public.inventory_locations l on l.id = b.location_id
      left join public.roles r on r.id = l.custodian_role_id
      left join public.intermediate_stores ist on ist.location_id = l.id
     where b.qty > 0
  )
  -- G-12 / BR-30: the Intermediate Store never holds non-functional, scrap, hazard or parts.
  select 'NON_FUNCTIONAL_IN_FUNCTIONAL', 'G-12', p.lot_id, p.location_id, p.qty, p.condition_class,
         p.location_class,
         format('%s stock in functional location %s', p.condition_class, p.location_code)
    from pos p
   where p.location_class = 'FUNCTIONAL'
     and p.condition_class not in ('AS_RECEIVED','FUNCTIONAL_GOOD','FUNCTIONAL_REPAIRED')
  union all
  -- G-04: not-allowed / non-functional stock never reaches Main Store or dispatch.
  select 'NOT_ALLOWED_DOWNSTREAM', 'G-04', p.lot_id, p.location_id, p.qty, p.condition_class,
         p.location_class,
         format('%s stock in %s', p.condition_class, p.location_code)
    from pos p
   where p.condition_class in ('NOT_ALLOWED','HAZARD','NON_GOOD','NON_SELLABLE','SCRAP')
     and p.location_class in ('MAIN_STORE','DISPATCHED')
  union all
  -- G-05: hazard stock only in quarantine (or disposed).
  select 'HAZARD_OUTSIDE_QUARANTINE', 'G-05', p.lot_id, p.location_id, p.qty, p.condition_class,
         p.location_class,
         format('HAZARD stock in %s', p.location_code)
    from pos p
   where p.condition_class = 'HAZARD'
     and p.location_class not in ('HAZARD_QUARANTINE','SCRAP_DISPOSED')
  union all
  -- G-08: Pending (BP) pieces never sit in the store or in transit.
  select 'PENDING_IN_FUNCTIONAL', 'G-08', p.lot_id, p.location_id, p.qty, p.condition_class,
         p.location_class,
         format('Pending (BP) stock in %s', p.location_code)
    from pos p
   where p.is_pending and p.location_class in ('FUNCTIONAL','TRANSIT')
  union all
  -- BR-30: functional finished goods are with Sahil (or legitimately downstream / in transit).
  select 'FUNCTIONAL_OUTSIDE_STORE', 'BR-30', p.lot_id, p.location_id, p.qty, p.condition_class,
         p.location_class,
         format('%s stock held in %s instead of the Intermediate Store', p.condition_class, p.location_code)
    from pos p
   where p.item_kind = 'FINISHED_GOOD'
     and p.condition_class in ('FUNCTIONAL_GOOD','FUNCTIONAL_REPAIRED')
     and p.location_class not in ('FUNCTIONAL','TRANSIT','MAIN_STORE','DISPATCHED','CREDITED')
  union all
  -- BR-30: non-functional / non-sellable stock is exclusively the Spare Parts Manager's.
  select 'NON_FUNCTIONAL_OUTSIDE_SPM', 'BR-30', p.lot_id, p.location_id, p.qty, p.condition_class,
         p.location_class,
         format('%s stock held in %s outside Spare Parts Manager custody', p.condition_class, p.location_code)
    from pos p
   where p.condition_class in ('NON_GOOD','NON_SELLABLE')
     and p.location_class not in ('NON_FUNCTIONAL','SPARE_PARTS','TRANSIT','SCRAP_DISPOSED')
  union all
  -- BR-30: salvaged parts only in the spare parts ledger.
  select 'SALVAGED_OUTSIDE_LEDGER', 'BR-30', p.lot_id, p.location_id, p.qty, p.condition_class,
         p.location_class,
         format('Salvaged parts held in %s outside the spare parts ledger', p.location_code)
    from pos p
   where p.condition_class = 'SALVAGED'
     and p.location_class not in ('SPARE_PARTS','TRANSIT','SCRAP_DISPOSED')
  union all
  -- BR-30: the custodian of each segregated location is the right role.
  select 'CUSTODIAN_MISMATCH', 'BR-30', p.lot_id, p.location_id, p.qty, p.condition_class,
         p.location_class,
         format('%s location %s is not in %s custody (custodian role %s)', p.location_class,
                p.location_code,
                case when p.location_class = 'FUNCTIONAL'
                     then 'INTERMEDIATE_STORE_MANAGER or its registered Intermediate Store role'
                     else 'SPARE_PARTS_MANAGER' end,
                coalesce(p.custodian_role, 'none'))
    from pos p
   where (p.location_class = 'FUNCTIONAL'
          and p.custodian_role is distinct from 'INTERMEDIATE_STORE_MANAGER'
          and not p.is_registered_store)
      or (p.location_class in ('NON_FUNCTIONAL','SPARE_PARTS')
          and p.custodian_role is distinct from 'SPARE_PARTS_MANAGER')
  union all
  -- G-09: every piece in transit belongs to a live custody transfer.
  select 'TRANSIT_WITHOUT_TRANSFER', 'G-09', p.lot_id, p.location_id, p.qty, p.condition_class,
         p.location_class,
         'Stock in transit without a live custody transfer'
    from pos p
   where p.location_class = 'TRANSIT'
     and not exists (
       select 1
         from public.custody_transfer_lines tl
         join public.custody_transfers t on t.id = tl.transfer_id
        where tl.lot_id = p.lot_id
          and t.transit_location_id = p.location_id
          and t.stock_moved
          and t.status in ('INITIATED','DISCREPANCY'));
$$;

revoke all on function rms_private.inventory_segregation_violations() from public, anon, authenticated;
grant execute on function rms_private.inventory_segregation_violations() to rms_api, service_role;
