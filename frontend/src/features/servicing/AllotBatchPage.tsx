import { useEffect, useState } from 'react';
import { Check } from 'lucide-react';
import { PageFrame, PageHeader } from '@/components/erp';
import {
  Badge,
  Button,
  Card,
  ErrorState,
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
import type { IntermediateLot, Technician } from './types';

interface Props {
  currentUserName: string;
  onBack: () => void;
  onCreated: (batchId: string) => void;
}

export function AllotBatchPage({ currentUserName, onBack, onCreated }: Props) {
  const [lots, setLots] = useState<IntermediateLot[]>([]);
  const [technicians, setTechnicians] = useState<Technician[]>([]);
  const [selectedTechId, setSelectedTechId] = useState<string>('');
  const [selectedLots, setSelectedLots] = useState<Record<string, number>>({});
  const [notes, setNotes] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<ErrorLike | null>(null);

  useEffect(() => {
    let active = true;
    Promise.all([servicingApi.getIntermediateLots(), servicingApi.getTechnicians()])
      .then(([lotsData, techsData]) => {
        if (!active) return;
        setLots(lotsData);
        setTechnicians(techsData);
        if (techsData.length > 0) {
          const rajKumar = techsData.find((t) => t.display_name.includes('Raj Kumar'));
          const chosen = rajKumar ?? techsData[0];
          if (chosen) setSelectedTechId(chosen.id);
        }
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!active) return;
        console.error('Loading allotment data failed', err);
        setError(
          err instanceof Error ? toApiError(err) : { message: 'Failed to load allotment data' },
        );
        setLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  const handleToggleLot = (lot: IntermediateLot) => {
    setSelectedLots((prev) => {
      if (prev[lot.lot_id] !== undefined) {
        const entries = Object.entries(prev).filter(([k]) => k !== lot.lot_id);
        return Object.fromEntries(entries);
      }
      return { ...prev, [lot.lot_id]: lot.available_qty };
    });
  };

  const handleQtyChange = (lotId: string, maxQty: number, delta: number) => {
    setSelectedLots((prev) => {
      const current = prev[lotId] ?? 0;
      const updated = Math.max(1, Math.min(maxQty, current + delta));
      return { ...prev, [lotId]: updated };
    });
  };

  const totalPieces = Object.values(selectedLots).reduce((acc, q) => acc + q, 0);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTechId) {
      setError({ message: 'Please select a technician' });
      return;
    }
    const lines = Object.entries(selectedLots).map(([lot_id, qty]) => ({
      lot_id,
      qty,
    }));
    if (lines.length === 0) {
      setError({ message: 'Please select at least one lot to allot' });
      return;
    }

    try {
      setSubmitting(true);
      setError(null);
      const idempotencyKey = `allot-${String(Date.now())}-${Math.random().toString(36).slice(2, 9)}`;
      const batch = await servicingApi.allotBatch(
        {
          technician_id: selectedTechId,
          notes: notes.trim() || undefined,
          lines,
        },
        idempotencyKey,
      );
      onCreated(batch.id);
    } catch (err: unknown) {
      console.error('Allotting technician batch failed', err);
      setError(
        err instanceof Error ? toApiError(err) : { message: 'Failed to allot technician batch' },
      );
      setSubmitting(false);
    }
  };

  if (loading) return <LoadingState />;

  return (
    <PageFrame width="narrow">
      <PageHeader
        title="Allot Technician Batch"
        back={{ label: 'Back to Board', onClick: onBack }}
      />

      {error && <ErrorState error={error} />}

      <form
        onSubmit={(e) => {
          void handleSubmit(e);
        }}
        className="flex flex-col gap-5"
      >
        {/* Info card */}
        <Card className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2">
          <div>
            <label htmlFor="allot-technician" className="form-label">
              Technician (Raj Kumar Ji)
            </label>
            <Select
              id="allot-technician"
              value={selectedTechId}
              onChange={(e) => {
                setSelectedTechId(e.target.value);
              }}
              placeholder=""
              options={technicians.map((t) => ({ value: t.id, label: t.display_name }))}
              required
            />
          </div>

          <div>
            <label className="form-label">Data Entry Performed By (Technician Coordinator)</label>
            <div className="flex min-h-[44px] items-center rounded-input border border-border bg-raised px-3 py-2.5 font-semibold text-ink-800">
              {currentUserName} (Logged in)
            </div>
          </div>

          <div className="sm:col-span-2">
            <label htmlFor="allot-notes" className="form-label">
              Allotment Notes (Optional)
            </label>
            <Input
              id="allot-notes"
              type="text"
              value={notes}
              onChange={(e) => {
                setNotes(e.target.value);
              }}
              placeholder="e.g. Priority repair, batch for Raj Kumar Ji"
            />
          </div>
        </Card>

        {/* Lot selection card */}
        <Card className="flex flex-col gap-4 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <h2 className="m-0 font-display text-h3 font-bold text-ink-950">
                Intermediate Store Available Lots
              </h2>
              <p className="m-0 mt-1 text-sm text-foreground-muted">
                Pick lots to transfer to Raj Kumar Ji&apos;s Technician Bench
              </p>
            </div>
            <div className="text-sm font-semibold tabular-nums text-brand-700">
              Total Allotment: {totalPieces} pcs
            </div>
          </div>

          {lots.length === 0 ? (
            <div className="px-4 py-8 text-center text-foreground-muted">
              No lots currently available in Intermediate Store for allotment.
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              {lots.map((lot) => {
                const isSelected = selectedLots[lot.lot_id] !== undefined;
                const qty = selectedLots[lot.lot_id] ?? 0;

                return (
                  <div
                    key={lot.lot_id}
                    className={cn(
                      'flex flex-wrap items-center justify-between gap-4 rounded-card border p-4',
                      isSelected
                        ? 'border-brand-600 bg-brand-50 ring-1 ring-brand-600'
                        : 'border-border bg-raised',
                    )}
                  >
                    <div className="flex min-w-0 items-start gap-3">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => {
                          handleToggleLot(lot);
                        }}
                        id={`lot-${lot.lot_id}`}
                        className="mt-1 h-[22px] w-[22px] shrink-0 cursor-pointer accent-brand-600"
                      />
                      <label htmlFor={`lot-${lot.lot_id}`} className="min-w-0 cursor-pointer">
                        <div className="break-words font-bold text-ink-950">
                          {lot.product_name} ({lot.product_code})
                        </div>
                        <div className="mt-1 flex flex-wrap gap-2">
                          {lot.gs_no && <Badge variant="info">GS: {lot.gs_no}</Badge>}
                          <Badge variant="neutral">{lot.condition_class}</Badge>
                          {lot.source_condition_code && (
                            <Badge variant="warning">{lot.source_condition_code}</Badge>
                          )}
                          {lot.requires_evaluation && (
                            <Badge variant="danger">Requires Evaluation</Badge>
                          )}
                        </div>
                        <div className="mt-1 text-sm text-foreground-muted">
                          Available in store: <strong>{lot.available_qty} pcs</strong>
                        </div>
                      </label>
                    </div>

                    {isSelected && (
                      <QtyStepper
                        value={qty}
                        min={1}
                        max={lot.available_qty}
                        label={`Pieces to allot, ${lot.product_code}`}
                        onChange={(next) => {
                          handleQtyChange(lot.lot_id, lot.available_qty, next - qty);
                        }}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </Card>

        {/* Submit Bar */}
        <StickyActionBar
          label="Allotment actions"
          summary={
            <>
              Selected: <strong>{Object.keys(selectedLots).length} lots</strong> ({totalPieces}{' '}
              total pieces)
            </>
          }
        >
          <Button type="button" variant="secondary" onClick={onBack} disabled={submitting}>
            Cancel
          </Button>

          <Button
            type="submit"
            variant="primary"
            disabled={submitting || totalPieces === 0}
            leftIcon={<Check size={18} aria-hidden="true" />}
          >
            {submitting ? 'Allotting...' : `Allot ${String(totalPieces)} Pieces`}
          </Button>
        </StickyActionBar>
      </form>
    </PageFrame>
  );
}
