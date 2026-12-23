"""DEC-93 Party Invoice Finder HTTP API: invoice_finder.view / create / edit. No SQL here (rule g).
Every endpoint needs a signed-in user with the permission (no public invoice API)."""

from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response
from fastapi.responses import JSONResponse

from app.core.db import UowDep
from app.core.idempotency import IdempotencyKeyDep
from app.core.permissions import require
from app.core.security import CurrentUser
from app.modules.invoice_finder.calc_sheet_service import CalcSheetService
from app.modules.invoice_finder.schemas import (
    CalcSheetCreate,
    CalcSheetListOut,
    CalcSheetOut,
    CreditNoteCreate,
    CreditNoteListOut,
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


def get_sheet_service(uow: UowDep) -> CalcSheetService:
    return CalcSheetService(uow)


SheetServiceDep = Annotated[CalcSheetService, Depends(get_sheet_service)]
# DEC-97: generating a sheet and issuing its CN = invoice_finder.edit (Accounts); the Admin
# Panel's credit-note list = config.view.
SheetUser = Annotated[CurrentUser, Depends(require("invoice_finder", "edit"))]
AdminViewUser = Annotated[CurrentUser, Depends(require("config", "view"))]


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


# ------------------------------------------------------------------ DEC-97 calculation sheets


@router.get("/calc-sheets", response_model=CalcSheetListOut)
def party_calc_sheets(
    user: ViewUser,
    service: SheetServiceDep,
    party_key: Annotated[str, Query(min_length=1, max_length=300)],
) -> CalcSheetListOut:
    """The party's calculation sheets (newest first, without lines) with their credit notes."""
    return service.party_sheets(user, party_key)


@router.post("/calc-sheets", response_model=CalcSheetOut, status_code=201)
def create_calc_sheet(
    payload: CalcSheetCreate, user: SheetUser, idem: IdempotencyKeyDep, service: SheetServiceDep
) -> JSONResponse:
    """Generate a calculation sheet from ticked invoice lines + CN qty; the server recomputes
    every amount (`Idempotency-Key` required)."""
    return service.create(user, payload, idem).to_response()


@router.get("/calc-sheets/{sheet_id}", response_model=CalcSheetOut)
def get_calc_sheet(sheet_id: UUID, user: ViewUser, service: SheetServiceDep) -> CalcSheetOut:
    return service.get(user, sheet_id)


@router.get("/calc-sheets/{sheet_id}/pdf", response_class=Response)
def calc_sheet_pdf(sheet_id: UUID, user: ViewUser, service: SheetServiceDep) -> Response:
    """The calculation sheet as PDF (print template INVOICE_CALC_SHEET)."""
    body, name = service.pdf(user, sheet_id)
    return Response(
        content=body,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{name}"'},
    )


@router.post("/calc-sheets/{sheet_id}/credit-note", response_model=CalcSheetOut, status_code=201)
def issue_credit_note(
    sheet_id: UUID,
    payload: CreditNoteCreate,
    user: SheetUser,
    idem: IdempotencyKeyDep,
    service: SheetServiceDep,
) -> JSONResponse:
    """Issue the sheet's credit note: CN No., CN Date, value (another value than the sheet's
    taxable total needs a reason). One per sheet (`Idempotency-Key` required)."""
    return service.issue_credit_note(user, sheet_id, payload, idem).to_response()


@router.get("/credit-notes", response_model=CreditNoteListOut)
def list_credit_notes(
    user: AdminViewUser,
    service: SheetServiceDep,
    modified_only: bool = False,
    limit: Annotated[int, Query(ge=1, le=500)] = 200,
) -> CreditNoteListOut:
    """Admin Panel: credit notes issued from calculation sheets, newest first; value changes by
    Accounts flagged (sheet value, CN value, difference, reason, who, when)."""
    return service.credit_notes(user, modified_only, limit)
