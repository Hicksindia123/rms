"""Received-back heads admin (DEC-82): department_outcome_heads + their category / sub-category
scope (department_outcome_head_categories, DEC-77 / DEC-81)."""

from __future__ import annotations

from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


class ScopeCategoryOut(BaseModel):
    id: UUID
    code: str
    name: str
    is_active: bool


class ScopeSubcategoryOut(ScopeCategoryOut):
    category_id: UUID
    category_name: str


class OutcomeHeadAdminOut(BaseModel):
    id: UUID
    code: str
    label: str
    description: str | None
    is_wastage: bool
    returns_to_routing: bool
    forces_not_allowed: bool
    requires_weight: bool
    # DEC-85: ready sellable pieces the Intermediate Store may issue to the Main Store.
    can_issue_to_store: bool = False
    sort_order: int
    is_active: bool
    destination_location_code: str | None
    receipt_count: int
    categories: list[ScopeCategoryOut]
    subcategories: list[ScopeSubcategoryOut]
    updated_at: datetime


class HeadTreeSubcategory(BaseModel):
    id: UUID
    code: str
    name: str
    is_active: bool
    # Active heads this sub-category is received with (its own, else its category's / shared).
    active_head_count: int


class HeadTreeCategory(HeadTreeSubcategory):
    subcategories: list[HeadTreeSubcategory]


class HeadFlags(BaseModel):
    model_config = ConfigDict(extra="forbid")

    is_wastage: bool | None = None
    returns_to_routing: bool | None = None
    forces_not_allowed: bool | None = None
    requires_weight: bool | None = None
    can_issue_to_store: bool | None = None


class OutcomeHeadCreate(HeadFlags):
    label: str = Field(min_length=1, max_length=120)
    # Immutable once created (G-18). Optional: derived from the label when omitted.
    code: str | None = Field(default=None, pattern=r"^[A-Z][A-Z0-9_]*$", max_length=60)
    description: str | None = Field(default=None, max_length=500)
    sort_order: int | None = Field(default=None, ge=0, le=100000)
    # Empty = a shared head (used by categories that have no heads of their own).
    category_ids: list[UUID] = Field(default_factory=list, max_length=500)
    subcategory_ids: list[UUID] = Field(default_factory=list, max_length=2000)
    reason: str | None = Field(default=None, max_length=500)


class OutcomeHeadUpdate(HeadFlags):
    """Everything but the code (G-18). The scope lists, when sent, replace the current scope."""

    label: str | None = Field(default=None, min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=500)
    sort_order: int | None = Field(default=None, ge=0, le=100000)
    is_active: bool | None = None
    category_ids: list[UUID] | None = Field(default=None, max_length=500)
    subcategory_ids: list[UUID] | None = Field(default=None, max_length=2000)
    reason: str | None = Field(default=None, max_length=500)
