"""HTTP routes for the E-Commerce settlement (DEC-102). No SQL here (rule g).

Permissions (checked here and again by the DB triggers):
* ecommerce_accounts.view / .edit:      refunded orders / issue the credit note (one per order)
"""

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
from app.modules.ecommerce_settlement.schemas import (
    RefundListOut,
)
from app.modules.ecommerce_settlement.service import EcommerceSettlementService
from app.modules.marketplace.router import SizedBody
from app.modules.marketplace.schemas import (
    CnListIn,
    CnListOut,
    IssueRefundCnIn,
    ListingChoiceIn,
    ListingMapIn,
    ListingsOut,
    MatchChoiceIn,
    PreparationOut,
    SheetPreviewOut,
    SheetSaveIn,
)

router = APIRouter(prefix="/ecommerce-settlement", tags=["ecommerce-settlement"])

AccountsViewUser = Annotated[CurrentUser, Depends(require("ecommerce_accounts", "view"))]
PreparationUser = Annotated[
    CurrentUser, Depends(require_any(("ecommerce_accounts", "edit"), ("cn_overview", "view")))
]
AccountsUser = Annotated[CurrentUser, Depends(require("ecommerce_accounts", "edit"))]


# --- refund credit notes (DEC-102, DEC-104) -------------------------------------------------------
@router.get("/refunds", response_model=RefundListOut)
def refunds(
    user: AccountsViewUser,
    uow: UowDep,
    perms: EffectivePermissionsDep,
    state: Literal["PENDING", "ISSUED", "ALL"] = Query(default="PENDING"),
    platform: Annotated[str | None, Query(max_length=40)] = None,
    q: Annotated[str | None, Query(max_length=60)] = None,
    date_from: Annotated[date | None, Query()] = None,
    date_to: Annotated[date | None, Query()] = None,
) -> RefundListOut:
    """Orders with a refund, how they match the marketplace reports, and their credit note."""
    return EcommerceSettlementService(uow).refunds(
        user,
        state=state,
        platform=platform,
        q=q,
        date_from=date_from,
        date_to=date_to,
        can_issue=perms.allows("ecommerce_accounts", "edit"),
    )


@router.get("/cn-list", response_model=CnListOut)
def cn_list(
    user: AccountsUser, uow: UowDep, entry_date: Annotated[date | None, Query()] = None
) -> CnListOut:
    """DEC-115: the orders of one date that wait for a credit note, with their amounts."""
    return EcommerceSettlementService(uow).cn_list(user, entry_date)


@router.post("/cn-list", response_model=CnListOut)
def issue_cn_list(
    payload: CnListIn, user: AccountsUser, uow: UowDep, idem: IdempotencyKeyDep
) -> JSONResponse:
    """Issue the credit notes of the list, all or none. `Idempotency-Key` required (G-16)."""
    return EcommerceSettlementService(uow).issue_cn_list(user, payload, idem).to_response()


@router.get("/refunds/{return_id}", response_model=PreparationOut)
def preparation(
    return_id: UUID, user: PreparationUser, uow: UowDep, perms: EffectivePermissionsDep
) -> PreparationOut:
    """CN Preparation Sheet: the order, the marketplace records and the calculated value."""
    return EcommerceSettlementService(uow).preparation(
        user, return_id, can_issue=perms.allows("ecommerce_accounts", "edit")
    )


@router.put("/refunds/{return_id}/items/{item_id}/match", response_model=PreparationOut)
def choose_match(
    return_id: UUID,
    item_id: UUID,
    payload: MatchChoiceIn,
    user: AccountsUser,
    uow: UowDep,
    idem: IdempotencyKeyDep,
) -> JSONResponse:
    """Manual verification of one item, with a reason. `Idempotency-Key` required."""
    return (
        EcommerceSettlementService(uow)
        .choose_match(user, return_id, item_id, payload, idem)
        .to_response()
    )


@router.delete("/refunds/{return_id}/items/{item_id}/match", response_model=PreparationOut)
def clear_match(
    return_id: UUID, item_id: UUID, user: AccountsUser, uow: UowDep, idem: IdempotencyKeyDep
) -> JSONResponse:
    """Back to the automatic match."""
    return (
        EcommerceSettlementService(uow)
        .choose_match(user, return_id, item_id, None, idem)
        .to_response()
    )


@router.put("/refunds/{return_id}/rows/{transaction_id}/listing", response_model=PreparationOut)
def confirm_listing(
    return_id: UUID,
    transaction_id: UUID,
    payload: ListingMapIn,
    user: AccountsUser,
    uow: UowDep,
    idem: IdempotencyKeyDep,
) -> JSONResponse:
    """Confirm which product (and pieces per unit) the listing of a marketplace record is; every
    later order of that listing then matches by itself. `Idempotency-Key` required."""
    return (
        EcommerceSettlementService(uow)
        .confirm_listing(user, return_id, transaction_id, payload, idem)
        .to_response()
    )


# --- match products (DEC-106) ---------------------------------------------------------------------
@router.get("/listings", response_model=ListingsOut)
def listings(user: AccountsViewUser, uow: UowDep, perms: EffectivePermissionsDep) -> ListingsOut:
    """Every marketplace listing of the imported reports and its RMS product."""
    return EcommerceSettlementService(uow).listings(
        user, can_edit=perms.allows("ecommerce_accounts", "edit")
    )


@router.post("/listings/auto-match", response_model=ListingsOut)
def match_listings(user: AccountsUser, uow: UowDep, idem: IdempotencyKeyDep) -> JSONResponse:
    """Match every open listing with clear evidence; the others stay open for a person. An existing
    match never changes. `Idempotency-Key` required."""
    return EcommerceSettlementService(uow).match_listings(user, idem).to_response()


@router.put("/listings", response_model=ListingsOut)
def choose_listing(
    payload: ListingChoiceIn, user: AccountsUser, uow: UowDep, idem: IdempotencyKeyDep
) -> JSONResponse:
    """A person matches one listing, or corrects its match. `Idempotency-Key` required."""
    return EcommerceSettlementService(uow).choose_listing(user, payload, idem).to_response()


@router.post("/listings/sheet", response_model=SheetPreviewOut)
def preview_sheet(content: SizedBody, user: AccountsUser, uow: UowDep) -> SheetPreviewOut:
    """Read a mapping sheet (CSV, raw request body) and show what it would match. Saves nothing."""
    return EcommerceSettlementService(uow).preview_sheet(user, content)


@router.post("/listings/sheet/save", response_model=ListingsOut)
def save_sheet(
    payload: SheetSaveIn, user: AccountsUser, uow: UowDep, idem: IdempotencyKeyDep
) -> JSONResponse:
    """Save the confirmed rows of a mapping sheet. An existing match never changes.
    `Idempotency-Key` required."""
    return EcommerceSettlementService(uow).save_sheet(user, payload, idem).to_response()


@router.post("/refunds/{return_id}/credit-note", response_model=PreparationOut)
def issue_refund_cn(
    return_id: UUID,
    payload: IssueRefundCnIn,
    user: AccountsUser,
    uow: UowDep,
    idem: IdempotencyKeyDep,
) -> JSONResponse:
    """The one credit note of the refunded order, its value taken from the preparation sheet.
    `Idempotency-Key` required (G-16)."""
    return (
        EcommerceSettlementService(uow)
        .issue_refund_cn(user, return_id, payload, idem)
        .to_response()
    )
