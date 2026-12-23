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

DEC-96: a rule may also fix the final action of the Analysis for the pieces it Allowed (an allowed
action of store_analysis.verdicts, e.g. Send New) and the department (+ reason) the store must
route the pieces to. Both are optional; the routing / Analysis services and DB triggers enforce
them (ROUTING_RULE_LOCKED / ACTION_RULE_LOCKED).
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
    ActionOption,
    CategoryOption,
    ConditionOption,
    DepartmentOption,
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


def _allowed_actions(session: Session) -> list[str]:
    raw = repo.get_setting(session, VERDICTS_SETTING)
    try:
        return [str(c) for c in raw["allowed"]["actions"]]
    except (TypeError, KeyError):
        log.error("verdict_actions_setting_invalid", key=VERDICTS_SETTING, value=raw)
        raise Conflict(
            f"System setting '{VERDICTS_SETTING}' is missing or invalid",
            code="SETTING_INVALID",
            details={"key": VERDICTS_SETTING},
        ) from None


def _check_fixed_values(
    session: Session,
    *,
    verdict: str,
    action: str | None,
    department: str | None,
    reason: str | None,
) -> None:
    """DEC-96: a fixed action only on an Allowed rule and one of the Allowed actions; a fixed
    reason only with its department (the DB trigger verdict_rules_values_check repeats this)."""
    if action is not None:
        if verdict != "ALLOWED":
            raise ValidationFailed(
                "A fixed final action belongs to an Allowed rule",
                code="FIXED_ACTION_NEEDS_ALLOWED",
            )
        if action not in _allowed_actions(session) or not repo.action_labels(session, [action]):
            raise ValidationFailed(
                f"{action} is not an Allowed final action",
                code="FIXED_ACTION_INVALID",
                details={"fixed_action_code": action},
            )
    if reason is not None and department is None:
        raise ValidationFailed(
            "A fixed reason needs its department", code="ROUTE_REASON_NEEDS_DEPARTMENT"
        )
    if department is not None:
        dept = next((d for d in repo.departments(session) if d["code"] == department), None)
        if dept is None:
            raise ValidationFailed(
                f"{department} is not an active work department",
                code="ROUTE_DEPARTMENT_INVALID",
                details={"route_department_code": department},
            )
        codes = {str(r["code"]) for r in dept["reasons"]}
        if reason is not None and reason not in codes:
            raise ValidationFailed(
                f"{reason} is not a reason of {dept['label']}",
                code="ROUTE_REASON_INVALID",
                details={"route_sub_reason_code": reason},
            )
        if reason is None and codes:
            raise ValidationFailed(
                f"{dept['label']} needs a reason when it is fixed",
                code="ROUTE_REASON_REQUIRED",
                details={"options": sorted(codes)},
            )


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
                actions=[
                    ActionOption(code=code, label=label)
                    for code in _allowed_actions(session)
                    for label in [repo.action_labels(session, [code]).get(code)]
                    if label is not None
                ],
                departments=[DepartmentOption.model_validate(d) for d in repo.departments(session)],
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
                _check_fixed_values(
                    session,
                    verdict=payload.verdict,
                    action=payload.fixed_action_code,
                    department=payload.route_department_code,
                    reason=payload.route_sub_reason_code,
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
                        "fixed_action_code": payload.fixed_action_code,
                        "route_department_code": payload.route_department_code,
                        "route_sub_reason_code": payload.route_sub_reason_code,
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
            nullable = {
                "note",
                "fixed_action_code",
                "route_department_code",
                "route_sub_reason_code",
            }
            data: dict[str, Any] = {
                k: v
                for k, v in payload.model_dump(exclude_unset=True, exclude={"reason"}).items()
                if v is not None or k in nullable
            }
            if "note" in data:
                data["note"] = (data["note"] or "").strip() or None
            # DEC-96: a rule that stops being Allowed loses its fixed action; a cleared department
            # its reason.
            verdict = str(data.get("verdict", current["verdict"]))
            if verdict != "ALLOWED" and "fixed_action_code" not in data:
                data["fixed_action_code"] = None
            if "route_department_code" in data and data["route_department_code"] is None:
                data["route_sub_reason_code"] = None
            final = {
                k: data.get(k, current[k])
                for k in ("fixed_action_code", "route_department_code", "route_sub_reason_code")
            }
            _check_fixed_values(
                session,
                verdict=verdict,
                action=final["fixed_action_code"],
                department=final["route_department_code"],
                reason=final["route_sub_reason_code"],
            )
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
