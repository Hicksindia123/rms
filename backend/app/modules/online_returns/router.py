"""HTTP routes of the online returns goods flow (DEC-121). No SQL here (rule g).

Every step has its own permission, checked here and again by the DB (rms_private.ecom_flow_may).
Every command needs an `Idempotency-Key`; printing records each print and moves nothing.
"""

from __future__ import annotations

from collections.abc import Sequence
from datetime import UTC, date, datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response, status
from fastapi.responses import JSONResponse, StreamingResponse

from app.core.db import UowDep
from app.core.idempotency import IdempotencyKeyDep
from app.core.permissions import require
from app.core.security import CurrentUser
from app.modules.online_returns import schemas as s
from app.modules.online_returns.service import OnlineReturnsService
from app.modules.reports.exporters import ExportMeta, xlsx_stream
from app.modules.reports.registry import Col

router = APIRouter(prefix="/online-returns", tags=["online-returns"])

Viewer = Annotated[CurrentUser, Depends(require("ecommerce_handover", "view"))]
GateUser = Annotated[CurrentUser, Depends(require("ecommerce_quality", "edit"))]
Executive = Annotated[CurrentUser, Depends(require("ecommerce_handover", "create"))]
Packaging = Annotated[CurrentUser, Depends(require("ecommerce_packaging", "create"))]
StoreUser = Annotated[CurrentUser, Depends(require("ecommerce_goods_store", "create"))]
RiViewer = Annotated[CurrentUser, Depends(require("ecommerce_ri", "view"))]
RiUser = Annotated[CurrentUser, Depends(require("ecommerce_ri", "create"))]
Corrector = Annotated[CurrentUser, Depends(require("ecommerce_entry_correct", "edit"))]
RuleEditor = Annotated[CurrentUser, Depends(require("ecommerce_vendor_rules", "edit"))]
ReconViewer = Annotated[CurrentUser, Depends(require("ecommerce_reconciliation", "view"))]
Accounts = Annotated[CurrentUser, Depends(require("ecommerce_accounts", "edit"))]
Reverser = Annotated[CurrentUser, Depends(require("ecommerce_adjustments", "approve"))]
DateQ = Annotated[date | None, Query()]


# --- dates  ---
@router.get("/days", response_model=s.DaysOut)
def days(
    user: Viewer,
    uow: UowDep,
    date_from: DateQ = None,
    date_to: DateQ = None,
    open_only: Annotated[bool, Query()] = True,
) -> s.DaysOut:
    """Every date with online returns, where it stands and what waits for whom."""
    return OnlineReturnsService(uow).days(
        user, date_from=date_from, date_to=date_to, open_only=open_only
    )


@router.get("/days/{day}", response_model=s.DayDetailOut)
def day_detail(day: date, user: Viewer, uow: UowDep) -> s.DayDetailOut:
    return OnlineReturnsService(uow).detail(user, day)


@router.post("/days/{day}/qualities", response_model=s.DayDetailOut)
def record_qualities(
    day: date, payload: s.QualitiesIn, user: GateUser, uow: UowDep, idem: IdempotencyKeyDep
) -> JSONResponse:
    """Quality of returns already entered; changing a recorded one needs a reason."""
    return OnlineReturnsService(uow).record_qualities(user, day, payload, idem).to_response()


@router.post(
    "/days/{day}/slips", status_code=status.HTTP_201_CREATED, response_model=s.DayDetailOut
)
def make_slips(
    day: date, payload: s.SlipsIn, user: Executive, uow: UowDep, idem: IdempotencyKeyDep
) -> JSONResponse:
    """Carton slips for every classified piece of the date. Closes the date for gate entries."""
    return OnlineReturnsService(uow).make_slips(user, day, payload, idem).to_response()


@router.post("/days/{day}/slips/void", response_model=s.DayDetailOut)
def void_slips(
    day: date, payload: s.ReasonIn, user: Executive, uow: UowDep, idem: IdempotencyKeyDep
) -> JSONResponse:
    return OnlineReturnsService(uow).void_slips(user, day, payload, idem).to_response()


@router.post("/days/{day}/slips/print", response_class=Response)
def print_slips(day: date, payload: s.SlipPrintIn, user: Executive, uow: UowDep) -> Response:
    """Thermal PDF, one slip per category (DEC-122). Each call is recorded as a print."""
    name, content = OnlineReturnsService(uow).print_slips(user, day, payload)
    return Response(
        content,
        media_type="application/pdf",
        headers={"Content-Disposition": f'inline; filename="{name}"'},
    )


@router.post("/days/{day}/handover", response_model=s.DayDetailOut)
def handover(
    day: date, payload: s.SlipIdsIn, user: Executive, uow: UowDep, idem: IdempotencyKeyDep
) -> JSONResponse:
    """HANDOVER GOODS of the chosen cartons: Good to Packaging, all others to RI."""
    return OnlineReturnsService(uow).handover(user, day, payload, idem).to_response()


