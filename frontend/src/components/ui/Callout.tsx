import React from 'react';
import { AlertTriangle, CheckCircle2, Info, OctagonAlert, Lightbulb } from 'lucide-react';

import { cn } from '@/lib/utils';

export type CalloutTone = 'info' | 'success' | 'warning' | 'danger' | 'neutral';

const TONE: Record<CalloutTone, { box: string; icon: React.ReactNode }> = {
  info: {
    box: 'border-info-border bg-info-soft text-info-fg',
    icon: <Info size={18} aria-hidden="true" />,
  },
  success: {
    box: 'border-success-border bg-success-soft text-success-fg',
    icon: <CheckCircle2 size={18} aria-hidden="true" />,
  },
  warning: {
    box: 'border-warning-border bg-warning-soft text-warning-fg',
    icon: <AlertTriangle size={18} aria-hidden="true" />,
  },
  danger: {
    box: 'border-danger-border bg-danger-soft text-danger-fg',
    icon: <OctagonAlert size={18} aria-hidden="true" />,
  },
  neutral: {
    box: 'border-border bg-raised text-ink-700',
    icon: <Lightbulb size={18} aria-hidden="true" />,
  },
};

export interface CalloutProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'title'> {
  tone?: CalloutTone;
  title?: React.ReactNode;
  /** Replace the tone icon (pass null for none). */
  icon?: React.ReactNode;
  actions?: React.ReactNode;
}

/**
 * Inline message box (DEC-79 kit): replaces `.banner*` and ad-hoc coloured boxes. Static by
 * default; pass role="alert" / role="status" when the content appears in response to an action.
 * Text colours are the tone's `fg` (>= 4.5:1 on its soft background).
 */
export const Callout: React.FC<CalloutProps> = ({
  tone = 'info',
  title,
  icon,
  actions,
  className,
  children,
  ...props
}) => (
  <div
    className={cn(
      'kit-callout flex gap-3 rounded-card border px-4 py-3 text-sm leading-relaxed',
      TONE[tone].box,
      className,
    )}
    {...props}
  >
    {icon === null ? null : <span className="mt-0.5 shrink-0">{icon ?? TONE[tone].icon}</span>}
    <div className="min-w-0 flex-1">
      {title ? <p className="m-0 font-semibold">{title}</p> : null}
      {children ? <div className={cn(title ? 'mt-0.5' : '')}>{children}</div> : null}
      {actions ? <div className="mt-2.5 flex flex-wrap gap-2">{actions}</div> : null}
    </div>
  </div>
);
