-- =============================================================================================
-- DEC-116 (user request 2026-12-30): the Admin corrects a wrong E-Commerce gate entry (date,
-- platform, order id, products, quantity) from the screen.
--
-- A gate entry stays closed for everybody else. The correction is possible only with the permission
-- ecommerce_entry_correct.edit, with a reason in the history written in the same transaction, and
-- only while the return is not voided, not closed and has no credit note. Date, products and quantity
-- are fixed once the goods are issued to the Technician; platform and order id do not touch the goods
-- and stay correctable. An answer given for the wrong entry is taken back to the portal check.
-- =============================================================================================

insert into public.permissions (module_code, action, description) values
  ('ecommerce_entry_correct', 'edit', 'E-Commerce gate entries: correct a wrong entry (Admin, DEC-116)')
on conflict (module_code, action) do nothing;

insert into public.role_permissions (role_id, permission_id, scope)
select r.id, p.id, 'all'
  from public.roles r
  join public.permissions p on p.module_code = 'ecommerce_entry_correct' and p.action = 'edit'
 where r.code = 'SUPER_ADMIN'
on conflict (role_id, permission_id) do nothing;

-- True only inside a correction: its history row (reason, acting user) is written in this transaction.
create function rms_private.ecom_correcting(p_return uuid) returns boolean
language sql stable set search_path = '' as $$
  select coalesce(rms_private.user_holds_permission(rms_private.current_actor(), 'ecommerce_entry_correct', 'edit'), false)
     and exists (select 1 from public.ecommerce_return_events e
                  where e.return_id = p_return and e.event_code = 'ENTRY_CORRECTED'
                    and e.created_at >= now() and e.actor_id = rms_private.current_actor()
                    and length(btrim(coalesce(e.details ->> 'reason', ''))) >= 3)
$$;

-- p_goods: the correction changes the date, a product or a quantity.
create function rms_private.ecom_assert_correctable(p_return uuid, p_goods boolean) returns void
language plpgsql stable set search_path = '' as $$
declare v_ret public.ecommerce_returns%rowtype;
begin
  select * into v_ret from public.ecommerce_returns r where r.id = p_return;
  if v_ret.status not in ('DRAFT', 'IN_CHECKING', 'PENDING_TICKET', 'TICKET_RAISED', 'PENDING_UNBOXING') then
    raise exception 'ECOM_INVALID_STATE: a % return cannot be corrected', v_ret.status using errcode = '23514';
  end if;
  if p_goods and v_ret.handover_id is not null then
    raise exception 'ECOM_INVALID_STATE: the goods of this return are issued; date, products and quantity are fixed' using errcode = '23514';
  end if;
  if exists (select 1 from public.ecommerce_refund_credit_notes c where c.return_id = p_return) then
    raise exception 'ECOM_INVALID_STATE: a return with a credit note cannot be corrected' using errcode = '23514';
  end if;
  if exists (select 1 from public.ecommerce_refund_cn_choices c
              join public.ecommerce_return_items i on i.id = c.item_id where i.return_id = p_return) then
    raise exception 'ECOM_INVALID_STATE: Accounts already verified the credit note of this return' using errcode = '23514';
  end if;
end $$;

revoke all on function rms_private.ecom_correcting(uuid), rms_private.ecom_assert_correctable(uuid, boolean) from public, anon, authenticated;
grant execute on function rms_private.ecom_correcting(uuid), rms_private.ecom_assert_correctable(uuid, boolean) to rms_api;

CREATE OR REPLACE FUNCTION rms_private.ecommerce_returns_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_actor   uuid := rms_private.current_actor();
  v_pattern text;
  v_ticket  public.ecommerce_tickets%rowtype;
  v_qty     bigint;
