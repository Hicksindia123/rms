"""Received-back heads admin SQL (DEC-82). SQL only, no business rules (rule g)."""

from __future__ import annotations

import json
from collections.abc import Sequence
from typing import Any
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.orm import Session

_HEAD_SELECT = """
select h.id, h.code, h.label, h.description, h.is_wastage, h.returns_to_routing,
       h.forces_not_allowed, h.requires_weight, h.can_issue_to_store, h.sort_order, h.is_active,
       h.destination_location_code, h.updated_at, h.disposition, h.is_system,
       (select count(*) from public.department_receipt_lines rl
         where rl.outcome_head_id = h.id)::int as receipt_count,
       coalesce((
         select jsonb_agg(jsonb_build_object('id', c.id, 'code', c.code, 'name', c.name,
                                             'is_active', c.is_active) order by c.name)
           from public.department_outcome_head_categories m
           join public.product_categories c on c.id = m.category_id
          where m.outcome_head_id = h.id), '[]'::jsonb) as categories,
       coalesce((
         select jsonb_agg(jsonb_build_object('id', s.id, 'code', s.code, 'name', s.name,
                                             'is_active', s.is_active,
                                             'category_id', c.id, 'category_name', c.name)
                          order by c.name, s.name)
           from public.department_outcome_head_categories m
           join public.product_subcategories s on s.id = m.subcategory_id
           join public.product_categories c on c.id = s.category_id
          where m.outcome_head_id = h.id), '[]'::jsonb) as subcategories
  from public.department_outcome_heads h
"""


def list_heads(db: Session) -> list[dict[str, Any]]:
    rows = db.execute(text(f"{_HEAD_SELECT} order by h.sort_order, h.label")).mappings().all()
    return [dict(r) for r in rows]


def get_head(db: Session, head_id: UUID, *, for_update: bool = False) -> dict[str, Any] | None:
    sql = f"{_HEAD_SELECT} where h.id = :id"
    if for_update:
        sql += " for update of h"
    row = db.execute(text(sql), {"id": head_id}).mappings().first()
    return dict(row) if row else None


def code_exists(db: Session, code: str) -> bool:
    return (
        db.execute(
            text("select 1 from public.department_outcome_heads where code = :c"), {"c": code}
        ).first()
        is not None
    )


def next_sort_order(db: Session) -> int:
    value = db.execute(
        text("select coalesce(max(sort_order), 0) + 10 from public.department_outcome_heads")
    ).scalar_one()
    return int(value)


def insert_head(db: Session, data: dict[str, Any]) -> UUID:
    new_id = db.execute(
        text(
            """
            insert into public.department_outcome_heads
              (code, label, description, is_wastage, returns_to_routing, forces_not_allowed,
               requires_weight, can_issue_to_store, disposition, sort_order, is_active)
            values (:code, :label, :description, :is_wastage, :returns_to_routing,
                    :forces_not_allowed, :requires_weight, :can_issue_to_store, :disposition,
                    :sort_order, true)
            returning id
            """
        ),
        data,
    ).scalar_one()
    return UUID(str(new_id))


_UPDATABLE = (
    "label",
    "description",
    "is_wastage",
    "returns_to_routing",
    "forces_not_allowed",
    "requires_weight",
    "can_issue_to_store",
    "disposition",
    "sort_order",
    "is_active",
)


def update_head(db: Session, head_id: UUID, data: dict[str, Any]) -> None:
    cols = [c for c in _UPDATABLE if c in data]
    if not cols:
        return
    assignments = ", ".join(f"{c} = :{c}" for c in cols)
    db.execute(
        text(f"update public.department_outcome_heads set {assignments} where id = :id"),  # noqa: S608
        {**{c: data[c] for c in cols}, "id": head_id},
    )


def existing_category_ids(db: Session, ids: Sequence[UUID]) -> set[UUID]:
    if not ids:
        return set()
    rows = db.execute(
        text("select id from public.product_categories where id = any(cast(:ids as uuid[]))"),
        {"ids": [str(i) for i in ids]},
    ).scalars()
    return {UUID(str(r)) for r in rows}


def existing_subcategory_ids(db: Session, ids: Sequence[UUID]) -> set[UUID]:
    if not ids:
        return set()
    rows = db.execute(
        text("select id from public.product_subcategories where id = any(cast(:ids as uuid[]))"),
        {"ids": [str(i) for i in ids]},
    ).scalars()
    return {UUID(str(r)) for r in rows}


def replace_scope(
    db: Session, head_id: UUID, category_ids: Sequence[UUID], subcategory_ids: Sequence[UUID]
) -> None:
    """Exactly these categories / sub-categories for the head (rows not listed are removed)."""
    cats = [str(i) for i in category_ids]
    subs = [str(i) for i in subcategory_ids]
    db.execute(
        text(
            """
            delete from public.department_outcome_head_categories m
             where m.outcome_head_id = :h
               and not (m.category_id is not null and m.category_id = any(cast(:cats as uuid[])))
               and not (m.subcategory_id is not null
                        and m.subcategory_id = any(cast(:subs as uuid[])))
            """
        ),
        {"h": head_id, "cats": cats, "subs": subs},
    )
    db.execute(
        text(
            """
            insert into public.department_outcome_head_categories (outcome_head_id, category_id)
            select :h, c from unnest(cast(:cats as uuid[])) as c
             where not exists (select 1 from public.department_outcome_head_categories m
                                where m.outcome_head_id = :h and m.category_id = c)
            """
        ),
        {"h": head_id, "cats": cats},
    )
    db.execute(
        text(
            """
            insert into public.department_outcome_head_categories (outcome_head_id, subcategory_id)
            select :h, s from unnest(cast(:subs as uuid[])) as s
             where not exists (select 1 from public.department_outcome_head_categories m
                                where m.outcome_head_id = :h and m.subcategory_id = s)
            """
        ),
        {"h": head_id, "subs": subs},
    )


def scope_tree(db: Session) -> list[dict[str, Any]]:
    """Categories with their sub-categories and the number of ACTIVE heads each is received with
    (DB rule rms_private.outcome_head_ids_for_item)."""
    rows = db.execute(
        text(
            """
            select c.id, c.code, c.name, c.is_active,
                   (select count(*) from public.department_outcome_heads h
                     where h.is_active
                       and h.id in (select rms_private.outcome_head_ids_for_item(c.id, null))
                   )::int as active_head_count,
                   coalesce((
                     select jsonb_agg(jsonb_build_object(
                              'id', s.id, 'code', s.code, 'name', s.name,
                              'is_active', s.is_active,
                              'active_head_count',
                              (select count(*) from public.department_outcome_heads h
                                where h.is_active
                                  and h.id in (select rms_private.outcome_head_ids_for_item(
                                                       c.id, s.id))))
                            order by s.name)
                       from public.product_subcategories s
                      where s.category_id = c.id), '[]'::jsonb) as subcategories
              from public.product_categories c
             order by c.is_active desc, c.name
            """
        )
    ).mappings()
    return [dict(r) for r in rows]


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
            values ('outcome_head', :id, :a, cast(:b as jsonb), cast(:af as jsonb), :r)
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
