"""HTTP routes of the CN Review Sheet (DEC-104). Permissions: ac_entry.view / ac_entry.edit
(Accounts issues; Management and Super Admin see it). No SQL here (rule g)."""

from __future__ import annotations

from datetime import date
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from fastapi.responses import JSONResponse

from app.core.db import UowDep
from app.core.idempotency import IdempotencyKeyDep
from app.core.permissions import EffectivePermissionsDep, require, require_any
from app.core.security import CurrentUser
from app.modules.credit_note_review.schemas import (
    GpNames,
    IssueCnIn,
    PartyMapIn,
    ProductMapIn,
    RateChoiceIn,
    ReviewList,
    ReviewSheet,
)
from app.modules.credit_note_review.service import CreditNoteReviewService
from app.shared.storage import StorageService, get_storage

router = APIRouter(prefix="/cn-review", tags=["cn-review"])

# Party rates are shown to who issues Credit Notes and to who oversees them, not to every role
# that can read Accounts Entry (Dispatch, for example).
ViewUser = Annotated[
    CurrentUser, Depends(require_any(("ac_entry", "edit"), ("cn_overview", "view")))
]
EditUser = Annotated[CurrentUser, Depends(require("ac_entry", "edit"))]
StorageDep = Annotated[StorageService, Depends(get_storage)]


@router.get("", response_model=ReviewList)
def list_reviews(
    user: ViewUser,
    perms: EffectivePermissionsDep,
    uow: UowDep,
    state: Literal["PENDING", "ISSUED", "ALL"] = Query(default="PENDING"),
    q: Annotated[str | None, Query(max_length=100)] = None,
    date_from: Annotated[date | None, Query()] = None,
    date_to: Annotated[date | None, Query()] = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 200,
) -> ReviewList:
    """Goods slips with a quantity approved for a Credit Note (oldest pending first)."""
    return CreditNoteReviewService(uow).reviews(
        user, perms, state=state, q=q, date_from=date_from, date_to=date_to, limit=limit
    )


@router.get("/gp-names/{kind}", response_model=GpNames)
def gp_names(
    kind: Literal["party", "product"],
    user: EditUser,
    uow: UowDep,
    q: Annotated[str, Query(min_length=2, max_length=100)],
) -> GpNames:
    """Names of the GP sheet holding every word of the search."""
    return CreditNoteReviewService(uow).names(user, kind, q)


@router.post("/gp-names/party", response_model=GpNames)
def map_party(
    payload: PartyMapIn, user: EditUser, uow: UowDep, idem: IdempotencyKeyDep
) -> JSONResponse:
    """Confirm a GP client name as this RMS party. `Idempotency-Key` required."""
    return CreditNoteReviewService(uow).map_party(user, payload, idem).to_response()


@router.post("/gp-names/product", response_model=GpNames)
def map_product(
    payload: ProductMapIn, user: EditUser, uow: UowDep, idem: IdempotencyKeyDep
) -> JSONResponse:
    """Confirm a GP product name as this RMS product. `Idempotency-Key` required."""
    return CreditNoteReviewService(uow).map_product(user, payload, idem).to_response()


@router.get("/{gs_id}", response_model=ReviewSheet)
def get_sheet(
    gs_id: UUID, user: ViewUser, perms: EffectivePermissionsDep, uow: UowDep
) -> ReviewSheet:
    """The CN Review Sheet of one goods slip (the stored snapshot once the CN is issued)."""
    return CreditNoteReviewService(uow).sheet(user, perms, gs_id)


@router.put("/{gs_id}/items/{gs_item_id}/rate", response_model=ReviewSheet)
def choose_rate(
    gs_id: UUID,
    gs_item_id: UUID,
    payload: RateChoiceIn,
    user: EditUser,
    perms: EffectivePermissionsDep,
    uow: UowDep,
    idem: IdempotencyKeyDep,
) -> JSONResponse:
    """Choose the invoice, or enter the rate + GST % of the original invoice, with a reason."""
    return (
        CreditNoteReviewService(uow)
        .choose_rate(user, perms, gs_id, gs_item_id, payload, idem)
        .to_response()
    )


@router.delete("/{gs_id}/items/{gs_item_id}/rate", response_model=ReviewSheet)
def clear_rate(
    gs_id: UUID,
    gs_item_id: UUID,
    user: EditUser,
    perms: EffectivePermissionsDep,
    uow: UowDep,
    idem: IdempotencyKeyDep,
) -> JSONResponse:
    """Back to the automatic rate."""
    return (
        CreditNoteReviewService(uow)
        .choose_rate(user, perms, gs_id, gs_item_id, None, idem)
        .to_response()
    )


@router.post("/{gs_id}/issue", status_code=201, response_model=ReviewSheet)
def issue(
    gs_id: UUID,
    payload: IssueCnIn,
    user: EditUser,
    perms: EffectivePermissionsDep,
    uow: UowDep,
    idem: IdempotencyKeyDep,
    storage: StorageDep,
) -> JSONResponse:
    """Issue the goods slip's one Credit Note and freeze its calculation. Never touches the
    Challan. `Idempotency-Key` required (G-16)."""
    return (
        CreditNoteReviewService(uow).issue(user, perms, gs_id, payload, idem, storage).to_response()
    )
