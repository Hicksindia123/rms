"""Verdict rules admin SQL (DEC-95). SQL only, no business rules (rule g)."""

from __future__ import annotations

import json
from typing import Any
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.orm import Session

_RULE_SELECT = """
select r.id, r.scope_type, r.category_id, r.subcategory_id, r.product_id,
       coalesce(c.name, sc.name, pc.name) as category_name,
       coalesce(s.name, ps.name) as subcategory_name,
       p.code as product_code, p.name as product_name,
       r.condition_field_id, l.code as condition_code, l.label as condition_label,
       l.is_active as condition_is_active,
       r.verdict, r.is_active, r.note, r.source_ref, r.updated_at,
       r.fixed_action_code,
       (select a.label from public.item_field_library a
         where a.field_group = 'ACTION' and a.code = r.fixed_action_code) as fixed_action_label,
       r.route_department_code,
       (select d.label from public.item_field_library d
         where d.field_group = 'DEPARTMENT' and d.code = r.route_department_code)
         as route_department_label,
       r.route_sub_reason_code,
       (select sr.label from public.department_sub_reasons sr
         where sr.department_code = r.route_department_code
           and sr.code = r.route_sub_reason_code) as route_sub_reason_label,
       (select count(*) from public.gs_item_verdicts v where v.verdict_rule_id = r.id)::int
         as usage_count
  from public.verdict_rules r
  join public.item_field_library l on l.id = r.condition_field_id
  left join public.product_categories c on c.id = r.category_id
  left join public.product_subcategories s on s.id = r.subcategory_id
  left join public.product_categories sc on sc.id = s.category_id
  left join public.products p on p.id = r.product_id
  left join public.product_categories pc on pc.id = p.category_id
  left join public.product_subcategories ps on ps.id = p.subcategory_id
"""


def get_setting(db: Session, key: str) -> Any:
    return db.execute(
        text("select value from public.system_settings where key = :key"), {"key": key}
    ).scalar()


def list_rules(db: Session) -> list[dict[str, Any]]:
    rows = db.execute(
        text(
            f"""{_RULE_SELECT}
             order by category_name nulls last, subcategory_name nulls first,
                      product_name nulls first, l.sort_order, l.label"""
        )
    ).mappings()
    return [dict(r) for r in rows]


def get_rule(db: Session, rule_id: UUID, *, for_update: bool = False) -> dict[str, Any] | None:
    sql = f"{_RULE_SELECT} where r.id = :id"
    if for_update:
        sql += " for update of r"
    row = db.execute(text(sql), {"id": rule_id}).mappings().first()
    return dict(row) if row else None


def find_rule(
    db: Session, scope_type: str, scope_id: UUID, condition_field_id: UUID
) -> dict[str, Any] | None:
    row = (
        db.execute(
            text(
                f"""{_RULE_SELECT}
                 where r.scope_type = :t and r.scope_id = :s and r.condition_field_id = :f"""
            ),
            {"t": scope_type, "s": scope_id, "f": condition_field_id},
        )
        .mappings()
        .first()
    )
    return dict(row) if row else None


def conditions(db: Session) -> list[dict[str, Any]]:
    rows = db.execute(
        text(
            """
            select id, code, label, is_active from public.item_field_library
             where field_group = 'CATEGORISATION'
             order by is_active desc, sort_order, label
            """
        )
    ).mappings()
    return [dict(r) for r in rows]


def condition(db: Session, field_id: UUID) -> dict[str, Any] | None:
    row = (
        db.execute(
            text(
                """
                select id, code, label, is_active from public.item_field_library
                 where id = :id and field_group = 'CATEGORISATION'
                """
            ),
            {"id": field_id},
        )
        .mappings()
        .first()
    )
    return dict(row) if row else None


def categories(db: Session) -> list[dict[str, Any]]:
    """Active categories with their active sub-categories."""
    rows = db.execute(
        text(
            """
            select c.id, c.code, c.name,
                   coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'code', s.code,
                                                         'name', s.name)
                                      order by s.name) filter (where s.id is not null),
                            '[]'::jsonb) as subcategories
              from public.product_categories c
              left join public.product_subcategories s on s.category_id = c.id and s.is_active
             where c.is_active
             group by c.id, c.code, c.name
             order by c.name
            """
        )
    ).mappings()
    return [dict(r) for r in rows]


_SCOPE_EXISTS = {
    "CATEGORY": "select exists (select 1 from public.product_categories"
    " where id = :id and is_active)",
    "SUBCATEGORY": "select exists (select 1 from public.product_subcategories"
    " where id = :id and is_active)",
    "PRODUCT": "select exists (select 1 from public.products where id = :id and is_active)",
}


def action_labels(db: Session, codes: list[str]) -> dict[str, str]:
    rows = db.execute(
        text(
            """select code, label from public.item_field_library
                where field_group = 'ACTION' and is_active and code = any(:codes)"""
        ),
        {"codes": codes},
    ).mappings()
    return {str(r["code"]): str(r["label"]) for r in rows}


def departments(db: Session) -> list[dict[str, Any]]:
    """Active work departments (not "no work") with their active reasons."""
    rows = db.execute(
        text(
            """
            select l.code, l.label,
                   coalesce(jsonb_agg(jsonb_build_object('code', r.code, 'label', r.label)
                                      order by r.sort_order) filter (where r.code is not null),
                            '[]'::jsonb) as reasons
              from public.item_field_library l
              left join public.department_sub_reasons r
                     on r.department_code = l.code and r.is_active
             where l.field_group = 'DEPARTMENT' and l.is_active
               and not rms_private.department_is_no_work(l.code)
             group by l.code, l.label, l.sort_order
             order by l.sort_order, l.label
            """
        )
    ).mappings()
    return [dict(r) for r in rows]


def scope_exists(db: Session, scope_type: str, scope_id: UUID) -> bool:
    return bool(db.execute(text(_SCOPE_EXISTS[scope_type]), {"id": scope_id}).scalar())


def search_products(db: Session, q: str, limit: int) -> list[dict[str, Any]]:
    rows = db.execute(
        text(
            """
            select p.id, p.code, p.name, c.name as category_name, s.name as subcategory_name
              from public.products p
              left join public.product_categories c on c.id = p.category_id
              left join public.product_subcategories s on s.id = p.subcategory_id
             where p.is_active
               and (:q = '' or p.name ilike '%' || :q || '%' or p.code ilike '%' || :q || '%')
             order by p.name
             limit :limit
            """
        ),
        {"q": q, "limit": limit},
    ).mappings()
    return [dict(r) for r in rows]


def insert_rule(db: Session, data: dict[str, Any]) -> UUID:
    res = db.execute(
        text(
            """
            insert into public.verdict_rules
              (scope_type, category_id, subcategory_id, product_id, condition_field_id, verdict,
               fixed_action_code, route_department_code, route_sub_reason_code, note, source_ref)
            values (:scope_type, :category_id, :subcategory_id, :product_id, :condition_field_id,
                    :verdict, :fixed_action_code, :route_department_code, :route_sub_reason_code,
                    :note, 'ADMIN')
            returning id
            """
        ),
        data,
    ).scalar_one()
    return UUID(str(res))


def update_rule(db: Session, rule_id: UUID, data: dict[str, Any]) -> None:
    """Verdict, fixed action / routing, active and note (only the keys present in data change)."""
    db.execute(
        text(
            """
            update public.verdict_rules
               set verdict = case when :set_verdict then :verdict else verdict end,
                   is_active = case when :set_active then :is_active else is_active end,
                   note = case when :set_note then :note else note end,
                   fixed_action_code = case when :set_action then :fixed_action_code
                                            else fixed_action_code end,
                   route_department_code = case when :set_dept then :route_department_code
                                                else route_department_code end,
                   route_sub_reason_code = case when :set_reason then :route_sub_reason_code
                                                else route_sub_reason_code end
             where id = :id
            """
        ),
        {
            "id": rule_id,
            "set_verdict": "verdict" in data,
            "verdict": data.get("verdict"),
            "set_active": "is_active" in data,
            "is_active": data.get("is_active"),
            "set_note": "note" in data,
            "note": data.get("note"),
            "set_action": "fixed_action_code" in data,
            "fixed_action_code": data.get("fixed_action_code"),
            "set_dept": "route_department_code" in data,
            "route_department_code": data.get("route_department_code"),
            "set_reason": "route_sub_reason_code" in data,
            "route_sub_reason_code": data.get("route_sub_reason_code"),
        },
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
            values ('verdict_rule', :id, :a, cast(:b as jsonb), cast(:af as jsonb), :r)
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
