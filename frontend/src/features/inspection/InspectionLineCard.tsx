import React, { useState } from 'react';
import {
  Save,
  CheckCircle2,
  RotateCcw,
  AlertTriangle,
  ShieldAlert,
  Minus,
  Plus,
} from 'lucide-react';
import { Badge, Button, Card, ErrorState, Textarea } from '@/components/ui';
import { toApiError, type ApiError } from '@/lib/api/client';
import { cn } from '@/lib/utils';
import { QuantityReconciliationMeter } from './QuantityReconciliationMeter';
import { HazardBanner } from './HazardBanner';
import { EnclosedOvalToggle } from './EnclosedOvalToggle';
import { ExtractionSection } from './ExtractionSection';
import { NotAllowedModal } from './NotAllowedModal';
import type {
  InspectionLineOut,
  ConditionOption,
  PrimaryExtractionType,
  InspectionDraftIn,
} from './types';

interface InspectionLineCardProps {
  line: InspectionLineOut;
  canInspect: boolean;
  canFinalise: boolean;
  canReopen: boolean;
  onSaveDraft: (lineId: string, payload: InspectionDraftIn) => Promise<void>;
  onFinaliseLine: (lineId: string) => Promise<void>;
  onReopenLine: (lineId: string, reason: string) => Promise<void>;
}

export const InspectionLineCard: React.FC<InspectionLineCardProps> = ({
  line,
  canInspect,
  canFinalise,
  canReopen,
  onSaveDraft,
  onFinaliseLine,
  onReopenLine,
}) => {
  const isEnclosedOval = line.requires_full_opening || line.category_code === 'ENCLOSED_OVAL';
  const isFinal = line.inspection_status === 'FINAL';

  // Local state for full opening confirmation
  const [fullOpeningConfirmed, setFullOpeningConfirmed] = useState<boolean>(
    line.full_opening_confirmed,
  );

  // Local state for condition allocations
  const [allocations, setAllocations] = useState<Record<string, number>>(() => {
    const map: Record<string, number> = {};
    for (const opt of line.condition_options) {
      map[opt.code] = 0;
    }
    for (const alloc of line.allocations) {
      map[alloc.condition_code] = alloc.qty;
    }
    return map;
  });

  // Local state for extraction
  const [primaryType, setPrimaryType] = useState<PrimaryExtractionType>(
    line.extraction?.primary_type ?? 'PACKAGING_EXTRACTED',
  );
  const [packagingQty, setPackagingQty] = useState<number>(
    line.extraction?.packaging_qty ?? line.received_qty,
  );
  const [containerQty, setContainerQty] = useState<number>(line.extraction?.container_qty ?? 0);

  // Warning modal state
  const [pendingOption, setPendingOption] = useState<ConditionOption | null>(null);
  const [pendingQty, setPendingQty] = useState<number>(0);

  // Reopen modal state
  const [reopenOpen, setReopenOpen] = useState(false);
  const [reopenReason, setReopenReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  // CLAUDE.md j: failed save / finalise / reopen calls are shown with their request id.
  const [actionError, setActionError] = useState<ApiError | null>(null);

  const reportActionError = (action: string, err: unknown) => {
    console.error(`Inspection line ${String(line.line_no)}: ${action} failed`, err);
    setActionError(toApiError(err));
  };

  // Calculate graded pieces (excluding DMT_SHORT_QTY / SHORT_QTY behavior)
  let totalGraded = 0;
  let shortQtyDiscrepancy = 0;
  let shortQtyRuleText: string | null = null;
  let hasMercuryHazard = false;
  let hazardQty = 0;

  for (const opt of line.condition_options) {
    const qty = allocations[opt.code] || 0;
    if (opt.code === 'DMT_SHORT_QTY' || opt.system_behavior === 'SHORT_QTY') {
      shortQtyDiscrepancy += qty;
      shortQtyRuleText = opt.rule_text;
    } else {
      totalGraded += qty;
    }

    if (
      opt.system_behavior === 'HAZARD' ||
      opt.code === 'PRS_BROKEN_WITH_HG' ||
      opt.code === 'EO_BODY_BROKEN_HG'
    ) {
      if (qty > 0) {
        hasMercuryHazard = true;
        hazardQty += qty;
      }
    }
  }

  const isConditionReconciled = totalGraded === line.received_qty;
  const isExtractionReconciled = packagingQty + containerQty === line.received_qty;
  const canFinaliseLineAction =
    canFinalise &&
    !isFinal &&
    isConditionReconciled &&
    isExtractionReconciled &&
    (!isEnclosedOval || fullOpeningConfirmed);

  const handleStepQty = (opt: ConditionOption, newQty: number) => {
    if (isFinal || !canInspect) return;
    if (isEnclosedOval && !fullOpeningConfirmed) return;

    const currentQty = allocations[opt.code] || 0;
    // If increasing and option is not allowed (NO / CONDITIONAL) and going from 0 to >0, warn
    if (
      newQty > currentQty &&
      currentQty === 0 &&
      (opt.allowed_status === 'NO' || opt.allowed_status === 'CONDITIONAL')
    ) {
      setPendingOption(opt);
      setPendingQty(newQty);
      return;
    }

    setAllocations((prev) => ({ ...prev, [opt.code]: Math.max(0, newQty) }));
  };

  const handleToggleFullOpening = (confirmed: boolean) => {
    setFullOpeningConfirmed(confirmed);
    if (!confirmed) {
      // Disabling or unchecking clears/blocks EO conditions (G-06, BR-14)
      const cleared: Record<string, number> = {};
      for (const opt of line.condition_options) {
        cleared[opt.code] = 0;
      }
      setAllocations(cleared);
    }
  };

  const buildPayload = (): InspectionDraftIn => {
    const allocList = line.condition_options
      .map((opt) => ({
        condition_code: opt.code,
        qty: allocations[opt.code] || 0,
      }))
      .filter((a) => a.qty > 0);

    return {
      full_opening_confirmed: fullOpeningConfirmed,
      allocations: allocList,
      extraction: {
        primary_type: primaryType,
        packaging_qty: packagingQty,
        container_qty: containerQty,
      },
    };
  };

  const handleSave = async () => {
    setSubmitting(true);
    setActionError(null);
    try {
      await onSaveDraft(line.gs_item_id, buildPayload());
    } catch (err) {
      reportActionError('save draft', err);
    } finally {
      setSubmitting(false);
    }
  };

  const handleFinalise = async () => {
    setSubmitting(true);
    setActionError(null);
    try {
      // Save draft first then finalise
      await onSaveDraft(line.gs_item_id, buildPayload());
      await onFinaliseLine(line.gs_item_id);
    } catch (err) {
      reportActionError('finalise line', err);
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmReopen = async () => {
    if (!reopenReason.trim()) return;
    setSubmitting(true);
    setActionError(null);
    try {
      await onReopenLine(line.gs_item_id, reopenReason.trim());
      setReopenOpen(false);
      setReopenReason('');
    } catch (err) {
      reportActionError('reopen line', err);
    } finally {
      setSubmitting(false);
    }
  };

  const accent = isFinal
    ? 'border-l-success'
    : hasMercuryHazard
      ? 'border-l-danger'
      : 'border-l-brand-600';

  return (
    <Card
      as="div"
      data-testid="inspection-line"
      data-line-no={line.line_no}
      className={cn('flex flex-col gap-4 border-l-4 p-4 sm:p-5', accent)}
    >
      {/* Line Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-xs bg-sunken px-2 py-0.5 text-sm font-bold text-ink-900">
              Line {line.line_no}
            </span>
            <Badge variant="info">{line.category_code}</Badge>
            <span className="break-words font-display text-body font-bold text-ink-950">
              {line.product_code} — {line.product_name}
            </span>
          </div>

          <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm text-foreground-muted">
            <span>
              Documented: <strong className="text-ink-900">{line.documented_qty}</strong>
            </span>
            <span>
              Received: <strong className="text-ink-900">{line.received_qty}</strong>
            </span>
            {line.short_qty > 0 && (
              <span className="font-semibold text-warning-fg">Short: {line.short_qty}</span>
            )}
            {line.excess_qty > 0 && (
              <span className="font-semibold text-brand-700">Excess: +{line.excess_qty}</span>
            )}
          </div>
        </div>

        {/* Status Chip */}
        <div className="flex items-center gap-2">
          {isFinal ? (
            <Badge variant="success">
              <CheckCircle2 size={14} aria-hidden="true" /> Finalised
            </Badge>
          ) : (
            <Badge variant="warning">{line.inspection_status || 'Draft'}</Badge>
          )}
          {line.reopened_at && (
            <Badge variant="neutral" title={line.reopen_reason || 'Reopened by RM'}>
              Reopened
            </Badge>
          )}
        </div>
      </div>

      {/* Hazard Banner if any mercury hazard is selected */}
      {hasMercuryHazard && <HazardBanner hazardQty={hazardQty} />}

      {/* Enclosed Oval protocol lock */}
      {isEnclosedOval && (
        <EnclosedOvalToggle
          idPrefix={`line-${line.gs_item_id}`}
          confirmed={fullOpeningConfirmed}
          disabled={isFinal || !canInspect}
          onChange={handleToggleFullOpening}
        />
      )}

      {/* Condition allocations grid */}
      <div className="flex flex-col gap-2">
        <div className="text-sm font-semibold text-ink-800">
          Product Condition Grading (
          {line.category_code === 'DMT'
            ? '8 Conditions'
            : line.category_code === 'PRISMATIC'
              ? '3 Conditions'
              : '4 Conditions'}
          ):
        </div>

        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,17.5rem),1fr))] gap-3">
          {line.condition_options.map((opt) => {
            const isShortDiscrepancy =
              opt.code === 'DMT_SHORT_QTY' || opt.system_behavior === 'SHORT_QTY';
            const isHazard =
              opt.system_behavior === 'HAZARD' ||
              opt.code === 'PRS_BROKEN_WITH_HG' ||
              opt.code === 'EO_BODY_BROKEN_HG';
            const isLocked = isEnclosedOval && !fullOpeningConfirmed;
            const currentQty = allocations[opt.code] || 0;

            return (
              <div
                key={opt.code}
                className={cn(
                  'flex flex-wrap items-center justify-between gap-2 rounded-card border px-3.5 py-2.5',
                  isHazard
                    ? 'border-danger-border bg-danger-soft'
                    : isShortDiscrepancy
                      ? 'border-dashed border-border-strong bg-raised'
                      : 'border-border bg-surface',
                  isLocked && 'opacity-60',
                )}
              >
                <div className="flex min-w-0 flex-1 basis-32 flex-col">
                  <div className="flex items-center gap-1.5">
                    <span className="break-words text-sm font-semibold text-ink-900">
                      {opt.label}
                    </span>
                    {isHazard && (
                      <ShieldAlert size={14} className="shrink-0 text-danger" aria-hidden="true" />
                    )}
                  </div>
                  {opt.rule_text && (
                    <span className="text-xs text-foreground-muted">{opt.rule_text}</span>
                  )}
                  {opt.allowed_status !== 'YES' && (
                    <span
                      className={cn(
                        'text-xs font-semibold',
                        opt.allowed_status === 'NO' ? 'text-danger-fg' : 'text-warning-fg',
                      )}
                    >
                      {opt.allowed_status === 'NO' ? 'Not Allowed (Segregated)' : 'Conditional'}
                    </span>
                  )}
                </div>

                {/* Stepper kept hand-built: its accessible names ("Decrease X" / "X quantity" /
                    "Increase X") and its unbounded + / typed input differ from the kit QtyStepper. */}
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    className="btn--icon"
                    disabled={isFinal || !canInspect || isLocked || currentQty <= 0}
                    onClick={() => {
                      handleStepQty(opt, currentQty - 1);
                    }}
                    aria-label={`Decrease ${opt.label}`}
                  >
                    <Minus size={16} aria-hidden="true" />
                  </Button>
                  <input
                    type="number"
                    inputMode="numeric"
                    min={0}
                    value={currentQty}
                    aria-label={`${opt.label} quantity`}
                    disabled={isFinal || !canInspect || isLocked}
                    onChange={(e) => {
                      handleStepQty(opt, Math.max(0, parseInt(e.target.value, 10) || 0));
                    }}
                    className="h-11 w-14 rounded-control border border-border-strong bg-surface px-1 text-center font-mono text-sm font-semibold tabular-nums text-ink-950 outline-none transition-shadow focus:border-brand-600 focus:shadow-focus disabled:cursor-not-allowed disabled:bg-sunken"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    className="btn--icon"
                    disabled={isFinal || !canInspect || isLocked}
                    onClick={() => {
                      handleStepQty(opt, currentQty + 1);
                    }}
                    aria-label={`Increase ${opt.label}`}
                  >
                    <Plus size={16} aria-hidden="true" />
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Quantity Reconciliation Meter */}
      <QuantityReconciliationMeter
        receivedQty={line.received_qty}
        gradedQty={totalGraded}
        shortQtyDiscrepancy={shortQtyDiscrepancy}
        shortQtyRuleText={shortQtyRuleText}
      />

      {/* Extraction Section */}
      <ExtractionSection
        idPrefix={`line-${line.gs_item_id}`}
        primaryType={primaryType}
        packagingQty={packagingQty}
        containerQty={containerQty}
        targetQty={line.received_qty}
        disabled={isFinal || !canInspect}
        onPrimaryTypeChange={setPrimaryType}
        onPackagingQtyChange={setPackagingQty}
        onContainerQtyChange={setContainerQty}
      />

      {/* Rejections list (if finalised and rejections were recorded) */}
      {line.rejections.length > 0 && (
        <div className="rounded-card border border-danger-border bg-danger-soft px-4 py-3 text-sm text-danger-fg">
          <div className="mb-1 font-bold">Rejections & Segregated Lots Recorded:</div>
          <ul className="m-0 pl-5">
            {line.rejections.map((rej) => (
              <li key={rej.id} className="break-words">
                <strong>{rej.qty} pcs</strong> — {rej.condition_code} &rarr;{' '}
                <span className="font-semibold">{rej.disposition}</span>{' '}
                {rej.hazard && <span className="font-bold text-danger">(MERCURY HAZARD)</span>}
              </li>
            ))}
          </ul>
        </div>
      )}

      {actionError && !reopenOpen && (
        <ErrorState error={actionError} title="Inspection action failed" />
      )}

      {/* Action Footer */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
        <div className="text-xs text-foreground-muted">
          {line.inspected_by_name && <span>Inspected by {line.inspected_by_name}</span>}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!isFinal && canInspect && (
            <>
              <Button
                type="button"
                variant="outline"
                disabled={submitting}
                leftIcon={<Save size={16} aria-hidden="true" />}
                onClick={() => {
                  void handleSave();
                }}
              >
                Save Draft
              </Button>
              <Button
                type="button"
                variant="primary"
                disabled={submitting || !canFinaliseLineAction}
                leftIcon={<CheckCircle2 size={16} aria-hidden="true" />}
                onClick={() => {
                  void handleFinalise();
                }}
                title={
                  !isConditionReconciled
                    ? 'Condition graded pieces must equal received qty'
                    : !isExtractionReconciled
                      ? 'Extraction packaging + container must equal received qty'
                      : undefined
                }
              >
                Finalise Line
              </Button>
            </>
          )}

          {isFinal && canReopen && (
            <Button
              type="button"
              variant="outline"
              disabled={submitting}
              leftIcon={<RotateCcw size={16} aria-hidden="true" />}
              onClick={() => {
                setReopenOpen(true);
              }}
            >
              Reopen Inspection
            </Button>
          )}
        </div>
      </div>

      {/* Not Allowed Modal */}
      <NotAllowedModal
        isOpen={Boolean(pendingOption)}
        option={pendingOption}
        onConfirm={() => {
          if (pendingOption) {
            setAllocations((prev) => ({ ...prev, [pendingOption.code]: pendingQty }));
          }
          setPendingOption(null);
        }}
        onCancel={() => {
          setPendingOption(null);
        }}
      />

      {/* Reopen Inspection Modal: kept hand-built (same h3, no Escape / backdrop close as before). */}
      {reopenOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="reopen-title"
          className="fixed inset-0 z-[1000] flex items-center justify-center bg-ink-950/55 p-4"
        >
          <div className="flex max-h-[90dvh] w-full max-w-[460px] flex-col gap-4 overflow-y-auto rounded-dialog border border-border bg-surface p-6 shadow-elev-md">
            <div className="flex items-center gap-2">
              <AlertTriangle size={22} className="shrink-0 text-warning" aria-hidden="true" />
              <h3
                id="reopen-title"
                className="m-0 font-display text-lg font-bold leading-snug text-ink-950"
              >
                Reopen Inspection for Line {line.line_no}
              </h3>
            </div>

            <p className="m-0 text-sm leading-snug text-ink-700">
              Reopening this line will cancel its finalised status, reverse segregated stock
              movements with compensating ledger entries, and reopen the inspection task for the
              verifier.
            </p>

            <div>
              <label
                htmlFor="reopen-reason-input"
                className="mb-1 block text-xs font-semibold text-ink-800"
              >
                Reopen Reason (Mandatory):
              </label>
              <Textarea
                id="reopen-reason-input"
                rows={3}
                value={reopenReason}
                onChange={(e) => {
                  setReopenReason(e.target.value);
                }}
                placeholder="Reason for reopening inspection..."
              />
            </div>

            {actionError && <ErrorState error={actionError} title="Could not reopen the line" />}

            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setReopenOpen(false);
                }}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="danger"
                disabled={!reopenReason.trim() || submitting}
                onClick={() => {
                  void handleConfirmReopen();
                }}
              >
                Reopen Line
              </Button>
            </div>
          </div>
        </div>
      )}
    </Card>
  );
};