begin
  if tg_op = 'DELETE' then
    raise exception 'ECOM_RETURN_IMMUTABLE: an E-Commerce Return is never deleted; void it instead'
      using errcode = '42501';
  end if;

  if tg_op = 'INSERT' then
    if not coalesce(rms_private.user_holds_permission(v_actor, 'ecommerce_returns', 'create'), false) then
      raise exception 'ECOM_FORBIDDEN: recording an E-Commerce Return needs ecommerce_returns.create'
        using errcode = '42501';
    end if;
    if new.status <> 'DRAFT' or new.submitted_at is not null or new.voided_at is not null
       or new.closed_at is not null or new.resolved_at is not null or new.unboxed_at is not null then
      raise exception 'ECOM_INVALID_STATE: an E-Commerce Return starts as DRAFT' using errcode = '23514';
    end if;
    if new.entry_date > rms_private.business_today() then
      raise exception 'ECOM_ENTRY_DATE_FUTURE: the entry date cannot be later than today' using errcode = '23514';
    end if;
    -- DEC-109: one date is handed over once and as a whole; nothing joins it afterwards.
    perform rms_private.ecom_lock_date(new.entry_date);
    if exists (select 1 from public.ecommerce_handovers h where h.entry_date = new.entry_date) then
      raise exception 'ECOM_DATE_HANDED_OVER: the goods of % are already issued to the Technician; record this parcel on another date',
        to_char(new.entry_date, 'DD-MM-YYYY') using errcode = '23514';
    end if;
    if not rms_private.ecom_option_active('ECOM_PLATFORM', new.platform_code) then
      raise exception 'ECOM_PLATFORM_UNKNOWN: platform % is not an active ECOM_PLATFORM option', new.platform_code
        using errcode = '23514';
    end if;
    select s.value #>> '{}' into v_pattern from public.system_settings s
     where s.key = 'ecommerce_order_id_pattern' and jsonb_typeof(s.value) = 'string';
    if new.order_id !~ coalesce(v_pattern, '^[A-Za-z0-9-]{3,40}$') then
      raise exception 'ECOM_ORDER_ID_INVALID: order id % does not match the configured pattern', new.order_id
        using errcode = '23514';
    end if;
    return new;
  end if;

  -- DEC-116: the Admin corrects a wrong gate entry; the history row with the reason comes first.
  if (new.entry_date, new.platform_code, new.platform_label, new.order_id, new.qty)
     is distinct from (old.entry_date, old.platform_code, old.platform_label, old.order_id, old.qty)
     or (old.status = 'PENDING_UNBOXING' and new.status = 'IN_CHECKING') then
    if not rms_private.ecom_correcting(old.id) then
      raise exception 'ECOM_RETURN_IMMUTABLE: the gate entry of an E-Commerce Return cannot be edited'
        using errcode = '42501';
    end if;
    perform rms_private.ecom_lock_date(least(old.entry_date, new.entry_date));
    perform rms_private.ecom_lock_date(greatest(old.entry_date, new.entry_date));
    perform rms_private.ecom_assert_correctable(
      old.id, (new.entry_date, new.qty) is distinct from (old.entry_date, old.qty));
    if (new.id, new.return_no, new.qc_routing_code, new.qc_routing_label, new.created_at, new.created_by,
        new.submitted_at, new.submitted_by, new.void_reason, new.voided_at, new.voided_by, new.closed_at,
        new.action_sheet_id, new.handover_id, new.good_qty, new.repair_qty, new.wastage_qty, new.cn_qty,
        new.unboxed_at, new.unboxed_by)
       is distinct from
       (old.id, old.return_no, old.qc_routing_code, old.qc_routing_label, old.created_at, old.created_by,
        old.submitted_at, old.submitted_by, old.void_reason, old.voided_at, old.voided_by, old.closed_at,
        old.action_sheet_id, old.handover_id, old.good_qty, old.repair_qty, old.wastage_qty, old.cn_qty,
        old.unboxed_at, old.unboxed_by) then
      raise exception 'ECOM_RETURN_IMMUTABLE: a correction changes only date, platform, order id and products'
        using errcode = '42501';
    end if;
    if new.entry_date is distinct from old.entry_date then
      if new.entry_date > rms_private.business_today() then
        raise exception 'ECOM_ENTRY_DATE_FUTURE: the entry date cannot be later than today' using errcode = '23514';
      end if;
      if exists (select 1 from public.ecommerce_handovers h
                  where h.entry_date in (old.entry_date, new.entry_date)) then
        raise exception 'ECOM_DATE_HANDED_OVER: the goods of % or % are already issued to the Technician',
          to_char(old.entry_date, 'DD-MM-YYYY'), to_char(new.entry_date, 'DD-MM-YYYY') using errcode = '23514';
      end if;
    end if;
    if new.platform_code is distinct from old.platform_code
       and not rms_private.ecom_option_active('ECOM_PLATFORM', new.platform_code) then
      raise exception 'ECOM_PLATFORM_UNKNOWN: platform % is not an active ECOM_PLATFORM option', new.platform_code
        using errcode = '23514';
    end if;
    if new.order_id is distinct from old.order_id then
      select s.value #>> '{}' into v_pattern from public.system_settings s
       where s.key = 'ecommerce_order_id_pattern' and jsonb_typeof(s.value) = 'string';
      if new.order_id !~ coalesce(v_pattern, '^[A-Za-z0-9-]{3,40}$') then
        raise exception 'ECOM_ORDER_ID_INVALID: order id % does not match the configured pattern', new.order_id
          using errcode = '23514';
      end if;
    end if;
    if new.status is distinct from old.status then
      -- The answer belonged to the wrong entry: back to the portal check.
      if not (old.status = 'PENDING_UNBOXING' and new.status = 'IN_CHECKING'
              and old.qc_routing_code = 'ISSUE_TO_CHECKING') then
        raise exception 'ECOM_INVALID_TRANSITION: % → % is not a correction', old.status, new.status
          using errcode = '23514';
      end if;
      if num_nonnulls(new.resolved_at, new.resolved_by, new.resolution_note) <> 0 then
        raise exception 'ECOM_INVALID_STATE: a return in the portal check has no answer' using errcode = '23514';
      end if;
      return new;
    end if;
    if old.resolved_at is not null
       and (new.platform_code, new.order_id, new.qty) is distinct from (old.platform_code, old.order_id, old.qty) then
      raise exception 'ECOM_INVALID_STATE: the answer was given for the old entry; it must be checked again'
        using errcode = '23514';
    end if;
    if (new.resolved_at, new.resolved_by, new.resolution_note)
       is distinct from (old.resolved_at, old.resolved_by, old.resolution_note) then
      raise exception 'ECOM_RETURN_IMMUTABLE: the portal resolution cannot be changed' using errcode = '42501';
    end if;
    return new;
  end if;

  if (new.id, new.return_no, new.qc_routing_code, new.qc_routing_label, new.created_at, new.created_by)
     is distinct from
     (old.id, old.return_no, old.qc_routing_code, old.qc_routing_label, old.created_at, old.created_by) then
    raise exception 'ECOM_RETURN_IMMUTABLE: the gate entry of an E-Commerce Return cannot be edited'
      using errcode = '42501';
  end if;

  -- DEC-109: a return joins the handover of its own date, once, when the date is issued.
  if new.handover_id is distinct from old.handover_id then
    if old.handover_id is not null then
      raise exception 'ECOM_RETURN_IMMUTABLE: the handover of a return cannot be changed' using errcode = '42501';
    end if;
    if not coalesce(rms_private.user_holds_permission(v_actor, 'ecommerce_handover', 'create'), false) then
      raise exception 'ECOM_FORBIDDEN: only the E-Commerce Executive issues the goods of a date' using errcode = '42501';
    end if;
    if new.status is distinct from old.status
       or old.status not in ('IN_CHECKING', 'PENDING_TICKET', 'TICKET_RAISED', 'PENDING_UNBOXING')
       or not exists (select 1 from public.ecommerce_handovers h
                       where h.id = new.handover_id and h.entry_date = old.entry_date and h.status = 'ISSUED') then
      raise exception 'ECOM_INVALID_STATE: a % return cannot join this handover', old.status using errcode = '23514';
    end if;
  end if;

  if old.resolved_at is not null
     and (new.resolution_note, new.resolved_at, new.resolved_by)
         is distinct from (old.resolution_note, old.resolved_at, old.resolved_by) then
    raise exception 'ECOM_RETURN_IMMUTABLE: the portal resolution cannot be changed' using errcode = '42501';
  end if;
  if old.unboxed_at is not null
     and (new.action_sheet_id, new.good_qty, new.repair_qty, new.wastage_qty, new.cn_qty,
          new.unboxed_at, new.unboxed_by)
         is distinct from
         (old.action_sheet_id, old.good_qty, old.repair_qty, old.wastage_qty, old.cn_qty,
          old.unboxed_at, old.unboxed_by) then
    raise exception 'ECOM_RETURN_IMMUTABLE: the receipt result cannot be changed' using errcode = '42501';
  end if;

  if new.status = old.status then
    if (new.submitted_at, new.submitted_by, new.void_reason, new.voided_at, new.voided_by, new.closed_at,
        new.resolved_at, new.unboxed_at)
       is distinct from
       (old.submitted_at, old.submitted_by, old.void_reason, old.voided_at, old.voided_by, old.closed_at,
        old.resolved_at, old.unboxed_at) then
      raise exception 'ECOM_RETURN_IMMUTABLE: lifecycle stamps change only with the status' using errcode = '42501';
    end if;
    return new;
  end if;

  if old.status in ('CLOSED', 'VOIDED') then
    raise exception 'ECOM_INVALID_TRANSITION: % is final', old.status using errcode = '23514';
  end if;

  if new.status = 'VOIDED' then
    if not coalesce(rms_private.user_holds_permission(v_actor, 'ecommerce_returns', 'delete'), false) then
      raise exception 'ECOM_FORBIDDEN: voiding needs ecommerce_returns.delete (Super Admin / Management)'
        using errcode = '42501';
    end if;
    if old.status = 'UNBOXED' then
      raise exception 'ECOM_INVALID_STATE: a return received by RI carries stock and cannot be voided' using errcode = '23514';
    end if;
    if new.handover_id is not null then
      raise exception 'ECOM_INVALID_STATE: the goods of this return are handed over; it cannot be voided' using errcode = '23514';
    end if;
    if exists (select 1 from public.ecommerce_refund_credit_notes c where c.return_id = new.id) then
      raise exception 'ECOM_INVALID_STATE: a return with a refund credit note cannot be voided' using errcode = '23514';
    end if;
    return new;
  end if;

  if old.status = 'DRAFT' then
    if not coalesce(rms_private.user_holds_permission(v_actor, 'ecommerce_returns', 'create'), false) then
      raise exception 'ECOM_FORBIDDEN: submitting needs ecommerce_returns.create' using errcode = '42501';
    end if;
    if exists (select 1 from public.ecommerce_return_media m
                where m.return_id = new.id and m.status = 'PENDING_UPLOAD') then
      raise exception 'ECOM_MEDIA_PENDING: a file is still uploading; finish or remove it' using errcode = '23514';
    end if;
    select sum(i.qty) into v_qty from public.ecommerce_return_items i where i.return_id = new.id;
    if v_qty is distinct from new.qty::bigint then
      raise exception 'ECOM_ITEMS_MISMATCH: the products of the order add up to %, not %', coalesce(v_qty, 0), new.qty
        using errcode = '23514';
    end if;
    if (old.qc_routing_code = 'ISSUE_TO_CHECKING' and new.status = 'IN_CHECKING')
       or (old.qc_routing_code = 'TICKET_RAISE' and new.status = 'PENDING_TICKET') then
      return new;
    end if;
    raise exception 'ECOM_INVALID_TRANSITION: DRAFT → % does not match QC routing %', new.status, old.qc_routing_code
      using errcode = '23514';
  end if;

  select * into v_ticket from public.ecommerce_tickets t where t.return_id = new.id;

  if new.status = 'PENDING_UNBOXING' then
    if old.status not in ('IN_CHECKING', 'TICKET_RAISED') then
      raise exception 'ECOM_INVALID_TRANSITION: % → PENDING_UNBOXING is not allowed', old.status
        using errcode = '23514';
    end if;
    if not coalesce(rms_private.user_holds_permission(v_actor, 'ecommerce_tickets', 'edit'), false) then
      raise exception 'ECOM_FORBIDDEN: only the E-Commerce Executive records the portal resolution'
        using errcode = '42501';
    end if;
    if old.status = 'TICKET_RAISED' and v_ticket.closed_at is null then
      raise exception 'ECOM_TICKET_OPEN: close the ticket with the platform response first' using errcode = '23514';
    end if;
    if exists (select 1 from public.ecommerce_return_items i
                where i.return_id = new.id and i.resolution_code is null) then
      raise exception 'ECOM_RESOLUTION_REQUIRED: record the portal resolution of every product of the order'
        using errcode = '23514';
    end if;
    if new.resolved_by is distinct from v_actor then
      raise exception 'ECOM_INVALID_STATE: the resolution is recorded by the acting user' using errcode = '23514';
    end if;
    return new;
  end if;

  -- DEC-109: the receipt of single returns by RI (DEC-102) is retired; goods move date-wise.
  if new.status = 'UNBOXED' then
    raise exception 'ECOM_STEP_RETIRED: E-Commerce goods are handed over date-wise (DEC-109)' using errcode = '23514';
  end if;

  if new.status = 'CLOSED' then
    if old.status <> 'UNBOXED' and not (old.status = 'PENDING_UNBOXING' and new.handover_id is not null) then
      raise exception 'ECOM_INVALID_TRANSITION: % → CLOSED is not allowed', old.status using errcode = '23514';
    end if;
    if not rms_private.ecom_return_settled(new.id) then
      raise exception 'ECOM_NOT_SETTLED: the goods of the date are not adjusted yet, or the refund credit note is open'
        using errcode = '23514';
    end if;
    if new.closed_at is null then
      raise exception 'ECOM_INVALID_STATE: closed_at is required' using errcode = '23514';
    end if;
    return new;
  end if;

  if old.status = 'IN_CHECKING' then
    raise exception 'ECOM_INVALID_TRANSITION: IN_CHECKING → % is not allowed', new.status using errcode = '23514';
  end if;

  if old.status = 'PENDING_TICKET' and new.status = 'TICKET_RAISED' and v_ticket.raised_at is not null then
    return new;
  end if;
  raise exception 'ECOM_INVALID_TRANSITION: % → % is not allowed', old.status, new.status using errcode = '23514';
