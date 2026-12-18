"""DEC-92 P5 offline ledgers HTTP API (read-only): offline_ledgers.view."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends

from app.core.db import UowDep
from app.core.permissions import require
from app.core.security import CurrentUser
from app.modules.offline_ledgers.schemas import LedgerSummaryOut, NotRepairedLineOut, WastageLineOut
from app.modules.offline_ledgers.service import OfflineLedgersService

router = APIRouter(prefix="/offline-ledgers", tags=["offline-ledgers"])


def get_service(uow: UowDep) -> OfflineLedgersService:
    return OfflineLedgersService(uow)


ServiceDep = Annotated[OfflineLedgersService, Depends(get_service)]
ViewUser = Annotated[CurrentUser, Depends(require("offline_ledgers", "view"))]


@router.get("/summary", response_model=LedgerSummaryOut)
def get_summary(user: ViewUser, service: ServiceDep) -> LedgerSummaryOut:
    """Per item type: received, fresh, repaired, not repaired, wastage, mercury (DEC-92)."""
    return service.summary(user)


@router.get("/not-repaired", response_model=list[NotRepairedLineOut])
def get_not_repaired(user: ViewUser, service: ServiceDep) -> list[NotRepairedLineOut]:
    """Pieces received back Not Repaired, held for dismantling (DEC-92)."""
    return service.not_repaired(user)


@router.get("/wastage", response_model=list[WastageLineOut])
def get_wastage(user: ViewUser, service: ServiceDep) -> list[WastageLineOut]:
    """Pieces destroyed: wastage heads at receipt + no-work routing to wastage (DEC-92)."""
    return service.wastage(user)
