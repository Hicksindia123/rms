"""CN Review Sheet of the offline goods slips (DEC-104; G-22).

* Quantities come from the approved Replacement Slip and cannot be changed here.
* The rate is the party's latest GP invoice of the product on / before the goods slip date, after
  that invoice's discount. Nothing is guessed: an unmatched name, a missing price / GST or two
  different rates on the latest date block the Credit Note until Accounts resolves them.
* Issuing the Credit Note never completes a Challan and the Challan never issues a Credit Note.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import date
from decimal import Decimal
from uuid import UUID

import structlog
from sqlalchemy.orm import Session

from app.core.db import UnitOfWork
from app.core.errors import Conflict, NotFound, SystemGuardViolation, ValidationFailed
from app.core.idempotency import IdempotencyKey, IdempotentResult, run_idempotent
from app.core.permissions import EffectivePermissions
from app.core.security import CurrentUser
from app.modules.ac_entry.service import AcEntryService
from app.modules.credit_note_review import repository as repo
from app.modules.credit_note_review.schemas import (
    GpName,
    GpNames,
    GpStatus,
    IssueCnIn,
    PartyMapIn,
    ProductMapIn,
    RateChoiceIn,
    ReviewLine,
    ReviewList,
    ReviewRow,
    ReviewSheet,
    ReviewTotals,
)
from app.modules.invoice_finder.csv_import import party_key, search_tokens
from app.shared.storage import StorageService

log = structlog.get_logger(__name__)

NAME_LIMIT = 50
_PROBLEMS = {
    "STATE_MISSING": "the state of the party is missing (needed for CGST/SGST or IGST)",
    "GP_NOT_LOADED": "the GP sheet is not loaded",
    "PARTY_NOT_MATCHED": "the party is not matched to a name of the GP sheet",
    "PRODUCT_NOT_MATCHED": "the product is not matched to a name of the GP sheet",
    "NO_INVOICE": "the party has no GP invoice of this product up to the goods slip date",
    "NO_RATE": "the GP invoices of this product have no rate",
    "RATE_CONFLICT": "the latest invoice date has different rates; choose the invoice",
    "GST_MISSING": "the GST % of this product is not known",
}
_SUMS = ("taxable_value", "cgst_amount", "sgst_amount", "igst_amount", "total_value")


class CreditNoteReviewService:
    def __init__(self, uow: UnitOfWork) -> None:
        self._uow = uow

    def reviews(
        self,
        user: CurrentUser,
        perms: EffectivePermissions,
        *,
        state: str,
        q: str | None,
        date_from: date | None,
        date_to: date | None,
        limit: int,
    ) -> ReviewList:
        with self._uow.transaction(user.id) as session:
            found = repo.rows(
                session,
                state=state,
                q=(q or "").strip() or None,
                date_from=date_from,
                date_to=date_to,
                limit=limit,
            )
            return ReviewList(
                can_issue=perms.allows("ac_entry", "edit"),
                gp=GpStatus(**repo.gp_status(session)),
                rows=[ReviewRow.model_validate(r) for r in found],
            )

    def sheet(self, user: CurrentUser, perms: EffectivePermissions, gs_id: UUID) -> ReviewSheet:
        with self._uow.transaction(user.id) as session:
            return self._sheet(session, perms, gs_id)

    def _sheet(self, session: Session, perms: EffectivePermissions, gs_id: UUID) -> ReviewSheet:
        row = repo.row(session, gs_id)
        if row is None:
            raise NotFound(
                "This goods slip has no approved quantity for a Credit Note", code="CN_NOT_NEEDED"
            )
        head = repo.issued_header(session, gs_id)
        issued = row["cn_status"] == "ISSUED"
        if issued:
            # The snapshot stored with the Credit Note; never recalculated. A CN typed before
            # DEC-104 has no snapshot: only its number, date and value are known.
            lines = [ReviewLine.model_validate(r) for r in repo.issued_lines(session, gs_id)]
            head = head or repo.header(session, row["slip_id"])
        else:
            lines = [
                ReviewLine.model_validate(r) for r in repo.review_lines(session, row["slip_id"])
            ]
            head = repo.header(session, row["slip_id"])
        blockers = [
            f"Item #{ln.line_no} {ln.product_name}: {_PROBLEMS[ln.problem]}"
            for ln in lines
            if ln.problem
        ]
        editable = not issued and row["gs_status"] != "CLOSED" and perms.allows("ac_entry", "edit")
        return ReviewSheet(
            **row,
            state_code=head.get("state_code"),
            is_inter_state=bool(head.get("is_inter_state")),
            gp_party_names=repo.matched_party_names(session, row["party_id"])
            if row["party_id"]
            else [],
            lines=lines,
            totals=self._totals(lines) if lines and not blockers else None,
            can_issue=editable and not blockers and bool(lines),
            can_map=editable,
            blockers=blockers,
            gp=GpStatus(**repo.gp_status(session)),
        )

    @staticmethod
    def _totals(lines: list[ReviewLine]) -> ReviewTotals:
        sums = {f: sum((getattr(ln, f) or Decimal(0) for ln in lines), Decimal(0)) for f in _SUMS}
        return ReviewTotals(qty=sum(ln.qty for ln in lines), **sums)

    # --- decisions of Accounts before the issue ------------------------------------------------
    def _editable(self, session: Session, perms: EffectivePermissions, gs_id: UUID) -> ReviewSheet:
        repo.lock_gs(session, gs_id)
        sheet = self._sheet(session, perms, gs_id)
        if not sheet.can_map:
            raise SystemGuardViolation(
                "G-22", f"G-22: the Credit Note of {sheet.gs_no} is issued; its rates are frozen"
            )
        return sheet

    def _command(
        self,
        user: CurrentUser,
        idem: IdempotencyKey,
        gs_id: UUID,
        perms: EffectivePermissions,
        change: Callable[[Session, ReviewSheet], None],
    ) -> IdempotentResult:
        with self._uow.transaction(user.id) as session:

            def command() -> tuple[int, ReviewSheet]:
                change(session, self._editable(session, perms, gs_id))
                return 200, self._sheet(session, perms, gs_id)

            return run_idempotent(session, idem, user.id, command)

    def choose_rate(
        self,
        user: CurrentUser,
        perms: EffectivePermissions,
        gs_id: UUID,
        gs_item_id: UUID,
        payload: RateChoiceIn | None,
        idem: IdempotencyKey,
    ) -> IdempotentResult:
        def change(session: Session, sheet: ReviewSheet) -> None:
            line = next((ln for ln in sheet.lines if ln.gs_item_id == gs_item_id), None)
            if line is None:
                raise NotFound("This item is not on the CN Review Sheet", code="ITEM_NOT_ON_SHEET")
            if payload is None:
                repo.delete_choice(session, gs_item_id)
                return
            if payload.line_key and payload.line_key not in {c.line_key for c in line.candidates}:
                raise ValidationFailed(
                    "The chosen invoice is not one of the party's listed invoices of this product",
                    code="INVOICE_NOT_LISTED",
                )
            repo.upsert_choice(
                session,
                gs_item_id,
                {
                    "line_key": payload.line_key,
                    "manual_rate": payload.manual_rate,
                    "manual_gst_pct": payload.manual_gst_pct,
                    "reason": payload.reason.strip(),
                },
            )
            log.info("cn_rate_chosen", gs_id=str(gs_id), gs_item_id=str(gs_item_id))

        return self._command(user, idem, gs_id, perms, change)

    # --- GP names ------------------------------------------------------------------------------
    def names(self, user: CurrentUser, kind: str, q: str) -> GpNames:
        find = repo.search_party_names if kind == "party" else repo.search_product_names
        with self._uow.transaction(user.id) as session:
            found = find(session, search_tokens(q), NAME_LIMIT + 1)
        return GpNames(
            names=[GpName.model_validate(r) for r in found[:NAME_LIMIT]],
            truncated=len(found) > NAME_LIMIT,
        )

    def map_party(
        self, user: CurrentUser, payload: PartyMapIn, idem: IdempotencyKey
    ) -> IdempotentResult:
        key = party_key(payload.party_key)
        with self._uow.transaction(user.id) as session:

            def command() -> tuple[int, GpNames]:
                if not repo.record_exists(session, "parties", payload.party_id):
                    raise NotFound("Party not found", code="PARTY_NOT_FOUND")
                if not repo.party_key_exists(session, key):
                    raise NotFound("The GP sheet has no such party name", code="GP_NAME_NOT_FOUND")
                repo.map_party(session, key, payload.party_id)
                log.info("gp_party_mapped", party_id=str(payload.party_id))
                return 200, GpNames(names=[], truncated=False)

            return run_idempotent(session, idem, user.id, command)

    def map_product(
        self, user: CurrentUser, payload: ProductMapIn, idem: IdempotencyKey
    ) -> IdempotentResult:
        key = party_key(payload.product_key)
        with self._uow.transaction(user.id) as session:

            def command() -> tuple[int, GpNames]:
                if not repo.record_exists(session, "products", payload.product_id):
                    raise NotFound("Product not found", code="PRODUCT_NOT_FOUND")
                if not repo.product_key_exists(session, key):
                    raise NotFound(
                        "The GP sheet has no such product name", code="GP_NAME_NOT_FOUND"
                    )
                repo.map_product(session, key, payload.product_id)
                log.info("gp_product_mapped", product_id=str(payload.product_id))
                return 200, GpNames(names=[], truncated=False)

            return run_idempotent(session, idem, user.id, command)

    # --- issue ---------------------------------------------------------------------------------
    def issue(
        self,
        user: CurrentUser,
        perms: EffectivePermissions,
        gs_id: UUID,
        payload: IssueCnIn,
        idem: IdempotencyKey,
        storage: StorageService,
    ) -> IdempotentResult:
        with self._uow.transaction(user.id) as session:

            def command() -> tuple[int, ReviewSheet]:
                repo.lock_gs(session, gs_id)
                sheet = self._sheet(session, perms, gs_id)
                if sheet.cn_status == "ISSUED":
                    raise Conflict(
                        f"Credit Note {sheet.cn_no} is already issued for {sheet.gs_no}",
                        code="CN_ALREADY_ISSUED",
                        details={"cn_no": sheet.cn_no},
                    )
                if sheet.slip_id != payload.slip_id:
                    raise Conflict(
                        f"The approved quantities of {sheet.gs_no} were revised; reload the sheet",
                        code="SLIP_NOT_CURRENT",
                    )
                if sheet.blockers or sheet.totals is None:
                    raise Conflict(
                        "The CN Review Sheet is not ready: " + "; ".join(sheet.blockers),
                        code="CN_REVIEW_INCOMPLETE",
                        details={"blockers": sheet.blockers},
                    )
                if sheet.totals.total_value != payload.expected_total:
                    raise Conflict(
                        f"The calculated value is now {sheet.totals.total_value}; reload the "
                        "sheet and check it again",
                        code="CN_VALUE_CHANGED",
                    )
                cn_no = payload.cn_no.strip()
                if not cn_no:
                    raise ValidationFailed("CN No. is required", code="CN_NO_REQUIRED")
                if payload.cn_date > repo.business_today(session):
                    raise ValidationFailed("CN Date cannot be in the future", code="DATE_IN_FUTURE")
                holder = AcEntryService.cn_no_holder(session, cn_no=cn_no, gs_id=gs_id)
                if holder:
                    raise Conflict(
                        f"CN No. {cn_no} is already recorded on {holder} (DEC-22)",
                        code="VOUCHER_NUMBER_TAKEN",
                        details={"cn_no": cn_no},
                    )
                cn_id = repo.issue(
                    session,
                    slip_id=sheet.slip_id,
                    cn_no=cn_no,
                    cn_date=payload.cn_date,
                    expected_total=payload.expected_total,
                )
                AcEntryService(self._uow).complete_after_cn(session, gs_id, user, perms, storage)
                log.info("gs_credit_note_issued", gs_id=str(gs_id), credit_note_id=str(cn_id))
                return 201, self._sheet(session, perms, gs_id)

            return run_idempotent(session, idem, user.id, command)
