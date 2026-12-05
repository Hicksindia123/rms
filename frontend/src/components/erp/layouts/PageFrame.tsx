import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

/** Content widths per archetype (DEC-79 §4.4): narrow 720 · default 1200 · wide 1440 · full. */
export type FrameWidth = 'narrow' | 'default' | 'wide' | 'full';

const WIDTH: Record<FrameWidth, string> = {
  narrow: 'max-w-[720px]',
  default: 'max-w-[1200px]',
  wide: 'max-w-[1440px]',
  full: 'max-w-none',
};

export interface PageFrameProps {
  width?: FrameWidth;
  /** Vertical rhythm between the page's blocks. */
  gap?: 'sm' | 'md' | 'lg';
  className?: string;
  children: ReactNode;
  'data-testid'?: string;
}

/**
 * Page frame shared by every archetype template: centred column with the archetype's max width
 * and a consistent vertical gap. Uses its own `page-frame` hook: the legacy `.page` rule caps the
 * width at 1100 px and, being unlayered CSS after the utilities, would override the archetype width.
 */
export function PageFrame({
  width = 'default',
  gap = 'md',
  className,
  children,
  ...rest
}: PageFrameProps) {
  return (
    <div
      className={cn(
        'page-frame mx-auto flex w-full min-w-0 flex-col',
        WIDTH[width],
        gap === 'sm' && 'gap-3',
        gap === 'md' && 'gap-4 sm:gap-5',
        gap === 'lg' && 'gap-6 sm:gap-8',
        className,
      )}
      {...rest}
    >
      {children}
    </div>
  );
}

/** A titled block inside a template (h2 + optional count / actions), used by several archetypes. */
export function SectionHeading({
  id,
  title,
  count,
  extra,
  className,
}: {
  id?: string;
  title: ReactNode;
  count?: ReactNode;
  extra?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-wrap items-center justify-between gap-2', className)}>
      <h2
        id={id}
        className="m-0 flex items-center gap-2 font-display text-h3 font-semibold text-ink-950"
      >
        <span>{title}</span>
        {count !== undefined ? (
          <span className="inline-flex min-w-[1.5rem] items-center justify-center rounded-full bg-module-soft px-2 py-0.5 text-xs font-semibold tabular-nums text-ink-800">
            {count}
          </span>
        ) : null}
      </h2>
      {extra ? <div className="flex flex-wrap items-center gap-2">{extra}</div> : null}
    </div>
  );
}
