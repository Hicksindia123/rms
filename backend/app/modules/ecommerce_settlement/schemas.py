"""Schemas of the E-Commerce refund credit notes (DEC-102): one per refunded order."""

from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from uuid import UUID

from pydantic import BaseModel


# --- refund credit notes --------------------------------------------------------------------------
class RefundCnOut(BaseModel):
    cn_no: str
    cn_date: date
    cn_value: Decimal
    remarks: str | None
    created_at: datetime
    created_by_name: str | None


class RefundRowOut(BaseModel):
    return_id: UUID
    return_no: str
    platform_code: str
    platform_label: str
    order_id: str
    status: str
    status_label: str
    entry_date: date
    products: str
    refund_qty: int
    # DEC-104: how the refund stands against the imported marketplace reports.
    match_status: str
    resolved_at: datetime
    credit_note: RefundCnOut | None


class RefundListOut(BaseModel):
    business_today: date
    can_issue: bool
    rows: list[RefundRowOut]


# --- read model for the return detail -----------------------------------------------------------
class ReturnSettlementOut(BaseModel):
    """DEC-102: the refund qty of the order and its credit note."""

    refund_qty: int
    credit_note: RefundCnOut | None
