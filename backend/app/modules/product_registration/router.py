"""Product Registration API (DEC-83).

Internal (RMS login): QR codes (`qr_codes` view / create / configure), carton dispatch
(`qr_dispatch` view / create) and registrations (`product_registrations` view / export).
Public (no login, rate-limited): see public_router.py.
"""

from __future__ import annotations

from datetime import date
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, status
from fastapi.responses import JSONResponse, Response, StreamingResponse

from app.core.config import Settings, get_settings
from app.core.db import UowDep
from app.core.idempotency import IdempotencyKeyDep
from app.core.permissions import EffectivePermissionsDep, require
from app.core.security import CurrentUser
from app.modules.product_registration.schemas import (
    BatchCreate,
    BatchOut,
    BatchVoid,
    CartonCheckIn,
    CartonCheckRow,
    CartonOut,
    CustomerOut,
    DispatchCancel,
    DispatchCreate,
    DispatchOut,
    DocTypeOut,
    LookupOut,
    OverviewOut,
    PackSizeImportIn,
    PackSizeImportOut,
    PackSizeOut,
    PackSizeSet,
    PartyOut,
    RegistrationOut,
    SummaryRow,
)
from app.modules.product_registration.service import FileOut, ProductRegistrationService
from app.shared.pagination import Page

router = APIRouter(tags=["product-registration"])


def get_service(
    uow: UowDep, settings: Annotated[Settings, Depends(get_settings)]
) -> ProductRegistrationService:
    return ProductRegistrationService(uow, settings)


ServiceDep = Annotated[ProductRegistrationService, Depends(get_service)]
QrView = Annotated[CurrentUser, Depends(require("qr_codes", "view"))]
QrCreate = Annotated[CurrentUser, Depends(require("qr_codes", "create"))]
QrConfigure = Annotated[CurrentUser, Depends(require("qr_codes", "configure"))]
DispatchView = Annotated[CurrentUser, Depends(require("qr_dispatch", "view"))]
DispatchCreateUser = Annotated[CurrentUser, Depends(require("qr_dispatch", "create"))]
RegView = Annotated[CurrentUser, Depends(require("product_registrations", "view"))]
RegExport = Annotated[CurrentUser, Depends(require("product_registrations", "export"))]
PageNo = Annotated[int, Query(ge=1)]
PageSize = Annotated[int, Query(ge=1, le=100)]
Search = Annotated[str | None, Query(max_length=100)]


def _file(out: FileOut) -> Response:
    return Response(
        content=out.content,
        media_type=out.media_type,
        headers={"Content-Disposition": f'attachment; filename="{out.filename}"'},
    )


# --- pack sizes --------------------------------------------------------------------------------
@router.get("/qr/pack-sizes", response_model=Page[PackSizeOut])
def list_pack_sizes(
    user: QrView,
    service: ServiceDep,
    q: Search = None,
    category_id: UUID | None = None,
    missing_only: bool = False,
    page: PageNo = 1,
    page_size: PageSize = 25,
) -> Page[PackSizeOut]:
    """Active products with their units per carton (blank = not set yet)."""
    return service.list_pack_sizes(
        user,
        q=q,
        category_id=category_id,
        missing_only=missing_only,
        page=page,
        page_size=page_size,
    )


@router.put("/qr/pack-sizes/{product_id}", response_model=PackSizeOut)
def set_pack_size(
    product_id: UUID, payload: PackSizeSet, user: QrConfigure, service: ServiceDep
) -> PackSizeOut:
    """Set units per carton for one product. Batches already generated keep their own value."""
    return service.set_pack_size(user, product_id, payload.units_per_carton)


@router.get("/qr/pack-sizes/template", response_class=Response)
def pack_size_template(user: QrConfigure, service: ServiceDep) -> Response:
    """Excel template listing every active product with its current units per carton."""
    return _file(service.pack_size_template(user))


@router.post("/qr/pack-sizes/import", response_model=PackSizeImportOut)
def import_pack_sizes(
    payload: PackSizeImportIn, user: QrConfigure, service: ServiceDep
) -> PackSizeImportOut:
    """Check (dry_run) or apply a filled template. Applied only when every row is valid."""
    return service.import_pack_sizes(user, payload)


