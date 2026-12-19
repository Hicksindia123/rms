"""Department reasons admin (DEC-92): department_sub_reasons per department."""

from __future__ import annotations

from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, Field


class DepartmentReasonOut(BaseModel):
    id: UUID
    department_code: str
    code: str
    label: str
    sort_order: int
    is_active: bool
    # Set by the release (Production / Mercury Extraction): books the pieces to the mercury
    # ledger instead of issuing them. Read-only here.
    books_mercury_ledger: bool
    # Routing lines that named this reason (their own snapshot keeps the label they used).
    usage_count: int
    updated_at: datetime


class DepartmentOut(BaseModel):
    code: str
    label: str
    is_active: bool
    # False: only reasons exist for this code (the department is not in the item field library).
    in_library: bool
    # Departments that can take reasons (work departments; not "no work" or wastage).
    accepts_reasons: bool
    # Setting department.receiving_roles: the role that acknowledges and reports the work.
    handshake_role_code: str | None = None
    handshake_role_name: str | None = None
    reasons: list[DepartmentReasonOut]


class DepartmentReasonCreate(BaseModel):
    department_code: str = Field(pattern=r"^[A-Z][A-Z0-9_]*$", max_length=60)
    label: str = Field(min_length=1, max_length=80)
    # Immutable once created (rule e). Optional: derived from the label when omitted.
    code: str | None = Field(default=None, pattern=r"^[A-Z][A-Z0-9_]*$", max_length=60)
    sort_order: int | None = Field(default=None, ge=0, le=100000)
    reason: str | None = Field(default=None, max_length=500)


class DepartmentReasonUpdate(BaseModel):
    """Label, order and active; never the code or the department."""

    label: str | None = Field(default=None, min_length=1, max_length=80)
    sort_order: int | None = Field(default=None, ge=0, le=100000)
    is_active: bool | None = None
    reason: str | None = Field(default=None, max_length=500)
