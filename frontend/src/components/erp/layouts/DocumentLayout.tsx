import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

export interface DocumentLayoutProps {
  /** Toolbar buttons (Back, Print / PDF); hidden in print (`no-print`). */
  toolbar: ReactNode;
  /** The printable sheet's content. */
  children: ReactNode;
  /** Extra classes on the sheet (the screen's own print hooks, e.g. `print-doc`). */
  sheetClassName?: string;
  /** Screen-only notices above the sheet (hidden in print). */
  notice?: ReactNode;
  /** Accessible name of the sheet (e.g. "Transfer Note"). */
  sheetLabel?: string;
}

/**
 * Archetype H: Document / print (DEC-79 §5). On screen: a centred A4-proportioned paper sheet on
 * the neutral canvas with a sticky floating toolbar. In print: only the sheet, edge to edge
 * (print.css owns the page box; this template adds no print geometry of its own).
 */
export function DocumentLayout({
  toolbar,
  children,
  sheetClassName,
  notice,
  sheetLabel,
}: DocumentLayoutProps) {
  return (
    <div className="doc-layout mx-auto flex w-full max-w-[880px] flex-col gap-4 print:max-w-none print:gap-0">
      <div className="no-print sticky top-2 z-10 flex flex-wrap items-center justify-between gap-2 rounded-card border border-border bg-surface/90 p-2 shadow-elev-md backdrop-blur-md">
        {toolbar}
      </div>
      {notice ? <div className="no-print">{notice}</div> : null}
      <article
        aria-label={sheetLabel}
        className={cn(
          'doc-sheet min-w-0 overflow-x-auto rounded-sm border border-border bg-white p-4 text-ink-950 shadow-elev-md sm:p-8 md:p-10',
          'print:overflow-visible print:rounded-none print:border-0 print:p-0 print:shadow-none',
          sheetClassName,
        )}
      >
        {children}
      </article>
    </div>
  );
}
