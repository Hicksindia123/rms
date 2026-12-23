"""Verdict rules admin (DEC-95): automatic Allowed / Not Allowed per scope and condition."""

from __future__ import annotations

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field, model_validator

ScopeType = Literal["CATEGORY", "SUBCATEGORY", "PRODUCT"]
Verdict = Literal["ALLOWED", "NOT_ALLOWED", "RI_DECIDES"]


class VerdictRuleOut(BaseModel):
    id: UUID
    scope_type: ScopeType
    category_id: UUID | None = None
    subcategory_id: UUID | None = None
    product_id: UUID | None = None
    # Display names of the scope (category > sub-category > product).
    category_name: str | None = None
    subcategory_name: str | None = None
    product_code: str | None = None
    product_name: str | None = None
    condition_field_id: UUID
    condition_code: str
    condition_label: str
    condition_is_active: bool
    verdict: Verdict
    # DEC-96: fixed final action of the Analysis for the Allowed pieces, fixed department / reason
    # the store routes the pieces to (None = the store chooses).
    fixed_action_code: str | None = None
    fixed_action_label: str | None = None
    route_department_code: str | None = None
    route_department_label: str | None = None
    route_sub_reason_code: str | None = None
    route_sub_reason_label: str | None = None
    is_active: bool
    note: str | None = None
    source_ref: str | None = None
    # Goods-slip verdict lines this rule decided (history).
    usage_count: int
    updated_at: datetime


class ConditionOption(BaseModel):
    id: UUID
    code: str
    label: str
    is_active: bool


class SubcategoryOption(BaseModel):
    id: UUID
    code: str
    name: str


class CategoryOption(BaseModel):
    id: UUID
    code: str
    name: str
    subcategories: list[SubcategoryOption]


class VerdictLabels(BaseModel):
    """Labels from the setting store_analysis.verdicts (rule e)."""

    allowed: str
    not_allowed: str


class ActionOption(BaseModel):
    """An Allowed final action (setting store_analysis.verdicts -> allowed.actions)."""

    code: str
    label: str


class ReasonOption(BaseModel):
    code: str
    label: str


class DepartmentOption(BaseModel):
    code: str
    label: str
    reasons: list[ReasonOption]


class VerdictRulesOut(BaseModel):
    rules: list[VerdictRuleOut]
    conditions: list[ConditionOption]
    categories: list[CategoryOption]
    labels: VerdictLabels
    actions: list[ActionOption]
    departments: list[DepartmentOption]


class ProductOption(BaseModel):
    id: UUID
    code: str
    name: str
    category_name: str | None = None
    subcategory_name: str | None = None


class VerdictRuleCreate(BaseModel):
    scope_type: ScopeType
    category_id: UUID | None = None
    subcategory_id: UUID | None = None
    product_id: UUID | None = None
    condition_field_id: UUID
    verdict: Verdict
    fixed_action_code: str | None = Field(default=None, max_length=60)
    route_department_code: str | None = Field(default=None, max_length=60)
    route_sub_reason_code: str | None = Field(default=None, max_length=60)
    note: str | None = Field(default=None, max_length=500)
    reason: str | None = Field(default=None, max_length=500)

    @model_validator(mode="after")
    def _scope(self) -> VerdictRuleCreate:
        given = {
            "CATEGORY": self.category_id,
            "SUBCATEGORY": self.subcategory_id,
            "PRODUCT": self.product_id,
        }
        if given[self.scope_type] is None or any(
            v is not None for k, v in given.items() if k != self.scope_type
        ):
            raise ValueError(f"a {self.scope_type} rule names exactly its {self.scope_type} id")
        return self


class VerdictRuleUpdate(BaseModel):
    """Verdict, fixed action / routing, active and note; never the scope or the condition (add a
    new rule instead). Send null to clear a fixed action / routing."""

    verdict: Verdict | None = None
    fixed_action_code: str | None = Field(default=None, max_length=60)
    route_department_code: str | None = Field(default=None, max_length=60)
    route_sub_reason_code: str | None = Field(default=None, max_length=60)
    is_active: bool | None = None
    note: str | None = Field(default=None, max_length=500)
    reason: str | None = Field(default=None, max_length=500)
