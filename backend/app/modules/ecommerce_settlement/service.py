"""E-Commerce refund credit notes after the E-Commerce Executive (DEC-102, DEC-104).

Only the executive's portal resolution decides the money:
* FREE_REPLACEMENT  nothing further (no credit note, ever);
* GENERAL_RETURN    like REFUND, because the sale was invoiced (DEC-115, prepaid and postpaid);
                    setting ecommerce_general_return_cn;
* REFUND            E-Commerce Accounts issues ONE credit note per order (qty = the executive's
                    refund qty) as soon as the resolution is recorded - it does not wait for the
                    goods.
The goods move date-wise in `online_returns` (DEC-121, supersedes DEC-109).

Enforced here AND by the DB (ecommerce_refund_credit_notes_guard). Idempotent (G-16).
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from datetime import date
from typing import Any
from uuid import UUID

import structlog
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.core.db import UnitOfWork
from app.core.errors import Conflict, NotFound, ValidationFailed
from app.core.idempotency import IdempotencyKey, IdempotentResult, run_idempotent
from app.core.security import CurrentUser
from app.modules.ecommerce_settlement import repository as repo
from app.modules.ecommerce_settlement.schemas import (
    RefundCnOut,
    RefundListOut,
    RefundRowOut,
    ReturnSettlementOut,
)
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
from app.modules.marketplace.service import MarketplaceService
from app.modules.online_returns.service import OnlineReturnsService

log = structlog.get_logger(__name__)

SET_RETURN_STATUS = "ECOM_RETURN_STATUS"


def _labels(session: Session, set_code: str) -> dict[str, str]:
    return {o["code"]: o["label"] for o in repo.options(session, set_code, include_inactive=True)}


class EcommerceSettlementService:
    def __init__(self, uow: UnitOfWork) -> None:
        self._uow = uow

    # ================================================================ refund credit notes =====
    def refunds(
        self,
        actor: CurrentUser,
        *,
        state: str,
        platform: str | None,
        q: str | None,
        date_from: date | None,
        date_to: date | None,
        can_issue: bool,
    ) -> RefundListOut:
        with self._uow.transaction(actor.id) as session:
            labels = _labels(session, SET_RETURN_STATUS)
            found = MarketplaceService.refunded_returns(
                session,
                state=state,
                platform=platform,
                q=(q or "").strip() or None,
                date_from=date_from,
                date_to=date_to,
            )
            status = MarketplaceService.match_statuses(session, found)
            return RefundListOut(
                business_today=repo.business_today(session),
                can_issue=can_issue,
                rows=[self._refund_row(r, labels, status[r["return_id"]]) for r in found],
            )

    @staticmethod
    def _refund_row(r: dict[str, Any], labels: dict[str, str], match_status: str) -> RefundRowOut:
        cn = (
            RefundCnOut(
                cn_no=r["cn_no"],
                cn_date=r["cn_date"],
                cn_value=r["cn_value"],
                remarks=r["remarks"],
                created_at=r["cn_created_at"],
                created_by_name=r["cn_created_by_name"],
            )
            if r["cn_no"]
            else None
        )
        return RefundRowOut(
            return_id=r["return_id"],
            return_no=r["return_no"],
            platform_code=r["platform_code"],
            platform_label=r["platform_label"],
            order_id=r["order_id"],
            status=r["status"],
            status_label=labels.get(r["status"], r["status"]),
            entry_date=r["entry_date"],
            products=r["products"] or "",
            refund_qty=int(r["refund_qty"]),
            match_status=match_status,
            resolved_at=r["resolved_at"],
            credit_note=cn,
        )

    # --- DEC-104: preparation sheet, manual verification, issue ---------------------------------
    @staticmethod
    def _sheet(session: Session, return_id: UUID, *, can_issue: bool) -> PreparationOut:
        if repo.get_return_brief(session, return_id) is None:
            raise NotFound("E-Commerce Return not found")
        labels = _labels(session, SET_RETURN_STATUS)
        return MarketplaceService.preparation(session, return_id, labels, can_issue=can_issue)

    def preparation(
        self, actor: CurrentUser, return_id: UUID, *, can_issue: bool
    ) -> PreparationOut:
        with self._uow.transaction(actor.id) as session:
            return self._sheet(session, return_id, can_issue=can_issue)

    def _on_sheet(
        self,
        actor: CurrentUser,
        return_id: UUID,
        idem: IdempotencyKey,
        change: Callable[[Session, PreparationOut], None],
    ) -> IdempotentResult:
        def run(session: Session) -> BaseModel:
            repo.get_return_brief(session, return_id, for_update=True)
            change(session, self._sheet(session, return_id, can_issue=True))
            return self._sheet(session, return_id, can_issue=True)

        return self._command(actor, idem, 200, run)

    def choose_match(
        self,
        actor: CurrentUser,
        return_id: UUID,
        item_id: UUID,
        payload: MatchChoiceIn | None,
        idem: IdempotencyKey,
    ) -> IdempotentResult:
        return self._on_sheet(
            actor,
            return_id,
            idem,
            lambda session, sheet: MarketplaceService.choose(session, sheet, item_id, payload),
        )

    def confirm_listing(
        self,
        actor: CurrentUser,
        return_id: UUID,
        transaction_id: UUID,
        payload: ListingMapIn,
        idem: IdempotencyKey,
    ) -> IdempotentResult:
        return self._on_sheet(
            actor,
            return_id,
            idem,
            lambda session, sheet: MarketplaceService.confirm_listing(
                session, sheet, transaction_id, payload
            ),
        )

    # --- DEC-106: match products ----------------------------------------------------------------
    def listings(self, actor: CurrentUser, *, can_edit: bool) -> ListingsOut:
        with self._uow.transaction(actor.id) as session:
            return MarketplaceService.listings(session, can_edit=can_edit)

    def match_listings(self, actor: CurrentUser, idem: IdempotencyKey) -> IdempotentResult:
        return self._command(actor, idem, 200, MarketplaceService.match_listings)

    def choose_listing(
        self, actor: CurrentUser, payload: ListingChoiceIn, idem: IdempotencyKey
    ) -> IdempotentResult:
        return self._command(
            actor, idem, 200, lambda session: MarketplaceService.choose_listing(session, payload)
        )

    def preview_sheet(self, actor: CurrentUser, content: bytes) -> SheetPreviewOut:
        sheet = MarketplaceService.read_mapping_sheet(content)  # outside the transaction
        with self._uow.transaction(actor.id) as session:
            return MarketplaceService.preview_sheet(session, sheet)

    def save_sheet(
        self, actor: CurrentUser, payload: SheetSaveIn, idem: IdempotencyKey
    ) -> IdempotentResult:
        return self._command(
            actor, idem, 200, lambda session: MarketplaceService.save_sheet(session, payload)
        )

    def issue_refund_cn(
        self, actor: CurrentUser, return_id: UUID, payload: IssueRefundCnIn, idem: IdempotencyKey
    ) -> IdempotentResult:
        return self._on_sheet(
            actor, return_id, idem, lambda session, sheet: self._issue(session, sheet, payload)
        )

    @staticmethod
    def _issue(session: Session, sheet: PreparationOut, payload: IssueRefundCnIn) -> None:
        MarketplaceService.issue(session, sheet, payload)
        repo.insert_event(
            session,
            sheet.return_id,
            "CN_ISSUED",
            from_status=sheet.status,
            to_status=sheet.status,
            details={
                "cn_no": payload.cn_no.strip(),
                "qty": sum(i.refund_qty for i in sheet.items),
                "value": str(payload.expected_total),
            },
        )
        OnlineReturnsService.close_return(session, sheet.return_id)  # DEC-121: CN after posting
        log.info("ecommerce_refund_cn_issued", return_no=sheet.return_no)

    # --- DEC-115: the credit notes of one date on one list ------------------------------------
    def cn_list(self, actor: CurrentUser, day: date | None) -> CnListOut:
        with self._uow.transaction(actor.id) as session:
            return MarketplaceService.cn_list(session, day, _labels(session, SET_RETURN_STATUS))

    def issue_cn_list(
        self, actor: CurrentUser, payload: CnListIn, idem: IdempotencyKey
    ) -> IdempotentResult:
        """One credit note per order, each with its own number; all of them or none."""

        def run(session: Session) -> BaseModel:
            if len({ln.return_id for ln in payload.lines}) != len(payload.lines):
                raise ValidationFailed("An order is listed twice", code="ECOM_CN_INVALID")
            numbers = [ln.cn_no.strip().lower() for ln in payload.lines]
            twice = sorted({n for n in numbers if numbers.count(n) > 1})
            if twice:
                raise ValidationFailed(
                    f"Credit note number used twice on this list: {', '.join(twice)}",
                    code="ECOM_CN_INVALID",
                )
            for ln in sorted(payload.lines, key=lambda x: str(x.return_id)):  # fixed lock order
                repo.get_return_brief(session, ln.return_id, for_update=True)
                sheet = self._sheet(session, ln.return_id, can_issue=True)
                if sheet.entry_date != payload.entry_date:
                    raise Conflict(
                        f"{sheet.return_no} is not of this date", code="ECOM_CN_WRONG_DATE"
                    )
                one = IssueRefundCnIn(
                    cn_no=ln.cn_no, cn_date=payload.cn_date, expected_total=ln.expected_total
                )
                try:
                    self._issue(session, sheet, one)
                except (ValidationFailed, Conflict) as exc:
                    found = exc.details if isinstance(exc.details, Mapping) else {}
                    reasons = [t for v in found.values() if isinstance(v, list) for t in v]
                    why = "; ".join(map(str, reasons)) or exc.message
                    raise type(exc)(
                        f"{sheet.return_no}: {why}. No credit note of this list was issued",
                        code=exc.code,
                    ) from exc
            labels = _labels(session, SET_RETURN_STATUS)
            return MarketplaceService.cn_list(session, payload.entry_date, labels)

        return self._command(actor, idem, 200, run)

    # ================================================================ read model =============
    @staticmethod
    def settlement_for_return(session: Session, return_id: UUID) -> ReturnSettlementOut:
        """Refund qty and credit note of an answered return (called by EcommerceReturnService)."""
        cn = repo.refund_credit_note(session, return_id)
        return ReturnSettlementOut(
            refund_qty=repo.refund_qty(session, return_id),
            credit_note=RefundCnOut(**cn) if cn else None,
        )

    @staticmethod
    def credit_note_started(session: Session, return_id: UUID) -> bool:
        """DEC-116: a credit note exists, or Accounts verified a product for it."""
        return repo.credit_note_started(session, return_id)

    # ================================================================ internals ==============
    def _command(
        self,
        actor: CurrentUser,
        idem: IdempotencyKey,
        status: int,
        work: Callable[[Session], BaseModel],
    ) -> IdempotentResult:
        with self._uow.transaction(actor.id) as session:
            return run_idempotent(
                session, idem, actor.id, lambda: (status, work(session).model_dump(mode="json"))
            )
