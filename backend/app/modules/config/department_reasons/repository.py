"""Department reasons admin SQL (DEC-92). SQL only, no business rules (rule g)."""

from __future__ import annotations

import json
from typing import Any
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.orm import Session

_REASON_SELECT = """
select s.id, s.department_code, s.code, s.label, s.sort_order, s.is_active,
       s.books_mercury_ledger, s.updated_at,
       (select count(*) from public.department_routing_lines rl
          join public.department_routings r on r.id = rl.routing_id
         where rl.sub_reason_code = s.code
           and r.department_code = s.department_code)::int as usage_count
  from public.department_sub_reasons s
"""


def list_reasons(db: Session) -> list[dict[str, Any]]:
    rows = db.execute(
        text(f"{_REASON_SELECT} order by s.department_code, s.sort_order, s.label")
    ).mappings()
    return [dict(r) for r in rows]


def get_reason(db: Session, reason_id: UUID, *, for_update: bool = False) -> dict[str, Any] | None:
    sql = f"{_REASON_SELECT} where s.id = :id"
    if for_update:
        sql += " for update of s"
    row = db.execute(text(sql), {"id": reason_id}).mappings().first()
    return dict(row) if row else None


def departments(db: Session) -> list[dict[str, Any]]:
    """The departments of the item field library plus any department code that already has
    reasons, with the no-work / wastage flags (rms_private.department_is_no_work)."""
    rows = db.execute(
        text(
            """
            with codes as (
              select l.code from public.item_field_library l where l.field_group = 'DEPARTMENT'
              union
              select distinct s.department_code from public.department_sub_reasons s
            )
            select c.code,
                   coalesce(l.label, c.code) as label,
                   coalesce(l.is_active, false) as is_active,
                   (l.id is not null) as in_library,
                   coalesce(l.is_wastage, false) as is_wastage,
                   coalesce(rms_private.department_is_no_work(c.code), false) as is_no_work,
                   coalesce(l.sort_order, 100000) as sort_order
              from codes c
              left join public.item_field_library l
                     on l.field_group = 'DEPARTMENT' and l.code = c.code
             order by 7, 2
            """
        )
    ).mappings()
    return [dict(r) for r in rows]


def get_setting(db: Session, key: str) -> Any:
    return db.execute(
        text("select value from public.system_settings where key = :key"), {"key": key}
    ).scalar()


def role_names(db: Session, codes: list[str]) -> dict[str, str]:
    if not codes:
        return {}
    rows = db.execute(
        text("select code, name from public.roles where code = any(:codes)"), {"codes": codes}
    ).mappings()
    return {str(r["code"]): str(r["name"]) for r in rows}


def code_exists(db: Session, department_code: str, code: str) -> bool:
    return (
        db.execute(
            text(
                """select 1 from public.department_sub_reasons
                    where department_code = :d and code = :c"""
            ),
            {"d": department_code, "c": code},
        ).first()
        is not None
    )


def next_sort_order(db: Session, department_code: str) -> int:
    value = db.execute(
        text(
            """select coalesce(max(sort_order), 0) + 10 from public.department_sub_reasons
                where department_code = :d"""
        ),
        {"d": department_code},
    ).scalar_one()
    return int(value)


def insert_reason(db: Session, data: dict[str, Any]) -> UUID:
    new_id = db.execute(
        text(
            """
            insert into public.department_sub_reasons
              (department_code, code, label, sort_order, is_active, source_ref)
            values (:department_code, :code, :label, :sort_order, true, 'DEC-92 admin')
            returning id
            """
        ),
        data,
    ).scalar_one()
    return UUID(str(new_id))


_UPDATABLE = ("label", "sort_order", "is_active")


def update_reason(db: Session, reason_id: UUID, data: dict[str, Any]) -> None:
    cols = [c for c in _UPDATABLE if c in data]
    if not cols:
        return
    assignments = ", ".join(f"{c} = :{c}" for c in cols)
    db.execute(
        text(f"update public.department_sub_reasons set {assignments} where id = :id"),  # noqa: S608
        {**{c: data[c] for c in cols}, "id": reason_id},
    )


def log_config_change(
    db: Session,
    *,
    entity_id: str,
    action: str,
    before: Any,
    after: Any,
    reason: str | None,
) -> None:
    """Insert-only config change log (G-17); actor and request id come from the DB context."""
    db.execute(
        text(
            """
            insert into public.config_change_log
              (entity_type, entity_id, action, before, after, reason)
            values ('department_sub_reason', :id, :a, cast(:b as jsonb), cast(:af as jsonb), :r)
            """
        ),
        {
            "id": entity_id,
            "a": action,
            "b": json.dumps(before, default=str) if before is not None else None,
            "af": json.dumps(after, default=str) if after is not None else None,
            "r": reason,
        },
    )
