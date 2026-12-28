"""FastAPI router for Department Routing, Receiving and G-20 Reconciliation.
(Change plan 2026-11-12 Phase 6; AMD-10, AMD-14, AMD-15; DEC-42, DEC-43; Guard G-20;
gap plan G2 / DEC-55: RM routing plan -> Store Manager issue).

Permissions (T4 — the real `department_routing` actions):
  view    queues, state, documents, reconciliation
  create  RM plans the routing / cancels an un-issued plan line (DEC-55)
  approve Store Manager issues planned lines to a department and prints the DIN (DEC-55)
  edit    receive goods back from a department (DEC-42 role check in the service)

DEC-67 (Phase P7) store routing, permission module `store_routing`:
  view    the stores' routing queue and the routing view of a GS
  create  an Intermediate Store user routes the store's own goods (saving = the issue, DIN);
          the service and the DB check the user acts for the store
  edit    DEC-68 (Phase P8): the store that routed the goods receives its DINs back
"""

from __future__ import annotations

from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from fastapi.responses import JSONResponse

from app.core.db import UnitOfWork, UowDep
from app.core.errors import ValidationFailed
from app.core.idempotency import IdempotencyKey, IdempotencyKeyDep
from app.core.permissions import require
from app.core.security import CurrentUser
from app.modules.department_routing.schemas import (
    AcknowledgeWorkIn,
    CancelPlanLineIn,
    CompletionReportIn,
    ConfirmReportIn,
    CountDisputeOut,
    CountDisputeResolveIn,
    CreateDepartmentReceiptIn,
    CreateRoutingPlanIn,
    DepartmentLegOut,
    DepartmentOutcomeHeadOut,
    DepartmentReceiptOut,
    DepartmentRoutingOut,
    DepartmentWorkItemOut,
    GsReconciliationOut,
    IssueQueueGroupOut,
    ReceivingQueueItemOut,
    RmRoutingQueueItemOut,
    RoutingPlanLineOut,
    RoutingPlanOut,
    StoreIssueIn,
    StoreReceiptIn,
    StoreReceiptResultOut,
    StoreReceivingGsOut,
    StoreRoutingGsOut,
    StoreRoutingIn,
    StoreRoutingQueueRowOut,
    StoreRoutingResultOut,
    WorkSheetConfigOut,
    WorkSheetInspectionIn,
    WorkSheetPackingIn,
    WorkSheetRepairStageIn,
)
from app.modules.department_routing.service import department_routing_service

router = APIRouter(prefix="/department-routing", tags=["department-routing"])

ViewUser = Annotated[CurrentUser, Depends(require("department_routing", "view"))]
CreateUser = Annotated[CurrentUser, Depends(require("department_routing", "create"))]
EditUser = Annotated[CurrentUser, Depends(require("department_routing", "edit"))]
IssueUser = Annotated[CurrentUser, Depends(require("department_routing", "approve"))]
StoreViewUser = Annotated[CurrentUser, Depends(require("store_routing", "view"))]
StoreRouteUser = Annotated[CurrentUser, Depends(require("store_routing", "create"))]
StoreReceiveUser = Annotated[CurrentUser, Depends(require("store_routing", "edit"))]
# DEC-92: Technician / Production users (acknowledge + report completion).
WorkViewUser = Annotated[CurrentUser, Depends(require("department_work", "view"))]
WorkUser = Annotated[CurrentUser, Depends(require("department_work", "create"))]


@router.get("/store/queue", response_model=list[StoreRoutingQueueRowOut])
def get_store_routing_queue(
    user: StoreViewUser,
    uow: UowDep,
    pending_only: bool = Query(default=True),
) -> list[StoreRoutingQueueRowOut]:
    """DEC-67: goods slips on the Intermediate Stores with each store's progress. A store user
    sees only its own stores; `pending_only` keeps the rows with goods still to route."""
    with uow.transaction(user.id) as session:
        return department_routing_service.store_queue(session, user, pending_only=pending_only)


@router.get("/store/gs/{gs_id}", response_model=StoreRoutingGsOut)
def get_store_routing_gs(
    gs_id: UUID,
    user: StoreViewUser,
    uow: UowDep,
) -> StoreRoutingGsOut:
    """DEC-67: routing view of one GS: every line with its store (`is_mine` = the user may
    route it), current conditions, allowed departments (pinned profile), routed lines, DINs."""
    with uow.transaction(user.id) as session:
        return department_routing_service.store_gs(session, user, gs_id)


@router.post("/store/plan-lines/{plan_line_id}/undo", response_model=StoreRoutingGsOut)
def undo_store_routing_line(
    plan_line_id: UUID,
    payload: CancelPlanLineIn,
    user: StoreRouteUser,
    uow: UowDep,
) -> StoreRoutingGsOut:
    """Q32: the store undoes its own "Issue to Store" line (reason required) until the piece is
    analysed. No stock moves (the pieces never left the store). Returns the GS routing view."""
    return department_routing_service.undo_store_line(
        uow, actor=user, plan_line_id=plan_line_id, reason=payload.reason
    )


