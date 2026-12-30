"""E-Commerce goods, date-wise (DEC-109, user request 2026-12-30).

The goods of ONE date (every platform) move together, never in parts:
  gate -> issued to the Technician -> received -> split Good / Damaged / Vendor -> Intermediate
  Store RI issues the good pieces -> Store user counts them in -> E-Commerce Accounts compares them
  with the Credit Notes of the date.
* More in the store than credited: the difference is added at 0 value. Less: it is removed.
* The portal answer (DEC-113: Refund / Free Replacement / General Return) runs side by side and
  never holds the goods; only the last step waits until every return of the date is answered and
  every one that needs a Credit Note has it.
* RMS stock follows the real pieces (rms_move_stock); the adjustment is for the accounts books and
  moves no stock, because a Credit Note never moved RMS stock.
* Only our products are handed over. A different product stays with the E-Commerce Executive, who
  raises the platform ticket (DEC-111).
Every rule is repeated in the DB (migrations 20261230000100 and 20261230000300).
DEC-51: no ownership lock.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import date
from typing import Any
from uuid import UUID

import structlog
from sqlalchemy.orm import Session

from app.core.db import UnitOfWork
from app.core.errors import (
    Conflict,
    NotFound,
    PermissionDenied,
    ServiceUnavailable,
    ValidationFailed,
)
from app.core.idempotency import IdempotencyKey, IdempotentResult, run_idempotent
from app.core.security import CurrentUser
from app.modules.ecommerce_handover import documents
from app.modules.ecommerce_handover import repository as repo
from app.modules.ecommerce_handover.schemas import (
    AdjustIn,
    CountsIn,
    DayDetailOut,
    DayListOut,
    DayOut,
    HandoverDocument,
    HeldOut,
    LineOut,
    SplitsIn,
    StageOut,
    StepOut,
)
from app.modules.inventory import ledger_service
from app.shared.pdf import render_slip_pdf

log = structlog.get_logger(__name__)

REF_TYPE = "ECOM_HANDOVER"
LIST_LIMIT = 200
ORDER = (
    "AT_GATE",
    "ISSUED",
    "AT_TECHNICIAN",
    "CATEGORISED",
    "ISSUED_TO_STORE",
    "STORE_RECEIVED",
    "ADJUSTED",
)
# A slip exists from the step that produces it.
DOCUMENT_FROM = {
    HandoverDocument.GOODS_LIST: "AT_GATE",
    HandoverDocument.TECHNICIAN_SLIP: "ISSUED",
    HandoverDocument.STORE_SLIP: "ISSUED_TO_STORE",
    HandoverDocument.ADJUSTMENT_SLIP: "STORE_RECEIVED",
}


def _reached(status: str, step: str) -> bool:
    return ORDER.index(status) >= ORDER.index(step)


class EcommerceHandoverService:
    def __init__(self, uow: UnitOfWork) -> None:
        self._uow = uow

    # ------------------------------------------------------------------ read ------------------
    def days(
        self, actor: CurrentUser, *, date_from: date | None, date_to: date | None, open_only: bool
    ) -> DayListOut:
        with self._uow.transaction(actor.id) as session:
            labels = self._labels(session)
            may = {s: repo.may(session, actor.id, s) for s in ORDER}
            rows = repo.days(
                session, date_from=date_from, date_to=date_to, open_only=open_only, limit=LIST_LIMIT
            )
            return DayListOut(
                stages=[StageOut.model_validate({"code": s, "label": labels[s]}) for s in ORDER],
                days=[self._day(r, labels, may[r["status"]]) for r in rows],
            )

    def detail(self, actor: CurrentUser, day: date) -> DayDetailOut:
        with self._uow.transaction(actor.id) as session:
            return self._detail(session, actor, day)

    def pdf(self, actor: CurrentUser, day: date, doc: HandoverDocument) -> tuple[str, bytes]:
        with self._uow.transaction(actor.id) as session:
            detail = self._detail(session, actor, day)
            if doc not in detail.documents:
                step = self._labels(session)[DOCUMENT_FROM[doc]]
                raise Conflict(
                    f"This slip is ready once the goods are: {step}",
                    code="ECOM_SLIP_NOT_READY",
                )
            slip = documents.build(session, detail, doc)
        name = f"{doc.value.lower().replace('_', '-')}-{day:%d-%m-%Y}.pdf"
        return name, render_slip_pdf(slip)

    @staticmethod
    def _labels(session: Session) -> dict[str, str]:
        found = {o["code"]: o["label"] for o in repo.option_labels(session, "ECOM_HANDOVER_STATUS")}
        return {s: found.get(s, s) for s in ORDER}

    @staticmethod
    def _day(r: dict[str, Any], labels: dict[str, str], can_act: bool) -> DayOut:
        return DayOut(
            **{k: r[k] for k in DayOut.model_fields if k in r},
            status_label=labels[r["status"]],
            can_act=can_act and r["orders"] > 0,
        )

    def _detail(self, session: Session, actor: CurrentUser, day: date) -> DayDetailOut:
        row = repo.day(session, day)
        if row is None:
            raise NotFound(
                "No E-Commerce goods were recorded on this date", code="ECOM_DATE_NOT_FOUND"
            )
        labels = self._labels(session)
        base = self._day(row, labels, repo.may(session, actor.id, row["status"]))
        return DayDetailOut(
            **base.model_dump(),
            lines=[
                LineOut(**{k: v for k, v in ln.items() if k != "lot_id"})
                for ln in repo.lines(session, day, row["id"])
            ],
            held=[HeldOut(**h) for h in repo.held(session, day)],
            steps=[StepOut(**s, label=labels[s["status"]]) for s in repo.steps(session, row["id"])]
            if row["id"]
            else [],
            adjust_note=row["adjust_note"],
            result_labels={
                o["code"]: o["label"] for o in repo.option_labels(session, "ECOM_GOODS_RESULT")
            },
            documents=[d for d, step in DOCUMENT_FROM.items() if _reached(row["status"], step)],
        )

    # ------------------------------------------------------------------ steps -----------------
    def issue(self, actor: CurrentUser, day: date, idem: IdempotencyKey) -> IdempotentResult:
        def work(session: Session) -> None:
            if not repo.may(session, actor.id, "AT_GATE"):
                raise PermissionDenied("Only the E-Commerce Executive issues the goods of a date")
            repo.lock_date(session, day)
            if repo.handover(session, day) is not None:
                raise Conflict("The goods of this date are already issued", code="ECOM_DATE_ISSUED")
            drafts = repo.draft_nos(session, day)
            if drafts:
                raise Conflict(
                    "Unfinished gate entries on this date: "
                    + ", ".join(drafts)
                    + ". Finish or void them first; a date is issued as a whole",
                    code="ECOM_DATE_HAS_DRAFTS",
                    details={"returns": drafts},
                )
            row = repo.day(session, day)
            if row is not None and row["orders"] == 0 and row["held_qty"]:
                raise Conflict(
                    "Only different products on this date; they stay with the E-Commerce Executive",
                    code="ECOM_NOT_OUR_PRODUCT",
                )
            if row is None or row["orders"] == 0:
                raise NotFound(
                    "No E-Commerce goods were recorded on this date", code="ECOM_DATE_NOT_FOUND"
                )
            no = repo.next_no(session, day)
            hid = repo.insert_handover(
                session,
                handover_no=no,
                entry_date=day,
                orders=row["orders"],
                qty=row["qty"],
                by=actor.id,
            )
            repo.insert_lines(session, hid, day)
            linked = repo.link_returns(session, hid, day)
            repo.insert_events(session, linked, "GOODS_ISSUED", {"handover_no": no}, None)
            log.info("ecommerce_date_issued", handover_no=no, orders=len(linked), qty=row["qty"])

        return self._command(actor, idem, day, work, status=201)

    def receive(
        self, actor: CurrentUser, day: date, payload: CountsIn, idem: IdempotencyKey
    ) -> IdempotentResult:
        """The Technician counts the goods in; a missing piece needs a note."""

        def work(session: Session) -> None:
            head, lines = self._step(session, actor, day, "ISSUED")
            counts = self._per_line(lines, payload.lines)
            self._check_counts(lines, counts, "qty")
            tech = self._location(
                session, "ecommerce_technician_location_code", "DEPT_TECHNICIAN_REPAIR"
            )
            for ln in lines:
                got = counts[ln["id"]]
                lot = None
                if got.qty > 0:
                    item = ledger_service.create_stock_item(
                        session,
                        item_kind="FINISHED_GOOD",
                        product_id=ln["product_id"],
                        created_by=actor.id,
                    )
                    lot = ledger_service.create_stock_lot(
                        session,
                        stock_item_id=item,
                        condition_class="AS_RECEIVED",
                        source_condition_code="ECOM_HANDOVER",
                        created_by=actor.id,
                        ecommerce_handover_id=head["id"],
                    )
                    self._move(session, actor, head, ln, lot, None, tech, got.qty, "RECEIPT")
                repo.set_received(
                    session, ln["id"], qty=got.qty, note=self._short(ln["qty"], got), lot_id=lot
                )
            repo.set_status(session, head["id"], "AT_TECHNICIAN", actor.id)

        return self._command(actor, idem, day, work)

    def categorise(
        self, actor: CurrentUser, day: date, payload: SplitsIn, idem: IdempotencyKey
    ) -> IdempotentResult:
        def work(session: Session) -> None:
            head, lines = self._step(session, actor, day, "AT_TECHNICIAN")
            splits = self._per_line(lines, payload.lines)
            errors: dict[str, list[str]] = {}
            for ln in lines:
                s = splits[ln["id"]]
                if s.good_qty + s.damaged_qty + s.vendor_qty != ln["tech_received_qty"]:
                    errors[f"lines.{ln['line_no']}"] = [
                        f"{ln['product_name']}: the three quantities must add up to "
                        f"{ln['tech_received_qty']}"
                    ]
            self._raise(errors)
            for ln in lines:
                s = splits[ln["id"]]
                repo.set_split(
                    session, ln["id"], good=s.good_qty, damaged=s.damaged_qty, vendor=s.vendor_qty
                )
            repo.set_status(session, head["id"], "CATEGORISED", actor.id)

        return self._command(actor, idem, day, work)

    def issue_to_store(
        self, actor: CurrentUser, day: date, idem: IdempotencyKey
    ) -> IdempotentResult:
        """RI takes the goods over from the Technician and issues the good pieces to the store."""

        def work(session: Session) -> None:
            head, lines = self._step(session, actor, day, "CATEGORISED")
            tech = self._location(
                session, "ecommerce_technician_location_code", "DEPT_TECHNICIAN_REPAIR"
            )
            targets = {
                "good_qty": self._ri_location(session),
                "damaged_qty": self._location(
                    session, "ecommerce_wastage_location_code", "REJECTED_HOLD"
                ),
                "vendor_qty": self._location(
                    session, "ecommerce_vendor_location_code", "DEPT_SEND_TO_VENDOR"
                ),
            }
            for ln in lines:
                for col, target in targets.items():
                    if ln["lot_id"] and ln[col]:
                        self._move(session, actor, head, ln, ln["lot_id"], tech, target, ln[col])
            repo.set_status(session, head["id"], "ISSUED_TO_STORE", actor.id)

        return self._command(actor, idem, day, work)

    def store_receive(
        self, actor: CurrentUser, day: date, payload: CountsIn, idem: IdempotencyKey
    ) -> IdempotentResult:
        """The store counts the goods in. Pieces it did not get stay in RI's stock, with a note."""

        def work(session: Session) -> None:
            head, lines = self._step(session, actor, day, "ISSUED_TO_STORE")
            counts = self._per_line(lines, payload.lines)
            self._check_counts(lines, counts, "good_qty")
            ri = self._ri_location(session)
            store = self._location(session, "ecommerce_issue_location_code", "MAIN_STORE")
            for ln in lines:
                got = counts[ln["id"]]
                if ln["lot_id"] and got.qty > 0:
                    self._move(session, actor, head, ln, ln["lot_id"], ri, store, got.qty)
                repo.set_store_received(
                    session, ln["id"], qty=got.qty, note=self._short(ln["good_qty"], got)
                )
            repo.set_status(session, head["id"], "STORE_RECEIVED", actor.id)

        return self._command(actor, idem, day, work)

    def adjust(
        self, actor: CurrentUser, day: date, payload: AdjustIn, idem: IdempotencyKey
    ) -> IdempotentResult:
        def work(session: Session) -> None:
            head, _ = self._step(session, actor, day, "STORE_RECEIVED")
            returns = repo.returns_of(session, head["id"])
            row = repo.day(session, day)
            if row is None or row["unanswered"] or row["cn_open"]:
                waiting = row or {"unanswered": 0, "cn_open": 0}
                raise Conflict(
                    f"{waiting['unanswered']} return(s) of this date wait for the portal check "
                    f"and {waiting['cn_open']} for their Credit Note",
                    code="ECOM_DATE_OPEN",
                    details={k: waiting[k] for k in ("unanswered", "cn_open")},
                )
            for ln in repo.lines(session, day, head["id"]):  # after the returns are locked
                repo.set_cn_qty(session, ln["id"], ln["cn_qty"])
            repo.set_status(session, head["id"], "ADJUSTED", actor.id, payload.note)
            repo.close_returns(session, head["id"])
            repo.insert_events(
                session, returns, "CLOSED", {"handover_no": head["handover_no"]}, "CLOSED"
            )
            log.info("ecommerce_date_adjusted", handover_no=head["handover_no"])

        return self._command(actor, idem, day, work)

    # ------------------------------------------------------------------ service to service ----
    @staticmethod
    def is_handed_over(session: Session, day: date) -> bool:
        return repo.handover(session, day) is not None

    @classmethod
    def for_return(cls, session: Session, return_id: UUID) -> dict[str, Any] | None:
        row = repo.brief_for_return(session, return_id)
        return {**row, "status_label": cls._labels(session)[row["status"]]} if row else None

    # ------------------------------------------------------------------ internals -------------
    def _step(
        self, session: Session, actor: CurrentUser, day: date, expected: str
    ) -> tuple[dict[str, Any], list[dict[str, Any]]]:
        if not repo.may(session, actor.id, expected):
            raise PermissionDenied("This step belongs to another role")
        head = repo.handover(session, day, for_update=True)
        if head is None:
            raise NotFound("The goods of this date are not issued yet", code="ECOM_DATE_NOT_FOUND")
        if head["status"] != expected:
            now_at = self._labels(session)[head["status"]]
            raise Conflict(
                f"The goods of this date are at another step: {now_at}",
                code="ECOM_INVALID_STATE",
                details={"status": head["status"]},
            )
        return head, repo.lines(session, day, head["id"])

    @staticmethod
    def _per_line(lines: list[dict[str, Any]], given: list[Any]) -> dict[UUID, Any]:
        """Exactly one entry for every item: a date is never worked in parts."""
        by_id = {g.line_id: g for g in given}
        if len(by_id) != len(given) or set(by_id) != {ln["id"] for ln in lines}:
            raise ValidationFailed(
                "Enter every item of the date once", code="ECOM_HANDOVER_INCOMPLETE"
            )
        return by_id

    def _check_counts(
        self, lines: list[dict[str, Any]], counts: dict[UUID, Any], limit: str
    ) -> None:
        errors: dict[str, list[str]] = {}
        for ln in lines:
            got = counts[ln["id"]]
            if got.qty > ln[limit]:
                errors[f"lines.{ln['line_no']}"] = [f"{ln['product_name']}: at most {ln[limit]}"]
            elif got.qty < ln[limit] and not got.note:
                errors[f"lines.{ln['line_no']}"] = [
                    f"{ln['product_name']}: say why {ln[limit] - got.qty} piece(s) are missing"
                ]
        self._raise(errors)

    @staticmethod
    def _short(expected: int, got: Any) -> str | None:
        return got.note if got.qty < expected else None

    @staticmethod
    def _raise(errors: dict[str, list[str]]) -> None:
        if errors:
            raise ValidationFailed(next(iter(errors.values()))[0], details=errors)

    @staticmethod
    def _move(
        session: Session,
        actor: CurrentUser,
        head: dict[str, Any],
        ln: dict[str, Any],
        lot_id: UUID,
        source: UUID | None,
        target: UUID,
        qty: int,
        movement_type: str = "TRANSFER_IN",
    ) -> None:
        ledger_service.move_stock(
            session,
            lot_id=lot_id,
            from_location_id=source,
            to_location_id=target,
            qty=qty,
            movement_type=movement_type,
            reference_type=REF_TYPE,
            reference_id=head["id"],
            # each lot takes each way once
            idempotency_key=f"ecom-handover:{lot_id}:{source}:{target}",
            actor_id=actor.id,
            reason=f"E-Commerce goods {head['handover_no']} ({head['entry_date']:%d-%m-%Y})",
        )

    @staticmethod
    def _location(session: Session, key: str, default: str) -> UUID:
        found = repo.setting_location(session, key, default)
        if found is None:
            log.error("ecommerce_setting_location_invalid", key=key)
            raise ServiceUnavailable(
                f"System setting {key} does not name an active location", code="SETTING_INVALID"
            )
        return found

    @staticmethod
    def _ri_location(session: Session) -> UUID:
        found = repo.ri_location(session)
        if found is None:
            log.error("ecommerce_ri_store_missing")
            raise ServiceUnavailable(
                "System setting ecommerce_ri_store_code does not name an active Intermediate Store",
                code="ECOM_RI_STORE_MISSING",
            )
        return found

    def _command(
        self,
        actor: CurrentUser,
        idem: IdempotencyKey,
        day: date,
        work: Callable[[Session], None],
        *,
        status: int = 200,
    ) -> IdempotentResult:
        with self._uow.transaction(actor.id) as session:

            def run() -> tuple[int, dict[str, Any]]:
                work(session)
                return status, self._detail(session, actor, day).model_dump(mode="json")

            return run_idempotent(session, idem, actor.id, run)
