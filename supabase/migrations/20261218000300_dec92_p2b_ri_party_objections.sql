-- =============================================================================================
-- DEC-92 P2b (user spec 2026-12-18, section 4): after the Allowed / Not Allowed verdict the
-- Intermediate Store RI may still act on a party objection for ANY item (Allowed or Not Allowed):
-- a request for a new replacement piece or a Credit Note, escalated for Management approval.
--
-- Built on the DEC-75 path (gs_management_approval_requests + gs_management_request_lines): RI,
-- i.e. a holder of item_verdicts.create (DEC-92 P2), may now send the pieces of any store's item,
-- not only his own store's. Every other rule is unchanged: the item's store submitted its
-- analysis (the pieces have a current decision = the "previous action"), the qty is free, the
-- proposal is in store_analysis.management_proposals and the resolved profile (G-21), one OPEN
-- request per goods slip, Management decides (DEC-70) and Issue CN stays Management-only.
-- Before the store analysis RI changes the verdict itself (until the transfer slips).
-- Both guards are redefined in full (latest bodies: 20261125000200 and 20261123000300) with only
-- the permission check widened. No guard G-01...G-23 is weakened.
-- =============================================================================================

create or replace function rms_private.gs_management_request_lines_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_req      record;
  v_status   text;
  v_item     record;
  v_store    uuid;
  v_store_nm text;
  v_from     text;
  v_prop     text;
  v_free     integer;
  v_actor    uuid := rms_private.current_actor();
begin
  if tg_op <> 'INSERT' then
    raise exception 'DEC-75: a line sent for Management approval is history (append-only)'
      using errcode = '42501';
  end if;
  select r.gs_id, r.status into v_req
    from public.gs_management_approval_requests r where r.id = new.request_id;
  if not found or v_req.status <> 'OPEN' then
    raise exception 'DEC-75: pieces are added only to an OPEN Management approval request'
      using errcode = '23514';
  end if;
  select gi.gs_id, gi.product_id, gi.line_no into v_item
    from public.gs_items gi where gi.id = new.gs_item_id;
  if not found or v_item.gs_id <> v_req.gs_id or new.gs_id <> v_req.gs_id then
    raise exception 'DEC-75: the item is not on the goods slip of the request' using errcode = '23514';
  end if;
  select status into v_status from public.goods_slips where id = new.gs_id for update;
  if v_status is null or v_status not in ('STORE_PROCESSING', 'ANALYSIS_COMPLETED') then
    raise exception 'DEC-75: pieces are sent for Management approval between the store analysis and Accounts (status %)',
      coalesce(v_status, 'missing') using errcode = '23514';
  end if;
  v_store := rms_private.gs_item_store(new.gs_item_id);
  if v_store is null then
    raise exception 'DEC-75: item line % is on no Intermediate Store''s transfer slip', v_item.line_no
      using errcode = '23514';
  end if;
  select name into v_store_nm from public.intermediate_stores where id = v_store;
  -- DEC-92 (P2b): the Intermediate Store RI (item_verdicts.create) handles the party's objections
  -- for ANY item of the goods slip, whichever store holds it.
  if not coalesce((rms_private.user_holds_permission(v_actor, 'store_analysis', 'create')
                   and rms_private.user_acts_for_store(v_actor, v_store))
                  or rms_private.user_holds_permission(v_actor, 'item_verdicts', 'create'), false) then
    raise exception 'DEC-75: item line % belongs to %; only a user of that store (or the Intermediate Store RI) sends its pieces to Management',
      v_item.line_no, v_store_nm using errcode = '42501';
  end if;
  if not exists (select 1 from public.gs_store_analyses a
                  where a.gs_id = new.gs_id and a.store_id = v_store) then
    raise exception 'DEC-75: % sends pieces to Management with or after its analysis submission', v_store_nm
      using errcode = '23514';
  end if;
  -- The "previous action": the store's (or Management's) current decision of these pieces.
  select a.action_label into v_from
    from public.rm_item_actions a
   where a.gs_item_id = new.gs_item_id and a.is_current
     and a.condition_field_id is not distinct from new.condition_field_id
     and a.action_code = new.from_action_code
   limit 1;
  if not found then
    raise exception 'DEC-75: item line % has no current % decision to send', v_item.line_no, new.from_action_code
      using errcode = '23514';
  end if;
  v_free := rms_private.gs_request_free_qty(new.gs_item_id, new.condition_field_id, new.from_action_code);
  if new.qty > v_free then
    raise exception 'DEC-75: item line %: % pc(s) of % are free to send, not %', v_item.line_no, v_free,
      new.from_action_code, new.qty using errcode = '23514';
  end if;
  if not (new.proposed_action_code = any (rms_private.store_proposal_actions())) then
    raise exception 'DEC-75: % is not a proposal a store may send to Management', new.proposed_action_code
      using errcode = '23514';
  end if;
  select r.label into v_prop
    from rms_private.resolve_item_field_profile(
           v_item.product_id,
           (select g.item_field_profile_version_id from public.goods_slips g where g.id = new.gs_id)) r
   where r.field_group = 'ACTION' and r.code = new.proposed_action_code;
  if not found then
    raise exception 'G-21: action % is not allowed by the resolved profile of item line %',
      new.proposed_action_code, v_item.line_no using errcode = 'P0001';
  end if;
  new.store_id := v_store;
  new.from_action_label := coalesce(v_from, new.from_action_code);
  new.proposed_action_label := coalesce(v_prop, new.proposed_action_code);
  new.condition_label := (select c.field_label from rms_private.item_current_conditions(new.gs_item_id) c
                           where c.field_id = new.condition_field_id);
  new.requested_by := v_actor;
  new.requested_at := now();
  return new;
