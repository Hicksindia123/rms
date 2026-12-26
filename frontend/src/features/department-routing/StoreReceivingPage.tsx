/**
 * Phase P8 (DEC-68): "Receive from Departments" for the Intermediate Store users. One card per goods
 * slip (party-wise) with the store's Department Issue Notes still at a department, per department:
 * sent / received / pending qty. "Receive" opens the receipt (outcome + condition after work per
 * line, partial receipts allowed); the pieces go back to the store's location, or where the
 * outcome sends them. A store user sees only its own stores; `gsId` narrows the page to one GS.
 *
 * DEC-100: when the Technician's count does not match a note, the store sees the difference and
 * either corrects the note (pieces not received come back to the store to route again; extra
 * pieces go on a new note) or says the counts stand (with a note); the Technician then recounts.
 */
import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  PackageOpen,
  Printer,
  RefreshCw,
  X,
} from 'lucide-react';

import {
  Button,
  Callout,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  IconButton,
  LoadingState,
  Textarea,
} from '@/components/ui';
import { PageHeader, QueueLayout } from '@/components/erp';
import { newIdempotencyKey, toApiError, type ApiError } from '@/lib/api/client';
import { formatDateTime } from '@/features/goods-slips/format';
import { StatusChip } from '@/features/goods-slips/display';

import { departmentRoutingApi } from './api';
import { DepartmentReceiveModal } from './DepartmentReceiveModal';
import { StoreProgressChip } from './storeRoutingDisplay';
import type { DepartmentRoutingOut, StoreReceivingDin, StoreReceivingGs } from './types';

interface Props {
  /** Only this goods slip (the My Work item of the step). */
  gsId?: string;
  onShowAll: () => void;
  onOpenGs: (gsId: string) => void;
  onOpenPrint: (routingId: string) => void;
}

