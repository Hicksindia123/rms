import { apiRequest, toApiError } from '@/lib/api/client';
import type {
  WorkSheetConfig,
  WorkSheetInspectionIn,
  WorkSheetPackingIn,
  WorkSheetRepairIn,
  CountDispute,
  DepartmentWorkItem,
  CreateDepartmentReceiptIn,
  CreateRoutingPlanIn,
  DepartmentLegOut,
  DepartmentOutcomeHead,
  DepartmentReceiptOut,
  DepartmentRoutingOut,
  GsReconciliationOut,
  GsRoutingState,
  IssueQueueGroup,
  ReceivingQueueItemOut,
  RmRoutingQueueItemOut,
  RoutingPlanLine,
  RoutingPlanOut,
  StoreIssueIn,
  StoreReceiptIn,
  StoreReceiptResult,
  StoreReceivingGs,
  StoreRoutingGs,
  StoreRoutingIn,
  StoreRoutingQueueRow,
  StoreRoutingResult,
} from './types';

/** CLAUDE.md rule h: an error message always carries the request id when the API returned one. */
export function routingErrorMessage(err: unknown): string {
  const apiError = toApiError(err);
  return apiError.requestId
    ? `${apiError.message} (Request ID: ${apiError.requestId})`
    : apiError.message;
}

