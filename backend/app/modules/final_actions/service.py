"""RM Final Actions and the "Replacement Slip - A/c Actions" (change plan 2026-11-12 Phase 7;
AMD-16, AMD-17; DEC-41, DEC-45, DEC-46; G-18, G-20, G-21).

* Save: per item the RM splits the qty available for action (counted - at departments) across the
  actions allowed by the product's resolved ACTION profile. G-21: Σ action qty = available qty.
  Every save is a new revision (rm_item_actions, insert-only history; G-18 label snapshots).
  Revising finalised actions needs a reason and supersedes the current slip (Accounts notified).
* Finalise: nothing may remain at a department (so the actions cover the full counted qty); a
  server-side PDF is rendered from the published AC_ACTIONS_SLIP template (DEC-41), stored as a
  GENERATED_PDF attachment and recorded as a new slip version; ACCOUNTS is notified (rule-driven).
* Print: any version can be printed again at any time; every print is logged (print_logs).

Save and finalise run in one transaction each and are idempotent on `Idempotency-Key` (G-16).
The DB enforces G-21 / G-20 again (triggers + validate functions), so no path can bypass them.
"""

from __future__ import annotations

import hashlib
import uuid
from collections.abc import Callable
from datetime import date, datetime
from typing import Any
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import structlog
from pydantic import ValidationError as PydanticValidationError
from sqlalchemy.orm import Session

from app.core.db import UnitOfWork
from app.core.errors import (
    Conflict,
    NotFound,
    PermissionDenied,
    ServiceUnavailable,
    SystemGuardViolation,
    ValidationFailed,
)
from app.core.idempotency import IdempotencyKey, IdempotentResult, run_idempotent
from app.core.permissions import EffectivePermissions
from app.core.security import CurrentUser
from app.modules.ac_entry import service as ac_entry_service
from app.modules.attachments.service import signed_url_ttl
from app.modules.department_routing.service import department_routing_service
from app.modules.final_actions import repository as repo
from app.modules.final_actions.schemas import (
    AcSlipActionTotal,
    AcSlipPrintOut,
    AcSlipVersion,
    CsrIssueToStoreIn,
    FinalActionAllocation,
    FinalActionGroup,
    FinalActionLine,
    FinalActionOption,
    FinalActionRevision,
    FinalActionRevisionLine,
    FinalActionsState,
    FinaliseFinalActionsIn,
    IssueToStoreLineIn,
    ItemConditionQty,
    ManagementApprovalRequestIn,
    ManagementApprovalRequestOut,
    ManagementLineIn,
    ManagementRequestLineOut,
    OutcomeQty,
    ProposalOptionOut,
    SaveFinalActionsIn,
    SendableDecisionOut,
    StoreAnalysisGroupOut,
    StoreAnalysisGsOut,
    StoreAnalysisItemOut,
    StoreAnalysisQueueRowOut,
    StoreAnalysisStoreOut,
    StoreAnalysisSubmitIn,
    VerdictsOut,
)
from app.modules.goods_slips import service as gs_service
from app.modules.inventory import ledger_service
from app.modules.item_verdicts import service as verdict_service
from app.modules.management_approval import service as management_approval
from app.modules.notifications import service as notifications
from app.shared.branding import template_logo
from app.shared.pdf import (
    SlipColumn,
    SlipDocument,
    SlipField,
    SlipSection,
    SlipSignature,
    SlipTable,
    render_slip_pdf,
)
from app.shared.storage import Bucket, StorageService, build_object_path

log = structlog.get_logger("rms.final_actions")

HELD_STATUS = "HELD_AT_INTERMEDIATE_STORE"
# DEC-57: statuses in which a Pending re-action round (round >= 2) may change / finalise; the DB
# guards check the same list.
OPEN_AFTER_HOLD = frozenset({"IN_PROCESS", "COMMERCIAL_RESOLUTION", "AWAITING_NOTIFICATION"})
# DEC-57 (Q10): the stable ACTION code of "Pending" (rule e: logic keys off codes; the label is
# configuration). Its pieces go to the Pending Hold and are re-actioned in the next round.
PENDING_ACTION = "PENDING_BP"
PDF_MIME = "application/pdf"


# --- small helpers ------------------------------------------------------------------------------


def _tz(session: Session) -> ZoneInfo:
    name = repo.get_setting(session, "timezone")
    try:
        return ZoneInfo(str(name)) if name else ZoneInfo("Asia/Kolkata")
    except ZoneInfoNotFoundError:
        log.error("timezone_setting_invalid", value=name)
        raise Conflict(
            "System setting 'timezone' is not a valid time zone",
            code="SETTING_INVALID",
            details={"key": "timezone"},
        ) from None


def _date_fmt(session: Session) -> str:
    """`date_format` setting (e.g. DD-MM-YYYY) as a strftime pattern."""
    raw = str(repo.get_setting(session, "date_format") or "DD-MM-YYYY")
    return raw.replace("YYYY", "%Y").replace("MM", "%m").replace("DD", "%d")


def _fmt_date(value: date | datetime | None, fmt: str, tz: ZoneInfo) -> str:
    if value is None:
        return ""
    if isinstance(value, datetime):
        return value.astimezone(tz).strftime(fmt)
    return value.strftime(fmt)


def _pending_qty(session: Session, gs_id: UUID, round_no: int) -> int:
    """Pieces a round left Pending (DEC-57)."""
    return sum(int(g["qty"]) for g in repo.action_groups(session, gs_id, round_no, PENDING_ACTION))


def _slip_out(row: dict[str, Any]) -> AcSlipVersion:
    totals = row.get("totals") or {}
    return AcSlipVersion(
        id=row["id"],
        slip_no=row["slip_no"],
        version_no=row["version_no"],
        revision_no=row["revision_no"],
        round_no=int(row.get("round_no") or 1),
        status=row["status"],
        is_completed=bool(row.get("is_completed")),
        finalised_at=row["finalised_at"],
        finalised_by_name=row.get("finalised_by_name"),
        superseded_at=row.get("superseded_at"),
        superseded_by_name=row.get("superseded_by_name"),
        supersede_reason=row.get("supersede_reason"),
        remarks=row.get("remarks"),
        total_qty=int(totals.get("total_qty", 0)),
        action_totals=[AcSlipActionTotal(**t) for t in totals.get("by_action", [])],
        print_count=int(row.get("print_count") or 0),
    )