@router.post("/store/gs/{gs_id}/route", response_model=StoreRoutingResultOut)
def route_store_goods(
    gs_id: UUID,
    payload: StoreRoutingIn,
    user: StoreRouteUser,
    uow: UowDep,
    idem: IdempotencyKeyDep,
) -> JSONResponse:
    """DEC-67: the store user routes its goods per item + condition. Saving is the issue: one
    DIN per work department, stock store -> department (rms_move_stock); "Issue to Store" moves
    no stock. One transaction, `Idempotency-Key` required (G-16)."""
    return department_routing_service.route_store_goods(
        uow, actor=user, gs_id=gs_id, payload=payload, idem=idem
    ).to_response()


@router.get("/store/receiving", response_model=list[StoreReceivingGsOut])
def get_store_receiving(
    user: StoreViewUser,
    uow: UowDep,
    gs_id: UUID | None = None,
) -> list[StoreReceivingGsOut]:
    """DEC-68: goods slips (party-wise) with open DINs of the Intermediate Stores, per
    department, with sent / received / pending qty. A store user sees only its own stores."""
    with uow.transaction(user.id) as session:
        return department_routing_service.store_receiving(session, user, gs_id=gs_id)


@router.post("/store/routings/{routing_id}/receive", response_model=StoreReceiptResultOut)
def receive_store_din(
    routing_id: UUID,
    payload: StoreReceiptIn,
    user: StoreReceiveUser,
    uow: UowDep,
    idem: IdempotencyKeyDep,
) -> JSONResponse:
    """DEC-68: the store that routed the goods receives a DIN back: per line qty + outcome +
    condition after work (DEC-56), partial receipts allowed. Stock department -> the store's
    location (or scrap / Non-Functional per outcome). One transaction, `Idempotency-Key` (G-16)."""
    return department_routing_service.receive_store_din(
        uow, actor=user, routing_id=routing_id, payload=payload, idem=idem
    ).to_response()


@router.post("/store/routings/{routing_id}/confirm-report", response_model=StoreReceiptResultOut)
def confirm_store_report(
    routing_id: UUID,
    payload: ConfirmReportIn,
    user: StoreReceiveUser,
    uow: UowDep,
    idem: IdempotencyKeyDep,
) -> JSONResponse:
    """DEC-92: the store confirms the department's completion report as its receipt (stock
    department -> store / outcome). One transaction, `Idempotency-Key` (G-16)."""
    return department_routing_service.confirm_store_report(
        uow, actor=user, routing_id=routing_id, payload=payload, idem=idem
    ).to_response()


@router.post("/store/routings/{routing_id}/count-dispute/resolve", response_model=CountDisputeOut)
def resolve_count_dispute(
    routing_id: UUID,
    payload: CountDisputeResolveIn,
    user: StoreReceiveUser,
    uow: UowDep,
    idem: IdempotencyKeyDep,
) -> JSONResponse:
    """DEC-100: the store resolves the Technician's count difference: CORRECT (pieces not sent
    go back to the store, extra pieces on a new note) or COUNTS_STAND (note). `Idempotency-Key`."""
    return department_routing_service.resolve_count_dispute(
        uow, actor=user, routing_id=routing_id, payload=payload, idem=idem
    ).to_response()


@router.post("/work/{routing_id}/count-dispute", response_model=DepartmentWorkItemOut)
def report_count_dispute(
    routing_id: UUID,
    payload: AcknowledgeWorkIn,
    user: WorkUser,
    uow: UowDep,
    idem: IdempotencyKeyDep,
) -> JSONResponse:
    """DEC-100: the Technician reports to the store a count that does not match the note (the
    count of every line). `Idempotency-Key`."""
    return department_routing_service.report_count_dispute(
        uow, actor=user, routing_id=routing_id, payload=payload, idem=idem
    ).to_response()


@router.get("/work", response_model=list[DepartmentWorkItemOut])
def get_department_work(user: WorkViewUser, uow: UowDep) -> list[DepartmentWorkItemOut]:
    """DEC-92: open Department Issue Notes for the user's department role(s)."""
    with uow.transaction(user.id) as session:
        return department_routing_service.department_work(session, user)


@router.post("/work/{routing_id}/acknowledge", response_model=DepartmentWorkItemOut)
def acknowledge_department_work(
    routing_id: UUID,
    user: WorkUser,
    uow: UowDep,
    idem: IdempotencyKeyDep,
    payload: AcknowledgeWorkIn | None = None,
) -> JSONResponse:
    """DEC-92: the department acknowledges the goods issued to it. DEC-99: with the count of
    every line where a counted receipt is needed (counts must equal the pieces sent).
    `Idempotency-Key`."""
    return department_routing_service.acknowledge_department_work(
        uow, actor=user, routing_id=routing_id, idem=idem, payload=payload
    ).to_response()


