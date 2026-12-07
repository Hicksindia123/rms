import { useEffect, useState } from 'react';
import { Boxes, CheckCircle, Layers, Plus, RefreshCw, Wrench } from 'lucide-react';

import { PageHeader, QueueLayout, SectionHeading } from '@/components/erp';
import {
  Badge,
  Button,
  Callout,
  Card,
  CardHeader,
  CardSection,
  EmptyState,
  ErrorState,
  Field,
  LoadingState,
  Progress,
  Select,
  type ErrorLike,
} from '@/components/ui';
import { ApiError } from '@/lib/api/client';
import { dismantlingApi } from './api';
import type { DismantleBatchSummary, DismantleQueueItem, StorageMethodCode } from './types';

/** Keeps the screen's message (and fallback text) and adds the request id for the ErrorState. */
function toErrorLike(err: unknown, fallback: string): ErrorLike {
  console.error(`[dismantling] ${fallback}`, err);
  return {
    message: err instanceof Error ? err.message : fallback,
    requestId: err instanceof ApiError ? err.requestId : null,
  };
}

interface DismantlingQueuePageProps {
  onRecover: (batchId: string) => void;
}

export function DismantlingQueuePage({ onRecover }: DismantlingQueuePageProps) {
  const [activeTab, setActiveTab] = useState<'queue' | 'batches'>('queue');
  const [dismantleableLots, setDismantleableLots] = useState<DismantleQueueItem[]>([]);
  const [disposalLots, setDisposalLots] = useState<DismantleQueueItem[]>([]);
  const [batches, setBatches] = useState<DismantleBatchSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ErrorLike | null>(null);

  // Batch creation state
  const [selectedLots, setSelectedLots] = useState<Record<string, number>>({});
  const [storageMethod, setStorageMethod] = useState<StorageMethodCode>('PARTITIONED_CONTAINER');
  const [creatingBatch, setCreatingBatch] = useState(false);
  const [createSuccess, setCreateSuccess] = useState<string | null>(null);

  const loadData = async () => {
    setLoading(true);
    setError(null);
    try {
      const [queueRes, batchesRes] = await Promise.all([
        dismantlingApi.getQueue(),
        dismantlingApi.listBatches({ page_size: 50 }),
      ]);
      setDismantleableLots(queueRes.dismantleable_lots);
      setDisposalLots(queueRes.disposal_required_lots);
      setBatches(batchesRes);
    } catch (err: unknown) {
      setError(toErrorLike(err, 'Failed to load dismantling data'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void (async () => {
      try {
        const [queueRes, batchesRes] = await Promise.all([
          dismantlingApi.getQueue(),
          dismantlingApi.listBatches({ page_size: 50 }),
        ]);
        setDismantleableLots(queueRes.dismantleable_lots);
        setDisposalLots(queueRes.disposal_required_lots);
        setBatches(batchesRes);
        setLoading(false);
      } catch (err: unknown) {
        setError(toErrorLike(err, 'Failed to load dismantling data'));
        setLoading(false);
      }
    })();
  }, []);

  const toggleLotSelection = (lot: DismantleQueueItem) => {
    setSelectedLots((prev) => {
      if (prev[lot.lot_id] !== undefined) {
        return Object.fromEntries(Object.entries(prev).filter(([k]) => k !== lot.lot_id));
      }
      return { ...prev, [lot.lot_id]: lot.qty };
    });
  };

  const updateLotQty = (lotId: string, maxQty: number, val: number) => {
    const clamped = Math.max(1, Math.min(maxQty, Math.floor(val) || 1));
    setSelectedLots((prev) => ({
      ...prev,
      [lotId]: clamped,
    }));
  };

  const handleCreateBatch = async () => {
    const lotEntries = Object.entries(selectedLots);
    if (lotEntries.length === 0) return;

    setCreatingBatch(true);
    setError(null);
    setCreateSuccess(null);

    const inputs = lotEntries.map(([lot_id, qty]) => ({ lot_id, qty }));
    const idemKey = `dismantle-batch-${String(Date.now())}-${Math.random().toString(36).slice(2, 8)}`;

    try {
      const created = await dismantlingApi.createBatch(
        {
          inputs,
          storage_method_code: storageMethod,
        },
        idemKey,
      );
      setCreateSuccess(
        `Batch ${created.batch_no} created successfully with ${String(created.total_input_qty)} units!`,
      );
      setSelectedLots({});
      await loadData();
    } catch (err: unknown) {
      setError(toErrorLike(err, 'Failed to create dismantling batch'));
    } finally {
      setCreatingBatch(false);
    }
  };

  const totalSelectedUnits = Object.values(selectedLots).reduce((sum, q) => sum + q, 0);

  if (loading && dismantleableLots.length === 0 && batches.length === 0) {
    return <LoadingState label="Loading dismantling queue..." />;
  }

  return (
    <QueueLayout
      header={
        <PageHeader
          title="Stage-4: Dismantling & Parts Recovery"
          icon={<Wrench size={20} />}
          subtitle="Dismantle non-good DMT units into TIP, BODY, WIRE, PCB."
          actions={
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                void loadData();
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
    >
      {/* Tabs: kept as buttons (the dismantling spec clicks them by role "button"). */}
      <div className="flex gap-4 overflow-x-auto border-b border-border">
        <button
          type="button"
          onClick={() => {
            setActiveTab('queue');
          }}
          className={`inline-flex min-h-[44px] items-center gap-2 border-0 border-b-2 border-solid bg-transparent px-1 pb-2 text-sm font-semibold transition-colors ${
            activeTab === 'queue'
              ? 'border-brand-600 text-brand-700'
              : 'border-transparent text-foreground-muted hover:text-ink-700'
          }`}
        >
          <Boxes size={16} aria-hidden="true" />
          Dismantling Queue ({dismantleableLots.length})
        </button>
        <button
          type="button"
          onClick={() => {
            setActiveTab('batches');
          }}
          className={`inline-flex min-h-[44px] items-center gap-2 border-0 border-b-2 border-solid bg-transparent px-1 pb-2 text-sm font-semibold transition-colors ${
            activeTab === 'batches'
              ? 'border-brand-600 text-brand-700'
              : 'border-transparent text-foreground-muted hover:text-ink-700'
          }`}
        >
          <Layers size={16} aria-hidden="true" />
          Dismantling Batches ({batches.length})
        </button>
      </div>

      {error && (
        <ErrorState
          error={error}
          onRetry={() => {
            void loadData();
          }}
        />
      )}

      {createSuccess && (
        <Callout
          tone="success"
          role="status"
          icon={<CheckCircle size={18} aria-hidden="true" />}
          className="items-center"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="min-w-0 break-words">{createSuccess}</span>
            <button
              type="button"
              onClick={() => {
                setCreateSuccess(null);
              }}
              className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-control border-0 bg-transparent font-bold text-success-fg hover:bg-success-border/40"
            >
              &times;
            </button>
          </div>
        </Callout>
      )}

      {/* TAB 1: Queue */}
      {activeTab === 'queue' && (
        <div className="flex flex-col gap-6">
          {/* Disposal Route Required Banner (DEC-18) */}
          {disposalLots.length > 0 && (
            <Callout tone="warning">
              <h3 className="m-0 text-sm font-semibold">Disposal route required</h3>
              <p className="m-0 mt-1 text-xs">
                The following {disposalLots.length} lot(s) are non-good units from categories that
                do NOT support dismantling (e.g. Prismatic, Enclosed Oval). They are excluded from
                the dismantling queue and must follow separate hazardous/quarantine scrap disposal.
              </p>
              <div
                className="mt-3 overflow-x-auto rounded-control border border-warning-border bg-surface"
                tabIndex={0}
                role="region"
                aria-label="Lots that need a disposal route"
              >
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-warning-border bg-warning-soft font-semibold text-warning-fg">
                    <tr>
                      <th className="p-2">Product</th>
                      <th className="p-2">Category</th>
                      <th className="p-2">Condition</th>
                      <th className="p-2 text-right">Available Qty</th>
                      <th className="p-2">GS No</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-warning-border text-ink-700">
                    {disposalLots.map((lot) => (
                      <tr key={lot.lot_id} className="hover:bg-warning-soft/50">
                        <td className="p-2 font-medium text-ink-900">
                          {lot.product_name ?? 'Unknown'}
                        </td>
                        <td className="p-2">
                          <Badge variant="warning">{lot.category_code ?? 'NON-DMT'}</Badge>
                        </td>
                        <td className="p-2">{lot.condition_class}</td>
                        <td className="p-2 text-right font-mono font-bold tabular-nums text-warning-fg">
                          {lot.qty}
                        </td>
                        <td className="p-2 font-mono text-foreground-muted">{lot.gs_no ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Callout>
          )}

          {/* Dismantleable Lots Section */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
            {/* Table of Available Lots */}
            <div className="flex min-w-0 flex-col gap-4 lg:col-span-2">
              <SectionHeading
                title="Non-Good DMT Units (In Non-Functional Store)"
                extra={
                  <span className="text-xs text-foreground-muted">
                    {dismantleableLots.length} lot(s) available
                  </span>
                }
              />

              {dismantleableLots.length === 0 ? (
                <EmptyState title="No DMT non-good units currently waiting in Non-Functional Store." />
              ) : (
                <div
                  className="overflow-x-auto rounded-card border border-border bg-surface shadow-elev-sm"
                  tabIndex={0}
                  role="region"
                  aria-label="Non-good DMT units"
                >
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-border bg-raised text-xs font-semibold uppercase tracking-wider text-ink-700">
                      <tr>
                        <th className="w-10 p-3 text-center">Select</th>
                        <th className="p-3">Product</th>
                        <th className="p-3">Condition</th>
                        <th className="p-3 text-right">Available</th>
                        <th className="w-28 p-3 text-right">Batch Qty</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border text-ink-700">
                      {dismantleableLots.map((lot) => {
                        const isSelected = selectedLots[lot.lot_id] !== undefined;
                        const qtyVal = selectedLots[lot.lot_id] ?? lot.qty;

                        return (
                          <tr
                            key={lot.lot_id}
                            className={`transition-colors ${
                              isSelected ? 'bg-brand-50/60' : 'hover:bg-raised'
                            }`}
                          >
                            <td className="p-3 text-center">
                              {/* Rule h: labelled checkbox with a 44 px touch target (P3-08). */}
                              <label className="inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center">
                                <input
                                  type="checkbox"
                                  aria-label={`Select ${lot.gs_no ?? 'lot'} ${lot.product_name ?? ''}`.trim()}
                                  checked={isSelected}
                                  onChange={() => {
                                    toggleLotSelection(lot);
                                  }}
                                  className="h-4 w-4 cursor-pointer accent-brand-600"
                                />
                              </label>
                            </td>
                            <td className="p-3">
                              <div className="font-medium text-ink-900">
                                {lot.product_name ?? 'DMT Model'}
                              </div>
                              <div className="font-mono text-xs text-foreground-muted">
                                Lot: {lot.lot_id.slice(0, 8)} | GS: {lot.gs_no ?? '—'}
                              </div>
                            </td>
                            <td className="p-3">
                              <Badge variant="danger">{lot.condition_class}</Badge>
                            </td>
                            <td className="p-3 text-right font-mono font-bold tabular-nums text-ink-900">
                              {lot.qty}
                            </td>
                            <td className="p-3 text-right">
                              {isSelected ? (
                                <input
                                  type="number"
                                  min={1}
                                  max={lot.qty}
                                  value={qtyVal}
                                  onChange={(e) => {
                                    updateLotQty(lot.lot_id, lot.qty, parseInt(e.target.value, 10));
                                  }}
                                  className="min-h-[44px] w-20 rounded-input border border-border-strong bg-surface px-2 py-1 text-right font-mono text-sm font-bold text-ink-900 focus:shadow-focus focus:outline-none"
                                />
                              ) : (
                                <span className="text-xs text-foreground-muted">—</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Batch Creation Sidebar */}
            <div className="min-w-0">
              <Card>
                <CardHeader
                  level={3}
                  icon={<Plus size={16} aria-hidden="true" />}
                  title="Create Dismantling Batch"
                />
                <CardSection className="flex flex-col gap-3">
                  <Field
                    label="Storage Method"
                    hint={
                      storageMethod === 'PARTITIONED_CONTAINER'
                        ? 'Parts will be stored in designated compartments of a partitioned bin.'
                        : 'Parts will be stored in individual dedicated bins for TIP, BODY, WIRE, PCB.'
                    }
                  >
                    {(control) => (
                      <Select
                        {...control}
                        value={storageMethod}
                        onChange={(e) => {
                          setStorageMethod(e.target.value as StorageMethodCode);
                        }}
                        options={[
                          {
                            value: 'PARTITIONED_CONTAINER',
                            label: 'Partitioned Container (Multi-Bin)',
                          },
                          {
                            value: 'DEDICATED_CONTAINERS',
                            label: 'Dedicated Containers (Per Part Type)',
                          },
                        ]}
                      />
                    )}
                  </Field>

                  <div className="flex flex-col gap-1 rounded-control border border-border bg-raised p-3 text-xs">
                    <div className="flex justify-between">
                      <span className="text-foreground-muted">Selected Lots:</span>
                      <span className="font-semibold tabular-nums text-ink-800">
                        {Object.keys(selectedLots).length}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-foreground-muted">Total Units to Dismantle:</span>
                      <span className="font-mono text-sm font-bold tabular-nums text-brand-700">
                        {totalSelectedUnits}
                      </span>
                    </div>
                  </div>

                  <Button
                    type="button"
                    variant="primary"
                    disabled={totalSelectedUnits === 0 || creatingBatch}
                    onClick={() => {
                      void handleCreateBatch();
                    }}
                    className="w-full"
                    leftIcon={
                      creatingBatch ? (
                        <RefreshCw size={16} aria-hidden="true" className="animate-spin" />
                      ) : (
                        <Boxes size={16} aria-hidden="true" />
                      )
                    }
                  >
                    {creatingBatch ? 'Creating Batch...' : 'Allot Dismantle Batch'}
                  </Button>
                </CardSection>
              </Card>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: Batches */}
      {activeTab === 'batches' && (
        <div className="flex flex-col gap-4">
          <SectionHeading
            title="Dismantling Batches Register"
            extra={
              <span className="text-xs text-foreground-muted">{batches.length} batch(es)</span>
            }
          />

          {batches.length === 0 ? (
            <EmptyState title="No dismantling batches found. Create one from the queue." />
          ) : (
            <div
              className="overflow-x-auto rounded-card border border-border bg-surface shadow-elev-sm"
              tabIndex={0}
              role="region"
              aria-label="Dismantling batches"
            >
              <table className="w-full text-left text-sm">
                <thead className="border-b border-border bg-raised text-xs font-semibold uppercase tracking-wider text-ink-700">
                  <tr>
                    <th className="p-3">Batch No</th>
                    <th className="p-3">Technician</th>
                    <th className="p-3">Storage Method</th>
                    <th className="p-3">Status</th>
                    <th className="p-3 text-center">Progress</th>
                    <th className="p-3 text-right">Created At</th>
                    <th className="p-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border text-ink-700">
                  {batches.map((b) => (
                    <tr key={b.id} className="hover:bg-raised">
                      <td className="p-3 font-mono font-bold text-ink-900">{b.batch_no}</td>
                      <td className="p-3 font-medium text-ink-800">{b.technician_name}</td>
                      <td className="p-3 text-xs">
                        <Badge variant="neutral">
                          {b.storage_method_code === 'PARTITIONED_CONTAINER'
                            ? 'Partitioned Bin'
                            : 'Dedicated Bins'}
                        </Badge>
                      </td>
                      <td className="p-3">
                        <Badge
                          variant={
                            b.status === 'COMPLETED'
                              ? 'success'
                              : b.status === 'OPEN'
                                ? 'warning'
                                : 'default'
                          }
                        >
                          {b.status}
                        </Badge>
                      </td>
                      <td className="p-3 text-center">
                        <div className="flex flex-col items-center">
                          <span className="font-mono text-xs font-bold tabular-nums text-ink-900">
                            {b.total_dismantled_qty} / {b.total_input_qty}
                          </span>
                          <Progress
                            value={b.total_dismantled_qty}
                            max={Math.max(1, b.total_input_qty)}
                            label={`${b.batch_no} progress`}
                            className="mt-1 h-1.5 w-24"
                          />
                        </div>
                      </td>
                      <td className="p-3 text-right text-xs text-foreground-muted">
                        {new Date(b.created_at).toLocaleDateString()}
                      </td>
                      <td className="p-3 text-right">
                        {b.status === 'OPEN' ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="primary"
                            onClick={() => {
                              onRecover(b.id);
                            }}
                            leftIcon={<Wrench size={14} aria-hidden="true" />}
                          >
                            Recover Parts
                          </Button>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              onRecover(b.id);
                            }}
                          >
                            View
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </QueueLayout>
  );
}
