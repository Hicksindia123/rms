import type { ReactNode } from 'react';

import { Card } from '@/components/ui';

interface PendencyRowCardProps {
  /** Details column (badges, item, reason, ageing, resolution note). */
  children: ReactNode;
  /** Right-hand row actions (View Goods Slip / Clear Pendency). */
  actions?: ReactNode;
  'data-testid'?: string;
}

/**
 * One pendency (BP) item as a row card (DEC-79 §5): shared by the Pendency register and the GS
 * Pendency tab. Presentational only; the screens own the data and handlers.
 */
export function PendencyRowCard({ children, actions, ...rest }: PendencyRowCardProps) {
  return (
    <Card as="div" className="flex flex-wrap items-start justify-between gap-4 p-4" {...rest}>
      <div className="flex min-w-0 flex-[1_1_18rem] flex-col gap-1.5">{children}</div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </Card>
  );
}

/** The cleared-pendency resolution note under a row (success accent on the left). */
export function PendencyResolutionNote({ children }: { children: ReactNode }) {
  return (
    <div className="mt-2 rounded-r-control border-l-[3px] border-success bg-raised px-3 py-2 text-sm text-ink-800">
      {children}
    </div>
  );
}