class FinalActionsService:
    def __init__(self, uow: UnitOfWork) -> None:
        self._uow = uow

    # === rounds (DEC-57) ===

    @staticmethod
    def _working_round(session: Session, gs_id: UUID) -> int:
        """The round the RM works on: 1 until Accounts completed it; then, while the last completed
        round left pieces Pending, the next round (re-action, Q10)."""
        last = repo.max_round(session, gs_id)
        if last == 0:
            return 1
        slip = repo.current_slip(session, gs_id, last)
        if slip is not None and slip["is_completed"] and _pending_qty(session, gs_id, last) > 0:
            return last + 1
        return last

    @staticmethod
    def _groups(
        session: Session, gs_id: UUID, round_no: int
    ) -> dict[tuple[UUID, UUID | None], dict[str, Any]]:
        """The (item, condition) groups of a round with the qty each must allocate (G-21)."""
        out: dict[tuple[UUID, UUID | None], dict[str, Any]] = {}
        if round_no == 1:
            for g in repo.condition_quantities(session, gs_id):
                out[(g["gs_item_id"], g["condition_field_id"])] = g
            return out
        for g in repo.action_groups(session, gs_id, round_no - 1, PENDING_ACTION):
            out[(g["gs_item_id"], g["condition_field_id"])] = {
                **g,
                "current_qty": g["qty"],
                "at_dept_qty": 0,
                "available_qty": g["qty"],
            }
        return out

    def _round_blocker(self, session: Session, gs: dict[str, Any], round_no: int) -> str | None:
        """Why the round cannot change now (None = it can)."""
        if round_no == 1:
            if gs["status"] != HELD_STATUS:
                return "The goods slip is not held at the intermediate store."
            return None
        if gs["status"] not in OPEN_AFTER_HOLD:
            return f"The goods slip is {gs['status']}; Pending pieces can no longer be re-actioned."
        if not repo.round_settled(session, gs["id"], round_no - 1):
            return (
                f"Round {round_no - 1} is not settled yet: Accounts must complete it and its "
                "Dispatch Slip (if any) must be dispatched before the Pending pieces are "
                "re-actioned."
            )
        return None

    # === queries ===

    def get_state(
        self, gs_id: UUID, user: CurrentUser, perms: EffectivePermissions
    ) -> FinalActionsState:
        with self._uow.transaction(user.id) as session:
            return self._state(session, gs_id, perms)

    def _state(
        self, session: Session, gs_id: UUID, perms: EffectivePermissions
    ) -> FinalActionsState:
        gs = repo.get_gs_header(session, gs_id)
        if not gs:
            raise NotFound(f"Goods slip {gs_id} not found", code="GS_NOT_FOUND")
        on_flow = repo.is_on_final_action_flow(session, gs_id)
        version_id = gs["item_field_profile_version_id"]
        rnd = self._working_round(session, gs_id)

        outcomes: dict[UUID, list[OutcomeQty]] = {}
        for o in repo.outcome_breakdown(session, gs_id):
            outcomes.setdefault(o["gs_item_id"], []).append(
                OutcomeQty(
                    **{k: o[k] for k in ("outcome_code", "outcome_label", "is_wastage", "qty")}
                )
            )
        conditions: dict[UUID, list[ItemConditionQty]] = {}
        for c in repo.current_conditions(session, gs_id):
            conditions.setdefault(c["gs_item_id"], []).append(
                ItemConditionQty(
                    **{
                        k: c[k]
                        for k in ("field_code", "field_label", "original_qty", "current_qty")
                    }
                )
            )
        actions = repo.current_actions(session, gs_id, rnd)
        by_group: dict[tuple[UUID, UUID | None], list[FinalActionAllocation]] = {}
        by_item: dict[UUID, dict[str, FinalActionAllocation]] = {}
        for a in actions:
            by_group.setdefault((a["gs_item_id"], a["condition_field_id"]), []).append(
                FinalActionAllocation(action_code=a["action_code"], label=a["label"], qty=a["qty"])
            )
            agg = by_item.setdefault(a["gs_item_id"], {})
            if a["action_code"] in agg:
                agg[a["action_code"]].qty += a["qty"]
            else:
                agg[a["action_code"]] = FinalActionAllocation(
                    action_code=a["action_code"], label=a["label"], qty=a["qty"]
                )

        groups = self._groups(session, gs_id, rnd)
        group_out: dict[UUID, list[FinalActionGroup]] = {}
        for (item_id, cond_id), g in groups.items():
            current = by_group.get((item_id, cond_id), [])
            actioned = sum(a.qty for a in current)
            group_out.setdefault(item_id, []).append(
                FinalActionGroup(
                    condition_field_id=cond_id,
                    condition_code=g["condition_code"],
                    condition_label=g["condition_label"],
                    current_qty=g["current_qty"],
                    at_departments_qty=g["at_dept_qty"],
                    available_qty=g["available_qty"],
                    actioned_qty=actioned,
                    is_balanced=actioned == g["available_qty"],
                    current_actions=current,
                )
            )

        allowed_cache: dict[UUID, list[FinalActionOption]] = {}
        lines: list[FinalActionLine] = []
        for q in repo.item_quantities(session, gs_id):
            item_id = q["gs_item_id"]
            if rnd > 1 and item_id not in group_out:
                continue  # a re-action round shows only the items with Pending pieces
            if q["product_id"] not in allowed_cache:
                allowed_cache[q["product_id"]] = [
                    FinalActionOption(**a)
                    for a in repo.allowed_actions(session, q["product_id"], version_id)
                    # DEC-74: a store-analysis request, never an RM final action.
                    if a["code"] != management_approval.CN_REQUEST_ACTION
                ]
            item_groups = group_out.get(item_id, [])
            if rnd == 1:
                at_dept, available = q["at_dept_qty"], q["available_qty"]
                actioned = q["actioned_qty"]
            else:
                at_dept = 0
                available = sum(g.available_qty for g in item_groups)
                actioned = sum(g.actioned_qty for g in item_groups)
            lines.append(
                FinalActionLine(
                    gs_item_id=item_id,
                    line_no=q["line_no"],
                    product_id=q["product_id"],
                    product_code=q["product_code"],
                    product_name=q["product_name"],
                    counted_qty=q["counted_qty"],
                    at_departments_qty=at_dept,
                    available_qty=available,
                    actioned_qty=actioned,
                    is_balanced=actioned == available and all(g.is_balanced for g in item_groups),
                    outcomes=outcomes.get(item_id, []),
                    current_conditions=conditions.get(item_id, []),
                    allowed_actions=allowed_cache[q["product_id"]],
                    current_actions=list(by_item.get(item_id, {}).values()),
                    groups=item_groups,
                )
            )

        revisions: dict[int, FinalActionRevision] = {}
        for r in repo.revision_rows(session, gs_id):
            rev = revisions.get(r["revision_no"])
            if rev is None:
                rev = revisions[r["revision_no"]] = FinalActionRevision(
                    revision_no=r["revision_no"],
                    round_no=r["round_no"],
                    decided_by_name=r["decided_by_name"],
                    decided_at=r["decided_at"],
                    reason=r["reason"],
                )
            rev.lines.append(
                FinalActionRevisionLine(
                    line_no=r["line_no"],
                    action_code=r["action_code"],
                    action_label=r["label"],
                    condition_label=r["condition_label"],
                    qty=r["qty"],
                )
            )

        slips = [_slip_out(s) for s in repo.list_slips(session, gs_id)]
        current_slip = next((s for s in slips if s.status == "CURRENT" and s.round_no == rnd), None)
        completed = current_slip is not None and current_slip.is_completed
        round_rev = max((a["revision_no"] for a in actions), default=0)
        round_block = self._round_blocker(session, gs, rnd)
        pending_prev = _pending_qty(session, gs_id, rnd - 1) if rnd > 1 else 0

        blockers: list[str] = []
        if not on_flow:
            blockers.append("This goods slip uses the earlier RM actions screen (P2-07).")
        elif round_block:
            blockers.append(round_block)
        if current_slip is not None:
            blockers.append(
                f"Already finalised on {current_slip.slip_no} v{current_slip.version_no}."
            )
        if round_rev == 0:
            blockers.append("No final actions have been saved yet.")
        # DEC-55 / G-21: pieces planned for a department wait for the Store issue first.
        planned = department_routing_service.planned_qty_by_item(session, gs_id) if rnd == 1 else {}
        for ln in lines:
            if planned.get(ln.gs_item_id, 0) > 0:
                blockers.append(
                    f"Line {ln.line_no}: {planned[ln.gs_item_id]} pc(s) planned for a department, "
                    "not issued by the store yet."
                )
            if ln.at_departments_qty > 0:
                blockers.append(
                    f"Line {ln.line_no}: {ln.at_departments_qty} pc(s) still at a department."
                )
                continue
            for grp in ln.groups:
                if not grp.is_balanced:
                    where = f" {grp.condition_label}" if grp.condition_label else ""
                    blockers.append(
                        f"Line {ln.line_no}{where}: actions total {grp.actioned_qty} of "
                        f"{grp.available_qty} pc(s) (G-21)."
                    )
            if ln.actioned_qty != ln.available_qty and all(x.is_balanced for x in ln.groups):
                blockers.append(
                    f"Line {ln.line_no}: actions total {ln.actioned_qty} of "
                    f"{ln.available_qty} pc(s) (G-21)."
                )

        return FinalActionsState(
            gs_id=gs["id"],
            gs_no=gs["gs_no"],
            status=gs["status"],
            party_name=gs["party_name"],
            on_final_action_flow=on_flow,
            can_edit=on_flow
            and round_block is None
            and not completed
            and perms.allows("final_actions", "edit"),
            can_finalise=not blockers and perms.allows("final_actions", "approve"),
            finalise_blockers=blockers,
            current_revision_no=repo.max_revision(session, gs_id),
            round_no=rnd,
            pending_from_previous_round=pending_prev,
            waiting_for_previous_round=rnd > 1 and round_block is not None,
            is_finalised=current_slip is not None,
            is_completed=completed,
            current_slip=current_slip,
            lines=lines,
            revisions=sorted(revisions.values(), key=lambda r: r.revision_no, reverse=True),
            slips=slips,
        )

    # === save (new revision) ===

    def save(
        self,
        gs_id: UUID,
        payload: SaveFinalActionsIn,
        user: CurrentUser,
        perms: EffectivePermissions,
        idem: IdempotencyKey,
    ) -> IdempotentResult:
        with self._uow.transaction(user.id) as session:
            return run_idempotent(
                session,
                idem,
                user.id,
                lambda: (200, self._save(session, gs_id, payload, user, perms)),
            )

    def _lock_round(self, session: Session, gs_id: UUID) -> tuple[dict[str, Any], int]:
        """Lock the goods slip and return it with the round that may change now (DEC-57)."""
        gs = repo.get_gs_header(session, gs_id, lock=True)
        if not gs:
            raise NotFound(f"Goods slip {gs_id} not found", code="GS_NOT_FOUND")
        if not repo.is_on_final_action_flow(session, gs_id):
            raise Conflict(
                f"Goods slip {gs['gs_no']} uses the earlier RM actions screen (P2-07)",
                code="NOT_ON_FINAL_ACTION_FLOW",
            )
        rnd = self._working_round(session, gs_id)
        if rnd == 1 and gs["status"] != HELD_STATUS:
            raise Conflict(
                f"Final actions need goods slip {gs['gs_no']} held at the intermediate store "
                f"(current status: {gs['status']})",
                code="INVALID_GS_STATUS",
            )
        if rnd > 1:
            if gs["status"] not in OPEN_AFTER_HOLD:
                raise Conflict(
                    f"Goods slip {gs['gs_no']} is {gs['status']}; Pending pieces can no longer be "
                    "re-actioned",
                    code="INVALID_GS_STATUS",
                )
            if not repo.round_settled(session, gs_id, rnd - 1):
                raise Conflict(
                    f"Round {rnd - 1} of {gs['gs_no']} is not settled yet (Accounts completion and "
                    "dispatch come first)",
                    code="ROUND_NOT_SETTLED",
                )
        slip = repo.current_slip(session, gs_id, rnd)
        if slip is not None and slip["is_completed"]:
            raise SystemGuardViolation(
                "G-22",
                f"G-22: Accounts completed {slip['slip_no']} v{slip['version_no']}; the actions "
                "of this round are frozen",
            )
        return gs, rnd

    def _save(
        self,
        session: Session,
        gs_id: UUID,
        payload: SaveFinalActionsIn,
        user: CurrentUser,
        perms: EffectivePermissions,
    ) -> FinalActionsState:
        gs, rnd = self._lock_round(session, gs_id)
        items = {q["gs_item_id"]: q for q in repo.item_quantities(session, gs_id)}
        groups = self._groups(session, gs_id, rnd)
        version_id = gs["item_field_profile_version_id"]

        def where(key: tuple[UUID, UUID | None]) -> str:
            g = groups.get(key)
            label = f" {g['condition_label']}" if g and g["condition_label"] else ""
            return f"line {items[key[0]]['line_no']}{label}"

        # Every (item, condition) group exactly once (the split is a whole-round decision).
        seen: set[tuple[UUID, UUID | None]] = set()
        for line in payload.lines:
            key = (line.gs_item_id, line.condition_field_id)
            if line.gs_item_id not in items:
                raise ValidationFailed(
                    f"Item {line.gs_item_id} does not belong to goods slip {gs['gs_no']}",
                    code="ITEM_NOT_IN_GS",
                )
            if key not in groups:
                raise ValidationFailed(
                    f"Line {items[line.gs_item_id]['line_no']}: "
                    + (
                        "this condition is not in the item's current condition split (DEC-57)"
                        if rnd == 1
                        else "no Pending pieces of this item / condition to re-action (DEC-57)"
                    ),
                    code="CONDITION_NOT_IN_ITEM" if rnd == 1 else "NOT_PENDING",
                    details={
                        "line_no": items[line.gs_item_id]["line_no"],
                        "condition_field_id": str(line.condition_field_id)
                        if line.condition_field_id
                        else None,
                    },
                )
            if key in seen:
                raise ValidationFailed(
                    f"{where(key).capitalize()} is listed more than once", code="DUPLICATE_LINE"
                )
            seen.add(key)
        missing = sorted(
            {
                items[k[0]]["line_no"]
                for k, g in groups.items()
                if k not in seen and g["available_qty"]
            }
        )
        if missing:
            raise ValidationFailed(
                f"Every line needs its final actions; missing line(s) {missing}",
                code="LINES_MISSING",
                details={"line_nos": missing},
            )

        allowed_cache: dict[UUID, set[str]] = {}
        new_alloc: dict[tuple[UUID, UUID | None], dict[str, int]] = {}
        for line in payload.lines:
            key = (line.gs_item_id, line.condition_field_id)
            item = items[line.gs_item_id]
            if item["product_id"] not in allowed_cache:
                allowed_cache[item["product_id"]] = {
                    a["code"]
                    for a in repo.allowed_actions(session, item["product_id"], version_id)
                    if a["code"] != management_approval.CN_REQUEST_ACTION  # DEC-74
                }
            allowed = allowed_cache[item["product_id"]]
            alloc: dict[str, int] = {}
            for act in line.actions:
                if act.action_code in alloc:
                    raise ValidationFailed(
                        f"{where(key).capitalize()}: action {act.action_code} is listed twice",
                        code="DUPLICATE_ACTION",
                    )
                if act.qty > 0 and act.action_code not in allowed:
                    raise SystemGuardViolation(
                        "G-21",
                        f"G-21: action {act.action_code} is not allowed by the resolved profile "
                        f"of line {item['line_no']} ({item['product_name']})",
                        details={"line_no": item["line_no"], "action_code": act.action_code},
                    )
                alloc[act.action_code] = act.qty
            total = sum(alloc.values())
            available = groups[key]["available_qty"]
            if total != available:
                raise SystemGuardViolation(
                    "G-21",
                    f"G-21: {where(key)} ({item['product_name']}): action qty total ({total}) "
                    f"must equal the qty available for action ({available})",
                    details={
                        "line_no": item["line_no"],
                        "condition_field_id": str(key[1]) if key[1] else None,
                        "action_total": total,
                        "available_qty": available,
                    },
                )
            new_alloc[key] = {c: q for c, q in alloc.items() if q > 0}

        if rnd == 1:
            # Per item too: legacy routings without a source condition are only counted per item.
            for item_id, item in items.items():
                total = sum(sum(a.values()) for k, a in new_alloc.items() if k[0] == item_id)
                if total != item["available_qty"]:
                    raise SystemGuardViolation(
                        "G-21",
                        f"G-21: line {item['line_no']} ({item['product_name']}): action qty total "
                        f"({total}) must equal the qty available for action "
                        f"({item['available_qty']} = counted {item['counted_qty']} - at "
                        f"departments {item['at_dept_qty']})",
                        details={
                            "line_no": item["line_no"],
                            "action_total": total,
                            "available_qty": item["available_qty"],
                        },
                    )

        old_alloc: dict[tuple[UUID, UUID | None], dict[str, int]] = {}
        for a in repo.current_actions(session, gs_id, rnd):
            old_alloc.setdefault((a["gs_item_id"], a["condition_field_id"]), {})[
                a["action_code"]
            ] = a["qty"]
        unchanged = bool(old_alloc) and {k: v for k, v in new_alloc.items() if v} == old_alloc

        slip = repo.current_slip(session, gs_id, rnd)
        reason = (payload.reason or "").strip() or None
        if slip is not None:
            # AMD-16: finalised actions are revised only with a reason; the slip is superseded.
            if unchanged:
                raise ValidationFailed(
                    f"No change to the finalised actions; {slip['slip_no']} "
                    f"v{slip['version_no']} stays current",
                    code="NO_CHANGE",
                )
            if reason is None:
                raise ValidationFailed(
                    f"A reason is required to revise actions finalised on {slip['slip_no']} "
                    f"v{slip['version_no']}",
                    code="REASON_REQUIRED",
                )
            repo.supersede_slip(session, slip["id"], by=user.id, reason=reason)
            notifications.publish(
                session,
                "AC_ACTIONS_SLIP_SUPERSEDED",
                title=f"{gs['gs_no']}: A/c Actions slip {slip['slip_no']} v{slip['version_no']} "
                "superseded",
                body=f"Revised by {user.full_name}: {reason}. A new version follows when the "
                "Replacement Manager finalises again.",
                entity_type=repo.AC_SLIP_ENTITY,
                entity_id=slip["id"],
                gs_id=gs_id,
                data={"gs_no": gs["gs_no"], "slip_no": slip["slip_no"]},
                dedupe_key=f"ac-slip-superseded:{slip['id']}",
            )
        elif unchanged:
            return self._state(session, gs_id, perms)  # nothing to record

        new_rev = repo.max_revision(session, gs_id) + 1
        repo.retire_current_actions(session, gs_id, rnd)
        for (item_id, cond_id), alloc in new_alloc.items():
            for code, qty in sorted(alloc.items()):
                repo.insert_action(
                    session,
                    gs_item_id=item_id,
                    revision_no=new_rev,
                    round_no=rnd,
                    condition_field_id=cond_id,
                    action_code=code,
                    qty=qty,
                    reason=reason,
                    decided_by=user.id,
                )
        # The DB checks the same now (and again at commit): G-21 split and G-20 conservation.
        repo.validate_split(session, gs_id, complete=False)
        repo.validate_reconciliation(session, gs_id)
        log.info("final_actions_saved", gs_id=str(gs_id), revision_no=new_rev, round_no=rnd)
        return self._state(session, gs_id, perms)

    # === finalise (slip version) ===

    def finalise(
        self,
        gs_id: UUID,
        payload: FinaliseFinalActionsIn,
        user: CurrentUser,
        perms: EffectivePermissions,
        idem: IdempotencyKey,
        storage: StorageService,
    ) -> IdempotentResult:
        uploaded: list[str] = []
        try:
            with self._uow.transaction(user.id) as session:
                return run_idempotent(
                    session,
                    idem,
                    user.id,
                    lambda: (
                        200,
                        self._finalise(
                            session, gs_id, payload, user, perms, storage, uploaded.append
                        ),
                    ),
                )
        except Exception:
            # The transaction rolled back, so the stored PDF has no row: remove it, then re-raise.
            for path in uploaded:
                try:
                    storage.delete(Bucket.DOCUMENTS, path)
                except ServiceUnavailable:
                    log.error("ac_slip_orphan_pdf_not_removed", gs_id=str(gs_id), path=path)
            raise

    def _finalise(
        self,
        session: Session,
        gs_id: UUID,
        payload: FinaliseFinalActionsIn,
        user: CurrentUser,
        perms: EffectivePermissions,
        storage: StorageService,
        on_uploaded: Callable[[str], None],
    ) -> FinalActionsState:
        gs, rnd = self._lock_round(session, gs_id)
        existing = repo.current_slip(session, gs_id, rnd)
        if existing is not None:
            raise Conflict(
                f"Already finalised on {existing['slip_no']} v{existing['version_no']}",
                code="ALREADY_FINALISED",
            )
        items = repo.item_quantities(session, gs_id)
        revision_no = repo.max_revision(session, gs_id)
        if not repo.current_actions(session, gs_id, rnd):
            raise SystemGuardViolation(
                "G-21",
                "G-21: no RM final actions have been saved for this goods slip"
                + (f" (re-action round {rnd})" if rnd > 1 else ""),
            )
        if rnd == 1:
            planned = department_routing_service.planned_qty_by_item(session, gs_id)
            for q in items:
                if planned.get(q["gs_item_id"], 0) > 0:
                    raise SystemGuardViolation(
                        "G-21",
                        f"G-21: line {q['line_no']} ({q['product_name']}) has "
                        f"{planned[q['gs_item_id']]} pc(s) planned for a department but not "
                        "issued by the store; issue or cancel them before finalising",
                    )
                if q["at_dept_qty"] > 0:
                    raise SystemGuardViolation(
                        "G-21",
                        f"G-21: line {q['line_no']} ({q['product_name']}) still has "
                        f"{q['at_dept_qty']} pc(s) at a department; receive them back first",
                    )
                if q["actioned_qty"] != q["counted_qty"]:
                    raise SystemGuardViolation(
                        "G-21",
                        f"G-21: line {q['line_no']} ({q['product_name']}): action qty total "
                        f"({q['actioned_qty']}) must equal the counted qty ({q['counted_qty']})",
                    )
        # DEC-57: every item + condition group of the round is exactly allocated.
        actioned: dict[tuple[UUID, UUID | None], int] = {}
        for a in repo.current_actions(session, gs_id, rnd):
            key = (a["gs_item_id"], a["condition_field_id"])
            actioned[key] = actioned.get(key, 0) + int(a["qty"])
        line_nos = {q["gs_item_id"]: q["line_no"] for q in items}
        for key, g in self._groups(session, gs_id, rnd).items():
            if actioned.get(key, 0) != g["available_qty"]:
                where = f" {g['condition_label']}" if g["condition_label"] else ""
                raise SystemGuardViolation(
                    "G-21",
                    f"G-21: line {line_nos[key[0]]}{where}: action qty total "
                    f"({actioned.get(key, 0)}) must equal the qty to action ({g['available_qty']})",
                )
        repo.validate_split(session, gs_id, complete=True)
        if rnd > 1:
            items = [q for q in items if any(k[0] == q["gs_item_id"] for k in actioned)]

        template = repo.published_template(session, repo.AC_SLIP_TEMPLATE)
        if not template:
            raise Conflict(
                "No published AC_ACTIONS_SLIP print template", code="TEMPLATE_NOT_PUBLISHED"
            )

        prev = repo.latest_slip_identity(session, gs_id)
        slip_no = prev["slip_no"] if prev else repo.next_number(session, repo.AC_SLIP_SERIES)
        version_no = (prev["version_no"] + 1) if prev else 1
        slip_id = uuid.uuid4()
        remarks = (payload.remarks or "").strip() or None

        content, totals = self._slip_content(
            session,
            gs,
            items,
            slip_no=slip_no,
            version_no=version_no,
            revision_no=revision_no,
            round_no=rnd,
            user=user,
            remarks=remarks,
        )
        # DEC-70: the Management e-approval stamp (VALID approval only) is printed and recorded.
        content["management_stamp"] = management_approval.stamp_for_print(session, gs_id)
        pdf = render_slip_pdf(self._slip_document(session, template, content))
        digest = hashlib.sha256(pdf).hexdigest()

        path = build_object_path(gs_id, "generated_pdf", "pdf")
        storage.upload(Bucket.DOCUMENTS, path, pdf, PDF_MIME)
        on_uploaded(path)

        attachment_id = repo.insert_generated_pdf(
            session,
            gs_id=gs_id,
            entity_id=slip_id,
            bucket=Bucket.DOCUMENTS.value,
            object_path=path,
            size_bytes=len(pdf),
            by=user.id,
        )
        repo.insert_slip(
            session,
            slip_id=slip_id,
            gs_id=gs_id,
            slip_no=slip_no,
            version_no=version_no,
            revision_no=revision_no,
            round_no=rnd,
            attachment_id=attachment_id,
            template_version_no=int(template["version_no"]),
            content=content,
            totals=totals,
            sha256=digest,
            remarks=remarks,
            by=user.id,
        )
        # AMD-17: Accounts is told the slip is ready. Recipients come from the notification rule
        # (seeded: ACCOUNTS role), not from code.
        what = (
            f"re-actioned the Pending pieces (round {rnd}, {totals['total_qty']} pc(s))"
            if rnd > 1
            else f"finalised the item actions ({totals['total_qty']} pc(s))"
        )
        notifications.publish(
            session,
            "AC_ACTIONS_SLIP_READY",
            title=f"{gs['gs_no']}: A/c Actions slip {slip_no} v{version_no} ready"
            + (f" (Pending re-action, round {rnd})" if rnd > 1 else ""),
            body=(
                f"{user.full_name} {what}. "
                "Open the goods slip to print the Replacement Slip \u2013 A/c Actions."
            ),
            entity_type=repo.AC_SLIP_ENTITY,
            entity_id=slip_id,
            gs_id=gs_id,
            data={"gs_no": gs["gs_no"], "slip_no": slip_no, "version_no": version_no},
            dedupe_key=f"ac-slip-ready:{slip_id}",
        )
        log.info(
            "ac_slip_finalised",
            gs_id=str(gs_id),
            slip_no=slip_no,
            version_no=version_no,
            revision_no=revision_no,
            round_no=rnd,
            size=len(pdf),
        )
        return self._state(session, gs_id, perms)

    def _slip_content(
        self,
        session: Session,
        gs: dict[str, Any],
        items: list[dict[str, Any]],
        *,
        slip_no: str,
        version_no: int,
        revision_no: int,
        round_no: int,
        user: CurrentUser,
        remarks: str | None,
    ) -> tuple[dict[str, Any], dict[str, Any]]:
        """The exact data printed on the slip (stored with the version, G-18). DEC-57: one line
        per item + condition + action of the round."""
        tz = _tz(session)
        fmt = _date_fmt(session)
        library = repo.action_library_labels(session)
        by_item: dict[UUID, list[dict[str, Any]]] = {}
        cond_order: dict[UUID | None, int] = {}
        for a in repo.current_actions(session, gs["id"], round_no):  # ordered by condition
            by_item.setdefault(a["gs_item_id"], []).append(a)
            cond_order.setdefault(a["condition_field_id"], len(cond_order))

        lines: list[dict[str, Any]] = []
        totals_by_code: dict[str, dict[str, Any]] = {}
        for q in items:
            acts = sorted(
                by_item.get(q["gs_item_id"], []),
                key=lambda a: (
                    cond_order[a["condition_field_id"]],
                    library.get(a["action_code"], {}).get("sort_order", 0),
                    a["action_code"],
                ),
            )
            for a in acts:
                lib = library.get(a["action_code"], {})
                lines.append(
                    {
                        "line_no": q["line_no"],
                        "product_code": q["product_code"],
                        "product_name": q["product_name"],
                        "counted_qty": q["counted_qty"],
                        "condition_code": a["condition_code"],
                        "condition_label": a["condition_label"],
                        "action_code": a["action_code"],
                        "action_label": a["label"],
                        "qty": a["qty"],
                        "requires_cn": bool(lib.get("requires_cn")),
                        "requires_challan": bool(lib.get("requires_challan")),
                    }
                )
                t = totals_by_code.setdefault(
                    a["action_code"],
                    {
                        "action_code": a["action_code"],
                        "action_label": a["label"],
                        "qty": 0,
                        "_sort": lib.get("sort_order", 0),
                    },
                )
                t["qty"] += a["qty"]

        by_action = [
            {k: v for k, v in t.items() if k != "_sort"}
            for t in sorted(totals_by_code.values(), key=lambda t: (t["_sort"], t["action_code"]))
        ]
        totals = {
            "total_qty": sum(t["qty"] for t in by_action),
            "counted_qty": sum(q["counted_qty"] for q in items),
            "by_action": by_action,
        }
        state_station = " / ".join(x for x in (gs["state_name"], gs["station_name"]) if x)
        docs = [
            " ".join(
                x
                for x in (d["doc_type_label"], d["doc_no"] or "", _fmt_date(d["doc_date"], fmt, tz))
                if x
            )
            for d in repo.list_gate_documents(session, gs["id"])
        ]
        content = {
            "slip_no": slip_no,
            "version_no": version_no,
            "revision_no": revision_no,
            "round_no": round_no,
            "gs_no": gs["gs_no"],
            "gs_date": _fmt_date(gs["created_at"], fmt, tz),
            "return_type": gs["return_type_label"] or gs["return_type_code"] or "",
            "carton_count": gs["carton_count"],
            "party_name": gs["party_name"] or "",
            "party_code": gs["party_code"] or "",
            "state_station": state_station,
            "gate_entry_no": gs["gate_entry_no"] or "",
            "gate_entry_date": _fmt_date(gs["gate_entry_date"], fmt, tz),
            "gate_documents": docs
            or (["No document (missing documentation)"] if gs["missing_documentation"] else []),
            "lines": lines,
            "totals": totals,
            "prepared_by": user.full_name,
            "finalised_at": datetime.now(tz).strftime(f"{fmt} %H:%M"),
            "remarks": remarks,
        }
        return content, totals

    def _slip_document(
        self, session: Session, template: dict[str, Any], c: dict[str, Any]
    ) -> SlipDocument:
        """Map the published template layout (DEC-41: branding is configuration) + content."""
        layout: dict[str, Any] = template["layout"] or {}
        titles = {
            s.get("id"): s.get("title") for s in layout.get("sections", []) if isinstance(s, dict)
        }

        def title(section_id: str, fallback: str) -> str:
            return str(titles.get(section_id) or fallback)

        brand = repo.get_setting(session, "branding_primary_color")
        signatures = []
        for i, block in enumerate(layout.get("signature_blocks", [])):
            if not isinstance(block, dict):
                continue
            signatures.append(
                SlipSignature(
                    label=str(block.get("label", "")),
                    role=str(block.get("role", "")),
                    name=c["prepared_by"] if i == 0 else None,
                )
            )
        rows = [
            [
                str(ln["line_no"]),
                ln["product_code"] or "",
                ln["product_name"],
                str(ln["counted_qty"]),
                ln.get("condition_label") or "",
                ln["action_label"],
                str(ln["qty"]),
            ]
            for ln in c["lines"]
        ]
        totals = c["totals"]
        round_no = int(c.get("round_no") or 1)
        sections = [
            SlipSection(
                title("gs_header", "Goods Slip"),
                [
                    SlipField("GS No.", c["gs_no"]),
                    SlipField("GS Date", c["gs_date"]),
                    SlipField("Return Type", c["return_type"]),
                    SlipField("Cartons", str(c["carton_count"] or "")),
                    SlipField("Slip No.", f"{c['slip_no']} (v{c['version_no']})"),
                    SlipField("Action Revision", str(c["revision_no"])),
                    *(
                        [SlipField("Round", f"{round_no} (re-action of Pending pieces)")]
                        if round_no > 1
                        else []
                    ),
                ],
            ),
            SlipSection(
                title("party", "Party"),
                [
                    SlipField("Party", c["party_name"]),
                    SlipField("Party Code", c["party_code"]),
                    SlipField("State / Station", c["state_station"]),
                ],
            ),
            SlipSection(
                title("gate_entry", "Gate Entry"),
                [
                    SlipField("Gate Entry No.", str(c["gate_entry_no"])),
                    SlipField("Gate Entry Date", c["gate_entry_date"]),
                    SlipField("Documents", "\n".join(c["gate_documents"])),
                    *([SlipField("Remarks", c["remarks"])] if c.get("remarks") else []),
                ],
            ),
        ]
        return SlipDocument(
            title=str(layout.get("header_title") or template.get("name") or ""),
            subtitle=str(layout.get("header_subtitle") or template.get("name") or ""),
            document_ref=f"{c['slip_no']} · Version {c['version_no']} · {c['gs_no']}",
            sections=sections,
            stamp=c.get("management_stamp"),
            tables=[
                SlipTable(
                    title=title("items", "Item \u00d7 Action \u00d7 Qty"),
                    columns=[
                        SlipColumn("#", 0.4, "right"),
                        SlipColumn("Code", 1.0),
                        SlipColumn("Product", 2.4),
                        SlipColumn("Counted", 0.8, "right"),
                        SlipColumn("Condition", 1.4),
                        SlipColumn("Action", 1.4),
                        SlipColumn("Qty", 0.6, "right"),
                    ],
                    rows=rows,
                    total_row=[
                        "",
                        "",
                        "Total",
                        str(totals["counted_qty"]),
                        "",
                        "",
                        str(totals["total_qty"]),
                    ],
                ),
                SlipTable(
                    title=title("totals", "Totals by Action"),
                    columns=[SlipColumn("Action", 3), SlipColumn("Qty", 1, "right")],
                    rows=[[t["action_label"], str(t["qty"])] for t in totals["by_action"]],
                    total_row=["Total", str(totals["total_qty"])],
                ),
            ],
            signatures=signatures,
            signatures_title=title("signatures", "Signatures"),
            footer_text=str(layout.get("footer_text") or ""),
            generated_text=f"Finalised {c['finalised_at']} by {c['prepared_by']}",
            brand_color=str(brand or ""),
            paper_size=str(layout.get("paper_size") or "A4"),
            orientation=str(layout.get("orientation") or "portrait"),
            logo=template_logo(session, layout),  # DEC-65 / Q26
        )

    # === print / re-print ===

    def print_slip(
        self, gs_id: UUID, slip_id: UUID, user: CurrentUser, storage: StorageService
    ) -> AcSlipPrintOut:
        """Any version, any time (AMD-17). Every print is logged; the stored file is returned."""
        with self._uow.transaction(user.id) as session:
            slip = repo.get_slip(session, gs_id, slip_id)
            if not slip:
                raise NotFound(
                    f"Slip {slip_id} not found on goods slip {gs_id}", code="SLIP_NOT_FOUND"
                )
            ttl = signed_url_ttl(session)
            url = storage.create_signed_url(Bucket(slip["bucket"]), slip["object_path"], ttl)
            repo.insert_print_log(
                session,
                slip_id=slip_id,
                version_no=slip["version_no"],
                by=user.id,
                metadata={
                    "gs_id": str(gs_id),
                    "slip_no": slip["slip_no"],
                    "version_no": slip["version_no"],
                    "status": slip["status"],
                    "is_reprint": int(slip["print_count"]) > 0,
                },
            )
            return AcSlipPrintOut(
                slip_id=slip_id,
                slip_no=slip["slip_no"],
                version_no=slip["version_no"],
                status=slip["status"],
                url=url,
                expires_in=ttl,
                print_count=int(slip["print_count"]) + 1,
            )


