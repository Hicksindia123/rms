"""DEC-92 (user spec + answers 2026-12-18): Allowed / Not Allowed by the Intermediate Store RI.

Right after the categorisation lock of a Replacement goods slip (goods_slips.verdict_required),
RI decides for every live item line and condition split how many pieces are Allowed and how many
Not Allowed, and finalises it in ONE command (Idempotency-Key, one transaction): the verdict lines
are replaced and the goods slip stamped (verdict_finalised_at / _by). This is a HARD GATE: the
transfer slip service (and the DB trigger transfer_slip_gs_verdict_gate) refuse a goods slip
without a complete verdict. A Management post-lock edit that changes a split makes the verdict
stale (gs_verdict_complete is false again) until RI finalises again. The labels come from the
setting store_analysis.verdicts (rule e). DB guards repeat every check (CLAUDE.md c).
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

import structlog
from pydantic import ValidationError as PydanticValidationError
from sqlalchemy.orm import Session

from app.core.db import UnitOfWork
from app.core.errors import Conflict, NotFound, PermissionDenied, ValidationFailed
from app.core.idempotency import IdempotencyKey, IdempotentResult, run_idempotent
from app.core.permissions import EffectivePermissions, effective_permissions
from app.core.security import CurrentUser
from app.modules.goods_slips import service as gs_service
from app.modules.item_verdicts import repository as repo
from app.modules.item_verdicts.schemas import (
    FinaliseIn,
    GsVerdictOut,
    VerdictLabelsOut,
    VerdictLineOut,
)

log = structlog.get_logger(__name__)

PENDING = "PENDING_TRANSFER_SLIP"
VERDICTS_SETTING = "store_analysis.verdicts"


def _labels(session: Session) -> VerdictLabelsOut:
    raw = repo.get_setting(session, VERDICTS_SETTING)
    try:
        return VerdictLabelsOut(
            allowed=str(raw["allowed"]["label"]), not_allowed=str(raw["not_allowed"]["label"])
        )
    except (TypeError, KeyError, PydanticValidationError):
        log.error("verdict_labels_setting_invalid", key=VERDICTS_SETTING, value=raw)
        raise Conflict(
            f"System setting '{VERDICTS_SETTING}' is missing or invalid",
            code="SETTING_INVALID",
            details={"key": VERDICTS_SETTING},
        ) from None


def may_decide(user: CurrentUser, perms: EffectivePermissions) -> bool:
    return user.is_super_admin or perms.allows("item_verdicts", "create")


def handles_party_actions(session: Session, user: CurrentUser) -> bool:
    """DEC-92 (P2b): the Intermediate Store RI handles the party's objections (a new piece or a
    Credit Note for Management) for ANY item of a goods slip, whichever store holds it."""
    if user.is_super_admin:
        return True
    perms = effective_permissions(session, user.id, is_super_admin=user.is_super_admin)
    return perms.allows("item_verdicts", "create")


def incomplete_gs_nos(session: Session, gs_ids: list[UUID]) -> list[str]:
    """For the transfer slip service: goods slips that still wait for RI's verdict."""
    return repo.incomplete_gs_nos(session, gs_ids)


def verdict_states(session: Session, gs_ids: list[UUID]) -> dict[UUID, tuple[bool, bool]]:
    """For the transfer slip list: gs_id -> (needs a verdict, verdict complete)."""
    return repo.verdict_states(session, gs_ids)


def verdict_by_item(session: Session, gs_id: UUID) -> dict[UUID, tuple[int, int]]:
    """For the store analysis: RI's (Allowed, Not Allowed) pieces per item; empty = no verdict."""
    return repo.verdict_by_item(session, gs_id)


def check_store_not_allowed(
    *, where: str, verdict_na: int, decided: int, not_allowed: int, locked: int, label: str
) -> None:
    """DEC-92: the store analysis keeps RI's verdict on the pieces it decides. RI's Not Allowed
    pieces stay Not Allowed as far as pieces are left (the DB checks this bound too); Allowed
    pieces only become Not Allowed when they came back Non-Working (DEC-78 lock). Party
    objections change a verdict through Management (DEC-70/75), not here."""
    lower = min(verdict_na, decided)
    upper = max(verdict_na, locked)
    if not_allowed < lower or not_allowed > upper:
        expected = str(lower) if lower == upper else f"{lower} to {upper}"
        raise ValidationFailed(
            f"{where}: the Intermediate Store RI decided {verdict_na} pc(s) {label}; the "
            f"analysis must keep {expected} pc(s) {label} (it has {not_allowed}). A party "
            "objection goes to Management.",
            code="VERDICT_NOT_KEPT",
            details={"verdict_not_allowed": verdict_na, "not_allowed": not_allowed},
        )


