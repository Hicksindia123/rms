import React, { useCallback } from 'react';
import { ArrowLeft, RefreshCw } from 'lucide-react';
import { Badge, Button, ErrorState, LoadingState } from '@/components/ui';
import { PageHeader } from '@/components/erp';
import { StatusChip } from '@/features/goods-slips/display';
import { useApiQuery } from '@/hooks/useApiQuery';
import { InspectionSummary } from './InspectionSummary';
import { InspectionLineCard } from './InspectionLineCard';
import { HazardBanner } from './HazardBanner';
import { inspectionApi, newIdempotencyKey } from './api';
import type { InspectionGsOut, InspectionDraftIn } from './types';

interface InspectionPageProps {
  gsId: string;
  onBack: () => void;
}

export const InspectionPage: React.FC<InspectionPageProps> = ({ gsId, onBack }) => {
  const fetcher = useCallback(() => inspectionApi.getGsInspection(gsId), [gsId]);
  const query = useApiQuery<InspectionGsOut>(fetcher);
  const data = query.data?.gs_id === gsId ? query.data : null;

  const handleSaveDraft = async (lineId: string, payload: InspectionDraftIn) => {
    await inspectionApi.saveDraft(lineId, payload);
    query.reload();
  };

  const handleFinaliseLine = async (lineId: string) => {
    await inspectionApi.finaliseLine(lineId, newIdempotencyKey());
    query.reload();
  };

  const handleFinaliseAll = async () => {
    await inspectionApi.finaliseAll(gsId, newIdempotencyKey());
    query.reload();
  };

  const handleReopenLine = async (lineId: string, reason: string) => {
    await inspectionApi.reopenLine(lineId, reason);
    query.reload();
  };

  const back = (
    <Button
      type="button"
      variant="ghost"
      onClick={onBack}
      leftIcon={<ArrowLeft size={16} aria-hidden="true" />}
      className="self-start"
    >
      Goods slip
    </Button>
  );

  if (query.loading && !data) {
    return (
      <div className="page flex flex-col gap-3">
        {back}
        <LoadingState />
      </div>
    );
  }

  if (query.error && !data) {
    return (
      <div className="page flex flex-col gap-3">
        {back}
        <ErrorState error={query.error} onRetry={query.reload} />
      </div>
    );
  }

  if (!data) {
    return null;
  }

  const { totals, permissions, lines, has_hazard } = data;
  const canFinaliseAll =
    permissions.can_finalise &&
    totals.lines_count > 0 &&
    totals.lines_finalised < totals.lines_count;

  return (
    <div className="page flex flex-col gap-5">
      <PageHeader
        title="Visual Inspection & Extraction Reconciliation"
        back={{ label: `Goods slip ${data.gs_no}`, onClick: onBack }}
        actions={
          <Button
            type="button"
            variant="outline"
            leftIcon={<RefreshCw size={14} aria-hidden="true" />}
            onClick={() => {
              query.reload();
            }}
          >
            Refresh
          </Button>
        }
        meta={
          <>
            <span className="font-mono text-body font-bold text-ink-950">{data.gs_no}</span>
            <StatusChip status={data.status} />
            {data.category_code && <Badge variant="info">Category: {data.category_code}</Badge>}
          </>
        }
      />

      {has_hazard && (
        <HazardBanner
          hazardQty={totals.total_hazard_qty}
          message="Mercury hazard has been identified and quarantined on this Goods Slip. Downstream movements are restricted to authorized safety flows."
        />
      )}

      <InspectionSummary
        totals={totals}
        status={data.status}
        hasHazard={has_hazard}
        canFinaliseAll={canFinaliseAll}
        onFinaliseAll={handleFinaliseAll}
      />

      <div className="flex flex-col gap-5">
        {lines.map((line) => (
          <InspectionLineCard
            key={`${line.gs_item_id}-${line.inspection_status}-${String(line.inspected_at)}`}
            line={line}
            canInspect={permissions.can_inspect}
            canFinalise={permissions.can_finalise}
            canReopen={permissions.can_reopen}
            onSaveDraft={handleSaveDraft}
            onFinaliseLine={handleFinaliseLine}
            onReopenLine={handleReopenLine}
          />
        ))}
      </div>
    </div>
  );
};
