import { useCallback, useState, type ReactNode } from 'react';
import {
  ArrowLeft,
  Ban,
  ClipboardCheck,
  Clock,
  FileText,
  ListChecks,
  Package,
  PackageOpen,
  Printer,
  Split,
  Truck,
  FileCheck2,
  Send,
} from 'lucide-react';

import { PageHeader, RecordHubLayout } from '@/components/erp';
import {
  ActionMenu,
  Badge,
  Button,
  Callout,
  Card,
  CardHeader,
  ErrorState,
  KeyValueGrid,
  LoadingState,
  Modal,
  Tabs,
  Textarea,
  toast,
  type KeyValueItem,
} from '@/components/ui';
import { useAuth } from '@/features/auth/useAuth';
import { ClosurePanel } from '@/features/closure/ClosurePanel';
import { ItemsTab } from '@/features/itemization/ItemsTab';
import { ITEMS_VISIBLE, useItemization } from '@/features/itemization/useItemization';
import { InspectionTab } from '@/features/inspection/InspectionTab';
import { RejectionsTab } from '@/features/inspection/RejectionsTab';
import { INSPECTION_VISIBLE, useInspection } from '@/features/inspection/useInspection';
import { PendencyTab } from '@/features/pendency/PendencyTab';
import { GsActivityTab } from '@/features/goods-slips/GsActivityTab';
import { StampPanel } from '@/features/management-approval/ApprovalStamp';
import { departmentRoutingApi } from '@/features/department-routing/api';
import type {
  GsReconciliationOut,
  DepartmentLegOut,
  GsRoutingState,
  DepartmentRoutingOut,
} from '@/features/department-routing/types';
import { DepartmentReconciliationPanel } from '@/features/department-routing/DepartmentReconciliationPanel';
import { DepartmentLegsTimeline } from '@/features/department-routing/DepartmentLegsTimeline';
import { RmRoutingPlanModal } from '@/features/department-routing/RmRoutingPlanModal';
import { DepartmentReceiveModal } from '@/features/department-routing/DepartmentReceiveModal';
import { useApiQuery } from '@/hooks/useApiQuery';
import { toApiError, type ApiError } from '@/lib/api/client';

import { gsApi, type GsDetail } from './api';
import { FlagIcons, StatusChip } from './display';
import { formatDate, formatDateTime, humanize } from './format';
import { GateDocumentsList } from './GateDocumentsList';
import { useStatusLabels } from './statusLabels';

interface Props {
  gsId: string;
  onBack: () => void;
  onOpenTag: (id: string) => void;
  onOpenUnboxing: (id: string) => void;
  onOpenItemization: (id: string) => void;
  onOpenInspection: (id: string) => void;
  onOpenRmActions?: (id: string) => void;
  onOpenRmReview?: (id: string) => void;
  /** Change plan Phase 7 (AMD-16): RM final actions + A/c Actions slip. */
  onOpenFinalActions?: (id: string) => void;
  onOpenReplacementSlip?: (id: string) => void;
  onOpenResolutionBoard?: (id: string) => void;
  onOpenHandover?: (id: string) => void;
  onOpenCnDecision?: (id: string) => void;
  onOpenPartyNotification?: (id: string) => void;
  onOpenClosureCertificate?: (id: string) => void;
  /** Hash navigation for the closure checklist's fix links. */
  onNavigate?: (path: string) => void;
}

type Tab =
  | 'overview'
  | 'items'
  | 'inspection'
  | 'rejections'
  | 'pendency'
  | 'closure'
  | 'timeline'
  | 'department_routing';

// P3-07: closure checklist from the in-process stage on (§6.5).
const CLOSURE_VISIBLE = new Set([
  'IN_PROCESS',
  'COMMERCIAL_RESOLUTION',
  'AWAITING_NOTIFICATION',
  'CLOSED',
]);
const NOTIFY_VISIBLE = new Set(['IN_PROCESS', 'COMMERCIAL_RESOLUTION', 'AWAITING_NOTIFICATION']);