# =============================================================================================
# DEC-69 (Phase P9): analysis by the Intermediate Store user (Steps 7-8 of the 20-11-2026 flow)
# =============================================================================================
#
# Once a store's part of a goods slip is READY_FOR_ANALYSIS (P8), a user of that store decides
# per item + current condition (DEC-57 groups) and submits its part in one transaction: the
# decisions are round-1 rm_item_actions rows (G-18 snapshots) plus a gs_store_analyses row. Each
# store submits independently; the last one moves the GS to ANALYSIS_COMPLETED. No stock moves
# here (the DEC-57 destinations are settled by Accounts / dispatch, P11) and no A/c slip is made
# (one per GS at the Accounts gate, DEC-71). The DB enforces the same rules (migration
# 20261123000100); the checks here give the clear 4xx answers first.

STORE_ANALYSIS_STATUSES = ("STORE_PROCESSING", "ANALYSIS_COMPLETED")
# DEC-71 (P11): a store still sees its analysed goods slips (read-only) at Accounts, on hold and
# pending dispatch ("All" list); requests stay limited to the two statuses above (DB guard too).
# DEC-88: a Complete Sales Return is issued to the store right after the acknowledgement.
CSR_ISSUE_STATUSES = ("TRANSFER_SLIP_GENERATED", "STORE_ACKNOWLEDGED")
CSR_ACTION = "ISSUE_CN"  # BR-09: a Complete Sales Return credits every commercial quantity
STORE_ANALYSIS_LIST_STATUSES = (
    *CSR_ISSUE_STATUSES,  # Complete Sales Returns only (repository filter)
    *STORE_ANALYSIS_STATUSES,
    "ACCOUNTS_PENDING",
    "NOT_ALLOWED_HOLD",
    "DISPATCH_PENDING",
)
ANALYSIS_STATUS = "STORE_PROCESSING"
# DEC-85: where ready sellable pieces go when the store issues them (inventory location code).
MAIN_STORE_LOCATION = "MAIN_STORE"
ANALYSIS_DONE_STATUS = "ANALYSIS_COMPLETED"
ANALYSIS_TASK_STEP = "STORE_ANALYSIS"
READY_FOR_ANALYSIS = "READY_FOR_ANALYSIS"
# Q15 / DEC-70: stable codes the store never picks (Issue CN = Management, Pending retired).
STORE_RESERVED_ACTIONS = frozenset({"ISSUE_CN", PENDING_ACTION})
# DEC-74 "Issue CN Request" (retired by DEC-75; still read on goods slips that carry it).
CN_REQUEST_ACTION = management_approval.CN_REQUEST_ACTION
REQUEST_REASON_MAX = 500
# DEC-75: configuration of the store analysis.
VERDICTS_SETTING = "store_analysis.verdicts"
PROPOSALS_SETTING = "store_analysis.management_proposals"
# DEC-75: pieces may be sent to Management from the submission until Accounts completes the GS.
# At Accounts (entry not completed) or on hold, sending withdraws the Replacement Slip (DEC-71).
SEND_STATUSES = frozenset({*STORE_ANALYSIS_STATUSES, "ACCOUNTS_PENDING", "NOT_ALLOWED_HOLD"})
REOPEN_STATUSES = frozenset({"ACCOUNTS_PENDING", "NOT_ALLOWED_HOLD"})


