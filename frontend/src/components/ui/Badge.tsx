import React from 'react';

import { cn } from '@/lib/utils';
import { statusTone, type StatusDomain, type StatusTone } from '@/lib/statusTone';

export type BadgeVariant =
  'default' | 'success' | 'danger' | 'warning' | 'info' | 'neutral' | 'purple' | 'pending';

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  variant?: BadgeVariant;
  dot?: boolean;
}

/** Badge (DEC-79 kit): class hooks `badge badge--{variant}`; styles in styles/components.css. */
export const Badge: React.FC<BadgeProps> = ({
  className,
  variant = 'default',
  dot = false,
  children,
  ...props
}) => (
  <span className={cn('badge', `badge--${variant}`, className)} {...props}>
    {dot ? <span className="badge__dot" aria-hidden="true" /> : null}
    {children}
  </span>
);

const TONE_TO_VARIANT: Record<StatusTone, BadgeVariant> = {
  neutral: 'neutral',
  info: 'info',
  success: 'success',
  warning: 'warning',
  danger: 'danger',
  pending: 'pending',
};

export interface StatusBadgeProps extends Omit<BadgeProps, 'variant' | 'children'> {
  domain: StatusDomain;
  /** Status CODE (decides the tone, src/lib/statusTone.ts). */
  status: string;
  /** Label from the API / DB configuration (never derived from the code here). */
  label: React.ReactNode;
}

/** Status pill: tone from the code, text from configuration. */
export const StatusBadge: React.FC<StatusBadgeProps> = ({ domain, status, label, ...props }) => (
  <Badge variant={TONE_TO_VARIANT[statusTone(domain, status)]} data-status={status} {...props}>
    {label}
  </Badge>
);
