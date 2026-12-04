import React from 'react';

import { cn } from '@/lib/utils';

/**
 * The ONE sticky action bar (DEC-79 kit; replaces `.sticky-submit` and the hand-made bars). It
 * sticks to the bottom of the page CONTENT (position: sticky), so on desktop it never runs under
 * the sidebar; on phones it sits above the bottom navigation (`--bottom-bar-h`, tokens.css) and
 * the safe area. Left: progress / summary; right: actions (primary last, full width on phones).
 */
export const StickyActionBar: React.FC<{
  summary?: React.ReactNode;
  children: React.ReactNode;
  /** Accessible name (e.g. "Unboxing actions"). */
  label?: string;
  className?: string;
}> = ({ summary, children, label = 'Actions', className }) => (
  <div
    role="region"
    aria-label={label}
    className={cn(
      'kit-sticky-bar no-print sticky z-30 -mx-4 mt-6 border-t border-border bg-surface/90 px-4 py-3 shadow-[0_-8px_24px_-16px_hsl(var(--shadow-color)/0.35)] backdrop-blur-md sm:mx-0 sm:rounded-card sm:border sm:px-4',
      'bottom-[calc(var(--bottom-bar-h)+env(safe-area-inset-bottom))]',
      className,
    )}
  >
    <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
      {summary ? <div className="min-w-0 text-sm text-ink-700">{summary}</div> : <span />}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center [&>*]:w-full sm:[&>*]:w-auto">
        {children}
      </div>
    </div>
  </div>
);
