"""DEC-92 P4 (user spec + answers 2026-12-18): Mercury Extraction as a deferred ledger.

Pieces are booked by the store routing (sub-reason Mercury Extraction, mercury-bearing items):
they wait as PENDING per item type (sub-category, else category). Once an item type has at least
the threshold (setting mercury.batch_threshold, default 500) pending, the Intermediate Store RI
sends ONE batch with all of them (stock MERCURY_PENDING -> DEPT_PRODUCTION); Production
acknowledges it with the grams extracted; RI confirms the grams received (stock DEPT_PRODUCTION ->
SCRAP_DISPOSED). Grams are recorded, never stock. The ledger is never part of a goods-slip gate.
Every command is one transaction with an Idempotency-Key; the DB guards repeat the checks.
"""

from __future__ import annotations

from decimal import Decimal
from typing import Any
from uuid import UUID

import structlog
from sqlalchemy.orm import Session

from app.core.db import UnitOfWork
from app.core.errors import Conflict, NotFound, PermissionDenied
from app.core.idempotency import IdempotencyKey, IdempotentResult, run_idempotent
from app.core.permissions import EffectivePermissions
from app.core.security import CurrentUser
from app.modules.inventory import ledger_service
from app.modules.mercury_ledger import repository as repo
from app.modules.mercury_ledger.schemas import (
    AcknowledgeBatchIn,
    BatchOut,
    ItemTypeOut,
    LedgerOut,
    ReceiveBatchIn,
    SendBatchIn,
)
from app.modules.notifications import service as notifications

log = structlog.get_logger(__name__)

PENDING_LOCATION = "MERCURY_PENDING"
PRODUCTION_LOCATION = "DEPT_PRODUCTION"
DISPOSED_LOCATION = "SCRAP_DISPOSED"


def _can(user: CurrentUser, perms: EffectivePermissions, action: str) -> bool:
    return user.is_super_admin or perms.allows("mercury_ledger", action)


def _location(session: Session, code: str) -> dict[str, Any]:
    loc = ledger_service.get_location_by_code(session, code)
    if not loc:
        log.error("mercury_location_missing", location_code=code)
        raise Conflict(f"Inventory location {code} is not configured", code="LOCATION_NOT_FOUND")
    return loc


