"""Verdict rules admin API (DEC-95). View: `config:view`. Changes: `config:configure`.
No SQL here (rule g)."""

from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query, status
from fastapi.responses import JSONResponse

from app.core.db import UowDep
from app.core.idempotency import IdempotencyKeyDep
from app.core.permissions import require
from app.core.security import CurrentUser
from app.modules.config.verdict_rules.schemas import (
    ProductOption,
    VerdictRuleCreate,
    VerdictRuleOut,
    VerdictRulesOut,
    VerdictRuleUpdate,
)
from app.modules.config.verdict_rules.service import VerdictRuleService

router = APIRouter(prefix="/config/verdict-rules", tags=["config-verdict-rules"])


def get_service(uow: UowDep) -> VerdictRuleService:
    return VerdictRuleService(uow)


ServiceDep = Annotated[VerdictRuleService, Depends(get_service)]
ViewUser = Annotated[CurrentUser, Depends(require("config", "view"))]
ConfigureUser = Annotated[CurrentUser, Depends(require("config", "configure"))]


@router.get("", response_model=VerdictRulesOut)
def overview(user: ViewUser, service: ServiceDep) -> VerdictRulesOut:
    """Every rule (active or not) with its scope names and usage, plus the conditions, categories
    and verdict labels the screen offers."""
    return service.overview(user)


@router.get("/products", response_model=list[ProductOption])
def products(
    user: ViewUser,
    service: ServiceDep,
    q: Annotated[str, Query(max_length=100)] = "",
    limit: Annotated[int, Query(ge=1, le=50)] = 20,
) -> list[ProductOption]:
    """Active products for a product-scope rule (name or code contains q)."""
    return service.products(user, q, limit)


@router.post(
    "",
    response_model=VerdictRuleOut,
    status_code=status.HTTP_201_CREATED,
    responses={409: {"description": "A rule for this scope + condition exists, or idempotency"}},
)
def create_rule(
    payload: VerdictRuleCreate,
    user: ConfigureUser,
    idem: IdempotencyKeyDep,
    service: ServiceDep,
) -> JSONResponse:
    """Add a rule (`Idempotency-Key` required). Scope and condition never change afterwards."""
    return service.create(user, payload, idem).to_response()


@router.patch("/{rule_id}", response_model=VerdictRuleOut)
def update_rule(
    rule_id: UUID, payload: VerdictRuleUpdate, user: ConfigureUser, service: ServiceDep
) -> VerdictRuleOut:
    """Verdict, active flag and note."""
    return service.update(user, rule_id, payload)