# --- Packaging and Main Store  ---
@router.post("/days/{day}/packaging/receive", response_model=s.DayDetailOut)
def packaging_receive(
    day: date, payload: s.CountsIn, user: Packaging, uow: UowDep, idem: IdempotencyKeyDep
) -> JSONResponse:
    return OnlineReturnsService(uow).packaging_receive(user, day, payload, idem).to_response()


@router.post("/days/{day}/packaging/outcome", response_model=s.DayDetailOut)
def packaging_outcome(
    day: date, payload: s.OutcomesIn, user: Packaging, uow: UowDep, idem: IdempotencyKeyDep
) -> JSONResponse:
    """Packaged and Packaging Not Available; together the received quantity."""
    return OnlineReturnsService(uow).packaging_outcome(user, day, payload, idem).to_response()


@router.post("/days/{day}/packaging/pending-packed", response_model=s.DayDetailOut)
def pna_packed(
    day: date, payload: s.PiecesIn, user: Packaging, uow: UowDep, idem: IdempotencyKeyDep
) -> JSONResponse:
    return OnlineReturnsService(uow).pna_packed(user, day, payload, idem).to_response()


@router.post("/days/{day}/packaging/to-store", response_model=s.DayDetailOut)
def store_transfer(
    day: date, payload: s.PiecesIn, user: Packaging, uow: UowDep, idem: IdempotencyKeyDep
) -> JSONResponse:
    return OnlineReturnsService(uow).store_transfer(user, day, payload, idem).to_response()


@router.get("/store-transfers/{transfer_id}/handover-sheet.pdf", response_class=Response)
def store_handover_sheet(transfer_id: UUID, user: Viewer, uow: UowDep) -> Response:
    """A4 sheet of one issue to the Main Store, to print and sign (DEC-125)."""
    name, content = OnlineReturnsService(uow).store_handover_sheet(user, transfer_id)
    return Response(
        content,
        media_type="application/pdf",
        headers={"Content-Disposition": f'inline; filename="{name}"'},
    )


@router.post("/store-transfers/{transfer_id}/receive", response_model=s.DayDetailOut)
def store_receive(
    transfer_id: UUID, payload: s.CountsIn, user: StoreUser, uow: UowDep, idem: IdempotencyKeyDep
) -> JSONResponse:
    return OnlineReturnsService(uow).store_receive(user, transfer_id, payload, idem).to_response()


@router.post("/store-transfer-lines/{line_id}/resolve", response_model=s.DayDetailOut)
def resolve_shortage(
    line_id: UUID, payload: s.ResolveIn, user: Viewer, uow: UowDep, idem: IdempotencyKeyDep
) -> JSONResponse:
    """The Main Store user or an Admin (checked in the service) settles missing pieces."""
    return OnlineReturnsService(uow).resolve_shortage(user, line_id, payload, idem).to_response()


# --- Intermediate Store RI  ---
@router.post("/days/{day}/ri/receive", response_model=s.DayDetailOut)
def ri_receive(
    day: date, payload: s.CountsIn, user: RiUser, uow: UowDep, idem: IdempotencyKeyDep
) -> JSONResponse:
    return OnlineReturnsService(uow).ri_receive(user, day, payload, idem).to_response()


@router.post("/corrections", response_model=s.DayDetailOut)
def correct(
    payload: s.CorrectionIn, user: Corrector, uow: UowDep, idem: IdempotencyKeyDep
) -> JSONResponse:
    """Admin: change the quality of pieces already handed over; needs a reason."""
    return OnlineReturnsService(uow).correct(user, payload, idem).to_response()


@router.get("/ledger", response_model=s.LedgerOut)
def ledger(
    user: RiViewer,
    uow: UowDep,
    date_from: DateQ = None,
    date_to: DateQ = None,
    quality: Annotated[s.RiQuality | None, Query()] = None,
    q: Annotated[str | None, Query(max_length=100)] = None,
    open_only: Annotated[bool, Query()] = False,
    vendor_only: Annotated[bool, Query()] = False,
) -> s.LedgerOut:
    return OnlineReturnsService(uow).ledger(
        user,
        date_from=date_from,
        date_to=date_to,
        quality=quality,
        q=q,
        open_only=open_only,
        vendor_only=vendor_only,
    )


@router.get("/ledger/{entry_id}", response_model=s.LedgerEntryOut)
def ledger_entry(entry_id: UUID, user: RiViewer, uow: UowDep) -> s.LedgerEntryOut:
    return OnlineReturnsService(uow).ledger_entry(user, entry_id)


@router.post("/ledger/{entry_id}/vendor-check", response_model=s.LedgerEntryOut)
def vendor_check(
    entry_id: UUID, payload: s.VendorCheckIn, user: RiUser, uow: UowDep, idem: IdempotencyKeyDep
) -> JSONResponse:
    return OnlineReturnsService(uow).vendor_check(user, entry_id, payload, idem).to_response()


@router.get("/vendor-dispatches", response_model=s.DispatchesOut)
def dispatches(user: RiViewer, uow: UowDep) -> s.DispatchesOut:
    return OnlineReturnsService(uow).dispatches(user)


