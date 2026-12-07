import React from 'react';

import { cn } from '@/lib/utils';

import { CopyButton } from './CopyButton';

/** Document number / code / request id in monospace, optionally copyable. */
export const MonoId: React.FC<{ value: string; copy?: boolean; className?: string }> = ({
  value,
  copy = false,
  className,
}) => (
  <span className={cn('kit-mono inline-flex items-center gap-1 font-mono text-[0.9em]', className)}>
    <span>{value}</span>
    {copy ? <CopyButton value={value} label={`Copy ${value}`} /> : null}
  </span>
);

/** Keyboard key hint (e.g. Ctrl K). */
export const Kbd: React.FC<{ children: React.ReactNode; className?: string }> = ({
  children,
  className,
}) => (
  <kbd
    className={cn(
      'kit-kbd inline-flex min-w-[1.5rem] items-center justify-center rounded-chip border border-border-strong border-b-2 bg-surface px-1.5 font-mono text-[0.6875rem] font-semibold leading-5 text-ink-600',
      className,
    )}
  >
    {children}
  </kbd>
);

/** Initials avatar (no external images): the name's first two initials on a brand tint. */
export const Avatar: React.FC<{ name: string; size?: 'sm' | 'md' | 'lg'; className?: string }> = ({
  name,
  size = 'md',
  className,
}) => {
  const initials =
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase() ?? '')
      .join('') || '?';
  const dim = { sm: 'h-7 w-7 text-[0.6875rem]', md: 'h-9 w-9 text-xs', lg: 'h-12 w-12 text-sm' }[
    size
  ];
  return (
    <span
      role="img"
      aria-label={name}
      className={cn(
        'kit-avatar inline-grid shrink-0 place-items-center rounded-full bg-brand-100 font-semibold text-brand-700',
        dim,
        className,
      )}
    >
      <span aria-hidden="true">{initials}</span>
    </span>
  );
};

const BAR_TONE = {
  brand: 'bg-brand-600',
  success: 'bg-success',
  warning: 'bg-warning',
  danger: 'bg-danger',
  module: 'bg-module',
} as const;

/** Determinate progress bar (role=progressbar). */
export const Progress: React.FC<{
  value: number;
  max?: number;
  label: string;
  tone?: keyof typeof BAR_TONE;
  className?: string;
}> = ({ value, max = 100, label, tone = 'brand', className }) => {
  const pct = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={value}
      className={cn('kit-progress h-2 w-full overflow-hidden rounded-full bg-ink-100', className)}
    >
      <div
        className={cn('h-full rounded-full transition-[width] duration-200', BAR_TONE[tone])}
        // dynamic geometry: computed fill width (DEC-79 §9.3 item 9)
        style={{ width: `${String(pct)}%` }}
      />
    </div>
  );
};

export type MeterState = 'balanced' | 'under' | 'over';

/**
 * Reconciliation meter: how much of a target is accounted for, with a clear state —
 * balanced (= target, success), under (< target, warning), over (> target, danger).
 */
export const Meter: React.FC<{
  value: number;
  target: number;
  label: string;
  /** Text per state (from the screen; e.g. "3 pcs left"). */
  stateText?: Partial<Record<MeterState, React.ReactNode>>;
  className?: string;
}> = ({ value, target, label, stateText, className }) => {
  const state: MeterState = value === target ? 'balanced' : value < target ? 'under' : 'over';
  const tone = { balanced: 'success', under: 'warning', over: 'danger' } as const;
  const text = { balanced: 'text-success-fg', under: 'text-warning-fg', over: 'text-danger-fg' };
  const pct = target > 0 ? Math.min(100, (value / target) * 100) : value > 0 ? 100 : 0;
  return (
    <div className={cn('kit-meter', className)} data-state={state}>
      <div className="mb-1.5 flex items-baseline justify-between gap-2 text-sm">
        <span className="font-medium text-ink-700">{label}</span>
        <span className={cn('font-semibold tabular-nums', text[state])}>
          {value} / {target}
          {stateText?.[state] ? (
            <span className="ml-1.5 font-medium">{stateText[state]}</span>
          ) : null}
        </span>
      </div>
      <meter
        className="sr-only"
        min={0}
        max={Math.max(target, value, 1)}
        value={value}
        aria-label={label}
      />
      <div className="h-2 w-full overflow-hidden rounded-full bg-ink-100" aria-hidden="true">
        <div
          className={cn(
            'h-full rounded-full transition-[width] duration-200',
            BAR_TONE[tone[state]],
          )}
          // dynamic geometry: computed fill width (DEC-79 §9.3 item 9)
          style={{ width: `${String(pct)}%` }}
        />
      </div>
    </div>
  );
};
