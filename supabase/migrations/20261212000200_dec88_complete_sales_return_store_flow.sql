-- =============================================================================================
-- DEC-88 (user request 2026-12-12): the Complete Sales Return (CSR) journey on the Intermediate
-- Store flow. Replaces the DEC-64 / Q11 hold (SALES_RETURN_HOLD) for new goods slips.
--
--   a) Counting -> popup "Complete Sales Return": no categorisation; the counted pieces are booked
--      into Inward Staging and the goods slip waits for its transfer slips (PENDING_TRANSFER_SLIP,
--      lock stamp set). A goods slip already parked in SALES_RETURN_HOLD continues the same way.
--   b) The Replacement Executive generates the transfer slips (DEC-65/86): every piece goes to the
--      Intermediate Store of its product, lines without a condition (assumed working / sellable).
--      The stores acknowledge (DEC-66). No department routing on a CSR.
--   c) Each store reviews its pieces and marks them "Issue To Store": in ONE transaction every
--      piece of the store's items moves Intermediate Store -> Main Store (rms_move_stock, rule f,
--      DEC-85 table gs_store_issue_lines), the decision Issue CN is recorded for the full qty
--      (BR-09: a CSR credits every commercial quantity) and the store's part is submitted
--      (gs_store_analyses). The last store moves the goods slip to ANALYSIS_COMPLETED.
--   d) Accounts (DEC-71 gate, no Management approval needed for a CSR credit note): the goods
--      slip goes to ACCOUNTS_PENDING with its Replacement Slip; Accounts enters the Credit Note
--      (item-wise amounts, DEC-85) and completes -> IN_PROCESS -> closure engine.
--
-- Changed (full bodies, previous body + DEC-88; no guard G-01...G-22 is weakened for any other
-- goods slip):
--   1. G-03 status chain  (20261123000400 body)
--   2. Decisions guard    (20261125000100 body): CSR store branch, Issue CN only, full qty
--   3. Management gate    (20261125000100 body): a CSR's Issue CN needs no Management approval
--   4. Store submission   (20261123000100 body): CSR branch (every piece issued to the store)
--   5. Issue To Store     (20261210000200 body): CSR branch (all acknowledged pieces)
--   6. Routing progress   (20261121000300 body): a CSR store is ready once it acknowledged
--   7. Transfer slip GS   (20261121000100 body): a CSR goes on transfer slips
--   8. Closure checklist  (20261123000400 body): the legacy P2-04 packaging rows do not apply
--   9. New guard: no department routing / plan line on a CSR goods slip
-- =============================================================================================

