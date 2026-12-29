"""HTTP route of the Credit Note and Challan overview (DEC-104): cn_overview.view."""

from __future__ import annotations

from datetime import date
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query

from app.core.db import UowDep
from app.core.permissions import require
from app.core.security import CurrentUser
from app.modules.cn_overview.schemas import OverviewOut
from app.modules.cn_overview.service import CnOverviewService

router = APIRouter(prefix="/cn-overview", tags=["cn-overview"])

ViewUser = Annotated[CurrentUser, Depends(require("cn_overview", "view"))]
Status = Literal["NOT_REQUIRED", "PENDING", "ISSUED"]
Text = Annotated[str | None, Query(max_length=100)]
Day = Annotated[date | None, Query()]


@router.get("", response_model=OverviewOut)
def overview(
    user: ViewUser,
    uow: UowDep,
    channel: Annotated[Literal["OFFLINE", "ECOMMERCE"] | None, Query()] = None,
    platform: Annotated[str | None, Query(max_length=40)] = None,
    cn_status: Annotated[Status | None, Query()] = None,
    challan_status: Annotated[Status | None, Query()] = None,
    q: Text = None,
    done_by: Text = None,
    date_from: Day = None,
    date_to: Day = None,
) -> OverviewOut:
    """Every return in Accounts with its Credit Note and its Challan status (independent)."""
    return CnOverviewService(uow).overview(
        user,
        channel=channel,
        platform=platform,
        cn_status=cn_status,
        challan_status=challan_status,
        q=q,
        done_by=done_by,
        date_from=date_from,
        date_to=date_to,
    )
