"""DEC-92 P4 mercury ledger: Pydantic I/O."""

from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


class _Out(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class ItemTypeOut(_Out):
    """One mercury-bearing item type (sub-category, else category) in the ledger."""

    item_type_key: str
    item_type_label: str
    pending_qty: int
    sent_qty: int
    received_qty: int
    grams_extracted: Decimal
    grams_received: Decimal
    can_send: bool = False


class BatchOut(_Out):
    id: UUID
    batch_no: str
    item_type_key: str
    item_type_label: str
    qty: int
    status: str
    sent_by_name: str | None = None
    sent_at: datetime
    acknowledged_by_name: str | None = None
    acknowledged_at: datetime | None = None
    grams_extracted: Decimal | None = None
    received_by_name: str | None = None
    received_at: datetime | None = None
    grams_received: Decimal | None = None
    remarks: str | None = None
    can_acknowledge: bool = False
    can_receive: bool = False


class LedgerOut(_Out):
    threshold: int
    item_types: list[ItemTypeOut]
    batches: list[BatchOut]
    pending_qty: int
    sent_qty: int
    received_qty: int
    grams_extracted: Decimal
    grams_received: Decimal


class SendBatchIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    item_type_key: str = Field(min_length=3, max_length=64)
    remarks: str | None = Field(default=None, max_length=500)


class AcknowledgeBatchIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    grams_extracted: Decimal = Field(gt=0, max_digits=12, decimal_places=3)
    remarks: str | None = Field(default=None, max_length=500)


class ReceiveBatchIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    grams_received: Decimal = Field(ge=0, max_digits=12, decimal_places=3)
    remarks: str | None = Field(default=None, max_length=500)
