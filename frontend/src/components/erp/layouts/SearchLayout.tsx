import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

import { PageFrame } from './PageFrame';

export interface SearchLayoutProps {
  header: ReactNode;
  /** The search form (input + submit / scan). */
  search: ReactNode;
  /** Filter chips under the search field. */
  filters?: ReactNode;
  /** Direct-match hero card. */
  hero?: ReactNode;
  /** Grouped results (ResultGroup …), empty / error / loading states. */
  children: ReactNode;
}

/** Archetype J: Search results (DEC-79 §5). Search form, chips, direct-match hero, grouped results. */
export function SearchLayout({ header, search, filters, hero, children }: SearchLayoutProps) {
  return (
    <PageFrame width="default" data-testid="layout-search">
      {header}
      <div className="flex flex-col gap-3 rounded-card border border-border bg-surface p-3 shadow-elev-sm sm:p-4">
        {search}
        {filters ? <div className="flex flex-wrap gap-2">{filters}</div> : null}
      </div>
      {hero}
      {children}
    </PageFrame>
  );
}

/** One result group: heading with count, then its rows (in a card). */
export function ResultGroup({
  id,
  title,
  count,
  className,
  children,
}: {
  id: string;
  title: ReactNode;
  count?: number;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={id} className={cn('flex flex-col gap-2', className)}>
      <h2
        id={id}
        className="m-0 flex items-center gap-2 text-overline uppercase text-foreground-muted"
      >
        <span>{title}</span>
        {count !== undefined ? (
          <span className="rounded-full bg-raised px-2 py-0.5 tabular-nums text-ink-700">
            {count}
          </span>
        ) : null}
      </h2>
      {children}
    </section>
  );
}
