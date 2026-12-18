"""DEC-92 item verdicts HTTP API: HTTP, auth, permissions and Pydantic I/O only.

GET  /gs/{gs_id}/verdicts           item_verdicts.view (RI, Management, Super Admin) + GS visibility
POST /gs/{gs_id}/verdicts/finalise  item_verdicts.create (RI, Super Admin); Idempotency-Key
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
from app.modules.item_verdicts.schemas import FinaliseIn, GsVerdictOut
from app.modules.item_verdicts.service import ItemVerdictService

router = APIRouter(prefix="/gs", tags=["item-verdicts"])


def get_service(uow: UowDep) -> ItemVerdictService:
    return ItemVerdictService(uow)


ServiceDep = Annotated[ItemVerdictService, Depends(get_service)]
ViewUser = Annotated[CurrentUser, Depends(require("item_verdicts", "view"))]
CreateUser = Annotated[CurrentUser, Depends(require("item_verdicts", "create"))]


@router.get("/{gs_id}/verdicts", response_model=GsVerdictOut)
def get_verdicts(
    gs_id: UUID, user: ViewUser, perms: EffectivePermissionsDep, service: ServiceDep
) -> GsVerdictOut:
    """RI's Allowed / Not Allowed per item line and condition split (DEC-92)."""
    return service.get(user, perms, gs_id)


@router.post("/{gs_id}/verdicts/finalise", response_model=GsVerdictOut)
def finalise_verdicts(
    gs_id: UUID,
    payload: FinaliseIn,
    user: CreateUser,
    perms: EffectivePermissionsDep,
    idem: IdempotencyKeyDep,
    service: ServiceDep,
) -> JSONResponse:
    """Decide every line and finalise in one transaction: opens the transfer slips (DEC-92)."""
    return service.finalise(user, perms, gs_id, payload, idem).to_response()
