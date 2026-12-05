import type { ReactNode } from 'react';

import { PageFrame } from './PageFrame';

export interface RegisterLayoutProps {
  header: ReactNode;
  /** Search, FilterBar, saved filters, export … */
  toolbar?: ReactNode;
  notice?: ReactNode;
  /** The DataView / table. */
  children: ReactNode;
  /** Totals / pagination row under the table. */
  footer?: ReactNode;
}

/** Archetype D: Register / data table (DEC-79 §5). Header, toolbar, table, footer. */
export function RegisterLayout({ header, toolbar, notice, children, footer }: RegisterLayoutProps) {
  return (
    <PageFrame width="wide" data-testid="layout-register">
      {header}
      {toolbar ? <div className="flex flex-col gap-3">{toolbar}</div> : null}
      {notice}
      <div className="min-w-0">{children}</div>
      {footer ? <div className="flex flex-wrap items-center gap-3">{footer}</div> : null}
    </PageFrame>
  );
}
