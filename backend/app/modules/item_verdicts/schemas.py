"""DEC-92 item verdicts: Pydantic I/O."""

from __future__ import annotations

from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


class _Out(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class VerdictLabelsOut(_Out):
    """Labels from the setting store_analysis.verdicts (rule e: configuration, not code)."""

    allowed: str
    not_allowed: str


class VerdictLineOut(_Out):
    gs_item_id: UUID
    line_no: int
    product_id: UUID
    product_code: str | None = None
    product_name: str
    store_code: str | None = None
    store_name: str | None = None
    condition_field_id: UUID | None = None
    condition_code: str | None = None
    condition_label: str | None = None
    qty: int
    # None = not decided yet (or stale after a Management edit of the split).
    allowed_qty: int | None = None
    not_allowed_qty: int | None = None


class GsVerdictOut(_Out):
    gs_id: UUID
    gs_no: str
    status: str
    party_name: str | None = None
    verdict_required: bool
    finalised: bool
    finalised_at: datetime | None = None
    finalised_by_name: str | None = None
    can_edit: bool
    labels: VerdictLabelsOut
    lines: list[VerdictLineOut]
    total_qty: int
    allowed_qty: int
    not_allowed_qty: int


class VerdictLineIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    gs_item_id: UUID
    condition_field_id: UUID | None = None
    not_allowed_qty: int = Field(ge=0)


class FinaliseIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    lines: list[VerdictLineIn] = Field(min_length=1, max_length=2000)