class MercuryLedgerService:
    def __init__(self, uow: UnitOfWork) -> None:
        self._uow = uow

    # --- read ---------------------------------------------------------------------------------
    def ledger(self, user: CurrentUser, perms: EffectivePermissions) -> LedgerOut:
        with self._uow.transaction(user.id) as session:
            return self._ledger(session, user, perms)

    def _ledger(
        self, session: Session, user: CurrentUser, perms: EffectivePermissions
    ) -> LedgerOut:
        limit = repo.threshold(session)
        grams = repo.grams_by_type(session)
        may_send = _can(user, perms, "create")
        types = [
            ItemTypeOut(
                **t,
                grams_extracted=grams.get(t["item_type_key"], (Decimal(0), Decimal(0)))[0],
                grams_received=grams.get(t["item_type_key"], (Decimal(0), Decimal(0)))[1],
                can_send=may_send and t["pending_qty"] >= limit and t["pending_qty"] > 0,
            )
            for t in repo.item_types(session)
        ]
        batches = [
            BatchOut(
                **b,
                can_acknowledge=b["status"] == "SENT" and _can(user, perms, "approve"),
                can_receive=b["status"] == "ACKNOWLEDGED" and may_send,
            )
            for b in repo.batches(session)
        ]
        return LedgerOut(
            threshold=limit,
            item_types=types,
            batches=batches,
            pending_qty=sum(t.pending_qty for t in types),
            sent_qty=sum(t.sent_qty for t in types),
            received_qty=sum(t.received_qty for t in types),
            grams_extracted=sum((t.grams_extracted for t in types), Decimal(0)),
            grams_received=sum((t.grams_received for t in types), Decimal(0)),
        )

    # --- send -----------------------------------------------------------------------------------
    def send(
        self,
        user: CurrentUser,
        perms: EffectivePermissions,
        payload: SendBatchIn,
        idem: IdempotencyKey,
    ) -> IdempotentResult:
        with self._uow.transaction(user.id) as session:
            return run_idempotent(
                session,
                idem,
                user.id,
                lambda: (201, self._send(session, user, perms, payload).model_dump(mode="json")),
            )

    def _send(
        self, session: Session, user: CurrentUser, perms: EffectivePermissions, payload: SendBatchIn
    ) -> LedgerOut:
        if not _can(user, perms, "create"):
            raise PermissionDenied(
                "Only the Intermediate Store RI sends a mercury extraction batch (DEC-92)"
            )
        pieces = repo.lock_pending(session, payload.item_type_key)
        pending = sum(int(p["qty"]) for p in pieces)
        limit = repo.threshold(session)
        if not pieces:
            raise NotFound("Nothing is pending for this item type", code="NOTHING_PENDING")
        label = str(pieces[0]["item_type_label"])
        if pending < limit:
            raise Conflict(
                f"{pending} pc(s) of {label} are pending; a batch needs {limit}",
                code="MERCURY_BELOW_THRESHOLD",
                details={"pending_qty": pending, "threshold": limit},
            )
        batch_no = repo.next_batch_no(session)
        batch_id = repo.insert_batch(
            session,
            batch_no=batch_no,
            item_type_key=payload.item_type_key,
            category_id=pieces[0]["category_id"],
            subcategory_id=pieces[0]["subcategory_id"],
            item_type_label=label,
            qty=pending,
            remarks=(payload.remarks or "").strip() or None,
        )
        repo.assign_pieces(session, batch_id, [p["id"] for p in pieces])
        src = _location(session, PENDING_LOCATION)
        dst = _location(session, PRODUCTION_LOCATION)
        for p in pieces:
            if p["lot_id"] is None:
                continue  # pragma: no cover - store routings always carry a lot
            ledger_service.move_stock(
                session,
                lot_id=p["lot_id"],
                from_location_id=src["id"],
                to_location_id=dst["id"],
                qty=int(p["qty"]),
                movement_type="ISSUE",
                reference_type="mercury_batches",
                reference_id=batch_id,
                idempotency_key=f"mercury-send:{batch_id}:{p['id']}",
                actor_id=user.id,
                reason=f"Mercury extraction batch {batch_no} ({label})",
            )
        notifications.publish(
            session,
            "MERCURY_BATCH_SENT",
            role_codes=["PRODUCTION_USER"],
            title=f"{batch_no}: {pending} pc(s) of {label} sent for mercury extraction",
            body="Acknowledge the batch with the grams of mercury extracted.",
            entity_type="mercury_batches",
            entity_id=batch_id,
        )
        log.info("mercury_batch_sent", batch_no=batch_no, item_type=label, qty=pending)
        return self._ledger(session, user, perms)

    # --- acknowledge (Production) ---------------------------------------------------------------
    def acknowledge(
        self,
        user: CurrentUser,
        perms: EffectivePermissions,
        batch_id: UUID,
        payload: AcknowledgeBatchIn,
        idem: IdempotencyKey,
    ) -> IdempotentResult:
        with self._uow.transaction(user.id) as session:
            return run_idempotent(
                session,
                idem,
                user.id,
                lambda: (
                    200,
                    self._acknowledge(session, user, perms, batch_id, payload).model_dump(
                        mode="json"
                    ),
                ),
            )

    def _acknowledge(
        self,
        session: Session,
        user: CurrentUser,
        perms: EffectivePermissions,
        batch_id: UUID,
        payload: AcknowledgeBatchIn,
    ) -> LedgerOut:
        if not _can(user, perms, "approve"):
            raise PermissionDenied("Production acknowledges a mercury extraction batch (DEC-92)")
        batch = repo.lock_batch(session, batch_id)
        if not batch:
            raise NotFound("Mercury extraction batch not found", code="BATCH_NOT_FOUND")
        if batch["status"] != "SENT":
            raise Conflict(
                f"{batch['batch_no']} is {batch['status']}; it was already acknowledged",
                code="INVALID_BATCH_STATUS",
            )
        repo.acknowledge(session, batch_id, payload.grams_extracted, payload.remarks)
        notifications.publish(
            session,
            "MERCURY_BATCH_ACKNOWLEDGED",
            role_codes=["ISTORE_RI"],
            title=f"{batch['batch_no']}: {payload.grams_extracted} g of mercury extracted",
            body="Confirm how much mercury you received.",
            entity_type="mercury_batches",
            entity_id=batch_id,
        )
        log.info(
            "mercury_batch_acknowledged",
            batch_no=batch["batch_no"],
            grams=str(payload.grams_extracted),
        )
        return self._ledger(session, user, perms)

    # --- receive (RI) ---------------------------------------------------------------------------
    def receive(
        self,
        user: CurrentUser,
        perms: EffectivePermissions,
        batch_id: UUID,
        payload: ReceiveBatchIn,
        idem: IdempotencyKey,
    ) -> IdempotentResult:
        with self._uow.transaction(user.id) as session:
            return run_idempotent(
                session,
                idem,
                user.id,
                lambda: (
                    200,
                    self._receive(session, user, perms, batch_id, payload).model_dump(mode="json"),
                ),
            )

    def _receive(
        self,
        session: Session,
        user: CurrentUser,
        perms: EffectivePermissions,
        batch_id: UUID,
        payload: ReceiveBatchIn,
    ) -> LedgerOut:
        if not _can(user, perms, "create"):
            raise PermissionDenied(
                "The Intermediate Store RI confirms the mercury received (DEC-92)"
            )
        batch = repo.lock_batch(session, batch_id)
        if not batch:
            raise NotFound("Mercury extraction batch not found", code="BATCH_NOT_FOUND")
        if batch["status"] != "ACKNOWLEDGED":
            raise Conflict(
                f"{batch['batch_no']} is {batch['status']}; Production acknowledges it first",
                code="INVALID_BATCH_STATUS",
            )
        repo.receive(session, batch_id, payload.grams_received, payload.remarks)
        src = _location(session, PRODUCTION_LOCATION)
        dst = _location(session, DISPOSED_LOCATION)
        for p in repo.batch_pieces(session, batch_id):
            if p["lot_id"] is None:
                continue  # pragma: no cover - store routings always carry a lot
            ledger_service.move_stock(
                session,
                lot_id=p["lot_id"],
                from_location_id=src["id"],
                to_location_id=dst["id"],
                qty=int(p["qty"]),
                movement_type="DISPOSE",
                reference_type="mercury_batches",
                reference_id=batch_id,
                idempotency_key=f"mercury-done:{batch_id}:{p['id']}",
                actor_id=user.id,
                reason=f"Mercury extracted: batch {batch['batch_no']} disposed",
            )
        log.info(
            "mercury_batch_received",
            batch_no=batch["batch_no"],
            grams_extracted=str(batch["grams_extracted"]),
            grams_received=str(payload.grams_received),
        )
        return self._ledger(session, user, perms)