# --- batches -----------------------------------------------------------------------------------
@router.post(
    "/qr/batches",
    response_model=BatchOut,
    status_code=status.HTTP_201_CREATED,
    responses={409: {"description": "Pack size changed, or idempotency conflict"}},
)
def create_batch(
    payload: BatchCreate, user: QrCreate, idem: IdempotencyKeyDep, service: ServiceDep
) -> JSONResponse:
    """Generate N carton codes and N x units-per-carton unit codes in series (`Idempotency-Key`)."""
    return service.create_batch(user, payload, idem).to_response()


@router.get("/qr/batches", response_model=Page[BatchOut])
def list_batches(
    user: QrView,
    service: ServiceDep,
    q: Search = None,
    product_id: UUID | None = None,
    status_: Annotated[Literal["ACTIVE", "VOID"] | None, Query(alias="status")] = None,
    page: PageNo = 1,
    page_size: PageSize = 25,
) -> Page[BatchOut]:
    return service.list_batches(
        user, q=q, product_id=product_id, status=status_, page=page, page_size=page_size
    )


@router.get("/qr/batches/{batch_id}", response_model=BatchOut)
def get_batch(batch_id: UUID, user: QrView, service: ServiceDep) -> BatchOut:
    return service.get_batch(user, batch_id)


@router.get("/qr/batches/{batch_id}/cartons", response_model=list[CartonOut])
def batch_cartons(batch_id: UUID, user: QrView, service: ServiceDep) -> list[CartonOut]:
    return service.batch_cartons(user, batch_id)


@router.post("/qr/batches/{batch_id}/void", response_model=BatchOut)
def void_batch(batch_id: UUID, payload: BatchVoid, user: QrCreate, service: ServiceDep) -> BatchOut:
    """Void a misprinted batch: refused once a carton is dispatched or a unit registered."""
    return service.void_batch(user, batch_id, payload.reason)


@router.get("/qr/batches/{batch_id}/labels/units", response_class=Response)
def unit_labels(
    batch_id: UUID,
    user: QrCreate,
    service: ServiceDep,
    carton_from: Annotated[int | None, Query(ge=1)] = None,
    carton_to: Annotated[int | None, Query(ge=1)] = None,
) -> Response:
    """A4 sheets of unit labels (60 per page), optionally for a range of cartons."""
    return _file(service.unit_labels(user, batch_id, carton_from, carton_to))


@router.get("/qr/batches/{batch_id}/labels/cartons", response_class=Response)
def carton_labels(batch_id: UUID, user: QrCreate, service: ServiceDep) -> Response:
    """A4 sheets of carton labels (2 per page)."""
    return _file(service.carton_labels(user, batch_id))


@router.get("/qr/batches/{batch_id}/codes.csv", response_class=Response)
def codes_csv(batch_id: UUID, user: QrCreate, service: ServiceDep) -> Response:
    """Every carton and unit code of the batch with its link, for a label printer or vendor."""
    return _file(service.codes_csv(user, batch_id))


@router.get("/qr/lookup", response_model=LookupOut)
def lookup(
    user: QrView,
    perms: EffectivePermissionsDep,
    service: ServiceDep,
    code: Annotated[str, Query(min_length=3, max_length=300)],
) -> LookupOut:
    """A scanned QR link, a code or a carton / unit serial → its product, carton, dispatch and
    registration (mobile masked unless the user may export registrations)."""
    return service.lookup(user, code, full_mobile=perms.allows("product_registrations", "export"))


# --- dispatch ----------------------------------------------------------------------------------
@router.get("/qr/dispatch-doc-types", response_model=list[DocTypeOut])
def doc_types(user: DispatchView, service: ServiceDep) -> list[DocTypeOut]:
    return service.doc_types(user)


@router.get("/qr/parties", response_model=list[PartyOut])
def search_parties(
    user: DispatchView, service: ServiceDep, q: Annotated[str, Query(max_length=100)] = ""
) -> list[PartyOut]:
    """Distributors (party master) for the dispatch form."""
    return service.search_parties(user, q)


@router.post("/qr/dispatches/check", response_model=list[CartonCheckRow])
def check_cartons(
    payload: CartonCheckIn, user: DispatchCreateUser, service: ServiceDep
) -> list[CartonCheckRow]:
    """Check scanned carton codes before saving: unknown, void, already dispatched or twice."""
    return service.check_cartons(user, payload.codes)


