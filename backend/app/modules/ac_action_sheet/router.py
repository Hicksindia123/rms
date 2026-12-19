"""DEC-92 P6 Accounts Action Sheet HTTP API (read-only): ac_action_sheet.view / export.
No SQL here (rule g)."""

from __future__ import annotations

from datetime import date
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response

from app.core.db import UowDep
from app.core.permissions import require
from app.core.security import CurrentUser
from app.modules.ac_action_sheet.schemas import ActionSheetOut
from app.modules.ac_action_sheet.service import AcActionSheetService

router = APIRouter(prefix="/ac-action-sheet", tags=["ac-action-sheet"])


def get_service(uow: UowDep) -> AcActionSheetService:
    return AcActionSheetService(uow)


ServiceDep = Annotated[AcActionSheetService, Depends(get_service)]
ViewUser = Annotated[CurrentUser, Depends(require("ac_action_sheet", "view"))]
ExportUser = Annotated[CurrentUser, Depends(require("ac_action_sheet", "export"))]
DateFrom = Annotated[date | None, Query(description="Gate entry date from (default: 30 days back)")]
DateTo = Annotated[date | None, Query(description="Gate entry date to (default: today)")]
Search = Annotated[str | None, Query(max_length=100, description="GS no. or party contains")]


@router.get("", response_model=ActionSheetOut)
def get_sheet(
    user: ViewUser,
    service: ServiceDep,
    date_from: DateFrom = None,
    date_to: DateTo = None,
    q: Search = None,
) -> ActionSheetOut:
    """Offline goods slips in the date range, per item: received / new / CN / repaired."""
    return service.sheet(user, date_from=date_from, date_to=date_to, search=q)


@router.get("/export", response_class=Response)
def export_sheet(
    user: ExportUser,
    service: ServiceDep,
    date_from: DateFrom = None,
    date_to: DateTo = None,
    q: Search = None,
) -> Response:
    """The same sheet as CSV, one row per goods slip item."""
    body, name = service.export_csv(user, date_from=date_from, date_to=date_to, search=q)
    return Response(
        content=body,
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{name}"'},
    )


@router.get("/gs/{gs_id}", response_model=ActionSheetOut)
def get_gs_sheet(gs_id: UUID, user: ViewUser, service: ServiceDep) -> ActionSheetOut:
    """The sheet of one goods slip (DEC-92)."""
    return service.gs_sheet(user, gs_id)
