"""E-Commerce settlement repository (DEC-102): SQL only, no business rules. Functions take the
caller's Session (the service owns the transaction)."""

from __future__ import annotations

import json
from datetime import date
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


# --- returns -----------------------------------------------------------------------------------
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


# --- refund credit notes -----------------------------------------------------------------------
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


def credit_note_started(session: Session, return_id: UUID) -> bool:
    return bool(
        session.execute(
            text(
                """
                select exists (select 1 from public.ecommerce_refund_credit_notes c
                                where c.return_id = :id)
                    or exists (select 1 from public.ecommerce_refund_cn_choices c
                                 join public.ecommerce_return_items i on i.id = c.item_id
                                where i.return_id = :id)
                """
            ),
            {"id": return_id},
        ).scalar_one()
    )
