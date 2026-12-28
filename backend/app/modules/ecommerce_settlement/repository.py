"""E-Commerce settlement repository (DEC-102): SQL only, no business rules. Functions take the
caller's Session (the service owns the transaction). Stock movements are NOT written here: they go
through rms_private.rms_move_stock via the inventory ledger service (rule f)."""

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


def options(
    session: Session, set_code: str, *, include_inactive: bool = False
) -> list[dict[str, Any]]:
    return _all(
        session,
        """
        select oi.code, oi.label
          from public.option_items oi
          join public.option_sets os on os.id = oi.option_set_id
         where os.code = :set_code and (oi.is_active or :all)
         order by oi.sort_order, oi.label
        """,
        {"set_code": set_code, "all": include_inactive},
    )


def locations_by_codes(session: Session, codes: list[str]) -> list[dict[str, Any]]:
    if not codes:
        return []
    return _all(
        session,
        """
        select l.id, l.code, l.name, l.location_class, l.is_active
          from public.inventory_locations l
         where l.code = any(:codes)
        """,
        {"codes": codes},
    )


def setting_location(session: Session, key: str, default: str) -> dict[str, Any] | None:
    """The active location a setting names (rms_private.ecom_setting_location)."""
    return _one(
        session,
        """
        select l.id, l.code, l.name, l.location_class
          from public.inventory_locations l
         where l.id = rms_private.ecom_setting_location(:k, :d)
        """,
        {"k": key, "d": default},
    )


# --- stores ------------------------------------------------------------------------------------
def ri_store(session: Session) -> dict[str, Any] | None:
    """The Intermediate Store of setting ecommerce_ri_store_code (rms_private.ecom_ri_store)."""
    return _one(
        session,
        """
        select s.id, s.code, s.name, s.location_id
          from public.intermediate_stores s
         where s.id = rms_private.ecom_ri_store()
        """,
        {},
    )


def user_acts_for_store(session: Session, user_id: UUID, store_id: UUID) -> bool:
    return bool(
        session.execute(
            text("select rms_private.user_acts_for_store(:uid, :sid)"),
            {"uid": user_id, "sid": store_id},
        ).scalar()
    )


# --- returns -----------------------------------------------------------------------------------
_PRODUCT_TEXT = """
    case when i.product_id is not null
         then i.product_name_snapshot || ' (' || i.product_code_snapshot || ')'
         else i.different_product_desc end
"""


def receipt_rows(session: Session, *, limit: int) -> list[dict[str, Any]]:
    """Returns waiting for the RI receipt, one row per product (DEC-91). The limit counts orders,
    so an order is never cut in half."""
    return _all(
        session,
        f"""
        with waiting as (
          select r.* from public.ecommerce_returns r
           where r.status = 'PENDING_UNBOXING'
           order by r.platform_label, r.entry_date, r.resolved_at, r.id
           limit :limit)
        select i.id as item_id, i.line_no, r.id as return_id, r.return_no, r.entry_date,
               r.platform_code, r.platform_label, r.order_id, {_PRODUCT_TEXT} as product_text,
               i.product_id is not null as is_company_product, i.qty, i.resolution_code,
               i.resolution_label, i.resolution_qty, r.resolution_note, r.resolved_at
          from waiting r
          join public.ecommerce_return_items i on i.return_id = r.id
         order by r.platform_label, r.entry_date, r.resolved_at, r.id, i.line_no
        """,  # noqa: S608 - constant fragments only
        {"limit": limit},
    )


def lock_returns(session: Session, return_ids: list[UUID]) -> list[dict[str, Any]]:
    """Lock the returns (id order) and read every product line of them."""
    session.execute(
        text("select 1 from public.ecommerce_returns where id = any(:ids) order by id for update"),
        {"ids": return_ids},
    )
    return _all(
        session,
        f"""
        select i.id as item_id, i.line_no, r.id as return_id, r.return_no, r.status,
               i.product_id, {_PRODUCT_TEXT} as product_text, i.qty, i.resolution_code,
               i.resolution_qty
          from public.ecommerce_returns r
          join public.ecommerce_return_items i on i.return_id = r.id
         where r.id = any(:ids)
         order by r.id, i.line_no
        """,  # noqa: S608 - constant fragments only
        {"ids": return_ids},
    )


def get_return_brief(
    session: Session, return_id: UUID, *, for_update: bool = False
) -> dict[str, Any] | None:
    lock = " for update" if for_update else ""
    return _one(
        session,
        f"""
        select r.id, r.return_no, r.status, r.platform_code, r.qty, r.action_sheet_id
          from public.ecommerce_returns r
         where r.id = :id{lock}
        """,  # noqa: S608 - constant fragments only
        {"id": return_id},
    )


