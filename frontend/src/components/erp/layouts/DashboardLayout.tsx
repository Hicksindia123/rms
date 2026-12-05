import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

import { PageFrame } from './PageFrame';

export interface DashboardLayoutProps {
  /** PageHeader (or another header block). */
  header: ReactNode;
  /** Controls row under the header (role switch, refresh time …). */
  toolbar?: ReactNode;
  children: ReactNode;
}

/** Archetype B: Dashboard (bento) (DEC-79 §5). Header, toolbar, then a BentoGrid of widgets. */
export function DashboardLayout({ header, toolbar, children }: DashboardLayoutProps) {
  return (
    <PageFrame width="wide" data-testid="layout-dashboard">
      {header}
      {toolbar ? <div className="flex flex-wrap items-center gap-3">{toolbar}</div> : null}
      {children}
    </PageFrame>
  );
}

/** 12-column bento grid: 1 column on phones, 6 on tablets, 12 from 1280 px. */
export function BentoGrid({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div
      className={cn(
        'grid grid-cols-1 gap-4 md:grid-cols-6 xl:grid-cols-12 [grid-auto-flow:row_dense]',
        className,
      )}
    >
      {children}
    </div>
  );
}
