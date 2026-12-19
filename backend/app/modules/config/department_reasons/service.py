"""Department reasons admin (DEC-92, user request 2026-12-19).

A reason says why goods are issued to a department (Technician: Repair, Inspection; Production:
Mercury Extraction, Repackaging, Cleaning, Grading). While a department has active reasons, a store
routing line to it on a DEC-92 goods slip must name one (DB trigger + department_routing service).

Rule e / G-18: the code and the department of a reason never change and a reason is never deleted
(DB trigger department_sub_reasons_immutable_code); routing lines keep their own code + label
snapshot, so a relabel only affects new routings. Reasons are added only to work departments of
the item field library ("no work" and wastage departments take no reasons). books_mercury_ledger is
release configuration and is not changed here.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

import structlog
from sqlalchemy.orm import Session

from app.core.db import UnitOfWork
from app.core.errors import Conflict, NotFound, ValidationFailed
from app.core.idempotency import IdempotencyKey, IdempotentResult, run_idempotent
from app.core.security import CurrentUser
from app.modules.config.department_reasons import repository as repo
from app.modules.config.department_reasons.schemas import (
    DepartmentOut,
    DepartmentReasonCreate,
    DepartmentReasonOut,
    DepartmentReasonUpdate,
)
from app.modules.masters.product_import import CODE_PATTERN, code_from_name

log = structlog.get_logger(__name__)

RECEIVING_ROLES_KEY = "department.receiving_roles"


def _receiving_roles(session: Session) -> dict[str, str]:
    raw = repo.get_setting(session, RECEIVING_ROLES_KEY)
    if raw is None:
        return {}
    if not isinstance(raw, dict) or not all(
        isinstance(k, str) and isinstance(v, str) for k, v in raw.items()
    ):
        log.error("department_receiving_roles_invalid", value=raw)
        raise Conflict(
            f"System setting '{RECEIVING_ROLES_KEY}' must map department codes to role codes",
            code="SETTING_INVALID",
            details={"key": RECEIVING_ROLES_KEY},
        )
    return raw


def _accepts_reasons(dept: dict[str, Any]) -> bool:
    return bool(dept["in_library"] and not dept["is_no_work"] and not dept["is_wastage"])


class DepartmentReasonService:
    def __init__(self, uow: UnitOfWork) -> None:
        self._uow = uow

    def list_departments(self, user: CurrentUser) -> list[DepartmentOut]:
        with self._uow.transaction(user.id) as session:
            roles = _receiving_roles(session)
            names = repo.role_names(session, sorted(set(roles.values())))
            by_dept: dict[str, list[DepartmentReasonOut]] = {}
            for r in repo.list_reasons(session):
                by_dept.setdefault(str(r["department_code"]), []).append(
                    DepartmentReasonOut.model_validate(r)
                )
            out: list[DepartmentOut] = []
            for d in repo.departments(session):
                code = str(d["code"])
                reasons = by_dept.get(code, [])
                # Inactive departments without reasons are not worth showing.
                if not d["is_active"] and not reasons:
                    continue
                role = roles.get(code)
                out.append(
                    DepartmentOut(
                        code=code,
                        label=str(d["label"]),
                        is_active=bool(d["is_active"]),
                        in_library=bool(d["in_library"]),
                        accepts_reasons=_accepts_reasons(d),
                        handshake_role_code=role,
                        handshake_role_name=names.get(role) if role else None,
                        reasons=reasons,
                    )
                )
            return out

    def create_reason(
        self, user: CurrentUser, payload: DepartmentReasonCreate, idem: IdempotencyKey
    ) -> IdempotentResult:
        label = " ".join(payload.label.split())
        code = payload.code or code_from_name(label)
        if not CODE_PATTERN.fullmatch(code):
            raise ValidationFailed(
                "Cannot derive a code from this label; enter a code (A-Z, 0-9, _)",
                code="REASON_CODE_REQUIRED",
            )
        dept_code = payload.department_code

        with self._uow.transaction(user.id) as session:

            def command() -> tuple[int, DepartmentReasonOut]:
                dept = next((d for d in repo.departments(session) if d["code"] == dept_code), None)
                if dept is None or not dept["in_library"]:
                    raise ValidationFailed(
                        f"Unknown department {dept_code}",
                        code="DEPARTMENT_NOT_FOUND",
                        details={"department_code": dept_code},
                    )
                if not _accepts_reasons(dept):
                    raise ValidationFailed(
                        f"{dept['label']} does no work on the pieces (no work / wastage); it "
                        "takes no reasons",
                        code="DEPARTMENT_TAKES_NO_REASONS",
                    )
                if repo.code_exists(session, dept_code, code):
                    raise Conflict(
                        f"{dept['label']} already has a reason with code {code}",
                        code="DUPLICATE_CODE",
                        details={"department_code": dept_code, "code": code},
                    )
                sort_order = (
                    payload.sort_order
                    if payload.sort_order is not None
                    else repo.next_sort_order(session, dept_code)
                )
                reason_id = repo.insert_reason(
                    session,
                    {
                        "department_code": dept_code,
                        "code": code,
                        "label": label,
                        "sort_order": sort_order,
                    },
                )
                row = repo.get_reason(session, reason_id)
                if row is None:
                    raise NotFound("Department reason not found after insert")
                repo.log_config_change(
                    session,
                    entity_id=str(reason_id),
                    action="DEPARTMENT_REASON_CREATE",
                    before=None,
                    after=row,
                    reason=payload.reason or "Department reason created (DEC-92)",
                )
                log.info("department_reason_created", department=dept_code, code=code)
                return 201, DepartmentReasonOut.model_validate(row)

            return run_idempotent(session, idem, user.id, command)

    def update_reason(
        self, user: CurrentUser, reason_id: UUID, payload: DepartmentReasonUpdate
    ) -> DepartmentReasonOut:
        with self._uow.transaction(user.id) as session:
            current = repo.get_reason(session, reason_id, for_update=True)
            if current is None:
                raise NotFound("Department reason not found", code="REASON_NOT_FOUND")
            data = {
                k: v
                for k, v in payload.model_dump(exclude_unset=True, exclude={"reason"}).items()
                if v is not None
            }
            if "label" in data:
                data["label"] = " ".join(str(data["label"]).split())
            data = {k: v for k, v in data.items() if v != current[k]}
            if not data:
                return DepartmentReasonOut.model_validate(current)
            repo.update_reason(session, reason_id, data)
            row = repo.get_reason(session, reason_id)
            if row is None:
                raise NotFound("Department reason not found", code="REASON_NOT_FOUND")
            repo.log_config_change(
                session,
                entity_id=str(reason_id),
                action="DEPARTMENT_REASON_UPDATE",
                before=current,
                after=row,
                reason=payload.reason or "Department reason updated (DEC-92)",
            )
            log.info(
                "department_reason_updated",
                department=row["department_code"],
                code=row["code"],
                fields=sorted(data),
            )
            return DepartmentReasonOut.model_validate(row)