def set_item_received(
    session: Session, item_id: UUID, *, good_qty: int, wastage_qty: int, cn_qty: int
) -> None:
    session.execute(
        text(
            """
            update public.ecommerce_return_items
               set good_qty = :good, repair_qty = 0, wastage_qty = :wastage, cn_qty = :cn,
                   repair_location_id = null
             where id = :id
            """
        ),
        {"id": item_id, "good": good_qty, "wastage": wastage_qty, "cn": cn_qty},
    )


def set_return_received(
    session: Session, return_id: UUID, *, good_qty: int, wastage_qty: int, cn_qty: int, by: UUID
) -> None:
    session.execute(
        text(
            """
            update public.ecommerce_returns
               set status = 'UNBOXED', action_sheet_id = null, good_qty = :good, repair_qty = 0,
                   wastage_qty = :wastage, cn_qty = :cn, unboxed_at = now(), unboxed_by = :by
             where id = :id
            """
        ),
        {"id": return_id, "good": good_qty, "wastage": wastage_qty, "cn": cn_qty, "by": by},
    )


def return_settled(session: Session, return_id: UUID) -> bool:
    return bool(
        session.execute(
            text("select rms_private.ecom_return_settled(:id)"), {"id": return_id}
        ).scalar()
    )


def close_return(session: Session, return_id: UUID) -> None:
    session.execute(
        text(
            "update public.ecommerce_returns set status = 'CLOSED', closed_at = now() "
            "where id = :id"
        ),
        {"id": return_id},
    )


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


# --- RI ledger ---------------------------------------------------------------------------------
def insert_ledger(
    session: Session,
    *,
    return_id: UUID,
    item_id: UUID,
    product_id: UUID,
    kind: str,
    qty: int,
    location_id: UUID | None,
    lot_id: UUID,
    movement_id: UUID,
    note: str | None,
) -> None:
    session.execute(
        text(
            """
            insert into public.ecommerce_ri_movements
              (return_id, item_id, product_id, kind, qty, location_id, lot_id,
               stock_movement_id, note)
            values (:r, :i, :p, :k, :q, :loc, :lot, :m, :note)
            """
        ),
        {
            "r": return_id,
            "i": item_id,
            "p": product_id,
            "k": kind,
            "q": qty,
            "loc": location_id,
            "lot": lot_id,
            "m": movement_id,
            "note": note,
        },
    )


_LINE_COLS = f"""
    i.id as item_id, r.id as return_id, r.return_no, r.platform_label, r.order_id,
    i.product_id, {_PRODUCT_TEXT} as product_text, rc.qty as received_qty, rc.lot_id,
    rc.created_at as received_at, b.at_ri, b.at_repair, b.issued, b.wastage
"""

_LINE_FROM = """
      from public.ecommerce_ri_movements rc
      join public.ecommerce_return_items i on i.id = rc.item_id
      join public.ecommerce_returns r on r.id = i.return_id
      cross join lateral rms_private.ecom_ri_balance(i.id) b
     where rc.kind = 'RECEIVED'
"""


def ledger_lines(session: Session, *, open_only: bool, limit: int) -> list[dict[str, Any]]:
    """Product lines received by RI with their balances (open = pieces at RI or at repair)."""
    cond = " and (b.at_ri > 0 or b.at_repair > 0)" if open_only else ""
    return _all(
        session,
        f"select {_LINE_COLS} {_LINE_FROM} {cond}"
        " order by rc.created_at desc, i.line_no limit :lim",
        {"lim": limit},
    )


def ledger_line(session: Session, item_id: UUID) -> dict[str, Any] | None:
    return _one(
        session,
        f"select {_LINE_COLS} {_LINE_FROM} and i.id = :id",
        {"id": item_id},
    )


def ledger_products(session: Session) -> list[dict[str, Any]]:
    """Per item over every received line: at RI, at repair, issued, wastage."""
    return _all(
        session,
        f"""
        select i.product_id, max({_PRODUCT_TEXT}) as product_text,
               sum(b.at_ri)::int as at_ri, sum(b.at_repair)::int as at_repair,
               sum(b.issued)::int as issued, sum(b.wastage)::int as wastage
          from public.ecommerce_ri_movements rc
          join public.ecommerce_return_items i on i.id = rc.item_id
          cross join lateral rms_private.ecom_ri_balance(i.id) b
         where rc.kind = 'RECEIVED'
         group by i.product_id
         order by sum(b.at_ri) + sum(b.at_repair) desc, max({_PRODUCT_TEXT})
        """,  # noqa: S608 - constant fragments only
    )


def repairs_at(session: Session, item_ids: list[UUID]) -> list[dict[str, Any]]:
    """Pieces at each repair department per line (> 0 only)."""
    if not item_ids:
        return []
    return _all(
        session,
        """
        select m.item_id, m.location_id, l.name as location_name,
               sum(case m.kind when 'TO_REPAIR' then m.qty else -m.qty end)::int as qty
          from public.ecommerce_ri_movements m
          join public.inventory_locations l on l.id = m.location_id
         where m.item_id = any(:ids) and m.kind in ('TO_REPAIR', 'REPAIR_OK', 'REPAIR_SCRAP')
         group by m.item_id, m.location_id, l.name
        having sum(case m.kind when 'TO_REPAIR' then m.qty else -m.qty end) > 0
         order by l.name
        """,
        {"ids": item_ids},
    )


