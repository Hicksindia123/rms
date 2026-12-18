"""DEC-92 P5 offline ledgers: Pydantic output."""

from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from uuid import UUID

from pydantic import BaseModel, ConfigDict


class _Out(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class ItemTypeSummaryOut(_Out):
    """Per item type (sub-category, else category) at this moment."""

    item_type_key: str
    item_type_label: str
    received_qty: int
    fresh_qty: int
    repaired_qty: int
    not_repaired_qty: int
    wastage_qty: int
    mercury_pending_qty: int
    mercury_sent_qty: int
    mercury_received_qty: int
    mercury_grams_extracted: Decimal
    mercury_grams_received: Decimal


class LedgerSummaryOut(_Out):
    item_types: list[ItemTypeSummaryOut]


class NotRepairedLineOut(_Out):
    receipt_line_id: UUID
    gs_id: UUID
    gs_no: str
    line_no: int
    product_name: str
    item_type_label: str
    store_name: str | None = None
    quantity: int
    outcome_label: str
    received_at: datetime


class WastageLineOut(_Out):
    source: str
    source_id: UUID
    gs_id: UUID
    gs_no: str
    line_no: int
    product_name: str
    item_type_label: str
    quantity: int
    reason: str
    at: datetime
