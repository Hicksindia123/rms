import React from 'react';

import { cn } from '@/lib/utils';

export interface CardProps extends React.HTMLAttributes<HTMLElement> {
  /** Top accent strip in the page's module colour (data-module, DEC-79 §3.3). */
  accent?: boolean;
  /** Clickable card: hover lift + focus ring (put the click target inside, e.g. a button). */
  interactive?: boolean;
  as?: 'section' | 'article' | 'div';
}

/** Surface card (DEC-79 kit). Keeps the `card` class hook. */
export const Card: React.FC<CardProps> = ({
  accent = false,
  interactive = false,
  as: Tag = 'section',
  className,
  children,
  ...props
}) => (
  <Tag
    className={cn(
      'kit-card relative rounded-card border border-border bg-surface shadow-elev-sm',
      accent && 'kit-card--accent',
      interactive &&
        'transition-[box-shadow,transform,border-color] duration-150 ease-out hover:-translate-y-px hover:border-border-strong hover:shadow-elev-md focus-within:shadow-focus motion-reduce:transition-none motion-reduce:hover:translate-y-0',
      className,
    )}
    {...props}
  >
    {children}
  </Tag>
);

export interface CardHeaderProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'title'> {
  title: React.ReactNode;
  /** Heading level of the title (default h2). */
  level?: 2 | 3;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
  icon?: React.ReactNode;
}

export const CardHeader: React.FC<CardHeaderProps> = ({
  title,
  level = 2,
  subtitle,
  actions,
  icon,
  className,
  ...props
}) => {
  const H = level === 2 ? 'h2' : 'h3';
  return (
    <div
      className={cn(
        'flex flex-wrap items-start justify-between gap-3 px-4 pt-4 sm:px-5 sm:pt-5',
        className,
      )}
      {...props}
    >
      <div className="flex min-w-0 items-start gap-3">
        {icon ? (
          <span
            className="grid h-9 w-9 shrink-0 place-items-center rounded-control bg-module-soft text-module"
            aria-hidden="true"
          >
            {icon}
          </span>
        ) : null}
        <div className="min-w-0">
          <H className="m-0 font-display text-h3 font-semibold text-ink-950">{title}</H>
          {subtitle ? <p className="m-0 mt-0.5 text-sm text-foreground-muted">{subtitle}</p> : null}
        </div>
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
};

export const CardSection: React.FC<React.HTMLAttributes<HTMLDivElement>> = ({
  className,
  ...props
}) => <div className={cn('px-4 py-4 sm:px-5', className)} {...props} />;

export const CardFooter: React.FC<React.HTMLAttributes<HTMLDivElement>> = ({
  className,
  ...props
}) => (
  <div
    className={cn(
      'flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3 text-xs text-foreground-muted sm:px-5',
      className,
    )}
    {...props}
  />
);