def movements_for_return(session: Session, return_id: UUID) -> list[dict[str, Any]]:
    return _all(
        session,
        """
        select m.id, m.item_id, m.kind, m.qty, l.name as location_name, m.note, m.created_at,
               p.full_name as created_by_name
          from public.ecommerce_ri_movements m
          left join public.inventory_locations l on l.id = m.location_id
          left join public.profiles p on p.id = m.created_by
         where m.return_id = :id
         order by m.created_at, m.id
        """,
        {"id": return_id},
    )


# --- refund credit notes -----------------------------------------------------------------------
def refund_rows(session: Session, *, state: str, limit: int) -> list[dict[str, Any]]:
    """Orders with a refund (the executive's resolution) and their credit note."""
    cond = {
        "PENDING": "c.id is null and r.status in ('PENDING_UNBOXING', 'UNBOXED')",
        "ISSUED": "c.id is not null",
    }.get(state, "true")
    return _all(
        session,
        f"""
        select r.id as return_id, r.return_no, r.platform_label, r.order_id, r.status,
               r.resolved_at, rms_private.ecom_refund_qty(r.id) as refund_qty,
               (select string_agg({_PRODUCT_TEXT} || ' x ' || i.resolution_qty, ', '
                                  order by i.line_no)
                  from public.ecommerce_return_items i
                 where i.return_id = r.id and i.resolution_code = 'REFUND') as products,
               c.cn_no, c.cn_date, c.cn_value, c.remarks, c.created_at as cn_created_at,
               p.full_name as cn_created_by_name
          from public.ecommerce_returns r
          left join public.ecommerce_refund_credit_notes c on c.return_id = r.id
          left join public.profiles p on p.id = c.created_by
         where r.resolved_at is not null and r.status <> 'VOIDED'
           and rms_private.ecom_refund_qty(r.id) > 0
           and {cond}
         order by (c.id is null) desc, r.resolved_at
         limit :lim
        """,  # noqa: S608 - constant fragments only
        {"lim": limit},
    )


def refund_credit_note(session: Session, return_id: UUID) -> dict[str, Any] | None:
    return _one(
        session,
        """
        select c.cn_no, c.cn_date, c.cn_value, c.remarks, c.created_at,
               p.full_name as created_by_name
          from public.ecommerce_refund_credit_notes c
          left join public.profiles p on p.id = c.created_by
         where c.return_id = :id
        """,
        {"id": return_id},
    )


def refund_qty(session: Session, return_id: UUID) -> int:
    return int(
        session.execute(
            text("select rms_private.ecom_refund_qty(:id)"), {"id": return_id}
        ).scalar_one()
    )


def cn_no_taken(session: Session, cn_no: str) -> bool:
    return bool(
        session.execute(
            text(
                "select exists (select 1 from public.ecommerce_refund_credit_notes "
                "where lower(btrim(cn_no)) = lower(btrim(:n)))"
            ),
            {"n": cn_no},
        ).scalar()
    )


def insert_refund_cn(
    session: Session,
    *,
    return_id: UUID,
    cn_qty: int,
    cn_no: str,
    cn_date: date,
    cn_value: Decimal,
    remarks: str | None,
) -> None:
    session.execute(
        text(
            """
            insert into public.ecommerce_refund_credit_notes
              (return_id, cn_qty, cn_no, cn_date, cn_value, remarks)
            values (:r, :q, :n, :d, :v, :rem)
            """
        ),
        {"r": return_id, "q": cn_qty, "n": cn_no, "d": cn_date, "v": cn_value, "rem": remarks},
    )


# --- read model for the return detail -----------------------------------------------------------
def return_settlement(session: Session, return_id: UUID) -> dict[str, Any] | None:
    return _one(
        session,
        """
        select r.unboxed_at as received_at, ub.full_name as received_by_name,
               s.sheet_no as legacy_sheet_no
          from public.ecommerce_returns r
          left join public.profiles ub on ub.id = r.unboxed_by
          left join public.ecommerce_action_sheets s on s.id = r.action_sheet_id
         where r.id = :id
        """,
        {"id": return_id},
    )


def item_settlements(session: Session, return_id: UUID) -> list[dict[str, Any]]:
    return _all(
        session,
        f"""
        select i.id as item_id, i.line_no, {_PRODUCT_TEXT} as product_text, i.qty,
               i.good_qty as received_qty, i.wastage_qty as wastage_at_receipt,
               b.at_ri, b.at_repair, b.issued, b.wastage
          from public.ecommerce_return_items i
          cross join lateral rms_private.ecom_ri_balance(i.id) b
         where i.return_id = :id
         order by i.line_no
        """,  # noqa: S608 - constant fragments only
        {"id": return_id},
    )