@router.get("/work/work-sheet-config", response_model=WorkSheetConfigOut)
def work_sheet_config(user: WorkViewUser, uow: UowDep) -> WorkSheetConfigOut:
    """DEC-101: inspection results (with their repair steps) and cleaning methods of the
    Technician work sheet."""
    with uow.transaction(user.id) as session:
        return department_routing_service.work_sheet_config(session)


def _save_stage(
    routing_id: UUID,
    routing_line_id: UUID,
    payload: WorkSheetInspectionIn | WorkSheetRepairStageIn | WorkSheetPackingIn,
    user: CurrentUser,
    uow: UnitOfWork,
    idem: IdempotencyKey,
) -> JSONResponse:
    return department_routing_service.save_work_sheet_stage(
        uow,
        actor=user,
        routing_id=routing_id,
        routing_line_id=routing_line_id,
        payload=payload,
        idem=idem,
    ).to_response()


@router.post(
    "/work/{routing_id}/lines/{routing_line_id}/work-sheet/inspection",
    response_model=DepartmentWorkItemOut,
)
def save_work_sheet_inspection(
    routing_id: UUID,
    routing_line_id: UUID,
    payload: WorkSheetInspectionIn,
    user: WorkUser,
    uow: UowDep,
    idem: IdempotencyKeyDep,
) -> JSONResponse:
    """DEC-101 a) Inspection (On/Off or Battery Test): pieces per result. `Idempotency-Key`."""
    return _save_stage(routing_id, routing_line_id, payload, user, uow, idem)


@router.post(
    "/work/{routing_id}/lines/{routing_line_id}/work-sheet/repair",
    response_model=DepartmentWorkItemOut,
)
def save_work_sheet_repair(
    routing_id: UUID,
    routing_line_id: UUID,
    payload: WorkSheetRepairStageIn,
    user: WorkUser,
    uow: UowDep,
    idem: IdempotencyKeyDep,
) -> JSONResponse:
    """DEC-101 b) Repair: pieces made working per result + step; the rest is Non-Repairable.
    `Idempotency-Key`."""
    return _save_stage(routing_id, routing_line_id, payload, user, uow, idem)


@router.post(
    "/work/{routing_id}/lines/{routing_line_id}/work-sheet/packing",
    response_model=DepartmentWorkItemOut,
)
def save_work_sheet_packing(
    routing_id: UUID,
    routing_line_id: UUID,
    payload: WorkSheetPackingIn,
    user: WorkUser,
    uow: UowDep,
    idem: IdempotencyKeyDep,
) -> JSONResponse:
    """DEC-101 c) Cleaning & Packaging of every working piece. `Idempotency-Key`."""
    return _save_stage(routing_id, routing_line_id, payload, user, uow, idem)


@router.post("/work/{routing_id}/report", response_model=DepartmentWorkItemOut)
def report_department_work(
    routing_id: UUID,
    payload: CompletionReportIn,
    user: WorkUser,
    uow: UowDep,
    idem: IdempotencyKeyDep,
) -> JSONResponse:
    """DEC-92: the department reports the completion in return heads + qty. `Idempotency-Key`."""
    return department_routing_service.report_department_work(
        uow, actor=user, routing_id=routing_id, payload=payload, idem=idem
    ).to_response()


@router.get("/outcome-heads", response_model=list[DepartmentOutcomeHeadOut])
def list_outcome_heads(
    user: ViewUser,
    uow: UowDep,
    active_only: bool = Query(default=True),
) -> list[DepartmentOutcomeHeadOut]:
    """List available department receipt outcome heads."""
    with uow.transaction(user.id) as session:
        return department_routing_service.list_outcome_heads(session, active_only=active_only)


@router.get("/queue", response_model=list[RmRoutingQueueItemOut])
def get_rm_routing_queue(
    user: ViewUser,
    uow: UowDep,
) -> list[RmRoutingQueueItemOut]:
    """AMD-10: List all Goods Slips held at intermediate store awaiting or in department routing."""
    with uow.transaction(user.id) as session:
        return department_routing_service.get_rm_routing_queue(session)


@router.get("/gs/{gs_id}/state", response_model=dict[str, Any])
def get_gs_routing_state(
    gs_id: UUID,
    user: ViewUser,
    uow: UowDep,
) -> dict[str, Any]:
    """Routing state for a GS: items, resolved departments, condition buckets with the qty still
    free to plan, store quantities and the routing plan lines (DEC-55)."""
    with uow.transaction(user.id) as session:
        return department_routing_service.get_gs_routing_state(session, gs_id)


