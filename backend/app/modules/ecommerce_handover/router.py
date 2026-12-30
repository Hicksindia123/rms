"""HTTP routes of the E-Commerce goods handover (DEC-109). No SQL here (rule g).

Reading needs ecommerce_handover.view. Each step has its own permission, checked here and again by
the DB (rms_private.ecom_handover_may): Executive ecommerce_handover.create, Technician
ecommerce_goods_check.create, RI ecommerce_ri.create (a user of the RI store), Store
ecommerce_goods_store.create, Accounts ecommerce_accounts.edit.
"""

from __future__ import annotations

from datetime import date
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response, status
from fastapi.responses import JSONResponse

from app.core.db import UowDep
from app.core.idempotency import IdempotencyKeyDep
from app.core.permissions import require
from app.core.security import CurrentUser
from app.modules.ecommerce_handover.schemas import (
    AdjustIn,
    CountsIn,
    DayDetailOut,
    DayListOut,
    HandoverDocument,
    SplitsIn,
)
from app.modules.ecommerce_handover.service import EcommerceHandoverService

router = APIRouter(prefix="/ecommerce-handovers", tags=["ecommerce-handovers"])

Viewer = Annotated[CurrentUser, Depends(require("ecommerce_handover", "view"))]
Executive = Annotated[CurrentUser, Depends(require("ecommerce_handover", "create"))]
Technician = Annotated[CurrentUser, Depends(require("ecommerce_goods_check", "create"))]
RiUser = Annotated[CurrentUser, Depends(require("ecommerce_ri", "create"))]
StoreUser = Annotated[CurrentUser, Depends(require("ecommerce_goods_store", "create"))]
AccountsUser = Annotated[CurrentUser, Depends(require("ecommerce_accounts", "edit"))]


@router.get("", response_model=DayListOut)
def days(
    user: Viewer,
    uow: UowDep,
    date_from: Annotated[date | None, Query()] = None,
    date_to: Annotated[date | None, Query()] = None,
    open_only: Annotated[bool, Query()] = True,
) -> DayListOut:
    """Every date with E-Commerce goods and where they stand (newest first)."""
    return EcommerceHandoverService(uow).days(
        user, date_from=date_from, date_to=date_to, open_only=open_only
    )


@router.get("/{day}", response_model=DayDetailOut)
def detail(day: date, user: Viewer, uow: UowDep) -> DayDetailOut:
    """The items of one date in aggregate, its steps and its slips."""
    return EcommerceHandoverService(uow).detail(user, day)


@router.get("/{day}/pdf", response_class=Response)
def pdf(
    day: date, user: Viewer, uow: UowDep, document: Annotated[HandoverDocument, Query()]
) -> Response:
    name, content = EcommerceHandoverService(uow).pdf(user, day, document)
    return Response(
        content,
        media_type="application/pdf",
        headers={"Content-Disposition": f'inline; filename="{name}"'},
    )


@router.post("/{day}/issue", status_code=status.HTTP_201_CREATED, response_model=DayDetailOut)
def issue(day: date, user: Executive, uow: UowDep, idem: IdempotencyKeyDep) -> JSONResponse:
    """Issue all goods of the date to the Technician. `Idempotency-Key` required."""
    return EcommerceHandoverService(uow).issue(user, day, idem).to_response()


@router.post("/{day}/receive", response_model=DayDetailOut)
def receive(
    day: date, payload: CountsIn, user: Technician, uow: UowDep, idem: IdempotencyKeyDep
) -> JSONResponse:
    """The Technician received the goods (qty per item). `Idempotency-Key` required."""
    return EcommerceHandoverService(uow).receive(user, day, payload, idem).to_response()


@router.post("/{day}/categorise", response_model=DayDetailOut)
def categorise(
    day: date, payload: SplitsIn, user: Technician, uow: UowDep, idem: IdempotencyKeyDep
) -> JSONResponse:
    """Good / Damaged / Vendor for every item. `Idempotency-Key` required."""
    return EcommerceHandoverService(uow).categorise(user, day, payload, idem).to_response()


@router.post("/{day}/issue-to-store", response_model=DayDetailOut)
def issue_to_store(day: date, user: RiUser, uow: UowDep, idem: IdempotencyKeyDep) -> JSONResponse:
    """Intermediate Store RI issues the good pieces to the store. `Idempotency-Key` required."""
    return EcommerceHandoverService(uow).issue_to_store(user, day, idem).to_response()


@router.post("/{day}/store-receive", response_model=DayDetailOut)
def store_receive(
    day: date, payload: CountsIn, user: StoreUser, uow: UowDep, idem: IdempotencyKeyDep
) -> JSONResponse:
    """The store counted the goods in (qty per item). `Idempotency-Key` required."""
    return EcommerceHandoverService(uow).store_receive(user, day, payload, idem).to_response()


@router.post("/{day}/adjust", response_model=DayDetailOut)
def adjust(
    day: date, payload: AdjustIn, user: AccountsUser, uow: UowDep, idem: IdempotencyKeyDep
) -> JSONResponse:
    """Accounts compared the date with its Credit Notes. `Idempotency-Key` required."""
    return EcommerceHandoverService(uow).adjust(user, day, payload, idem).to_response()
