"""DEC-92 P4 mercury ledger HTTP API: HTTP, auth, permissions and Pydantic I/O only.

GET  /mercury-ledger                               mercury_ledger.view
POST /mercury-ledger/batches                       mercury_ledger.create (RI)        Idempotency-Key
POST /mercury-ledger/batches/{id}/acknowledge      mercury_ledger.approve (Production)
POST /mercury-ledger/batches/{id}/receive          mercury_ledger.create (RI)        Idempotency-Key
"""

from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse

from app.core.db import UowDep
from app.core.idempotency import IdempotencyKeyDep
from app.core.permissions import EffectivePermissionsDep, require
from app.core.security import CurrentUser
from app.modules.mercury_ledger.schemas import (
    AcknowledgeBatchIn,
    LedgerOut,
    ReceiveBatchIn,
    SendBatchIn,
)
from app.modules.mercury_ledger.service import MercuryLedgerService

router = APIRouter(prefix="/mercury-ledger", tags=["mercury-ledger"])


def get_service(uow: UowDep) -> MercuryLedgerService:
    return MercuryLedgerService(uow)


ServiceDep = Annotated[MercuryLedgerService, Depends(get_service)]
ViewUser = Annotated[CurrentUser, Depends(require("mercury_ledger", "view"))]
SendUser = Annotated[CurrentUser, Depends(require("mercury_ledger", "create"))]
AckUser = Annotated[CurrentUser, Depends(require("mercury_ledger", "approve"))]


@router.get("", response_model=LedgerOut)
def get_ledger(user: ViewUser, perms: EffectivePermissionsDep, service: ServiceDep) -> LedgerOut:
    """Pending / sent / received pieces per item type, the batches and the grams (DEC-92)."""
    return service.ledger(user, perms)


@router.post("/batches", response_model=LedgerOut, status_code=201)
def send_batch(
    payload: SendBatchIn,
    user: SendUser,
    perms: EffectivePermissionsDep,
    idem: IdempotencyKeyDep,
    service: ServiceDep,
) -> JSONResponse:
    """RI sends every pending piece of ONE item type (at least the threshold) (DEC-92)."""
    return service.send(user, perms, payload, idem).to_response()


@router.post("/batches/{batch_id}/acknowledge", response_model=LedgerOut)
def acknowledge_batch(
    batch_id: UUID,
    payload: AcknowledgeBatchIn,
    user: AckUser,
    perms: EffectivePermissionsDep,
    idem: IdempotencyKeyDep,
    service: ServiceDep,
) -> JSONResponse:
    """Production acknowledges a batch with the grams of mercury extracted (DEC-92)."""
    return service.acknowledge(user, perms, batch_id, payload, idem).to_response()


@router.post("/batches/{batch_id}/receive", response_model=LedgerOut)
def receive_batch(
    batch_id: UUID,
    payload: ReceiveBatchIn,
    user: SendUser,
    perms: EffectivePermissionsDep,
    idem: IdempotencyKeyDep,
    service: ServiceDep,
) -> JSONResponse:
    """RI confirms the grams of mercury received; the extracted pieces are disposed (DEC-92)."""
    return service.receive(user, perms, batch_id, payload, idem).to_response()
