"""DEC-92 P4 mercury ledger: SQL only, no business rules."""

from __future__ import annotations

from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.orm import Session


def _rows(session: Session, sql: str, params: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    return [dict(r) for r in session.execute(text(sql), params or {}).mappings().all()]


def threshold(session: Session) -> int:
    val = session.execute(
        text(
            "select value #>> '{}' from public.system_settings"
            " where key = 'mercury.batch_threshold'"
        )
    ).scalar()
    return int(val) if val is not None else 500


def item_types(session: Session) -> list[dict[str, Any]]:
    return _rows(
        session,
        """
        select p.item_type_key, max(p.item_type_label) as item_type_label,
               coalesce(sum(p.qty) filter (where p.batch_id is null), 0)::int as pending_qty,
               coalesce(sum(p.qty) filter (where b.status in ('SENT', 'ACKNOWLEDGED')), 0)::int
                 as sent_qty,
               coalesce(sum(p.qty) filter (where b.status = 'RECEIVED'), 0)::int as received_qty
          from public.mercury_ledger_pieces p
          left join public.mercury_batches b on b.id = p.batch_id
         group by p.item_type_key
         order by max(p.item_type_label)
        """,
    )


def grams_by_type(session: Session) -> dict[str, tuple[Decimal, Decimal]]:
    rows = _rows(
        session,
        """select item_type_key, coalesce(sum(grams_extracted), 0) as ext,
                  coalesce(sum(grams_received), 0) as rec
             from public.mercury_batches group by item_type_key""",
    )
    return {r["item_type_key"]: (Decimal(r["ext"]), Decimal(r["rec"])) for r in rows}


_BATCH = """
    select b.id, b.batch_no, b.item_type_key, b.item_type_label, b.qty, b.status,
           b.sent_at, ps.full_name as sent_by_name, b.acknowledged_at,
           pa.full_name as acknowledged_by_name, b.grams_extracted, b.received_at,
           pr.full_name as received_by_name, b.grams_received, b.remarks
      from public.mercury_batches b
      left join public.profiles ps on ps.id = b.sent_by
      left join public.profiles pa on pa.id = b.acknowledged_by
      left join public.profiles pr on pr.id = b.received_by
"""


def batches(session: Session) -> list[dict[str, Any]]:
    return _rows(session, _BATCH + " order by b.sent_at desc, b.batch_no desc")


def lock_batch(session: Session, batch_id: UUID) -> dict[str, Any] | None:
    session.execute(
        text("select id from public.mercury_batches where id = :id for update"), {"id": batch_id}
    )
    rows = _rows(session, _BATCH + " where b.id = :id", {"id": batch_id})
    return rows[0] if rows else None


def lock_pending(session: Session, item_type_key: str) -> list[dict[str, Any]]:
    return _rows(
        session,
        """
        select id, qty, lot_id, item_type_label, category_id, subcategory_id
          from public.mercury_ledger_pieces
         where item_type_key = :k and batch_id is null
         order by booked_at, id
           for update
        """,
        {"k": item_type_key},
    )


def batch_pieces(session: Session, batch_id: UUID) -> list[dict[str, Any]]:
    return _rows(
        session,
        "select id, qty, lot_id from public.mercury_ledger_pieces where batch_id = :b order by id",
        {"b": batch_id},
    )


def next_batch_no(session: Session) -> str:
    return str(
        session.execute(text("select rms_private.next_number('MERCURY_BATCH')")).scalar_one()
    )


def insert_batch(
    session: Session,
    *,
    batch_no: str,
    item_type_key: str,
    category_id: UUID | None,
    subcategory_id: UUID | None,
    item_type_label: str,
    qty: int,
    remarks: str | None,
) -> UUID:
    return UUID(
        str(
            session.execute(
                text(
                    """insert into public.mercury_batches
                         (batch_no, item_type_key, category_id, subcategory_id, item_type_label,
                          qty, remarks)
                       values (:no, :k, :c, :s, :l, :q, :r) returning id"""
                ),
                {
                    "no": batch_no,
                    "k": item_type_key,
                    "c": category_id,
                    "s": subcategory_id,
                    "l": item_type_label,
                    "q": qty,
                    "r": remarks,
                },
            ).scalar_one()
        )
    )


def assign_pieces(session: Session, batch_id: UUID, piece_ids: list[UUID]) -> None:
    session.execute(
        text(
            "update public.mercury_ledger_pieces set batch_id = :b"
            " where id = any(cast(:ids as uuid[]))"
        ),
        {"b": batch_id, "ids": [str(i) for i in piece_ids]},
    )


def acknowledge(session: Session, batch_id: UUID, grams: Decimal, remarks: str | None) -> None:
    session.execute(
        text(
            """update public.mercury_batches
                  set status = 'ACKNOWLEDGED', grams_extracted = :g,
                      remarks = coalesce(:r, remarks)
                where id = :id"""
        ),
        {"id": batch_id, "g": grams, "r": remarks},
    )


def receive(session: Session, batch_id: UUID, grams: Decimal, remarks: str | None) -> None:
    session.execute(
        text(
            """update public.mercury_batches
                  set status = 'RECEIVED', grams_received = :g,
                      remarks = coalesce(:r, remarks)
                where id = :id"""
        ),
        {"id": batch_id, "g": grams, "r": remarks},
    )
