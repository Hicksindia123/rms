import type { ReactNode } from 'react';

import { PageFrame } from './PageFrame';

export interface RecordHubLayoutProps {
  /** Sticky compact PageHeader (doc no, status, party, primary next step + ActionMenu). */
  header: ReactNode;
  /** Notices (errors, hazard callouts) under the header. */
  notice?: ReactNode;
  /** Horizontal tabs (Overview / Items / … / Activity). */
  tabs?: ReactNode;
  /** Main column. */
  children: ReactNode;
  /** Right rail from 1280 px (status timeline, documents, approval stamp); stacks below on smaller screens. */
  rail?: ReactNode;
}

/**
 * Archetype E: Record hub (DEC-79 §5). Sticky header, tabs, two-column body: main content and a
 * right rail at ≥ 1280 px that stacks under the main column below that.
 */
export function RecordHubLayout({ header, notice, tabs, children, rail }: RecordHubLayoutProps) {
  return (
    <PageFrame width="wide" data-testid="layout-record">
      {header}
      {notice}
      {tabs}
      {rail ? (
        <div className="grid min-w-0 grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
          <div className="flex min-w-0 flex-col gap-4">{children}</div>
          <aside aria-label="Record summary" className="flex min-w-0 flex-col gap-4">
            {rail}
          </aside>
        </div>
      ) : (
        <div className="flex min-w-0 flex-col gap-4">{children}</div>
      )}
    </PageFrame>
  );
}
