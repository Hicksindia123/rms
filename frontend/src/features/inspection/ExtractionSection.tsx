import React from 'react';
import { CheckCircle2, AlertCircle, Package } from 'lucide-react';
import { Badge, Input } from '@/components/ui';
import { cn } from '@/lib/utils';
import type { PrimaryExtractionType } from './types';

interface ExtractionSectionProps {
  /** Unique per line card: element ids and the radio group name must not collide. */
  idPrefix: string;
  primaryType: PrimaryExtractionType;
  packagingQty: number;
  containerQty: number;
  targetQty: number;
  disabled?: boolean;
  onPrimaryTypeChange: (type: PrimaryExtractionType) => void;
  onPackagingQtyChange: (qty: number) => void;
  onContainerQtyChange: (qty: number) => void;
}

export const ExtractionSection: React.FC<ExtractionSectionProps> = ({
  idPrefix,
  primaryType,
  packagingQty,
  containerQty,
  targetQty,
  disabled = false,
  onPrimaryTypeChange,
  onPackagingQtyChange,
  onContainerQtyChange,
}) => {
  const sum = packagingQty + containerQty;
  const isReconciled = sum === targetQty;
  const diff = sum - targetQty;

  const radioLabel = cn(
    'flex min-h-[44px] items-center gap-2 text-sm text-ink-800',
    disabled ? 'cursor-not-allowed' : 'cursor-pointer',
  );

  return (
    <div className="flex flex-col gap-3 rounded-card border border-border bg-raised px-4 py-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Package size={18} className="shrink-0 text-brand-600" aria-hidden="true" />
          <span className="text-sm font-semibold text-ink-900">Extraction Reconciliation</span>
          <span className="text-xs text-foreground-muted">(Target: {targetQty} pieces)</span>
        </div>

        <div className="flex items-center gap-1.5">
          {isReconciled ? (
            <Badge variant="success">
              <CheckCircle2 size={14} aria-hidden="true" />
              Reconciled ({sum}/{targetQty})
            </Badge>
          ) : (
            <Badge variant={diff < 0 ? 'warning' : 'danger'}>
              <AlertCircle size={14} aria-hidden="true" />
              {diff < 0 ? `${String(Math.abs(diff))} remaining` : `+${String(diff)} over target`} (
              {String(sum)}/{String(targetQty)})
            </Badge>
          )}
        </div>
      </div>

      {/* Primary extraction radio */}
      <div className="flex flex-col gap-1">
        <span className="text-xs font-semibold text-foreground-muted">
          Primary Extraction Method (Mandatory):
        </span>
        <div className="flex flex-wrap items-center gap-x-6">
          <label className={radioLabel}>
            <input
              type="radio"
              name={`${idPrefix}-primary-ext`}
              value="PACKAGING_EXTRACTED"
              checked={primaryType === 'PACKAGING_EXTRACTED'}
              disabled={disabled}
              onChange={() => {
                onPrimaryTypeChange('PACKAGING_EXTRACTED');
              }}
              className="h-4 w-4 accent-brand-600"
            />
            <span>Packaging Extracted</span>
          </label>

          <label className={radioLabel}>
            <input
              type="radio"
              name={`${idPrefix}-primary-ext`}
              value="CONTAINER_EXTRACTED"
              checked={primaryType === 'CONTAINER_EXTRACTED'}
              disabled={disabled}
              onChange={() => {
                onPrimaryTypeChange('CONTAINER_EXTRACTED');
              }}
              className="h-4 w-4 accent-brand-600"
            />
            <span>Container Extracted</span>
          </label>
        </div>
      </div>

      {/* Inputs */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="min-w-0">
          <label
            htmlFor={`${idPrefix}-packaging-qty`}
            className="mb-1 block text-xs font-semibold text-ink-800"
          >
            Packaging Qty (pieces)
          </label>
          <Input
            id={`${idPrefix}-packaging-qty`}
            type="number"
            inputMode="numeric"
            min={0}
            value={packagingQty}
            disabled={disabled}
            onChange={(e) => {
              onPackagingQtyChange(Math.max(0, parseInt(e.target.value, 10) || 0));
            }}
            className="tabular-nums"
          />
        </div>

        <div className="min-w-0">
          <label
            htmlFor={`${idPrefix}-container-qty`}
            className="mb-1 block text-xs font-semibold text-ink-800"
          >
            Container Qty (pieces)
          </label>
          <Input
            id={`${idPrefix}-container-qty`}
            type="number"
            inputMode="numeric"
            min={0}
            value={containerQty}
            disabled={disabled}
            onChange={(e) => {
              onContainerQtyChange(Math.max(0, parseInt(e.target.value, 10) || 0));
            }}
            className="tabular-nums"
          />
        </div>
      </div>
    </div>
  );
};
