import React from 'react';

import { cn } from '@/lib/utils';

import { CopyButton } from './CopyButton';

export interface KeyValueItem {
  /** Stable key (defaults to the label when it is a string). */
  id?: string;
  label: React.ReactNode;
  value: React.ReactNode;
  /** Monospace value (document numbers, codes, request ids). */
  mono?: boolean;
  /** Text to copy; shows a copy button next to the value. */
  copy?: string;
  /** Spans the whole row. */
  full?: boolean;
}

const COLS: Record<1 | 2 | 3 | 4, string> = {
  1: 'grid-cols-1',
  2: 'grid-cols-1 sm:grid-cols-2',
  3: 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3',
  4: 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-4',
};

/** Label / value pairs as a responsive <dl> (DEC-79 kit; replaces `.kv` and ad-hoc dl grids). */
export const KeyValueGrid: React.FC<{
  items: KeyValueItem[];
  cols?: 1 | 2 | 3 | 4;
  className?: string;
}> = ({ items, cols = 2, className }) => (
  <dl className={cn('kit-kv m-0 grid gap-x-6 gap-y-4', COLS[cols], className)}>
    {items.map((it, i) => (
      <div
        key={it.id ?? (typeof it.label === 'string' ? it.label : String(i))}
        className={cn('min-w-0', it.full && 'sm:col-span-full')}
      >
        <dt className="text-overline uppercase text-foreground-muted">{it.label}</dt>
        <dd
          className={cn(
            'm-0 mt-1 flex min-w-0 items-center gap-1.5 break-words text-body text-ink-900',
            it.mono && 'font-mono text-sm',
          )}
        >
          <span className="min-w-0">{it.value}</span>
          {it.copy ? <CopyButton value={it.copy} label={`Copy ${it.copy}`} /> : null}
        </dd>
      </div>
    ))}
  </dl>
);
