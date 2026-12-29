"""SQL of the marketplace import and the refund CN preparation (DEC-104). SQL only."""

from __future__ import annotations

import json
from collections.abc import Iterable
from datetime import date
from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.orm import Session

_CHUNK = 1000
_COLUMNS = {
    "row_key": "text",
    "content_hash": "text",
    "event_type": "text",
    "order_id": "text",
    "item_ref": "text",
    "listing_id": "text",
    "sku": "text",
    "product_title": "text",
    "hsn": "text",
    "qty": "integer",
    "order_date": "date",
    "event_date": "date",
    "invoice_no": "text",
    "invoice_date": "date",
    "marketplace_cn_no": "text",
    "marketplace_cn_date": "date",
    "ship_state": "text",
    "gross_amount": "numeric",
    "seller_discount": "numeric",
    "platform_discount": "numeric",
    "shipping_amount": "numeric",
    "taxable_value": "numeric",
    "gst_pct": "numeric",
    "cgst_amount": "numeric",
    "sgst_amount": "numeric",
    "igst_amount": "numeric",
    "total_value": "numeric",
    "flags": "text[]",
    "source": "jsonb",
    "payment_type": "text",
}
_NAMES = ", ".join(_COLUMNS)
_RECORD = ", ".join(f"{n} {t}" for n, t in _COLUMNS.items())
_PRODUCT_TEXT = (
    "coalesce(i.product_code_snapshot || ' - ' || i.product_name_snapshot,"
    " i.different_product_desc, 'Item')"
)


