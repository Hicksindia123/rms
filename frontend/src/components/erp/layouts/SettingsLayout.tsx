import type { ReactNode } from 'react';

import { Card } from '@/components/ui/Card';
import { cn } from '@/lib/utils';

import { PageFrame } from './PageFrame';

export interface SettingsSection {
  id: string;
  label: string;
  icon?: ReactNode;
  count?: number;
}

export interface SettingsLayoutProps {
  header: ReactNode;
  sections: SettingsSection[];
  active: string;
  onSelect: (id: string) => void;
  /** Accessible name of the section navigation. */
  navLabel?: string;
  notice?: ReactNode;
  children: ReactNode;
}

/**
 * Archetype G: Settings / admin console (DEC-79 §5). Two panes from 1024 px: a section list on
 * the left, stacked setting cards on the right. Phones get the sections as a scrollable row of
 * 44 px pills above the content (ARIA tabs, so the content is the tab panel).
 */
export function SettingsLayout({
  header,
  sections,
  active,
  onSelect,
  navLabel = 'Settings sections',
  notice,
  children,
}: SettingsLayoutProps) {
  return (
    <PageFrame width="default" data-testid="layout-settings">
      {header}
      {notice}
      <div className="grid min-w-0 grid-cols-1 gap-5 lg:grid-cols-[248px_minmax(0,1fr)]">
        <div
          role="tablist"
          aria-label={navLabel}
          aria-orientation="vertical"
          className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1 lg:sticky lg:top-4 lg:mx-0 lg:flex-col lg:self-start lg:overflow-visible lg:px-0"
          onKeyDown={(e) => {
            const i = sections.findIndex((s) => s.id === active);
            const next =
              e.key === 'ArrowDown' || e.key === 'ArrowRight'
                ? sections[(i + 1) % sections.length]
                : e.key === 'ArrowUp' || e.key === 'ArrowLeft'
                  ? sections[(i - 1 + sections.length) % sections.length]
                  : undefined;
            if (next) {
              e.preventDefault();
              onSelect(next.id);
              document.getElementById(`settings-tab-${next.id}`)?.focus();
            }
          }}
        >
          {sections.map((s) => {
            const selected = s.id === active;
            return (
              <button
                key={s.id}
                id={`settings-tab-${s.id}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls="settings-panel"
                tabIndex={selected ? 0 : -1}
                onClick={() => {
                  onSelect(s.id);
                }}
                className={cn(
                  'flex min-h-[44px] shrink-0 items-center gap-2 whitespace-nowrap rounded-control border px-3 py-2 text-left lg:whitespace-normal text-sm font-medium transition-colors duration-150 focus-visible:shadow-focus focus-visible:outline-none',
                  selected
                    ? 'border-brand-200 bg-brand-50 text-brand-800'
                    : 'border-transparent bg-transparent text-ink-700 hover:bg-raised hover:text-ink-950',
                )}
              >
                {s.icon ? (
                  <span aria-hidden="true" className="shrink-0">
                    {s.icon}
                  </span>
                ) : null}
                <span className="flex-1">{s.label}</span>
                {s.count !== undefined ? (
                  <span className="rounded-full bg-raised px-2 text-xs tabular-nums text-ink-700">
                    {s.count}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
        <div
          id="settings-panel"
          role="tabpanel"
          aria-labelledby={`settings-tab-${active}`}
          className="flex min-w-0 flex-col gap-4"
        >
          {children}
        </div>
      </div>
    </PageFrame>
  );
}

export interface SettingCardProps {
  title: ReactNode;
  description?: ReactNode;
  /** Small tag before the title (e.g. the DEC id a provisional rule comes from). */
  tag?: ReactNode;
  /** The control(s): toggle, input, value. */
  children?: ReactNode;
  /** Footer (Save bar, hint) shown under the control. */
  footer?: ReactNode;
  className?: string;
  'data-testid'?: string;
}

/** One setting: title + description on the left, control on the right (stacked on phones). */
export function SettingCard({
  title,
  description,
  tag,
  children,
  footer,
  className,
  ...rest
}: SettingCardProps) {
  return (
    <Card as="article" className={cn('p-4 sm:p-5', className)} {...rest}>
      <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between md:gap-6">
        <div className="min-w-0 flex-1">
          <h3 className="m-0 flex flex-wrap items-center gap-2 text-body font-semibold text-ink-950">
            {tag}
            <span className="break-words">{title}</span>
          </h3>
          {description ? (
            <p className="m-0 mt-1 text-sm text-foreground-muted">{description}</p>
          ) : null}
        </div>
        {children ? <div className="min-w-0 md:max-w-[50%] md:shrink-0">{children}</div> : null}
      </div>
      {footer ? <div className="mt-4 border-t border-border pt-3">{footer}</div> : null}
    </Card>
  );
}