end
$function$;

CREATE OR REPLACE FUNCTION rms_private.ecommerce_return_items_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_actor uuid := rms_private.current_actor();
  v_ret   public.ecommerce_returns%rowtype;
begin
  if tg_op = 'DELETE' then
    if rms_private.ecom_correcting(old.return_id) then  -- DEC-116
      perform rms_private.ecom_assert_correctable(old.return_id, true);
      return old;
    end if;
    raise exception 'ECOM_RETURN_IMMUTABLE: a product of an E-Commerce Return is never deleted' using errcode = '42501';
  end if;
  select * into v_ret from public.ecommerce_returns r where r.id = new.return_id;

  if tg_op = 'INSERT' then
    if rms_private.ecom_correcting(new.return_id) then  -- DEC-116
      perform rms_private.ecom_assert_correctable(new.return_id, true);
    else
      if not coalesce(rms_private.user_holds_permission(v_actor, 'ecommerce_returns', 'create'), false) then
        raise exception 'ECOM_FORBIDDEN: recording a product needs ecommerce_returns.create' using errcode = '42501';
      end if;
      if v_ret.status <> 'DRAFT' or v_ret.created_at <> now() then
        raise exception 'ECOM_RETURN_IMMUTABLE: the products are recorded with the gate entry' using errcode = '42501';
      end if;
    end if;
    if new.resolution_code is not null or new.good_qty is not null then
      raise exception 'ECOM_INVALID_STATE: a product starts without a resolution and without a receipt result'
        using errcode = '23514';
    end if;
    if new.product_id is not null and not exists (
         select 1 from public.products p where p.id = new.product_id and p.is_active) then
      raise exception 'ECOM_PRODUCT_INACTIVE: the product is not active in the product master' using errcode = '23514';
    end if;
    return new;
  end if;

  -- DEC-116: the Admin corrects the product or the quantity, or takes the answer of a wrong entry back.
  if (new.product_type_code, new.product_type_label, new.product_id, new.product_code_snapshot,
      new.product_name_snapshot, new.different_product_desc, new.qty)
     is distinct from
     (old.product_type_code, old.product_type_label, old.product_id, old.product_code_snapshot,
      old.product_name_snapshot, old.different_product_desc, old.qty)
     or (old.resolution_code is not null and new.resolution_code is null) then
    if not rms_private.ecom_correcting(old.return_id) then
      raise exception 'ECOM_RETURN_IMMUTABLE: the gate entry of an E-Commerce Return cannot be edited' using errcode = '42501';
    end if;
    perform rms_private.ecom_assert_correctable(old.return_id,
      (new.product_type_code, new.product_type_label, new.product_id, new.product_code_snapshot,
       new.product_name_snapshot, new.different_product_desc, new.qty)
      is distinct from
      (old.product_type_code, old.product_type_label, old.product_id, old.product_code_snapshot,
       old.product_name_snapshot, old.different_product_desc, old.qty));
    if (new.id, new.return_id, new.line_no, new.created_at, new.created_by, new.good_qty, new.repair_qty,
        new.wastage_qty, new.cn_qty, new.repair_location_id, new.unbox_note)
       is distinct from
       (old.id, old.return_id, old.line_no, old.created_at, old.created_by, old.good_qty, old.repair_qty,
        old.wastage_qty, old.cn_qty, old.repair_location_id, old.unbox_note)
       or num_nonnulls(new.resolution_code, new.resolution_label, new.resolution_qty) <> 0 then
      raise exception 'ECOM_RETURN_IMMUTABLE: a correction changes only the product and the quantity' using errcode = '42501';
    end if;
    if new.product_id is distinct from old.product_id and new.product_id is not null and not exists (
         select 1 from public.products p where p.id = new.product_id and p.is_active) then
      raise exception 'ECOM_PRODUCT_INACTIVE: the product is not active in the product master' using errcode = '23514';
    end if;
    return new;
  end if;

  if (new.id, new.return_id, new.line_no, new.product_type_code, new.product_type_label, new.product_id,
      new.product_code_snapshot, new.product_name_snapshot, new.different_product_desc, new.qty,
      new.created_at, new.created_by)
     is distinct from
     (old.id, old.return_id, old.line_no, old.product_type_code, old.product_type_label, old.product_id,
      old.product_code_snapshot, old.product_name_snapshot, old.different_product_desc, old.qty,
      old.created_at, old.created_by) then
    raise exception 'ECOM_RETURN_IMMUTABLE: the gate entry of an E-Commerce Return cannot be edited' using errcode = '42501';
  end if;

  if (new.resolution_code, new.resolution_label, new.resolution_qty)
     is distinct from (old.resolution_code, old.resolution_label, old.resolution_qty) then
    if old.resolution_code is not null then
      raise exception 'ECOM_RETURN_IMMUTABLE: the portal resolution cannot be changed' using errcode = '42501';
    end if;
    if not coalesce(rms_private.user_holds_permission(v_actor, 'ecommerce_tickets', 'edit'), false) then
      raise exception 'ECOM_FORBIDDEN: only the E-Commerce Executive records the portal resolution' using errcode = '42501';
    end if;
    if v_ret.status not in ('IN_CHECKING', 'TICKET_RAISED') then
      raise exception 'ECOM_INVALID_STATE: a % return is not waiting for the portal resolution', v_ret.status
        using errcode = '23514';
    end if;
    if not rms_private.ecom_option_active('ECOM_PORTAL_RESOLUTION', new.resolution_code) then
      raise exception 'ECOM_RESOLUTION_REQUIRED: choose an active portal resolution (Free Replacement / Refund)'
        using errcode = '23514';
    end if;
  end if;

  if (new.good_qty, new.repair_qty, new.wastage_qty, new.cn_qty, new.repair_location_id, new.unbox_note)
     is distinct from
     (old.good_qty, old.repair_qty, old.wastage_qty, old.cn_qty, old.repair_location_id, old.unbox_note) then
    if old.good_qty is not null then
      raise exception 'ECOM_RETURN_IMMUTABLE: the receipt result cannot be changed' using errcode = '42501';
    end if;
    if not coalesce(rms_private.user_holds_permission(v_actor, 'ecommerce_ri', 'create'), false) then
      raise exception 'ECOM_FORBIDDEN: E-Commerce goods are received by Intermediate Store RI (ecommerce_ri.create)'
        using errcode = '42501';
    end if;
    if v_ret.status <> 'PENDING_UNBOXING' then
      raise exception 'ECOM_INVALID_STATE: a % return is not waiting for the RI receipt', v_ret.status using errcode = '23514';
    end if;
    -- DEC-102: RI receives every piece of our product (repair comes later from the ledger); a
    -- different product is wastage at once.
    if new.repair_qty <> 0 or new.repair_location_id is not null
       or (new.product_id is not null and (new.good_qty <> new.qty or new.wastage_qty <> 0))
       or (new.product_id is null and (new.good_qty <> 0 or new.wastage_qty <> new.qty)) then
      raise exception 'ECOM_RI_RECEIPT_SHAPE: RI receives all % piece(s) of our product; a different product is wastage', new.qty
        using errcode = '23514';
    end if;
  end if;
  return new;
