import React from 'react';
import { Minus, Plus } from 'lucide-react';

import { cn } from '@/lib/utils';

export interface QtyStepperProps {
  value: number;
  max: number;
  min?: number;
  onChange: (value: number) => void;
  /** Accessible name of the number field (e.g. "Allowed pieces, item 1"). */
  label: string;
  disabled?: boolean;
  tone?: 'brand' | 'success' | 'danger' | 'warning';
  /** `lg` = 56 px targets for warehouse screens (gloves, scanners). */
  size?: 'md' | 'lg';
  className?: string;
}

const TONE: Record<NonNullable<QtyStepperProps['tone']>, string> = {
  brand: 'focus-within:border-brand-500 focus-within:ring-brand-500/25',
  success: 'focus-within:border-success focus-within:ring-success/25',
  danger: 'focus-within:border-danger focus-within:ring-danger/25',
  warning: 'focus-within:border-warning focus-within:ring-warning/25',
};

/** Touch-friendly quantity input (DEC-79 kit: the ONE stepper): − / number / + with 44 px (or
 * 56 px) targets, clamped to [min, max]. */
export const QtyStepper: React.FC<QtyStepperProps> = ({
  value,
  max,
  min = 0,
  onChange,
  label,
  disabled = false,
  tone = 'brand',
  size = 'md',
  className,
}) => {
  const clamp = (n: number) => Math.max(min, Math.min(max, n));
  const dim = size === 'lg' ? 'h-14 w-14' : 'h-11 w-11';
  const btn = cn(
    'grid shrink-0 place-items-center text-ink-500 transition-colors hover:bg-raised hover:text-ink-900 active:bg-ink-100 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:bg-brand-50',
    dim,
  );
  return (
    <div
      className={cn(
        'qty-stepper inline-flex items-center overflow-hidden rounded-control border border-border-strong bg-surface shadow-xs ring-0 transition-shadow focus-within:ring-4',
        TONE[tone],
        disabled && 'opacity-60',
        className,
      )}
    >
      <button
        type="button"
        className={btn}
        aria-label={`Decrease ${label}`}
        disabled={disabled || value <= min}
        onClick={() => {
          onChange(clamp(value - 1));
        }}
      >
        <Minus className="h-4 w-4" aria-hidden="true" />
      </button>
      <input
        type="number"
        inputMode="numeric"
        aria-label={label}
        min={min}
        max={max}
        value={value}
        disabled={disabled}
        onChange={(e) => {
          const n = parseInt(e.target.value, 10);
          onChange(clamp(isNaN(n) ? min : n));
        }}
        className={cn(
          'border-0 bg-transparent text-center font-mono font-semibold tabular-nums text-ink-950 outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none',
          size === 'lg' ? 'h-14 w-16 text-lg' : 'h-11 w-14 text-base',
        )}
      />
      <button
        type="button"
        className={btn}
        aria-label={`Increase ${label}`}
        disabled={disabled || value >= max}
        onClick={() => {
          onChange(clamp(value + 1));
        }}
      >
        <Plus className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
};