@router.post(
    "/vendor-dispatches", status_code=status.HTTP_201_CREATED, response_model=s.DispatchesOut
)
def send_to_vendor(
    payload: s.DispatchIn, user: RiUser, uow: UowDep, idem: IdempotencyKeyDep
) -> JSONResponse:
    return OnlineReturnsService(uow).send_to_vendor(user, payload, idem).to_response()


@router.post("/vendor-dispatches/{dispatch_id}/receipts", response_model=s.DispatchesOut)
def vendor_receive(
    dispatch_id: UUID,
    payload: s.VendorReceiptIn,
    user: RiUser,
    uow: UowDep,
    idem: IdempotencyKeyDep,
) -> JSONResponse:
    return OnlineReturnsService(uow).vendor_receive(user, dispatch_id, payload, idem).to_response()


@router.get("/vendor-rules", response_model=s.VendorRulesOut)
def vendor_rules(user: RiViewer, uow: UowDep) -> s.VendorRulesOut:
    return OnlineReturnsService(uow).vendor_rules(user)


@router.put("/vendor-rules", response_model=s.VendorRulesOut)
def set_vendor_rule(
    payload: s.VendorRuleIn, user: RuleEditor, uow: UowDep, idem: IdempotencyKeyDep
) -> JSONResponse:
    return OnlineReturnsService(uow).set_vendor_rule(user, payload, idem).to_response()


# --- Accounts  ---
@router.get("/reconciliation", response_model=s.ReconOut)
def reconciliation(
    user: ReconViewer, uow: UowDep, date_from: DateQ = None, date_to: DateQ = None
) -> s.ReconOut:
    return OnlineReturnsService(uow).reconciliation(user, date_from=date_from, date_to=date_to)


_FIGURES: tuple[tuple[str, str], ...] = (
    ("received", "Received Qty"),
    ("good", "Good/OK"),
    ("damaged", "Damaged"),
    ("other_brand", "Other Brand"),
    ("wrong_product", "Wrong/Different Product"),
    ("unclassified", "Quality Not Recorded"),
    ("cn", "Issue CN"),
    ("store", "Issued To Store"),
    ("adjusted", "Adjustment"),
)


@router.get("/reconciliation/export.xlsx", response_class=StreamingResponse)
def export(
    user: ReconViewer,
    uow: UowDep,
    date_from: DateQ = None,
    date_to: DateQ = None,
    by: Annotated[Literal["date", "product"], Query()] = "date",
) -> StreamingResponse:
    service = OnlineReturnsService(uow)
    figures = [Col(key, label, "int") for key, label in _FIGURES]
    rows: Sequence[Sequence[Any]]
    if by == "date":
        found = service.reconciliation(user, date_from=date_from, date_to=date_to)
        columns = [Col("entry_date", "Date", "date"), *figures, Col("stage", "Status")]
        rows = [
            [r.entry_date, *(getattr(r, k) for k, _ in _FIGURES), r.stage_label] for r in found.rows
        ]
    else:
        columns = [
            Col("entry_date", "Date", "date"),
            Col("product_code", "Code"),
            Col("product_name", "Product"),
            *figures,
            Col("found", "Received instead of another product", "int"),  # DEC-124
        ]
        rows = [
            [d, p.product_code, p.product_name, *(getattr(p, k) for k, _ in _FIGURES), p.found]
            for d, p in service.recon_products(user, date_from=date_from, date_to=date_to)
        ]
    meta = ExportMeta(
        title="Online Returns Reconciliation",
        generated_by=user.full_name or "RMS",
        generated_at=datetime.now(UTC),
        timezone="Asia/Kolkata",
        filters=[
            ("From", f"{date_from:%d-%m-%Y}" if date_from else "first date"),
            ("To", f"{date_to:%d-%m-%Y}" if date_to else "last date"),
        ],
    )
    return StreamingResponse(
        xlsx_stream(columns, rows, meta),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="online-returns-by-{by}.xlsx"'},
    )


@router.get("/reconciliation/{day}", response_model=s.ReconDetailOut)
def recon_detail(day: date, user: ReconViewer, uow: UowDep) -> s.ReconDetailOut:
    return OnlineReturnsService(uow).recon_detail(user, day)


@router.post(
    "/reconciliation/{day}/adjustments",
    status_code=status.HTTP_201_CREATED,
    response_model=s.ReconDetailOut,
)
def post_adjustment(
    day: date, payload: s.PostIn, user: Accounts, uow: UowDep, idem: IdempotencyKeyDep
) -> JSONResponse:
    return OnlineReturnsService(uow).post_adjustment(user, day, payload, idem).to_response()


@router.post(
    "/adjustments/{adjustment_id}/reverse",
    status_code=status.HTTP_201_CREATED,
    response_model=s.ReconDetailOut,
)
def reverse_adjustment(
    adjustment_id: UUID, payload: s.ReasonIn, user: Reverser, uow: UowDep, idem: IdempotencyKeyDep
) -> JSONResponse:
    return (
        OnlineReturnsService(uow)
        .reverse_adjustment(user, adjustment_id, payload, idem)
        .to_response()
    )
