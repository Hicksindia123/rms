"""Credit Note and Challan overview for Management (DEC-104). Read only."""

from __future__ import annotations

from datetime import date

from app.core.db import UnitOfWork
from app.core.security import CurrentUser
from app.modules.cn_overview import repository as repo
from app.modules.cn_overview.schemas import OverviewCounts, OverviewOut, OverviewRow
from app.modules.marketplace.service import MarketplaceService

ROW_LIMIT = 300


def _like(value: str | None) -> str | None:
    value = (value or "").strip()
    return f"%{value}%" if value else None


class CnOverviewService:
    def __init__(self, uow: UnitOfWork) -> None:
        self._uow = uow

    def overview(
        self,
        user: CurrentUser,
        *,
        channel: str | None,
        platform: str | None,
        cn_status: str | None,
        challan_status: str | None,
        q: str | None,
        done_by: str | None,
        date_from: date | None,
        date_to: date | None,
    ) -> OverviewOut:
        filters = {
            "channel": channel,
            "platform": platform,
            "cn": cn_status,
            "challan": challan_status,
            "q": _like(q),
            "by": _like(done_by),
            "date_from": date_from,
            "date_to": date_to,
        }
        with self._uow.transaction(user.id) as session:
            counts = OverviewCounts(**repo.counts(session, filters))
            found = repo.rows(session, filters, ROW_LIMIT)
            matches = MarketplaceService.match_statuses(
                session,
                [
                    {
                        "return_id": r["ref_id"],
                        "platform_code": r["platform_code"],
                        "order_id": r["party_or_order"],
                        "cn_no": r["cn_no"],
                    }
                    for r in found
                    if r["channel"] == "ECOMMERCE"
                ],
            )
        return OverviewOut(
            counts=counts,
            rows=[OverviewRow(**r, match_status=matches.get(r["ref_id"])) for r in found],
            truncated=counts.rows > len(found),
        )
