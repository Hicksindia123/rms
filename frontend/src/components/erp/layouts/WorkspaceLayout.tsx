import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

import { PageFrame } from './PageFrame';

export interface WorkspaceLayoutProps {
  header: ReactNode;
  /** Stepper / progress (horizontal on desktop, compact on phones). */
  stepper?: ReactNode;
  notice?: ReactNode;
  /** The focused task sections. */
  children: ReactNode;
  /** Context panel (documents, evidence, summary): a sticky side column from 1024 px, under the task below. */
  aside?: ReactNode;
  asideLabel?: string;
  /** ONE StickyActionBar with the progress summary + Back / Next / Submit. */
  actionBar?: ReactNode;
  /** Test hook on the page root (default `layout-workspace`). */
  testId?: string;
}

/**
 * Archetype F: Guided workspace (DEC-79 §5). Stepper on top, focused task sections, a context
 * side panel on desktop that moves under the task on phones, and one sticky action bar.
 */
export function WorkspaceLayout({
  header,
  stepper,
  notice,
  children,
  aside,
  asideLabel = 'Context',
  actionBar,
  testId = 'layout-workspace',
}: WorkspaceLayoutProps) {
  return (
    <PageFrame width="wide" data-testid={testId}>
      {header}
      {stepper}
      {notice}
      <div
        className={cn(
          'grid min-w-0 grid-cols-1 gap-5',
          aside ? 'lg:grid-cols-[minmax(0,1fr)_320px] xl:grid-cols-[minmax(0,1fr)_360px]' : '',
        )}
      >
        <div className="flex min-w-0 flex-col gap-4">{children}</div>
        {aside ? (
          <aside
            aria-label={asideLabel}
            className="flex min-w-0 flex-col gap-4 lg:sticky lg:top-4 lg:self-start"
          >
            {aside}
          </aside>
        ) : null}
      </div>
      {actionBar}
    </PageFrame>
  );
}
