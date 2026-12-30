"""DTOs of the marketplace import and the refund CN preparation (DEC-104)."""

from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator


# --- import ------------------------------------------------------------------------------------
class ImportBatchOut(BaseModel):
    id: UUID
    marketplace: str
    report_kind: str
    file_name: str
    rows_total: int
    rows_new: int
    rows_duplicate: int
    rows_updated: int
    rows_locked: int
    rows_failed: int
    first_event: date | None
    last_event: date | None
    uploaded_at: datetime
    uploaded_by_name: str | None


class ImportHistoryOut(BaseModel):
    can_import: bool
    max_file_mb: int
    batches: list[ImportBatchOut]


class ImportIssueOut(BaseModel):
    source_row: int
    kind: str  # FAILED | LOCKED | UPDATED
    order_id: str | None
    reason: str


class ImportIssuesOut(BaseModel):
    batch: ImportBatchOut
    issues: list[ImportIssueOut]
    truncated: bool


class ReturnMatchOut(BaseModel):
    """A refunded return and how it stands against the imported reports (no amounts)."""

    return_id: UUID
    return_no: str
    platform_code: str
    platform_label: str
    order_id: str
    entry_date: date
    products: str
    refund_qty: int
    match_status: str
    cn_no: str | None


class ReturnMatchesOut(BaseModel):
    rows: list[ReturnMatchOut]


# --- preparation sheet -------------------------------------------------------------------------
class Amounts(BaseModel):
    taxable_value: Decimal
    cgst_amount: Decimal
    sgst_amount: Decimal
    igst_amount: Decimal
    total_value: Decimal


class SourceRowOut(Amounts):
    """One marketplace row of the order, as reported."""

    id: UUID
    event_type: str
    event_date: date
    order_date: date | None
    listing_id: str
    sku: str
    product_title: str
    qty: int
    payment_type: str | None = None  # DEC-108: PREPAID / POSTPAID / PART_PAID
    # The confirmed RMS product of the listing (None = not confirmed yet).
    product_id: UUID | None
    product_text: str | None
    pieces: int | None
    used: int
    taken_back: bool  # a later "return cancellation" withdrew this refund
    invoice_no: str | None
    invoice_date: date | None
    marketplace_cn_no: str | None
    marketplace_cn_date: date | None
    ship_state: str | None
    gross_amount: Decimal
    seller_discount: Decimal
    platform_discount: Decimal
    shipping_amount: Decimal
    gst_pct: Decimal
    flags: list[str]


class CnLineOut(Amounts):
    """How one part of the credit value is made up."""

    item_id: UUID
    basis: str  # REFUND_ROW | SALE_ROW | MANUAL | FREE_ITEM
    pieces: int
    gst_pct: Decimal
    reason: str | None
    transaction_id: UUID | None
    row_pieces: int | None


class PrepItemOut(BaseModel):
    item_id: UUID
    line_no: int
    product_id: UUID | None
    product_text: str
    returned_qty: int
    refund_qty: int
    resolution_label: str | None = None  # the portal answer: Refund / General Return (DEC-115)
    match_status: str
    lines: list[CnLineOut]


class IssuedCnOut(BaseModel):
    cn_no: str
    cn_date: date
    cn_value: Decimal
    remarks: str | None
    created_at: datetime
    created_by_name: str | None


class PreparationOut(BaseModel):
    return_id: UUID
    return_no: str
    entry_date: date
    platform_code: str
    platform_label: str
    order_id: str
    status: str
    status_label: str
    resolved_at: datetime
    resolution_note: str | None
    items: list[PrepItemOut]
    rows: list[SourceRowOut]
    totals: Amounts | None
    warnings: list[str]
    blockers: list[str]
    credit_note: IssuedCnOut | None
    can_edit: bool
    can_issue: bool
    business_today: date


