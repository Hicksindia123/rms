"""E-Commerce settlement after the E-Commerce Executive (DEC-102; user request + answers
2026-12-28; supersedes the DEC-76 unboxing / action sheet / store acknowledgement).

Only the executive's portal resolution decides the money:
* FREE_REPLACEMENT  nothing further (no credit note, ever);
* REFUND            E-Commerce Accounts issues ONE credit note per order (qty = the executive's
                    refund qty) as soon as the resolution is recorded - it does not wait for the
                    goods.

Intermediate Store RI (setting ecommerce_ri_store_code) handles every e-commerce piece:
* receipt   RI receives returns the executive finished (PENDING_UNBOXING): the pieces of our
            products go into RI's stock location (RECEIPT through rms_move_stock, rule f) and the
            E-Commerce ledger; a "different product" is wastage at once (not stocked).
* ledger    From the ledger RI sends pieces to repair (a department location), records them
            back (OK -> RI, scrap -> wastage), issues pieces to the store (setting
            ecommerce_issue_location_code) or books wastage. Balances never go negative.
* close     A return is CLOSED when RI holds none of its pieces (none at repair) and a refund
            has its credit note.

Enforced here AND by the DB (migration 20261228000200: ecommerce_ri_movements_guard,
ecommerce_refund_credit_notes_guard, ecommerce_returns_guard). DEC-51: no ownership lock.
Commands are idempotent on `Idempotency-Key` (G-16).
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import date
from typing import Any
from uuid import UUID

import structlog
from pydantic import BaseModel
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
from app.modules.ecommerce_settlement import repository as repo
from app.modules.ecommerce_settlement.schemas import (
    ItemSettlementOut,
    LedgerLineOut,
    LedgerMovementOut,
    LedgerProductOut,
    LocationOut,
    RefundCnOut,
    RefundListOut,
    RefundRowOut,
    RepairAtOut,
    ReturnSettlementOut,
    RiLedgerOut,
    RiMoveIn,
    RiReceiptQueueOut,
    RiReceiptRowOut,
    RiReceiveIn,
    RiReceiveOut,
    RiRepairBackIn,
)
from app.modules.inventory import ledger_service
from app.modules.marketplace.schemas import (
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

log = structlog.get_logger(__name__)

SET_RETURN_STATUS = "ECOM_RETURN_STATUS"
REFUND = "REFUND"  # the only resolution that needs a credit note (user spec 2026-11-26 / 12-28)

ISSUE_LOCATION_KEY, ISSUE_LOCATION_DEFAULT = "ecommerce_issue_location_code", "MAIN_STORE"
WASTAGE_LOCATION_KEY, WASTAGE_LOCATION_DEFAULT = "ecommerce_wastage_location_code", "REJECTED_HOLD"
DEFAULT_REPAIR_LOCATIONS = ("DEPT_TECHNICIAN_REPAIR", "DEPT_REPACKAGING")
REF_TYPE = "ECOM_RETURN"
LIST_LIMIT = 300


def cn_qty_for(resolution_code: str | None, resolution_qty: int | None) -> int:
    """Qty Issue CN: a refund gets a credit note for the executive's qty; a free replacement
    none."""
    return int(resolution_qty or 0) if resolution_code == REFUND else 0


def _labels(session: Session, set_code: str) -> dict[str, str]:
    return {o["code"]: o["label"] for o in repo.options(session, set_code, include_inactive=True)}


class EcommerceSettlementService:
    def __init__(self, uow: UnitOfWork) -> None:
        self._uow = uow

    # ================================================================ configuration ==========
    def _ri_store(self, session: Session) -> dict[str, Any]:
        store = repo.ri_store(session)
        if store is None:
            log.error("ecommerce_ri_store_missing")
            raise ServiceUnavailable(
                "System setting ecommerce_ri_store_code does not name an active Intermediate Store",
                code="ECOM_RI_STORE_MISSING",
            )
        return store

    def _setting_location(self, session: Session, key: str, default: str) -> dict[str, Any]:
        loc = repo.setting_location(session, key, default)
        if loc is None:
            log.error("ecommerce_setting_location_invalid", key=key)
            raise ServiceUnavailable(
                f"System setting {key} does not name an active location",
                code="SETTING_INVALID",
                details={"key": key},
            )
        return loc

    def _repair_locations(self, session: Session) -> list[dict[str, Any]]:
        value = repo.get_setting(session, "ecommerce_repair_location_codes")
        codes = (
            [c for c in value if isinstance(c, str)]
            if isinstance(value, list)
            else list(DEFAULT_REPAIR_LOCATIONS)
        )
        rows = {r["code"]: r for r in repo.locations_by_codes(session, codes)}
        # Configuration order; only active department (TECHNICIAN) locations are offered.
        return [
            rows[c]
            for c in codes
            if c in rows and rows[c]["is_active"] and rows[c]["location_class"] == "TECHNICIAN"
        ]

    def _require_ri_user(self, session: Session, actor: CurrentUser) -> dict[str, Any]:
        store = self._ri_store(session)
        if not repo.user_acts_for_store(session, actor.id, store["id"]):
            raise PermissionDenied(
                f"Only a user of {store['name']} handles E-Commerce goods (DEC-102)",
                code="ECOM_RI_USER_REQUIRED",
            )
        return store

    # ================================================================ RI receipt =============
    def receipt_queue(self, actor: CurrentUser) -> RiReceiptQueueOut:
        with self._uow.transaction(actor.id) as session:
            store = repo.ri_store(session)
            return RiReceiptQueueOut(
                store_name=store["name"] if store else None,
                rows=[RiReceiptRowOut(**r) for r in repo.receipt_rows(session, limit=LIST_LIMIT)],
            )

    def receive(
        self, actor: CurrentUser, payload: RiReceiveIn, idem: IdempotencyKey
    ) -> IdempotentResult:
        return self._command(actor, idem, 201, lambda s: self._receive(s, actor, payload))

    def _receive(self, session: Session, actor: CurrentUser, payload: RiReceiveIn) -> RiReceiveOut:
        store = self._require_ri_user(session, actor)
        ids = list(dict.fromkeys(payload.return_ids))
        lines = repo.lock_returns(session, ids)
        by_return: dict[UUID, list[dict[str, Any]]] = {}
        for ln in lines:
            by_return.setdefault(ln["return_id"], []).append(ln)
        missing = [str(i) for i in ids if i not in by_return]
        if missing:
            raise NotFound("E-Commerce Return not found", details={"return_ids": missing})
        waiting = [
            rows[0]["return_no"]
            for rows in by_return.values()
            if rows[0]["status"] != "PENDING_UNBOXING"
        ]
        if waiting:
            raise Conflict(
                f"Not waiting for the RI receipt: {', '.join(waiting)}",
                code="ECOM_NOT_AWAITING_RECEIPT",
                details={"returns": waiting},
            )
        pieces = wastage = 0
        for rid in ids:
            rows = by_return[rid]
            good_total = wastage_total = cn_total = 0
            for ln in rows:
                cn = cn_qty_for(ln["resolution_code"], ln["resolution_qty"])
                good = int(ln["qty"]) if ln["product_id"] is not None else 0
                waste = 0 if ln["product_id"] is not None else int(ln["qty"])
                repo.set_item_received(
                    session, ln["item_id"], good_qty=good, wastage_qty=waste, cn_qty=cn
                )
                good_total += good
                wastage_total += waste
                cn_total += cn
            repo.set_return_received(
                session,
                rid,
                good_qty=good_total,
                wastage_qty=wastage_total,
                cn_qty=cn_total,
                by=actor.id,
            )
            for ln in rows:
                if ln["product_id"] is not None:
                    self._stock_in(session, actor, store, ln)
            repo.insert_event(
                session,
                rid,
                "RI_RECEIVED",
                from_status="PENDING_UNBOXING",
                to_status="UNBOXED",
                details={"store": store["name"], "pieces": good_total, "wastage": wastage_total},
            )
            pieces += good_total
            wastage += wastage_total
            self._close_if_settled(session, rid)
        received = [by_return[rid][0]["return_no"] for rid in ids]
        log.info("ecommerce_ri_received", returns=len(ids), pieces=pieces, wastage=wastage)
        return RiReceiveOut(received=received, pieces=pieces, wastage=wastage)

    def _stock_in(
        self, session: Session, actor: CurrentUser, store: dict[str, Any], ln: dict[str, Any]
    ) -> None:
        """Every piece of one product line into RI's stock location and its ledger (rule f)."""
        rid: UUID = ln["return_id"]
        item_id = ledger_service.create_stock_item(
            session, item_kind="FINISHED_GOOD", product_id=ln["product_id"], created_by=actor.id
        )
        lot = ledger_service.create_stock_lot(
            session,
            stock_item_id=item_id,
            condition_class="AS_RECEIVED",
            source_condition_code="RI_RECEIPT",
            created_by=actor.id,
            ecommerce_return_id=rid,
        )
        movement = ledger_service.move_stock(
            session,
            lot_id=lot,
            from_location_id=None,
            to_location_id=store["location_id"],
            qty=int(ln["qty"]),
            movement_type="RECEIPT",
            reference_type=REF_TYPE,
            reference_id=rid,
            idempotency_key=f"ecom-ri-receipt:{ln['item_id']}",
            actor_id=actor.id,
            reason=f"E-Commerce Return {ln['return_no']}: received by {store['name']}",
        )
        repo.insert_ledger(
            session,
            return_id=rid,
            item_id=ln["item_id"],
            product_id=ln["product_id"],
            kind="RECEIVED",
            qty=int(ln["qty"]),
            location_id=None,
            lot_id=lot,
            movement_id=movement,
            note=None,
        )

    # ================================================================ RI ledger ==============
    def ledger(self, actor: CurrentUser, *, open_only: bool, can_act: bool) -> RiLedgerOut:
        with self._uow.transaction(actor.id) as session:
            store = repo.ri_store(session)
            lines = repo.ledger_lines(session, open_only=open_only, limit=LIST_LIMIT)
            repairs: dict[UUID, list[RepairAtOut]] = {}
            for r in repo.repairs_at(session, [ln["item_id"] for ln in lines]):
                repairs.setdefault(r.pop("item_id"), []).append(RepairAtOut(**r))
            issue = repo.setting_location(session, ISSUE_LOCATION_KEY, ISSUE_LOCATION_DEFAULT)
            waste = repo.setting_location(session, WASTAGE_LOCATION_KEY, WASTAGE_LOCATION_DEFAULT)
            acts = (
                store is not None
                and can_act
                and repo.user_acts_for_store(session, actor.id, store["id"])
            )
            return RiLedgerOut(
                store_name=store["name"] if store else None,
                issue_location_name=issue["name"] if issue else None,
                wastage_location_name=waste["name"] if waste else None,
                repair_locations=[
                    LocationOut(id=r["id"], code=r["code"], name=r["name"])
                    for r in self._repair_locations(session)
                ],
                can_act=acts,
                products=[LedgerProductOut(**p) for p in repo.ledger_products(session)],
                lines=[LedgerLineOut(**ln, repairs=repairs.get(ln["item_id"], [])) for ln in lines],
            )

    def _line_out(self, session: Session, item_id: UUID) -> LedgerLineOut:
        ln = repo.ledger_line(session, item_id)
        if ln is None:  # pragma: no cover - just acted on it
            raise NotFound("Ledger line not found")
        rep = [
            RepairAtOut(**{k: v for k, v in r.items() if k != "item_id"})
            for r in repo.repairs_at(session, [item_id])
        ]
        return LedgerLineOut(**ln, repairs=rep)

    def _locked_line(
        self, session: Session, actor: CurrentUser, item_id: UUID
    ) -> tuple[dict[str, Any], dict[str, Any]]:
        store = self._require_ri_user(session, actor)
        brief = repo.ledger_line(session, item_id)
        if brief is None:
            raise NotFound(
                "This product line is not in the E-Commerce ledger", code="ECOM_LEDGER_LINE"
            )
        ret = repo.get_return_brief(session, brief["return_id"], for_update=True)
        if ret is None or ret["status"] != "UNBOXED":
            raise Conflict("The return is closed: its pieces left RI", code="ECOM_INVALID_STATE")
        line = repo.ledger_line(session, item_id)  # balances after the lock
        assert line is not None  # noqa: S101 - read above under the same transaction
        return store, {**line, "return_status": ret["status"]}

    def move(
        self, actor: CurrentUser, item_id: UUID, payload: RiMoveIn, idem: IdempotencyKey
    ) -> IdempotentResult:
        def run(session: Session) -> BaseModel:
            store, line = self._locked_line(session, actor, item_id)
            if payload.qty > int(line["at_ri"]):
                raise ValidationFailed(
                    f"Only {line['at_ri']} piece(s) of this line are at {store['name']}",
                    code="ECOM_RI_BALANCE",
                    details={"qty": [f"At most {line['at_ri']}"]},
                )
            note = (payload.note or "").strip() or None
            location: dict[str, Any]
            if payload.action == "TO_REPAIR":
                offered = {r["id"]: r for r in self._repair_locations(session)}
                if payload.location_id is None or payload.location_id not in offered:
                    raise ValidationFailed(
                        "Choose the repair department",
                        code="ECOM_REPAIR_LOCATION",
                        details={"location_id": ["Choose an offered repair department"]},
                    )
                location, kind = offered[payload.location_id], "TO_REPAIR"
                reason = f"to repair ({location['name']})"
            else:
                if payload.location_id is not None:
                    raise ValidationFailed(
                        "Only a repair names a department",
                        details={"location_id": ["Leave empty"]},
                    )
                if payload.action == "ISSUE_TO_STORE":
                    location = self._setting_location(
                        session, ISSUE_LOCATION_KEY, ISSUE_LOCATION_DEFAULT
                    )
                    kind, reason = "ISSUED_TO_STORE", f"issued to {location['name']}"
                else:
                    location = self._setting_location(
                        session, WASTAGE_LOCATION_KEY, WASTAGE_LOCATION_DEFAULT
                    )
                    kind, reason = "WASTAGE", "wastage"
            movement = ledger_service.move_stock(
                session,
                lot_id=line["lot_id"],
                from_location_id=store["location_id"],
                to_location_id=location["id"],
                qty=payload.qty,
                movement_type="TRANSFER_IN",
                reference_type=REF_TYPE,
                reference_id=line["return_id"],
                idempotency_key=f"ecom-ri:{item_id}:{kind}:{idem.key}",
                actor_id=actor.id,
                reason=f"E-Commerce Return {line['return_no']}: {reason}",
            )
            repo.insert_ledger(
                session,
                return_id=line["return_id"],
                item_id=item_id,
                product_id=line["product_id"],
                kind=kind,
                qty=payload.qty,
                location_id=location["id"] if kind == "TO_REPAIR" else None,
                lot_id=line["lot_id"],
                movement_id=movement,
                note=note,
            )
            repo.insert_event(
                session,
                line["return_id"],
                f"RI_{kind}",
                from_status="UNBOXED",
                to_status="UNBOXED",
                details={
                    "product": line["product_text"],
                    "qty": payload.qty,
                    "to": location["name"],
                },
            )
            log.info("ecommerce_ri_move", kind=kind, qty=payload.qty, return_no=line["return_no"])
            self._close_if_settled(session, line["return_id"])
            return self._line_out(session, item_id)

        return self._command(actor, idem, 200, run)

    def repair_back(
        self, actor: CurrentUser, item_id: UUID, payload: RiRepairBackIn, idem: IdempotencyKey
    ) -> IdempotentResult:
        def run(session: Session) -> BaseModel:
            store, line = self._locked_line(session, actor, item_id)
            at = next(
                (
                    r
                    for r in repo.repairs_at(session, [item_id])
                    if r["location_id"] == payload.location_id
                ),
                None,
            )
            total = payload.qty_ok + payload.qty_scrap
            if at is None:
                raise ValidationFailed(
                    "No pieces of this line are at that repair department",
                    code="ECOM_RI_BALANCE",
                    details={"location_id": ["Nothing at this department"]},
                )
            if total == 0 or total > int(at["qty"]):
                raise ValidationFailed(
                    f"OK + scrap must be 1 to {at['qty']} (the pieces at {at['location_name']})",
                    code="ECOM_RI_BALANCE",
                    details={"qty_ok": [f"OK + scrap between 1 and {at['qty']}"]},
                )
            note = (payload.note or "").strip() or None
            wastage_loc = (
                self._setting_location(session, WASTAGE_LOCATION_KEY, WASTAGE_LOCATION_DEFAULT)
                if payload.qty_scrap
                else None
            )
            for kind, qty, to_loc, why in (
                (
                    "REPAIR_OK",
                    payload.qty_ok,
                    store["location_id"],
                    f"back from repair to {store['name']}",
                ),
                (
                    "REPAIR_SCRAP",
                    payload.qty_scrap,
                    wastage_loc["id"] if wastage_loc else None,
                    "scrap after repair",
                ),
            ):
                if qty <= 0 or to_loc is None:
                    continue
                movement = ledger_service.move_stock(
                    session,
                    lot_id=line["lot_id"],
                    from_location_id=payload.location_id,
                    to_location_id=to_loc,
                    qty=qty,
                    movement_type="TRANSFER_IN",
                    reference_type=REF_TYPE,
                    reference_id=line["return_id"],
                    idempotency_key=f"ecom-ri:{item_id}:{kind}:{idem.key}",
                    actor_id=actor.id,
                    reason=f"E-Commerce Return {line['return_no']}: {why}",
                )
                repo.insert_ledger(
                    session,
                    return_id=line["return_id"],
                    item_id=item_id,
                    product_id=line["product_id"],
                    kind=kind,
                    qty=qty,
                    location_id=payload.location_id,
                    lot_id=line["lot_id"],
                    movement_id=movement,
                    note=note,
                )
            repo.insert_event(
                session,
                line["return_id"],
                "RI_REPAIR_BACK",
                from_status="UNBOXED",
                to_status="UNBOXED",
                details={
                    "product": line["product_text"],
                    "department": at["location_name"],
                    "qty_ok": payload.qty_ok,
                    "qty_scrap": payload.qty_scrap,
                },
            )
            self._close_if_settled(session, line["return_id"])
            return self._line_out(session, item_id)

        return self._command(actor, idem, 200, run)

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
        def issue(session: Session, sheet: PreparationOut) -> None:
            MarketplaceService.issue(session, sheet, payload)
            repo.insert_event(
                session,
                return_id,
                "CN_ISSUED",
                from_status=sheet.status,
                to_status=sheet.status,
                details={
                    "cn_no": payload.cn_no.strip(),
                    "qty": sum(i.refund_qty for i in sheet.items),
                    "value": str(payload.expected_total),
                },
            )
            log.info("ecommerce_refund_cn_issued", return_no=sheet.return_no)
            self._close_if_settled(session, return_id)

        return self._on_sheet(actor, return_id, idem, issue)

    # ================================================================ read model =============
    @staticmethod
    def settlement_for_return(session: Session, return_id: UUID) -> ReturnSettlementOut | None:
        """Read model for the E-Commerce Return detail (called by EcommerceReturnService)."""
        row = repo.return_settlement(session, return_id)
        cn = repo.refund_credit_note(session, return_id)
        if row is None or (row["received_at"] is None and cn is None):
            return None
        moves: dict[UUID, list[LedgerMovementOut]] = {}
        for m in repo.movements_for_return(session, return_id):
            moves.setdefault(m.pop("item_id"), []).append(LedgerMovementOut(**m))
        return ReturnSettlementOut(
            **row,
            refund_qty=repo.refund_qty(session, return_id),
            credit_note=RefundCnOut(**cn) if cn else None,
            items=[
                ItemSettlementOut(**i, movements=moves.get(i["item_id"], []))
                for i in repo.item_settlements(session, return_id)
            ],
        )

    # ================================================================ internals ==============
    def _close_if_settled(self, session: Session, return_id: UUID) -> None:
        ret = repo.get_return_brief(session, return_id, for_update=True)
        if ret is None or ret["status"] != "UNBOXED" or not repo.return_settled(session, return_id):
            return
        repo.close_return(session, return_id)
        repo.insert_event(session, return_id, "CLOSED", from_status="UNBOXED", to_status="CLOSED")
        log.info("ecommerce_return_closed", return_id=str(return_id))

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
