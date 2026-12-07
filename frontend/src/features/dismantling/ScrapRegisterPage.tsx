import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle, Filter, RefreshCw, Trash2 } from 'lucide-react';

import { PageHeader, RegisterLayout } from '@/components/erp';
import {
  Badge,
  Button,
  Callout,
  Card,
  EmptyState,
  ErrorState,
  Field,
  Input,
  LoadingState,
  Modal,
  type ErrorLike,
} from '@/components/ui';
import { ApiError, newIdempotencyKey } from '@/lib/api/client';
import { dismantlingApi } from './api';
import type { DisposableLot, DisposalStatusCode, ScrapRecord } from './types';

async function fetchDisposable(): Promise<DisposableLot[]> {
  // DEC-11: quarantined mercury stock; DEC-18: non-dismantleable non-good stock.
  const [quarantine, queue, marked] = await Promise.all([
    dismantlingApi.listHazardQuarantine(),
    dismantlingApi.getQueue(),
    dismantlingApi.listScrap({ disposal_status: 'MARKED', page_size: 100 }),
  ]);
  // Pieces already marked (awaiting disposal below) are not offered again.
  const markedQty = new Map<string, number>();
  for (const r of marked) {
    if (r.lot_id) markedQty.set(r.lot_id, (markedQty.get(r.lot_id) ?? 0) + r.qty_pieces);
  }
  const lots: DisposableLot[] = [
    ...quarantine.items.map((r) => ({ ...r, hazard: true })),
    ...queue.disposal_required_lots.map((r) => ({
      lot_id: r.lot_id,
      gs_no: r.gs_no ?? null,
      product_name: r.product_name ?? null,
      condition_class: r.condition_class,
      location_code: 'NON_FUNCTIONAL_STORE',
      qty: r.qty,
      hazard: false,
    })),
  ];
  return lots
    .map((l) => ({ ...l, qty: l.qty - (markedQty.get(l.lot_id) ?? 0) }))
    .filter((l) => l.qty > 0);
}

/** Keeps the screen's message (and fallback text) and adds the request id (CLAUDE.md h / j). */
function toErrorLike(err: unknown, fallback: string): ErrorLike {
  console.error(`[scrap] ${fallback}`, err);
  return {
    message: err instanceof Error ? err.message : fallback,
    requestId: err instanceof ApiError ? err.requestId : null,
  };
}