export const StoreReceivingPage: React.FC<Props> = ({ gsId, onShowAll, onOpenGs, onOpenPrint }) => {
  const [rows, setRows] = useState<StoreReceivingGs[] | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  const [opening, setOpening] = useState<string | null>(null);
  const [openError, setOpenError] = useState<ApiError | null>(null);
  const [active, setActive] = useState<DepartmentRoutingOut | null>(null);
  const [done, setDone] = useState<string | null>(null);
  // DEC-92: confirming a department's completion report (= the store's receipt).
  const [confirming, setConfirming] = useState<StoreReceivingDin | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmError, setConfirmError] = useState<ApiError | null>(null);
  const confirmKey = React.useRef<string>(newIdempotencyKey());
  // DEC-100: resolving a count difference.
  const [resolving, setResolving] = useState<{
    din: StoreReceivingDin;
    mode: 'CORRECT' | 'COUNTS_STAND';
  } | null>(null);
  const [resolveNote, setResolveNote] = useState('');
  const [resolveBusy, setResolveBusy] = useState(false);
  const [resolveError, setResolveError] = useState<ApiError | null>(null);
  const resolveKey = React.useRef<string>(newIdempotencyKey());

  const resolveDispute = async () => {
    if (!resolving) return;
    setResolveBusy(true);
    setResolveError(null);
    try {
      await departmentRoutingApi.resolveCountDispute(
        resolving.din.id,
        { resolution: resolving.mode, note: resolveNote.trim() || null },
        resolveKey.current,
      );
      resolveKey.current = newIdempotencyKey();
      setDone(
        resolving.mode === 'CORRECT'
          ? `${resolving.din.routing_no} corrected. The department counts the pieces again.`
          : `${resolving.din.routing_no}: the counts stand. The department counts the pieces again.`,
      );
      setResolving(null);
      load();
    } catch (err) {
      setResolveError(toApiError(err));
    } finally {
      setResolveBusy(false);
    }
  };

  const confirmReport = async () => {
    if (!confirming) return;
    setConfirmBusy(true);
    setConfirmError(null);
    try {
      await departmentRoutingApi.confirmStoreReport(confirming.id, null, confirmKey.current);
      confirmKey.current = newIdempotencyKey();
      setDone(
        `Receipt recorded for ${confirming.routing_no} (${confirming.department_label}) from the department's report.`,
      );
      setConfirming(null);
      load();
    } catch (err) {
      setConfirmError(toApiError(err));
    } finally {
      setConfirmBusy(false);
    }
  };

  // State changes only in the request callbacks (the triggers set `loading`).
  useEffect(() => {
    let alive = true;
    departmentRoutingApi
      .getStoreReceiving(gsId)
      .then((data) => {
        if (alive) {
          setRows(data);
          setError(null);
        }
      })
      .catch((err: unknown) => {
        if (alive) setError(toApiError(err));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [gsId, reloadKey]);

  const load = () => {
    setLoading(true);
    setReloadKey((k) => k + 1);
  };

  const openReceive = (din: StoreReceivingDin) => {
    setOpening(din.id);
    setOpenError(null);
    setDone(null);
    departmentRoutingApi
      .getRouting(din.id)
      .then(setActive)
      .catch((err: unknown) => {
        setOpenError(toApiError(err));
      })
      .finally(() => {
        setOpening(null);
      });
  };

  return (
    <QueueLayout
      testId="store-receiving"
      header={
        <PageHeader
          title="Receive from Departments"
          icon={<PackageOpen size={20} />}
          subtitle="Goods your Intermediate Store sent to departments. Record what came back, the outcome and the condition; partial receipts are allowed."
          actions={
            <Button
              type="button"
              variant="outline"
              onClick={load}
              leftIcon={<RefreshCw size={16} aria-hidden="true" />}
            >
              Refresh
            </Button>
          }
        />
      }
      toolbar={
        gsId ? (
          <Button type="button" variant="outline" onClick={onShowAll}>
            Show all goods slips
          </Button>
        ) : undefined
      }
      notice={
        done || openError ? (
          <>
            {done ? (
              <Callout
                tone="success"
                role="status"
                actions={
                  <IconButton
                    type="button"
                    aria-label="Dismiss"
                    icon={<X className="h-4 w-4" aria-hidden="true" />}
                    onClick={() => {
                      setDone(null);
                    }}
                  />
                }
              >
                <span className="break-words font-medium">{done}</span>
              </Callout>
            ) : null}
            {openError ? (
              <ErrorState error={openError} title="Could not open the Department Issue Note" />
            ) : null}
          </>
        ) : undefined
      }
    >
      {loading ? (
        <LoadingState label="Loading goods at departments…" />
      ) : error ? (
        <ErrorState error={error} onRetry={load} title="Could not load the receiving queue" />
      ) : !rows || rows.length === 0 ? (
        <EmptyState
          title="Nothing at the departments"
          hint="Goods slips appear here when your store has routed goods to a department."
        />
      ) : (
        <ul className="m-0 list-none space-y-3 p-0" aria-label="Goods slips">
          {rows.map((r) => (
            <li
              key={r.gs_id}
              className="space-y-3 rounded-card border border-border bg-surface p-4 shadow-elev-sm"
            >
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      onOpenGs(r.gs_id);
                    }}
                    className="min-h-[44px] rounded-control font-mono font-semibold text-brand-700 hover:underline focus-visible:shadow-focus focus-visible:outline-none"
                  >
                    {r.gs_no}
                  </button>
                  <StatusChip status={r.status} />
                </div>
                <div className="break-words text-sm text-ink-700">
                  {r.party_name ?? '—'}
                  {r.station_name ? ` · ${r.station_name}` : ''}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {r.stores.map((p) => (
                    <StoreProgressChip key={p.store_id} p={p} />
                  ))}
                </div>
              </div>
              <ul className="m-0 list-none space-y-2 p-0" aria-label={`Issue notes of ${r.gs_no}`}>
                {r.dins.map((d) => (
                  <li
                    key={d.id}
                    className="flex flex-col gap-3 rounded-control bg-raised p-3 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2 text-sm">
                        <Building2 className="h-4 w-4 text-foreground-muted" aria-hidden="true" />
                        <span className="font-semibold text-ink-900">{d.department_label}</span>
                        <span className="font-mono text-xs text-foreground-muted">
                          {d.routing_no}
                        </span>
                        <span className="text-xs text-foreground-muted">{d.store_code}</span>
                      </div>
                      <div className="text-xs tabular-nums text-ink-700">
                        Sent {d.qty_sent} · Received {d.qty_received} ·{' '}
                        <span className="font-semibold text-warning-fg">
                          Pending {d.qty_pending}
                        </span>
                      </div>
                      <div className="text-xs text-foreground-muted">
                        Issued {formatDateTime(d.dispatched_at)}
                        {d.dispatched_by_name ? ` by ${d.dispatched_by_name}` : ''}
                      </div>
                      {d.handshake_role_code ? (
                        // DEC-92: the department acknowledges and reports; the store confirms.
                        <div className="text-xs text-ink-700" data-testid="din-handshake">
                          {d.open_count_dispute ? (
                            <span className="block" data-testid="din-count-dispute">
                              <span className="inline-flex items-center gap-1 font-semibold text-danger">
                                <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                                Count does not match
                              </span>
                              {d.open_count_dispute.reported_by_name
                                ? ` (${d.open_count_dispute.reported_by_name})`
                                : ''}
                              :{' '}
                              {d.open_count_dispute.lines
                                .map(
                                  (l) =>
                                    `#${String(l.line_no)} ${l.item_name}${
                                      l.source_bucket_label ? ` · ${l.source_bucket_label}` : ''
                                    }: sent ${String(l.sent_qty)}, counted ${String(l.counted_qty)}`,
                                )
                                .join(' · ')}
                            </span>
                          ) : d.open_report ? (
                            <>
                              <span className="font-semibold text-success-fg">Report ready</span>
                              {d.open_report.reported_by_name
                                ? ` by ${d.open_report.reported_by_name}`
                                : ''}
                              :{' '}
                              {d.open_report.lines
                                .map(
                                  (l) =>
                                    `${l.item_name} – ${l.outcome_label} ${String(l.quantity)}`,
                                )
                                .join(' · ')}
                            </>
                          ) : d.dept_acknowledged_at ? (
                            `At the department (acknowledged by ${d.dept_acknowledged_by_name ?? '—'}); waiting for its report`
                          ) : (
                            'Waiting for the department to acknowledge the goods'
                          )}
                        </div>
                      ) : null}
                    </div>
                    <div className="flex gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        className="flex-1 sm:flex-none"
                        leftIcon={<Printer className="h-4 w-4" aria-hidden="true" />}
                        onClick={() => {
                          onOpenPrint(d.id);
                        }}
                      >
                        DIN
                      </Button>
                      {d.is_mine && d.open_count_dispute ? (
                        <>
                          <Button
                            type="button"
                            variant="primary"
                            className="flex-1 sm:flex-none"
                            onClick={() => {
                              setResolveError(null);
                              setResolveNote('');
                              setResolving({ din: d, mode: 'CORRECT' });
                            }}
                          >
                            Correct the note
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            className="flex-1 sm:flex-none"
                            onClick={() => {
                              setResolveError(null);
                              setResolveNote('');
                              setResolving({ din: d, mode: 'COUNTS_STAND' });
                            }}
                          >
                            Counts stand
                          </Button>
                        </>
                      ) : null}
                      {d.is_mine && d.handshake_role_code && d.open_report ? (
                        <Button
                          type="button"
                          variant="primary"
                          className="flex-1 sm:flex-none"
                          leftIcon={<CheckCircle2 className="h-4 w-4" aria-hidden="true" />}
                          onClick={() => {
                            setConfirmError(null);
                            setConfirming(d);
                          }}
                        >
                          Confirm receipt
                        </Button>
                      ) : null}
                      {d.is_mine && !d.handshake_role_code ? (
                        <Button
                          type="button"
                          variant="primary"
                          className="flex-1 sm:flex-none"
                          disabled={opening !== null}
                          leftIcon={<CheckCircle2 className="h-4 w-4" aria-hidden="true" />}
                          onClick={() => {
                            openReceive(d);
                          }}
                        >
                          {opening === d.id ? 'Opening…' : 'Receive'}
                        </Button>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}

      <ConfirmDialog
        isOpen={confirming !== null}
        onClose={() => {
          setConfirming(null);
        }}
        onConfirm={confirmReport}
        isLoading={confirmBusy}
        title={`Confirm receipt of ${confirming?.routing_no ?? ''}?`}
        confirmLabel="Confirm receipt"
        description={
          confirming?.open_report ? (
            <span>
              {confirming.department_label} reports:{' '}
              {confirming.open_report.lines
                .map((l) => `${l.item_name} – ${l.outcome_label} ${String(l.quantity)}`)
                .join(' · ')}
              . The pieces are booked exactly as reported.
            </span>
          ) : undefined
        }
      >
        {confirmError ? <ErrorState error={confirmError} title="Nothing was booked" /> : null}
      </ConfirmDialog>

      <ConfirmDialog
        isOpen={resolving !== null}
        onClose={() => {
          setResolving(null);
        }}
        onConfirm={resolveDispute}
        isLoading={resolveBusy}
        confirmDisabled={resolving?.mode === 'COUNTS_STAND' && resolveNote.trim().length < 3}
        title={
          resolving?.mode === 'CORRECT'
            ? `Correct ${resolving.din.routing_no}?`
            : `Counts stand for ${resolving?.din.routing_no ?? ''}?`
        }
        confirmLabel={resolving?.mode === 'CORRECT' ? 'Correct the note' : 'Counts stand'}
        description={
          resolving ? (
            <span className="block space-y-1">
              {resolving.din.open_count_dispute?.lines.map((l) => (
                <span key={l.routing_line_id} className="block">
                  #{l.line_no} {l.item_name}
                  {l.source_bucket_label ? ` · ${l.source_bucket_label}` : ''}: sent {l.sent_qty},
                  counted {l.counted_qty}
                  {resolving.mode === 'CORRECT' && l.counted_qty < l.sent_qty
                    ? ` → ${String(l.sent_qty - l.counted_qty)} back to the store (route again)`
                    : ''}
                  {resolving.mode === 'CORRECT' && l.counted_qty > l.sent_qty
                    ? ` → ${String(l.counted_qty - l.sent_qty)} issued on a new note`
                    : ''}
                </span>
              ))}
              <span className="block">
                {resolving.mode === 'CORRECT'
                  ? 'The note is corrected to what the department counted.'
                  : 'You sent what the note says; the department counts again.'}
              </span>
            </span>
          ) : undefined
        }
      >
        <label className="form-label" htmlFor="count-dispute-note">
          {resolving?.mode === 'COUNTS_STAND' ? 'Note to the department' : 'Note (optional)'}
        </label>
        <Textarea
          id="count-dispute-note"
          rows={2}
          maxLength={500}
          value={resolveNote}
          onChange={(e) => {
            setResolveNote(e.target.value);
          }}
        />
        {resolveError ? <ErrorState error={resolveError} title="Not resolved" /> : null}
      </ConfirmDialog>

      {active ? (
        <DepartmentReceiveModal
          routing={active}
          storeMode
          onClose={() => {
            setActive(null);
          }}
          onSuccess={() => {
            setDone(`Receipt recorded for ${active.routing_no} (${active.department_label}).`);
            setActive(null);
            load();
          }}
        />
      ) : null}
    </QueueLayout>
  );
};