class MatchChoiceIn(BaseModel):
    """Manual verification: the marketplace rows to credit, or a value from the platform portal."""

    model_config = ConfigDict(extra="forbid")
    transaction_ids: list[UUID] | None = Field(default=None, min_length=1, max_length=50)
    manual_taxable: Decimal | None = Field(default=None, gt=0, max_digits=14, decimal_places=2)
    manual_gst_pct: Decimal | None = Field(default=None, ge=0, le=100, decimal_places=2)
    is_inter_state: bool | None = None
    reason: str = Field(min_length=5, max_length=500)

    @model_validator(mode="after")
    def _one(self) -> MatchChoiceIn:
        manual = (self.manual_taxable, self.manual_gst_pct, self.is_inter_state)
        given = [v is not None for v in manual]
        if any(given) != all(given) or all(given) == (self.transaction_ids is not None):
            raise ValueError(
                "choose marketplace records, or enter the taxable value, GST % and state type"
            )
        return self


class ListingMapIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    product_id: UUID
    pieces_per_unit: int = Field(default=1, ge=1, le=1000)


class ListingRowOut(BaseModel):
    """A marketplace listing and its RMS product (DEC-106). No amounts."""

    marketplace: str
    listing_id: str
    sku: str
    product_title: str
    units_sold: int
    product_id: UUID | None
    product_text: str | None
    pieces_per_unit: int | None
    matched_by_system: bool
    # Why the system matched it, or why it did not.
    match_reason: str | None
    system_can_match: bool
    suggested_id: UUID | None
    suggested_text: str | None


class ProductChoiceOut(BaseModel):
    id: UUID
    text: str


class ListingsOut(BaseModel):
    rows: list[ListingRowOut]
    products: list[ProductChoiceOut]
    matched_now: int | None = None  # set by the Match Products command
    can_edit: bool


class ListingChoiceIn(ListingMapIn):
    marketplace: Literal["AMAZON", "FLIPKART"]
    listing_id: str = Field(min_length=1, max_length=200)
    sku: str = Field(max_length=300)


class SheetListingOut(BaseModel):
    marketplace: str
    listing_id: str
    sku: str
    product_title: str
    sheet_name: str  # the product as written in the sheet


class SheetMatchOut(SheetListingOut):
    product_id: UUID
    product_text: str
    pieces_per_unit: int
    # RMS itself would suggest another product: look twice.
    other_suggestion: str | None


class SheetDifferenceOut(SheetListingOut):
    product_text: str  # what the sheet says
    current_text: str  # the match RMS keeps


class SheetProblemOut(SheetListingOut):
    reason: str


class SheetPreviewOut(BaseModel):
    """What a mapping sheet would do. Nothing is saved yet (DEC-107)."""

    rows_read: int
    new: list[SheetMatchOut]
    different: list[SheetDifferenceOut]
    problems: list[SheetProblemOut]
    already_matched: int
    not_imported: list[str]


class SheetChoiceIn(ListingChoiceIn):
    sheet_name: str = Field(max_length=300)


class SheetSaveIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    rows: list[SheetChoiceIn] = Field(min_length=1, max_length=2000)


class CnListRowOut(BaseModel):
    """DEC-115: one order of the credit note list, calculated like its preparation sheet."""

    return_id: UUID
    return_no: str
    platform_label: str
    order_id: str
    products: str
    answers: list[str]
    payment_type: str | None  # for information, it decides nothing
    marketplace_docs: list[str]  # the marketplace's own number of the return
    total: Decimal | None  # None = not ready, see blockers
    warnings: list[str]
    blockers: list[str]


class CnListDateOut(BaseModel):
    entry_date: date
    orders: int


class CnListOut(BaseModel):
    business_today: date
    dates: list[CnListDateOut]  # dates with orders that wait for their credit note
    entry_date: date | None
    rows: list[CnListRowOut]


class CnListLineIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    return_id: UUID
    cn_no: str = Field(min_length=1, max_length=60)
    expected_total: Decimal = Field(gt=0, max_digits=14, decimal_places=2)


class CnListIn(BaseModel):
    """All credit notes of the list are issued, or none."""

    model_config = ConfigDict(extra="forbid")
    entry_date: date
    cn_date: date
    lines: list[CnListLineIn] = Field(min_length=1, max_length=300)


class IssueRefundCnIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    cn_no: str = Field(min_length=1, max_length=60)
    cn_date: date
    expected_total: Decimal = Field(gt=0, max_digits=14, decimal_places=2)
    remarks: str | None = Field(default=None, max_length=500)
