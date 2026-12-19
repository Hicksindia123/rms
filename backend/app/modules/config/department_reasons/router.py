"""Department reasons admin API (DEC-92). View: `config:view`. Changes: `config:configure`.
No SQL here (rule g)."""

from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, status
from fastapi.responses import JSONResponse

from app.core.db import UowDep
from app.core.idempotency import IdempotencyKeyDep
from app.core.permissions import require
from app.core.security import CurrentUser
from app.modules.config.department_reasons.schemas import (
    DepartmentOut,
    DepartmentReasonCreate,
    DepartmentReasonOut,
    DepartmentReasonUpdate,
)
from app.modules.config.department_reasons.service import DepartmentReasonService

router = APIRouter(prefix="/config/department-reasons", tags=["config-department-reasons"])


def get_service(uow: UowDep) -> DepartmentReasonService:
    return DepartmentReasonService(uow)


ServiceDep = Annotated[DepartmentReasonService, Depends(get_service)]
ViewUser = Annotated[CurrentUser, Depends(require("config", "view"))]
ConfigureUser = Annotated[CurrentUser, Depends(require("config", "configure"))]


@router.get("", response_model=list[DepartmentOut])
def list_departments(user: ViewUser, service: ServiceDep) -> list[DepartmentOut]:
    """Departments with their reasons (active or not), handshake role and usage counts."""
    return service.list_departments(user)


@router.post(
    "",
    response_model=DepartmentReasonOut,
    status_code=status.HTTP_201_CREATED,
    responses={409: {"description": "Duplicate code or idempotency conflict"}},
)
def create_reason(
    payload: DepartmentReasonCreate,
    user: ConfigureUser,
    idem: IdempotencyKeyDep,
    service: ServiceDep,
) -> JSONResponse:
    """Add a reason to a work department (`Idempotency-Key` required). The code is immutable."""
    return service.create_reason(user, payload, idem).to_response()


@router.patch("/{reason_id}", response_model=DepartmentReasonOut)
def update_reason(
    reason_id: UUID, payload: DepartmentReasonUpdate, user: ConfigureUser, service: ServiceDep
) -> DepartmentReasonOut:
    """Label, order and active; never the code or the department."""
    return service.update_reason(user, reason_id, payload)