def _all(session: Session, sql: str, params: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    return [dict(r) for r in session.execute(text(sql), params or {}).mappings()]


def _one(session: Session, sql: str, params: dict[str, Any] | None = None) -> dict[str, Any] | None:
    row = session.execute(text(sql), params or {}).mappings().first()
    return dict(row) if row else None


def _chunks(items: list[Any]) -> Iterable[list[Any]]:
    for start in range(0, len(items), _CHUNK):
        yield items[start : start + _CHUNK]


def business_today(session: Session) -> date:
    value = session.execute(text("select rms_private.business_today()")).scalar_one()
    assert isinstance(value, date)  # noqa: S101 - the SQL function returns a date
    return value


# --- import ------------------------------------------------------------------------------------
def lock_import(session: Session, marketplace: str) -> None:
    session.execute(
        text("select pg_advisory_xact_lock(hashtext('marketplace_import:' || :m))"),
        {"m": marketplace},
    )


def existing(session: Session, marketplace: str, keys: list[str]) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    for part in _chunks(keys):
        for r in _all(
            session,
            """
            select t.row_key, t.content_hash, t.payment_type,
                   exists (select 1 from public.ecommerce_refund_cn_lines l
                            where l.transaction_id = t.id) as locked
              from public.marketplace_transactions t
             where t.marketplace = :m and t.row_key = any(cast(:keys as text[]))
            """,
            {"m": marketplace, "keys": part},
        ):
            out[str(r["row_key"])] = r
    return out


def insert_batch(session: Session, values: dict[str, Any]) -> UUID:
    value = session.execute(
        text(
            """
            insert into public.marketplace_import_batches
              (marketplace, report_kind, file_name, file_sha256, rows_total, rows_new,
               rows_duplicate, rows_updated, rows_locked, rows_failed, first_event, last_event)
            values (:marketplace, :report_kind, :file_name, :file_sha256, :rows_total, :rows_new,
               :rows_duplicate, :rows_updated, :rows_locked, :rows_failed, :first_event,
               :last_event)
            returning id
            """
        ),
        values,
    ).scalar_one()
    return UUID(str(value))


def insert_rows(
    session: Session, marketplace: str, batch_id: UUID, rows: list[dict[str, Any]]
) -> None:
    for part in _chunks(rows):
        session.execute(
            text(
                f"""
                insert into public.marketplace_transactions
                       (marketplace, first_batch_id, last_batch_id, {_NAMES})
                select :m, :batch, :batch, {_NAMES}
                  from jsonb_to_recordset(cast(:rows as jsonb)) as x({_RECORD})
                """  # noqa: S608 - constant column lists
            ),
            {"m": marketplace, "batch": batch_id, "rows": json.dumps(part, default=str)},
        )


def update_rows(
    session: Session, marketplace: str, batch_id: UUID, rows: list[dict[str, Any]]
) -> None:
    sets = ", ".join(f"{n} = x.{n}" for n in _COLUMNS if n != "row_key")
    for part in _chunks(rows):
        session.execute(
            text(
                f"""
                update public.marketplace_transactions t
                   set last_batch_id = :batch, {sets}
                  from jsonb_to_recordset(cast(:rows as jsonb)) as x({_RECORD})
                 where t.marketplace = :m and t.row_key = x.row_key
                """  # noqa: S608 - constant column lists
            ),
            {"m": marketplace, "batch": batch_id, "rows": json.dumps(part, default=str)},
        )


def fill_payment_types(session: Session, marketplace: str, rows: list[dict[str, Any]]) -> None:
    """DEC-108: rows imported before the payment type was read."""
    for part in _chunks(rows):
        session.execute(
            text(
                """
                update public.marketplace_transactions t set payment_type = x.payment_type
                  from jsonb_to_recordset(cast(:rows as jsonb))
                       as x(row_key text, payment_type text)
                 where t.marketplace = :m and t.row_key = x.row_key and t.payment_type is null
                """
            ),
            {"m": marketplace, "rows": json.dumps(part)},
        )


def import_periods(session: Session) -> list[dict[str, Any]]:
    """First and last event date of every import that held rows."""
    return _all(
        session,
        """
        select distinct marketplace, first_event, last_event from public.marketplace_import_batches
         where first_event is not null and last_event is not null
        """,
    )


def portal_check_setting(session: Session) -> dict[str, Any]:
    value = session.execute(
        text("select value from public.system_settings where key = 'marketplace.portal_check'")
    ).scalar()
    return value if isinstance(value, dict) else {}


def insert_issues(session: Session, batch_id: UUID, issues: list[dict[str, Any]]) -> None:
    for part in _chunks(issues):
        session.execute(
            text(
                """
                insert into public.marketplace_import_issues
                       (batch_id, source_row, kind, order_id, reason)
                select :batch, source_row, kind, order_id, reason
                  from jsonb_to_recordset(cast(:rows as jsonb))
                       as x(source_row integer, kind text, order_id text, reason text)
                """
            ),
            {"batch": batch_id, "rows": json.dumps(part)},
        )


_BATCH = """
select b.id, b.marketplace, b.report_kind, b.file_name, b.rows_total, b.rows_new, b.rows_duplicate,
       b.rows_updated, b.rows_locked, b.rows_failed, b.first_event, b.last_event, b.uploaded_at,
       p.full_name as uploaded_by_name
  from public.marketplace_import_batches b
  left join public.profiles p on p.id = b.uploaded_by
"""


def batches(session: Session, marketplace: str | None, limit: int) -> list[dict[str, Any]]:
    return _all(
        session,
        _BATCH + " where (cast(:m as text) is null or b.marketplace = :m)"
        " order by b.uploaded_at desc limit :limit",
        {"m": marketplace, "limit": limit},
    )


def batch(session: Session, batch_id: UUID) -> dict[str, Any] | None:
    return _one(session, _BATCH + " where b.id = :id", {"id": batch_id})


def issues(session: Session, batch_id: UUID, limit: int) -> list[dict[str, Any]]:
    return _all(
        session,
        "select source_row, kind, order_id, reason from public.marketplace_import_issues"
        " where batch_id = :id order by source_row, id limit :limit",
        {"id": batch_id, "limit": limit},
    )


# --- refunded returns --------------------------------------------------------------------------
_RETURN = f"""
select r.id as return_id, r.return_no, r.entry_date, r.platform_code, r.platform_label, r.order_id,
       r.status, r.resolved_at, r.resolution_note, rms_private.ecom_refund_qty(r.id) as refund_qty,
       (select string_agg({_PRODUCT_TEXT} || ' x ' || i.resolution_qty, ', ' order by i.line_no)
          from public.ecommerce_return_items i
         where i.return_id = r.id and i.resolution_code = 'REFUND') as products,
       c.cn_no, c.cn_date, c.cn_value, c.remarks, c.created_at as cn_created_at,
       p.full_name as cn_created_by_name
  from public.ecommerce_returns r
  left join public.ecommerce_refund_credit_notes c on c.return_id = r.id
  left join public.profiles p on p.id = c.created_by
 where r.resolved_at is not null and r.status <> 'VOIDED'
   and rms_private.ecom_refund_qty(r.id) > 0
"""  # noqa: S608 - constant fragments


def refunded_returns(
    session: Session,
    *,
    state: str,
    platform: str | None = None,
    q: str | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    limit: int,
) -> list[dict[str, Any]]:
    return _all(
        session,
        f"""
        select * from ({_RETURN}) x
         where (:state = 'ALL' or (:state = 'ISSUED' and x.cn_no is not null)
                or (:state = 'PENDING' and x.cn_no is null
                    and x.status in ('PENDING_UNBOXING', 'UNBOXED')))
           and (cast(:platform as text) is null or x.platform_code = :platform)
           and (cast(:q as text) is null or x.order_id ilike :q or x.return_no ilike :q
                or x.cn_no ilike :q)
           and (cast(:date_from as date) is null or x.entry_date >= :date_from)
           and (cast(:date_to as date) is null or x.entry_date <= :date_to)
         order by (x.cn_no is null) desc, x.resolved_at
         limit :limit
        """,  # noqa: S608 - constant fragments
        {
            "state": state,
            "platform": platform,
            "q": f"%{q}%" if q else None,
            "date_from": date_from,
            "date_to": date_to,
            "limit": limit,
        },
    )


def refunded_return(session: Session, return_id: UUID) -> dict[str, Any] | None:
    return _one(session, _RETURN + " and r.id = :id", {"id": return_id})


def lock_return(session: Session, return_id: UUID) -> None:
    session.execute(
        text("select 1 from public.ecommerce_returns where id = :id for update"), {"id": return_id}
    )


def refund_items(session: Session, return_ids: list[UUID]) -> list[dict[str, Any]]:
    return _all(
        session,
        f"""
        select i.id as item_id, i.return_id, i.line_no, i.product_id,
               {_PRODUCT_TEXT} as product_text, i.qty as returned_qty,
               i.resolution_qty as refund_qty
          from public.ecommerce_return_items i
         where i.return_id = any(:ids) and i.resolution_code = 'REFUND' and i.resolution_qty > 0
         order by i.return_id, i.line_no
        """,  # noqa: S608 - constant fragment
        {"ids": return_ids},
    )


def choices(session: Session, return_ids: list[UUID]) -> dict[UUID, dict[str, Any]]:
    found = _all(
        session,
        """
        select c.item_id, c.transaction_ids, c.manual_taxable, c.manual_gst_pct, c.is_inter_state,
               c.reason
          from public.ecommerce_refund_cn_choices c
          join public.ecommerce_return_items i on i.id = c.item_id
         where i.return_id = any(:ids)
        """,
        {"ids": return_ids},
    )
    return {r["item_id"]: r for r in found}


def order_rows(session: Session, orders: list[tuple[str, str]]) -> list[dict[str, Any]]:
    """Every marketplace row of the orders, with the confirmed product and the pieces it holds."""
    if not orders:
        return []
    return _all(
        session,
        """
        select t.id, t.marketplace, t.event_type, t.order_id, t.item_ref, t.listing_id, t.sku,
               t.product_title, t.qty, t.order_date, t.event_date, t.invoice_no, t.invoice_date,
               t.marketplace_cn_no, t.marketplace_cn_date, t.ship_state, t.gross_amount,
               t.seller_discount, t.platform_discount, t.shipping_amount, t.taxable_value,
               t.gst_pct, t.cgst_amount, t.sgst_amount, t.igst_amount, t.total_value, t.flags,
               t.payment_type,
               m.product_id, p.code || ' - ' || p.name as product_text,
               t.qty * m.pieces_per_unit as pieces,
               rms_private.marketplace_pieces_used(t.id) as used
          from public.marketplace_transactions t
          join unnest(cast(:markets as text[]), cast(:orders as text[])) o(marketplace, order_id)
            on o.marketplace = t.marketplace and o.order_id = t.order_id
          left join public.marketplace_listing_map m
            on m.marketplace = t.marketplace and m.listing_id = t.listing_id and m.sku = t.sku
          left join public.products p on p.id = m.product_id
         order by t.event_date, t.event_type desc, t.item_ref, t.id
        """,
        {"markets": [o[0] for o in orders], "orders": [o[1] for o in orders]},
    )


def issued_lines(session: Session, return_id: UUID) -> list[dict[str, Any]]:
    return _all(
        session,
        """
        select l.item_id, l.basis, l.pieces, l.gst_pct, l.reason, l.transaction_id, l.row_pieces,
               l.taxable_value, l.cgst_amount, l.sgst_amount, l.igst_amount, l.total_value
          from public.ecommerce_refund_cn_lines l
          join public.ecommerce_refund_credit_notes c on c.id = l.credit_note_id
         where c.return_id = :id order by l.created_at, l.id
        """,
        {"id": return_id},
    )


def upsert_choice(session: Session, item_id: UUID, values: dict[str, Any]) -> None:
    session.execute(
        text(
            """
            insert into public.ecommerce_refund_cn_choices
              (item_id, transaction_ids, manual_taxable, manual_gst_pct, is_inter_state, reason)
            values (:item, cast(:transaction_ids as uuid[]), :manual_taxable, :manual_gst_pct,
                    :is_inter_state, :reason)
            on conflict (item_id) do update
               set transaction_ids = excluded.transaction_ids,
                   manual_taxable = excluded.manual_taxable,
                   manual_gst_pct = excluded.manual_gst_pct,
                   is_inter_state = excluded.is_inter_state, reason = excluded.reason
            """
        ),
        {"item": item_id, **values},
    )


def delete_choice(session: Session, item_id: UUID) -> None:
    session.execute(
        text("delete from public.ecommerce_refund_cn_choices where item_id = :item"),
        {"item": item_id},
    )


def product_exists(session: Session, product_id: UUID) -> bool:
    return bool(
        session.execute(
            text("select exists (select 1 from public.products where id = :id)"),
            {"id": product_id},
        ).scalar()
    )


_LISTING = "t.marketplace, t.listing_id, t.sku"


def listings(session: Session) -> list[dict[str, Any]]:
    """Every listing of the imported reports with its latest title and match, best sold first."""
    return _all(
        session,
        f"""
        select x.*, m.product_id, p.code || ' - ' || p.name as product_text, m.pieces_per_unit,
               coalesce(m.matched_by_system, false) as matched_by_system, m.match_reason
          from (select {_LISTING},
                       (array_agg(t.product_title order by t.event_date desc, t.id))[1]
                         as product_title,
                       array_agg(distinct t.product_title) as titles,
                       coalesce(sum(t.qty) filter (where t.event_type = 'SALE'), 0) as units_sold
                  from public.marketplace_transactions t group by {_LISTING}) x
          left join public.marketplace_listing_map m
            on m.marketplace = x.marketplace and m.listing_id = x.listing_id and m.sku = x.sku
          left join public.products p on p.id = m.product_id
         order by x.units_sold desc, x.marketplace, x.listing_id, x.sku
        """,  # noqa: S608 - constant fragment
    )


def active_products(session: Session) -> list[dict[str, Any]]:
    return _all(
        session, "select id, code, name from public.products where is_active order by name, code"
    )


def returned_products(session: Session) -> dict[UUID, int]:
    """How many returned order lines the gate recorded per product."""
    found = _all(
        session,
        """
        select i.product_id, count(*) as lines
          from public.ecommerce_return_items i
          join public.ecommerce_returns r on r.id = i.return_id
         where r.status not in ('DRAFT', 'VOIDED') and i.product_id is not null
         group by i.product_id
        """,
    )
    return {r["product_id"]: int(r["lines"]) for r in found}


def returned_by_listing(session: Session) -> list[dict[str, Any]]:
    """Products the gate recorded, per listing. Only returns with one item, of an order with one
    listing, say something about that listing."""
    return _all(
        session,
        f"""
        with orders as (
          select r.id, t.marketplace, min(t.listing_id) as listing_id, min(t.sku) as sku
            from public.ecommerce_returns r
            join public.marketplace_transactions t
              on t.marketplace = r.platform_code and t.order_id = r.order_id
           where r.status not in ('DRAFT', 'VOIDED')
           group by r.id, t.marketplace having count(distinct ({_LISTING})) = 1)
        select o.marketplace, o.listing_id, o.sku, i.product_id, count(*) as returns
          from orders o join public.ecommerce_return_items i on i.return_id = o.id
         where i.product_id is not null
           and (select count(*) from public.ecommerce_return_items x where x.return_id = o.id) = 1
         group by o.marketplace, o.listing_id, o.sku, i.product_id
        """,  # noqa: S608 - constant fragment
    )


def sheet_names(session: Session) -> Any:
    return session.execute(
        text("select value from public.system_settings where key = 'marketplace.sheet_names'")
    ).scalar()


def match_rules(session: Session) -> Any:
    return session.execute(
        text("select value from public.system_settings where key = 'marketplace.listing_match'")
    ).scalar()


def map_listing(
    session: Session,
    row: dict[str, Any],
    product_id: UUID,
    pieces_per_unit: int,
) -> None:
    """A person's match: replaces an earlier one."""
    session.execute(
        text(
            """
            insert into public.marketplace_listing_map
                   (marketplace, listing_id, sku, product_id, pieces_per_unit)
            values (:marketplace, :listing_id, :sku, :product_id, :pieces)
            on conflict (marketplace, listing_id, sku) do update
               set product_id = excluded.product_id, pieces_per_unit = excluded.pieces_per_unit,
                   matched_by_system = false, match_reason = null
            """
        ),
        {
            "marketplace": row["marketplace"],
            "listing_id": row["listing_id"],
            "sku": row["sku"],
            "product_id": product_id,
            "pieces": pieces_per_unit,
        },
    )


def map_listing_from_sheet(
    session: Session, row: dict[str, Any], product_id: UUID, pieces_per_unit: int, reason: str
) -> bool:
    """DEC-107: a person saved the mapping sheet. False = the listing was already matched."""
    return (
        session.execute(
            text(
                """
                insert into public.marketplace_listing_map
                       (marketplace, listing_id, sku, product_id, pieces_per_unit, match_reason)
                values (:marketplace, :listing_id, :sku, :product_id, :pieces, :reason)
                on conflict (marketplace, listing_id, sku) do nothing
                returning product_id
                """
            ),
            {
                "marketplace": row["marketplace"],
                "listing_id": row["listing_id"],
                "sku": row["sku"],
                "product_id": product_id,
                "pieces": pieces_per_unit,
                "reason": reason,
            },
        ).first()
        is not None
    )


def map_listing_by_system(
    session: Session, row: dict[str, Any], product_id: UUID, reason: str
) -> bool:
    """DEC-106: only a listing nobody matched yet. False = it was matched meanwhile."""
    return (
        session.execute(
            text(
                """
                insert into public.marketplace_listing_map
                       (marketplace, listing_id, sku, product_id, matched_by_system, match_reason)
                values (:marketplace, :listing_id, :sku, :product_id, true, :reason)
                on conflict (marketplace, listing_id, sku) do nothing
                returning product_id
                """
            ),
            {
                "marketplace": row["marketplace"],
                "listing_id": row["listing_id"],
                "sku": row["sku"],
                "product_id": product_id,
                "reason": reason,
            },
        ).first()
        is not None
    )


def cn_no_holder(session: Session, cn_no: str, return_id: UUID) -> str | None:
    return session.execute(
        text("select rms_private.cn_no_holder(:n, null, null, :r)"), {"n": cn_no, "r": return_id}
    ).scalar()


def issue_cn(
    session: Session,
    *,
    return_id: UUID,
    cn_no: str,
    cn_date: date,
    remarks: str | None,
    expected_total: Decimal,
    lines: list[dict[str, Any]],
) -> UUID:
    value = session.execute(
        text(
            "select rms_private.issue_ecom_refund_cn(:r, :n, :d, :rem, :total,"
            " cast(:lines as jsonb))"
        ),
        {
            "r": return_id,
            "n": cn_no,
            "d": cn_date,
            "rem": remarks,
            "total": expected_total,
            "lines": json.dumps(lines, default=str),
        },
    ).scalar_one()
    return UUID(str(value))