end
$$;
revoke all on function rms_private.gs_management_request_lines_guard() from public, anon, authenticated;

create or replace function rms_private.gs_management_approval_requests_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_status  text;
  v_store   text;
  v_actor   uuid := rms_private.current_actor();
begin
  if tg_op = 'UPDATE' then
    -- DEC-70: Management resolves an OPEN request by approving the goods slip (only the
    -- resolution columns change; the request itself is history).
    if old.status <> 'OPEN' or new.status <> 'RESOLVED'
       or (to_jsonb(new) - array['status', 'resolved_by', 'resolved_at', 'approval_id', 'updated_at'])
          <> (to_jsonb(old) - array['status', 'resolved_by', 'resolved_at', 'approval_id', 'updated_at']) then
      raise exception 'DEC-70: a Management approval request is only resolved (OPEN → RESOLVED) by an approval'
        using errcode = '42501';
    end if;
    if not coalesce(rms_private.user_holds_permission(v_actor, 'management_approval', 'approve'), false) then
      raise exception 'DEC-70: only Management resolves a Management approval request' using errcode = '42501';
    end if;
    if not exists (select 1 from public.gs_management_approvals a
                    where a.id = new.approval_id and a.gs_id = new.gs_id) then
      raise exception 'DEC-70: the request is resolved by an approval of the same goods slip' using errcode = '23514';
    end if;
    new.resolved_by := v_actor;
    new.resolved_at := now();
    return new;
  end if;
  if tg_op <> 'INSERT' then
    raise exception 'DEC-69: a Management approval request is kept as history' using errcode = '42501';
  end if;
  select status into v_status from public.goods_slips where id = new.gs_id for update;
  if v_status is null or v_status not in ('STORE_PROCESSING', 'ANALYSIS_COMPLETED') then
    raise exception 'DEC-69: a goods slip is sent for Management approval during or after the store analysis (current status: %)',
      coalesce(v_status, 'missing') using errcode = '23514';
  end if;
  select name into v_store from public.intermediate_stores where id = new.store_id;
  -- DEC-92 (P2b): or the Intermediate Store RI (item_verdicts.create), for any store's goods.
  if not coalesce((rms_private.user_holds_permission(v_actor, 'store_analysis', 'create')
                   and rms_private.user_acts_for_store(v_actor, new.store_id))
                  or rms_private.user_holds_permission(v_actor, 'item_verdicts', 'create'), false) then
    raise exception 'DEC-69: only a user of an Intermediate Store on the goods slip (or the Intermediate Store RI) sends it for Management approval'
      using errcode = '42501';
  end if;
  if not exists (select 1 from rms_private.gs_store_routing_progress(new.gs_id) p
                  where p.store_id = new.store_id) then
    raise exception 'DEC-69: % has no goods on this goods slip', coalesce(v_store, '?') using errcode = '23514';
  end if;
  -- Q36 (user 2026-11-23): the store submits its own analysis first.
  if not exists (select 1 from public.gs_store_analyses a
                  where a.gs_id = new.gs_id and a.store_id = new.store_id) then
    raise exception 'DEC-69 (Q36): % submits its own analysis of this goods slip before sending it for Management approval',
      coalesce(v_store, '?') using errcode = '23514';
  end if;
  new.status := 'OPEN';
  new.store_name_snapshot := v_store;
  new.reason := btrim(new.reason);
  new.requested_by := v_actor;
  new.requested_at := now();
  new.resolved_by := null;
  new.resolved_at := null;
  new.approval_id := null;
  return new;
end
$$;
revoke all on function rms_private.gs_management_approval_requests_guard() from public, anon, authenticated;
