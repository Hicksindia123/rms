import React from 'react';

import { cn } from '@/lib/utils';

export type TimelineTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger' | 'brand';

export interface TimelineItem {
  id: string;
  title: React.ReactNode;
  /** Already formatted time (screens format dates with their own helpers). */
  time?: React.ReactNode;
  /** Machine-readable timestamp for <time dateTime>. */
  dateTime?: string;
  actor?: React.ReactNode;
  description?: React.ReactNode;
  tone?: TimelineTone;
  icon?: React.ReactNode;
}

const DOT: Record<TimelineTone, string> = {
  neutral: 'bg-ink-100 text-ink-600 ring-surface',
  info: 'bg-info-soft text-info-fg ring-surface',
  success: 'bg-success-soft text-success-fg ring-surface',
  warning: 'bg-warning-soft text-warning-fg ring-surface',
  danger: 'bg-danger-soft text-danger-fg ring-surface',
  brand: 'bg-brand-50 text-brand-700 ring-surface',
};

/** Vertical activity / history timeline (DEC-79 kit): newest first is the caller's choice. */
export const Timeline: React.FC<{ items: TimelineItem[]; label?: string; className?: string }> = ({
  items,
  label,
  className,
}) => (
  <ol aria-label={label} className={cn('kit-timeline m-0 list-none p-0', className)}>
    {items.map((it, i) => (
      <li key={it.id} className="relative flex gap-3 pb-5 last:pb-0">
        {i < items.length - 1 ? (
          <span
            aria-hidden="true"
            className="absolute left-[0.9375rem] top-8 bottom-0 w-px bg-border"
          />
        ) : null}
        <span
          aria-hidden="true"
          className={cn(
            'relative z-[1] grid h-[1.875rem] w-[1.875rem] shrink-0 place-items-center rounded-full ring-4',
            DOT[it.tone ?? 'neutral'],
          )}
        >
          {it.icon ?? <span className="h-2 w-2 rounded-full bg-current" />}
        </span>
        <div className="min-w-0 flex-1 pt-1">
          <p className="m-0 text-sm font-semibold text-ink-900">{it.title}</p>
          {it.time || it.actor ? (
            <p className="m-0 mt-0.5 text-xs text-foreground-muted">
              {it.time ? <time dateTime={it.dateTime}>{it.time}</time> : null}
              {it.time && it.actor ? ' · ' : null}
              {it.actor}
            </p>
          ) : null}
          {it.description ? (
            <div className="mt-1.5 text-sm text-ink-700">{it.description}</div>
          ) : null}
        </div>
      </li>
    ))}
  </ol>
);
