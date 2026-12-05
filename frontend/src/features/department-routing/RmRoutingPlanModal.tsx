/**
 * DEC-55 (gap plan G2, Q3–Q6): the Replacement Manager plans where each condition of each item
 * goes — Store (no work), Cleaning, Technician / Repair, Mercury Extraction (labels from the
 * DEPARTMENT field library). Planning moves no stock: the Intermediate Store Manager issues the
 * planned pieces (DIN). "No work" pieces stay in the store and go to Final Actions.
 */
import React, { useId, useMemo, useRef, useState } from 'react';
import { Building2, AlertTriangle, ShieldCheck, ClipboardList } from 'lucide-react';
import type { GsRoutingItemState, GsRoutingState, RoutingPlanLine } from './types';
import { departmentRoutingApi, routingErrorMessage } from './api';
import { Badge, Button, Callout, Modal, type BadgeVariant } from '@/components/ui';
import { newIdempotencyKey } from '@/lib/api/client';

interface RmRoutingPlanModalProps {
  state: GsRoutingState;
  /** May the user cancel open plan lines (department_routing/create)? */
  canPlan: boolean;
  onClose: () => void;
  onSuccess: () => void;
}

interface Row {
  key: string;
  bucketId: string | null;
  label: string;
  total: number;
  free: number;
  /** DEC-56: counting-split qty when department work changed this condition. */
  original: number | null;
}

/** DEC-56: rows come from the CURRENT condition split (pieces may come back in another
 * condition after department work); the counting split is shown as "was" when it differs. */
function rowsFor(it: GsRoutingItemState): Row[] {
  if (it.conditions.length === 0) {
    return [
      {
        key: `${it.item_id}|`,
        bucketId: null,
        label: 'All pieces',
        total: it.in_store_qty,
        free: it.unplanned_qty,
        original: null,
      },
    ];
  }
  return it.conditions
    .filter((c) => c.current_qty > 0)
    .map((c) => ({
      key: `${it.item_id}|${c.field_id}`,
      bucketId: c.field_id,
      label: c.field_label,
      total: c.current_qty,
      free: c.plannable_qty,
      original: c.original_qty !== c.current_qty ? c.original_qty : null,
    }));
}

const STATUS_VARIANT: Record<RoutingPlanLine['status'], BadgeVariant> = {
  PLANNED: 'warning',
  ISSUED: 'info',
  NO_WORK: 'success',
  CANCELLED: 'neutral',
};

const STATUS_TEXT: Record<RoutingPlanLine['status'], string> = {
  PLANNED: 'Waiting for store issue',
  ISSUED: 'Issued',
  NO_WORK: 'No work – ready for final actions',
  CANCELLED: 'Cancelled',
};