def _check_locked_not_allowed(where: str, locked: int, not_allowed: int, label: str) -> None:
    """DEC-78: a group keeps at least its locked (Non-Working) pieces under Not Allowed."""
    if locked > not_allowed:
        raise ValidationFailed(
            f"{where}: {locked} pc(s) came back Non-Working and are {label} (locked); the "
            f"decisions give {label} to {not_allowed} pc(s)",
            code="NON_WORKING_NOT_ALLOWED",
            details={"locked_qty": locked, "not_allowed_qty": not_allowed},
        )


def _sendable(
    decisions: list[FinalActionAllocation],
    open_lines: list[ManagementRequestLineOut],
    not_allowed_codes: list[str],
    locked: int,
) -> list[SendableDecisionOut]:
    """DEC-75: per current decision, the pieces still free to send to Management (pieces in an
    OPEN request are not free). DEC-78: the locked Non-Working pieces of a group are taken from
    its Not Allowed decisions first and are never free."""
    out: list[SendableDecisionOut] = []
    left = locked
    for d in decisions:
        free = d.qty - sum(x.qty for x in open_lines if x.from_action_code == d.action_code)
        if d.action_code in not_allowed_codes and left > 0:
            take = min(left, max(free, 0))
            free -= take
            left -= take
        out.append(
            SendableDecisionOut(action_code=d.action_code, label=d.label, qty=d.qty, free_qty=free)
        )
    return out


