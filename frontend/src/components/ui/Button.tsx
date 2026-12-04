import React from 'react';

import { cn } from '@/lib/utils';

export type ButtonVariant =
  'primary' | 'secondary' | 'danger' | 'danger-soft' | 'ghost' | 'outline' | 'link';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  isLoading?: boolean;
  /** Icon before / after the label (decorative: give the button a text label or aria-label). */
  leftIcon?: React.ReactNode;
  rightIcon?: React.ReactNode;
}

/**
 * Button (DEC-79 kit). Emits only the class hooks `btn btn--{variant} btn--{size}` (tests and
 * hand-written screens use them); every style lives in styles/components.css (single source).
 * While loading it is disabled, shows a spinner and sets aria-busy.
 */
export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      className,
      variant = 'secondary',
      size = 'md',
      isLoading = false,
      leftIcon,
      rightIcon,
      disabled,
      children,
      ...props
    },
    ref,
  ) => (
    <button
      ref={ref}
      disabled={disabled || isLoading}
      aria-busy={isLoading || undefined}
      className={cn(
        'btn',
        `btn--${variant}`,
        `btn--${size}`,
        isLoading && 'btn--loading',
        className,
      )}
      {...props}
    >
      {isLoading ? <span className="btn__spinner" aria-hidden="true" /> : leftIcon}
      {children}
      {rightIcon}
    </button>
  ),
);
Button.displayName = 'Button';

export interface IconButtonProps extends Omit<ButtonProps, 'leftIcon' | 'rightIcon' | 'children'> {
  /** Required accessible name (the button shows only the icon). */
  'aria-label': string;
  icon: React.ReactNode;
}

/** Square icon-only button; `title` defaults to the aria-label so mouse users get a hint. */
export const IconButton = React.forwardRef<HTMLButtonElement, IconButtonProps>(
  ({ icon, className, variant = 'ghost', title, ...props }, ref) => (
    <Button
      ref={ref}
      variant={variant}
      className={cn('btn--icon', className)}
      title={title ?? props['aria-label']}
      {...props}
    >
      {icon}
    </Button>
  ),
);
IconButton.displayName = 'IconButton';
