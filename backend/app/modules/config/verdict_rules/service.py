"""Verdict rules admin (DEC-95, user request 2026-12-23).

A verdict rule decides Allowed / Not Allowed automatically for every goods-slip line of a product
+ condition (category, sub-category or product scope; the narrowest active rule wins). Such a line
is locked for the Intermediate Store RI (item_verdicts service + DB trigger
gs_item_verdicts_rule_guard); RI decides only lines without a rule. RI_DECIDES hands one product
(or sub-category) of a ruled scope back to RI.

The Admin adds rules and changes their verdict, note or active flag at any time; a change applies
to verdicts finalised after it (a finalised verdict keeps the rule it was decided by). The scope and
condition of a rule never change and rules are never deleted (DB trigger verdict_rules_guard):
deactivate one and add another. Every change goes to the config change log.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

import structlog
from pydantic import ValidationError as PydanticValidationError
from sqlalchemy.orm import Session

from app.core.db import UnitOfWork
from app.core.errors import Conflict, NotFound, ValidationFailed
from app.core.idempotency import IdempotencyKey, IdempotentResult, run_idempotent
from app.core.security import CurrentUser
from app.modules.config.verdict_rules import repository as repo
from app.modules.config.verdict_rules.schemas import (
    CategoryOption,
    ConditionOption,
    ProductOption,
    VerdictLabels,
    VerdictRuleCreate,
    VerdictRuleOut,
    VerdictRulesOut,
    VerdictRuleUpdate,
)

log = structlog.get_logger(__name__)

VERDICTS_SETTING = "store_analysis.verdicts"


def _labels(session: Session) -> VerdictLabels:
    raw = repo.get_setting(session, VERDICTS_SETTING)
    try:
        return VerdictLabels(
            allowed=str(raw["allowed"]["label"]), not_allowed=str(raw["not_allowed"]["label"])
        )
    except (TypeError, KeyError, PydanticValidationError):
        log.error("verdict_labels_setting_invalid", key=VERDICTS_SETTING, value=raw)
        raise Conflict(
            f"System setting '{VERDICTS_SETTING}' is missing or invalid",
            code="SETTING_INVALID",
            details={"key": VERDICTS_SETTING},
        ) from None


def _scope_id(payload: VerdictRuleCreate) -> UUID:
    value = {
        "CATEGORY": payload.category_id,
        "SUBCATEGORY": payload.subcategory_id,
        "PRODUCT": payload.product_id,
    }[payload.scope_type]
    if value is None:  # pragma: no cover - the schema validator refuses it
        raise ValidationFailed("The rule names no scope", code="SCOPE_REQUIRED")
    return value


class VerdictRuleService:
    def __init__(self, uow: UnitOfWork) -> None:
        self._uow = uow

    def overview(self, user: CurrentUser) -> VerdictRulesOut:
        with self._uow.transaction(user.id) as session:
            return VerdictRulesOut(
                rules=[VerdictRuleOut.model_validate(r) for r in repo.list_rules(session)],
                conditions=[ConditionOption.model_validate(c) for c in repo.conditions(session)],
                categories=[CategoryOption.model_validate(c) for c in repo.categories(session)],
                labels=_labels(session),
            )

    def products(self, user: CurrentUser, q: str, limit: int) -> list[ProductOption]:
        with self._uow.transaction(user.id) as session:
            rows = repo.search_products(session, " ".join(q.split()), limit)
            return [ProductOption.model_validate(r) for r in rows]

    def create(
        self, user: CurrentUser, payload: VerdictRuleCreate, idem: IdempotencyKey
    ) -> IdempotentResult:
        scope_id = _scope_id(payload)
        with self._uow.transaction(user.id) as session:

            def command() -> tuple[int, VerdictRuleOut]:
                cond = repo.condition(session, payload.condition_field_id)
                if cond is None:
                    raise ValidationFailed(
                        "Unknown condition",
                        code="CONDITION_NOT_FOUND",
                        details={"condition_field_id": str(payload.condition_field_id)},
                    )
                if not repo.scope_exists(session, payload.scope_type, scope_id):
                    raise ValidationFailed(
                        f"Unknown or inactive {payload.scope_type.lower()}",
                        code="SCOPE_NOT_FOUND",
                        details={"scope_type": payload.scope_type, "scope_id": str(scope_id)},
                    )
                existing = repo.find_rule(
                    session, payload.scope_type, scope_id, payload.condition_field_id
                )
                if existing is not None:
                    raise Conflict(
                        f"A rule for {cond['label']} already exists here; change that rule",
                        code="DUPLICATE_RULE",
                        details={"rule_id": str(existing["id"])},
                    )
                rule_id = repo.insert_rule(
                    session,
                    {
                        "scope_type": payload.scope_type,
                        "category_id": payload.category_id,
                        "subcategory_id": payload.subcategory_id,
                        "product_id": payload.product_id,
                        "condition_field_id": payload.condition_field_id,
                        "verdict": payload.verdict,
                        "note": (payload.note or "").strip() or None,
                    },
                )
                row = repo.get_rule(session, rule_id)
                if row is None:
                    raise NotFound("Verdict rule not found after insert")
                repo.log_config_change(
                    session,
                    entity_id=str(rule_id),
                    action="VERDICT_RULE_CREATE",
                    before=None,
                    after=row,
                    reason=payload.reason or "Verdict rule created (DEC-95)",
                )
                log.info(
                    "verdict_rule_created",
                    scope_type=payload.scope_type,
                    scope_id=str(scope_id),
                    condition=cond["code"],
                    verdict=payload.verdict,
                )
                return 201, VerdictRuleOut.model_validate(row)

            return run_idempotent(session, idem, user.id, command)

    def update(
        self, user: CurrentUser, rule_id: UUID, payload: VerdictRuleUpdate
    ) -> VerdictRuleOut:
        with self._uow.transaction(user.id) as session:
            current = repo.get_rule(session, rule_id, for_update=True)
            if current is None:
                raise NotFound("Verdict rule not found", code="RULE_NOT_FOUND")
            data: dict[str, Any] = {
                k: v
                for k, v in payload.model_dump(exclude_unset=True, exclude={"reason"}).items()
                if v is not None or k == "note"
            }
            if "note" in data:
                data["note"] = (data["note"] or "").strip() or None
            data = {k: v for k, v in data.items() if v != current[k]}
            if not data:
                return VerdictRuleOut.model_validate(current)
            repo.update_rule(session, rule_id, data)
            row = repo.get_rule(session, rule_id)
            if row is None:
                raise NotFound("Verdict rule not found", code="RULE_NOT_FOUND")
            repo.log_config_change(
                session,
                entity_id=str(rule_id),
                action="VERDICT_RULE_UPDATE",
                before=current,
                after=row,
                reason=payload.reason or "Verdict rule updated (DEC-95)",
            )
            log.info(
                "verdict_rule_updated",
                rule_id=str(rule_id),
                condition=row["condition_code"],
                fields=sorted(data),
            )
            return VerdictRuleOut.model_validate(row)
