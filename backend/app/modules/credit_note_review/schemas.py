"""DTOs of the CN Review Sheet of the offline goods slips (DEC-104). Money and rates are strings."""

from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator


class GpStatus(BaseModel):
    """The GP dataset the prices come from, and the automatic refresh."""

    imported_at: datetime | None = None
    lines: int = 0
    last_bill_date: date | None = None
    auto_enabled: bool = False
    interval_minutes: int | None = None
    checked_at: datetime | None = None
    outcome: str | None = None
    message: str | None = None


class ReviewRow(BaseModel):
    gs_id: UUID
    gs_no: str
    gs_status: str
    gs_date: date
    party_name: str | None
    slip_no: str
    version_no: int
    approved_at: datetime
    cn_qty: int
    # The two statuses are independent (DEC-104).
    cn_status: str  # PENDING | ISSUED
    cn_no: str | None
    cn_date: date | None
    cn_value: Decimal | None
    issued_by_name: str | None
    issued_at: datetime | None
    challan_status: str  # NOT_REQUIRED | PENDING | ISSUED
    challan_no: str | None


class ReviewList(BaseModel):
    can_issue: bool
    gp: GpStatus
    rows: list[ReviewRow]


class RateCandidate(BaseModel):
    line_key: str
    bill_no: str
    bill_date: date
    product_name: str
    quantity: Decimal
    rate: Decimal
    discount_pct: Decimal
    net_rate: Decimal
    gst_pct: Decimal | None


class ReviewLine(BaseModel):
    gs_item_id: UUID
    line_no: int
    product_id: UUID | None
    product_code: str | None
    product_name: str
    qty: int
    rate_source: str | None
    rate_reason: str | None
    bill_no: str | None
    bill_date: date | None
    gp_party_name: str | None
    gp_product_name: str | None
    rate: Decimal | None
    discount_pct: Decimal | None
    net_rate: Decimal | None
    gst_pct: Decimal | None
    gst_basis: str | None
    purchased_qty: Decimal | None = None
    taxable_value: Decimal | None
    cgst_amount: Decimal | None
    sgst_amount: Decimal | None
    igst_amount: Decimal | None
    total_value: Decimal | None
    problem: str | None = None
    warnings: list[str]
    candidates: list[RateCandidate] = Field(default_factory=list)


class ReviewTotals(BaseModel):
    qty: int
    taxable_value: Decimal
    cgst_amount: Decimal
    sgst_amount: Decimal
    igst_amount: Decimal
    total_value: Decimal


class ReviewSheet(ReviewRow):
    slip_id: UUID
    party_id: UUID | None
    party_code: str | None
    state_code: str | None
    is_inter_state: bool
    gp_party_names: list[str]
    lines: list[ReviewLine]
    # None while an item has a problem: a partial total is never shown as the CN value.
    totals: ReviewTotals | None
    can_issue: bool
    can_map: bool
    blockers: list[str]
    gp: GpStatus


class RateChoiceIn(BaseModel):
    """Either one of the listed GP invoices, or a rate read from the original invoice."""

    model_config = ConfigDict(extra="forbid")
    line_key: str | None = Field(default=None, max_length=60)
    manual_rate: Decimal | None = Field(default=None, gt=0, max_digits=14, decimal_places=4)
    manual_gst_pct: Decimal | None = Field(default=None, ge=0, le=100, decimal_places=2)
    reason: str = Field(min_length=5, max_length=500)

    @model_validator(mode="after")
    def _one(self) -> RateChoiceIn:
        manual = self.manual_rate is not None and self.manual_gst_pct is not None
        partial = (self.manual_rate is None) != (self.manual_gst_pct is None)
        if partial or manual == (self.line_key is not None):
            raise ValueError("choose one invoice, or enter both the rate and the GST %")
        return self


class IssueCnIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    slip_id: UUID
    cn_no: str = Field(min_length=1, max_length=60)
    cn_date: date
    # The total on the sheet the user confirmed: another value now = refused, reload.
    expected_total: Decimal = Field(gt=0, max_digits=14, decimal_places=2)


class PartyMapIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    party_id: UUID
    party_key: str = Field(min_length=1, max_length=300)


class ProductMapIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    product_id: UUID
    product_key: str = Field(min_length=1, max_length=300)


class GpName(BaseModel):
    key: str
    name: str
    last_bill_date: date
    # The RMS record this GP name is confirmed for (None = free).
    mapped_to: str | None = None


class GpNames(BaseModel):
    names: list[GpName]
    truncated: bool
