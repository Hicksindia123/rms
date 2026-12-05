import type { ReactNode } from 'react';

import { PageFrame } from './PageFrame';

export interface HomeLayoutProps {
  /** The page h1 (screen text, e.g. "My Work"). */
  title: ReactNode;
  /** Small line above the title (greeting / date). */
  overline?: ReactNode;
  subtitle?: ReactNode;
  /** Full-width notices under the header (e.g. an audit banner). */
  banner?: ReactNode;
  /** KPI strip (StatTile row). */
  kpis?: ReactNode;
  children: ReactNode;
}

/**
 * Archetype A: Home / Today (DEC-79 §5). Greeting header, optional KPI strip, then the screen's
 * own sections ("next up" journey cards, grouped task lists).
 */
export function HomeLayout({ title, overline, subtitle, banner, kpis, children }: HomeLayoutProps) {
  return (
    <PageFrame width="default" gap="lg" data-testid="layout-home">
      <header className="flex flex-col gap-1">
        {overline ? (
          <p className="m-0 text-overline uppercase text-foreground-muted">{overline}</p>
        ) : null}
        <h1 className="page__title">{title}</h1>
        {subtitle ? <p className="m-0 text-sm text-foreground-muted">{subtitle}</p> : null}
      </header>
      {banner}
      {kpis ? (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4" data-testid="home-kpis">
          {kpis}
        </div>
      ) : null}
      {children}
    </PageFrame>
  );
}
