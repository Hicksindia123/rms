import { useCallback, useEffect, useState } from 'react';
import { Check, Minus, Plus, AlertTriangle, Battery, Sparkles, CheckCircle } from 'lucide-react';
import { PageFrame, PageHeader } from '@/components/erp';
import {
  Badge,
  Button,
  Card,
  ErrorState,
  IconButton,
  Input,
  LoadingState,
  QtyStepper,
  Select,
  StickyActionBar,
  type ErrorLike,
} from '@/components/ui';
import { toApiError } from '@/lib/api/client';
import { cn } from '@/lib/utils';
import { servicingApi } from './api';
import { batteryApi } from '@/features/inventory/batteries/api';
import type { BatchDetail, BatchLine, LineReceivePayload } from './types';
import type { BatteryType } from '@/features/inventory/batteries/types';

interface Props {
  batchId: string;
  onBack: () => void;
  onCompleted: () => void;
}

export function ReceiveBatchPage({ batchId, onBack, onCompleted }: Props) {
  const [batch, setBatch] = useState<BatchDetail | null>(null);
  const [batteryTypes, setBatteryTypes] = useState<BatteryType[]>([]);
  const [activeLineId, setActiveLineId] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<ErrorLike | null>(null);

  // Per line form state
  const [qtyReceiving, setQtyReceiving] = useState<number>(0);
  const [batteryCheckCode, setBatteryCheckCode] = useState<string>('');
  const [piecesChecked, setPiecesChecked] = useState<number>(0);
  const [batteriesInstalled, setBatteriesInstalled] = useState<number>(0);
  const [selectedBatteryTypeId, setSelectedBatteryTypeId] = useState<string>('');
  const [cleaningCode, setCleaningCode] = useState<string>('');
  const [evaluationNotes, setEvaluationNotes] = useState<string>('');
  const [technicianRemarks, setTechnicianRemarks] = useState<string>('');

  // Classification allocations
  const [allocFunctionalGood, setAllocFunctionalGood] = useState<number>(0);
  const [allocFunctionalRepaired, setAllocFunctionalRepaired] = useState<number>(0);
  const [allocNonGood, setAllocNonGood] = useState<number>(0);
  const [allocNonSellable, setAllocNonSellable] = useState<number>(0);

  const initLineState = useCallback((line: BatchLine, btypes: BatteryType[] = []) => {
    setActiveLineId(line.id);
    const unreceived = line.qty_allotted - line.qty_received;
    setQtyReceiving(unreceived);

    // Initial allocations default to all functional repaired
    setAllocFunctionalGood(0);
    setAllocFunctionalRepaired(unreceived);
    setAllocNonGood(0);
    setAllocNonSellable(0);

    // Battery defaults
    if (line.supports_battery) {
      setBatteryCheckCode('BATTERY_OK');
      setPiecesChecked(unreceived);
      setBatteriesInstalled(0);
      if (btypes.length > 0 && btypes[0]) {
        setSelectedBatteryTypeId(btypes[0].id);
      }
    } else {
      setBatteryCheckCode('');
      setPiecesChecked(0);
      setBatteriesInstalled(0);
    }

    // Cleaning defaults
    const dirty =
      line.source_condition_code === 'DMT_DIRTY' || line.source_condition_code === 'DMT_SCRATCHED';
    setCleaningCode(dirty ? 'CLEANED_SELLABLE' : '');
    setEvaluationNotes('');
    setTechnicianRemarks('');
  }, []);

  useEffect(() => {
    let cancelled = false;
    const fetchBatch = async () => {
      try {
        const [batchData, btypes] = await Promise.all([
          servicingApi.getBatch(batchId),
          batteryApi.getTypes(),
        ]);
        if (!cancelled) {
          setBatch(batchData);
          const activeTypes = btypes.filter((bt) => bt.is_active);
          setBatteryTypes(activeTypes);
          const pendingLine = batchData.lines.find((ln) => ln.qty_allotted - ln.qty_received > 0);
          if (pendingLine) {
            initLineState(pendingLine, activeTypes);
          }
        }
      } catch (err: unknown) {
        if (!cancelled) {
          console.error('Loading technician batch failed', { batchId, err });
          setError(err instanceof Error ? toApiError(err) : { message: 'Failed to load batch' });
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };
    void fetchBatch();
    return () => {
      cancelled = true;
    };
  }, [batchId, initLineState]);

  if (loading) return <LoadingState />;
  if (error && !batch) return <ErrorState error={error} />;
  if (!batch) return null;

  const activeLine = batch.lines.find((ln) => ln.id === activeLineId);
  const unreceived = activeLine ? activeLine.qty_allotted - activeLine.qty_received : 0;
  const isDirtyOrScratched =
    activeLine?.source_condition_code === 'DMT_DIRTY' ||
    activeLine?.source_condition_code === 'DMT_SCRATCHED';

  // Live reconciliation meter
  const totalAllocated =
    allocFunctionalGood + allocFunctionalRepaired + allocNonGood + allocNonSellable;
  const meterMatches = totalAllocated === qtyReceiving && qtyReceiving > 0;

  // DEC-17 handler: If PERMANENT_SCRATCHES selected, force all receiving to NON_SELLABLE
  const handleCleaningChange = (code: string) => {
    setCleaningCode(code);
    if (code === 'PERMANENT_SCRATCHES') {
      setAllocFunctionalGood(0);
      setAllocFunctionalRepaired(0);
      setAllocNonGood(0);
      setAllocNonSellable(qtyReceiving);
    }
  };

  const handleQtyReceivingChange = (newQty: number) => {
    const val = Math.max(1, Math.min(unreceived, newQty));
    setQtyReceiving(val);
    if (batteryCheckCode === 'BATTERY_OK' || batteryCheckCode === 'BATTERY_REPLACED') {
      setPiecesChecked(val);
    }
    if (cleaningCode === 'PERMANENT_SCRATCHES') {
      setAllocFunctionalGood(0);
      setAllocFunctionalRepaired(0);
      setAllocNonGood(0);
      setAllocNonSellable(val);
    } else {
      setAllocFunctionalGood(0);
      setAllocFunctionalRepaired(val);
      setAllocNonGood(0);
      setAllocNonSellable(0);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeLine) return;

    if (!meterMatches) {
      setError({
        message: `Classification total (${String(totalAllocated)}) must equal receiving quantity (${String(qtyReceiving)})`,
      });
      return;
    }

    // G-10 guard check
    if (activeLine.supports_battery && batteryCheckCode === 'BATTERY_REPLACED') {
      if (!piecesChecked || piecesChecked <= 0 || !batteriesInstalled || batteriesInstalled <= 0) {
        setError({
          message: 'BATTERY_REPLACED requires pieces checked > 0 and batteries installed > 0',
        });
        return;
      }
      if (!selectedBatteryTypeId) {
        setError({ message: 'Please select the battery type installed' });
        return;
      }
    }

    // DEC-16 check
    if (isDirtyOrScratched && !cleaningCode) {
      setError({
        message: 'Cleaning & scratch treatment result is mandatory for dirty/scratched pieces',
      });
      return;
    }

    try {
      setSubmitting(true);
      setError(null);
      const idempotencyKey = `receive-${batch.id}-${activeLine.id}-${String(Date.now())}`;

      const payload: LineReceivePayload = {
        batch_line_id: activeLine.id,
        qty_receiving: qtyReceiving,
        battery_check_code:
          activeLine.supports_battery && batteryCheckCode ? batteryCheckCode : null,
        pieces_checked: activeLine.supports_battery && batteryCheckCode ? piecesChecked : null,
        batteries_installed:
          activeLine.supports_battery && batteryCheckCode === 'BATTERY_REPLACED'
            ? batteriesInstalled
            : 0,
        battery_type_id:
          activeLine.supports_battery && batteryCheckCode === 'BATTERY_REPLACED'
            ? selectedBatteryTypeId
            : null,
        cleaning_code: cleaningCode || null,
        allocations: {
          FUNCTIONAL_GOOD: allocFunctionalGood,
          FUNCTIONAL_REPAIRED: allocFunctionalRepaired,
          NON_GOOD: allocNonGood,
          NON_SELLABLE: allocNonSellable,
        },
        evaluation_notes: evaluationNotes.trim() || null,
        technician_remarks: technicianRemarks.trim() || null,
      };

      const updated = await servicingApi.receiveBatch(
        batch.id,
        { lines: [payload] },
        idempotencyKey,
      );
      setBatch(updated);

      // Check if more lines are pending
      const nextPending = updated.lines.find((ln) => ln.qty_allotted - ln.qty_received > 0);
      if (nextPending) {
        initLineState(nextPending);
      } else {
        onCompleted();
      }
    } catch (err: unknown) {
      console.error('Recording technician receiving failed', { batchId: batch.id, err });
      setError(
        err instanceof Error
          ? toApiError(err)
          : { message: 'Failed to record technician receiving' },
      );
    } finally {
      setSubmitting(false);
    }
  };

  const radioLabel = 'flex min-h-[44px] cursor-pointer items-center gap-2';
  const radioInput = 'h-5 w-5 shrink-0 accent-brand-600';

  return (
    <PageFrame width="narrow">
      <PageHeader
        title={`Receive Batch: ${batch.batch_no}`}
        back={{ label: 'Board', onClick: onBack }}
        subtitle={
          <>
            Technician: <strong>{batch.technician_name}</strong> | Coordinator:{' '}
            <strong>{batch.entry_by_name}</strong>
          </>
        }
        actions={
          <Badge variant={batch.status === 'COMPLETED' ? 'success' : 'info'}>{batch.status}</Badge>
        }
      />

      {error && <ErrorState error={error} />}

      {/* Batch Lines Selector */}
      <div role="group" aria-label="Batch lines" className="flex gap-2 overflow-x-auto pb-1">
        {batch.lines.map((ln) => {
          const isSelected = ln.id === activeLineId;
          const isDone = ln.qty_received >= ln.qty_allotted;
          return (
            <button
              key={ln.id}
              type="button"
              aria-pressed={isSelected}
              onClick={() => {
                initLineState(ln);
              }}
              className={cn(
                'flex min-h-[44px] shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap rounded-control border px-4 py-2 transition-colors focus-visible:shadow-focus focus-visible:outline-none',
                isSelected
                  ? 'border-brand-600 bg-brand-50 font-bold text-brand-700 ring-1 ring-brand-600'
                  : 'border-border-strong bg-surface font-medium text-ink-800 hover:bg-raised',
              )}
            >
              {isDone ? (
                <CheckCircle size={16} aria-hidden="true" className="shrink-0 text-success" />
              ) : null}
              <span>{ln.product_name}</span>
              <span className="text-xs text-foreground-muted">
                ({ln.qty_received}/{ln.qty_allotted})
              </span>
            </button>
          );
        })}
      </div>

      {!activeLine || unreceived <= 0 ? (
        <Card className="px-6 py-12 text-center">
          <CheckCircle size={48} aria-hidden="true" className="mx-auto mb-4 text-success" />
          <h2 className="m-0 mb-2 font-display text-h2 font-bold text-ink-950">
            All lines received!
          </h2>
          <p className="m-0 mb-6 text-sm text-foreground-muted">
            Batch {batch.batch_no} is fully processed and stock movements are completed.
          </p>
          <Button type="button" variant="primary" onClick={onCompleted}>
            Back to Technician Board
          </Button>
        </Card>
      ) : (
        <form
          onSubmit={(e) => {
            void handleSubmit(e);
          }}
          className="flex flex-col gap-5"
        >
          {/* Active Line Card */}
          <Card className="flex flex-col gap-4 p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="m-0 break-words font-display text-h3 font-bold text-ink-950">
                  {activeLine.product_name} ({activeLine.product_code})
                </h2>
                <div className="mt-1.5 flex flex-wrap gap-2">
                  <Badge variant="neutral">Category: {activeLine.category_code}</Badge>
                  {activeLine.source_condition_code && (
                    <Badge variant="warning">Source: {activeLine.source_condition_code}</Badge>
                  )}
                  {activeLine.supports_battery && <Badge variant="info">Supports Battery</Badge>}
                  {activeLine.requires_evaluation && (
                    <Badge variant="danger">Evaluation Required</Badge>
                  )}
                </div>
              </div>

              {/* Receiving Qty Stepper */}
              <div className="flex flex-col items-start gap-1 sm:items-end">
                <div className="text-overline uppercase text-foreground-muted">RECEIVING QTY</div>
                <QtyStepper
                  value={qtyReceiving}
                  min={1}
                  max={unreceived}
                  label="Receiving quantity"
                  onChange={handleQtyReceivingChange}
                />
                <div className="text-xs text-foreground-muted">Max unreceived: {unreceived}</div>
              </div>
            </div>

            {/* Evaluation note if requires_evaluation */}
            {activeLine.requires_evaluation && (
              <div className="rounded-control border border-warning-border bg-warning-soft p-3">
                <label htmlFor="receive-evaluation-notes" className="form-label text-warning-fg">
                  Evaluation Note (Required for capillary / EO evaluation):
                </label>
                <Input
                  id="receive-evaluation-notes"
                  type="text"
                  value={evaluationNotes}
                  onChange={(e) => {
                    setEvaluationNotes(e.target.value);
                  }}
                  placeholder="Record evaluation findings"
                />
              </div>
            )}
          </Card>

          {/* Conditional Battery Section (DEC-15, G-10) */}
          {activeLine.supports_battery && (
            <Card className="flex flex-col gap-4 p-5">
              <div className="flex items-center gap-2">
                <Battery size={20} aria-hidden="true" className="shrink-0 text-brand-600" />
                <h3 className="m-0 text-body font-bold text-ink-950">
                  Battery Check & Replacement
                </h3>
              </div>

              <div className="flex flex-wrap gap-x-4 gap-y-1">
                <label className={radioLabel}>
                  <input
                    type="radio"
                    name="battery_check"
                    value="BATTERY_OK"
                    checked={batteryCheckCode === 'BATTERY_OK'}
                    onChange={() => {
                      setBatteryCheckCode('BATTERY_OK');
                      setPiecesChecked(qtyReceiving);
                      setBatteriesInstalled(0);
                    }}
                    className={radioInput}
                  />
                  <span className="font-semibold text-ink-900">Battery OK (Passed)</span>
                </label>

                <label className={radioLabel}>
                  <input
                    type="radio"
                    name="battery_check"
                    value="BATTERY_REPLACED"
                    checked={batteryCheckCode === 'BATTERY_REPLACED'}
                    onChange={() => {
                      setBatteryCheckCode('BATTERY_REPLACED');
                      setPiecesChecked(qtyReceiving);
                      setBatteriesInstalled(qtyReceiving);
                    }}
                    className={radioInput}
                  />
                  <span className="font-semibold text-brand-700">
                    Battery Replaced (Deducts Stock)
                  </span>
                </label>
              </div>

              {batteryCheckCode === 'BATTERY_OK' && (
                <div>
                  <label htmlFor="receive-pieces-checked" className="form-label">
                    Pieces Checked (at least 1)
                  </label>
                  <Input
                    id="receive-pieces-checked"
                    type="number"
                    min={1}
                    max={qtyReceiving}
                    value={piecesChecked}
                    onChange={(e) => {
                      setPiecesChecked(parseInt(e.target.value) || 0);
                    }}
                    className="max-w-[120px]"
                  />
                </div>
              )}

              {batteryCheckCode === 'BATTERY_REPLACED' && (
                <div className="grid grid-cols-1 gap-4 rounded-control border border-info-border bg-info-soft p-4 sm:grid-cols-3">
                  <div>
                    <label htmlFor="receive-pieces-checked" className="form-label text-info-fg">
                      Pieces Checked (min 1)
                    </label>
                    <Input
                      id="receive-pieces-checked"
                      type="number"
                      min={1}
                      max={qtyReceiving}
                      value={piecesChecked}
                      onChange={(e) => {
                        setPiecesChecked(parseInt(e.target.value) || 0);
                      }}
                      required
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="receive-batteries-installed"
                      className="form-label text-info-fg"
                    >
                      Batteries Installed (min 1)
                    </label>
                    <Input
                      id="receive-batteries-installed"
                      type="number"
                      min={1}
                      value={batteriesInstalled}
                      onChange={(e) => {
                        setBatteriesInstalled(parseInt(e.target.value) || 0);
                      }}
                      required
                    />
                  </div>

                  <div>
                    <label htmlFor="receive-battery-type" className="form-label text-info-fg">
                      Battery Type
                    </label>
                    <Select
                      id="receive-battery-type"
                      value={selectedBatteryTypeId}
                      onChange={(e) => {
                        setSelectedBatteryTypeId(e.target.value);
                      }}
                      placeholder=""
                      options={batteryTypes.map((bt) => ({
                        value: bt.id,
                        label: `${bt.code} - ${bt.name}`,
                      }))}
                      required
                    />
                  </div>
                </div>
              )}
            </Card>
          )}

          {/* Conditional Cleaning Section (DEC-16, DEC-17) */}
          <Card className="flex flex-col gap-4 p-5">
            <div className="flex items-center gap-2">
              <Sparkles size={20} aria-hidden="true" className="shrink-0 text-success" />
              <h3 className="m-0 text-body font-bold text-ink-950">Cleaning & Scratch Treatment</h3>
            </div>

            {isDirtyOrScratched && (
              <div className="text-sm font-semibold text-warning-fg">
                * Mandatory because source lot is dirty / scratched
              </div>
            )}

            <div className="flex flex-wrap gap-x-4 gap-y-1">
              <label className={radioLabel}>
                <input
                  type="radio"
                  name="cleaning_code"
                  value="CLEANED_SELLABLE"
                  checked={cleaningCode === 'CLEANED_SELLABLE'}
                  onChange={() => {
                    handleCleaningChange('CLEANED_SELLABLE');
                  }}
                  className={radioInput}
                />
                <span className="font-semibold text-ink-900">Cleaned OK / Sellable</span>
              </label>

              <label className={radioLabel}>
                <input
                  type="radio"
                  name="cleaning_code"
                  value="PERMANENT_SCRATCHES"
                  checked={cleaningCode === 'PERMANENT_SCRATCHES'}
                  onChange={() => {
                    handleCleaningChange('PERMANENT_SCRATCHES');
                  }}
                  className={radioInput}
                />
                <span className="font-semibold text-danger-fg">
                  Permanent Scratches (Forces NON_SELLABLE)
                </span>
              </label>
            </div>
          </Card>

          {/* Classification Allocations with Reconciliation Meter */}
          <Card className="flex flex-col gap-4 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="m-0 text-body font-bold text-ink-950">
                Post-Servicing Classification Allocations
              </h3>

              {/* Reconciliation Meter */}
              <div
                className={cn(
                  'flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-bold tabular-nums',
                  meterMatches
                    ? 'border-success-border bg-success-soft text-success-fg'
                    : 'border-danger-border bg-danger-soft text-danger-fg',
                )}
              >
                {meterMatches ? (
                  <Check size={16} aria-hidden="true" className="shrink-0" />
                ) : (
                  <AlertTriangle size={16} aria-hidden="true" className="shrink-0" />
                )}
                Allocated: {totalAllocated} / Receiving: {qtyReceiving}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {/* FUNCTIONAL_REPAIRED */}
              <AllocationStepper
                title="Functional Repaired"
                hint="Returns to Sahil (Intermediate)"
                value={allocFunctionalRepaired}
                decDisabled={cleaningCode === 'PERMANENT_SCRATCHES' || allocFunctionalRepaired <= 0}
                incDisabled={cleaningCode === 'PERMANENT_SCRATCHES'}
                onDec={() => {
                  setAllocFunctionalRepaired(Math.max(0, allocFunctionalRepaired - 1));
                }}
                onInc={() => {
                  setAllocFunctionalRepaired(allocFunctionalRepaired + 1);
                }}
              />

              {/* FUNCTIONAL_GOOD */}
              <AllocationStepper
                title="Functional Good"
                hint="Returns to Sahil (Intermediate)"
                value={allocFunctionalGood}
                decDisabled={cleaningCode === 'PERMANENT_SCRATCHES' || allocFunctionalGood <= 0}
                incDisabled={cleaningCode === 'PERMANENT_SCRATCHES'}
                onDec={() => {
                  setAllocFunctionalGood(Math.max(0, allocFunctionalGood - 1));
                }}
                onInc={() => {
                  setAllocFunctionalGood(allocFunctionalGood + 1);
                }}
              />

              {/* NON_GOOD */}
              <AllocationStepper
                title="Non-Good (Dismantle Queue)"
                hint="Moves to Non-Functional Store"
                value={allocNonGood}
                decDisabled={cleaningCode === 'PERMANENT_SCRATCHES' || allocNonGood <= 0}
                incDisabled={cleaningCode === 'PERMANENT_SCRATCHES'}
                onDec={() => {
                  setAllocNonGood(Math.max(0, allocNonGood - 1));
                }}
                onInc={() => {
                  setAllocNonGood(allocNonGood + 1);
                }}
              />

              {/* NON_SELLABLE */}
              <AllocationStepper
                title="Non-Sellable"
                hint="SPM / Scrap Store"
                danger
                value={allocNonSellable}
                decDisabled={cleaningCode === 'PERMANENT_SCRATCHES' || allocNonSellable <= 0}
                incDisabled={cleaningCode === 'PERMANENT_SCRATCHES'}
                onDec={() => {
                  setAllocNonSellable(Math.max(0, allocNonSellable - 1));
                }}
                onInc={() => {
                  setAllocNonSellable(allocNonSellable + 1);
                }}
              />
            </div>
          </Card>

          {/* Remarks */}
          <Card className="p-5">
            <label htmlFor="receive-technician-remarks" className="form-label">
              Technician Remarks / Observations (Optional)
            </label>
            <Input
              id="receive-technician-remarks"
              type="text"
              value={technicianRemarks}
              onChange={(e) => {
                setTechnicianRemarks(e.target.value);
              }}
              placeholder="e.g. Battery terminal cleaned, switch contact refitted"
            />
          </Card>

          {/* Action Bar */}
          <StickyActionBar
            label="Receiving actions"
            summary={
              <>
                Confirm receiving: <strong>{qtyReceiving} pcs</strong>
                {activeLine.supports_battery && batteryCheckCode === 'BATTERY_REPLACED' && (
                  <span> ({batteriesInstalled} batteries to deduct)</span>
                )}
              </>
            }
          >
            <Button type="button" variant="secondary" onClick={onBack} disabled={submitting}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={submitting || !meterMatches}
              leftIcon={<Check size={18} aria-hidden="true" />}
            >
              {submitting ? 'Confirming...' : 'Confirm Receiving'}
            </Button>
          </StickyActionBar>
        </form>
      )}
    </PageFrame>
  );
}

/** One classification bucket: − / count / + (unbounded upward; the meter enforces the total). */
function AllocationStepper({
  title,
  hint,
  value,
  danger = false,
  decDisabled,
  incDisabled,
  onDec,
  onInc,
}: {
  title: string;
  hint: string;
  value: number;
  danger?: boolean;
  decDisabled: boolean;
  incDisabled: boolean;
  onDec: () => void;
  onInc: () => void;
}) {
  return (
    <div className="rounded-control border border-border p-3">
      <div className={cn('text-sm font-semibold', danger ? 'text-danger-fg' : 'text-ink-950')}>
        {title}
      </div>
      <div className="text-xs text-foreground-muted">{hint}</div>
      <div className="mt-2 flex items-center gap-2">
        <IconButton
          type="button"
          variant="secondary"
          aria-label={`Decrease ${title}`}
          icon={<Minus size={18} aria-hidden="true" />}
          disabled={decDisabled}
          onClick={onDec}
        />
        <span className="min-w-[40px] text-center font-display text-h3 font-bold tabular-nums text-ink-950">
          {value}
        </span>
        <IconButton
          type="button"
          variant="secondary"
          aria-label={`Increase ${title}`}
          icon={<Plus size={18} aria-hidden="true" />}
          disabled={incDisabled}
          onClick={onInc}
        />
      </div>
    </div>
  );
}
