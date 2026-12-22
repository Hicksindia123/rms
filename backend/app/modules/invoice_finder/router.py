"""DEC-93 Party Invoice Finder HTTP API: invoice_finder.view / create / edit. No SQL here (rule g).
Every endpoint needs a signed-in user with the permission (no public invoice API)."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Query
from fastapi.responses import JSONResponse

from app.core.db import UowDep
from app.core.idempotency import IdempotencyKeyDep
from app.core.permissions import require
from app.core.security import CurrentUser
from app.modules.invoice_finder.schemas import (
    CsvImportIn,
    GstRatesIn,
    GstRatesOut,
    ImportResultOut,
    PartyInvoicesOut,
    PartySearchOut,
    StatusOut,
)
from app.modules.invoice_finder.service import SEARCH_LIMIT_MAX, InvoiceFinderService

router = APIRouter(prefix="/invoice-finder", tags=["invoice-finder"])


def get_service(uow: UowDep) -> InvoiceFinderService:
    return InvoiceFinderService(uow)


ServiceDep = Annotated[InvoiceFinderService, Depends(get_service)]
ViewUser = Annotated[CurrentUser, Depends(require("invoice_finder", "view"))]
ImportUser = Annotated[CurrentUser, Depends(require("invoice_finder", "create"))]
GstEditUser = Annotated[CurrentUser, Depends(require("invoice_finder", "edit"))]


@router.get("/status", response_model=StatusOut)
def get_status(user: ViewUser, service: ServiceDep) -> StatusOut:
    """The loaded invoice dataset (when, from where, counts, flagged issues)."""
    return service.status(user)


@router.get("/parties", response_model=PartySearchOut)
def search_parties(
    user: ViewUser,
    service: ServiceDep,
    q: Annotated[str, Query(max_length=100, description="Part of the party name")] = "",
    limit: Annotated[int | None, Query(ge=1, le=SEARCH_LIMIT_MAX)] = None,
) -> PartySearchOut:
    """Party suggestions: every word typed must occur in the name (case / spacing ignored)."""
    return service.search_parties(user, q, limit)


@router.get("/party-invoices", response_model=PartyInvoicesOut)
def party_invoices(
    user: ViewUser,
    service: ServiceDep,
    party_key: Annotated[str, Query(min_length=1, max_length=300)],
) -> PartyInvoicesOut:
    """Every invoice of the party with its product lines, newest invoice first."""
    return service.party_invoices(user, party_key)


@router.post("/refresh", response_model=ImportResultOut, status_code=201)
def refresh_from_sheet(
    user: ImportUser, idem: IdempotencyKeyDep, service: ServiceDep
) -> JSONResponse:
    """Re-read the configured Google Sheet worksheet and replace the dataset (one transaction,
    `Idempotency-Key` required). 200 + unchanged when the sheet has not changed."""
    return service.refresh_from_sheet(user, idem).to_response()


@router.post("/import", response_model=ImportResultOut, status_code=201)
def import_csv(
    payload: CsvImportIn, user: ImportUser, idem: IdempotencyKeyDep, service: ServiceDep
) -> JSONResponse:
    """Replace the dataset from an uploaded CSV export of the same worksheet."""
    return service.import_csv(user, idem, payload.file_name, payload.csv_text).to_response()


@router.get("/gst-rates", response_model=GstRatesOut)
def gst_rates(user: ViewUser, service: ServiceDep) -> GstRatesOut:
    """Every product per GST period: the GST % learned from the Bill Amounts and the one entered
    by Accounts (which wins)."""
    return service.gst_rates(user)


@router.put("/gst-rates", response_model=GstRatesOut)
def save_gst_rates(
    payload: GstRatesIn, user: GstEditUser, idem: IdempotencyKeyDep, service: ServiceDep
) -> JSONResponse:
    """Set (or with an empty value remove) the GST % of products per GST period, in one
    transaction (`Idempotency-Key` required)."""
    return service.save_gst_rates(user, idem, payload.rates).to_response()
