import type { ReactNode } from 'react';
import { ArrowLeft } from 'lucide-react';

import { ActionMenu, type ActionMenuGroup } from '@/components/ui/ActionMenu';
import { Button } from '@/components/ui/Button';
import { cn } from '@/lib/utils';

export interface PageHeaderProps {
  title: ReactNode;
  subtitle?: ReactNode;
  /** Right-hand actions (at most one primary; others non-primary). Kept for existing screens. */
  actions?: ReactNode;
  /** Back link above the title (screen-provided text, e.g. "Goods slips"). */
  back?: { label: string; onClick: () => void };
  /** Module icon in an accent tile (colour from data-module, DEC-79 §3.3). */
  icon?: ReactNode;
  /** Row under the title: status badge, mono document number, dates … */
  meta?: ReactNode;
  /** Overflow actions shown in an ActionMenu after `actions`. */
  menu?: { label: string; groups: ActionMenuGroup[] };
  /** Record pages: the header sticks to the top while scrolling. */
  sticky?: boolean;
  className?: string;
}

/**
 * Page header (DEC-79 kit; change plan Phase 10): optional back link + module icon, h1 title,
 * subtitle / meta, actions + overflow menu. Wraps on 360 px phones. Keeps the class hooks
 * `page-header`, `page__title`, `page__subtitle`, `page-header__actions`.
 */
export function PageHeader({
  title,
  subtitle,
  actions,
  back,
  icon,
  meta,
  menu,
  sticky = false,
  className,
}: PageHeaderProps) {
  return (
    <div
      className={cn(
        'page-header',
        sticky &&
          'kit-page-header--sticky sticky top-0 z-20 -mx-4 bg-canvas/90 px-4 pt-2 backdrop-blur-md sm:mx-0 sm:px-0',
        className,
      )}
    >
      {/* Basis 18rem: on phones the actions wrap under the title instead of squeezing it. */}
      <div className="flex min-w-0 flex-[1_1_18rem] flex-col gap-1">
        {back ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={back.onClick}
            leftIcon={<ArrowLeft size={16} aria-hidden="true" />}
            className="-ml-2 self-start text-foreground-muted"
          >
            {back.label}
          </Button>
        ) : null}
        <div className="flex min-w-0 items-start gap-3">
          {icon ? (
            <span
              className="mt-0.5 hidden h-10 w-10 shrink-0 place-items-center rounded-control bg-module-soft text-module sm:grid"
              aria-hidden="true"
            >
              {icon}
            </span>
          ) : null}
          <div className="min-w-0">
            <h1 className="page__title">{title}</h1>
            {subtitle ? <p className="page__subtitle">{subtitle}</p> : null}
            {meta ? (
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-foreground-muted">
                {meta}
              </div>
            ) : null}
          </div>
        </div>
      </div>
      {actions || menu ? (
        <div className="page-header__actions">
          {actions}
          {menu ? <ActionMenu label={menu.label} groups={menu.groups} /> : null}
        </div>
      ) : null}
    </div>
  );
}