end
$function$;

-- A changed quantity is compared with the products again.
drop trigger ecommerce_returns_items_consistent on public.ecommerce_returns;
create constraint trigger ecommerce_returns_items_consistent
  after insert or update of status, qty on public.ecommerce_returns
  deferrable initially deferred for each row execute function rms_private.ecommerce_return_items_consistent();

-- DEC-105 also holds after a correction: one item of an order is recorded once.
create function rms_private.ecommerce_corrected_item_once() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_id  uuid := case when tg_table_name = 'ecommerce_returns' then new.id
                     else (to_jsonb(new) ->> 'return_id')::uuid end;
  v_ret public.ecommerce_returns%rowtype;
  v_no  text;
  v_item text;
begin
  select * into v_ret from public.ecommerce_returns r where r.id = v_id;
  if v_ret.status in ('DRAFT', 'VOIDED') then
    return null;
  end if;
  perform pg_advisory_xact_lock(hashtext('ecom_order:' || v_ret.platform_code || ':' || upper(v_ret.order_id)));
  select coalesce(i.product_name_snapshot, i.different_product_desc), r.return_no into v_item, v_no
    from public.ecommerce_return_items i
    join public.ecommerce_returns r
      on r.platform_code = v_ret.platform_code and upper(r.order_id) = upper(v_ret.order_id)
     and r.id <> v_id and r.status not in ('DRAFT', 'VOIDED')
    join public.ecommerce_return_items o
      on o.return_id = r.id
     and rms_private.ecom_item_key(o.product_id, o.different_product_desc)
       = rms_private.ecom_item_key(i.product_id, i.different_product_desc)
   where i.return_id = v_id
   order by i.line_no, r.created_at
   limit 1;
  if found then
    raise exception 'ECOM_ITEM_ALREADY_RECORDED: % is already recorded for this order in %; the same order can be recorded again only with a different item',
      v_item, v_no;
  end if;
  return null;
end $$;
revoke all on function rms_private.ecommerce_corrected_item_once() from public, anon, authenticated;

create constraint trigger ecommerce_returns_corrected_once
  after update of platform_code, order_id on public.ecommerce_returns
  deferrable initially deferred for each row
  when ((new.platform_code, new.order_id) is distinct from (old.platform_code, old.order_id))
  execute function rms_private.ecommerce_corrected_item_once();
create constraint trigger ecommerce_return_items_corrected_once
  after insert or update of product_id, different_product_desc on public.ecommerce_return_items
  deferrable initially deferred for each row execute function rms_private.ecommerce_corrected_item_once();
