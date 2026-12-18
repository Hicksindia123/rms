"""DEC-92 P5 offline ledgers: SQL only, no business rules."""

from __future__ import annotations

from typing import Any

from sqlalchemy import text
from sqlalchemy.orm import Session


def _rows(session: Session, sql: str) -> list[dict[str, Any]]:
    return [dict(r) for r in session.execute(text(sql)).mappings().all()]


def summary(session: Session) -> list[dict[str, Any]]:
    """One row per item type: pieces received on locked offline goods slips and where they went."""
    return _rows(
        session,
        """
        with received as (
          select case when p.subcategory_id is not null then 'S:' || p.subcategory_id::text
                 else 'C:' || p.category_id::text end as k, max(coalesce(sc.name, c.name)) as label,
                 sum(gi.received_qty)::int as qty
            from public.gs_items gi
            join public.goods_slips g on g.id = gi.gs_id
            join public.products p on p.id = gi.product_id
            join public.product_categories c on c.id = p.category_id
            left join public.product_subcategories sc on sc.id = p.subcategory_id
           where gi.removed_at is null and gi.received_qty > 0
             and g.categorisation_locked_at is not null
           group by 1
        ),
        back as (
          select case when p.subcategory_id is not null then 'S:' || p.subcategory_id::text
                 else 'C:' || p.category_id::text end as k, max(coalesce(sc.name, c.name)) as label,
                 coalesce(sum(rcl.quantity) filter (
                   where h.disposition = 'FRESH'), 0)::int as fresh,
                 coalesce(sum(rcl.quantity) filter (
                   where h.disposition = 'REPAIRED'), 0)::int as repaired
            from public.department_receipt_lines rcl
            join public.department_outcome_heads h on h.id = rcl.outcome_head_id
            join public.department_routing_lines rl on rl.id = rcl.routing_line_id
            join public.gs_items gi on gi.id = rl.gs_item_id
            join public.products p on p.id = gi.product_id
            join public.product_categories c on c.id = p.category_id
            left join public.product_subcategories sc on sc.id = p.subcategory_id
           group by 1
        ),
        nr as (
          select item_type_key as k, max(item_type_label) as label, sum(quantity)::int as qty
            from public.v_offline_not_repaired_ledger group by 1
        ),
        waste as (
          select item_type_key as k, max(item_type_label) as label, sum(quantity)::int as qty
            from public.v_offline_wastage_ledger group by 1
        ),
        hg as (
          select mp.item_type_key as k, max(mp.item_type_label) as label,
                 coalesce(sum(mp.qty) filter (where mp.batch_id is null), 0)::int as pending,
                 coalesce(sum(mp.qty) filter (
                   where b.status in ('SENT', 'ACKNOWLEDGED')), 0)::int as sent,
                 coalesce(sum(mp.qty) filter (where b.status = 'RECEIVED'), 0)::int as rec
            from public.mercury_ledger_pieces mp
            left join public.mercury_batches b on b.id = mp.batch_id
           group by 1
        ),
        grams as (
          select item_type_key as k, coalesce(sum(grams_extracted), 0) as ext,
                 coalesce(sum(grams_received), 0) as rec
            from public.mercury_batches group by 1
        ),
        keys as (
          select k, label from received union select k, label from back
          union select k, label from nr union select k, label from waste
          union select k, label from hg
        )
        select k.k as item_type_key, max(k.label) as item_type_label,
               coalesce(max(r.qty), 0)::int as received_qty,
               coalesce(max(b.fresh), 0)::int as fresh_qty,
               coalesce(max(b.repaired), 0)::int as repaired_qty,
               coalesce(max(n.qty), 0)::int as not_repaired_qty,
               coalesce(max(w.qty), 0)::int as wastage_qty,
               coalesce(max(m.pending), 0)::int as mercury_pending_qty,
               coalesce(max(m.sent), 0)::int as mercury_sent_qty,
               coalesce(max(m.rec), 0)::int as mercury_received_qty,
               coalesce(max(gm.ext), 0) as mercury_grams_extracted,
               coalesce(max(gm.rec), 0) as mercury_grams_received
          from keys k
          left join received r on r.k = k.k
          left join back b on b.k = k.k
          left join nr n on n.k = k.k
          left join waste w on w.k = k.k
          left join hg m on m.k = k.k
          left join grams gm on gm.k = k.k
         group by k.k
         order by max(k.label)
        """,
    )


def not_repaired(session: Session) -> list[dict[str, Any]]:
    return _rows(
        session,
        """select receipt_line_id, gs_id, gs_no, line_no, product_name, item_type_label,
                  store_name, quantity, outcome_label, received_at
             from public.v_offline_not_repaired_ledger
            order by received_at desc, gs_no, line_no""",
    )


def wastage(session: Session) -> list[dict[str, Any]]:
    return _rows(
        session,
        """select source, source_id, gs_id, gs_no, line_no, product_name, item_type_label,
                  quantity, reason, at
             from public.v_offline_wastage_ledger
            order by at desc, gs_no, line_no""",
    )