export const departmentRoutingApi = {
  getOutcomeHeads: (activeOnly = true) =>
    apiRequest<DepartmentOutcomeHead[]>(
      `/department-routing/outcome-heads?active_only=${activeOnly ? 'true' : 'false'}`,
    ),

  getRmRoutingQueue: () => apiRequest<RmRoutingQueueItemOut[]>('/department-routing/queue'),

  getGsRoutingState: (gsId: string) =>
    apiRequest<GsRoutingState>(`/department-routing/gs/${encodeURIComponent(gsId)}/state`),

  /** DEC-55: RM plans per item + condition (no stock move). Idempotency-Key (G-16). */
  planRouting: (payload: CreateRoutingPlanIn, idempotencyKey: string) =>
    apiRequest<RoutingPlanOut>('/department-routing/plan', {
      method: 'POST',
      body: payload,
      idempotencyKey,
    }),

  /** DEC-55: RM withdraws a planned (not yet issued) or no-work line. */
  cancelPlanLine: (planLineId: string, reason: string) =>
    apiRequest<RoutingPlanLine>(
      `/department-routing/plan-lines/${encodeURIComponent(planLineId)}/cancel`,
      { method: 'POST', body: { reason } },
    ),

  /** DEC-55: planned lines waiting for the Store issue, per GS + department. */
  getIssueQueue: () => apiRequest<IssueQueueGroup[]>('/department-routing/issue-queue'),

  /** DEC-55: Store Manager issues to a department (DIN). Stock-moving: Idempotency-Key (G-16). */
  issueToDepartment: (payload: StoreIssueIn, idempotencyKey: string) =>
    apiRequest<DepartmentRoutingOut>('/department-routing/issue', {
      method: 'POST',
      body: payload,
      idempotencyKey,
    }),

  getReceivingQueue: () =>
    apiRequest<ReceivingQueueItemOut[]>('/department-routing/receiving-queue'),

  getRouting: (routingId: string) =>
    apiRequest<DepartmentRoutingOut>(`/department-routing/${encodeURIComponent(routingId)}`),

  /** Stock-moving command: the Idempotency-Key is mandatory (G-16). */
  receiveRouting: (routingId: string, payload: CreateDepartmentReceiptIn, idempotencyKey: string) =>
    apiRequest<DepartmentReceiptOut>(
      `/department-routing/${encodeURIComponent(routingId)}/receive`,
      {
        method: 'POST',
        body: payload,
        idempotencyKey,
      },
    ),

  getGsReconciliation: (gsId: string) =>
    apiRequest<GsReconciliationOut>(
      `/department-routing/gs/${encodeURIComponent(gsId)}/reconciliation`,
    ),

  getGsDepartmentLegs: (gsId: string) =>
    apiRequest<DepartmentLegOut[]>(`/department-routing/gs/${encodeURIComponent(gsId)}/legs`),

  /** DEC-67: goods slips on the Intermediate Stores (a store user: its own stores only). */
  getStoreQueue: (pendingOnly: boolean) =>
    apiRequest<StoreRoutingQueueRow[]>(
      `/department-routing/store/queue?pending_only=${pendingOnly ? 'true' : 'false'}`,
    ),

  /** DEC-67: routing view of one GS (every line with its store; `is_mine` = may route). */
  getStoreGs: (gsId: string) =>
    apiRequest<StoreRoutingGs>(`/department-routing/store/gs/${encodeURIComponent(gsId)}`),

  /** Q32: undo an own "Issue to Store" line (reason required); returns the GS routing view. */
  undoStoreLine: (planLineId: string, reason: string) =>
    apiRequest<StoreRoutingGs>(
      `/department-routing/store/plan-lines/${encodeURIComponent(planLineId)}/undo`,
      { method: 'POST', body: { reason } },
    ),

  /** DEC-67: saving the routing is the issue (DIN, stock moves). Idempotency-Key (G-16). */
  routeStoreGoods: (gsId: string, payload: StoreRoutingIn, idempotencyKey: string) =>
    apiRequest<StoreRoutingResult>(
      `/department-routing/store/gs/${encodeURIComponent(gsId)}/route`,
      { method: 'POST', body: payload, idempotencyKey },
    ),

  /** DEC-68: goods slips with open DINs of the user's stores, per department (optionally one GS). */
  getStoreReceiving: (gsId?: string) =>
    apiRequest<StoreReceivingGs[]>(
      gsId
        ? `/department-routing/store/receiving?gs_id=${encodeURIComponent(gsId)}`
        : '/department-routing/store/receiving',
    ),

  /** DEC-68: the store receives a DIN back (stock department -> store). Idempotency-Key (G-16). */
  /** DEC-92: the store confirms the department's completion report = its receipt. */
  confirmStoreReport: (routingId: string, remarks: string | null, idempotencyKey: string) =>
    apiRequest<StoreReceiptResult>(
      `/department-routing/store/routings/${encodeURIComponent(routingId)}/confirm-report`,
      { method: 'POST', body: { remarks }, idempotencyKey },
    ),

  /** DEC-92: open notes for the user's department role(s). */
  departmentWork: () => apiRequest<DepartmentWorkItem[]>('/department-routing/work'),

  /** DEC-99: with the count of every line when the note needs a counted receipt. */
  acknowledgeWork: (
    routingId: string,
    idempotencyKey: string,
    counts?: Array<{ routing_line_id: string; counted_qty: number }>,
  ) =>
    apiRequest<DepartmentWorkItem>(
      `/department-routing/work/${encodeURIComponent(routingId)}/acknowledge`,
      { method: 'POST', idempotencyKey, ...(counts ? { body: { counts } } : {}) },
    ),

  /** DEC-100: the Technician reports a count that does not match to the store. */
  reportCountDispute: (
    routingId: string,
    counts: Array<{ routing_line_id: string; counted_qty: number }>,
    idempotencyKey: string,
  ) =>
    apiRequest<DepartmentWorkItem>(
      `/department-routing/work/${encodeURIComponent(routingId)}/count-dispute`,
      { method: 'POST', body: { counts }, idempotencyKey },
    ),

  /** DEC-100: the store corrects the note or confirms the counts stand. */
  resolveCountDispute: (
    routingId: string,
    body: { resolution: 'CORRECT' | 'COUNTS_STAND'; note?: string | null },
    idempotencyKey: string,
  ) =>
    apiRequest<CountDispute>(
      `/department-routing/store/routings/${encodeURIComponent(routingId)}/count-dispute/resolve`,
      { method: 'POST', body, idempotencyKey },
    ),

  /** DEC-101: inspection results (with their repair steps) and cleaning methods. */
  workSheetConfig: () => apiRequest<WorkSheetConfig>('/department-routing/work/work-sheet-config'),

  /** DEC-101: save one stage of the work sheet of one line. */
  saveWorkSheetStage: (
    routingId: string,
    routingLineId: string,
    stage: 'inspection' | 'repair' | 'packing',
    payload: WorkSheetInspectionIn | WorkSheetRepairIn | WorkSheetPackingIn,
    idempotencyKey: string,
  ) =>
    apiRequest<DepartmentWorkItem>(
      `/department-routing/work/${encodeURIComponent(routingId)}/lines/${encodeURIComponent(
        routingLineId,
      )}/work-sheet/${stage}`,
      { method: 'POST', body: payload, idempotencyKey },
    ),

  /** DEC-99 / DEC-101: work-sheet lines are reported from the sheet (sent: the other lines). */
  reportWork: (
    routingId: string,
    payload: { lines: StoreReceiptIn['lines']; remarks?: string | undefined },
    idempotencyKey: string,
  ) =>
    apiRequest<DepartmentWorkItem>(
      `/department-routing/work/${encodeURIComponent(routingId)}/report`,
      { method: 'POST', body: payload, idempotencyKey },
    ),

  receiveStoreDin: (routingId: string, payload: StoreReceiptIn, idempotencyKey: string) =>
    apiRequest<StoreReceiptResult>(
      `/department-routing/store/routings/${encodeURIComponent(routingId)}/receive`,
      { method: 'POST', body: payload, idempotencyKey },
    ),
};