@router.get("/gs/{gs_id}/plan", response_model=list[RoutingPlanLineOut])
def get_gs_plan_lines(
    gs_id: UUID,
    user: ViewUser,
    uow: UowDep,
) -> list[RoutingPlanLineOut]:
    """DEC-55: every routing plan line of a GS (planned, issued, no-work, cancelled)."""
    with uow.transaction(user.id) as session:
        return department_routing_service.get_plan_lines(session, gs_id)


@router.post("/plan", response_model=RoutingPlanOut)
def plan_routing(
    payload: CreateRoutingPlanIn,
    user: CreateUser,
    uow: UowDep,
    idem: IdempotencyKeyDep,
) -> JSONResponse:
    """DEC-55: RM plans the routing per item + condition. No stock moves; the Store Manager is
    alerted to issue. `Idempotency-Key` required (G-16) so a double click never plans twice."""
    return department_routing_service.plan_routing(
        uow, actor=user, payload=payload, idem=idem
    ).to_response()


@router.post("/plan-lines/{plan_line_id}/cancel", response_model=RoutingPlanLineOut)
def cancel_plan_line(
    plan_line_id: UUID,
    payload: CancelPlanLineIn,
    user: CreateUser,
    uow: UowDep,
) -> RoutingPlanLineOut:
    """DEC-55: RM withdraws a planned (not yet issued) or no-work plan line, with a reason."""
    return department_routing_service.cancel_plan_line(
        uow, actor=user, plan_line_id=plan_line_id, reason=payload.reason
    )


@router.get("/issue-queue", response_model=list[IssueQueueGroupOut])
def list_issue_queue(
    user: ViewUser,
    uow: UowDep,
) -> list[IssueQueueGroupOut]:
    """DEC-55: planned lines waiting for the Store issue, one group per GS + department."""
    with uow.transaction(user.id) as session:
        return department_routing_service.list_issue_queue(session)


@router.post("/issue", response_model=DepartmentRoutingOut)
def issue_to_department(
    payload: StoreIssueIn,
    user: IssueUser,
    uow: UowDep,
    idem: IdempotencyKeyDep,
) -> JSONResponse:
    """DEC-55: Store Manager issues planned lines to one department (DIN); stock moves from the
    Intermediate Store to the department's location. Stock-moving: `Idempotency-Key` (G-16)."""
    return department_routing_service.issue_to_department(
        uow, actor=user, payload=payload, idem=idem
    ).to_response()


@router.get("/receiving-queue", response_model=list[ReceivingQueueItemOut])
def list_receiving_queue(
    user: ViewUser,
    uow: UowDep,
) -> list[ReceivingQueueItemOut]:
    """AMD-14 / DEC-42: List routings pending department receipt."""
    with uow.transaction(user.id) as session:
        return department_routing_service.list_receiving_queue(session)


@router.get("/{routing_id}", response_model=DepartmentRoutingOut)
def get_routing(
    routing_id: UUID,
    user: ViewUser,
    uow: UowDep,
) -> DepartmentRoutingOut:
    """Get single routing document detail (for viewing or printing DIN)."""
    with uow.transaction(user.id) as session:
        return department_routing_service.get_routing(session, routing_id)


@router.post("/{routing_id}/receive", response_model=DepartmentReceiptOut)
def receive_department_routing(
    routing_id: UUID,
    payload: CreateDepartmentReceiptIn,
    user: EditUser,
    uow: UowDep,
    idem: IdempotencyKeyDep,
) -> JSONResponse:
    """AMD-14 / DEC-42 / DEC-43: Receive department routing lines back into outcome heads.
    Stock-moving command: `Idempotency-Key` required (G-16)."""
    if payload.routing_id != routing_id:
        raise ValidationFailed(
            "routing_id in the body does not match the URL", code="ROUTING_ID_MISMATCH"
        )
    return department_routing_service.receive_department_routing(
        uow, actor=user, payload=payload, idem=idem
    ).to_response()


@router.get("/gs/{gs_id}/reconciliation", response_model=GsReconciliationOut)
def get_gs_reconciliation(
    gs_id: UUID,
    user: ViewUser,
    uow: UowDep,
) -> GsReconciliationOut:
    """AMD-15 / Guard G-20: Return per-item quantity conservation reconciliation data."""
    with uow.transaction(user.id) as session:
        return department_routing_service.get_gs_reconciliation(session, gs_id)


@router.get("/gs/{gs_id}/legs", response_model=list[DepartmentLegOut])
def get_gs_department_legs(
    gs_id: UUID,
    user: ViewUser,
    uow: UowDep,
) -> list[DepartmentLegOut]:
    """AMD-10: GS timeline legs showing dispatched, received, and pending per department."""
    with uow.transaction(user.id) as session:
        return department_routing_service.get_gs_department_legs(session, gs_id)
