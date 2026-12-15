-- DEC-90 (user 2026-12-15): the gate entry of an E-Commerce Return no longer takes a
-- package-opening video. Submitting a DRAFT needs only that no declared file is still uploading.
-- Re-creates rms_private.ecommerce_returns_guard() (last defined in 20261126000100, DEC-76) with
-- the ECOM_VIDEO_REQUIRED check removed; every other rule is unchanged. The media table, its
-- allow-list and the one-live-video index stay, so returns recorded with a video keep it.

create or replace function rms_private.ecommerce_returns_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_actor   uuid := rms_private.current_actor();
  v_pattern text;
  v_ticket  public.ecommerce_tickets%rowtype;
  v_sheet   public.ecommerce_action_sheets%rowtype;
  v_class   text;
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
       or new.closed_at is not null or new.resolution_code is not null or new.unboxed_at is not null then
      raise exception 'ECOM_INVALID_STATE: an E-Commerce Return starts as DRAFT' using errcode = '23514';
    end if;
    if new.entry_date > rms_private.business_today() then
      raise exception 'ECOM_ENTRY_DATE_FUTURE: the entry date cannot be later than today' using errcode = '23514';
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
    if new.product_id is not null and not exists (
         select 1 from public.products p where p.id = new.product_id and p.is_active) then
      raise exception 'ECOM_PRODUCT_INACTIVE: the product is not active in the product master' using errcode = '23514';
    end if;
    return new;
  end if;

  -- UPDATE: the gate data never changes (no edits after creation, DEC-73 Q6).
  if (new.id, new.return_no, new.entry_date, new.platform_code, new.platform_label, new.order_id,
      new.product_type_code, new.product_type_label, new.product_id, new.product_code_snapshot,
      new.product_name_snapshot, new.different_product_desc, new.qty, new.qc_routing_code,
      new.qc_routing_label, new.created_at, new.created_by)
     is distinct from
     (old.id, old.return_no, old.entry_date, old.platform_code, old.platform_label, old.order_id,
      old.product_type_code, old.product_type_label, old.product_id, old.product_code_snapshot,
      old.product_name_snapshot, old.different_product_desc, old.qty, old.qc_routing_code,
      old.qc_routing_label, old.created_at, old.created_by) then
    raise exception 'ECOM_RETURN_IMMUTABLE: the gate entry of an E-Commerce Return cannot be edited'
      using errcode = '42501';
  end if;

  -- The executive's resolution is written once (on the way to PENDING_UNBOXING), the unboxing once
  -- (on the way to UNBOXED); neither changes afterwards.
  if old.resolution_code is not null
     and (new.resolution_code, new.resolution_label, new.resolution_qty, new.resolution_note,
          new.resolved_at, new.resolved_by)
         is distinct from
         (old.resolution_code, old.resolution_label, old.resolution_qty, old.resolution_note,
          old.resolved_at, old.resolved_by) then
    raise exception 'ECOM_RETURN_IMMUTABLE: the portal resolution cannot be changed' using errcode = '42501';
  end if;
  if old.unboxed_at is not null
     and (new.action_sheet_id, new.good_qty, new.repair_qty, new.wastage_qty, new.cn_qty,
          new.repair_location_id, new.unbox_note, new.unboxed_at, new.unboxed_by)
         is distinct from
         (old.action_sheet_id, old.good_qty, old.repair_qty, old.wastage_qty, old.cn_qty,
          old.repair_location_id, old.unbox_note, old.unboxed_at, old.unboxed_by) then
    raise exception 'ECOM_RETURN_IMMUTABLE: the unboxing result cannot be changed' using errcode = '42501';
  end if;

  if new.status = old.status then
    if (new.submitted_at, new.submitted_by, new.void_reason, new.voided_at, new.voided_by, new.closed_at,
        new.resolution_code, new.unboxed_at)
       is distinct from
       (old.submitted_at, old.submitted_by, old.void_reason, old.voided_at, old.voided_by, old.closed_at,
        old.resolution_code, old.unboxed_at) then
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
    -- DEC-76: an unboxed return carries stock and sits on an action sheet.
    if old.status = 'UNBOXED' then
      raise exception 'ECOM_INVALID_STATE: an unboxed return cannot be voided' using errcode = '23514';
    end if;
    return new;
  end if;

  if old.status = 'DRAFT' then
    -- Submit: no file is still uploading (DEC-90: no package-opening video is required).
    if not coalesce(rms_private.user_holds_permission(v_actor, 'ecommerce_returns', 'create'), false) then
      raise exception 'ECOM_FORBIDDEN: submitting needs ecommerce_returns.create' using errcode = '42501';
    end if;
    if exists (select 1 from public.ecommerce_return_media m
                where m.return_id = new.id and m.status = 'PENDING_UPLOAD') then
      raise exception 'ECOM_MEDIA_PENDING: a file is still uploading; finish or remove it' using errcode = '23514';
    end if;
    if (old.qc_routing_code = 'ISSUE_TO_CHECKING' and new.status = 'IN_CHECKING')
       or (old.qc_routing_code = 'TICKET_RAISE' and new.status = 'PENDING_TICKET') then
      return new;
    end if;
    raise exception 'ECOM_INVALID_TRANSITION: DRAFT → % does not match QC routing %', new.status, old.qc_routing_code
      using errcode = '23514';
  end if;

  select * into v_ticket from public.ecommerce_tickets t where t.return_id = new.id;

  -- DEC-76: the E-Commerce Executive finishes (portal check, or ticket closed) with the resolution.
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
    if new.resolution_code is null or not rms_private.ecom_option_active('ECOM_PORTAL_RESOLUTION', new.resolution_code) then
      raise exception 'ECOM_RESOLUTION_REQUIRED: choose an active portal resolution (Free Replacement / Refund)'
        using errcode = '23514';
    end if;
    if new.resolved_by is distinct from v_actor then
      raise exception 'ECOM_INVALID_STATE: the resolution is recorded by the acting user' using errcode = '23514';
    end if;
    return new;
  end if;

  -- DEC-76: unboxing puts the return on an action sheet of its platform, created in this transaction.
  if new.status = 'UNBOXED' then
    if old.status <> 'PENDING_UNBOXING' then
      raise exception 'ECOM_INVALID_TRANSITION: % → UNBOXED is not allowed', old.status using errcode = '23514';
    end if;
    if not coalesce(rms_private.user_holds_permission(v_actor, 'ecommerce_unboxing', 'create'), false) then
      raise exception 'ECOM_FORBIDDEN: unboxing needs ecommerce_unboxing.create' using errcode = '42501';
    end if;
    select * into v_sheet from public.ecommerce_action_sheets s where s.id = new.action_sheet_id;
    if v_sheet.id is null or v_sheet.status <> 'PENDING_ACCOUNTS' or v_sheet.created_at <> now() then
      raise exception 'ECOM_SHEET_INVALID: a return joins only the action sheet created by its unboxing'
        using errcode = '23514';
    end if;
    if v_sheet.platform_code <> new.platform_code then
      raise exception 'ECOM_SHEET_PLATFORM: one action sheet holds one platform (% ≠ %)', new.platform_code, v_sheet.platform_code
        using errcode = '23514';
    end if;
    if new.repair_location_id is not null then
      select l.location_class into v_class from public.inventory_locations l
       where l.id = new.repair_location_id and l.is_active;
      if v_class is distinct from 'TECHNICIAN' then
        raise exception 'ECOM_REPAIR_LOCATION: repair pieces go to an active department location'
          using errcode = '23514';
      end if;
    end if;
    if new.unboxed_by is distinct from v_actor then
      raise exception 'ECOM_INVALID_STATE: the unboxing is recorded by the acting user' using errcode = '23514';
    end if;
    return new;
  end if;

  -- DEC-76: closed once settled.
  if new.status = 'CLOSED' then
    if old.status <> 'UNBOXED' then
      raise exception 'ECOM_INVALID_TRANSITION: % → CLOSED is not allowed', old.status using errcode = '23514';
    end if;
    if not rms_private.ecom_return_settled(new.id) then
      raise exception 'ECOM_NOT_SETTLED: the action sheet, the store receipts or the repair are still open'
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

  -- Ticket route: the return follows its ticket.
  if old.status = 'PENDING_TICKET' and new.status = 'TICKET_RAISED' and v_ticket.raised_at is not null then
    return new;
  end if;
  raise exception 'ECOM_INVALID_TRANSITION: % → % is not allowed', old.status, new.status using errcode = '23514';
end
$$;
revoke all on function rms_private.ecommerce_returns_guard() from public, anon, authenticated;

comment on function rms_private.ecommerce_returns_guard() is
  'DEC-73/76/90: E-Commerce Return lifecycle guard; DEC-90 dropped the package-opening video requirement.';
