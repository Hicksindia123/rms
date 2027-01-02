"""E-Commerce Returns repository (DEC-73): SQL only, no business rules. Functions take the caller's
Session (the service owns the transaction)."""

from __future__ import annotations

import json
from datetime import date
from decimal import Decimal
from typing import Any, cast
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.orm import Session


def _one(session: Session, sql: str, params: dict[str, Any]) -> dict[str, Any] | None:
    row = session.execute(text(sql), params).mappings().first()
    return dict(row) if row else None


def _all(session: Session, sql: str, params: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    return [dict(r) for r in session.execute(text(sql), params or {}).mappings()]


# --- configuration -----------------------------------------------------------------------------
def get_setting(session: Session, key: str) -> Any:
    return session.execute(
        text("select value from public.system_settings where key = :key"), {"key": key}
    ).scalar()


def business_today(session: Session) -> date:
    return cast(date, session.execute(text("select rms_private.business_today()")).scalar_one())


def options(session: Session, set_code: str) -> list[dict[str, Any]]:
    """Active items of an option set, in their configured order."""
    return _all(
        session,
        """
        select oi.code, oi.label
          from public.option_items oi
          join public.option_sets os on os.id = oi.option_set_id
         where os.code = :set_code and oi.is_active
         order by oi.sort_order, oi.label
        """,
        {"set_code": set_code},
    )


def resolution_options(session: Session, set_code: str) -> list[dict[str, Any]]:
    """The portal answers and whether each needs a credit note (one rule, in the database)."""
    return _all(
        session,
        """
        select oi.code, oi.label, rms_private.ecom_item_needs_cn(oi.code, null) as needs_cn
          from public.option_items oi
          join public.option_sets os on os.id = oi.option_set_id
         where os.code = :set_code and oi.is_active
         order by oi.sort_order, oi.label
        """,
        {"set_code": set_code},
    )


def next_return_no(session: Session, on_date: date) -> str:
    return str(
        session.execute(
            text("select rms_private.next_number('ECOM_RETURN', :d)"), {"d": on_date}
        ).scalar_one()
    )


def search_products(session: Session, q: str | None, limit: int) -> list[dict[str, Any]]:
    return _all(
        session,
        """
        select p.id, p.code, p.name
          from public.products p
          join public.product_categories pc on pc.id = p.category_id
         where p.is_active and pc.is_active
           and (cast(:q as text) is null or p.name ilike '%' || cast(:q as text) || '%'
                or p.code ilike '%' || cast(:q as text) || '%')
         order by p.name
         limit :limit
        """,
        {"q": q, "limit": limit},
    )


def get_active_product(session: Session, product_id: UUID) -> dict[str, Any] | None:
    return _one(
        session,
        "select id, code, name from public.products where id = :id and is_active",
        {"id": product_id},
    )


# --- returns -----------------------------------------------------------------------------------
_RETURN_COLUMNS = """
    r.id, r.return_no, r.entry_date, r.platform_code, r.platform_label, r.order_id,
    r.qty, r.qc_routing_code, r.qc_routing_label, r.status,
    r.created_at, r.submitted_at, r.void_reason, r.voided_at, r.closed_at,
    cp.full_name as created_by_name,
    r.resolution_note, r.resolved_at,
    (select rp.full_name from public.profiles rp where rp.id = r.resolved_by) as resolved_by_name
"""


def insert_return(session: Session, fields: dict[str, Any]) -> UUID:
    return cast(
        UUID,
        session.execute(
            text(
                """
                insert into public.ecommerce_returns
                  (return_no, entry_date, platform_code, platform_label, order_id, qty,
                   qc_routing_code, qc_routing_label)
                values
                  (:return_no, :entry_date, :platform_code, :platform_label, :order_id, :qty,
                   :qc_routing_code, :qc_routing_label)
                returning id
                """
            ),
            fields,
        ).scalar_one(),
    )


# --- products of the order (DEC-91) --------------------------------------------------------------
def insert_item(session: Session, return_id: UUID, line_no: int, fields: dict[str, Any]) -> UUID:
    value = session.execute(
        text(
            """
            insert into public.ecommerce_return_items
              (return_id, line_no, product_type_code, product_type_label, product_id,
               product_code_snapshot, product_name_snapshot, different_product_desc, qty,
               another_packet)
            values
              (:return_id, :line_no, :product_type_code, :product_type_label, :product_id,
               :product_code_snapshot, :product_name_snapshot, :different_product_desc, :qty,
               :another_packet)
            returning id
            """
        ),
        {"return_id": return_id, "line_no": line_no, **fields},
    ).scalar_one()
    return UUID(str(value))


def items_for_returns(session: Session, return_ids: list[UUID]) -> list[dict[str, Any]]:
    if not return_ids:
        return []
    return _all(
        session,
        """
        select i.id, i.return_id, i.line_no, i.product_type_code, i.product_type_label,
               i.product_id, i.product_code_snapshot as product_code,
               i.product_name_snapshot as product_name, i.different_product_desc, i.qty,
               i.another_packet, i.resolution_code, i.resolution_label, i.resolution_qty,
               coalesce((select jsonb_agg(jsonb_build_object('quality_code', q.quality_code,
                                'quality_label', o.label, 'qty', q.qty,
                                'found_desc', q.found_desc, 'found',
                                case when q.quality_code = 'WRONG_PRODUCT'
                                     then rms_private.ecom_found_json(i.id) else '[]' end)
                                order by q.quality_code)
                           from public.ecom_item_qualities q
                           join public.option_sets s on s.code = case when i.product_id is null
                                then 'ECOM_QUALITY_DIFFERENT' else 'ECOM_QUALITY_OURS' end
                           join public.option_items o
                             on o.option_set_id = s.id and o.code = q.quality_code
                          where q.item_id = i.id), '[]')
                 as qualities
          from public.ecommerce_return_items i
         where i.return_id = any(:ids)
         order by i.return_id, i.line_no
        """,
        {"ids": return_ids},
    )


# --- correction by the Admin (DEC-116) -----------------------------------------------------------
def lock_date(session: Session, day: date) -> None:
    session.execute(text("select rms_private.ecom_lock_date(:day)"), {"day": day})


def user_holds(session: Session, user_id: UUID, module: str, action: str) -> bool:
    return bool(
        session.execute(
            text("select rms_private.user_holds_permission(:u, :m, :a)"),
            {"u": user_id, "m": module, "a": action},
        ).scalar_one()
    )


def clear_item_resolutions(session: Session, return_id: UUID) -> None:
    session.execute(
        text(
            """
            update public.ecommerce_return_items
               set resolution_code = null, resolution_label = null, resolution_qty = null
             where return_id = :id
            """
        ),
        {"id": return_id},
    )


def correct_item(session: Session, item_id: UUID, fields: dict[str, Any]) -> None:
    session.execute(
        text(
            """
            update public.ecommerce_return_items
               set product_type_code = :product_type_code,
                   product_type_label = :product_type_label, product_id = :product_id,
                   product_code_snapshot = :product_code_snapshot,
                   product_name_snapshot = :product_name_snapshot,
                   different_product_desc = :different_product_desc, qty = :qty
             where id = :id
            """
        ),
        {"id": item_id, **fields},
    )


def mark_packet(session: Session, return_id: UUID, line: dict[str, Any]) -> None:
    """DEC-119: a correction can turn an entry into another packet of an order, or back."""
    session.execute(
        text(
            """
            update public.ecommerce_return_items
               set another_packet = :another_packet
             where return_id = :return_id and another_packet <> :another_packet
               and product_id is not distinct from cast(:product_id as uuid)
               and different_product_desc is not distinct from cast(:desc as text)
            """
        ),
        {
            "return_id": return_id,
            "another_packet": line["another_packet"],
            "product_id": line["product_id"],
            "desc": line["different_product_desc"],
        },
    )


def delete_item(session: Session, item_id: UUID) -> None:
    session.execute(
        text("delete from public.ecommerce_return_items where id = :id"), {"id": item_id}
    )


def correct_return(
    session: Session, return_id: UUID, fields: dict[str, Any], *, reopen: bool
) -> None:
    answer = (
        ", status = 'IN_CHECKING', resolution_note = null, resolved_at = null, resolved_by = null"
        if reopen
        else ""
    )
    session.execute(
        text(
            f"""
            update public.ecommerce_returns
               set entry_date = :entry_date, platform_code = :platform_code,
                   platform_label = :platform_label, order_id = :order_id, qty = :qty{answer}
             where id = :id
            """  # noqa: S608 - constant fragment only
        ),
        {"id": return_id, **fields},
    )


def set_item_resolution(
    session: Session, item_id: UUID, *, code: str, label: str, qty: int
) -> None:
    session.execute(
        text(
            """
            update public.ecommerce_return_items
               set resolution_code = :code, resolution_label = :label, resolution_qty = :qty
             where id = :id
            """
        ),
        {"id": item_id, "code": code, "label": label, "qty": qty},
    )


def get_return(
    session: Session, return_id: UUID, *, for_update: bool = False
) -> dict[str, Any] | None:
    lock = " for update of r" if for_update else ""
    return _one(
        session,
        f"""
        select {_RETURN_COLUMNS}
          from public.ecommerce_returns r
          left join public.profiles cp on cp.id = r.created_by
         where r.id = :id{lock}
        """,  # noqa: S608 - constant fragments only
        {"id": return_id},
    )


def list_returns(
    session: Session, *, q: str | None, status: str | None, limit: int
) -> list[dict[str, Any]]:
    return _all(
        session,
        f"""
        select {_RETURN_COLUMNS}
          from public.ecommerce_returns r
          left join public.profiles cp on cp.id = r.created_by
         where (cast(:status as text) is null or r.status = cast(:status as text))
           and (cast(:q as text) is null
                or r.return_no ilike '%' || cast(:q as text) || '%'
                or r.order_id ilike '%' || cast(:q as text) || '%'
                or r.platform_label ilike '%' || cast(:q as text) || '%'
                or exists (select 1 from public.ecommerce_return_items i
                            where i.return_id = r.id
                              and (coalesce(i.product_name_snapshot, i.different_product_desc)
                                     ilike '%' || cast(:q as text) || '%'
                                   or i.product_code_snapshot
                                     ilike '%' || cast(:q as text) || '%')))
         order by r.created_at desc
         limit :limit
        """,  # noqa: S608 - constant fragments only
        {"q": q, "status": status, "limit": limit},
    )


def returns_to_check(session: Session) -> list[dict[str, Any]]:
    """DEC-112: every gate entry that counts (not voided), newest first."""
    return _all(
        session,
        f"""
        select {_RETURN_COLUMNS}
          from public.ecommerce_returns r
          left join public.profiles cp on cp.id = r.created_by
         where r.status <> 'VOIDED'
         order by r.entry_date desc, r.return_no desc
        """,  # noqa: S608 - constant fragments only
    )


def returns_for_order(
    session: Session, platform_code: str, order_id: str, *, exclude_id: UUID | None = None
) -> list[dict[str, Any]]:
    return _all(
        session,
        """
        select r.id, r.return_no, r.entry_date, r.platform_label, r.status
          from public.ecommerce_returns r
         where r.platform_code = :platform and upper(r.order_id) = upper(:order_id)
           and (cast(:exclude as uuid) is null or r.id <> cast(:exclude as uuid))
         order by r.created_at desc
         limit 20
        """,
        {"platform": platform_code, "order_id": order_id, "exclude": exclude_id},
    )


def recorded_items(session: Session, platform_code: str, order_id: str) -> list[dict[str, Any]]:
    """DEC-105: items of the order's submitted returns (a DRAFT or VOIDED return does not count)."""
    return _all(
        session,
        """
        select r.id as return_id, r.return_no, i.product_id,
               coalesce(i.product_name_snapshot, i.different_product_desc) as name,
               rms_private.ecom_item_key(i.product_id, i.different_product_desc) as item_key
          from public.ecommerce_returns r
          join public.ecommerce_return_items i on i.return_id = r.id
         where r.platform_code = :platform and upper(r.order_id) = upper(:order_id)
           and r.status not in ('DRAFT', 'VOIDED')
         order by r.created_at, i.line_no
        """,
        {"platform": platform_code, "order_id": order_id},
    )


def item_key(session: Session, product_id: UUID | None, desc: str | None) -> str:
    return str(
        session.execute(
            text("select rms_private.ecom_item_key(cast(:p as uuid), cast(:d as text))"),
            {"p": product_id, "d": desc},
        ).scalar_one()
    )


def set_return_submitted(session: Session, return_id: UUID, *, status: str, by: UUID) -> None:
    session.execute(
        text(
            """
            update public.ecommerce_returns
               set status = :status, submitted_at = now(), submitted_by = :by
             where id = :id
            """
        ),
        {"id": return_id, "status": status, "by": by},
    )


def set_return_resolved(session: Session, return_id: UUID, *, note: str | None, by: UUID) -> None:
    """DEC-76: every product has its portal resolution; the return moves to PENDING_UNBOXING."""
    session.execute(
        text(
            """
            update public.ecommerce_returns
               set status = 'PENDING_UNBOXING', resolution_note = :note, resolved_at = now(),
                   resolved_by = :by
             where id = :id
            """
        ),
        {"id": return_id, "note": note, "by": by},
    )


def portal_check_queue(session: Session, *, limit: int) -> list[dict[str, Any]]:
    """DEC-76: returns without a ticket waiting for the executive's portal check (oldest first)."""
    return _all(
        session,
        """
        select r.id as return_id, r.return_no, r.entry_date, r.platform_code, r.platform_label,
               r.order_id, r.qty, r.submitted_at
          from public.ecommerce_returns r
         where r.status = 'IN_CHECKING'
         order by r.submitted_at, r.created_at
         limit :limit
        """,
        {"limit": limit},
    )


def set_return_voided(session: Session, return_id: UUID, *, reason: str, by: UUID) -> None:
    session.execute(
        text(
            """
            update public.ecommerce_returns
               set status = 'VOIDED', void_reason = :reason, voided_at = now(), voided_by = :by
             where id = :id
            """
        ),
        {"id": return_id, "reason": reason, "by": by},
    )


# --- media -------------------------------------------------------------------------------------
_MEDIA_COLUMNS = (
    "m.id, m.return_id, m.kind, m.bucket, m.object_path, m.mime_type, m.size_bytes, m.file_name, "
    "m.status, m.confirmed_at, m.created_at"
)


def insert_media(session: Session, fields: dict[str, Any]) -> dict[str, Any]:
    row = session.execute(
        text(
            """
            insert into public.ecommerce_return_media
              (return_id, kind, bucket, object_path, mime_type, size_bytes, file_name)
            values (:return_id, :kind, :bucket, :object_path, :mime_type, :size_bytes, :file_name)
            returning id
            """
        ),
        fields,
    ).scalar_one()
    media = get_media(session, cast(UUID, row))
    assert media is not None  # noqa: S101 - just inserted in this transaction
    return media


def get_media(
    session: Session, media_id: UUID, *, for_update: bool = False
) -> dict[str, Any] | None:
    lock = " for update of m" if for_update else ""
    return _one(
        session,
        f"select {_MEDIA_COLUMNS} from public.ecommerce_return_media m where m.id = :id{lock}",  # noqa: S608
        {"id": media_id},
    )


def media_for_return(session: Session, return_id: UUID) -> list[dict[str, Any]]:
    return _all(
        session,
        f"""
        select {_MEDIA_COLUMNS} from public.ecommerce_return_media m
         where m.return_id = :id
         order by case m.kind when 'PACKAGE_VIDEO' then 0 else 1 end, m.created_at
        """,  # noqa: S608
        {"id": return_id},
    )


def live_image_bytes(session: Session, return_id: UUID) -> int:
    return int(
        session.execute(
            text(
                """
                select coalesce(sum(size_bytes), 0) from public.ecommerce_return_media
                 where return_id = :id and kind = 'IMAGE' and status <> 'REJECTED'
                """
            ),
            {"id": return_id},
        ).scalar_one()
    )


def set_media_status(session: Session, media_id: UUID, status: str) -> None:
    session.execute(
        text(
            """
            update public.ecommerce_return_media
               set status = :status,
                   confirmed_at = case when :status = 'CONFIRMED' then now() else null end
             where id = :id
            """
        ),
        {"id": media_id, "status": status},
    )


def stale_pending_media(
    session: Session, *, older_than_hours: int, limit: int
) -> list[dict[str, Any]]:
    return _all(
        session,
        f"""
        select {_MEDIA_COLUMNS} from public.ecommerce_return_media m
          join public.ecommerce_returns r on r.id = m.return_id
         where m.status = 'PENDING_UPLOAD' and r.status = 'DRAFT'
           and m.created_at < now() - make_interval(hours => :hours)
         order by m.created_at
         limit :limit
        """,  # noqa: S608
        {"hours": older_than_hours, "limit": limit},
    )


# --- tickets -----------------------------------------------------------------------------------
_TICKET_COLUMNS = """
    t.id, t.return_id, t.sla_due_at, t.assigned_handler_id, ah.full_name as assigned_handler_name,
    t.raised_at, t.response_code, t.response_label, t.rejection_remark, t.claim_amount,
    t.responded_at, rb.full_name as responded_by_name, t.closed_at, cb.full_name as closed_by_name,
    t.follow_up_count, t.last_follow_up_at, t.next_follow_up_on
"""
_TICKET_JOINS = """
    left join public.profiles ah on ah.id = t.assigned_handler_id
    left join public.profiles rb on rb.id = t.responded_by
    left join public.profiles cb on cb.id = t.closed_by
"""


def insert_ticket(session: Session, return_id: UUID) -> None:
    # sla_due_at is computed by the DB trigger (queued time + ecommerce_ticket_sla_hours).
    session.execute(
        text("insert into public.ecommerce_tickets (return_id, sla_due_at) values (:id, now())"),
        {"id": return_id},
    )


def ticket_for_return(session: Session, return_id: UUID) -> dict[str, Any] | None:
    return _one(
        session,
        f"select {_TICKET_COLUMNS} from public.ecommerce_tickets t {_TICKET_JOINS} "  # noqa: S608
        "where t.return_id = :id",
        {"id": return_id},
    )


def tickets_for_returns(session: Session, return_ids: list[UUID]) -> list[dict[str, Any]]:
    if not return_ids:
        return []
    return _all(
        session,
        f"select {_TICKET_COLUMNS} from public.ecommerce_tickets t {_TICKET_JOINS} "  # noqa: S608
        "where t.return_id = any(:ids)",
        {"ids": return_ids},
    )


def get_ticket(
    session: Session, ticket_id: UUID, *, for_update: bool = False
) -> dict[str, Any] | None:
    if for_update:
        session.execute(
            text("select 1 from public.ecommerce_tickets where id = :id for update"),
            {"id": ticket_id},
        )
    return _one(
        session,
        f"select {_TICKET_COLUMNS} from public.ecommerce_tickets t {_TICKET_JOINS} "  # noqa: S608
        "where t.id = :id",
        {"id": ticket_id},
    )


def ticket_queue(session: Session, *, state: str, limit: int) -> list[dict[str, Any]]:
    """state: OPEN (not closed, return not voided), CLOSED, ALL. Unraised first by due time."""
    return _all(
        session,
        f"""
        select {_TICKET_COLUMNS},
               r.return_no, r.entry_date, r.platform_label, r.order_id, r.qty, r.status
          from public.ecommerce_tickets t
          join public.ecommerce_returns r on r.id = t.return_id
          {_TICKET_JOINS}
         where case cast(:state as text)
                 when 'OPEN' then t.closed_at is null and r.status <> 'VOIDED'
                 when 'CLOSED' then t.closed_at is not null
                 else true end
         order by (t.raised_at is not null), t.sla_due_at, t.created_at
         limit :limit
        """,  # noqa: S608
        {"state": state, "limit": limit},
    )


def mark_ticket_raised(session: Session, ticket_id: UUID, *, by: UUID) -> None:
    session.execute(
        text(
            """
            update public.ecommerce_tickets
               set raised_at = now(), assigned_handler_id = :by
             where id = :id
            """
        ),
        {"id": ticket_id, "by": by},
    )


def set_ticket_response(
    session: Session,
    ticket_id: UUID,
    *,
    code: str,
    label: str,
    remark: str | None,
    amount: Decimal | None,
    by: UUID,
) -> None:
    session.execute(
        text(
            """
            update public.ecommerce_tickets
               set response_code = :code, response_label = :label, rejection_remark = :remark,
                   claim_amount = :amount, responded_at = now(), responded_by = :by
             where id = :id
            """
        ),
        {
            "id": ticket_id,
            "code": code,
            "label": label,
            "remark": remark,
            "amount": amount,
            "by": by,
        },
    )


def add_ticket_follow_up(session: Session, ticket_id: UUID, *, next_on: date | None) -> None:
    session.execute(
        text(
            """
            update public.ecommerce_tickets
               set follow_up_count = follow_up_count + 1, last_follow_up_at = now(),
                   next_follow_up_on = :next_on
             where id = :id
            """
        ),
        {"id": ticket_id, "next_on": next_on},
    )


def close_ticket(session: Session, ticket_id: UUID, *, by: UUID) -> None:
    session.execute(
        text(
            "update public.ecommerce_tickets set closed_at = now(), closed_by = :by where id = :id"
        ),
        {"id": ticket_id, "by": by},
    )


# --- history -----------------------------------------------------------------------------------
def insert_event(
    session: Session,
    return_id: UUID,
    event_code: str,
    *,
    from_status: str | None,
    to_status: str | None,
    details: dict[str, Any] | None = None,
) -> None:
    session.execute(
        text(
            """
            insert into public.ecommerce_return_events
              (return_id, event_code, from_status, to_status, details, created_at)
            values (:id, :code, :from_status, :to_status, cast(:details as jsonb),
                    clock_timestamp())
            """
        ),
        {
            "id": return_id,
            "code": event_code,
            "from_status": from_status,
            "to_status": to_status,
            "details": json.dumps(details or {}, default=str),
        },
    )


def events_for_return(session: Session, return_id: UUID) -> list[dict[str, Any]]:
    return _all(
        session,
        """
        select e.event_code, e.from_status, e.to_status, e.details, p.full_name as actor_name,
               e.created_at
          from public.ecommerce_return_events e
          left join public.profiles p on p.id = e.actor_id
         where e.return_id = :id
         order by e.created_at, e.id
        """,
        {"id": return_id},
    )
