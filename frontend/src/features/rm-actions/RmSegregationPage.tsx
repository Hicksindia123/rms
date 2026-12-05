import { useCallback, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  History,
  Lock,
  Minus,
  Plus,
  Printer,
  Unlock,
} from 'lucide-react';

import { PageHeader } from '@/components/erp';
import {
  Badge,
  Button,
  Callout,
  Card,
  Drawer,
  ErrorState,
  Input,
  LoadingState,
  Modal,
  StickyActionBar,
  Textarea,
} from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import { toApiError } from '@/lib/api/client';
import { cn } from '@/lib/utils';

import { rmActionsApi } from './api';
import type { RmActionsResponse } from './types';

// 56x48 px stepper target (unchanged size); disabled = dimmed + not-allowed cursor as before.
const STEPPER_BTN =
  'flex min-h-[48px] min-w-[56px] items-center justify-center rounded-control border border-border-strong bg-raised text-ink-800 cursor-pointer disabled:cursor-not-allowed disabled:opacity-40 focus-visible:shadow-focus focus-visible:outline-none';

interface Props {
  gsId: string;
  onBack: () => void;
  onOpenSlip: (gsId: string) => void;
}

export function RmSegregationPage({ gsId, onBack, onOpenSlip }: Props) {
  const fetcher = useCallback(() => rmActionsApi.getActions(gsId), [gsId]);
  const { data, loading, error: queryError, reload } = useApiQuery<RmActionsResponse>(fetcher);

  // Form state: user modifications keyed by `${line.gs_item_id}:${action_code}`
  const [allocations, setAllocations] = useState<Record<string, number>>({});
  const [overrideUnlocked, setOverrideUnlocked] = useState<Record<string, boolean>>({});
  const [overrideReason, setOverrideReason] = useState('');
  const [showOverrideModal, setShowOverrideModal] = useState(false);
  const [activeOverrideItemId, setActiveOverrideItemId] = useState<string | null>(null);
  const [revisionReason, setRevisionReason] = useState('');
  const [pendencyReasons, setPendencyReasons] = useState<Record<string, string>>({});
  const [historyOpen, setHistoryOpen] = useState(false);

  const [saving, setSaving] = useState(false);
  const [finalising, setFinalising] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  const getAllocation = useCallback(
    (itemId: string, actionCode: string) => {
      const key = `${itemId}:${actionCode}`;
      if (allocations[key] !== undefined) {
        return allocations[key];
      }
      if (!data) return 0;
      const line = data.lines.find((l) => l.gs_item_id === itemId);
      const current = line?.current_actions.find((ca) => ca.action_code === actionCode);
      return current ? current.qty : 0;
    },
    [data, allocations],
  );

  const updateQty = (itemId: string, actionCode: string, delta: number) => {
    const key = `${itemId}:${actionCode}`;
    const cur = getAllocation(itemId, actionCode);
    const next = Math.max(0, cur + delta);
    setAllocations((prev) => ({ ...prev, [key]: next }));
  };

  const getLineTotal = useCallback(
    (itemId: string) => {
      if (!data) return 0;
      return data.options.reduce((sum, opt) => sum + getAllocation(itemId, opt.code), 0);
    },
    [data, getAllocation],
  );

  const allLinesReconciled = useMemo(() => {
    if (!data) return false;
    return data.lines.every((line) => getLineTotal(line.gs_item_id) === line.received_qty);
  }, [data, getLineTotal]);

  const handleSave = async (isFinalise = false) => {
    if (!data) return;
    setSaveError(null);
    setActionSuccess(null);

    // Build payload
    const linesPayload = data.lines.map((line) => {
      const lineActions = data.options.map((opt) => ({
        action_code: opt.code,
        qty: getAllocation(line.gs_item_id, opt.code),
      }));
      return {
        gs_item_id: line.gs_item_id,
        actions: lineActions,
      };
    });

    const pendDetails: Record<string, { reason: string; sent_to: string }> = {};
    for (const line of data.lines) {
      const pQty = getAllocation(line.gs_item_id, 'PENDING_BP');
      if (pQty > 0) {
        pendDetails[line.gs_item_id] = {
          reason: pendencyReasons[line.gs_item_id] || 'Sent to Repair Team for checking',
          sent_to: 'Repair Team',
        };
      }
    }

    try {
      if (isFinalise) {
        setFinalising(true);
        // Save first
        await rmActionsApi.saveActions(gsId, {
          lines: linesPayload,
          reason: revisionReason || undefined,
          override_reason: overrideReason || undefined,
          pendency_details: pendDetails,
        });
        await rmActionsApi.finaliseActions(gsId);
        reload();
        setActionSuccess('RM Actions finalised! GS advanced to Handover.');
      } else {
        setSaving(true);
        const res = await rmActionsApi.saveActions(gsId, {
          lines: linesPayload,
          reason: revisionReason || undefined,
          override_reason: overrideReason || undefined,
          pendency_details: pendDetails,
        });
        reload();
        setActionSuccess(`Saved revision ${String(res.current_revision_no)}!`);
      }
    } catch (err) {
      setSaveError(toApiError(err).message);
    } finally {
      setSaving(false);
      setFinalising(false);
    }
  };

  const closeOverrideModal = () => {
    setShowOverrideModal(false);
    setActiveOverrideItemId(null);
  };

  if (loading && !data) {
    return <LoadingState label="Loading RM segregation details…" />;
  }

  if (queryError && !data) {
    return <ErrorState title="Failed to load RM actions" error={queryError} onRetry={reload} />;
  }

  if (!data) return null;

  return (
    <div className="page">
      {/* Header bar */}
      <PageHeader
        title="RM Item Segregation"
        subtitle="Step-3 a) Replacement Manager action allocation & segregation"
        back={{ label: 'Back', onClick: onBack }}
        actions={
          <>
            <Badge variant="neutral">GS: {data.gs_no}</Badge>
            <Badge variant="info">Revision #{String(data.current_revision_no)}</Badge>
            {data.has_open_pendency && (
              <Badge variant="warning">
                <Clock size={12} aria-hidden="true" className="mr-1 inline align-middle" />
                Pending (BP) Held
              </Badge>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              leftIcon={<History size={14} aria-hidden="true" />}
              onClick={() => {
                setHistoryOpen(true);
              }}
            >
              History ({String(data.revision_history.length)})
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              leftIcon={<Printer size={14} aria-hidden="true" />}
              onClick={() => {
                onOpenSlip(data.gs_id);
              }}
            >
              Print Replacement Slip
            </Button>
          </>
        }
      />

      {/* Post-handover reason alert */}
      {data.requires_reason_for_revision && (
        <Callout
          tone="info"
          className="mb-5"
          icon={<AlertTriangle size={18} aria-hidden="true" />}
          title="Post-Handover Revision (Technical Return / Discrepancy)"
        >
          <p className="m-0 mb-2">
            Handover to store has occurred. Revising actions now requires a mandatory reason and
            will notify Accounts and Store teams if CN or replacement piece counts change.
          </p>
          <Input
            type="text"
            placeholder="Reason for revision (mandatory post-handover)..."
            value={revisionReason}
            onChange={(e) => {
              setRevisionReason(e.target.value);
            }}
          />
        </Callout>
      )}

      {/* Success & Error alerts */}
      {actionSuccess && (
        <Callout tone="success" className="mb-4">
          <span>{actionSuccess}</span>
        </Callout>
      )}

      {saveError && (
        <Callout
          tone="danger"
          className="mb-4"
          icon={<AlertTriangle size={16} aria-hidden="true" />}
        >
          <span>{saveError}</span>
        </Callout>
      )}

      {/* Main Segregation Cards per Item */}
      <div className="grid gap-6">
        {data.lines.map((line) => {
          const lineTotal = getLineTotal(line.gs_item_id);
          const isReconciled = lineTotal === line.received_qty;
          const isUnlocked = overrideUnlocked[line.gs_item_id] ?? false;
          const notAllowedLocked = line.not_allowed_qty > 0 && !isUnlocked;
          const pendingVal = getAllocation(line.gs_item_id, 'PENDING_BP');

          return (
            <Card
              as="div"
              key={line.gs_item_id}
              data-testid="rm-line"
              data-line-no={line.line_no}
              className="p-5"
            >
              {/* Line Header */}
              <div className="mb-4 flex flex-wrap items-start justify-between gap-3 border-b border-border pb-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-xs bg-raised px-1.5 py-0.5 text-xs font-bold text-ink-800">
                      Line #{String(line.line_no)}
                    </span>
                    <strong className="break-words text-body text-ink-950">
                      {line.product_name}
                    </strong>
                    <span className="text-sm text-foreground-muted">({line.product_code})</span>
                  </div>
                  <div className="mt-1 text-sm text-ink-700">
                    Received Qty: <strong>{line.received_qty}</strong> &bull; Allowed Qty:{' '}
                    <strong>{line.allowed_qty}</strong> &bull; Rejected Qty:{' '}
                    <strong
                      className={line.not_allowed_qty > 0 ? 'text-danger-fg' : 'text-ink-700'}
                    >
                      {line.not_allowed_qty}
                    </strong>
                  </div>
                </div>

                {/* Inspection Rejection Banner & DEC-33 Override */}
                {line.not_allowed_qty > 0 && (
                  <div
                    className={cn(
                      'flex flex-wrap items-center gap-2 rounded-control border px-3 py-1.5 text-sm',
                      isUnlocked
                        ? 'border-success-border bg-success-soft'
                        : 'border-warning-border bg-warning-soft',
                    )}
                  >
                    {isUnlocked ? (
                      <>
                        <Unlock size={14} aria-hidden="true" className="text-success" />
                        <span className="font-semibold text-success-fg">RM Override Active</span>
                      </>
                    ) : (
                      <>
                        <Lock size={14} aria-hidden="true" className="text-warning" />
                        <span className="text-warning-fg">
                          Locked: {line.not_allowed_qty} rejected at inspection
                        </span>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="text-brand-600"
                          onClick={() => {
                            setActiveOverrideItemId(line.gs_item_id);
                            setShowOverrideModal(true);
                          }}
                        >
                          Unlock with RM Override
                        </Button>
                      </>
                    )}
                  </div>
                )}
              </div>

              {/* Inspection breakdown details */}
              <div className="mb-4 flex flex-wrap gap-2 text-xs text-foreground-muted">
                <span>Inspection allocations:</span>
                {line.allocations.map((alloc) => (
                  <span
                    key={alloc.condition_code}
                    className="rounded-xs border border-border bg-raised px-1.5 py-0.5"
                  >
                    {alloc.condition_label || alloc.condition_code}: <strong>{alloc.qty}</strong>
                  </span>
                ))}
              </div>

              {/* Action Steppers Grid (Mobile-first, 56px touch targets) */}
              <div className="mb-4 grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-4">
                {data.options.map((opt) => {
                  const val = getAllocation(line.gs_item_id, opt.code);
                  const isNotAllowedOpt = opt.code === 'NOT_ALLOWED';
                  const isLockedField = isNotAllowedOpt && notAllowedLocked;

                  return (
                    <div
                      key={opt.code}
                      className={cn(
                        'rounded-control border border-border p-3',
                        isLockedField ? 'bg-raised' : 'bg-surface',
                      )}
                    >
                      <div className="mb-2 flex items-center justify-between">
                        <span className="text-sm font-semibold text-ink-900">{opt.label}</span>
                        {isLockedField && (
                          <span title="Locked from inspection rejection count">
                            <Lock size={12} aria-hidden="true" className="text-foreground-muted" />
                          </span>
                        )}
                      </div>

                      {/* 56px Stepper */}
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          disabled={isLockedField || val <= 0}
                          onClick={() => {
                            updateQty(line.gs_item_id, opt.code, -1);
                          }}
                          aria-label={`Decrease ${opt.label}`}
                          className={STEPPER_BTN}
                        >
                          <Minus size={18} aria-hidden="true" />
                        </button>

                        <div className="min-w-[40px] text-center text-xl font-bold tabular-nums text-ink-950">
                          {val}
                        </div>

                        <button
                          type="button"
                          disabled={isLockedField || lineTotal >= line.received_qty}
                          onClick={() => {
                            updateQty(line.gs_item_id, opt.code, 1);
                          }}
                          aria-label={`Increase ${opt.label}`}
                          className={STEPPER_BTN}
                        >
                          <Plus size={18} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Pending Reason Input if PENDING_BP > 0 */}
              {pendingVal > 0 && (
                <div className="mt-3 rounded-control border border-pending-border bg-pending-soft p-3">
                  <label
                    htmlFor={`pending-reason-${line.gs_item_id}`}
                    className="mb-1 block text-sm font-semibold text-pending-fg"
                  >
                    Pendency (BP) Reason &mdash; {pendingVal} piece(s) held for technical review:
                  </label>
                  <Input
                    id={`pending-reason-${line.gs_item_id}`}
                    type="text"
                    placeholder="e.g. Sent to Repair Team for internal diagnosis..."
                    value={pendencyReasons[line.gs_item_id] || 'Sent to Repair Team for checking'}
                    onChange={(e) => {
                      const val = e.target.value;
                      setPendencyReasons((prev) => ({
                        ...prev,
                        [line.gs_item_id]: val,
                      }));
                    }}
                  />
                </div>
              )}

              {/* Line Reconciliation Status */}
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2 text-sm">
                <span className="text-foreground-muted">
                  Line total: <strong>{lineTotal}</strong> of <strong>{line.received_qty}</strong>{' '}
                  allocated
                </span>
                {isReconciled ? (
                  <Badge variant="success">
                    <CheckCircle2 size={12} aria-hidden="true" className="mr-1 inline" /> Reconciled
                  </Badge>
                ) : lineTotal > line.received_qty ? (
                  <Badge variant="danger">Over-allocated by +{lineTotal - line.received_qty}</Badge>
                ) : (
                  <Badge variant="warning">
                    Under-allocated: {line.received_qty - lineTotal} remaining
                  </Badge>
                )}
              </div>
            </Card>
          );
        })}
      </div>

      {/* Override Rejection Modal (DEC-33). Escape / backdrop / X call the same handler as Cancel. */}
      <Modal
        isOpen={showOverrideModal}
        onClose={closeOverrideModal}
        title="Override Inspection Rejections"
        footer={
          <>
            <Button type="button" variant="ghost" onClick={closeOverrideModal}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="primary"
              disabled={overrideReason.trim().length < 5}
              onClick={() => {
                if (activeOverrideItemId) {
                  setOverrideUnlocked((prev) => ({ ...prev, [activeOverrideItemId]: true }));
                }
                setShowOverrideModal(false);
              }}
            >
              Confirm & Unlock
            </Button>
          </>
        }
      >
        <p className="m-0 mb-4 text-sm text-ink-700">
          Goods rejected by Inward Verification are locked to &quot;Not Allowed&quot;. As
          Replacement Manager, you may unlock and reallocate them to allowed actions (Send New, Send
          Repaired, CN) only by providing a documented commercial goodwill or policy override
          reason.
        </p>
        <label
          htmlFor="rm-override-reason"
          className="mb-1 block text-sm font-semibold text-ink-900"
        >
          RM Override Reason (mandatory)
        </label>
        <Textarea
          id="rm-override-reason"
          rows={3}
          placeholder="e.g. Verified commercial goodwill approval from Director; allow CN replacement."
          value={overrideReason}
          onChange={(e) => {
            setOverrideReason(e.target.value);
          }}
        />
      </Modal>

      {/* History Drawer. The kit's Close (X) button, Escape and the backdrop all close it. */}
      <Drawer
        isOpen={historyOpen}
        onClose={() => {
          setHistoryOpen(false);
        }}
        title="Revision History"
      >
        {data.revision_history.length === 0 ? (
          <p className="m-0 text-foreground-muted">No past revisions saved yet.</p>
        ) : (
          <div className="grid gap-4">
            {data.revision_history.map((rev) => (
              <div
                key={rev.revision_no}
                className="rounded-control border border-border bg-raised p-3"
              >
                <div className="text-sm font-semibold text-ink-900">
                  Revision #{String(rev.revision_no)}
                </div>
                <div className="mt-1 text-xs text-foreground-muted">
                  By {rev.decided_by_name} on {new Date(rev.decided_at).toLocaleString()}
                </div>
                {rev.reason && (
                  <div className="mt-1.5 text-sm italic text-ink-800">&quot;{rev.reason}&quot;</div>
                )}
              </div>
            ))}
          </div>
        )}
      </Drawer>

      {/* Kit sticky bar (DEC-79): sits above the phone bottom navigation (--bottom-bar-h) and
          inside the content column on desktop; the fixed bar was covered by the bottom nav. */}
      <StickyActionBar
        label="Segregation actions"
        summary={
          allLinesReconciled ? (
            <Badge variant="success">
              <CheckCircle2 size={14} aria-hidden="true" className="mr-1 inline" /> All Lines Fully
              Reconciled
            </Badge>
          ) : (
            <Badge variant="warning">
              <AlertTriangle size={14} aria-hidden="true" className="mr-1 inline" /> Line
              Allocations Incomplete
            </Badge>
          )
        }
      >
        <Button
          type="button"
          variant="outline"
          disabled={saving || finalising || !allLinesReconciled}
          onClick={() => {
            void handleSave(false);
          }}
        >
          {saving ? 'Saving Revision…' : 'Save Draft Revision'}
        </Button>
        <Button
          type="button"
          variant="primary"
          disabled={saving || finalising || !allLinesReconciled}
          onClick={() => {
            void handleSave(true);
          }}
        >
          {finalising ? 'Finalising…' : 'Finalise & Advance'}
        </Button>
      </StickyActionBar>
    </div>
  );
}
