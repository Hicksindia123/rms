"""HTTP routes of the marketplace import (DEC-104). No SQL here (rule g).

Permissions: marketplace_import.view / .create (E-Commerce Executive uploads). The file is the raw
request body, so no multipart parser is needed; its name is a query parameter.
"""

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse

from app.core.db import UowDep
from app.core.errors import ValidationFailed
from app.core.idempotency import IdempotencyKeyDep
from app.core.permissions import EffectivePermissionsDep, require
from app.core.security import CurrentUser
from app.modules.ecommerce_returns.service import EcommerceReturnService
from app.modules.marketplace.adapters import MAX_FILE_BYTES
from app.modules.marketplace.schemas import (
    ImportBatchOut,
    ImportHistoryOut,
    ImportIssuesOut,
    ReturnMatchesOut,
)
from app.modules.marketplace.service import MarketplaceService

router = APIRouter(prefix="/marketplace-imports", tags=["marketplace-imports"])

ViewUser = Annotated[CurrentUser, Depends(require("marketplace_import", "view"))]
ImportUser = Annotated[CurrentUser, Depends(require("marketplace_import", "create"))]
Marketplace = Literal["AMAZON", "FLIPKART"]


@router.get("", response_model=ImportHistoryOut)
def history(
    user: ViewUser,
    uow: UowDep,
    perms: EffectivePermissionsDep,
    marketplace: Annotated[Marketplace | None, Query()] = None,
) -> ImportHistoryOut:
    """Uploaded reports with their row statistics, newest first."""
    return MarketplaceService(uow).history(
        user, marketplace, can_import=perms.allows("marketplace_import", "create")
    )


@router.get("/return-matches", response_model=ReturnMatchesOut)
def return_matches(
    user: ViewUser,
    uow: UowDep,
    state: Literal["PENDING", "ISSUED", "ALL"] = Query(default="PENDING"),
    marketplace: Annotated[Marketplace | None, Query()] = None,
    q: Annotated[str | None, Query(max_length=60)] = None,
) -> ReturnMatchesOut:
    """Refunded returns and whether the imported reports cover them (no amounts)."""
    return MarketplaceService(uow).return_matches(
        user, state=state, platform=marketplace, q=(q or "").strip() or None
    )


@router.get("/{batch_id}/issues", response_model=ImportIssuesOut)
def issues(batch_id: UUID, user: ViewUser, uow: UowDep) -> ImportIssuesOut:
    """Rows of one upload that failed, changed or were kept because a CN uses them."""
    return MarketplaceService(uow).issues(user, batch_id)


async def limited_body(request: Request) -> bytes:
    declared = request.headers.get("content-length", "")
    if declared.isdigit() and int(declared) > MAX_FILE_BYTES:
        raise ValidationFailed(
            f"The file is larger than {MAX_FILE_BYTES // (1024 * 1024)} MB",
            code="IMPORT_FILE_TOO_LARGE",
        )
    body = await request.body()
    if len(body) > MAX_FILE_BYTES:
        raise ValidationFailed(
            f"The file is larger than {MAX_FILE_BYTES // (1024 * 1024)} MB",
            code="IMPORT_FILE_TOO_LARGE",
        )
    return body


# First dependency of the upload: a too large file is refused before anything else reads it.
SizedBody = Annotated[bytes, Depends(limited_body)]


@router.post("/{marketplace}", status_code=201, response_model=ImportBatchOut)
async def import_report(
    marketplace: Marketplace,
    user: ImportUser,
    content: SizedBody,
    uow: UowDep,
    perms: EffectivePermissionsDep,
    idem: IdempotencyKeyDep,
    file_name: Annotated[str, Query(min_length=1, max_length=300)],
) -> JSONResponse:
    """Import one report: Flipkart Sales Report (.xlsx) or Amazon MTR B2C / B2B (.zip / .csv).
    Then the portal checks the reports prove are recorded (DEC-108). `Idempotency-Key` required."""
    result = await run_in_threadpool(
        MarketplaceService(uow).import_report, user, marketplace, file_name.strip(), content, idem
    )
    if perms.allows("ecommerce_tickets", "edit"):
        await run_in_threadpool(EcommerceReturnService(uow).check_after_import, user)
    return result.to_response()
