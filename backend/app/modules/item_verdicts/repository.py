"""DEC-92 item verdicts: SQL only, no business rules."""

from __future__ import annotations

from typing import Any
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.orm import Session


def _rows(session: Session, sql: str, params: dict[str, Any]) -> list[dict[str, Any]]:
    return [dict(r) for r in session.execute(text(sql), params).mappings().all()]


def get_setting(session: Session, key: str) -> Any:
    return session.execute(
        text("select value from public.system_settings where key = :key"), {"key": key}
    ).scalar()


def gs_header(session: Session, gs_id: UUID) -> dict[str, Any] | None:
    row = (
        session.execute(
            text(
                """
                select g.id, g.gs_no, g.status, g.category_code, g.verdict_required,
                       g.verdict_finalised_at, pr.full_name as verdict_finalised_by_name,
                       pa.name as party_name
                  from public.goods_slips g
                  left join public.profiles pr on pr.id = g.verdict_finalised_by
                  left join public.parties pa on pa.id = g.party_id
                 where g.id = :id
                """
            ),
            {"id": gs_id},
        )
        .mappings()
        .first()
    )
    return dict(row) if row else None


def verdict_lines(session: Session, gs_id: UUID) -> list[dict[str, Any]]:
    """What must be decided (rms_private.gs_verdict_lines) + the item / store labels, the system
    verdict rule of the line (DEC-95; RI_DECIDES = none) and the current verdict row of the line
    (only when its qty still matches)."""
    return _rows(
        session,
        """
        select l.gs_item_id, gi.line_no, gi.product_id,
               coalesce(gi.product_code_snapshot, p.code) as product_code,
               coalesce(gi.product_name_snapshot, p.name) as product_name,
               s.code as store_code, s.name as store_name,
               l.condition_field_id, l.condition_code, l.condition_label, l.qty,
               v.allowed_qty, v.not_allowed_qty,
               case when vr.verdict in ('ALLOWED', 'NOT_ALLOWED') then vr.verdict end
                 as rule_verdict,
               case when vr.verdict in ('ALLOWED', 'NOT_ALLOWED') then vr.rule_id end
                 as rule_id,
               coalesce(f.sort_order, 0) as condition_sort
          from rms_private.gs_verdict_lines(:gs) l
          join public.gs_items gi on gi.id = l.gs_item_id
          join public.products p on p.id = gi.product_id
          left join lateral rms_private.verdict_rule_for(gi.product_id, l.condition_field_id) vr
                 on true
          left join public.intermediate_stores s
                 on s.id = rms_private.store_for_product(gi.product_id)
          left join public.item_field_library f on f.id = l.condition_field_id
          left join public.gs_item_verdicts v
                 on v.gs_item_id = l.gs_item_id
                and v.condition_field_id is not distinct from l.condition_field_id
                and v.qty = l.qty
         order by gi.line_no, condition_sort, l.condition_label
        """,
        {"gs": gs_id},
    )


def verdict_complete(session: Session, gs_id: UUID) -> bool:
    return bool(
        session.execute(text("select rms_private.gs_verdict_complete(:gs)"), {"gs": gs_id}).scalar()
    )


def incomplete_gs_nos(session: Session, gs_ids: list[UUID]) -> list[str]:
    """Goods slips that need a verdict and have no complete one (the slip gate, DEC-92)."""
    if not gs_ids:
        return []
    return [
        str(r["gs_no"])
        for r in _rows(
            session,
            """
            select g.gs_no from public.goods_slips g
             where g.id = any(cast(:ids as uuid[])) and g.verdict_required
               and not rms_private.gs_verdict_complete(g.id)
             order by g.gs_no
            """,
            {"ids": [str(i) for i in gs_ids]},
        )
    ]


def delete_verdicts(session: Session, gs_id: UUID) -> None:
    session.execute(text("delete from public.gs_item_verdicts where gs_id = :gs"), {"gs": gs_id})


def insert_verdict(
    session: Session,
    *,
    gs_id: UUID,
    gs_item_id: UUID,
    condition_field_id: UUID | None,
    condition_code: str | None,
    condition_label: str | None,
    qty: int,
    not_allowed_qty: int,
) -> None:
    session.execute(
        text(
            """
            insert into public.gs_item_verdicts
              (gs_id, gs_item_id, condition_field_id, condition_code_snapshot,
               condition_label_snapshot, qty, allowed_qty, not_allowed_qty)
            values (:gs, :item, :cond, :code, :label, :qty, :qty - :na, :na)
            """
        ),
        {
            "gs": gs_id,
            "item": gs_item_id,
            "cond": condition_field_id,
            "code": condition_code,
            "label": condition_label,
            "qty": qty,
            "na": not_allowed_qty,
        },
    )


def stamp_finalised(session: Session, gs_id: UUID, user_id: UUID) -> None:
    session.execute(
        text(
            """
            update public.goods_slips
               set verdict_finalised_at = now(), verdict_finalised_by = :uid
             where id = :gs
            """
        ),
        {"gs": gs_id, "uid": user_id},
    )


def items_on_live_slips(session: Session, gs_id: UUID) -> bool:
    return bool(
        session.execute(
            text(
                """
                select exists (select 1 from public.transfer_slip_lines tl
                                 join public.transfer_slips t on t.id = tl.slip_id
                                where tl.gs_id = :gs and tl.is_relevant
                                  and t.status <> 'VOIDED')
                """
            ),
            {"gs": gs_id},
        ).scalar()
    )


def verdict_by_item(session: Session, gs_id: UUID) -> dict[UUID, tuple[int, int]]:
    """gs_item_id -> (allowed pieces, not allowed pieces) of RI's verdict (verdict goods slips)."""
    rows = _rows(
        session,
        """
        select v.gs_item_id, sum(v.allowed_qty)::int as allowed, sum(v.not_allowed_qty)::int as na
          from public.gs_item_verdicts v
          join public.goods_slips g on g.id = v.gs_id and g.verdict_required
         where v.gs_id = :gs
         group by v.gs_item_id
        """,
        {"gs": gs_id},
    )
    return {r["gs_item_id"]: (int(r["allowed"]), int(r["na"])) for r in rows}


def verdict_states(session: Session, gs_ids: list[UUID]) -> dict[UUID, tuple[bool, bool]]:
    """gs_id -> (verdict_required, verdict complete)."""
    if not gs_ids:
        return {}
    rows = _rows(
        session,
        """
        select g.id, g.verdict_required,
               g.verdict_required and rms_private.gs_verdict_complete(g.id) as complete
          from public.goods_slips g
         where g.id = any(cast(:ids as uuid[]))
        """,
        {"ids": [str(i) for i in gs_ids]},
    )
    return {r["id"]: (bool(r["verdict_required"]), bool(r["complete"])) for r in rows}


def fixed_actions_by_item(session: Session, gs_id: UUID) -> dict[UUID, dict[str, int]]:
    """DEC-96: gs_item_id -> {fixed action code: pieces} of the verdict lines a rule Allowed with a
    fixed final action."""
    rows = _rows(
        session,
        """
        select v.gs_item_id, v.fixed_action_code, sum(v.allowed_qty)::int as qty
          from public.gs_item_verdicts v
          join public.goods_slips g on g.id = v.gs_id and g.verdict_required
         where v.gs_id = :gs and v.fixed_action_code is not null
         group by v.gs_item_id, v.fixed_action_code
        """,
        {"gs": gs_id},
    )
    out: dict[UUID, dict[str, int]] = {}
    for r in rows:
        out.setdefault(r["gs_item_id"], {})[str(r["fixed_action_code"])] = int(r["qty"])
    return out