@router.post(
    "/qr/dispatches",
    response_model=DispatchOut,
    status_code=status.HTTP_201_CREATED,
    responses={409: {"description": "Idempotency conflict"}},
)
def create_dispatch(
    payload: DispatchCreate, user: DispatchCreateUser, idem: IdempotencyKeyDep, service: ServiceDep
) -> JSONResponse:
    """Record cartons sent to a distributor (`Idempotency-Key`); all cartons or none."""
    return service.create_dispatch(user, payload, idem).to_response()


@router.get("/qr/dispatches", response_model=Page[DispatchOut])
def list_dispatches(
    user: DispatchView,
    service: ServiceDep,
    q: Search = None,
    party_id: UUID | None = None,
    status_: Annotated[Literal["ACTIVE", "CANCELLED"] | None, Query(alias="status")] = None,
    page: PageNo = 1,
    page_size: PageSize = 25,
) -> Page[DispatchOut]:
    return service.list_dispatches(
        user, q=q, party_id=party_id, status=status_, page=page, page_size=page_size
    )


@router.get("/qr/dispatches/{dispatch_id}", response_model=DispatchOut)
def get_dispatch(dispatch_id: UUID, user: DispatchView, service: ServiceDep) -> DispatchOut:
    return service.get_dispatch(user, dispatch_id)


@router.post("/qr/dispatches/{dispatch_id}/cancel", response_model=DispatchOut)
def cancel_dispatch(
    dispatch_id: UUID, payload: DispatchCancel, user: DispatchCreateUser, service: ServiceDep
) -> DispatchOut:
    """Cancel a wrong dispatch (reason required); its cartons can then be dispatched again.
    Registrations already made keep the distributor they were registered with."""
    return service.cancel_dispatch(user, dispatch_id, payload)


# --- registrations -----------------------------------------------------------------------------
def _reg_filters(
    q: Search = None,
    product_id: UUID | None = None,
    category_id: UUID | None = None,
    state_id: UUID | None = None,
    district_id: UUID | None = None,
    party_id: UUID | None = None,
    customer_id: UUID | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
) -> dict[str, Any]:
    return {
        "q": q,
        "product_id": product_id,
        "category_id": category_id,
        "state_id": state_id,
        "district_id": district_id,
        "party_id": party_id,
        "customer_id": customer_id,
        "date_from": date_from,
        "date_to": date_to,
    }


RegFilters = Annotated[dict[str, Any], Depends(_reg_filters)]


@router.get("/product-registrations", response_model=Page[RegistrationOut])
def list_registrations(
    user: RegView,
    perms: EffectivePermissionsDep,
    service: ServiceDep,
    filters: RegFilters,
    page: PageNo = 1,
    page_size: PageSize = 25,
) -> Page[RegistrationOut]:
    return service.list_registrations(
        user,
        filters,
        full_mobile=perms.allows("product_registrations", "export"),
        page=page,
        page_size=page_size,
    )


@router.get("/product-registrations/overview", response_model=OverviewOut)
def overview(user: RegView, service: ServiceDep) -> OverviewOut:
    return service.overview(user)


@router.get("/product-registrations/customers", response_model=Page[CustomerOut])
def list_customers(
    user: RegView,
    perms: EffectivePermissionsDep,
    service: ServiceDep,
    q: Search = None,
    state_id: UUID | None = None,
    district_id: UUID | None = None,
    page: PageNo = 1,
    page_size: PageSize = 25,
) -> Page[CustomerOut]:
    return service.list_customers(
        user,
        q=q,
        state_id=state_id,
        district_id=district_id,
        full_mobile=perms.allows("product_registrations", "export"),
        page=page,
        page_size=page_size,
    )


@router.get("/product-registrations/summary", response_model=list[SummaryRow])
def summary(
    user: RegView,
    service: ServiceDep,
    filters: RegFilters,
    group: Annotated[Literal["state", "district", "product", "distributor"], Query()] = "state",
) -> list[SummaryRow]:
    """Registrations and distinct customers per state, district, product or distributor."""
    return service.summary(user, group, filters)


@router.get("/product-registrations/export.csv", response_class=StreamingResponse)
def export_csv(user: RegExport, service: ServiceDep, filters: RegFilters) -> StreamingResponse:
    """Every registration matching the filters, full mobile numbers (audited)."""
    stream, filename = service.export_csv(user, filters)
    return StreamingResponse(
        stream,
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )
