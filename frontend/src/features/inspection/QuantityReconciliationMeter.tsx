import React from 'react';
import { CheckCircle2, AlertTriangle, AlertCircle, Info } from 'lucide-react';
import { Meter } from '@/components/ui';
import { cn } from '@/lib/utils';

interface QuantityReconciliationMeterProps {
  receivedQty: number;
  gradedQty: number;
  shortQtyDiscrepancy?: number;
  shortQtyRuleText?: string | null;
}

export const QuantityReconciliationMeter: React.FC<QuantityReconciliationMeterProps> = ({
  receivedQty,
  gradedQty,
  shortQtyDiscrepancy = 0,
  shortQtyRuleText,
}) => {
  const diff = gradedQty - receivedQty;
  const isMatch = diff === 0;
  const isUnder = diff < 0;
  const isOver = diff > 0;

  // Tones follow the kit Meter: balanced = success, under = warning, over = danger.
  const box = isMatch
    ? 'border-success-border bg-success-soft'
    : isUnder
      ? 'border-warning-border bg-warning-soft'
      : 'border-danger-border bg-danger-soft';
  const fg = isMatch ? 'text-success-fg' : isUnder ? 'text-warning-fg' : 'text-danger-fg';

  const percentage =
    receivedQty > 0 ? Math.min(100, Math.round((gradedQty / receivedQty) * 100)) : 0;
  const allocatedText = `${String(percentage)}% allocated`;

  const statusText = isMatch
    ? `Reconciled: ${String(gradedQty)} / ${String(receivedQty)} pieces graded`
    : isUnder
      ? `Under-allocated: ${String(gradedQty)} / ${String(receivedQty)} (${String(Math.abs(diff))} remaining)`
      : `Over-allocated: ${String(gradedQty)} / ${String(receivedQty)} (+${String(diff)} pieces over)`;

  return (
    <div className={cn('flex flex-col gap-2 rounded-card border px-4 py-3', box)}>
      <div className="flex items-start gap-2">
        <span className={cn('mt-0.5 shrink-0', fg)}>
          {isMatch && <CheckCircle2 size={18} aria-hidden="true" />}
          {isUnder && <AlertTriangle size={18} aria-hidden="true" />}
          {isOver && <AlertCircle size={18} aria-hidden="true" />}
        </span>
        <Meter
          className="min-w-0 flex-1 [&>div:first-child]:flex-wrap [&>div:first-child>span:first-child]:font-semibold"
          value={gradedQty}
          target={receivedQty}
          label={statusText}
          stateText={{ balanced: allocatedText, under: allocatedText, over: allocatedText }}
        />
      </div>

      {shortQtyDiscrepancy > 0 && (
        <div className="mt-1 flex items-center gap-2 border-t border-dashed border-border-strong pt-2 text-xs text-foreground-muted">
          <Info size={14} className="shrink-0 text-brand-600" aria-hidden="true" />
          <span>
            <strong>Documented Shortage:</strong> {shortQtyDiscrepancy} pcs noted.{' '}
            {shortQtyRuleText ||
              'Documented shortage; does not count against physical received pieces.'}
          </span>
        </div>
      )}
    </div>
  );
};