// Step-2 evidence exists from GATE_CREATED on (start) and stays viewable afterwards.
const UNBOXING_VISIBLE = new Set(['GATE_CREATED', 'UNBOXING', 'ITEMIZATION', 'CATEGORISATION']);
// Step-3 work happens in these statuses (Counting, then Categorisation; AMD-08).
const STEP3_ACTIVE = new Set(['ITEMIZATION', 'CATEGORISATION']);

const RM_ACTIONS_VISIBLE = new Set([
  'RM_REVIEW',
  'IN_PROCESS',
  'REPAIR_PENDING',
  'AWAITING_PARTS',
  'REPAIR_IN_PROGRESS',
  'STAGED_FOR_DISPATCH',
  'DISPATCHED',
  'CLOSED',
]);

export function GoodsSlipDetailPage({
  gsId,
  onBack,
  onOpenTag,
  onOpenUnboxing,
  onOpenItemization,
  onOpenInspection,
  onOpenRmActions,
  onOpenRmReview,
  onOpenFinalActions,
  onOpenReplacementSlip,
  onOpenResolutionBoard,
  onOpenHandover,
  onOpenCnDecision,
  onOpenPartyNotification,
  onOpenClosureCertificate,
  onNavigate,
}: Props) {
  const fetcher = useCallback(() => gsApi.detail(gsId), [gsId]);
  const query = useApiQuery<GsDetail>(fetcher);
  const detail = query.data?.goods_slip.id === gsId ? query.data : null;
  const { can, me } = useAuth();
  const isSuperAdmin = Boolean(me?.profile.is_super_admin);
  const itemsVisible =
    !!detail && ITEMS_VISIBLE.has(detail.goods_slip.status) && can('itemization', 'view');
  const items = useItemization(gsId, itemsVisible);
  const inspectionVisible =
    !!detail && INSPECTION_VISIBLE.has(detail.goods_slip.status) && can('inspection', 'view');
  const inspection = useInspection(gsId, inspectionVisible);
  const error = query.error;
  const load = query.reload;
  const [tab, setTab] = useState<Tab>('overview');
  const [cancelOpen, setCancelOpen] = useState(false);
  const statusLabel = useStatusLabels(); // AMD-08 step / status labels from configuration

  const [dispatchModalState, setDispatchModalState] = useState<GsRoutingState | null>(null);
  const [receiveModalRouting, setReceiveModalRouting] = useState<DepartmentRoutingOut | null>(null);

  // Only users who may see department routing load it (e.g. Accounts got 403s here; Phase 7 check).
  const canViewRouting = isSuperAdmin || can('department_routing', 'view');
  // T4 / DEC-55: the RM plans (department_routing/create); the store issues (approve).
  const canPlanRouting = isSuperAdmin || can('department_routing', 'create');
  // Department routing data is optional on this screen: a failed load shows the empty
  // reconciliation / timeline rather than blocking the goods slip (same as before useApiQuery).
  const reconFetcher = useCallback(async (): Promise<GsReconciliationOut | null> => {
    if (!canViewRouting) return null;
    try {
      return await departmentRoutingApi.getGsReconciliation(gsId);
    } catch {
      return null;
    }
  }, [gsId, canViewRouting]);
  const legsFetcher = useCallback(async (): Promise<DepartmentLegOut[]> => {
    if (!canViewRouting) return [];
    try {
      return await departmentRoutingApi.getGsDepartmentLegs(gsId);
    } catch {
      return [];
    }
  }, [gsId, canViewRouting]);
  const reconQuery = useApiQuery<GsReconciliationOut | null>(reconFetcher);
  const legsQuery = useApiQuery<DepartmentLegOut[]>(legsFetcher);
  const reconData = reconQuery.data;
  const loadingRecon = canViewRouting && reconQuery.loading;
  const deptLegs = legsQuery.data ?? [];
  const reloadRecon = reconQuery.reload;
  const reloadLegs = legsQuery.reload;
  const loadDeptData = useCallback(() => {
    if (!canViewRouting) return;
    reloadRecon();
    reloadLegs();
  }, [canViewRouting, reloadRecon, reloadLegs]);

  const handleOpenDispatchModal = async () => {
    try {
      const state = await departmentRoutingApi.getGsRoutingState(gsId);
      setDispatchModalState(state);
    } catch (err: unknown) {
      // Was window.alert: a toast with the API message and request id (DEC-79).
      const e = toApiError(err);
      console.error('Department routing state could not be loaded', e);
      toast.error(
        'Could not open department routing',
        e.requestId ? `${e.message} · Request ID ${e.requestId}` : e.message,
      );
    }
  };

  const back = (
    <Button
      type="button"
      variant="ghost"
      onClick={onBack}
      className="no-print -ml-2 self-start"
      leftIcon={<ArrowLeft size={16} aria-hidden="true" />}
    >
      Goods slips
    </Button>
  );

  if (error) {
    return (
      <div className="page">
        {back}
        <h1 className="page__title">Goods slip</h1>
        <ErrorState error={error} onRetry={load} />
      </div>
    );
  }
  if (!detail) {
    return (
      <div className="page">
        {back}
        <h1 className="page__title">Goods slip</h1>
        <LoadingState />
      </div>
    );
  }

  const gs = detail.goods_slip;
  const rmActionsVisible = RM_ACTIONS_VISIBLE.has(gs.status);
  const label = (key: string, fallback: string) => detail.labels_snapshot[key]?.label ?? fallback;
  // Only tabs whose data exists are shown (no placeholder tabs).
  const tabs: Array<{ id: Tab; title: string }> = [
    { id: 'overview', title: 'Overview' },
    ...(itemsVisible && (items.data?.items.length ?? 0) > 0
      ? [{ id: 'items' as const, title: 'Items' }]
      : []),
    ...(inspectionVisible && (inspection.data?.lines.length ?? 0) > 0
      ? [{ id: 'inspection' as const, title: 'Inspection' }]
      : []),
    ...(inspectionVisible && (inspection.data?.totals.total_rejected_qty ?? 0) > 0
      ? [{ id: 'rejections' as const, title: 'Rejections' }]
      : []),
    ...(gs.has_open_pendency || rmActionsVisible
      ? [{ id: 'pendency' as const, title: `Pendency${gs.has_open_pendency ? ' (BP)' : ''}` }]
      : []),
    ...(gs.status === 'HELD_AT_INTERMEDIATE_STORE' || deptLegs.length > 0
      ? [{ id: 'department_routing' as const, title: 'Dept Routing & Recon' }]
      : []),
    ...(CLOSURE_VISIBLE.has(gs.status) && onNavigate
      ? [
          {
            id: 'closure' as const,
            title: gs.status === 'CLOSED' ? 'Closure' : 'Closure checklist',
          },
        ]
      : []),
    { id: 'timeline' as const, title: 'Activity' },
  ];

  const transport = [
    gs.courier_name,
    gs.docket_no,
    gs.vehicle_no,
    gs.transporter_name,
    gs.rep_name,
    gs.rep_contact,
  ].filter(Boolean);
  const legacyDocImage =
    typeof detail.form_values.gate_doc_image === 'string'
      ? detail.form_values.gate_doc_image
      : null;

  // DEC-79 §7: the status-driven next step(s) stay visible as primary buttons; every other action
  // moves into one grouped "More" menu. Same labels, same conditions as the former button bar.
  interface GsAction {
    key: string;
    label: string;
    icon: ReactNode;
    onSelect: () => void;
    primary: boolean;
    group: 'Workflow' | 'Documents' | 'Danger zone';
    danger?: boolean;
  }
  const actions: GsAction[] = [];
  if (gs.status !== 'CANCELLED') {
    actions.push({
      key: 'tag',
      label: 'Print tag',
      icon: <Printer size={16} aria-hidden="true" />,
      onSelect: () => {
        onOpenTag(gs.id);
      },
      primary: false,
      group: 'Documents',
    });
  }
  if (UNBOXING_VISIBLE.has(gs.status)) {
    actions.push({
      key: 'unboxing',
      label: statusLabel('UNBOXING'),
      icon: <PackageOpen size={16} aria-hidden="true" />,
      onSelect: () => {
        onOpenUnboxing(gs.id);
      },
      primary: !STEP3_ACTIVE.has(gs.status),
      group: 'Workflow',
    });
  }
  if (itemsVisible) {
    actions.push({
      key: 'items',
      label:
        gs.status === 'CATEGORISATION' ? statusLabel('CATEGORISATION') : statusLabel('ITEMIZATION'),
      icon: <ListChecks size={16} aria-hidden="true" />,
      onSelect: () => {
        onOpenItemization(gs.id);
      },
      primary: STEP3_ACTIVE.has(gs.status),
      group: 'Workflow',
    });
  }
  if (inspectionVisible) {
    actions.push({
      key: 'inspection',
      label: 'Inspection',
      icon: <ClipboardCheck size={16} aria-hidden="true" />,
      onSelect: () => {
        onOpenInspection(gs.id);
      },
      primary: gs.status === 'INSPECTION',
      group: 'Workflow',
    });
  }
  if (gs.status === 'RM_REVIEW' && onOpenRmReview) {
    actions.push({
      key: 'rm-review',
      label: 'RM Review',
      icon: <FileCheck2 size={16} aria-hidden="true" />,
      onSelect: () => {
        onOpenRmReview(gs.id);
      },
      primary: true,
      group: 'Workflow',
    });
  }
  if (gs.status === 'HELD_AT_INTERMEDIATE_STORE' && canPlanRouting) {
    actions.push({
      key: 'plan-routing',
      label: 'Plan Routing',
      icon: <Send size={16} aria-hidden="true" />,
      onSelect: () => {
        void handleOpenDispatchModal();
      },
      primary: true,
      group: 'Workflow',
    });
  }
  if (
    gs.status === 'HELD_AT_INTERMEDIATE_STORE' &&
    onOpenFinalActions &&
    (can('final_actions', 'view') || isSuperAdmin)
  ) {
    actions.push({
      key: 'final-actions',
      label: 'Final Actions',
      icon: <Split size={16} aria-hidden="true" />,
      onSelect: () => {
        onOpenFinalActions(gs.id);
      },
      primary: false,
      group: 'Workflow',
    });
  }
  if (rmActionsVisible && onOpenRmActions) {
    actions.push({
      key: 'rm-actions',
      label: 'RM Actions',
      icon: <Split size={16} aria-hidden="true" />,
      onSelect: () => {
        onOpenRmActions(gs.id);
      },
      primary: gs.status === 'RM_REVIEW' && !onOpenRmReview,
      group: 'Workflow',
    });
  }
  if (rmActionsVisible && onOpenReplacementSlip) {
    actions.push({
      key: 'replacement-slip',
      label: 'Replacement Slip',
      icon: <FileText size={16} aria-hidden="true" />,
      onSelect: () => {
        onOpenReplacementSlip(gs.id);
      },
      primary: false,
      group: 'Documents',
    });
  }
  if (rmActionsVisible && onOpenResolutionBoard) {
    actions.push({
      key: 'resolution-board',
      label: 'Resolution Board',
      icon: <ClipboardCheck size={16} aria-hidden="true" />,
      onSelect: () => {
        onOpenResolutionBoard(gs.id);
      },
      primary: false,
      group: 'Workflow',
    });
  }
  if (rmActionsVisible && onOpenCnDecision) {
    actions.push({
      key: 'cn-decision',
      label: 'CN Decision',
      icon: <FileCheck2 size={16} aria-hidden="true" />,
      onSelect: () => {
        onOpenCnDecision(gs.id);
      },
      primary: false,
      group: 'Workflow',
    });
  }
  if (NOTIFY_VISIBLE.has(gs.status) && onOpenPartyNotification && can('credit_notes', 'view')) {
    actions.push({
      key: 'notify',
      label: 'Notify party',
      icon: <Send size={16} aria-hidden="true" />,
      onSelect: () => {
        onOpenPartyNotification(gs.id);
      },
      primary: gs.status === 'AWAITING_NOTIFICATION',
      group: 'Workflow',
    });
  }
  if (gs.status === 'IN_PROCESS' && onOpenHandover && can('custody', 'view')) {
    actions.push({
      key: 'handover',
      label: 'Handover',
      icon: <Truck size={16} aria-hidden="true" />,
      onSelect: () => {
        onOpenHandover(gs.id);
      },
      primary: true,
      group: 'Workflow',
    });
  }
  if (detail.can_cancel) {
    actions.push({
      key: 'cancel',
      label: 'Cancel GS',
      icon: <Ban size={16} aria-hidden="true" />,
      onSelect: () => {
        setCancelOpen(true);
      },
      primary: false,
      group: 'Danger zone',
      danger: true,
    });
  }
  const primaryActions = actions.filter((a) => a.primary);
  const menuGroups = (['Workflow', 'Documents', 'Danger zone'] as const).map((g) => ({
    label: g,
    items: actions
      .filter((a) => !a.primary && a.group === g)
      .map((a) => ({
        id: a.key,
        label: a.label,
        icon: a.icon,
        onSelect: a.onSelect,
        ...(a.danger ? { danger: true } : {}),
      })),
  }));

  const overviewItems: KeyValueItem[] = [
    ...(gs.return_type_code
      ? [
          {
            id: 'return_type',
            label: label('return_type', 'Return type'),
            value: gs.return_type_label ?? humanize(gs.return_type_code),
          },
        ]
      : []),
    ...(gs.gate_entry_no
      ? [
          {
            id: 'gate_entry',
            label: `${label('gate_entry_no', 'Gate entry no.')} / ${label('gate_entry_date', 'Gate entry date')}`,
            value: `${String(gs.gate_entry_no)} · ${formatDate(gs.gate_entry_date)}`,
          },
        ]
      : []),
    {
      id: 'party',
      label: label('party_name', 'Party'),
      value: `${gs.party_name ?? ''}${gs.party_is_provisional ? ' (provisional)' : ''}`,
    },
    {
      id: 'state_station',
      label: `${label('state', 'State')} / ${label('station', 'Station')}`,
      value: `${[gs.state_name, gs.station_name].filter(Boolean).join(' / ')}${
        gs.state_station_overridden ? ' (overridden at gate)' : ''
      }`,
    },
    {
      id: 'cartons',
      label: label('carton_count', label('box_count', 'Cartons')),
      value: <span className="tabular-nums">{gs.carton_count}</span>,
    },
    {
      id: 'delivery',
      label: label('delivery_mode', 'Delivery mode'),
      value: `${gs.delivery_mode_label ?? humanize(gs.delivery_mode_code)}${
        transport.length > 0 ? ` · ${transport.join(' · ')}` : ''
      }`,
    },
    {
      id: 'created',
      label: 'Created',
      value: `${formatDateTime(gs.created_at)}${gs.created_by_name ? ` · ${gs.created_by_name}` : ''}`,
    },
    ...(gs.cancel_reason
      ? [
          {
            id: 'cancelled',
            label: 'Cancelled',
            value: `${formatDateTime(gs.cancelled_at)} · ${gs.cancel_reason}`,
          },
        ]
      : []),
    {
      id: 'gate_documents',
      label: 'Gate documents',
      full: true,
      value: (
        <>
          {gs.missing_documentation ? (
            (detail.labels_snapshot.no_document?.label ?? humanize('missing_documentation'))
          ) : (
            <GateDocumentsList documents={gs.documents} />
          )}
          {/* Form v1 stored one picture in the form values; shown for those GS only. */}
          {legacyDocImage ? (
            <a
              href={legacyDocImage}
              target="_blank"
              rel="noreferrer"
              className="mt-2 inline-block"
              title="Click to view full document picture"
            >
              <img
                src={legacyDocImage}
                alt="Physical document attached at gate"
                className="max-h-[120px] max-w-[160px] rounded-control border border-border"
              />
            </a>
          ) : null}
        </>
      ),
    },
  ];

  const rail = (
    <>
      {/* DEC-70: Management e-approval stamp + Verify (nothing when not approved). */}
      <StampPanel gsId={gs.id} status={gs.status} />
      {detail.tasks.length > 0 ? (
        <Card>
          <CardHeader title="Tasks" />
          <ul className="m-0 flex list-none flex-col gap-2 p-4 pt-3 sm:px-5">
            {detail.tasks.map((t) => (
              <li
                key={t.id}
                className="rounded-control border border-border bg-raised px-3 py-2 text-sm"
              >
                <strong className="text-ink-950">{t.step_label ?? t.step_code}</strong> ·{' '}
                {humanize(t.assigned_role_code)} · {humanize(t.status)}
                {t.due_at ? (
                  <span className="text-foreground-muted"> · due {formatDateTime(t.due_at)}</span>
                ) : null}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      {detail.attachments.length > 0 ? (
        <Card>
          <CardHeader title="Attachments" />
          <ul className="m-0 flex list-none flex-col gap-1 p-4 pt-3 text-sm sm:px-5">
            {detail.attachments.map((a) => (
              <li key={`${a.kind}-${a.status}`} className="flex justify-between gap-3">
                <span>
                  {humanize(a.kind)} · {humanize(a.status)}
                </span>
                <span className="font-semibold tabular-nums text-ink-950">{a.count}</span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </>
  );

  return (
    <RecordHubLayout
      header={
        <PageHeader
          sticky
          back={{ label: 'Goods slips', onClick: onBack }}
          icon={<Package size={20} />}
          title={<span className="break-all font-mono">{gs.gs_no}</span>}
          meta={
            <>
              <StatusChip status={gs.status} />
              {gs.has_open_pendency ? (
                <Badge variant="warning">
                  <Clock size={12} aria-hidden="true" className="mr-1 inline align-middle" />
                  Pending (BP)
                </Badge>
              ) : null}
              <FlagIcons flags={gs} />
              <span className="min-w-0 break-words text-ink-800">{gs.party_name}</span>
              <span>{formatDate(gs.created_at)}</span>
            </>
          }
          actions={
            <>
              {primaryActions.map((a) => (
                <Button
                  key={a.key}
                  type="button"
                  variant="primary"
                  onClick={a.onSelect}
                  leftIcon={a.icon}
                >
                  {a.label}
                </Button>
              ))}
              <ActionMenu
                label="More actions"
                triggerText="More"
                triggerVariant="outline"
                groups={menuGroups}
              />
            </>
          }
        />
      }
      notice={
        gs.missing_documentation ? (
          <Callout tone="warning" role="status">
            {typeof detail.labels_snapshot.accompanying_doc?.value_label === 'string'
              ? detail.labels_snapshot.accompanying_doc.value_label
              : (detail.labels_snapshot.no_document?.label ?? humanize('missing_documentation'))}
            {' — '}
            verify at Step-2.
          </Callout>
        ) : undefined
      }
      tabs={
        <Tabs
          label="Goods slip sections"
          idBase="gs-detail"
          items={tabs.map((x) => ({ id: x.id, label: x.title }))}
          value={tab}
          onChange={(id) => {
            setTab(id as Tab);
          }}
        />
      }
      rail={tab === 'overview' ? rail : undefined}
    >
      <div
        role="tabpanel"
        id={`gs-detail-panel-${tab}`}
        aria-labelledby={`gs-detail-tab-${tab}`}
        className="flex min-w-0 flex-col gap-4"
      >
        {tab === 'overview' ? (
          <Card className="p-4 sm:p-5">
            <KeyValueGrid items={overviewItems} cols={3} />
          </Card>
        ) : tab === 'items' ? (
          <ItemsTab
            state={items.data ?? null}
            error={items.error}
            loading={items.loading}
            onRetry={items.reload}
          />
        ) : tab === 'inspection' ? (
          <InspectionTab
            data={inspection.data ?? null}
            loading={inspection.loading}
            onOpenInspectionPage={() => {
              onOpenInspection(gs.id);
            }}
          />
        ) : tab === 'rejections' ? (
          <RejectionsTab data={inspection.data ?? null} loading={inspection.loading} />
        ) : tab === 'pendency' ? (
          <PendencyTab gsId={gs.id} onCleared={load} />
        ) : tab === 'department_routing' ? (
          <div className="flex flex-col gap-5">
            <DepartmentReconciliationPanel
              reconciliation={reconData}
              loading={loadingRecon}
              onRefresh={loadDeptData}
            />
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="m-0 text-body font-semibold text-ink-950">
                  Department Dispatches & Timeline Legs
                </h3>
                {gs.status === 'HELD_AT_INTERMEDIATE_STORE' && canPlanRouting ? (
                  <Button
                    type="button"
                    variant="primary"
                    onClick={() => {
                      void handleOpenDispatchModal();
                    }}
                    leftIcon={<Send size={16} aria-hidden="true" />}
                  >
                    Plan Routing
                  </Button>
                ) : null}
              </div>
              <DepartmentLegsTimeline
                legs={deptLegs}
                onPrintRoutingNote={(routingId) =>
                  onNavigate?.(`/department-routing/${routingId}/print`)
                }
                onReceiveRouting={(routingId) => {
                  void departmentRoutingApi.getRouting(routingId).then(setReceiveModalRouting);
                }}
                canReceive={can('department_routing', 'edit') || isSuperAdmin}
              />
            </div>
          </div>
        ) : tab === 'closure' && onNavigate ? (
          <ClosurePanel
            gsId={gs.id}
            onNavigate={onNavigate}
            onOpenCertificate={() => {
              onOpenClosureCertificate?.(gs.id);
            }}
            onChanged={load}
          />
        ) : (
          <GsActivityTab gsId={gs.id} />
        )}
      </div>

      {cancelOpen ? (
        <CancelDialog
          gsNo={gs.gs_no}
          onClose={() => {
            setCancelOpen(false);
          }}
          onConfirm={async (reason) => {
            query.setData(await gsApi.cancel(gs.id, reason));
            setCancelOpen(false);
          }}
        />
      ) : null}
      {dispatchModalState && (
        <RmRoutingPlanModal
          state={dispatchModalState}
          canPlan={canPlanRouting}
          onClose={() => {
            setDispatchModalState(null);
          }}
          onSuccess={() => {
            setDispatchModalState(null);
            load();
            loadDeptData();
          }}
        />
      )}

      {receiveModalRouting && (
        <DepartmentReceiveModal
          routing={receiveModalRouting}
          onClose={() => {
            setReceiveModalRouting(null);
          }}
          onSuccess={() => {
            setReceiveModalRouting(null);
            load();
            loadDeptData();
          }}
        />
      )}
    </RecordHubLayout>
  );
}

function CancelDialog({
  gsNo,
  onClose,
  onConfirm,
}: {
  gsNo: string;
  onClose: () => void;
  onConfirm: (reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  return (
    <Modal isOpen onClose={onClose} title={`Cancel ${gsNo}`}>
      <label
        htmlFor="cancel-reason"
        style={{ display: 'block', fontWeight: 500, marginBottom: '0.375rem' }}
      >
        Reason (mandatory)
      </label>
      <Textarea
        id="cancel-reason"
        value={reason}
        onChange={(e) => {
          setReason(e.target.value);
        }}
      />
      {error ? (
        <div style={{ marginTop: '0.75rem' }}>
          <ErrorState error={error} title="Cancellation failed" />
        </div>
      ) : null}
      <div
        style={{
          display: 'flex',
          gap: '0.5rem',
          justifyContent: 'flex-end',
          marginTop: '1rem',
          flexWrap: 'wrap',
        }}
      >
        <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>
          Keep GS
        </Button>
        <Button
          type="button"
          variant="danger"
          isLoading={busy}
          disabled={reason.trim().length < 3}
          onClick={() => {
            setBusy(true);
            setError(null);
            onConfirm(reason.trim())
              .catch((err: unknown) => {
                setError(toApiError(err));
              })
              .finally(() => {
                setBusy(false);
              });
          }}
        >
          Cancel GS
        </Button>
      </div>
    </Modal>
  );
}
