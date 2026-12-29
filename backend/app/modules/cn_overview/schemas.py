"""DTOs of the Credit Note and Challan overview (DEC-104)."""

from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from uuid import UUID

from pydantic import BaseModel


class OverviewRow(BaseModel):
    channel: str  # OFFLINE | ECOMMERCE
    ref_id: UUID  # goods slip / E-Commerce return
    ref_no: str
    ref_date: date
    platform_code: str | None
    platform_label: str | None
    party_or_order: str | None
    # Two independent statuses.
    cn_status: str  # NOT_REQUIRED | PENDING | ISSUED
    match_status: str | None  # E-Commerce only: the refund against the marketplace reports
    cn_no: str | None
    cn_date: date | None
    cn_value: Decimal | None
    cn_by_name: str | None
    cn_at: datetime | None
    challan_status: str  # NOT_REQUIRED | PENDING | ISSUED
    challan_no: str | None
    challan_date: date | None
    challan_by_name: str | None
    challan_at: datetime | None


class OverviewCounts(BaseModel):
    """Of every row that fits the filters, not only the listed ones."""

    rows: int
    offline_cn_pending: int
    offline_cn_issued: int
    offline_cn_value: Decimal
    ecom_cn_pending: int
    ecom_cn_issued: int
    ecom_cn_value: Decimal
    challan_pending: int
    challan_issued: int


class OverviewOut(BaseModel):
    counts: OverviewCounts
    rows: list[OverviewRow]
    truncated: bool
