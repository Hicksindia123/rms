import React from 'react';
import { ArrowDownRight, ArrowUpRight } from 'lucide-react';

import { cn } from '@/lib/utils';

export type StatTone = 'brand' | 'success' | 'warning' | 'danger' | 'info' | 'neutral' | 'module';

const ACCENT: Record<StatTone, string> = {
  brand: 'before:bg-brand-600',
  success: 'before:bg-success',
  warning: 'before:bg-warning',
  danger: 'before:bg-danger',
  info: 'before:bg-info',
  neutral: 'before:bg-ink-300',
  module: 'before:bg-module',
};

export interface StatTileProps {
  label: React.ReactNode;
  value: React.ReactNode;
  hint?: React.ReactNode;
  /** Change vs a previous period; `good` decides the colour (a drop can be good). */
  delta?: { value: React.ReactNode; direction: 'up' | 'down'; good: boolean };
  tone?: StatTone;
  /** Tiny trend line (values left to right). */
  sparkline?: number[];
  /** Makes the tile a link / button (keyboard reachable, focus ring). */
  href?: string;
  onClick?: () => void;
  className?: string;
}

function Sparkline({ values }: { values: number[] }) {
  if (values.length < 2) return null;
  const max = Math.max(...values);
  const min = Math.min(...values);
  const span = max - min || 1;
  const pts = values
    .map(
      (v, i) =>
        `${String((i / (values.length - 1)) * 100)},${String(28 - ((v - min) / span) * 26)}`,
    )
    .join(' ');
  return (
    <svg viewBox="0 0 100 30" className="h-8 w-24 text-module" aria-hidden="true">
      <polyline
        points={pts}
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        vectorEffect="non-scaling-stroke"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** KPI tile (DEC-79 kit): display-font tabular value, label, hint / delta, accent strip. */
export const StatTile: React.FC<StatTileProps> = ({
  label,
  value,
  hint,
  delta,
  tone = 'brand',
  sparkline,
  href,
  onClick,
  className,
}) => {
  const body = (
    <>
      <span className="text-sm font-medium text-foreground-muted">{label}</span>
      <span className="mt-1 flex items-end justify-between gap-3">
        <span className="font-display text-[1.75rem] font-bold leading-none tracking-tight tabular-nums text-ink-950">
          {value}
        </span>
        {sparkline ? <Sparkline values={sparkline} /> : null}
      </span>
      {delta || hint ? (
        <span className="mt-2 flex flex-wrap items-center gap-2 text-xs text-foreground-muted">
          {delta ? (
            <span
              className={cn(
                'inline-flex items-center gap-0.5 font-semibold tabular-nums',
                delta.good ? 'text-success-fg' : 'text-danger-fg',
              )}
            >
              {delta.direction === 'up' ? (
                <ArrowUpRight size={14} aria-hidden="true" />
              ) : (
                <ArrowDownRight size={14} aria-hidden="true" />
              )}
              {delta.value}
            </span>
          ) : null}
          {hint ? <span>{hint}</span> : null}
        </span>
      ) : null}
    </>
  );
  const cls = cn(
    'kit-stat relative flex flex-col overflow-hidden rounded-card border border-border bg-surface p-4 pt-5 text-left shadow-elev-sm',
    'before:absolute before:inset-x-0 before:top-0 before:h-1 before:content-[""]',
    ACCENT[tone],
    (href ?? onClick) &&
      'no-underline transition-[box-shadow,transform] duration-150 hover:-translate-y-px hover:shadow-elev-md focus-visible:shadow-focus focus-visible:outline-none motion-reduce:transition-none',
    className,
  );
  if (href) {
    return (
      <a href={href} className={cls}>
        {body}
      </a>
    );
  }
  if (onClick) {
    return (
      <button type="button" onClick={onClick} className={cn(cls, 'w-full font-[inherit]')}>
        {body}
      </button>
    );
  }
  return <div className={cls}>{body}</div>;
};

/** Alias (plan §4.3 names both). */
export const KpiCard = StatTile;
