"""E-Commerce goods handover SQL (DEC-109). SQL only, no business rules; stock moves through the
inventory ledger service (rule f)."""

from __future__ import annotations

import json
from datetime import date
from typing import Any
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.orm import Session

NUMBER_SERIES = "ECOM_HANDOVER"


def _all(session: Session, sql: str, params: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    return [dict(r) for r in session.execute(text(sql), params or {}).mappings()]


def _one(session: Session, sql: str, params: dict[str, Any]) -> dict[str, Any] | None:
    row = session.execute(text(sql), params).mappings().first()
    return dict(row) if row else None


def lock_date(session: Session, day: date) -> None:
    session.execute(text("select rms_private.ecom_lock_date(:d)"), {"d": day})


def next_no(session: Session, day: date) -> str:
    return str(
        session.execute(
            text("select rms_private.next_number(:c, :d)"), {"c": NUMBER_SERIES, "d": day}
        ).scalar_one()
    )


def may(session: Session, user_id: UUID, status: str) -> bool:
    """Does the user do the step that leaves this status? (rms_private.ecom_handover_may)"""
    return bool(
        session.execute(
            text("select rms_private.ecom_handover_may(:u, :s)"), {"u": user_id, "s": status}
        ).scalar()
    )


_DAY = """
    select d.entry_date, h.id, h.handover_no, coalesce(h.status, 'AT_GATE') as status,
           coalesce(h.adjusted_at, h.store_received_at, h.store_issued_at, h.categorised_at,
                    h.received_at, h.issued_at, d.first_at) as since,
           d.orders, d.qty, d.held_qty, d.platform_qty,
           o.drafts, o.unanswered, o.cn_open, h.adjust_note
      from (select p.entry_date, sum(p.orders)::int as orders, sum(p.qty)::int as qty,
                   sum(p.held_qty)::int as held_qty,
                   coalesce(jsonb_object_agg(p.platform_label, p.qty) filter (where p.qty > 0),
                            '{}') as platform_qty,
                   min(p.first_at) as first_at
              from (select r.entry_date, r.platform_label, min(r.created_at) as first_at,
                           count(*) filter (where r.status <> 'DRAFT' and i.ours > 0) as orders,
                           coalesce(sum(i.ours) filter (where r.status <> 'DRAFT'), 0) as qty,
                           coalesce(sum(r.qty - i.ours) filter (where r.status <> 'DRAFT'), 0)
                             as held_qty
                      from public.ecommerce_returns r
                      cross join lateral (select rms_private.ecom_our_qty(r.id) as ours) i
                     where r.unboxed_at is null and r.status <> 'VOIDED'
                       and (r.status <> 'CLOSED' or r.handover_id is not null)
                       and (cast(:from as date) is null or r.entry_date >= :from)
                       and (cast(:to as date) is null or r.entry_date <= :to)
                     group by r.entry_date, r.platform_label) p
             group by p.entry_date) d
      left join public.ecommerce_handovers h on h.entry_date = d.entry_date
      cross join lateral rms_private.ecom_date_open(d.entry_date) o
"""


def days(
    session: Session, *, date_from: date | None, date_to: date | None, open_only: bool, limit: int
) -> list[dict[str, Any]]:
    # DEC-111: a date with only different products has nothing to hand over.
    cond = " where (d.orders > 0 or o.drafts > 0)"
    if open_only:
        cond += " and h.status is distinct from 'ADJUSTED'"
    return _all(
        session,
        f"{_DAY}{cond} order by d.entry_date desc limit :limit",
        {"from": date_from, "to": date_to, "limit": limit},
    )


def day(session: Session, entry_date: date) -> dict[str, Any] | None:
    return _one(session, _DAY, {"from": entry_date, "to": entry_date})


def handover(
    session: Session, entry_date: date, *, for_update: bool = False
) -> dict[str, Any] | None:
    lock = " for update" if for_update else ""
    return _one(
        session,
        f"select * from public.ecommerce_handovers where entry_date = :d{lock}",  # noqa: S608
        {"d": entry_date},
    )


def steps(session: Session, handover_id: UUID) -> list[dict[str, Any]]:
    return _all(
        session,
        """
        select s.status, s.at, p.full_name as by_name
          from public.ecommerce_handovers h
          cross join lateral (values
            (1, 'ISSUED', h.issued_at, h.issued_by),
            (2, 'AT_TECHNICIAN', h.received_at, h.received_by),
            (3, 'CATEGORISED', h.categorised_at, h.categorised_by),
            (4, 'ISSUED_TO_STORE', h.store_issued_at, h.store_issued_by),
            (5, 'STORE_RECEIVED', h.store_received_at, h.store_received_by),
            (6, 'ADJUSTED', h.adjusted_at, h.adjusted_by)) s(n, status, at, by)
          left join public.profiles p on p.id = s.by
         where h.id = :id and s.at is not null
         order by s.n
        """,
        {"id": handover_id},
    )


def lines(session: Session, entry_date: date, handover_id: UUID | None) -> list[dict[str, Any]]:
    """The items of the date: the handover's lines, or (not issued yet) the gate entries."""
    source = (
        "select * from public.ecommerce_handover_lines where handover_id = :hid"
        if handover_id
        else """select null::uuid as id,
                       (row_number() over (order by product_id is null, product_name))::int
                         as line_no,
                       product_id, product_code, product_name, platform_qty, qty,
                       null::uuid as lot_id, null::int as tech_received_qty,
                       null::text as tech_note, null::int as good_qty, null::int as damaged_qty,
                       null::int as vendor_qty, null::int as store_received_qty,
                       null::text as store_note, null::int as cn_qty, null::int as adjust_qty
                  from rms_private.ecom_date_items(:d)"""
    )
    return _all(
        session,
        f"""
        select l.id, l.line_no, l.product_id, l.product_code, l.product_name, l.platform_qty,
               l.qty, l.lot_id, l.tech_received_qty, l.tech_note, l.good_qty, l.damaged_qty,
               l.vendor_qty, l.store_received_qty, l.store_note, l.adjust_qty,
               coalesce(a.refund_qty, 0) as refund_qty,
               coalesce(a.replacement_qty, 0) as replacement_qty,
               coalesce(a.general_qty, 0) as general_qty,
               coalesce(a.open_qty, 0) as open_qty,
               coalesce(l.cn_qty, a.cn_qty, 0) as cn_qty
          from ({source}) l
          left join rms_private.ecom_date_answers(:d) a
            on a.product_id is not distinct from l.product_id
           and (l.product_id is not null or a.other_key = lower(btrim(l.product_name)))
         order by l.line_no
        """,  # noqa: S608 - constant fragments only
        {"d": entry_date, "hid": handover_id},
    )


def held(session: Session, entry_date: date) -> list[dict[str, Any]]:
    """DEC-111: different products of the date; they stay with the E-Commerce Executive."""
    return _all(
        session,
        """
        select r.id as return_id, r.return_no, r.platform_label, r.order_id,
               i.different_product_desc as product_name, i.qty,
               coalesce(s.label, r.status) as status_label
          from public.ecommerce_returns r
          join public.ecommerce_return_items i on i.return_id = r.id and i.product_id is null
          left join (select oi.code, oi.label from public.option_items oi
                       join public.option_sets os on os.id = oi.option_set_id
                      where os.code = 'ECOM_RETURN_STATUS') s on s.code = r.status
         where r.entry_date = :d and r.unboxed_at is null and r.status not in ('DRAFT', 'VOIDED')
           and (r.status <> 'CLOSED' or r.handover_id is not null)
         order by r.return_no, i.line_no
        """,
        {"d": entry_date},
    )


def draft_nos(session: Session, entry_date: date) -> list[str]:
    return [
        str(r["return_no"])
        for r in _all(
            session,
            "select return_no from public.ecommerce_returns "
            "where entry_date = :d and status = 'DRAFT' order by return_no",
            {"d": entry_date},
        )
    ]


# --- issue -------------------------------------------------------------------------------------
def insert_handover(
    session: Session, *, handover_no: str, entry_date: date, orders: int, qty: int, by: UUID
) -> UUID:
    return UUID(
        str(
            session.execute(
                text(
                    """
                    insert into public.ecommerce_handovers
                      (handover_no, entry_date, orders, qty, issued_by)
                    values (:no, :d, :orders, :qty, :by) returning id
                    """
                ),
                {"no": handover_no, "d": entry_date, "orders": orders, "qty": qty, "by": by},
            ).scalar_one()
        )
    )


def insert_lines(session: Session, handover_id: UUID, entry_date: date) -> None:
    session.execute(
        text(
            """
            insert into public.ecommerce_handover_lines
              (handover_id, line_no, product_id, product_code, product_name, platform_qty, qty)
            select :hid, row_number() over (order by product_id is null, product_name),
                   product_id, product_code, product_name, platform_qty, qty
              from rms_private.ecom_date_items(:d)
            """
        ),
        {"hid": handover_id, "d": entry_date},
    )


def link_returns(session: Session, handover_id: UUID, entry_date: date) -> list[dict[str, Any]]:
    return _all(
        session,
        """
        update public.ecommerce_returns set handover_id = :hid
         where entry_date = :d and unboxed_at is null
           and status not in ('DRAFT', 'VOIDED', 'CLOSED')
           and rms_private.ecom_our_qty(id) > 0  -- DEC-111
        returning id, status
        """,
        {"hid": handover_id, "d": entry_date},
    )


def returns_of(session: Session, handover_id: UUID) -> list[dict[str, Any]]:
    return _all(
        session,
        "select id, status from public.ecommerce_returns where handover_id = :h "
        "order by id for update",
        {"h": handover_id},
    )


def close_returns(session: Session, handover_id: UUID) -> None:
    session.execute(
        text(
            "update public.ecommerce_returns set status = 'CLOSED', closed_at = now() "
            "where handover_id = :h"
        ),
        {"h": handover_id},
    )


def insert_events(
    session: Session, rows: list[dict[str, Any]], code: str, details: dict[str, Any], to: str | None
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
        [
            {
                "id": r["id"],
                "code": code,
                "from_status": r["status"],
                "to_status": to or r["status"],
                "details": json.dumps(details, default=str),
            }
            for r in rows
        ],
    )


# --- steps -------------------------------------------------------------------------------------
_STAMP = {
    "AT_TECHNICIAN": "received",
    "CATEGORISED": "categorised",
    "ISSUED_TO_STORE": "store_issued",
    "STORE_RECEIVED": "store_received",
    "ADJUSTED": "adjusted",
}


def set_status(
    session: Session, handover_id: UUID, status: str, by: UUID, note: str | None = None
) -> None:
    stamp = _STAMP[status]
    session.execute(
        text(
            f"""
            update public.ecommerce_handovers
               set status = :status, {stamp}_at = now(), {stamp}_by = :by,
                   adjust_note = coalesce(:note, adjust_note)
             where id = :id
            """  # noqa: S608 - fixed column names
        ),
        {"id": handover_id, "status": status, "by": by, "note": note},
    )


def set_received(
    session: Session, line_id: UUID, *, qty: int, note: str | None, lot_id: UUID | None
) -> None:
    session.execute(
        text(
            "update public.ecommerce_handover_lines "
            "set tech_received_qty = :q, tech_note = :n, lot_id = :lot where id = :id"
        ),
        {"id": line_id, "q": qty, "n": note, "lot": lot_id},
    )


def set_split(session: Session, line_id: UUID, *, good: int, damaged: int, vendor: int) -> None:
    session.execute(
        text(
            "update public.ecommerce_handover_lines "
            "set good_qty = :g, damaged_qty = :d, vendor_qty = :v where id = :id"
        ),
        {"id": line_id, "g": good, "d": damaged, "v": vendor},
    )


def set_store_received(session: Session, line_id: UUID, *, qty: int, note: str | None) -> None:
    session.execute(
        text(
            "update public.ecommerce_handover_lines "
            "set store_received_qty = :q, store_note = :n where id = :id"
        ),
        {"id": line_id, "q": qty, "n": note},
    )


def set_cn_qty(session: Session, line_id: UUID, qty: int) -> None:
    session.execute(
        text("update public.ecommerce_handover_lines set cn_qty = :q where id = :id"),
        {"id": line_id, "q": qty},
    )


# --- configuration -----------------------------------------------------------------------------
def option_labels(session: Session, set_code: str) -> list[dict[str, Any]]:
    return _all(
        session,
        """
        select oi.code, oi.label from public.option_items oi
          join public.option_sets os on os.id = oi.option_set_id
         where os.code = :c order by oi.sort_order
        """,
        {"c": set_code},
    )


def setting_location(session: Session, key: str, default: str) -> UUID | None:
    value = session.execute(
        text("select rms_private.ecom_setting_location(:k, :d)"), {"k": key, "d": default}
    ).scalar()
    return UUID(str(value)) if value else None


def ri_location(session: Session) -> UUID | None:
    value = session.execute(
        text(
            "select location_id from public.intermediate_stores "
            "where id = rms_private.ecom_ri_store()"
        )
    ).scalar()
    return UUID(str(value)) if value else None


def setting_text(session: Session, key: str) -> str | None:
    value = session.execute(
        text("select value #>> '{}' from public.system_settings where key = :k"), {"k": key}
    ).scalar()
    return str(value) if value else None


def template(session: Session, code: str) -> dict[str, Any] | None:
    return _one(
        session,
        "select name, version_no, coalesce(snapshot, layout) as layout from public.print_templates "
        "where code = :c and status = 'PUBLISHED'",
        {"c": code},
    )


def brief_for_return(session: Session, return_id: UUID) -> dict[str, Any] | None:
    return _one(
        session,
        """
        select h.entry_date, h.handover_no, h.status from public.ecommerce_handovers h
          join public.ecommerce_returns r on r.handover_id = h.id where r.id = :id
        """,
        {"id": return_id},
    )