class StoreAnalysisService:
    def __init__(self, uow: UnitOfWork) -> None:
        self._uow = uow

    @staticmethod
    def _verdicts(session: Session) -> VerdictsOut:
        """DEC-75: the Allowed / Not Allowed verdicts (setting store_analysis.verdicts)."""
        raw = repo.get_setting(session, VERDICTS_SETTING)
        try:
            out = VerdictsOut.model_validate(raw)
        except PydanticValidationError:
            log.error("store_verdicts_setting_invalid", key=VERDICTS_SETTING, value=raw)
            raise Conflict(
                f"System setting '{VERDICTS_SETTING}' is missing or invalid",
                code="SETTING_INVALID",
                details={"key": VERDICTS_SETTING},
            ) from None
        if not out.allowed.actions or not out.not_allowed.actions:
            log.error("store_verdicts_setting_empty", key=VERDICTS_SETTING)
            raise Conflict(
                f"System setting '{VERDICTS_SETTING}' needs actions under both verdicts",
                code="SETTING_INVALID",
                details={"key": VERDICTS_SETTING},
            )
        return out

    @staticmethod
    def _verdict_codes(verdicts: VerdictsOut) -> set[str]:
        return set(verdicts.allowed.actions) | set(verdicts.not_allowed.actions)

    @staticmethod
    def _proposals(session: Session) -> list[ProposalOptionOut]:
        """DEC-75: what a store may propose to Management (store_analysis.management_proposals)."""
        raw = repo.get_setting(session, PROPOSALS_SETTING)
        if not isinstance(raw, list) or not all(isinstance(c, str) for c in raw):
            log.error("store_proposals_setting_invalid", key=PROPOSALS_SETTING, value=raw)
            raise Conflict(
                f"System setting '{PROPOSALS_SETTING}' is missing or invalid",
                code="SETTING_INVALID",
                details={"key": PROPOSALS_SETTING},
            )
        labels = repo.action_labels(session, list(raw))
        return [ProposalOptionOut(code=str(c), label=labels.get(str(c), str(c))) for c in raw]

    @staticmethod
    def _store_options(
        session: Session, product_id: UUID, version_id: UUID | None, verdict_codes: set[str]
    ) -> list[FinalActionOption]:
        """DEC-75 store options: the product's profile actions that sit under a verdict (Allowed:
        Send New / Send Repaired; Not Allowed). Issue CN / Pending are never store options
        (DEC-69, DEC-70), whatever the setting says."""
        return [
            FinalActionOption(**a)
            for a in repo.allowed_actions(session, product_id, version_id)
            if a["code"] in verdict_codes and a["code"] not in STORE_RESERVED_ACTIONS
        ]

    # --- scope -------------------------------------------------------------------------------

    @staticmethod
    def _scope(session: Session, actor: CurrentUser) -> set[UUID] | None:
        """Stores whose goods the user sees. None = every store (Super Admin and viewers without a
        store role: RM, Management); a store user sees only the stores whose role they hold."""
        if actor.is_super_admin:
            return None
        if verdict_service.handles_party_actions(session, actor):
            return None  # DEC-92 (P2b): RI acts on the party's objections for every store
        return set(repo.user_store_ids(session, actor.id)) or None

    @staticmethod
    def _acts_for(
        session: Session, actor: CurrentUser, cache: dict[UUID, bool], store_id: UUID | None
    ) -> bool:
        if store_id is None:
            return False
        if store_id not in cache:
            cache[store_id] = repo.user_acts_for_store(session, actor.id, store_id)
        return cache[store_id]

    def _stores(
        self, session: Session, actor: CurrentUser, gs_id: UUID, cache: dict[UUID, bool]
    ) -> list[StoreAnalysisStoreOut]:
        return [
            StoreAnalysisStoreOut.model_validate(
                {**s, "is_mine": self._acts_for(session, actor, cache, s["store_id"])}
            )
            for s in repo.store_analysis_progress(session, gs_id)
        ]

    # --- queries -----------------------------------------------------------------------------

    def queue(self, actor: CurrentUser, *, pending_only: bool) -> list[StoreAnalysisQueueRowOut]:
        """Goods slips in the analysis stage, one row per GS with the stores the user sees.
        `pending_only`: one of the user's stores is ready and has not submitted."""
        with self._uow.transaction(actor.id) as session:
            scope = self._scope(session, actor)
            cache: dict[UUID, bool] = {}
            out: list[StoreAnalysisQueueRowOut] = []
            for row in repo.store_analysis_queue(session, STORE_ANALYSIS_LIST_STATUSES):
                stores = [
                    s
                    for s in self._stores(session, actor, row["gs_id"], cache)
                    if scope is None or s.store_id in scope
                ]
                if not stores:
                    continue
                if pending_only and not any(
                    s.is_mine and s.analysis_status == "PENDING" for s in stores
                ):
                    continue
                out.append(StoreAnalysisQueueRowOut.model_validate({**row, "stores": stores}))
            return out

    def get_gs(self, actor: CurrentUser, gs_id: UUID) -> StoreAnalysisGsOut:
        with self._uow.transaction(actor.id) as session:
            return self._gs(session, actor, gs_id)

    def _gs(self, session: Session, actor: CurrentUser, gs_id: UUID) -> StoreAnalysisGsOut:
        gs = repo.get_gs_header(session, gs_id)
        if not gs:
            raise NotFound(f"Goods slip {gs_id} not found", code="GS_NOT_FOUND")
        cache: dict[UUID, bool] = {}
        stores = self._stores(session, actor, gs_id, cache)
        scope = self._scope(session, actor)
        if not stores or (scope is not None and not any(s.store_id in scope for s in stores)):
            # A store user sees only goods slips its store has goods of (as for routing, DEC-67).
            raise NotFound(
                f"Goods slip {gs['gs_no']} has no goods at your Intermediate Store",
                code="GS_NOT_AT_STORE",
            )
        version_id = gs["item_field_profile_version_id"]
        decisions: dict[tuple[UUID, UUID | None], list[FinalActionAllocation]] = {}
        for a in repo.current_actions(session, gs_id, 1):
            decisions.setdefault((a["gs_item_id"], a["condition_field_id"]), []).append(
                FinalActionAllocation(action_code=a["action_code"], label=a["label"], qty=a["qty"])
            )
        outcomes: dict[UUID, list[OutcomeQty]] = {}
        for o in repo.outcome_breakdown(session, gs_id):
            outcomes.setdefault(o["gs_item_id"], []).append(
                OutcomeQty(
                    **{k: o[k] for k in ("outcome_code", "outcome_label", "is_wastage", "qty")}
                )
            )
        verdicts = self._verdicts(session)
        verdict_codes = self._verdict_codes(verdicts)
        lines = [
            ManagementRequestLineOut.model_validate(r) for r in repo.request_lines(session, gs_id)
        ]
        open_lines: dict[tuple[UUID, UUID | None], list[ManagementRequestLineOut]] = {}
        for ln in lines:
            if ln.request_status == "OPEN":
                open_lines.setdefault((ln.gs_item_id, ln.condition_field_id), []).append(ln)
        locked = repo.locked_not_allowed(session, gs_id)
        not_allowed_codes = list(verdicts.not_allowed.actions)
        issue_state = repo.issue_to_store_by_item(session, gs_id)  # DEC-85
        ri_verdict = verdict_service.verdict_by_item(session, gs_id)  # DEC-92
        fixed_actions = verdict_service.fixed_actions_by_item(session, gs_id)  # DEC-96
        disposition = repo.disposition_by_item(session, gs_id)  # DEC-92 P5
        options: dict[UUID, list[FinalActionOption]] = {}
        items: dict[UUID, StoreAnalysisItemOut] = {}
        for g in repo.store_analysis_groups(session, gs_id):
            item = items.get(g["gs_item_id"])
            if item is None:
                if g["product_id"] not in options:
                    options[g["product_id"]] = self._store_options(
                        session, g["product_id"], version_id, verdict_codes
                    )
                item = items[g["gs_item_id"]] = StoreAnalysisItemOut(
                    gs_item_id=g["gs_item_id"],
                    line_no=g["line_no"],
                    product_code=g["product_code"],
                    product_name=g["product_name"],
                    received_qty=g["received_qty"],
                    store_id=g["store_id"],
                    store_code=g["store_code"],
                    store_name=g["store_name"],
                    is_mine=self._acts_for(session, actor, cache, g["store_id"]),
                    outcomes=outcomes.get(g["gs_item_id"], []),
                    options=options[g["product_id"]],
                    issuable_qty=issue_state.get(g["gs_item_id"], {}).get("issuable_qty", 0),
                    issued_to_store_qty=issue_state.get(g["gs_item_id"], {}).get("issued_qty", 0),
                    ri_allowed_qty=ri_verdict[g["gs_item_id"]][0]
                    if g["gs_item_id"] in ri_verdict
                    else None,
                    ri_not_allowed_qty=ri_verdict[g["gs_item_id"]][1]
                    if g["gs_item_id"] in ri_verdict
                    else None,
                    disposition=disposition.get(g["gs_item_id"], {}),
                    fixed_actions=fixed_actions.get(g["gs_item_id"], {}),
                )
            key = (g["gs_item_id"], g["condition_field_id"])
            group_lines = open_lines.get(key, [])
            group_decisions = decisions.get(key, [])
            group_locked = locked.get(key, 0)
            item.groups.append(
                StoreAnalysisGroupOut(
                    condition_field_id=g["condition_field_id"],
                    condition_code=g["condition_code"],
                    condition_label=g["condition_label"],
                    qty=g["available_qty"],
                    locked_not_allowed_qty=group_locked,
                    decisions=group_decisions,
                    sendable=_sendable(
                        group_decisions, group_lines, not_allowed_codes, group_locked
                    ),
                    management_lines=group_lines,
                )
            )
        requests = [
            ManagementApprovalRequestOut.model_validate(r)
            for r in repo.list_approval_requests(session, gs_id)
        ]
        open_request = next((r for r in requests if r.status == "OPEN"), None)
        # Q36 / DEC-75: a store sends pieces once it submitted its own analysis.
        is_csr = bool(gs["is_csr"])
        party = verdict_service.handles_party_actions(session, actor)  # DEC-92 (P2b)
        mine = [
            s.store_id for s in stores if (s.is_mine or party) and s.analysis_status == "SUBMITTED"
        ]
        can_analyse = gs["status"] == ANALYSIS_STATUS and not is_csr
        can_send = (
            not is_csr  # DEC-88: nothing of a Complete Sales Return goes to Management
            and bool(mine)
            and gs["status"] in SEND_STATUSES
            and not (
                gs["status"] == "ACCOUNTS_PENDING"
                and ac_entry_service.accounts_entry_completed(session, gs_id)
            )
        )
        return StoreAnalysisGsOut(
            gs_id=gs["id"],
            gs_no=gs["gs_no"],
            status=gs["status"],
            party_name=gs["party_name"],
            station_name=gs["station_name"],
            stores=stores,
            items=list(items.values()),
            submittable_store_ids=[
                s.store_id
                for s in stores
                if s.is_mine and s.analysis_status == "PENDING" and can_analyse
            ],
            approval_store_ids=mine,
            can_request_approval=can_send,
            open_approval_request=open_request,
            approval_requests=requests,
            verdicts=verdicts,
            proposals=self._proposals(session),
            request_lines=lines,
            can_send_to_management=can_send,
            handles_party_actions=party and not is_csr,
            is_complete_sales_return=is_csr,
            csr_issuable_store_ids=[
                s.store_id
                for s in stores
                if is_csr
                and s.is_mine
                and s.analysis_status == "PENDING"
                and gs["status"] in CSR_ISSUE_STATUSES
            ],
        )

    # --- submit ------------------------------------------------------------------------------

    def submit(
        self,
        actor: CurrentUser,
        gs_id: UUID,
        payload: StoreAnalysisSubmitIn,
        idem: IdempotencyKey,
        storage: StorageService,
    ) -> IdempotentResult:
        """DEC-69: one transaction; a duplicate Idempotency-Key returns the first result (G-16).
        DEC-71: the last store's submission may route the goods slip to Accounts, which stores
        the Replacement Slip PDF (removed again if the transaction rolls back)."""
        uploaded: list[str] = []
        try:
            with self._uow.transaction(actor.id) as session:
                return run_idempotent(
                    session,
                    idem,
                    actor.id,
                    lambda: (
                        200,
                        self._submit(
                            session, actor, gs_id, payload, storage, uploaded.append
                        ).model_dump(mode="json"),
                    ),
                )
        except Exception:
            for path in uploaded:
                try:
                    storage.delete(Bucket.DOCUMENTS, path)
                except ServiceUnavailable:
                    log.error(
                        "replacement_slip_orphan_pdf_not_removed", gs_id=str(gs_id), path=path
                    )
            raise

    @staticmethod
    def _store_for(
        session: Session, actor: CurrentUser, store_id: UUID, verb: str
    ) -> dict[str, Any]:
        store = repo.get_store(session, store_id)
        if not store:
            raise NotFound("Intermediate Store not found", code="STORE_NOT_FOUND")
        if not repo.user_acts_for_store(session, actor.id, store_id):
            raise PermissionDenied(
                f"Only a user of {store['name']} {verb} (DEC-69)",
                code="NOT_STORE_USER",
                details={"store_code": store["code"]},
            )
        return store

    def _submit(
        self,
        session: Session,
        actor: CurrentUser,
        gs_id: UUID,
        payload: StoreAnalysisSubmitIn,
        storage: StorageService,
        on_uploaded: Callable[[str], None],
    ) -> StoreAnalysisGsOut:
        # 1. Lock the GS (serialises with the other stores' submissions and receipts).
        gs = repo.get_gs_header(session, gs_id, lock=True)
        if not gs:
            raise NotFound(f"Goods slip {gs_id} not found", code="GS_NOT_FOUND")
        store = self._store_for(session, actor, payload.store_id, "analyses its goods")
        if gs["status"] != ANALYSIS_STATUS:
            raise Conflict(
                f"Goods slip {gs['gs_no']} is not in store processing (status {gs['status']}); "
                "its analysis cannot be submitted",
                code="INVALID_GS_STATUS",
            )
        part = next(
            (
                s
                for s in repo.store_analysis_progress(session, gs_id)
                if s["store_id"] == store["id"]
            ),
            None,
        )
        if part is None:
            raise Conflict(f"{store['name']} has no goods on {gs['gs_no']}", code="STORE_NOT_ON_GS")
        if part["analysis_status"] == "SUBMITTED":
            raise Conflict(
                f"{store['name']} already submitted its analysis of {gs['gs_no']}",
                code="ANALYSIS_ALREADY_SUBMITTED",
            )
        if part["routing_status"] != READY_FOR_ANALYSIS:
            raise Conflict(
                f"The goods of {store['name']} on {gs['gs_no']} are not ready for analysis yet: "
                "everything must be routed and back from the departments first",
                code="NOT_READY_FOR_ANALYSIS",
                details={"routing_status": part["routing_status"]},
            )

        # 2. Validate: every group of the store exactly once, store options only, G-21 totals.
        all_groups = repo.store_analysis_groups(session, gs_id)
        groups = {
            (g["gs_item_id"], g["condition_field_id"]): g
            for g in all_groups
            if g["store_id"] == store["id"]
        }
        other_items = {g["gs_item_id"]: g for g in all_groups if g["store_id"] != store["id"]}
        version_id = gs["item_field_profile_version_id"]

        def where(g: dict[str, Any]) -> str:
            cond = f" ({g['condition_label']})" if g["condition_label"] else ""
            return f"Item #{g['line_no']} {g['product_name']}{cond}"

        seen: set[tuple[UUID, UUID | None]] = set()
        allowed: dict[UUID, dict[str, str]] = {}
        new_rows: list[tuple[dict[str, Any], str, int]] = []
        verdicts = self._verdicts(session)
        verdict_codes = self._verdict_codes(verdicts)
        locked = repo.locked_not_allowed(session, gs_id)
        for line in payload.lines:
            key = (line.gs_item_id, line.condition_field_id)
            grp = groups.get(key)
            if grp is None:
                other = other_items.get(line.gs_item_id)
                if other is not None:
                    raise PermissionDenied(
                        f"Item #{other['line_no']} belongs to "
                        f"{other['store_name'] or 'no Intermediate Store'}; only that store "
                        "analyses it (DEC-69)",
                        code="ITEM_OF_OTHER_STORE",
                    )
                raise ValidationFailed(
                    "A decision names an item / condition that is not part of the goods of "
                    f"{store['name']} on {gs['gs_no']}",
                    code="CONDITION_NOT_IN_ITEM",
                    details={
                        "gs_item_id": str(line.gs_item_id),
                        "condition_field_id": str(line.condition_field_id)
                        if line.condition_field_id
                        else None,
                    },
                )
            if key in seen:
                raise ValidationFailed(
                    f"{where(grp)} is listed more than once", code="DUPLICATE_LINE"
                )
            seen.add(key)
            if grp["product_id"] not in allowed:
                allowed[grp["product_id"]] = {
                    a["code"]: a["label"]
                    for a in repo.allowed_actions(session, grp["product_id"], version_id)
                }
            codes: set[str] = set()
            total = 0
            for d in line.decisions:
                if d.action_code in codes:
                    raise ValidationFailed(
                        f"{where(grp)}: {d.action_code} is listed twice", code="DUPLICATE_ACTION"
                    )
                codes.add(d.action_code)
                if d.qty == 0:
                    continue
                if d.action_code in STORE_RESERVED_ACTIONS:
                    raise PermissionDenied(
                        f"{where(grp)}: {d.action_code} is not a store analysis option; Issue CN "
                        "is decided by Management (DEC-69, DEC-70): send the pieces to Management "
                        "with the proposal Issue CN (DEC-75)",
                        code="ACTION_RESERVED",
                        details={"action_code": d.action_code},
                    )
                if d.action_code not in verdict_codes:
                    # DEC-75: the store decides Allowed (Send New / Send Repaired) or Not Allowed.
                    raise ValidationFailed(
                        f"{where(grp)}: {d.action_code} is not an "
                        f"{verdicts.allowed.label} / {verdicts.not_allowed.label} option",
                        code="ACTION_NOT_A_VERDICT",
                        details={"action_code": d.action_code},
                    )
                if d.action_code not in allowed[grp["product_id"]]:
                    raise SystemGuardViolation(
                        "G-21",
                        f"G-21: {d.action_code} is not allowed by the resolved profile of "
                        f"item #{grp['line_no']} ({grp['product_name']})",
                        details={"line_no": grp["line_no"], "action_code": d.action_code},
                    )
                total += d.qty
                new_rows.append((grp, d.action_code, d.qty))
            if total != grp["available_qty"]:
                raise SystemGuardViolation(
                    "G-21",
                    f"G-21: {where(grp)}: decisions total {total} pc(s), it has "
                    f"{grp['available_qty']} pc(s) to decide",
                    details={
                        "line_no": grp["line_no"],
                        "decided_qty": total,
                        "qty": grp["available_qty"],
                    },
                )
            # DEC-78: pieces received back Non-Working stay Not Allowed (the DB re-checks).
            _check_locked_not_allowed(
                where(grp),
                locked.get(key, 0),
                sum(d.qty for d in line.decisions if d.action_code in verdicts.not_allowed.actions),
                verdicts.not_allowed.label,
            )
        missing = sorted(
            {g["line_no"] for k, g in groups.items() if k not in seen and g["available_qty"] > 0}
        )
        if missing:
            raise ValidationFailed(
                f"Every item of {store['name']} needs its decision; missing item(s) "
                + ", ".join(f"#{n}" for n in missing),
                code="LINES_MISSING",
                details={"line_nos": missing},
            )
        # DEC-92: per item, the analysis keeps the Intermediate Store RI's Allowed / Not Allowed.
        ri_verdict = verdict_service.verdict_by_item(session, gs_id)
        if ri_verdict:
            per_item: dict[UUID, dict[str, Any]] = {}
            for grp in groups.values():
                if grp["gs_item_id"] in ri_verdict:
                    it = per_item.setdefault(
                        grp["gs_item_id"], {"grp": grp, "decided": 0, "na": 0, "locked": 0}
                    )
                    it["locked"] += locked.get((grp["gs_item_id"], grp["condition_field_id"]), 0)
            for grp, code, qty in new_rows:
                if grp["gs_item_id"] in per_item:
                    per_item[grp["gs_item_id"]]["decided"] += qty
                    if code in verdicts.not_allowed.actions:
                        per_item[grp["gs_item_id"]]["na"] += qty
            for item_id, it in per_item.items():
                verdict_service.check_store_not_allowed(
                    where=f"Item #{it['grp']['line_no']} {it['grp']['product_name']}",
                    verdict_na=ri_verdict[item_id][1],
                    decided=it["decided"],
                    not_allowed=it["na"],
                    locked=it["locked"],
                    label=verdicts.not_allowed.label,
                )

        # DEC-96: per item, the pieces a system rule fixed on a final action keep it.
        fixed = verdict_service.fixed_actions_by_item(session, gs_id)
        if fixed:
            per_fixed: dict[UUID, dict[str, Any]] = {}
            for grp, code, qty in new_rows:
                if grp["gs_item_id"] not in fixed:
                    continue
                it = per_fixed.setdefault(
                    grp["gs_item_id"], {"grp": grp, "decided": 0, "na": 0, "on": {}}
                )
                it["decided"] += qty
                if code in verdicts.not_allowed.actions:
                    it["na"] += qty
                it["on"][code] = it["on"].get(code, 0) + qty
            for item_id, it in per_fixed.items():
                verdict_service.check_fixed_actions(
                    where=f"Item #{it['grp']['line_no']} {it['grp']['product_name']}",
                    fixed=fixed[item_id],
                    decided=it["decided"],
                    not_allowed=it["na"],
                    on_action=it["on"],
                    labels=allowed[it["grp"]["product_id"]],
                )

        # 3. Write: the decisions (one revision for the store's part) and the submission.
        revision_no = repo.max_revision(session, gs_id) + 1
        remarks = (payload.remarks or "").strip() or None
        totals: dict[str, dict[str, Any]] = {}
        for grp, code, qty in new_rows:
            repo.insert_action(
                session,
                gs_item_id=grp["gs_item_id"],
                revision_no=revision_no,
                round_no=1,
                condition_field_id=grp["condition_field_id"],
                action_code=code,
                qty=qty,
                reason=remarks,
                decided_by=actor.id,
            )
            t = totals.setdefault(
                code,
                {
                    "action_code": code,
                    "label": allowed[grp["product_id"]].get(code, code),
                    "qty": 0,
                },
            )
            t["qty"] += qty
        # DEC-85: ready sellable pieces go to the Main Store (stock moves now, same transaction);
        # whatever the decisions send from the store (Send Repaired) must still be there.
        issued = self._issue_to_store(session, actor, gs, store, groups, payload.issue_to_store)
        ac_entry_service.assert_shipping_capacity(
            session, gs_id, {g["gs_item_id"] for g in groups.values()}
        )
        repo.insert_store_analysis(
            session,
            gs_id=gs_id,
            store_id=store["id"],
            totals=sorted(totals.values(), key=lambda t: str(t["action_code"])),
            remarks=remarks,
        )
        # The DB checks the same now (and again at commit): G-21 per store, G-20 conservation.
        repo.validate_store_analysis(session, gs_id)
        repo.validate_reconciliation(session, gs_id)

        # DEC-75 / Q36: the submission is recorded; pieces sent to Management (if any) are recorded
        # now, before the Accounts gate below, so the goods slip waits for Management. Nothing
        # selected = nothing goes to Management (the goods slip goes on to Accounts).
        if payload.management_lines:
            self._send_lines(
                session, actor, gs, payload.management_lines, payload.management_approval_reason
            )
        elif payload.management_approval_reason:
            raise ValidationFailed(
                "Select the pieces to send for Management approval (a note alone sends nothing)",
                code="MANAGEMENT_LINES_REQUIRED",
            )

        # 4. The store's analysis task closes; the last store completes the GS.
        gs_service.sync_step_task(
            session,
            gs_id=gs_id,
            step_code=ANALYSIS_TASK_STEP,
            role_id=store["role_id"],
            needed=False,
        )
        summary = ", ".join(f"{t['label']} {t['qty']}" for t in totals.values())
        notifications.publish(
            session,
            "STORE_ANALYSIS_SUBMITTED",
            title=f"{gs['gs_no']}: {store['name']} submitted its analysis",
            body=f"{actor.full_name}: {summary}." + (f" Remarks: {remarks}" if remarks else ""),
            entity_type="goods_slips",
            entity_id=gs_id,
            gs_id=gs_id,
            data={"gs_no": gs["gs_no"], "store_code": store["code"]},
            dedupe_key=f"store-analysis:{gs_id}:{store['id']}",
        )
        completed = repo.gs_store_analysis_complete(session, gs_id)
        if completed:
            gs_service.change_status_within_step(
                session,
                gs_id=gs_id,
                from_status=ANALYSIS_STATUS,
                to_status=ANALYSIS_DONE_STATUS,
                step_code=ANALYSIS_TASK_STEP,
                reason=f"Analysis submitted by every Intermediate Store (last: {store['name']})",
                by=actor.id,
            )
            notifications.publish(
                session,
                "GS_ANALYSIS_COMPLETED",
                title=f"{gs['gs_no']}: analysis completed by every store",
                body=f"{gs['party_name'] or 'Goods slip'}: every Intermediate Store submitted its "
                "analysis.",
                entity_type="goods_slips",
                entity_id=gs_id,
                gs_id=gs_id,
                data={"gs_no": gs["gs_no"]},
                dedupe_key=f"gs-analysis-completed:{gs_id}",
            )
            # DEC-71 (P11): with the Management gate passing, straight on to Accounts / hold.
            ac_entry_service.route_to_accounts(session, gs_id, actor, storage, on_uploaded)
        log.info(
            "store_analysis_submitted",
            gs_id=str(gs_id),
            store=store["code"],
            revision_no=revision_no,
            qty=sum(int(t["qty"]) for t in totals.values()),
            issued_to_store=issued,
            gs_completed=completed,
        )
        return self._gs(session, actor, gs_id)

    # --- DEC-88: Complete Sales Return -> Issue To Store --------------------------------------

    def issue_csr(
        self,
        actor: CurrentUser,
        gs_id: UUID,
        payload: CsrIssueToStoreIn,
        idem: IdempotencyKey,
        storage: StorageService,
    ) -> IdempotentResult:
        """DEC-88: one transaction; a duplicate Idempotency-Key returns the first result (G-16).
        The last store's issue routes the goods slip to Accounts, which stores the Replacement
        Slip PDF (removed again if the transaction rolls back)."""
        uploaded: list[str] = []
        try:
            with self._uow.transaction(actor.id) as session:
                return run_idempotent(
                    session,
                    idem,
                    actor.id,
                    lambda: (
                        200,
                        self._issue_csr(
                            session, actor, gs_id, payload, storage, uploaded.append
                        ).model_dump(mode="json"),
                    ),
                )
        except Exception:
            for path in uploaded:
                try:
                    storage.delete(Bucket.DOCUMENTS, path)
                except ServiceUnavailable:
                    log.error(
                        "replacement_slip_orphan_pdf_not_removed", gs_id=str(gs_id), path=path
                    )
            raise

    def _issue_csr(
        self,
        session: Session,
        actor: CurrentUser,
        gs_id: UUID,
        payload: CsrIssueToStoreIn,
        storage: StorageService,
        on_uploaded: Callable[[str], None],
    ) -> StoreAnalysisGsOut:
        """The store reviewed its pieces of the Complete Sales Return: every piece of its items
        moves Intermediate Store -> Main Store (rms_move_stock, rule f), Issue CN is recorded for
        the full qty (BR-09) and the store's part is submitted. The last store moves the goods
        slip to ANALYSIS_COMPLETED and on to Accounts (DEC-71). The DB checks the same rules."""
        gs = repo.get_gs_header(session, gs_id, lock=True)
        if not gs:
            raise NotFound(f"Goods slip {gs_id} not found", code="GS_NOT_FOUND")
        store = self._store_for(session, actor, payload.store_id, "issues its goods to the store")
        if not gs["is_csr"]:
            raise Conflict(
                f"Goods slip {gs['gs_no']} is not a Complete Sales Return; its store analysis "
                "decides the pieces",
                code="NOT_COMPLETE_SALES_RETURN",
            )
        if gs["status"] not in CSR_ISSUE_STATUSES:
            raise Conflict(
                f"Goods slip {gs['gs_no']} is {gs['status']}; its pieces can no longer be issued "
                "to the store",
                code="INVALID_GS_STATUS",
                details={"status": gs["status"]},
            )
        part = next(
            (
                s
                for s in repo.store_analysis_progress(session, gs_id)
                if s["store_id"] == store["id"]
            ),
            None,
        )
        if part is None:
            raise Conflict(f"{store['name']} has no goods on {gs['gs_no']}", code="STORE_NOT_ON_GS")
        if part["analysis_status"] == "SUBMITTED":
            raise Conflict(
                f"{store['name']} already issued its pieces of {gs['gs_no']} to the store",
                code="ANALYSIS_ALREADY_SUBMITTED",
            )
        if part["routing_status"] != READY_FOR_ANALYSIS:
            raise Conflict(
                f"{store['name']} must acknowledge its transfer slip of {gs['gs_no']} first",
                code="NOT_ACKNOWLEDGED",
                details={"routing_status": part["routing_status"]},
            )
        groups = {
            (g["gs_item_id"], g["condition_field_id"]): g
            for g in repo.store_analysis_groups(session, gs_id)
            if g["store_id"] == store["id"] and int(g["available_qty"]) > 0
        }
        if not groups:
            raise Conflict(
                f"{store['name']} has nothing to issue on {gs['gs_no']}", code="NOTHING_TO_ISSUE"
            )
        remarks = (payload.remarks or "").strip() or None
        revision_no = repo.max_revision(session, gs_id) + 1
        label = repo.action_labels(session, [CSR_ACTION]).get(CSR_ACTION, CSR_ACTION)
        # 1. Stock: every piece to the Main Store (DEC-85 Issue To Store mechanics).
        issued = self._issue_to_store(
            session,
            actor,
            gs,
            store,
            groups,
            [
                IssueToStoreLineIn(gs_item_id=g["gs_item_id"], qty=int(g["available_qty"]))
                for g in sorted(groups.values(), key=lambda g: g["line_no"])
            ],
            csr=True,
        )
        # 2. The decision: Issue CN for every piece (BR-09).
        for g in groups.values():
            repo.insert_action(
                session,
                gs_item_id=g["gs_item_id"],
                revision_no=revision_no,
                round_no=1,
                condition_field_id=None,
                action_code=CSR_ACTION,
                qty=int(g["available_qty"]),
                reason=remarks or "Complete Sales Return issued to the store (DEC-88)",
                decided_by=actor.id,
            )
        # 3. The store's part is submitted.
        repo.insert_store_analysis(
            session,
            gs_id=gs_id,
            store_id=store["id"],
            totals=[{"action_code": CSR_ACTION, "label": label, "qty": issued}],
            remarks=remarks,
        )
        repo.validate_store_analysis(session, gs_id)
        gs_service.sync_step_task(
            session,
            gs_id=gs_id,
            step_code=ANALYSIS_TASK_STEP,
            role_id=store["role_id"],
            needed=False,
        )
        notifications.publish(
            session,
            "STORE_ANALYSIS_SUBMITTED",
            title=f"{gs['gs_no']}: {store['name']} issued {issued} pc to the store",
            body=f"{actor.full_name}: Complete Sales Return received into stock."
            + (f" Remarks: {remarks}" if remarks else ""),
            entity_type="goods_slips",
            entity_id=gs_id,
            gs_id=gs_id,
            data={"gs_no": gs["gs_no"], "store_code": store["code"]},
            dedupe_key=f"store-analysis:{gs_id}:{store['id']}",
        )
        completed = repo.gs_store_analysis_complete(session, gs_id)
        if completed:
            gs_service.change_status_within_step(
                session,
                gs_id=gs_id,
                from_status=str(gs["status"]),
                to_status=ANALYSIS_DONE_STATUS,
                step_code=ANALYSIS_TASK_STEP,
                reason=(
                    "Complete Sales Return issued to the store by every Intermediate Store "
                    f"(last: {store['name']}, DEC-88)"
                ),
                by=actor.id,
            )
            # DEC-71: straight on to Accounts (the CSR needs no Management approval, DEC-88).
            ac_entry_service.route_to_accounts(session, gs_id, actor, storage, on_uploaded)
        log.info(
            "csr_issued_to_store",
            gs_id=str(gs_id),
            store=store["code"],
            qty=issued,
            gs_completed=completed,
        )
        return self._gs(session, actor, gs_id)

    @staticmethod
    def _issue_to_store(
        session: Session,
        actor: CurrentUser,
        gs: dict[str, Any],
        store: dict[str, Any],
        groups: dict[tuple[UUID, UUID | None], dict[str, Any]],
        lines: list[IssueToStoreLineIn],
        *,
        csr: bool = False,
    ) -> int:
        """DEC-85: move the marked ready-packed sellable pieces of the store's items from the
        Intermediate Store to the Main Store (rms_move_stock, rule f) and record them. The DB
        guard re-checks the store user, the status, the issuable qty and the movement."""
        if not lines:
            return 0
        items = {g["gs_item_id"]: g for g in groups.values()}
        state = repo.issue_to_store_by_item(session, gs["id"])
        store_loc = repo.store_location_id(session, store["id"])
        main = ledger_service.get_location_by_code(session, MAIN_STORE_LOCATION)
        if store_loc is None or main is None:
            log.error(
                "issue_to_store_location_missing",
                store=store["code"],
                main_store=main is not None,
            )
            raise Conflict(
                f"Stock location of {store['name']} or {MAIN_STORE_LOCATION} is not configured",
                code="LOCATION_NOT_FOUND",
            )
        seen: set[UUID] = set()
        total = 0
        for ln in lines:
            grp = items.get(ln.gs_item_id)
            if grp is None:
                raise ValidationFailed(
                    f"Issue To Store names an item that is not part of the goods of "
                    f"{store['name']} on {gs['gs_no']}",
                    code="ITEM_NOT_IN_STORE",
                    details={"gs_item_id": str(ln.gs_item_id)},
                )
            where = f"Item #{grp['line_no']} {grp['product_name']}"
            if ln.gs_item_id in seen:
                raise ValidationFailed(f"{where} is listed more than once", code="DUPLICATE_LINE")
            seen.add(ln.gs_item_id)
            # DEC-88: a Complete Sales Return issues every piece of the item in the store.
            free = (
                int(grp["available_qty"])
                if csr
                else int(state.get(ln.gs_item_id, {}).get("issuable_qty", 0))
            )
            if ln.qty > free:
                raise ValidationFailed(
                    f"{where}: {ln.qty} pc(s) cannot be issued to the store; only {free} pc(s) "
                    "came back from the departments as ready sellable goods",
                    code="ISSUE_TO_STORE_TOO_MANY",
                    details={"line_no": grp["line_no"], "qty": ln.qty, "issuable_qty": free},
                )
            lot_id = ac_entry_service.lot_for_item(session, ln.gs_item_id)
            if lot_id is None:
                raise ValidationFailed(
                    f"{where}: no stock lot found for the item", code="LOT_NOT_FOUND"
                )
            movement_id = ledger_service.move_stock(
                session,
                lot_id=lot_id,
                from_location_id=store_loc,
                to_location_id=main["id"],
                qty=ln.qty,
                movement_type="ISSUE",
                reference_type="GS_STORE_ISSUE",
                reference_id=gs["id"],
                idempotency_key=f"gs-store-issue:{gs['id']}:{ln.gs_item_id}",
                actor_id=actor.id,
                reason=f"Issue To Store from {store['name']} ({gs['gs_no']})",
            )
            repo.insert_store_issue_line(
                session,
                gs_id=gs["id"],
                gs_item_id=ln.gs_item_id,
                store_id=store["id"],
                qty=ln.qty,
                stock_movement_id=movement_id,
            )
            total += ln.qty
        log.info("issued_to_store", gs_id=str(gs["id"]), store=store["code"], qty=total)
        return total

    def _send_lines(
        self,
        session: Session,
        actor: CurrentUser,
        gs: dict[str, Any],
        lines: list[ManagementLineIn],
        note: str | None,
    ) -> None:
        """DEC-75: pieces (item + condition + current decision + qty) go to Management with a
        proposed action. They join the OPEN request of the goods slip, or open one. At Accounts
        (entry not completed) or on hold the Replacement Slip is withdrawn first (DEC-71), so the
        goods slip waits for Management again. The DB guard checks the same rules."""
        gs_id = gs["id"]
        if gs["status"] not in SEND_STATUSES:
            raise Conflict(
                f"{gs['gs_no']} is {gs['status']}: pieces are sent for Management approval from "
                "the store analysis until Accounts completes the goods slip",
                code="INVALID_GS_STATUS",
                details={"status": gs["status"]},
            )
        if gs["status"] == "ACCOUNTS_PENDING" and ac_entry_service.accounts_entry_completed(
            session, gs_id
        ):
            raise Conflict(
                f"Accounts completed {gs['gs_no']}; its pieces can no longer be sent to Management",
                code="ACCOUNTS_COMPLETED",
            )
        version_id = gs["item_field_profile_version_id"]
        groups = {
            (g["gs_item_id"], g["condition_field_id"]): g
            for g in repo.store_analysis_groups(session, gs_id)
        }
        progress = {s["store_id"]: s for s in repo.store_analysis_progress(session, gs_id)}
        proposals = {p.code: p.label for p in self._proposals(session)}
        acts: dict[UUID, bool] = {}
        # DEC-92 (P2b): RI sends the party's objections for any item (any store).
        party = verdict_service.handles_party_actions(session, actor)
        current: dict[tuple[UUID, UUID | None, str], dict[str, Any]] = {}
        for a in repo.current_actions(session, gs_id, 1):
            current[(a["gs_item_id"], a["condition_field_id"], a["action_code"])] = a

        def where(g: dict[str, Any]) -> str:
            cond = f" ({g['condition_label']})" if g["condition_label"] else ""
            return f"Item #{g['line_no']} {g['product_name']}{cond}"

        wanted: dict[tuple[UUID, UUID | None, str, str], int] = {}
        for ln in lines:
            key = (ln.gs_item_id, ln.condition_field_id)
            grp = groups.get(key)
            if grp is None:
                raise ValidationFailed(
                    f"A selected piece is not on {gs['gs_no']}",
                    code="CONDITION_NOT_IN_ITEM",
                    details={"gs_item_id": str(ln.gs_item_id)},
                )
            if not (party or self._acts_for(session, actor, acts, grp["store_id"])):
                raise PermissionDenied(
                    f"{where(grp)} belongs to {grp['store_name'] or 'no Intermediate Store'}; "
                    "only a user of that store (or the Intermediate Store RI) sends its pieces to "
                    "Management",
                    code="ITEM_OF_OTHER_STORE",
                )
            part = progress.get(grp["store_id"])
            if part is None or part["analysis_status"] != "SUBMITTED":
                raise Conflict(
                    f"{grp['store_name']} sends pieces to Management with or after its analysis "
                    "submission",
                    code="ANALYSIS_NOT_SUBMITTED",
                )
            if ln.proposed_action_code not in proposals:
                raise ValidationFailed(
                    f"{where(grp)}: {ln.proposed_action_code} is not a proposal for Management "
                    f"(options: {', '.join(proposals.values())})",
                    code="PROPOSAL_NOT_ALLOWED",
                )
            if ln.proposed_action_code == ln.from_action_code:
                raise ValidationFailed(
                    f"{where(grp)}: the proposal is the same as the current decision",
                    code="PROPOSAL_UNCHANGED",
                )
            if (ln.gs_item_id, ln.condition_field_id, ln.from_action_code) not in current:
                raise ValidationFailed(
                    f"{where(grp)}: no current {ln.from_action_code} decision to send",
                    code="DECISION_NOT_FOUND",
                )
            allowed = {
                a["code"] for a in repo.allowed_actions(session, grp["product_id"], version_id)
            }
            if ln.proposed_action_code not in allowed:
                raise SystemGuardViolation(
                    "G-21",
                    f"G-21: {ln.proposed_action_code} is not allowed by the resolved profile of "
                    f"item #{grp['line_no']} ({grp['product_name']})",
                    details={"line_no": grp["line_no"], "action_code": ln.proposed_action_code},
                )
            k = (ln.gs_item_id, ln.condition_field_id, ln.from_action_code, ln.proposed_action_code)
            wanted[k] = wanted.get(k, 0) + ln.qty
        # Free pieces per current decision (already in an OPEN request = not free).
        per_from: dict[tuple[UUID, UUID | None, str], int] = {}
        for (item_id, cond_id, from_code, _), qty in wanted.items():
            per_from[(item_id, cond_id, from_code)] = (
                per_from.get((item_id, cond_id, from_code), 0) + qty
            )
        for (item_id, cond_id, from_code), qty in per_from.items():
            free = repo.request_free_qty(session, item_id, cond_id, from_code)
            if qty > free:
                grp = groups[(item_id, cond_id)]
                label = current[(item_id, cond_id, from_code)]["label"]
                raise ValidationFailed(
                    f"{where(grp)}: {free} pc(s) of {label} are free to send, not {qty}",
                    code="QTY_EXCEEDS_FREE",
                    details={"line_no": grp["line_no"], "free_qty": free, "qty": qty},
                )
        # DEC-78: pieces received back Non-Working stay Not Allowed: they are never sent to
        # Management for another action (the DB re-checks per line).
        locked = repo.locked_not_allowed(session, gs_id)
        na_codes = set(self._verdicts(session).not_allowed.actions)
        na_wanted: dict[tuple[UUID, UUID | None], int] = {}
        for (item_id, cond_id, from_code), qty in per_from.items():
            if from_code in na_codes:
                na_wanted[(item_id, cond_id)] = na_wanted.get((item_id, cond_id), 0) + qty
        for gkey, qty in na_wanted.items():
            if not locked.get(gkey):
                continue
            free = (
                sum(repo.request_free_qty(session, gkey[0], gkey[1], c) for c in na_codes)
                - locked[gkey]
            )
            if qty > free:
                grp = groups[gkey]
                raise ValidationFailed(
                    f"{where(grp)}: {locked[gkey]} pc(s) came back Non-Working and stay Not "
                    f"Allowed; {max(free, 0)} pc(s) are free to send, not {qty}",
                    code="NON_WORKING_NOT_ALLOWED",
                    details={
                        "line_no": grp["line_no"],
                        "locked_qty": locked[gkey],
                        "free_qty": max(free, 0),
                        "qty": qty,
                    },
                )

        parts: list[str] = []
        for (item_id, cond_id, from_code, prop), qty in wanted.items():
            grp = groups[(item_id, cond_id)]
            parts.append(
                f"{where(grp)}: {qty} pc(s) {current[(item_id, cond_id, from_code)]['label']} → "
                f"{proposals[prop]}"
            )
        summary = "; ".join(parts)
        note = (note or "").strip()
        reason_text = summary + (f". Note: {note}" if note else "")
        if len(reason_text) > REQUEST_REASON_MAX:
            reason_text = reason_text[: REQUEST_REASON_MAX - 1] + "…"

        if gs["status"] in REOPEN_STATUSES:
            # DEC-71: withdraw the Replacement Slip / leave the hold (same transaction).
            ac_entry_service.reopen_for_management(
                session, gs_id, actor, f"pieces sent to Management by a store: {summary}"[:400]
            )
        first_store = groups[(lines[0].gs_item_id, lines[0].condition_field_id)]["store_id"]
        open_request = next(
            (r for r in repo.list_approval_requests(session, gs_id) if r["status"] == "OPEN"), None
        )
        request_id = (
            open_request["id"]
            if open_request
            else repo.insert_approval_request(
                session, gs_id=gs_id, store_id=first_store, reason=reason_text
            )
        )
        for (item_id, cond_id, from_code, prop), qty in wanted.items():
            repo.insert_request_line(
                session,
                request_id=request_id,
                gs_id=gs_id,
                gs_item_id=item_id,
                condition_field_id=cond_id,
                from_action_code=from_code,
                proposed_action_code=prop,
                qty=qty,
            )
        total = sum(wanted.values())
        notifications.publish(
            session,
            "MANAGEMENT_APPROVAL_REQUESTED",
            title=f"{gs['gs_no']}: {total} pc(s) sent for Management approval",
            body=f"{actor.full_name}: {reason_text}",
            entity_type="gs_management_approval_requests",
            entity_id=request_id,
            gs_id=gs_id,
            data={"gs_no": gs["gs_no"], "qty": total},
            dedupe_key=f"mgmt-lines:{request_id}:{len(repo.request_lines(session, gs_id))}",
        )
        log.info(
            "management_lines_sent",
            gs_id=str(gs_id),
            request_id=str(request_id),
            lines=len(wanted),
            qty=total,
            reopened=gs["status"] in REOPEN_STATUSES,
        )

    # --- send for Management approval --------------------------------------------------------

    def request_approval(
        self,
        actor: CurrentUser,
        gs_id: UUID,
        payload: ManagementApprovalRequestIn,
        idem: IdempotencyKey,
    ) -> IdempotentResult:
        """DEC-75: a store user sends selected pieces (item + qty + proposed action) for
        Management approval, at any time after its submission until Accounts completes the goods
        slip. One transaction; a duplicate Idempotency-Key returns the first result (G-16)."""
        with self._uow.transaction(actor.id) as session:
            return run_idempotent(
                session,
                idem,
                actor.id,
                lambda: (
                    200,
                    self._request_approval(session, actor, gs_id, payload).model_dump(mode="json"),
                ),
            )

    def _request_approval(
        self,
        session: Session,
        actor: CurrentUser,
        gs_id: UUID,
        payload: ManagementApprovalRequestIn,
    ) -> StoreAnalysisGsOut:
        gs = repo.get_gs_header(session, gs_id, lock=True)
        if not gs:
            raise NotFound(f"Goods slip {gs_id} not found", code="GS_NOT_FOUND")
        self._send_lines(session, actor, gs, payload.lines, payload.reason)
        return self._gs(session, actor, gs_id)
