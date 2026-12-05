import { useCallback } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Edit3,
  Package,
  Send,
  Truck,
  Wrench,
} from 'lucide-react';

import { PageHeader } from '@/components/erp';
import { Badge, Button, ErrorState, LoadingState } from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';

import { rmActionsApi } from './api';
import type { ResolutionBoardResponse } from './types';

interface Props {
  gsId: string;
  onBack: () => void;
  onReviseActions?: (gsId: string) => void;
  onRevise?: () => void;
  onGoToDispatch?: () => void;
  onGoToStoreIssue?: () => void;
  onOpenCnDecision?: () => void;
}

export function ResolutionBoardPage({
  gsId,
  onBack,
  onReviseActions,
  onRevise,
  onGoToDispatch,
  onGoToStoreIssue,
  onOpenCnDecision,
}: Props) {
  const fetcher = useCallback(() => rmActionsApi.getResolutionBoard(gsId), [gsId]);
  const { data, loading, error, reload } = useApiQuery<ResolutionBoardResponse>(fetcher);

  const handleRevise = () => {
    if (onReviseActions) onReviseActions(gsId);
    else if (onRevise) onRevise();
  };

  if (loading) {
    return <LoadingState label="Loading resolution board data..." />;
  }

  if (error || !data) {
    return (
      <ErrorState
        title="Failed to load resolution board"
        error={error ?? { message: 'Resolution board not available' }}
        onRetry={reload}
      />
    );
  }

  const mismatchCount = data.lines.filter((l) => l.has_mismatch).length;

  return (
    <div className="mx-auto max-w-7xl space-y-6 p-4 md:p-6">
      {/* Header */}
      <PageHeader
        back={{ label: 'Back', onClick: onBack }}
        title="RM Resolution Board"
        subtitle="Compare planned RM allocations against technical servicing outcomes and actual dispatches"
        meta={
          <>
            <Badge variant="neutral" className="font-mono text-xs">
              {data.gs_no}
            </Badge>
            <Badge variant="default" className="text-xs">
              Rev {data.current_revision_no}
            </Badge>
          </>
        }
        actions={
          <>
            {onGoToStoreIssue && (
              <Button
                variant="outline"
                size="sm"
                onClick={onGoToStoreIssue}
                leftIcon={<Package className="h-4 w-4" aria-hidden="true" />}
              >
                Store Issues
              </Button>
            )}
            {onGoToDispatch && (
              <Button
                variant="outline"
                size="sm"
                onClick={onGoToDispatch}
                leftIcon={<Truck className="h-4 w-4" aria-hidden="true" />}
              >
                Dispatch Queue
              </Button>
            )}
            {onOpenCnDecision && (
              <Button
                variant="outline"
                size="sm"
                onClick={onOpenCnDecision}
                className="border-success-border text-success-fg hover:bg-success-soft"
                leftIcon={<CheckCircle2 className="h-4 w-4 text-success-fg" aria-hidden="true" />}
              >
                Step-7 CN Decision
              </Button>
            )}
            <Button
              size="sm"
              variant="primary"
              onClick={handleRevise}
              leftIcon={<Edit3 className="h-4 w-4" aria-hidden="true" />}
            >
              Revise RM Actions
            </Button>
          </>
        }
      />

      {/* Summary Notes / Alerts */}
      {data.summary_notes.length > 0 && (
        <div
          className={`rounded-card border p-4 ${
            mismatchCount > 0
              ? 'bg-warning-soft/70 border-warning-border text-warning-fg'
              : 'bg-success-soft/70 border-success-border text-success-fg'
          }`}
        >
          <div className="flex items-start gap-3">
            {mismatchCount > 0 ? (
              <AlertTriangle className="w-5 h-5 mt-0.5 shrink-0 text-warning-fg" />
            ) : (
              <CheckCircle2 className="w-5 h-5 mt-0.5 shrink-0 text-success-fg" />
            )}
            <div className="space-y-1">
              <div className="font-semibold text-sm">
                {mismatchCount > 0
                  ? `${String(mismatchCount)} Line(s) Require RM Revision Attention`
                  : 'All Line Allocations Aligned'}
              </div>
              {data.summary_notes.map((note, idx) => (
                <div key={idx} className="text-xs sm:text-sm">
                  {note}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Lines Listing */}
      <div className="space-y-4">
        {data.lines.map((line) => {
          return (
            <div
              key={line.gs_item_id}
              className={`overflow-hidden rounded-card border bg-surface text-ink-950 shadow-elev-sm ${
                line.has_mismatch
                  ? 'border-warning-border ring-1 ring-warning-border/50'
                  : 'border-border'
              }`}
            >
              {/* Line Header */}
              <div className="p-4 bg-raised/40 border-b border-border flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-center gap-3">
                  <span className="flex items-center justify-center w-7 h-7 rounded-full bg-brand-50 text-brand-700 font-bold text-xs">
                    #{line.line_no}
                  </span>
                  <div>
                    <div className="font-semibold text-sm sm:text-base">
                      {line.product_name}{' '}
                      <span className="font-mono text-xs text-foreground-muted font-normal">
                        ({line.product_code})
                      </span>
                    </div>
                    <div className="text-xs text-foreground-muted">
                      Received Total: <strong className="text-ink-900">{line.received_qty}</strong>{' '}
                      pcs
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {line.has_mismatch ? (
                    <Badge variant="warning" className="gap-1 text-xs">
                      <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                      Outcome Mismatch
                    </Badge>
                  ) : (
                    <Badge variant="success" className="gap-1 text-xs">
                      <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                      Balanced
                    </Badge>
                  )}
                  <Button variant="ghost" size="sm" onClick={handleRevise} className="text-xs">
                    Revise
                  </Button>
                </div>
              </div>

              {/* Line Content Grid */}
              <div className="p-4 grid grid-cols-1 md:grid-cols-3 gap-4 text-xs sm:text-sm">
                {/* Column 1: Planned RM Actions */}
                <div className="space-y-2 border-b border-border md:border-b-0 md:border-r pb-4 md:pb-0 md:pr-4">
                  <div className="font-semibold text-xs uppercase tracking-wider text-foreground-muted flex items-center gap-1.5">
                    <Send className="w-3.5 h-3.5 text-brand-600" />
                    Current RM Plan
                  </div>
                  <div className="space-y-1.5">
                    {line.current_actions.length > 0 ? (
                      line.current_actions.map((act) => (
                        <div
                          key={act.action_code}
                          className="flex items-center justify-between p-2 rounded-xs bg-raised/30"
                        >
                          <span className="font-medium text-ink-900">
                            {act.label || act.action_code}
                          </span>
                          <span className="font-bold text-ink-900 font-mono">{act.qty} pcs</span>
                        </div>
                      ))
                    ) : (
                      <div className="text-foreground-muted italic text-xs">
                        No allocations recorded
                      </div>
                    )}
                  </div>
                </div>

                {/* Column 2: Actual Technical Outcomes */}
                <div className="space-y-2 border-b border-border md:border-b-0 md:border-r pb-4 md:pb-0 md:pr-4">
                  <div className="font-semibold text-xs uppercase tracking-wider text-foreground-muted flex items-center gap-1.5">
                    <Wrench className="w-3.5 h-3.5 text-warning-fg" />
                    Actual Outcomes
                  </div>
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between p-1.5 rounded-xs bg-raised/20">
                      <span className="text-success-fg font-medium">Functional Good</span>
                      <span className="font-mono font-semibold">
                        {line.outcomes.functional_good_qty}
                      </span>
                    </div>
                    <div className="flex items-center justify-between p-1.5 rounded-xs bg-raised/20">
                      <span className="text-success-fg font-medium">Functional Repaired</span>
                      <span className="font-mono font-semibold">
                        {line.outcomes.functional_repaired_qty}
                      </span>
                    </div>
                    <div className="flex items-center justify-between p-1.5 rounded-xs bg-raised/20">
                      <span className="text-danger-fg font-medium">Non-Good (Dismantle)</span>
                      <span className="font-mono font-semibold">{line.outcomes.non_good_qty}</span>
                    </div>
                    <div className="flex items-center justify-between p-1.5 rounded-xs bg-raised/20">
                      <span className="text-warning-fg font-medium">Non-Sellable (Scratched)</span>
                      <span className="font-mono font-semibold">
                        {line.outcomes.non_sellable_qty}
                      </span>
                    </div>
                    {line.outcomes.rejected_qty > 0 && (
                      <div className="flex items-center justify-between p-1.5 rounded-xs bg-raised/20">
                        <span className="text-danger-fg font-medium">Inspection Rejected</span>
                        <span className="font-mono font-semibold">
                          {line.outcomes.rejected_qty}
                        </span>
                      </div>
                    )}
                  </div>
                </div>

                {/* Column 3: Dispatched & Issued Status */}
                <div className="space-y-2">
                  <div className="font-semibold text-xs uppercase tracking-wider text-foreground-muted flex items-center gap-1.5">
                    <Truck className="w-3.5 h-3.5 text-brand-600" />
                    Dispatches & Store Issues
                  </div>
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between p-1.5 rounded-xs bg-raised/20">
                      <span className="text-ink-900">Dispatched New (Main Store)</span>
                      <span className="font-mono font-semibold text-ink-900">
                        {line.dispatched.dispatched_new_qty} pcs
                      </span>
                    </div>
                    <div className="flex items-center justify-between p-1.5 rounded-xs bg-raised/20">
                      <span className="text-ink-900">Dispatched Repaired</span>
                      <span className="font-mono font-semibold text-ink-900">
                        {line.dispatched.dispatched_repaired_qty} pcs
                      </span>
                    </div>
                    <div className="flex items-center justify-between p-1.5 rounded-xs bg-raised/20">
                      <span className="text-ink-900">Issued to Main Store</span>
                      <span className="font-mono font-semibold text-ink-900">
                        {line.dispatched.issued_main_store_qty} pcs
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Suggestions Section */}
              {line.suggested_adjustments.length > 0 && (
                <div className="p-3 bg-raised/20 border-t border-border space-y-1">
                  <div className="text-xs font-semibold text-foreground-muted uppercase tracking-wider flex items-center gap-1">
                    <AlertCircle className="w-3 h-3 text-brand-600" />
                    Resolution Advisory
                  </div>
                  {line.suggested_adjustments.map((sug, sIdx) => (
                    <div
                      key={sIdx}
                      className={`text-xs ${
                        line.has_mismatch ? 'text-warning-fg font-medium' : 'text-foreground-muted'
                      }`}
                    >
                      • {sug}
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
