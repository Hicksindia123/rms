import type { ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';

import { cn } from '@/lib/utils';

import { PageFrame } from './PageFrame';

export interface QueueLayoutProps {
  header: ReactNode;
  /** Filters (SegmentedControl / FilterBar) and search. */
  toolbar?: ReactNode;
  /** Notices between the toolbar and the list. */
  notice?: ReactNode;
  children: ReactNode;
  /** Test hook on the page root (default `layout-queue`). */
  testId?: string;
}

/**
 * Archetype C: Queue / Inbox (DEC-79 §5). Header, filter + search toolbar, then a list of rich
 * row cards (QueueList + QueueRowCard) or a dense table on desktop.
 */
export function QueueLayout({
  header,
  toolbar,
  notice,
  children,
  testId = 'layout-queue',
}: QueueLayoutProps) {
  return (
    <PageFrame width="default" data-testid={testId}>
      {header}
      {toolbar ? (
        <div className="flex flex-col gap-3 rounded-card border border-border bg-surface p-3 shadow-elev-sm sm:flex-row sm:flex-wrap sm:items-center">
          {toolbar}
        </div>
      ) : null}
      {notice}
      {children}
    </PageFrame>
  );
}

export function QueueList({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <ul aria-label={label} className={cn('m-0 flex list-none flex-col gap-2 p-0', className)}>
      {children}
    </ul>
  );
}

export interface QueueRowCardProps {
  /** Document number (mono). */
  docNo: ReactNode;
  /** Main line (party). */
  title?: ReactNode;
  /** Secondary line (station, counts …). */
  meta?: ReactNode;
  /** Chips on the document line (status badge, age / SLA chip …). */
  badges?: ReactNode;
  /** Right-hand actions; when absent and `onOpen` is set, the whole card is the button. */
  actions?: ReactNode;
  onOpen?: () => void;
  /** Accessible name of the open button (e.g. "Open GS-2026-0001"). */
  openLabel?: string;
  /** Urgency stripe on the left edge. */
  tone?: 'normal' | 'warning' | 'danger';
  className?: string;
  'data-testid'?: string;
}

const STRIPE = {
  normal: 'before:bg-transparent',
  warning: 'before:bg-warning',
  danger: 'before:bg-danger',
} as const;

/** One queue row: doc number, party, meta, chips, and the open action (44 px targets). */
export function QueueRowCard({
  docNo,
  title,
  meta,
  badges,
  actions,
  onOpen,
  openLabel,
  tone = 'normal',
  className,
  ...rest
}: QueueRowCardProps) {
  const body = (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <span className="break-all font-mono text-sm font-semibold text-ink-950">{docNo}</span>
        {badges}
      </div>
      {title ? <span className="text-sm font-medium text-ink-800">{title}</span> : null}
      {meta ? <span className="text-sm text-foreground-muted">{meta}</span> : null}
    </div>
  );
  return (
    <li
      className={cn(
        'relative overflow-hidden rounded-card border border-border bg-surface shadow-xs transition-[border-color,box-shadow] duration-150 hover:border-border-strong hover:shadow-elev-sm',
        "before:absolute before:inset-y-0 before:left-0 before:w-1 before:content-['']",
        STRIPE[tone],
        className,
      )}
      {...rest}
    >
      {actions || !onOpen ? (
        <div className="flex flex-col gap-3 p-3 pl-4 sm:flex-row sm:items-center sm:p-4 sm:pl-5">
          {body}
          {actions ? (
            <div className="flex flex-wrap items-center gap-2 sm:shrink-0 sm:justify-end">
              {actions}
            </div>
          ) : null}
        </div>
      ) : (
        <button
          type="button"
          onClick={onOpen}
          aria-label={openLabel}
          className="flex min-h-[44px] w-full items-center gap-3 border-0 bg-transparent p-3 pl-4 text-left focus-visible:shadow-focus focus-visible:outline-none sm:p-4 sm:pl-5"
        >
          {body}
          <ChevronRight size={18} aria-hidden="true" className="shrink-0 text-foreground-muted" />
        </button>
      )}
    </li>
  );
}