export const RmRoutingPlanModal: React.FC<RmRoutingPlanModalProps> = ({
  state,
  canPlan,
  onClose,
  onSuccess,
}) => {
  // qty per `${itemId}|${bucketId}|${deptId}`
  const [qty, setQty] = useState<Record<string, number>>({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState<{ id: string; reason: string } | null>(null);
  const [cancelBusy, setCancelBusy] = useState(false);
  // G-16: one Idempotency-Key per modal opening, reused on retry (never plans twice).
  const idempotencyKey = useRef(newIdempotencyKey());
  const formId = useId();

  const rowSums = useMemo(() => {
    const sums: Record<string, number> = {};
    for (const [k, v] of Object.entries(qty)) {
      const rowKey = k.split('|').slice(0, 2).join('|');
      sums[rowKey] = (sums[rowKey] ?? 0) + v;
    }
    return sums;
  }, [qty]);

  const itemSums = useMemo(() => {
    const sums: Record<string, number> = {};
    for (const [k, v] of Object.entries(qty)) {
      const itemId = k.split('|')[0] ?? '';
      sums[itemId] = (sums[itemId] ?? 0) + v;
    }
    return sums;
  }, [qty]);

  const overRows = state.items.flatMap((it) =>
    rowsFor(it).filter((r) => (rowSums[r.key] ?? 0) > r.free),
  );
  const overItems = state.items.filter((it) => (itemSums[it.item_id] ?? 0) > it.unplanned_qty);
  const total = Object.values(qty).reduce((a, b) => a + b, 0);
  const invalid = overRows.length > 0 || overItems.length > 0;

  const setCell = (cellKey: string, raw: string) => {
    const n = parseInt(raw, 10);
    setQty((prev) => {
      const rest = Object.fromEntries(Object.entries(prev).filter(([k]) => k !== cellKey));
      return isNaN(n) || n <= 0 ? rest : { ...rest, [cellKey]: n };
    });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (invalid || total === 0) return;
    const lines = Object.entries(qty).map(([k, v]) => {
      const [itemId = '', bucketId = '', deptId = ''] = k.split('|');
      return {
        gs_item_id: itemId,
        source_bucket_field_id: bucketId || null,
        department_field_id: deptId,
        qty: v,
      };
    });
    setIsSubmitting(true);
    setError(null);
    departmentRoutingApi
      .planRouting({ gs_id: state.id, lines }, idempotencyKey.current)
      .then(() => {
        onSuccess();
      })
      .catch((err: unknown) => {
        setError(routingErrorMessage(err));
      })
      .finally(() => {
        setIsSubmitting(false);
      });
  };

  const confirmCancel = () => {
    if (!cancelling || cancelling.reason.trim().length < 3) return;
    setCancelBusy(true);
    setError(null);
    departmentRoutingApi
      .cancelPlanLine(cancelling.id, cancelling.reason.trim())
      .then(() => {
        setCancelling(null);
        onSuccess();
      })
      .catch((err: unknown) => {
        setError(routingErrorMessage(err));
      })
      .finally(() => {
        setCancelBusy(false);
      });
  };

  const visibleLines = state.plan_lines.filter((l) => l.status !== 'CANCELLED');

  // Kit Modal (DEC-79 wave 5.3): portalled, viewport-centred, Escape / scroll lock via useOverlay.
  // Escape / backdrop / the header X are ignored while the plan is saving (the old dialog kept
  // Escape disabled during submit). The footer "Close" button behaves exactly as before.
  const guardedClose = () => {
    if (!isSubmitting) onClose();
  };

  return (
    <Modal
      isOpen
      closeOnBackdrop={false}
      onClose={guardedClose}
      title="Plan Department Routing"
      size="xl"
      footer={
        <>
          <span className="flex items-center gap-1.5 text-xs font-medium text-success-fg sm:mr-auto">
            <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>No stock moves until the Store Manager issues</span>
          </span>
          <Button type="button" variant="outline" onClick={onClose}>
            Close
          </Button>
          <Button
            type="submit"
            form={formId}
            variant="primary"
            disabled={isSubmitting || total === 0 || invalid}
          >
            {isSubmitting ? 'Saving…' : 'Save routing plan'}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={handleSubmit} className="space-y-5">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="rounded-control bg-brand-50 p-2 text-brand-600">
            <Building2 className="h-5 w-5" aria-hidden="true" />
          </span>
          <p className="m-0 text-xs text-foreground-muted break-words">
            Goods Slip {state.gs_no} • the Store Manager issues the planned pieces
          </p>
        </div>

        {error && (
          <Callout tone="danger" role="alert" icon={<AlertTriangle size={18} aria-hidden="true" />}>
            <span className="break-words">{error}</span>
          </Callout>
        )}

        {visibleLines.length > 0 && (
          <section aria-label="Current routing plan">
            <h4 className="text-overline text-ink-700 mb-2 flex items-center gap-1.5">
              <ClipboardList className="h-4 w-4" aria-hidden="true" /> Current plan
            </h4>
            <ul className="space-y-2">
              {visibleLines.map((l) => (
                <li key={l.id} className="rounded-card border border-border bg-surface p-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <span className="font-semibold text-ink-900">
                        #{l.line_no} {l.item_name}
                      </span>
                      <span className="text-foreground-muted">
                        {' '}
                        • {l.source_bucket_label ?? 'All pieces'} → {l.department_label} • {l.qty}{' '}
                        pcs
                      </span>
                      {l.routing_no ? (
                        <span className="text-foreground-muted"> • {l.routing_no}</span>
                      ) : null}
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge variant={STATUS_VARIANT[l.status]}>{STATUS_TEXT[l.status]}</Badge>
                      {canPlan &&
                      (l.status === 'PLANNED' || l.status === 'NO_WORK') &&
                      cancelling?.id !== l.id ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setCancelling({ id: l.id, reason: '' });
                          }}
                        >
                          Cancel line
                        </Button>
                      ) : null}
                    </div>
                  </div>
                  {cancelling?.id === l.id ? (
                    <div className="mt-2 flex flex-col sm:flex-row gap-2">
                      <label className="sr-only" htmlFor={`cancel-reason-${l.id}`}>
                        Reason for cancelling
                      </label>
                      <input
                        id={`cancel-reason-${l.id}`}
                        type="text"
                        value={cancelling.reason}
                        placeholder="Reason (required)"
                        onChange={(e) => {
                          setCancelling({ id: l.id, reason: e.target.value });
                        }}
                        className="min-h-[44px] min-w-0 flex-1 rounded-input border border-border-strong bg-surface px-3 text-xs text-ink-900 focus:border-brand-500 focus:shadow-focus focus:outline-none"
                      />
                      <Button
                        type="button"
                        variant="danger"
                        size="sm"
                        disabled={cancelBusy || cancelling.reason.trim().length < 3}
                        onClick={confirmCancel}
                      >
                        {cancelBusy ? 'Cancelling…' : 'Confirm cancel'}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setCancelling(null);
                        }}
                      >
                        Keep
                      </Button>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        )}

        <section aria-label="Plan new routing" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-overline text-ink-700">Route per item and condition</h4>
            <span className="text-xs font-medium text-brand-600 tabular-nums">
              Planning: {total} pcs
            </span>
          </div>

          {state.items.map((it) => {
            const rows = rowsFor(it);
            const itemOver = (itemSums[it.item_id] ?? 0) > it.unplanned_qty;
            return (
              <div
                key={it.item_id}
                className="rounded-card border border-border bg-surface p-3 sm:p-4"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div className="font-semibold text-sm text-ink-900 break-words">
                    #{it.line_no} {it.item_name}
                  </div>
                  <div className="text-xs text-foreground-muted">
                    In store {it.in_store_qty} • not yet planned{' '}
                    <span className="font-semibold text-ink-800">{it.unplanned_qty}</span>
                  </div>
                </div>
                {itemOver ? (
                  <p role="alert" className="mt-1 text-xs font-medium text-danger-fg">
                    More than the {it.unplanned_qty} pcs not yet planned.
                  </p>
                ) : null}
                {it.allowed_departments.length === 0 ? (
                  <p className="mt-2 text-xs text-foreground-muted">
                    No departments are enabled for this product (Admin → Field Profiles).
                  </p>
                ) : (
                  <div className="mt-3 space-y-3">
                    {rows.map((r) => {
                      const used = rowSums[r.key] ?? 0;
                      const over = used > r.free;
                      return (
                        <div key={r.key} className="rounded-control bg-raised p-3">
                          <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
                            <span className="font-semibold text-ink-800">
                              {r.label}
                              <span className="font-normal text-foreground-muted">
                                {' '}
                                · {r.total} pcs now
                                {r.original !== null ? ` (counted ${String(r.original)})` : ''}
                              </span>
                            </span>
                            <span
                              className={
                                over ? 'text-danger-fg font-semibold' : 'text-foreground-muted'
                              }
                            >
                              {r.free === 0
                                ? `Fully routed (${String(r.total)} pcs)`
                                : `${String(used)} of ${String(r.free)} free pcs`}
                            </span>
                          </div>
                          {r.free > 0 ? (
                            <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-2">
                              {it.allowed_departments.map((d) => {
                                const cellKey = `${r.key}|${d.field_id}`;
                                const inputId = `plan-${cellKey}`;
                                return (
                                  <div
                                    key={d.field_id}
                                    className="flex items-center justify-between gap-2"
                                  >
                                    <label
                                      htmlFor={inputId}
                                      className="text-xs text-ink-700 min-w-0"
                                    >
                                      {d.label}
                                      {d.is_no_work ? (
                                        <span className="block text-[10px] text-success-fg">
                                          no work · stays in store
                                        </span>
                                      ) : null}
                                    </label>
                                    <input
                                      id={inputId}
                                      type="number"
                                      inputMode="numeric"
                                      min={0}
                                      max={r.free}
                                      value={qty[cellKey] ?? ''}
                                      placeholder="0"
                                      onChange={(e) => {
                                        setCell(cellKey, e.target.value);
                                      }}
                                      className="min-h-[44px] w-24 shrink-0 rounded-input border border-border-strong bg-surface px-2 text-right text-sm font-semibold tabular-nums text-ink-900 focus:border-brand-500 focus:shadow-focus focus:outline-none"
                                    />
                                  </div>
                                );
                              })}
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </section>
      </form>
    </Modal>
  );
};
