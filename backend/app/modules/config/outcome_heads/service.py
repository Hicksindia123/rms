"""Received-back heads admin (DEC-82, user request 2026-12-08).

A head is what a department's pieces come back as (AMD-14 / DEC-43). Its scope
(department_outcome_head_categories, DEC-77 / DEC-81): a sub-category with heads of its own uses
only those, else its category's heads, else the heads mapped to nothing (shared). The rule lives
in rms_private.outcome_head_ids_for_item; the receipt-line trigger enforces it.

G-18: the code is immutable (DB trigger + no code on update); heads are never deleted (receipts
keep snapshots of code, label and flags, so an edit only affects future receipts).
DEC-78: "forces Not Allowed" is not for wastage or back-to-routing heads (DB CHECK, mirrored here).
DEC-92: the disposition (Fresh / Repaired / Not Repaired) says where the pieces stand after the
receipt; it is snapshotted on each receipt line, so a change affects future receipts only. It is not
for wastage or back-to-routing heads (those pieces do not stay in the store), and system heads
(MERCURY_PENDING) are never changed by hand.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

import structlog

from app.core.db import UnitOfWork
from app.core.errors import Conflict, NotFound, ValidationFailed
from app.core.idempotency import IdempotencyKey, IdempotentResult, run_idempotent
from app.core.security import CurrentUser
from app.modules.config.outcome_heads import repository as repo
from app.modules.config.outcome_heads.schemas import (
    HeadTreeCategory,
    OutcomeHeadAdminOut,
    OutcomeHeadCreate,
    OutcomeHeadUpdate,
)
from app.modules.masters.product_import import CODE_PATTERN, code_from_name

log = structlog.get_logger(__name__)

_FLAGS = (
    "is_wastage",
    "returns_to_routing",
    "forces_not_allowed",
    "requires_weight",
    "can_issue_to_store",
)


def _check_flags(flags: dict[str, bool]) -> None:
    if flags["forces_not_allowed"] and (flags["is_wastage"] or flags["returns_to_routing"]):
        raise ValidationFailed(
            "“Forces Not Allowed” cannot be combined with Wastage or Back to routing: those "
            "pieces are not analysed by the store",
            code="HEAD_FLAGS_CONFLICT",
        )
    # DEC-85 (mirrors the DB CHECK): only pieces that come back to the store unchanged and
    # analysable can be ready sellable goods.
    if flags.get("can_issue_to_store") and any(
        flags[f]
        for f in ("is_wastage", "returns_to_routing", "forces_not_allowed", "requires_weight")
    ):
        raise ValidationFailed(
            "“Can be issued to store” cannot be combined with Wastage, Back to routing, Forces "
            "Not Allowed or Requires weight",
            code="HEAD_FLAGS_CONFLICT",
        )


def _check_disposition(disposition: str | None, flags: dict[str, bool]) -> None:
    if disposition is not None and (flags["is_wastage"] or flags["returns_to_routing"]):
        raise ValidationFailed(
            "A disposition (Fresh / Repaired / Not Repaired) is for pieces that stay in the store; "
            "it cannot be combined with Wastage or Back to routing",
            code="HEAD_DISPOSITION_CONFLICT",
        )


def _check_scope(session: Any, category_ids: list[UUID], subcategory_ids: list[UUID]) -> None:
    unknown_c = set(category_ids) - repo.existing_category_ids(session, category_ids)
    unknown_s = set(subcategory_ids) - repo.existing_subcategory_ids(session, subcategory_ids)
    if unknown_c or unknown_s:
        raise ValidationFailed(
            "Unknown category or sub-category in the scope",
            code="SCOPE_NOT_FOUND",
            details={
                "category_ids": sorted(str(c) for c in unknown_c),
                "subcategory_ids": sorted(str(s) for s in unknown_s),
            },
        )


class OutcomeHeadService:
    def __init__(self, uow: UnitOfWork) -> None:
        self._uow = uow

    def list_heads(self, user: CurrentUser) -> list[OutcomeHeadAdminOut]:
        with self._uow.transaction(user.id) as session:
            return [OutcomeHeadAdminOut.model_validate(r) for r in repo.list_heads(session)]

    def scope_tree(self, user: CurrentUser) -> list[HeadTreeCategory]:
        with self._uow.transaction(user.id) as session:
            return [HeadTreeCategory.model_validate(r) for r in repo.scope_tree(session)]

    def create_head(
        self, user: CurrentUser, payload: OutcomeHeadCreate, idem: IdempotencyKey
    ) -> IdempotentResult:
        label = " ".join(payload.label.split())
        code = payload.code or code_from_name(label)
        if not CODE_PATTERN.fullmatch(code):
            raise ValidationFailed(
                "Cannot derive a code from this label; enter a code (A-Z, 0-9, _)",
                code="HEAD_CODE_REQUIRED",
            )
        flags = {f: bool(getattr(payload, f)) for f in _FLAGS}
        _check_flags(flags)
        _check_disposition(payload.disposition, flags)
        cats = list(dict.fromkeys(payload.category_ids))
        subs = list(dict.fromkeys(payload.subcategory_ids))

        with self._uow.transaction(user.id) as session:

            def command() -> tuple[int, OutcomeHeadAdminOut]:
                if repo.code_exists(session, code):
                    raise Conflict(
                        f"A received-back head with code {code} already exists",
                        code="DUPLICATE_CODE",
                        details={"code": code},
                    )
                _check_scope(session, cats, subs)
                sort_order = (
                    payload.sort_order
                    if payload.sort_order is not None
                    else repo.next_sort_order(session)
                )
                head_id = repo.insert_head(
                    session,
                    {
                        "code": code,
                        "label": label,
                        "description": payload.description,
                        "disposition": payload.disposition,
                        "sort_order": sort_order,
                        **flags,
                    },
                )
                repo.replace_scope(session, head_id, cats, subs)
                row = repo.get_head(session, head_id)
                if row is None:
                    raise NotFound("Received-back head not found after insert")
                repo.log_config_change(
                    session,
                    entity_id=str(head_id),
                    action="OUTCOME_HEAD_CREATE",
                    before=None,
                    after=row,
                    reason=payload.reason or "Received-back head created (DEC-82)",
                )
                log.info("outcome_head_created", code=code, categories=len(cats), subs=len(subs))
                return 201, OutcomeHeadAdminOut.model_validate(row)

            return run_idempotent(session, idem, user.id, command)

    def update_head(
        self, user: CurrentUser, head_id: UUID, payload: OutcomeHeadUpdate
    ) -> OutcomeHeadAdminOut:
        with self._uow.transaction(user.id) as session:
            current = repo.get_head(session, head_id, for_update=True)
            if current is None:
                raise NotFound("Received-back head not found", code="HEAD_NOT_FOUND")
            data = payload.model_dump(
                exclude_unset=True, exclude={"reason", "category_ids", "subcategory_ids"}
            )
            # Nulls mean "unchanged" except for the description and the disposition (null clears).
            data = {
                k: v
                for k, v in data.items()
                if v is not None or k in ("description", "disposition")
            }
            if "label" in data:
                data["label"] = " ".join(str(data["label"]).split())
            merged = {f: bool(data.get(f, current[f])) for f in _FLAGS}
            _check_flags(merged)
            if (
                "disposition" in data
                and data["disposition"] != current.get("disposition")
                and current.get("is_system")
            ):
                raise ValidationFailed(
                    f"{current['code']} is a system head; its disposition is fixed",
                    code="HEAD_SYSTEM",
                )
            _check_disposition(data.get("disposition", current.get("disposition")), merged)
            if (
                data.get("can_issue_to_store")
                and (current.get("destination_location_code") or "INTERMEDIATE_STORE")
                != "INTERMEDIATE_STORE"
            ):
                raise ValidationFailed(
                    "Pieces received with this head do not come back to the store; they cannot "
                    "be issued to store (DEC-85)",
                    code="HEAD_FLAGS_CONFLICT",
                )

            scope_changed = payload.category_ids is not None or payload.subcategory_ids is not None
            if scope_changed:
                cats = list(
                    dict.fromkeys(
                        payload.category_ids
                        if payload.category_ids is not None
                        else [UUID(str(c["id"])) for c in current["categories"]]
                    )
                )
                subs = list(
                    dict.fromkeys(
                        payload.subcategory_ids
                        if payload.subcategory_ids is not None
                        else [UUID(str(s["id"])) for s in current["subcategories"]]
                    )
                )
                _check_scope(session, cats, subs)
            if not data and not scope_changed:
                return OutcomeHeadAdminOut.model_validate(current)

            repo.update_head(session, head_id, data)
            if scope_changed:
                repo.replace_scope(session, head_id, cats, subs)
            row = repo.get_head(session, head_id)
            if row is None:
                raise NotFound("Received-back head not found", code="HEAD_NOT_FOUND")
            repo.log_config_change(
                session,
                entity_id=str(head_id),
                action="OUTCOME_HEAD_UPDATE",
                before=current,
                after=row,
                reason=payload.reason or "Received-back head updated (DEC-82)",
            )
            log.info("outcome_head_updated", code=row["code"], fields=sorted(data))
            return OutcomeHeadAdminOut.model_validate(row)