-- Helper: the goods slip is a Complete Sales Return on the Intermediate Store flow (DEC-88).
create or replace function rms_private.gs_is_csr_store_flow(p_gs_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce((select g.category_code = 'CSR' and g.categorisation_locked_at is not null
                     from public.goods_slips g where g.id = p_gs_id), false)
$$;
revoke all on function rms_private.gs_is_csr_store_flow(uuid) from public, anon, authenticated;
grant execute on function rms_private.gs_is_csr_store_flow(uuid) to rms_api;
comment on function rms_private.gs_is_csr_store_flow(uuid) is
  'DEC-88: a Complete Sales Return booked into Inward Staging for the Intermediate Store flow (lock stamp set by the popup / the resume of a held CSR).';

-- ---------------------------------------------------------------------------------------------
-- 1. G-03 status chain
-- ---------------------------------------------------------------------------------------------
create or replace function rms_private.goods_slips_g03_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_decision text;
  v_problem  text;
begin
  -- original_category_code records the Step-3 choice and is kept for good (BR-08).
  if old.original_category_code is not null
     and new.original_category_code is distinct from old.original_category_code then
    raise exception 'G-03: the original category of a GS cannot change' using errcode = '23514';
  end if;

  select decision_code into v_decision
    from public.csr_approvals where gs_id = new.id and is_current;

  -- Category changes after Step-3: CSR -> RO only by a current CSR_REJECTED_TO_RO decision;
  -- RO -> CSR only when an admin reopened that decision (back to CSR_APPROVAL_PENDING).
  if old.category_code is not null and new.category_code is distinct from old.category_code then
    if not coalesce((old.category_code = 'CSR' and new.category_code is not distinct from 'RO'
                     and v_decision is not distinct from 'CSR_REJECTED_TO_RO')
                    or (old.category_code = 'RO' and new.category_code is not distinct from 'CSR'
                        and new.original_category_code is not distinct from 'CSR'
                        and v_decision is null
                        and new.status is not distinct from 'CSR_APPROVAL_PENDING'), false) then
      raise exception 'G-03: category % -> % needs a matching Replacement Manager decision',
        old.category_code, coalesce(new.category_code, 'none') using errcode = '23514';
    end if;
  end if;

  if new.status is not distinct from old.status or new.status = 'CANCELLED' then
    return new;
  end if;

  -- DEC-88: a Complete Sales Return skips the categorisation: counting (or a legacy GS sent back
  -- to CATEGORISATION, or a CSR parked by DEC-64 in SALES_RETURN_HOLD) goes straight to the
  -- transfer slips with the inward booking stamp. No condition split (assumed working / sellable).
  if new.status = 'PENDING_TRANSFER_SLIP'
     and old.status in ('ITEMIZATION', 'CATEGORISATION', 'SALES_RETURN_HOLD')
     and new.category_code is not distinct from 'CSR' then
    if not exists (select 1 from public.gs_items where gs_id = new.id) then
      raise exception 'G-01: a Complete Sales Return needs item lines' using errcode = '23514';
    end if;
    if new.categorisation_locked_at is null then
      raise exception 'DEC-88: a Complete Sales Return waits for transfer slips only once its pieces are booked into Inward Staging (lock stamp)'
        using errcode = '23514';
    end if;
    return new;
  end if;

  -- DEC-64 (a, b): items → popup. Replacement → CATEGORISATION, Complete Sales Return → hold.
  if old.status = 'ITEMIZATION' then
    if new.status not in ('CATEGORISATION', 'SALES_RETURN_HOLD') then
      raise exception 'G-03: counting is submitted to CATEGORISATION (Replacement) or to the transfer slips / SALES_RETURN_HOLD (Complete Sales Return, DEC-88), not %', new.status
        using errcode = '23514';
    end if;
    if not exists (select 1 from public.gs_items where gs_id = new.id) then
      raise exception 'G-01: counting cannot be submitted without item lines' using errcode = '23514';
    end if;
    if new.status = 'CATEGORISATION' then
      return new;
    end if;
    if new.status = 'SALES_RETURN_HOLD' then
      if new.category_code is distinct from 'CSR' then
        raise exception 'G-03: only a Complete Sales Return goes to SALES_RETURN_HOLD (DEC-64, Q11)'
          using errcode = '23514';
      end if;
      return new;
    end if;
  end if;

  if old.status = 'CATEGORISATION' then
    if not exists (select 1 from public.gs_items where gs_id = new.id) then
      raise exception 'G-01: a GS cannot be categorised without item lines' using errcode = '23514';
    end if;
    -- DEC-64 (c): the lock.
    if new.status = 'PENDING_TRANSFER_SLIP' then
      if new.category_code is distinct from 'RO' then
        raise exception 'G-03: only a Replacement GS is locked for transfer slips (DEC-64)' using errcode = '23514';
      end if;
      perform rms_private.validate_item_bucket_conservation(new.id);   -- G-19
      if new.categorisation_locked_at is null then
        raise exception 'DEC-64: PENDING_TRANSFER_SLIP needs the categorisation lock stamp' using errcode = '23514';
      end if;
      return new;
    end if;
    if new.status = 'RM_REVIEW' then
      raise exception 'DEC-64: categorisation is locked, not submitted to RM review any more' using errcode = '23514';
    end if;
    -- A legacy GS sent back by the RM has no category yet: its popup may still park it (Q11).
    if new.status = 'SALES_RETURN_HOLD' then
      if new.category_code is distinct from 'CSR' then
        raise exception 'G-03: only a Complete Sales Return goes to SALES_RETURN_HOLD (DEC-64, Q11)'
          using errcode = '23514';
      end if;
      return new;
    end if;

    -- Legacy path (P2-04 /categorize): category_code required
    if new.category_code is null then
      raise exception 'G-03: a GS cannot leave CATEGORISATION without a category' using errcode = '23514';
    end if;
    if new.category_code = 'CSR' and new.status <> 'CSR_APPROVAL_PENDING' then
      raise exception 'G-03: a Complete Sales Return must go to CSR_APPROVAL_PENDING (not %)', new.status
        using errcode = '23514';
    end if;
    if new.category_code = 'RO' and new.status <> 'INSPECTION' then
      raise exception 'G-03: Replacement Only goes to INSPECTION (not %)', new.status using errcode = '23514';
    end if;
    return new;
  end if;

  -- DEC-64 / Q11, DEC-88: a Complete Sales Return on hold only continues to its transfer slips
  -- (handled above).
  if old.status = 'SALES_RETURN_HOLD' then
    raise exception 'G-03: a Complete Sales Return on hold continues only to its transfer slips (DEC-88), not %', new.status
      using errcode = '23514';
  end if;
  -- DEC-88: a Complete Sales Return goes from the transfer slips / acknowledgement straight to
  -- ANALYSIS_COMPLETED once every store issued its pieces to the store (no department routing).
  if new.status = 'ANALYSIS_COMPLETED' and old.status in ('TRANSFER_SLIP_GENERATED', 'STORE_ACKNOWLEDGED')
     and rms_private.gs_is_csr_store_flow(new.id) then
    if not rms_private.gs_slips_acknowledged(new.id) then
      raise exception 'DEC-88: every transfer slip of the Complete Sales Return must be acknowledged first'
        using errcode = '23514';
    end if;
    if not rms_private.gs_store_analysis_complete(new.id) then
      raise exception 'DEC-88: every Intermediate Store must issue its pieces of the Complete Sales Return to the store first'
        using errcode = '23514';
    end if;
    return new;
  end if;
  -- DEC-65 (P5): a locked GS leaves PENDING_TRANSFER_SLIP only when every physical line is on a
  -- live transfer slip; a void (Q10) brings it back while any line is uncovered.
  if old.status = 'PENDING_TRANSFER_SLIP' then
    if new.status = 'TRANSFER_SLIP_GENERATED' then
      if rms_private.gs_transfer_slip_gaps(new.id) > 0 then
        raise exception 'DEC-65: every physical line of the goods slip must be on a live transfer slip'
          using errcode = '23514';
      end if;
      return new;
    end if;
    raise exception 'G-03: a locked GS leaves PENDING_TRANSFER_SLIP only through its transfer slips (DEC-65), not to %', new.status
      using errcode = '23514';
  end if;
  -- DEC-67 (P7, Q29): the first department routing of any store (a store routes after its own
  -- acknowledgement, the other stores may still be acknowledging).
  if new.status = 'STORE_PROCESSING' then
    if old.status not in ('TRANSFER_SLIP_GENERATED', 'STORE_ACKNOWLEDGED') then
      raise exception 'G-03: STORE_PROCESSING is reached from the transfer slips / store acknowledgement (from %)', old.status
        using errcode = '23514';
    end if;
    if rms_private.gs_transfer_slip_gaps(new.id) > 0 or not rms_private.gs_routing_started(new.id) then
      raise exception 'DEC-67: STORE_PROCESSING needs the goods slip fully on transfer slips and a department routing'
        using errcode = '23514';
    end if;
    return new;
  end if;
  if old.status = 'TRANSFER_SLIP_GENERATED' then
    if new.status = 'PENDING_TRANSFER_SLIP' then
      if rms_private.gs_transfer_slip_gaps(new.id) = 0 then
        raise exception 'DEC-65: the goods slip is still fully on live transfer slips' using errcode = '23514';
      end if;
      return new;
    end if;
    -- DEC-66 (P6): every live slip of the GS acknowledged by its Intermediate Store.
    if new.status = 'STORE_ACKNOWLEDGED' then
      if not rms_private.gs_slips_acknowledged(new.id) then
        raise exception 'DEC-66: every transfer slip of the goods slip must be acknowledged by its store first'
          using errcode = '23514';
      end if;
      return new;
    end if;
    raise exception 'G-03: a goods slip on transfer slips goes to STORE_ACKNOWLEDGED (DEC-66), STORE_PROCESSING (DEC-67) or back to PENDING_TRANSFER_SLIP (Q10), not %', new.status
      using errcode = '23514';
  end if;
  -- DEC-66: an acknowledged GS goes back only when a slip of it is voided (Q10).
  if old.status = 'STORE_ACKNOWLEDGED' then
    if new.status = 'PENDING_TRANSFER_SLIP' then
      if rms_private.gs_transfer_slip_gaps(new.id) = 0 then
        raise exception 'DEC-65: the goods slip is still fully on live transfer slips' using errcode = '23514';
      end if;
      return new;
    end if;
    raise exception 'G-03: % is not reachable from STORE_ACKNOWLEDGED (department routing goes to STORE_PROCESSING, DEC-67)', new.status
      using errcode = '23514';
  end if;
  -- DEC-69 (P9): every Intermediate Store with goods on the GS submitted its analysis.
  if new.status = 'ANALYSIS_COMPLETED' then
    -- DEC-71 (P11): Management reopens a goods slip at Accounts (entry not completed) or on hold
    -- to change it. A Replacement Slip at Accounts is withdrawn (superseded) first; a completed one
    -- can never be superseded (G-22), so a completed Accounts entry is never reopened.
    if old.status in ('ACCOUNTS_PENDING', 'NOT_ALLOWED_HOLD') then
      if exists (select 1 from public.ac_action_slips s
                  where s.gs_id = new.id and s.status = 'CURRENT') then
        raise exception 'DEC-71: the Replacement Slip at Accounts must be withdrawn before Management reopens the goods slip'
          using errcode = '23514';
      end if;
      return new;
    end if;
    if old.status is distinct from 'STORE_PROCESSING' then
      raise exception 'G-03: ANALYSIS_COMPLETED is reached from STORE_PROCESSING (from %)', old.status
        using errcode = '23514';
    end if;
    if not rms_private.gs_store_analysis_complete(new.id) then
      raise exception 'DEC-69: every Intermediate Store on the goods slip must submit its analysis first'
        using errcode = '23514';
    end if;
    return new;
  end if;
  -- DEC-67 / DEC-69: Management approval and Accounts (P10–P11) add the other exits.
  if old.status = 'STORE_PROCESSING' then
    raise exception 'G-03: % is not reachable from STORE_PROCESSING (analysis goes to ANALYSIS_COMPLETED, DEC-69)', new.status
      using errcode = '23514';
  end if;
  if old.status = 'ANALYSIS_COMPLETED' then
    -- DEC-70 / Q18: no open Management approval request, Issue CN only with a valid approval,
    -- no Management change without a valid approval.
    v_problem := rms_private.gs_management_gate_problem(new.id);
    if v_problem is not null then
      raise exception '%', v_problem using errcode = '23514';
    end if;
    -- DEC-71 (P11): the Accounts gate. Every store with goods on the GS submitted its analysis.
    if not rms_private.gs_store_analysis_complete(new.id) then
      raise exception 'DEC-71: every Intermediate Store on the goods slip must submit its analysis before Accounts'
        using errcode = '23514';
    end if;
    if new.status = 'ACCOUNTS_PENDING' then
      if not rms_private.gs_needs_accounts(new.id) then
        raise exception 'DEC-71 (Q21): no decision of the goods slip needs a Challan or a Credit Note; it stays on hold (NOT_ALLOWED_HOLD)'
          using errcode = '23514';
      end if;
      return new;
    end if;
    if new.status = 'NOT_ALLOWED_HOLD' then
      if rms_private.gs_needs_accounts(new.id) then
        raise exception 'DEC-71 (Q21): a decision of the goods slip needs a Challan or a Credit Note; it goes to Accounts'
          using errcode = '23514';
      end if;
      return new;
    end if;
    raise exception 'G-03: ANALYSIS_COMPLETED goes to Accounts (ACCOUNTS_PENDING) or on hold (NOT_ALLOWED_HOLD), not % (DEC-71)', new.status
      using errcode = '23514';
  end if;
  -- DEC-71 (Q21): on hold until Management changes the decisions (back to ANALYSIS_COMPLETED).
  if old.status = 'NOT_ALLOWED_HOLD' then
    raise exception 'G-03: a goods slip on hold (every decision Not Allowed) only returns to ANALYSIS_COMPLETED through a Management change, not % (DEC-71, Q21)', new.status
      using errcode = '23514';
  end if;
  -- DEC-71: Accounts completed the CURRENT Replacement Slip: goods to ship → Dispatch Slip
  -- (DISPATCH_PENDING); nothing to ship → the closure engine (IN_PROCESS).
  if old.status = 'ACCOUNTS_PENDING' then
    if new.status in ('DISPATCH_PENDING', 'IN_PROCESS') then
      if not exists (select 1 from public.ac_action_slips s
                       join public.ac_entry_completions c on c.ac_action_slip_id = s.id
                      where s.gs_id = new.id and s.status = 'CURRENT') then
        raise exception 'DEC-71: Accounts must complete the Replacement Slip before the goods slip leaves Accounts'
          using errcode = '23514';
      end if;
      if new.status = 'DISPATCH_PENDING'
         and not exists (select 1 from public.dispatch_slips d
                           join public.ac_action_slips s on s.id = d.ac_action_slip_id
                          where d.gs_id = new.id and s.status = 'CURRENT' and d.status = 'READY') then
        raise exception 'DEC-71: DISPATCH_PENDING needs the Dispatch Slip of the Replacement Slip'
          using errcode = '23514';
      end if;
      if new.status = 'IN_PROCESS'
         and exists (select 1 from public.ac_entry_lines e
                       join public.ac_action_slips s on s.id = e.ac_action_slip_id
                      where s.gs_id = new.id and s.status = 'CURRENT' and e.requires_challan) then
        raise exception 'DEC-71: the goods slip ships goods; it goes to Dispatch (DISPATCH_PENDING) first'
          using errcode = '23514';
      end if;
      return new;
    end if;
    raise exception 'G-03: % is not reachable from ACCOUNTS_PENDING (Dispatch or closure after Accounts, or Management reopening, DEC-71)', new.status
      using errcode = '23514';
  end if;
  if old.status = 'DISPATCH_PENDING' then
    if new.status = 'IN_PROCESS' then
      if exists (select 1 from public.dispatch_slips d where d.gs_id = new.id and d.status = 'READY') then
        raise exception 'DEC-71: the Dispatch Slip of the goods slip is not dispatched yet'
          using errcode = '23514';
      end if;
      return new;
    end if;
    raise exception 'G-03: % is not reachable from DISPATCH_PENDING (dispatch moves it to IN_PROCESS, DEC-71)', new.status
      using errcode = '23514';
  end if;
  if new.status in ('ACCOUNTS_PENDING', 'NOT_ALLOWED_HOLD', 'DISPATCH_PENDING') then
    raise exception 'G-03: % is reached only from the analysis / Accounts steps (from %, DEC-71)', new.status, old.status
      using errcode = '23514';
  end if;
  if new.status in ('PENDING_TRANSFER_SLIP', 'SALES_RETURN_HOLD', 'TRANSFER_SLIP_GENERATED',
                    'STORE_ACKNOWLEDGED') then
    raise exception 'G-03: % is reached only from counting / categorisation / transfer slips (from %)', new.status, old.status
      using errcode = '23514';
  end if;

  -- Phase 5 (AMD-12, AMD-13): RM_REVIEW transitions (legacy GSs)
  if old.status = 'RM_REVIEW' then
    if new.status = 'CATEGORISATION' then
      return new;   -- send back with remark
    end if;
    if new.status = 'HELD_AT_INTERMEDIATE_STORE' then
      perform rms_private.validate_item_bucket_conservation(new.id);
      return new;
    end if;
    if new.status = 'IN_PROCESS' then
      return new;   -- legacy Step-4 RO RM review
    end if;
  end if;

  if new.status = 'CATEGORISATION' and old.status <> 'RM_REVIEW' then
    raise exception 'G-03: only a GS in counting (ITEMIZATION) moves to CATEGORISATION (from %)', old.status
      using errcode = '23514';
  end if;

  if new.status = 'CSR_APPROVAL_PENDING' then
    if new.category_code is distinct from 'CSR' or v_decision is not null then
      raise exception 'G-03: CSR_APPROVAL_PENDING needs category CSR and no current decision'
        using errcode = '23514';
    end if;
    return new;
  end if;

  -- Leaving CSR_APPROVAL_PENDING (BR-08, DD r19-r20): only through the recorded decision.
  if old.status = 'CSR_APPROVAL_PENDING' then
    if v_decision is null then
      raise exception 'G-03: a Complete Sales Return cannot advance without the Replacement Manager''s decision'
        using errcode = '23514';
    end if;
    if v_decision = 'CSR_APPROVED' and (new.status <> 'IN_PROCESS'
                                         or new.category_code is distinct from 'CSR') then
      raise exception 'G-03: an approved CSR goes to IN_PROCESS as CSR (not %)', new.status using errcode = '23514';
    end if;
    if v_decision = 'CSR_REJECTED_TO_RO' and (new.status <> 'INSPECTION'
                                               or new.category_code is distinct from 'RO') then
      raise exception 'G-03: a rejected CSR is converted to RO and goes to INSPECTION (not %)', new.status
        using errcode = '23514';
    end if;
  end if;

  -- No CSR GS (nor one that was CSR) reaches inspection, handover or Stage-6 without a decision.
  -- DEC-88: a CSR on the Intermediate Store flow has no Replacement Manager decision; its
  -- Accounts entry (G-22) is the gate (ACCOUNTS_PENDING -> IN_PROCESS above).
  if new.status in ('INSPECTION', 'RM_REVIEW', 'HELD_AT_INTERMEDIATE_STORE', 'IN_PROCESS',
                    'COMMERCIAL_RESOLUTION', 'AWAITING_NOTIFICATION', 'CLOSED')
     and 'CSR' in (new.category_code, new.original_category_code) and old.status not in ('RM_REVIEW', 'CATEGORISATION')
     and not (new.status in ('IN_PROCESS', 'COMMERCIAL_RESOLUTION', 'AWAITING_NOTIFICATION', 'CLOSED')
              and rms_private.gs_is_csr_store_flow(new.id)
              and exists (select 1 from public.ac_action_slips s
                            join public.ac_entry_completions c on c.ac_action_slip_id = s.id
                           where s.gs_id = new.id and s.status = 'CURRENT')) then
    if (new.category_code = 'CSR' and v_decision is distinct from 'CSR_APPROVED')
       or (new.category_code = 'RO' and v_decision is distinct from 'CSR_REJECTED_TO_RO') then
      raise exception 'G-03: status % needs the Replacement Manager''s CSR decision', new.status
        using errcode = '23514';
    end if;
  end if;

  return new;
end
$$;
revoke all on function rms_private.goods_slips_g03_guard() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. Decisions guard
-- ---------------------------------------------------------------------------------------------
create or replace function rms_private.rm_item_actions_final_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_gs_id     uuid;
  v_line_no   integer;
  v_status    text;
  v_version   uuid;
  v_product   uuid;
  v_slip      record;
  v_cond      record;
  v_has_cond  boolean;
  v_store     uuid;
  v_store_nm  text;
  v_prog      text;
  v_actor     uuid := rms_private.current_actor();
begin
  select gi.gs_id, gi.product_id, gi.line_no into v_gs_id, v_product, v_line_no
    from public.gs_items gi where gi.id = new.gs_item_id;

  -- DEC-69 (P9): the store analysis of a goods slip on the Intermediate Store flow.
  if v_gs_id is not null and rms_private.gs_on_store_flow(v_gs_id) then
    select status, item_field_profile_version_id into v_status, v_version
      from public.goods_slips where id = v_gs_id for update;

    -- DEC-88: a Complete Sales Return. The store's "Issue To Store" records Issue CN for every
    -- piece of its items (BR-09: every commercial quantity is credited), nothing else, never
    -- changed afterwards (no Management change on a CSR).
    if rms_private.gs_is_csr_store_flow(v_gs_id) then
      if tg_op = 'UPDATE' then
        raise exception 'DEC-88: the Issue CN of a Complete Sales Return is final' using errcode = '42501';
      end if;
      if v_status not in ('TRANSFER_SLIP_GENERATED', 'STORE_ACKNOWLEDGED') then
        raise exception 'DEC-88: a Complete Sales Return is decided only with the store''s Issue To Store (status %)',
          coalesce(v_status, 'missing') using errcode = '23514';
      end if;
      if not new.is_current or new.round_no <> 1 or new.action_code <> 'ISSUE_CN'
         or new.condition_field_id is not null then
        raise exception 'DEC-88: item line % of a Complete Sales Return takes one current Issue CN decision without a condition',
          v_line_no using errcode = '23514';
      end if;
      if exists (select 1 from public.rm_item_actions a where a.gs_item_id = new.gs_item_id) then
        raise exception 'DEC-88: item line % of the Complete Sales Return is already decided', v_line_no
          using errcode = '23514';
      end if;
      v_store := rms_private.gs_item_store(new.gs_item_id);
      if v_store is null or not rms_private.gs_item_acknowledged(new.gs_item_id) then
        raise exception 'DEC-88: item line % is not acknowledged by an Intermediate Store yet', v_line_no
          using errcode = '23514';
      end if;
      select name into v_store_nm from public.intermediate_stores where id = v_store;
      if not coalesce(rms_private.user_holds_permission(v_actor, 'store_analysis', 'create')
                      and rms_private.user_acts_for_store(v_actor, v_store), false) then
        raise exception 'DEC-88: item line % belongs to %; only a user of that store issues it to the store', v_line_no, v_store_nm
          using errcode = '42501';
      end if;
      if exists (select 1 from public.gs_store_analyses a where a.gs_id = v_gs_id and a.store_id = v_store) then
        raise exception 'DEC-88: % already issued its pieces of this Complete Sales Return', v_store_nm
          using errcode = '23514';
      end if;
      if new.qty <> (select gi.received_qty from public.gs_items gi where gi.id = new.gs_item_id) then
        raise exception 'G-21: item line % of a Complete Sales Return is credited in full (every counted piece)', v_line_no
          using errcode = 'P0001';
      end if;
      new.condition_code := null;
      new.condition_label := null;
      return new;
    end if;

    -- DEC-70 (P10): once every store submitted (ANALYSIS_COMPLETED) only Management changes the
    -- decisions: any action to any other (incl. ISSUE_CN and back), with a reason per change.
    if v_status = 'ANALYSIS_COMPLETED' then
      if tg_op = 'UPDATE'
         and ((to_jsonb(new) - 'is_current') <> (to_jsonb(old) - 'is_current')
              or not old.is_current or new.is_current) then
        raise exception 'G-18: a decision is history; it is only retired by a newer one' using errcode = '42501';
      end if;
      if not coalesce(rms_private.user_holds_permission(v_actor, 'management_approval', 'approve'), false) then
        raise exception 'DEC-70: after the analysis only Management changes the decisions of item line % (and sets Issue CN)',
          v_line_no using errcode = '42501';
      end if;
      if new.round_no <> 1 then
        raise exception 'DEC-69: the store analysis has a single round (no Pending re-action)' using errcode = '23514';
      end if;
      if tg_op = 'INSERT' and new.is_current then
        if new.action_code = 'PENDING_BP' then
          raise exception 'DEC-70: Pending is not used on the Intermediate Store flow (DEC-69)' using errcode = '23514';
        end if;
        -- DEC-74: Issue CN Request is a store's request; Management answers it with Issue CN or
        -- another action, never by writing a request itself.
        if new.action_code = 'ISSUE_CN_REQUEST' then
          raise exception 'DEC-74: Issue CN Request is raised by a store; Management decides Issue CN or another action for item line %',
            v_line_no using errcode = '23514';
        end if;
        if length(btrim(coalesce(new.reason, ''))) < 3 then
          raise exception 'DEC-70: every Management change carries a reason (item line %)', v_line_no
            using errcode = '23514';
        end if;
        if rms_private.gs_item_store(new.gs_item_id) is null then
          raise exception 'DEC-70: item line % is on no Intermediate Store''s transfer slip', v_line_no
            using errcode = '23514';
        end if;
        if not exists (
          select 1 from rms_private.resolve_item_field_profile(v_product, v_version) r
           where r.field_group = 'ACTION' and r.code = new.action_code
        ) then
          raise exception 'G-21: action % is not allowed by the resolved profile of this product',
            new.action_code using errcode = 'P0001';
        end if;
        v_has_cond := exists (select 1 from rms_private.item_current_conditions(new.gs_item_id));
        if v_has_cond then
          if new.condition_field_id is null then
            raise exception 'G-21: item line % has a condition split; every decision names its condition (DEC-57)',
              v_line_no using errcode = 'P0001';
          end if;
          select c.field_code, c.field_label into v_cond
            from rms_private.item_current_conditions(new.gs_item_id) c
           where c.field_id = new.condition_field_id;
          if not found then
            raise exception 'G-21: item line %: the condition is not in the item''s current condition split (DEC-57)',
              v_line_no using errcode = 'P0001';
          end if;
          new.condition_code := v_cond.field_code;
          new.condition_label := v_cond.field_label;
        elsif new.condition_field_id is not null then
          raise exception 'G-21: item line % has no condition split; its decisions name no condition',
            v_line_no using errcode = 'P0001';
        else
          new.condition_code := null;
          new.condition_label := null;
        end if;
      end if;
      return new;
    end if;

    if tg_op = 'UPDATE'
       and ((to_jsonb(new) - 'is_current') <> (to_jsonb(old) - 'is_current')
            or not old.is_current or new.is_current) then
      raise exception 'G-18: a store decision is history; it is only retired by a newer one' using errcode = '42501';
    end if;
    if new.round_no <> 1 then
      raise exception 'DEC-69: the store analysis has a single round (no Pending re-action)' using errcode = '23514';
    end if;
    if v_status is distinct from 'STORE_PROCESSING' then
      raise exception 'DEC-69: the analysis changes only while the goods slip is in store processing (status %)',
        coalesce(v_status, 'missing') using errcode = '23514';
    end if;
    v_store := rms_private.gs_item_store(new.gs_item_id);
    if v_store is null then
      raise exception 'DEC-69: item line % is on no Intermediate Store''s transfer slip', v_line_no using errcode = '23514';
    end if;
    select name into v_store_nm from public.intermediate_stores where id = v_store;
    if not coalesce(rms_private.user_holds_permission(v_actor, 'store_analysis', 'create')
                    and rms_private.user_acts_for_store(v_actor, v_store), false) then
      raise exception 'DEC-69: item line % belongs to %; only a user of that store analyses it', v_line_no, v_store_nm
        using errcode = '42501';
    end if;
    if exists (select 1 from public.gs_store_analyses a where a.gs_id = v_gs_id and a.store_id = v_store) then
      raise exception 'DEC-69: % submitted its analysis of this goods slip; it can no longer change', v_store_nm
        using errcode = '23514';
    end if;
    select p.status into v_prog
      from rms_private.gs_store_routing_progress(v_gs_id) p where p.store_id = v_store;
    if v_prog is distinct from 'READY_FOR_ANALYSIS' then
      raise exception 'DEC-69: % goods of this goods slip are not ready for analysis (%)', v_store_nm, coalesce(v_prog, 'none')
        using errcode = '23514';
    end if;

    if tg_op = 'INSERT' and new.is_current then
      -- Q15: the store decides Dispatch New / Dispatch Repaired / Not Allowed. Issue CN is set by
      -- Management only (DEC-70, P10); Pending is not offered on new goods slips.
      if new.action_code in ('ISSUE_CN', 'PENDING_BP') then
        raise exception 'DEC-69: % is not a store analysis option (Issue CN is decided by Management, DEC-70)',
          new.action_code using errcode = '42501';
      end if;
      if new.action_code = 'ISSUE_CN_REQUEST' then
        -- DEC-74: the store asks Management for a credit note on these pieces. Offered while the
        -- request option is active and the product's resolved profile has a credit-note action
        -- (requires_cn flag, AMD-18), so goods slips on older profile versions get it too.
        if not rms_private.cn_request_allowed(v_product, v_version) then
          raise exception 'DEC-74: Issue CN Request is not available for item line % (no credit-note action in its profile, or the option is switched off)',
            v_line_no using errcode = '23514';
        end if;
      elsif not exists (
        select 1 from rms_private.resolve_item_field_profile(v_product, v_version) r
         where r.field_group = 'ACTION' and r.code = new.action_code
      ) then
        raise exception 'G-21: action % is not allowed by the resolved profile of this product',
          new.action_code using errcode = 'P0001';
      end if;
      v_has_cond := exists (select 1 from rms_private.item_current_conditions(new.gs_item_id));
      if v_has_cond then
        if new.condition_field_id is null then
          raise exception 'G-21: item line % has a condition split; every decision names its condition (DEC-57)',
            v_line_no using errcode = 'P0001';
        end if;
        select c.field_code, c.field_label into v_cond
          from rms_private.item_current_conditions(new.gs_item_id) c
         where c.field_id = new.condition_field_id;
        if not found then
          raise exception 'G-21: item line %: the condition is not in the item''s current condition split (DEC-57)',
            v_line_no using errcode = 'P0001';
        end if;
        new.condition_code := v_cond.field_code;
        new.condition_label := v_cond.field_label;
      elsif new.condition_field_id is not null then
        raise exception 'G-21: item line % has no condition split; its decisions name no condition',
          v_line_no using errcode = 'P0001';
      else
        new.condition_code := null;
        new.condition_label := null;
      end if;
    end if;
    return new;
  end if;

  -- DEC-74: outside the store analysis the request is never a decision (RM flows).
  if tg_op = 'INSERT' and new.action_code = 'ISSUE_CN_REQUEST' then
    raise exception 'DEC-74: Issue CN Request is used only by the Intermediate Store analysis'
      using errcode = '23514';
  end if;

  if v_gs_id is null or not rms_private.gs_on_final_action_flow(v_gs_id) then
    return new;  -- P2-07 flow: unchanged
  end if;

  -- Serialise with department dispatches / receipts and other revisions of this GS (G-20 / G-21).
  select status, item_field_profile_version_id into v_status, v_version
    from public.goods_slips where id = v_gs_id for update;

  if new.round_no = 1 then
    if v_status is distinct from 'HELD_AT_INTERMEDIATE_STORE' then
      raise exception 'G-21: RM final actions change only while the goods slip is held at the intermediate store (status %)',
        v_status using errcode = 'P0001';
    end if;
  else
    -- DEC-57 (Q10): a Pending re-action follows a round Accounts completed and that was settled.
    if v_status is null or v_status not in ('IN_PROCESS', 'COMMERCIAL_RESOLUTION', 'AWAITING_NOTIFICATION') then
      raise exception 'G-21: Pending pieces are re-actioned only while the goods slip is open after the store stage (status %)',
        v_status using errcode = 'P0001';
    end if;
    if not rms_private.final_action_round_settled(v_gs_id, new.round_no - 1) then
      raise exception 'G-21: round % is not completed by Accounts and settled yet; its Pending pieces cannot be re-actioned',
        new.round_no - 1 using errcode = 'P0001';
    end if;
    if rms_private.final_action_pending_qty(v_gs_id, new.round_no - 1) = 0 then
      raise exception 'G-21: round % left no Pending pieces to re-action', new.round_no - 1
        using errcode = 'P0001';
    end if;
  end if;

  select slip_no, version_no into v_slip
    from public.ac_action_slips
   where gs_id = v_gs_id and round_no = new.round_no and status = 'CURRENT';
  if found then
    raise exception 'G-21: final actions are finalised on slip % v%; revise with a reason to supersede it first',
      v_slip.slip_no, v_slip.version_no using errcode = 'P0001';
  end if;

  if exists (select 1 from public.rm_item_actions act
               join public.gs_items gi on gi.id = act.gs_item_id
              where gi.gs_id = v_gs_id and act.is_current and act.round_no > new.round_no) then
    raise exception 'G-21: a later re-action round exists; round % can no longer change', new.round_no
      using errcode = 'P0001';
  end if;

  if tg_op = 'INSERT' and new.is_current then
    if not exists (
      select 1 from rms_private.resolve_item_field_profile(v_product, v_version) r
       where r.field_group = 'ACTION' and r.code = new.action_code
    ) then
      raise exception 'G-21: action % is not allowed by the resolved profile of this product',
        new.action_code using errcode = 'P0001';
    end if;

    -- DEC-57 (Q9): an item with a condition split is actioned per condition.
    v_has_cond := exists (select 1 from rms_private.item_current_conditions(new.gs_item_id));
    if v_has_cond then
      if new.condition_field_id is null then
        raise exception 'G-21: item line % has a condition split; every final action names its condition (DEC-57)',
          v_line_no using errcode = 'P0001';
      end if;
      select c.field_code, c.field_label into v_cond
        from rms_private.item_current_conditions(new.gs_item_id) c
       where c.field_id = new.condition_field_id;
      if not found then
        raise exception 'G-21: item line %: the condition is not in the item''s current condition split (DEC-57)',
          v_line_no using errcode = 'P0001';
      end if;
      new.condition_code := v_cond.field_code;
      new.condition_label := v_cond.field_label;
    elsif new.condition_field_id is not null then
      raise exception 'G-21: item line % has no condition split; its final actions name no condition',
        v_line_no using errcode = 'P0001';
    else
      new.condition_code := null;
      new.condition_label := null;
    end if;
  end if;
  return new;
end;
$$;
revoke all on function rms_private.rm_item_actions_final_guard() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 3. Management gate
-- ---------------------------------------------------------------------------------------------
create or replace function rms_private.gs_management_gate_problem(p_gs_id uuid)
returns text
language plpgsql
stable
set search_path = ''
as $$
declare
  v_state text;
begin
  -- DEC-74: a store's Issue CN Request is answered by Management before Accounts.
  if rms_private.gs_open_cn_request_qty(p_gs_id) > 0 then
    return 'DEC-74: a store raised an Issue CN Request; Management decides those pieces (Issue CN or another action) and approves';
  end if;
  if exists (select 1 from public.gs_management_approval_requests r
              where r.gs_id = p_gs_id and r.status = 'OPEN') then
    return 'DEC-70: the goods slip waits for Management approval (sent by a store)';
  end if;
  -- DEC-88: a Complete Sales Return credits every piece (BR-09) once the stores issued them to the
  -- store; its Issue CN is not a store / Management decision and needs no Management approval.
  if rms_private.gs_is_csr_store_flow(p_gs_id) then
    return null;
  end if;
  v_state := rms_private.gs_management_approval_state(p_gs_id);
  if v_state <> 'VALID'
     and exists (select 1 from public.rm_item_actions a
                   join public.gs_items gi on gi.id = a.gs_item_id
                  where gi.gs_id = p_gs_id and a.is_current and a.action_code = 'ISSUE_CN') then
    return 'DEC-70 (Q18): the goods slip has Issue CN; it needs a valid Management approval before Accounts';
  end if;
  if v_state = 'CHANGED' then
    return 'DEC-70: the goods slip changed after its Management approval; it needs a new approval';
  end if;
  if v_state = 'NONE' and exists (select 1 from public.gs_management_revisions m where m.gs_id = p_gs_id) then
    return 'DEC-70: Management changed the goods slip; it needs Management approval';
  end if;
  return null;
end
$$;
revoke all on function rms_private.gs_management_gate_problem(uuid) from public, anon, authenticated;
grant execute on function rms_private.gs_management_gate_problem(uuid) to rms_api;

-- ---------------------------------------------------------------------------------------------
-- 4. Store submission
-- ---------------------------------------------------------------------------------------------
create or replace function rms_private.gs_store_analyses_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_status  text;
  v_store   record;
  v_prog    text;
  v_bad     record;
  v_rev     integer;
  v_total   integer;
  v_actor   uuid := rms_private.current_actor();
begin
  if tg_op <> 'INSERT' then
    raise exception 'DEC-69: a submitted store analysis is kept as history' using errcode = '42501';
  end if;
  select status into v_status from public.goods_slips where id = new.gs_id for update;
  if rms_private.gs_is_csr_store_flow(new.gs_id) then
    -- DEC-88: a store submits its part of a Complete Sales Return with "Issue To Store": after
    -- its acknowledgement, every piece of its items issued to the Main Store.
    if v_status not in ('TRANSFER_SLIP_GENERATED', 'STORE_ACKNOWLEDGED') then
      raise exception 'DEC-88: the pieces of a Complete Sales Return are issued to the store after the acknowledgement (status %)',
        coalesce(v_status, 'missing') using errcode = '23514';
    end if;
    select gi.line_no into v_bad
      from public.gs_items gi
     where gi.gs_id = new.gs_id and gi.removed_at is null and gi.received_qty > 0
       and rms_private.gs_item_store(gi.id) = new.store_id
       and coalesce((select sum(i.qty) from public.gs_store_issue_lines i where i.gs_item_id = gi.id), 0)
           <> gi.received_qty
     order by gi.line_no
     limit 1;
    if found then
      raise exception 'DEC-88: item line % of the Complete Sales Return is not fully issued to the store', v_bad.line_no
        using errcode = 'P0001';
    end if;
  elsif v_status is distinct from 'STORE_PROCESSING' then
    raise exception 'DEC-69: the analysis is submitted while the goods slip is in store processing (current status: %)',
      coalesce(v_status, 'missing') using errcode = '23514';
  end if;
  select code, name into v_store from public.intermediate_stores where id = new.store_id;
  if not coalesce(rms_private.user_holds_permission(v_actor, 'store_analysis', 'create')
                  and rms_private.user_acts_for_store(v_actor, new.store_id), false) then
    raise exception 'DEC-69: only a user of Intermediate Store % submits its analysis', coalesce(v_store.code, '?')
      using errcode = '42501';
  end if;
  select p.status into v_prog
    from rms_private.gs_store_routing_progress(new.gs_id) p where p.store_id = new.store_id;
  if v_prog is distinct from 'READY_FOR_ANALYSIS' then
    raise exception 'DEC-69: % has no goods ready for analysis on this goods slip (%)',
      v_store.name, coalesce(v_prog, 'no goods of this store') using errcode = '23514';
  end if;

  -- G-21: every item + condition of the store decided exactly.
  select g.line_no, g.condition_label, g.actioned_qty, g.available_qty into v_bad
    from rms_private.store_analysis_groups(new.gs_id) g
   where g.store_id = new.store_id and g.actioned_qty <> g.available_qty
   order by g.line_no, g.sort_order
   limit 1;
  if found then
    raise exception 'G-21: item line %: decisions total % pc(s), the item has % pc(s) to decide',
      v_bad.line_no::text
        || case when v_bad.condition_label is null then '' else ' condition ' || v_bad.condition_label end,
      v_bad.actioned_qty, v_bad.available_qty using errcode = 'P0001';
  end if;

  select coalesce(sum(g.actioned_qty), 0)::integer into v_total
    from rms_private.store_analysis_groups(new.gs_id) g where g.store_id = new.store_id;
  if v_total = 0 then
    raise exception 'DEC-69: % has nothing to analyse on this goods slip', v_store.name using errcode = '23514';
  end if;
  select coalesce(max(act.revision_no), 0) into v_rev
    from public.rm_item_actions act
    join public.gs_items gi on gi.id = act.gs_item_id
   where gi.gs_id = new.gs_id;

  new.store_code_snapshot := v_store.code;
  new.store_name_snapshot := v_store.name;
  new.revision_no := v_rev;
  new.total_qty := v_total;
  new.submitted_by := v_actor;
  new.submitted_at := now();
  new.remarks := nullif(btrim(coalesce(new.remarks, '')), '');
  return new;
end
$$;
revoke all on function rms_private.gs_store_analyses_guard() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 5. Issue To Store
-- ---------------------------------------------------------------------------------------------
create or replace function rms_private.gs_store_issue_lines_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status    text;
  v_item_gs   uuid;
  v_store     uuid;
  v_actor     uuid := rms_private.current_actor();
  v_mv        record;
  v_free      integer;
begin
  if tg_op <> 'INSERT' then
    raise exception 'DEC-85: Issue To Store lines are never changed or deleted' using errcode = '42501';
  end if;
  select status into v_status from public.goods_slips where id = new.gs_id;
  if rms_private.gs_is_csr_store_flow(new.gs_id) then
    -- DEC-88: a Complete Sales Return issues every acknowledged piece of the item to the store.
    if v_status not in ('TRANSFER_SLIP_GENERATED', 'STORE_ACKNOWLEDGED') then
      raise exception 'DEC-88: the pieces of a Complete Sales Return are issued to the store after the acknowledgement (status %)', v_status
        using errcode = 'P0001';
    end if;
  elsif v_status is distinct from 'STORE_PROCESSING' then
    raise exception 'DEC-85: pieces are issued to the store only with the store analysis (goods slip status %)', v_status
      using errcode = 'P0001';
  end if;
  select gs_id into v_item_gs from public.gs_items where id = new.gs_item_id;
  if v_item_gs is distinct from new.gs_id then
    raise exception 'DEC-85: the item is not on this goods slip' using errcode = 'P0001';
  end if;
  v_store := rms_private.gs_item_store(new.gs_item_id);
  if v_store is distinct from new.store_id then
    raise exception 'DEC-85: only the Intermediate Store of the item issues its pieces' using errcode = '42501';
  end if;
  if v_actor is null or not rms_private.user_acts_for_store(v_actor, new.store_id) then
    raise exception 'DEC-85: only a user of the item''s Intermediate Store issues its pieces to the store'
      using errcode = '42501';
  end if;
  if exists (select 1 from public.gs_store_analyses a
              where a.gs_id = new.gs_id and a.store_id = new.store_id) then
    raise exception 'DEC-85: the store already submitted its analysis; pieces are issued with the submission'
      using errcode = 'P0001';
  end if;
  if rms_private.gs_is_csr_store_flow(new.gs_id) then
    if not rms_private.gs_item_acknowledged(new.gs_item_id) then
      raise exception 'DEC-88: the store has not acknowledged these pieces yet' using errcode = 'P0001';
    end if;
    v_free := (select gi.received_qty from public.gs_items gi where gi.id = new.gs_item_id);
    if new.qty <> v_free then
      raise exception 'DEC-88: every piece of a Complete Sales Return item is issued to the store (% pc(s), got %)',
        v_free, new.qty using errcode = 'P0001';
    end if;
  else
    v_free := rms_private.gs_item_issuable_qty(new.gs_item_id);
  end if;
  -- The row's own movement already happened, the row itself is not counted yet.
  if new.qty > v_free then
    raise exception 'DEC-85: % pc(s) cannot be issued to the store: only % pc(s) came back as ready sellable goods',
      new.qty, v_free using errcode = 'P0001';
  end if;
  select m.qty, m.movement_type, l.gs_item_id, tl.location_class as to_class,
         m.from_location_id, s.location_id as store_loc
    into v_mv
    from public.stock_movements m
    join public.stock_lots l on l.id = m.lot_id
    left join public.inventory_locations tl on tl.id = m.to_location_id
    left join public.intermediate_stores s on s.id = new.store_id
   where m.id = new.stock_movement_id;
  if not found or v_mv.gs_item_id is distinct from new.gs_item_id or v_mv.qty <> new.qty
     or v_mv.to_class is distinct from 'MAIN_STORE' or v_mv.from_location_id is distinct from v_mv.store_loc then
    raise exception 'DEC-85: an Issue To Store line needs its matching stock movement (store -> Main Store, same item and qty)'
      using errcode = 'P0001';
  end if;
  new.issued_by := v_actor;
  new.issued_at := now();
  return new;
end;
$$;
revoke all on function rms_private.gs_store_issue_lines_guard() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 6. Routing progress
-- ---------------------------------------------------------------------------------------------
create or replace function rms_private.gs_store_routing_progress(p_gs_id uuid)
returns table (
  store_id      uuid,
  store_code    text,
  store_name    text,
  total_qty     integer,
  unrouted_qty  integer,
  at_dept_qty   integer,
  no_work_qty   integer,
  status        text
)
language sql
stable
set search_path = ''
as $$
  with items as (
    select gi.id, rms_private.gs_item_store(gi.id) as store_id, gi.received_qty,
           rms_private.gs_item_acknowledged(gi.id) as acked
      from public.gs_items gi
     where gi.gs_id = p_gs_id and gi.removed_at is null and gi.received_qty > 0
  ),
  per_item as (
    select i.store_id, i.received_qty, i.acked,
           -- DEC-88: a Complete Sales Return is never routed to departments.
           case when not i.acked then i.received_qty
                when rms_private.gs_is_csr_store_flow(p_gs_id) then 0
                else rms_private.gs_item_routable_qty(i.id) end as unrouted,
           coalesce((select sum(rl.qty_sent - rl.qty_received)
                       from public.department_routing_lines rl
                       join public.department_routings r on r.id = rl.routing_id
                      where rl.gs_item_id = i.id
                        and r.status in ('DISPATCHED', 'PARTIALLY_RECEIVED')), 0) as at_dept,
           coalesce((select sum(p.qty) from public.department_routing_plan_lines p
                      where p.gs_item_id = i.id and p.status = 'NO_WORK'), 0) as no_work
      from items i
     where i.store_id is not null
  ),
  agg as (
    select p.store_id, sum(p.received_qty)::integer as total_qty,
           sum(p.unrouted)::integer as unrouted_qty, sum(p.at_dept)::integer as at_dept_qty,
           sum(p.no_work)::integer as no_work_qty, bool_and(p.acked) as acked
      from per_item p
     group by p.store_id
  )
  select a.store_id, s.code, s.name, a.total_qty, a.unrouted_qty, a.at_dept_qty, a.no_work_qty,
         case when not a.acked then 'AWAITING_ACKNOWLEDGEMENT'
              when a.unrouted_qty > 0 then 'ROUTING_PENDING'
              when a.at_dept_qty > 0 then 'AT_DEPARTMENTS'
              else 'READY_FOR_ANALYSIS' end
    from agg a
    join public.intermediate_stores s on s.id = a.store_id
   order by s.sort_order, s.code
$$;
revoke all on function rms_private.gs_store_routing_progress(uuid) from public, anon, authenticated;
grant execute on function rms_private.gs_store_routing_progress(uuid) to rms_api;
comment on function rms_private.gs_store_routing_progress(uuid) is
  'DEC-67: per Intermediate Store on a GS: AWAITING_ACKNOWLEDGEMENT → ROUTING_PENDING → AT_DEPARTMENTS / READY_FOR_ANALYSIS.';


-- ---------------------------------------------------------------------------------------------
-- 7. Transfer slip goods slips
-- ---------------------------------------------------------------------------------------------
create or replace function rms_private.transfer_slip_gs_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_gs   record;
  v_slip text;
begin
  if tg_op <> 'INSERT' then
    raise exception 'DEC-65: the goods slips of a transfer slip are fixed' using errcode = '42501';
  end if;
  select status into v_slip from public.transfer_slips where id = new.slip_id;
  if v_slip is distinct from 'GENERATED' then
    raise exception 'DEC-65: goods slips are added only while the transfer slip is being generated' using errcode = '23514';
  end if;
  select g.gs_no, g.status, g.category_code, g.categorisation_locked_at into v_gs
    from public.goods_slips g where g.id = new.gs_id for update;
  -- DEC-88: a Complete Sales Return (booked into Inward Staging) goes on transfer slips too.
  if v_gs.status is distinct from 'PENDING_TRANSFER_SLIP' or v_gs.category_code is null
     or v_gs.category_code not in ('RO', 'CSR')
     or v_gs.categorisation_locked_at is null then
    raise exception 'DEC-65: goods slip % is not waiting for a transfer slip (status %)', v_gs.gs_no, v_gs.status
      using errcode = '23514';
  end if;
  if exists (select 1 from public.gs_edit_requests r where r.gs_id = new.gs_id and r.status = 'OPEN') then
    raise exception 'DEC-65: goods slip % has an open edit request', v_gs.gs_no using errcode = '23514';
  end if;
  new.gs_no_snapshot := v_gs.gs_no;
  return new;
end
$$;
revoke all on function rms_private.transfer_slip_gs_guard() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 8. Closure checklist
-- ---------------------------------------------------------------------------------------------
create or replace function rms_private.gs_closure_checklist(p_gs_id uuid)
returns table (
  sort_order  integer,
  code        text,
  rule_ref    text,
  applicable  boolean,
  passed      boolean,
  explanation text,
  details     jsonb
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_gs            record;
  v_csr           boolean;
  v_csr_legacy    boolean;
  v_rows          jsonb;
  v_count         integer;
  v_needs_dec     boolean;
  v_has_dec       boolean;
  v_issued        integer;
  v_ac_flow       boolean;
  v_open_rounds   jsonb;
  v_open_count    integer;
  v_last_round    integer;
  v_pending       integer;
  v_dslips        jsonb;
  v_ready         integer;
  v_cn_lines      integer;
  v_notified      boolean;
begin
  select g.id, g.gs_no, g.status, g.category_code, g.has_discrepancy
    into v_gs from public.goods_slips g where g.id = p_gs_id;
  if not found then
    raise exception 'Goods slip % not found', p_gs_id using errcode = 'P0002';
  end if;
  v_csr := coalesce(v_gs.category_code = 'CSR', false);
  -- DEC-88: the P2-04 packaging handover / check apply to the legacy CSR path only; a CSR on the
  -- Intermediate Store flow went through transfer slips, Issue To Store and Accounts.
  v_csr_legacy := v_csr and not rms_private.gs_is_csr_store_flow(p_gs_id);
  v_ac_flow := exists (select 1 from public.ac_action_slips s where s.gs_id = p_gs_id);

  -- 1. Status (§6.5).
  return query select 10, 'GS_STATUS', '§6.5', true,
    v_gs.status in ('IN_PROCESS', 'COMMERCIAL_RESOLUTION', 'AWAITING_NOTIFICATION'),
    case when v_gs.status in ('IN_PROCESS', 'COMMERCIAL_RESOLUTION', 'AWAITING_NOTIFICATION')
         then 'The GS is in a closable stage (' || v_gs.status || ')'
         else 'The GS is ' || v_gs.status || '; only an in-process / commercial-resolution GS can close' end,
    jsonb_build_object('status', v_gs.status);

  -- 2. Nothing in TRANSIT, PENDING_HOLD or INWARD_STAGING, nothing marked Pending (BP) (G-15).
  select coalesce(jsonb_agg(jsonb_build_object(
           'lot_id', l.id, 'location_code', loc.code, 'location_class', loc.location_class,
           'condition_class', l.condition_class, 'qty', b.qty, 'is_pending', l.is_pending)
           order by loc.code), '[]'::jsonb), count(*)
    into v_rows, v_count
    from public.stock_lots l
    join public.stock_balances b on b.lot_id = l.id and b.qty > 0
    join public.inventory_locations loc on loc.id = b.location_id
   where l.gs_id = p_gs_id
     and (loc.location_class in ('TRANSIT', 'PENDING_HOLD', 'INWARD') or l.is_pending);
  return query select 20, 'STOCK_NOT_IN_TRANSIT', 'G-15', true, v_count = 0,
    case when v_count = 0 then 'No stock of this GS is in transit, pending hold or inward staging'
         else v_count || ' stock balance(s) still in transit / pending hold / inward staging' end,
    jsonb_build_object('lots', v_rows);

  -- 3. Every remaining piece is in a terminal or accounted location (G-15, BR-30). DEC-57 (Q11):
  --    pieces the A/c Actions flow moved to the Rejected Hold (Not Allowed) are accounted.
  select coalesce(jsonb_agg(jsonb_build_object(
           'lot_id', l.id, 'location_code', loc.code, 'location_class', loc.location_class,
           'condition_class', l.condition_class, 'qty', b.qty,
           'reason', case when loc.location_class in ('REJECTED_HOLD', 'HAZARD_QUARANTINE')
                          then 'NO_DISPOSITION' else 'NOT_TERMINAL' end)
           order by loc.code), '[]'::jsonb), count(*)
    into v_rows, v_count
    from public.stock_lots l
    join public.stock_balances b on b.lot_id = l.id and b.qty > 0
    join public.inventory_locations loc on loc.id = b.location_id
   where l.gs_id = p_gs_id
     and not l.is_pending
     and loc.location_class not in ('TRANSIT', 'PENDING_HOLD', 'INWARD')
     and not (
       loc.location_class in ('MAIN_STORE', 'DISPATCHED', 'CREDITED', 'SCRAP_DISPOSED',
                              'SPARE_PARTS', 'NON_FUNCTIONAL')
       or (loc.location_class in ('REJECTED_HOLD', 'HAZARD_QUARANTINE')
           and exists (select 1 from public.rejections r where r.gs_item_id = l.gs_item_id))
       or (loc.location_class = 'REJECTED_HOLD'
           and exists (select 1 from public.stock_movements m
                        where m.lot_id = l.id and m.to_location_id = loc.id
                          and m.reference_type in ('ac_action_slips', 'dispatch_slips')))
     );
  return query select 30, 'STOCK_ACCOUNTED', 'G-15', true, v_count = 0,
    case when v_count = 0 then 'Every piece is issued, dispatched, with the Spare Parts Manager or on hold with a disposition'
         else v_count || ' stock balance(s) not yet in a terminal or accounted location' end,
    jsonb_build_object('lots', v_rows);

  -- 4. No open pendency (G-08 / G-15).
  select count(*) into v_count from public.pendencies p where p.gs_id = p_gs_id and p.status = 'OPEN';
  return query select 40, 'NO_OPEN_PENDENCY', 'G-08', true, v_count = 0,
    case when v_count = 0 then 'No open Pending (BP) pendency'
         else v_count || ' open Pending (BP) pendency(ies)' end,
    jsonb_build_object('open_pendencies', v_count);

  -- 5. No open discrepancy.
  select count(*) into v_count
    from (
      select t.id from public.custody_transfers t
       where t.gs_id = p_gs_id and t.status = 'DISCREPANCY'
      union all
      select a.id from public.stock_adjustments a
        join public.stock_lots l on l.id = a.lot_id
       where l.gs_id = p_gs_id and a.status = 'REQUESTED'
    ) d;
  return query select 50, 'NO_OPEN_DISCREPANCY', 'G-15', true,
    v_count = 0 and not v_gs.has_discrepancy,
    case when v_count = 0 and not v_gs.has_discrepancy then 'No open custody discrepancy or stock adjustment'
         else greatest(v_count, 1) || ' open discrepancy / adjustment request(s)' end,
    jsonb_build_object('open_discrepancies', v_count, 'has_discrepancy_flag', v_gs.has_discrepancy);

  -- 6. RM Step-7 CN decision (BR-32), not on the A/c Actions flow.
  v_needs_dec := not v_ac_flow and (v_csr or exists (
    select 1 from public.rm_item_actions a
      join public.gs_items gi on gi.id = a.gs_item_id
     where gi.gs_id = p_gs_id and a.is_current
       and a.action_code in ('ISSUE_CN', 'SEND_NEW', 'SEND_REPAIRED')));
  v_has_dec := exists (select 1 from public.rm_cn_decisions d where d.gs_id = p_gs_id and d.is_current);
  return query select 60, 'CN_DECISION_RECORDED', 'BR-32', v_needs_dec, (not v_needs_dec) or v_has_dec,
    case when v_ac_flow then 'On the A/c Actions flow the Replacement Manager''s finalised actions are the decision'
         when not v_needs_dec then 'No commercial resolution needed (no CN / replacement action)'
         when v_has_dec then 'The Replacement Manager''s CN decision is recorded'
         else 'The Replacement Manager''s Step-7 CN decision is missing' end,
    jsonb_build_object('decision_recorded', v_has_dec);

  -- 6b. AMD-18 + DEC-57: every final-action round has a CURRENT A/c Actions slip that Accounts
  --     completed.
  with rounds as (
    select distinct act.round_no
      from public.rm_item_actions act
      join public.gs_items gi on gi.id = act.gs_item_id
     where gi.gs_id = p_gs_id and act.is_current
  ),
  st as (
    select r.round_no, s.id as slip_id, s.slip_no, s.version_no,
           exists (select 1 from public.ac_entry_completions c where c.ac_action_slip_id = s.id) as completed
      from rounds r
      left join public.ac_action_slips s
             on s.gs_id = p_gs_id and s.round_no = r.round_no and s.status = 'CURRENT'
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'round_no', st.round_no, 'ac_action_slip_id', st.slip_id, 'slip_no', st.slip_no,
           'version_no', st.version_no, 'completed', st.completed) order by st.round_no)
           filter (where st.slip_id is null or not st.completed), '[]'::jsonb),
         count(*) filter (where st.slip_id is null or not st.completed)
    into v_open_rounds, v_open_count
    from st;
  return query select 65, 'AC_ENTRY_COMPLETE', 'AMD-18', v_ac_flow, (not v_ac_flow) or v_open_count = 0,
    case when not v_ac_flow then 'Not on the A/c Actions flow'
         when v_open_count = 0 then 'Accounts completed the CN / Challan entry of every A/c Actions slip'
         else v_open_count || ' final-action round(s) without a finalised A/c Actions slip completed by Accounts' end,
    jsonb_build_object('open_rounds', v_open_rounds);

  -- 6c. DEC-57 (Q10): the goods slip stays open until every Pending piece got a final action.
  select coalesce(max(act.round_no), 0) into v_last_round
    from public.rm_item_actions act
    join public.gs_items gi on gi.id = act.gs_item_id
   where gi.gs_id = p_gs_id and act.is_current;
  v_pending := case when v_last_round > 0
                    then rms_private.final_action_pending_qty(p_gs_id, v_last_round) else 0 end;
  return query select 66, 'NO_PENDING_REACTION', 'DEC-57', v_ac_flow, (not v_ac_flow) or v_pending = 0,
    case when not v_ac_flow then 'Not on the A/c Actions flow'
         when v_pending = 0 then 'No piece is waiting in Pending for a final action'
         else v_pending || ' pc(s) are Pending; the Replacement Manager must re-action them' end,
    jsonb_build_object('round_no', v_last_round, 'pending_qty', v_pending);

  -- 7. Every ALLOW_CN qty is covered by ISSUED credit notes / JVs (G-13, G-15).
  with allowed as (
    select dl.gs_item_id, sum(dl.qty)::int as qty
      from public.rm_cn_decisions d
      join public.rm_cn_decision_lines dl on dl.decision_id = d.id
     where d.gs_id = p_gs_id and d.is_current and dl.decision_code = 'ALLOW_CN'
     group by dl.gs_item_id),
  issued as (
    select cl.gs_item_id, sum(cl.qty)::int as qty
      from public.credit_notes cn
      join public.credit_note_lines cl on cl.credit_note_id = cn.id
     where cn.gs_id = p_gs_id and cn.status = 'ISSUED'
     group by cl.gs_item_id)
  select coalesce(jsonb_agg(jsonb_build_object(
           'gs_item_id', a.gs_item_id, 'line_no', gi.line_no, 'allowed_qty', a.qty,
           'issued_qty', coalesce(i.qty, 0)) order by gi.line_no), '[]'::jsonb),
         count(*) filter (where coalesce(i.qty, 0) < a.qty)
    into v_rows, v_count
    from allowed a
    join public.gs_items gi on gi.id = a.gs_item_id
    left join issued i on i.gs_item_id = a.gs_item_id;
  return query select 70, 'ALLOW_CN_COVERED', 'G-15', jsonb_array_length(v_rows) > 0, v_count = 0,
    case when jsonb_array_length(v_rows) = 0 then 'No quantity allowed for credit note'
         when v_count = 0 then 'Every ALLOW_CN quantity is covered by an issued CN / JV'
         else v_count || ' line(s) with ALLOW_CN quantity not yet covered by an issued CN / JV' end,
    jsonb_build_object('lines', v_rows);

  -- 8. Every DENY_CN_SEND_REPLACEMENT qty is dispatched (G-15).
  with denied as (
    select dl.gs_item_id, sum(dl.qty)::int as qty
      from public.rm_cn_decisions d
      join public.rm_cn_decision_lines dl on dl.decision_id = d.id
     where d.gs_id = p_gs_id and d.is_current and dl.decision_code = 'DENY_CN_SEND_REPLACEMENT'
     group by dl.gs_item_id),
  dispatched as (
    select rl.gs_item_id, sum(rl.qty)::int as qty
      from public.replacement_dispatches rd
      join public.replacement_dispatch_lines rl on rl.dispatch_id = rd.id
     where rd.gs_id = p_gs_id and rd.status = 'DISPATCHED'
     group by rl.gs_item_id)
  select coalesce(jsonb_agg(jsonb_build_object(
           'gs_item_id', d.gs_item_id, 'line_no', gi.line_no, 'denied_qty', d.qty,
           'dispatched_qty', coalesce(x.qty, 0)) order by gi.line_no), '[]'::jsonb),
         count(*) filter (where coalesce(x.qty, 0) < d.qty)
    into v_rows, v_count
    from denied d
    join public.gs_items gi on gi.id = d.gs_item_id
    left join dispatched x on x.gs_item_id = d.gs_item_id;
  return query select 80, 'DENY_QTY_DISPATCHED', 'G-15', jsonb_array_length(v_rows) > 0, v_count = 0,
    case when jsonb_array_length(v_rows) = 0 then 'No quantity denied for credit note'
         when v_count = 0 then 'Every replacement (CN denied) quantity is dispatched'
         else v_count || ' line(s) with a replacement not yet dispatched' end,
    jsonb_build_object('lines', v_rows);

  -- 8b. AMD-19 + DEC-57: every Dispatch Slip of the goods slip (one per round) is dispatched.
  select coalesce(jsonb_agg(jsonb_build_object(
           'dispatch_slip_id', d.id, 'slip_no', d.slip_no, 'status', d.status)
           order by d.generated_at), '[]'::jsonb),
         count(*) filter (where d.status = 'READY')
    into v_dslips, v_ready
    from public.dispatch_slips d where d.gs_id = p_gs_id;
  return query select 85, 'DISPATCH_SLIP_DISPATCHED', 'AMD-19', jsonb_array_length(v_dslips) > 0,
    v_ready = 0,
    case when jsonb_array_length(v_dslips) = 0 then 'No Dispatch Slip (no action line ships goods, or Accounts not complete yet)'
         when v_ready = 0 then 'Every Dispatch Slip is dispatched'
         else v_ready || ' Dispatch Slip(s) not dispatched yet' end,
    jsonb_build_object('dispatch_slips', v_dslips);

  -- 9. Every issued CN / JV has a PRIOR_INFO_SENT notification (BR-38). On the A/c Actions flow a
  --    CN entered by Accounts on any CURRENT slip (every round) needs a PRIOR_INFO_SENT record.
  select coalesce(jsonb_agg(jsonb_build_object(
           'credit_note_id', cn.id, 'voucher_no', coalesce(cn.cn_no, cn.jv_no),
           'cn_type_code', cn.cn_type_code,
           'notified', exists (select 1 from public.party_notifications pn
                                where pn.credit_note_id = cn.id and pn.status_code = 'PRIOR_INFO_SENT'))
           order by cn.issued_at), '[]'::jsonb), count(*)
    into v_rows, v_issued
    from public.credit_notes cn
   where cn.gs_id = p_gs_id and cn.status = 'ISSUED';
  select count(*) into v_count from jsonb_array_elements(v_rows) e where not (e->>'notified')::boolean;

  select count(*) into v_cn_lines
    from public.ac_entry_lines e
    join public.ac_action_slips s on s.id = e.ac_action_slip_id
   where s.gs_id = p_gs_id and s.status = 'CURRENT' and e.cn_no is not null;
  -- DEC-71 (P11): the store flow records one CN per goods slip (ac_gs_entries).
  v_cn_lines := v_cn_lines + (
    select count(*)::integer
      from public.ac_gs_entries e
      join public.ac_action_slips s on s.id = e.ac_action_slip_id
     where s.gs_id = p_gs_id and s.status = 'CURRENT' and e.cn_no is not null);
  v_notified := exists (select 1 from public.party_notifications pn
                         where pn.gs_id = p_gs_id and pn.status_code = 'PRIOR_INFO_SENT');
  if v_cn_lines > 0 and not v_notified then
    v_count := v_count + 1;
  end if;

  return query select 90, 'PRIOR_NOTIFICATION', 'BR-38', v_issued > 0 or v_cn_lines > 0, v_count = 0,
    case when v_issued = 0 and v_cn_lines = 0 then 'No CN / JV issued, so no prior notification is required'
         when v_count = 0 then 'The party was notified of every issued CN / JV before closure'
         when v_cn_lines > 0 and not v_notified then 'The party has not been notified of the CN(s) entered by Accounts (PRIOR_INFO_SENT)'
         else v_count || ' issued CN / JV without a prior party notification (PRIOR_INFO_SENT)' end,
    jsonb_build_object('credit_notes', v_rows, 'ac_entry_cn_lines', v_cn_lines, 'gs_notified', v_notified);

  -- 10–12. Complete Sales Return closure (BR-09, BR-39, DD r80).
  select count(*) into v_count
    from public.custody_transfers t
   where t.gs_id = p_gs_id and t.purpose_code = 'CSR_WITH_PACKAGING' and t.with_packaging
     and t.status in ('ACCEPTED', 'RECONCILED');
  return query select 100, 'CSR_PACKAGING_HANDOVER', 'BR-39', v_csr_legacy, (not v_csr_legacy) or v_count > 0,
    case when not v_csr_legacy then case when v_csr then 'Complete Sales Return on the Intermediate Store flow (DEC-88): no packaging handover' else 'Not a Complete Sales Return' end
         when v_count > 0 then 'The goods were handed over with packaging and accepted'
         else 'The CSR handover with packaging has not been accepted yet' end,
    jsonb_build_object('accepted_transfers', v_count);

  select count(*) into v_count
    from public.packaging_replacements pr
    join public.stock_lots l on l.id = pr.lot_id
   where l.gs_id = p_gs_id;
  return query select 110, 'CSR_PACKAGING_CHECK', 'BR-39', v_csr_legacy, (not v_csr_legacy) or v_count > 0,
    case when not v_csr_legacy then case when v_csr then 'Complete Sales Return on the Intermediate Store flow (DEC-88): no packaging check' else 'Not a Complete Sales Return' end
         when v_count > 0 then 'The packaging check is recorded'
         else 'No packaging check is recorded for this CSR' end,
    jsonb_build_object('packaging_checks', v_count);

  return query select 120, 'CSR_CN_ISSUED', 'BR-39', v_csr, (not v_csr) or v_issued > 0 or v_cn_lines > 0,
    case when not v_csr then 'Not a Complete Sales Return'
         when v_issued > 0 or v_cn_lines > 0 then 'A credit note / JV is issued'
         else 'No credit note / JV is issued for this CSR' end,
    jsonb_build_object('issued_credit_notes', v_issued, 'ac_entry_cn_lines', v_cn_lines);
end
$$;
revoke all on function rms_private.gs_closure_checklist(uuid) from public, anon, authenticated;
grant execute on function rms_private.gs_closure_checklist(uuid) to rms_api;

-- ---------------------------------------------------------------------------------------------
-- 9. No department routing on a Complete Sales Return (DEC-88: pieces assumed working / sellable;
--    the store issues them to the Main Store).
-- ---------------------------------------------------------------------------------------------
create or replace function rms_private.csr_no_department_routing()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if rms_private.gs_is_csr_store_flow(new.gs_id) then
    raise exception 'DEC-88: a Complete Sales Return is not routed to departments; the store issues its pieces to the store'
      using errcode = '23514';
  end if;
  return new;
end
$$;
revoke all on function rms_private.csr_no_department_routing() from public, anon, authenticated;

create trigger department_routing_plan_lines_csr_guard
  before insert on public.department_routing_plan_lines
  for each row execute function rms_private.csr_no_department_routing();
create trigger department_routings_csr_guard
  before insert on public.department_routings
  for each row execute function rms_private.csr_no_department_routing();

