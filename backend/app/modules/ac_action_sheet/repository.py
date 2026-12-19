"""DEC-92 P6 Accounts Action Sheet: SQL only, no business rules."""

from __future__ import annotations

from datetime import date
from typing import Any
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.orm import Session

_SELECT = """
    select gs_id, gs_no, gs_date, category_code, gs_status, party_name, replacement_slip_no,
           accounts_completed, gs_item_id, line_no, product_code, product_name, store_name,
           received_qty, action_qty
      from public.v_offline_ac_action_sheet_items
"""


def get_setting(session: Session, key: str) -> Any:
    return session.execute(
        text("select value from public.system_settings where key = :key"), {"key": key}
    ).scalar()


def gs_exists(session: Session, gs_id: UUID) -> bool:
    return bool(
        session.execute(
            text("select exists (select 1 from public.goods_slips where id = :id)"), {"id": gs_id}
        ).scalar()
    )


def count_goods_slips(
    session: Session, *, date_from: date, date_to: date, search: str | None
) -> int:
    return int(
        session.execute(
            text(
                """
                select count(distinct gs_id) from public.v_offline_ac_action_sheet_items
                 where gs_date between :date_from and :date_to
                   and (cast(:search as text) is null
                        or gs_no ilike '%' || cast(:search as text) || '%'
                        or party_name ilike '%' || cast(:search as text) || '%')
                """
            ),
            {"date_from": date_from, "date_to": date_to, "search": search},
        ).scalar()
        or 0
    )


def lines_in_range(
    session: Session, *, date_from: date, date_to: date, search: str | None
) -> list[dict[str, Any]]:
    """Rows of every goods slip dated in the range (gate entry date), newest first."""
    sql = (
        _SELECT
        + """
     where gs_date between :date_from and :date_to
       and (cast(:search as text) is null
            or gs_no ilike '%' || cast(:search as text) || '%'
            or party_name ilike '%' || cast(:search as text) || '%')
     order by gs_date desc, gs_no desc, line_no
    """
    )
    params = {"date_from": date_from, "date_to": date_to, "search": search}
    return [dict(r) for r in session.execute(text(sql), params).mappings().all()]


def lines_of_gs(session: Session, gs_id: UUID) -> list[dict[str, Any]]:
    sql = _SELECT + " where gs_id = :gs_id order by line_no"
    return [dict(r) for r in session.execute(text(sql), {"gs_id": gs_id}).mappings().all()]
