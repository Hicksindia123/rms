"""Received-back heads admin API (DEC-82). View: `config:view`. Changes: `config:configure`."""

from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, status
from fastapi.responses import JSONResponse

from app.core.db import UowDep
from app.core.idempotency import IdempotencyKeyDep
from app.core.permissions import require
from app.core.security import CurrentUser
from app.modules.config.outcome_heads.schemas import (
    HeadTreeCategory,
    OutcomeHeadAdminOut,
    OutcomeHeadCreate,
    OutcomeHeadUpdate,
)
from app.modules.config.outcome_heads.service import OutcomeHeadService

router = APIRouter(prefix="/config/outcome-heads", tags=["config-outcome-heads"])


def get_service(uow: UowDep) -> OutcomeHeadService:
    return OutcomeHeadService(uow)


ServiceDep = Annotated[OutcomeHeadService, Depends(get_service)]
ViewUser = Annotated[CurrentUser, Depends(require("config", "view"))]
ConfigureUser = Annotated[CurrentUser, Depends(require("config", "configure"))]


@router.get("", response_model=list[OutcomeHeadAdminOut])
def list_heads(user: ViewUser, service: ServiceDep) -> list[OutcomeHeadAdminOut]:
    """Every head (active or not) with its scope and how many receipt lines used it."""
    return service.list_heads(user)


@router.get("/tree", response_model=list[HeadTreeCategory])
def scope_tree(user: ViewUser, service: ServiceDep) -> list[HeadTreeCategory]:
    """Categories / sub-categories with the number of active heads each is received with."""
    return service.scope_tree(user)


@router.post(
    "",
    response_model=OutcomeHeadAdminOut,
    status_code=status.HTTP_201_CREATED,
    responses={409: {"description": "Duplicate code or idempotency conflict"}},
)
def create_head(
    payload: OutcomeHeadCreate, user: ConfigureUser, idem: IdempotencyKeyDep, service: ServiceDep
) -> JSONResponse:
    """Add a head (`Idempotency-Key` required). The code is immutable (G-18)."""
    return service.create_head(user, payload, idem).to_response()


@router.patch("/{head_id}", response_model=OutcomeHeadAdminOut)
def update_head(
    head_id: UUID, payload: OutcomeHeadUpdate, user: ConfigureUser, service: ServiceDep
) -> OutcomeHeadAdminOut:
    """Label, description, flags, sort order, active and scope; never the code."""
    return service.update_head(user, head_id, payload)
