import React, { useState } from 'react';
import { CheckCheck, AlertOctagon, CheckCircle2 } from 'lucide-react';
import { Button, Card, ErrorState } from '@/components/ui';
import { toApiError, type ApiError } from '@/lib/api/client';
import type { InspectionTotals } from './types';

interface InspectionSummaryProps {
  totals: InspectionTotals;
  status: string;
  hasHazard: boolean;
  canFinaliseAll: boolean;
  onFinaliseAll: () => Promise<void>;
}

export const InspectionSummary: React.FC<InspectionSummaryProps> = ({
  totals,
  status,
  hasHazard,
  canFinaliseAll,
  onFinaliseAll,
}) => {
  const isGsFinalised = totals.lines_count > 0 && totals.lines_finalised === totals.lines_count;
  // CLAUDE.md j: a failed "Finalise All" is shown with its request id instead of being dropped.
  const [error, setError] = useState<ApiError | null>(null);

  const finaliseAll = async () => {
    setError(null);
    try {
      await onFinaliseAll();
    } catch (err) {
      console.error('Inspection: finalise all lines failed', err);
      setError(toApiError(err));
    }
  };

  return (
    <Card as="div" className="flex flex-col gap-3 px-5 py-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <div>
            <span className="block text-xs text-foreground-muted">Progress</span>
            <div className="flex items-center gap-1.5">
              <span className="font-display text-lg font-extrabold tabular-nums text-ink-950">
                {totals.lines_finalised} / {totals.lines_count}
              </span>
              <span className="text-xs text-foreground-muted">lines finalised</span>
            </div>
          </div>

          <div>
            <span className="block text-xs text-foreground-muted">Pieces Graded</span>
            <span className="font-display text-lg font-extrabold tabular-nums text-ink-950">
              {totals.total_graded_qty} / {totals.total_received_qty}
            </span>
          </div>

          {totals.total_rejected_qty > 0 && (
            <div>
              <span className="block text-xs text-danger-fg">Rejections</span>
              <span className="font-display text-lg font-extrabold tabular-nums text-danger-fg">
                {totals.total_rejected_qty} pcs
              </span>
            </div>
          )}

          {hasHazard && (
            <div className="flex items-center gap-1.5 text-danger-fg">
              <AlertOctagon size={18} aria-hidden="true" />
              <span className="text-sm font-bold">
                Hazard Quarantined ({totals.total_hazard_qty} pcs)
              </span>
            </div>
          )}
        </div>

        <div>
          {isGsFinalised ? (
            <div className="inline-flex items-center gap-1.5 text-sm font-bold text-success-fg">
              <CheckCircle2 size={18} aria-hidden="true" /> All Lines Finalised &bull; {status}
            </div>
          ) : (
            <Button
              type="button"
              variant="primary"
              disabled={!canFinaliseAll}
              leftIcon={<CheckCheck size={16} aria-hidden="true" />}
              onClick={() => {
                void finaliseAll();
              }}
            >
              Finalise All Lines
            </Button>
          )}
        </div>
      </div>

      {error && <ErrorState error={error} title="Could not finalise all lines" />}
    </Card>
  );
};