export function ScrapRegisterPage() {
  const [scrapRecords, setScrapRecords] = useState<ScrapRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ErrorLike | null>(null);

  // Filters
  const [statusFilter, setStatusFilter] = useState<DisposalStatusCode | 'ALL'>('ALL');
  const [hazardousOnly, setHazardousOnly] = useState(false);

  // Disposal Modal state
  const [selectedScrap, setSelectedScrap] = useState<ScrapRecord | null>(null);
  const [manifestRef, setManifestRef] = useState('');
  const [disposing, setDisposing] = useState(false);
  const [disposeError, setDisposeError] = useState<ErrorLike | null>(null);
  const [disposeSuccess, setDisposeSuccess] = useState<string | null>(null);

  // Stock awaiting disposal (P3-08: DEC-11 / DEC-18 lot-linked scrap)
  const [disposable, setDisposable] = useState<DisposableLot[]>([]);
  const [disposableError, setDisposableError] = useState<ErrorLike | null>(null);
  const [markQty, setMarkQty] = useState<Record<string, string>>({});
  const [marking, setMarking] = useState<string | null>(null);

  const loadDisposable = async () => {
    setDisposableError(null);
    try {
      setDisposable(await fetchDisposable());
    } catch (err: unknown) {
      setDisposableError(toErrorLike(err, 'Failed to load stock to dispose'));
    }
  };

  useEffect(() => {
    void (async () => {
      try {
        setDisposable(await fetchDisposable());
      } catch (err: unknown) {
        setDisposableError(toErrorLike(err, 'Failed to load stock to dispose'));
      }
    })();
  }, []);

  const handleMark = async (lot: DisposableLot) => {
    const qty = Number(markQty[lot.lot_id] ?? lot.qty);
    if (!Number.isInteger(qty) || qty < 1 || qty > lot.qty) {
      setDisposableError({
        message: `Enter 1 to ${String(lot.qty)} pieces for ${lot.gs_no ?? 'this lot'}.`,
      });
      return;
    }
    setMarking(lot.lot_id);
    setDisposableError(null);
    try {
      await dismantlingApi.markLotForDisposal(
        { lot_id: lot.lot_id, qty, remarks: lot.hazard ? 'Mercury hazard' : null },
        newIdempotencyKey(),
      );
      setDisposeSuccess(`${String(qty)} piece(s) marked for disposal.`);
      await Promise.all([loadDisposable(), loadScrap()]);
    } catch (err: unknown) {
      setDisposableError(toErrorLike(err, 'Failed to mark stock for disposal'));
    } finally {
      setMarking(null);
    }
  };

  const loadScrap = async () => {
    setLoading(true);
    setError(null);
    try {
      const records = await dismantlingApi.listScrap({
        disposal_status: statusFilter === 'ALL' ? undefined : statusFilter,
        page_size: 100,
      });
      setScrapRecords(records);
    } catch (err: unknown) {
      setError(toErrorLike(err, 'Failed to load scrap records'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void (async () => {
      try {
        const records = await dismantlingApi.listScrap({
          disposal_status: statusFilter === 'ALL' ? undefined : statusFilter,
          page_size: 100,
        });
        setScrapRecords(records);
        setLoading(false);
      } catch (err: unknown) {
        setError(toErrorLike(err, 'Failed to load scrap records'));
        setLoading(false);
      }
    })();
  }, [statusFilter]);

  const handleOpenDisposeModal = (scrap: ScrapRecord) => {
    setSelectedScrap(scrap);
    setManifestRef('');
    setDisposeError(null);
  };

  const handleDisposeSubmit = async () => {
    if (!selectedScrap) return;

    // DEC-11: Hazardous scrap requires manifest reference
    if (selectedScrap.hazardous && !manifestRef.trim()) {
      setDisposeError({ message: 'Manifest reference is mandatory for hazardous scrap disposal.' });
      return;
    }

    setDisposing(true);
    setDisposeError(null);

    const idemKey = newIdempotencyKey();

    try {
      await dismantlingApi.disposeScrap(
        selectedScrap.id,
        {
          manifest_ref: manifestRef.trim() || null,
        },
        idemKey,
      );
      setDisposeSuccess(`Scrap record disposed successfully!`);
      setSelectedScrap(null);
      await loadScrap();
    } catch (err: unknown) {
      setDisposeError(toErrorLike(err, 'Failed to dispose scrap record'));
    } finally {
      setDisposing(false);
    }
  };

  const filteredRecords = scrapRecords.filter((rec) => {
    if (hazardousOnly && !rec.hazardous) return false;
    return true;
  });

  return (
    <RegisterLayout
      header={
        <PageHeader
          title="Scrap & Safe Disposal Register"
          icon={<Trash2 size={20} />}
          subtitle="Track and authorize scrap disposal with manifest verification for hazardous waste."
          actions={
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                void loadScrap();
              }}
              disabled={loading}
              leftIcon={
                <RefreshCw
                  size={16}
                  aria-hidden="true"
                  className={loading ? 'animate-spin' : undefined}
                />
              }
            >
              Refresh
            </Button>
          }
        />
      }
      notice={
        error || disposeSuccess ? (
          <>
            {error && (
              <ErrorState
                error={error}
                onRetry={() => {
                  void loadScrap();
                }}
              />
            )}
            {disposeSuccess && (
              <Callout
                tone="success"
                role="status"
                icon={<CheckCircle size={18} aria-hidden="true" />}
                className="items-center"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="min-w-0 break-words">{disposeSuccess}</span>
                  <button
                    type="button"
                    aria-label="Dismiss message"
                    onClick={() => {
                      setDisposeSuccess(null);
                    }}
                    className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-control border-0 bg-transparent font-bold text-success-fg hover:bg-success-border/40"
                  >
                    &times;
                  </button>
                </div>
              </Callout>
            )}
          </>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-4">
        {/* Stock awaiting disposal (DEC-11 / DEC-18) */}
        <Card
          aria-labelledby="awaiting-disposal-heading"
          className="flex flex-col gap-3 p-4 sm:p-5"
        >
          <h2
            id="awaiting-disposal-heading"
            className="m-0 font-display text-h3 font-semibold text-ink-950"
          >
            Stock awaiting disposal
          </h2>
          <p className="m-0 text-xs text-foreground-muted">
            Mercury-hazard stock in quarantine and non-good stock that cannot be dismantled. Mark it
            as scrap, then dispose of it below with the manifest.
          </p>
          {disposableError && (
            <ErrorState
              error={disposableError}
              onRetry={() => {
                void loadDisposable();
              }}
            />
          )}
          {disposable.length === 0 ? (
            <p className="m-0 text-sm text-foreground-muted">No stock is waiting for disposal.</p>
          ) : (
            <ul
              className="m-0 grid list-none gap-3 p-0 sm:grid-cols-2"
              aria-label="Stock awaiting disposal"
            >
              {disposable.map((lot) => (
                <li
                  key={lot.lot_id}
                  data-testid={`disposable-${lot.lot_id}`}
                  className="flex min-w-0 flex-col gap-2 rounded-card border border-border bg-surface p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="break-all font-mono font-bold text-ink-900">
                      {lot.gs_no ?? '-'}
                    </span>
                    {lot.hazard ? (
                      <Badge variant="danger" className="font-bold">
                        <AlertTriangle size={12} aria-hidden="true" />
                        HAZARDOUS
                      </Badge>
                    ) : (
                      <Badge variant="warning">{lot.condition_class}</Badge>
                    )}
                  </div>
                  <div className="text-sm text-ink-700">{lot.product_name ?? '-'}</div>
                  <div className="text-xs text-foreground-muted">
                    {lot.location_code} - {String(lot.qty)} pcs
                  </div>
                  <div className="flex flex-wrap items-end gap-2">
                    <Field id={`mark-qty-${lot.lot_id}`} label="Pieces to scrap" className="w-28">
                      {(control) => (
                        <Input
                          {...control}
                          type="number"
                          inputMode="numeric"
                          min={1}
                          max={lot.qty}
                          value={markQty[lot.lot_id] ?? String(lot.qty)}
                          onChange={(e) => {
                            setMarkQty((prev) => ({ ...prev, [lot.lot_id]: e.target.value }));
                          }}
                        />
                      )}
                    </Field>
                    <Button
                      type="button"
                      variant="primary"
                      disabled={marking !== null}
                      onClick={() => {
                        void handleMark(lot);
                      }}
                    >
                      {marking === lot.lot_id ? 'Marking...' : 'Mark for disposal'}
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        {/* Filters Bar */}
        <Card className="flex flex-wrap items-center justify-between gap-3 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <Filter size={16} aria-hidden="true" className="text-foreground-muted" />
            <span className="text-xs font-semibold uppercase tracking-wide text-ink-700">
              Status:
            </span>
            {(['ALL', 'MARKED', 'DISPOSED'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => {
                  setStatusFilter(st);
                }}
                aria-pressed={statusFilter === st}
                // Rule h: 44 px touch target (P3-04 E2E finding).
                className={`min-h-[44px] rounded-control border-0 px-3 py-1 text-xs font-medium transition-colors ${
                  statusFilter === st
                    ? 'bg-brand-600 text-primary-foreground'
                    : 'bg-neutral-soft text-ink-700 hover:bg-sunken'
                }`}
              >
                {st === 'ALL' ? 'All Records' : st}
              </button>
            ))}
          </div>

          <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 text-xs font-semibold text-ink-700">
            <input
              type="checkbox"
              checked={hazardousOnly}
              onChange={(e) => {
                setHazardousOnly(e.target.checked);
              }}
              className="h-4 w-4 accent-danger"
            />
            <span>Hazardous Waste Only</span>
          </label>
        </Card>

        {/* Table */}
        {loading && filteredRecords.length === 0 ? (
          <LoadingState label="Loading scrap register..." />
        ) : filteredRecords.length === 0 ? (
          <EmptyState title="No scrap records found matching the current filters." />
        ) : (
          <div
            className="overflow-x-auto rounded-card border border-border bg-surface shadow-elev-sm"
            tabIndex={0}
            role="region"
            aria-label="Scrap records"
          >
            <table className="w-full text-left text-sm">
              <thead className="border-b border-border bg-raised text-xs font-semibold uppercase tracking-wider text-ink-700">
                <tr>
                  <th className="p-3">Batch / Source</th>
                  <th className="p-3 text-right">Pieces</th>
                  <th className="p-3 text-right">Weight (kg)</th>
                  <th className="p-3">Hazardous Status</th>
                  <th className="p-3">Remarks</th>
                  <th className="p-3">Disposal Status</th>
                  <th className="p-3">Manifest Ref</th>
                  <th className="p-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border text-ink-700">
                {filteredRecords.map((scrap) => (
                  <tr key={scrap.id} className="hover:bg-raised">
                    <td className="p-3">
                      <div className="font-mono font-bold text-ink-900">
                        {scrap.batch_no ?? 'Direct Scrap'}
                      </div>
                      <div className="text-xs text-foreground-muted">
                        {new Date(scrap.created_at).toLocaleDateString()}
                      </div>
                    </td>
                    <td className="p-3 text-right font-mono font-bold tabular-nums text-ink-900">
                      {scrap.qty_pieces}
                    </td>
                    <td className="p-3 text-right font-mono tabular-nums text-ink-700">
                      {scrap.weight_kg !== null && scrap.weight_kg !== undefined
                        ? scrap.weight_kg.toFixed(3)
                        : '—'}
                    </td>
                    <td className="p-3">
                      {scrap.hazardous ? (
                        <Badge variant="danger" className="font-bold">
                          <AlertTriangle size={12} aria-hidden="true" />
                          HAZARDOUS
                        </Badge>
                      ) : (
                        <Badge variant="neutral">Standard</Badge>
                      )}
                    </td>
                    <td className="max-w-xs truncate p-3 text-xs text-foreground-muted">
                      {scrap.remarks ?? '—'}
                    </td>
                    <td className="p-3">
                      <Badge variant={scrap.disposal_status === 'DISPOSED' ? 'success' : 'warning'}>
                        {scrap.disposal_status}
                      </Badge>
                    </td>
                    <td className="p-3 font-mono text-xs text-ink-700">
                      {scrap.manifest_ref ?? '—'}
                    </td>
                    <td className="p-3 text-right">
                      {scrap.disposal_status === 'MARKED' ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="primary"
                          onClick={() => {
                            handleOpenDisposeModal(scrap);
                          }}
                          leftIcon={<Trash2 size={14} aria-hidden="true" />}
                        >
                          Dispose
                        </Button>
                      ) : (
                        <div className="text-xs text-foreground-muted">
                          Disposed by {scrap.disposed_by_name ?? 'SPM'}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Disposal Modal */}
      <Modal
        isOpen={selectedScrap !== null}
        onClose={() => {
          setSelectedScrap(null);
        }}
        title="Authorize Scrap Disposal"
      >
        {selectedScrap && (
          <div className="flex flex-col gap-4">
            {disposeError && (
              <Callout tone="danger" role="alert" className="text-xs">
                {disposeError.message}
                {disposeError.requestId ? ` (Request ID: ${disposeError.requestId})` : ''}
              </Callout>
            )}

            <div className="flex flex-col gap-1.5 rounded-control border border-border bg-raised p-3 text-xs">
              <div className="flex justify-between gap-2">
                <span className="text-foreground-muted">Source Batch:</span>
                <span className="font-mono font-bold text-ink-800">
                  {selectedScrap.batch_no ?? 'Direct Scrap'}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-foreground-muted">Pieces / Weight:</span>
                <span className="font-mono font-bold tabular-nums text-ink-800">
                  {String(selectedScrap.qty_pieces)} pcs{' '}
                  {selectedScrap.weight_kg ? `(${selectedScrap.weight_kg.toFixed(3)} kg)` : ''}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-foreground-muted">Waste Class:</span>
                <span
                  className={`font-bold ${
                    selectedScrap.hazardous ? 'text-danger-fg' : 'text-ink-800'
                  }`}
                >
                  {selectedScrap.hazardous ? 'Hazardous Waste' : 'General Scrap'}
                </span>
              </div>
            </div>

            {selectedScrap.hazardous && (
              <Callout tone="warning" title="Compliance Requirement" className="text-xs">
                Disposing hazardous waste requires a verified manifest reference number from the
                licensed recycler / waste management provider.
              </Callout>
            )}

            <Field
              id="scrap-manifest-ref"
              label={`Manifest Reference Number ${selectedScrap.hazardous ? '*' : '(Optional)'}`}
              hint={
                selectedScrap.hazardous
                  ? 'Mandatory for hazardous scrap compliance.'
                  : 'Optional external tracking reference.'
              }
            >
              {(control) => (
                <Input
                  {...control}
                  value={manifestRef}
                  onChange={(e) => {
                    setManifestRef(e.target.value);
                  }}
                  placeholder="e.g. HAZ-MAN-2026-9042"
                  required={selectedScrap.hazardous}
                />
              )}
            </Field>

            <div className="flex flex-wrap justify-end gap-3 pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setSelectedScrap(null);
                }}
                disabled={disposing}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="primary"
                onClick={() => {
                  void handleDisposeSubmit();
                }}
                disabled={disposing || (selectedScrap.hazardous && !manifestRef.trim())}
                leftIcon={
                  disposing ? (
                    <RefreshCw size={16} aria-hidden="true" className="animate-spin" />
                  ) : (
                    <Trash2 size={16} aria-hidden="true" />
                  )
                }
              >
                {disposing ? 'Disposing...' : 'Confirm Disposal'}
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </RegisterLayout>
  );
}
