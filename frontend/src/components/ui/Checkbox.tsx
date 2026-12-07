import React from 'react';
import { clsx } from 'clsx';

export interface CheckboxProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'> {
  label: React.ReactNode;
  error?: string | undefined;
  helperText?: string | undefined;
}

export const Checkbox = React.forwardRef<HTMLInputElement, CheckboxProps>(
  ({ className, label, error, helperText, id, ...props }, ref) => {
    return (
      <div className="form-control-wrapper">
        <label
          htmlFor={id}
          className={clsx(
            'checkbox-label flex items-start gap-2.5',
            props.disabled ? 'cursor-not-allowed' : 'cursor-pointer',
            className,
          )}
        >
          <input
            ref={ref}
            type="checkbox"
            id={id}
            className={clsx(
              'checkbox-input mt-[0.15rem] min-h-5 min-w-5',
              props.disabled ? 'cursor-not-allowed' : 'cursor-pointer',
            )}
            aria-invalid={error ? 'true' : 'false'}
            {...props}
          />
          <span className="text-body text-foreground">{label}</span>
        </label>
        {error ? (
          <p className="form-control__error" role="alert">
            {error}
          </p>
        ) : helperText ? (
          <p className="form-control__helper">{helperText}</p>
        ) : null}
      </div>
    );
  },
);

Checkbox.displayName = 'Checkbox';