class ItemVerdictService:
    def __init__(self, uow: UnitOfWork) -> None:
        self._uow = uow

    def get(self, user: CurrentUser, perms: EffectivePermissions, gs_id: UUID) -> GsVerdictOut:
        with self._uow.transaction(user.id) as session:
            gs_service.get_visible_goods_slip(session, user, perms, gs_id)
            return self._view(session, user, perms, gs_id)

    def _view(
        self, session: Session, user: CurrentUser, perms: EffectivePermissions, gs_id: UUID
    ) -> GsVerdictOut:
        gs = repo.gs_header(session, gs_id)
        if gs is None:
            raise NotFound(f"Goods slip {gs_id} not found", code="GS_NOT_FOUND")
        lines = [VerdictLineOut.model_validate(r) for r in repo.verdict_lines(session, gs_id)]
        complete = bool(gs["verdict_required"]) and repo.verdict_complete(session, gs_id)
        decided = [ln for ln in lines if ln.not_allowed_qty is not None]
        return GsVerdictOut(
            gs_id=gs["id"],
            gs_no=gs["gs_no"],
            status=gs["status"],
            party_name=gs.get("party_name"),
            verdict_required=bool(gs["verdict_required"]),
            finalised=complete,
            finalised_at=gs["verdict_finalised_at"] if complete else None,
            finalised_by_name=gs["verdict_finalised_by_name"] if complete else None,
            can_edit=bool(gs["verdict_required"])
            and gs["status"] == PENDING
            and may_decide(user, perms)
            and not repo.items_on_live_slips(session, gs_id),
            labels=_labels(session),
            lines=lines,
            total_qty=sum(ln.qty for ln in lines),
            allowed_qty=sum(ln.allowed_qty or 0 for ln in decided),
            not_allowed_qty=sum(ln.not_allowed_qty or 0 for ln in decided),
        )

    def finalise(
        self,
        user: CurrentUser,
        perms: EffectivePermissions,
        gs_id: UUID,
        payload: FinaliseIn,
        idem: IdempotencyKey,
    ) -> IdempotentResult:
        with self._uow.transaction(user.id) as session:
            return run_idempotent(
                session,
                idem,
                user.id,
                lambda: (200, self._finalise(session, user, perms, gs_id, payload)),
            )

    def _finalise(
        self,
        session: Session,
        user: CurrentUser,
        perms: EffectivePermissions,
        gs_id: UUID,
        payload: FinaliseIn,
    ) -> dict[str, Any]:
        if not may_decide(user, perms):
            raise PermissionDenied(
                "Only the Intermediate Store RI decides Allowed / Not Allowed (DEC-92)"
            )
        gs = gs_service.lock_goods_slip(session, gs_id)
        gs_service.get_visible_goods_slip(session, user, perms, gs_id)
        head = repo.gs_header(session, gs_id)
        if head is None:  # pragma: no cover - lock_goods_slip raised already
            raise NotFound(f"Goods slip {gs_id} not found", code="GS_NOT_FOUND")
        if not head["verdict_required"]:
            raise Conflict(
                f"Goods slip {head['gs_no']} needs no Allowed / Not Allowed verdict",
                code="VERDICT_NOT_REQUIRED",
            )
        if gs["status"] != PENDING:
            raise Conflict(
                f"Goods slip {head['gs_no']} is not waiting for its transfer slip "
                f"(status {gs['status']}); its verdict cannot change",
                code="GS_NOT_PENDING_TRANSFER_SLIP",
            )
        if repo.items_on_live_slips(session, gs_id):
            raise Conflict(
                f"Goods slip {head['gs_no']} already has items on a live transfer slip",
                code="ON_TRANSFER_SLIP",
            )

        todo = {
            (r["gs_item_id"], r["condition_field_id"]): r
            for r in repo.verdict_lines(session, gs_id)
        }
        seen: set[tuple[UUID, UUID | None]] = set()
        for line in payload.lines:
            key = (line.gs_item_id, line.condition_field_id)
            row = todo.get(key)
            if row is None:
                raise ValidationFailed(
                    "A verdict names an item / condition that is not a current line of "
                    f"{head['gs_no']}",
                    code="VERDICT_LINE_UNKNOWN",
                    details={
                        "gs_item_id": str(line.gs_item_id),
                        "condition_field_id": str(line.condition_field_id)
                        if line.condition_field_id
                        else None,
                    },
                )
            if key in seen:
                raise ValidationFailed(
                    f"Item #{row['line_no']} is listed more than once", code="DUPLICATE_LINE"
                )
            seen.add(key)
            if line.not_allowed_qty > row["qty"]:
                raise ValidationFailed(
                    f"Item #{row['line_no']} {row['product_name']}: Not Allowed "
                    f"{line.not_allowed_qty} pc(s) is more than its {row['qty']} pc(s)",
                    code="VERDICT_QTY_TOO_HIGH",
                    details={"line_no": row["line_no"], "qty": row["qty"]},
                )
        missing = sorted({r["line_no"] for k, r in todo.items() if k not in seen})
        if missing:
            raise ValidationFailed(
                "Every item needs Allowed / Not Allowed; missing item(s) "
                + ", ".join(f"#{n}" for n in missing),
                code="LINES_MISSING",
                details={"line_nos": missing},
            )

        repo.delete_verdicts(session, gs_id)
        for line in payload.lines:
            row = todo[(line.gs_item_id, line.condition_field_id)]
            repo.insert_verdict(
                session,
                gs_id=gs_id,
                gs_item_id=line.gs_item_id,
                condition_field_id=line.condition_field_id,
                condition_code=row["condition_code"],
                condition_label=row["condition_label"],
                qty=int(row["qty"]),
                not_allowed_qty=line.not_allowed_qty,
            )
        repo.stamp_finalised(session, gs_id, user.id)
        log.info(
            "item_verdict_finalised",
            gs_id=str(gs_id),
            gs_no=head["gs_no"],
            lines=len(payload.lines),
            not_allowed=sum(ln.not_allowed_qty for ln in payload.lines),
        )
        return self._view(session, user, perms, gs_id).model_dump(mode="json")
