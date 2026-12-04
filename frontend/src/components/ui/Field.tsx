import React, { useId } from 'react';

import { cn } from '@/lib/utils';

export interface FieldControlProps {
  id: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
  'aria-required'?: boolean;
  required?: boolean;
}

export interface FieldProps {
  label: React.ReactNode;
  /** Render the control with the wiring props (id, aria-describedby, aria-invalid …). */
  children: (control: FieldControlProps) => React.ReactNode;
  /** Use this id instead of a generated one (keep existing #field-* ids, test hooks). */
  id?: string;
  required?: boolean;
  hint?: React.ReactNode;
  error?: React.ReactNode;
  /** Character counter shown under the control. */
  counter?: { value: number; max: number };
  className?: string;
}

/**
 * Form field (DEC-79 kit): label, required marker (announced as "required"), hint, error
 * (role=alert) and counter, wired to the control by id / aria-describedby. Wraps Input / Select /
 * Textarea / AsyncCombobox or any native control.
 */
export const Field: React.FC<FieldProps> = ({
  label,
  children,
  id: idProp,
  required = false,
  hint,
  error,
  counter,
  className,
}) => {
  const gen = useId();
  const id = idProp ?? `field${gen.replace(/:/g, '')}`;
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [errorId, hintId].filter(Boolean).join(' ') || undefined;
  return (
    <div className={cn('kit-field flex min-w-0 flex-col gap-1.5', className)}>
      <label htmlFor={id} className="text-sm font-medium text-ink-800">
        {label}
        {required ? (
          <span className="ml-0.5 text-danger" aria-label="required">
            *
          </span>
        ) : null}
      </label>
      {children({
        id,
        ...(describedBy ? { 'aria-describedby': describedBy } : {}),
        ...(error ? { 'aria-invalid': true } : {}),
        ...(required ? { required: true, 'aria-required': true } : {}),
      })}
      {error || hint || counter ? (
        <div className="flex items-start justify-between gap-3 text-[0.8125rem]">
          <div className="min-w-0">
            {error ? (
              <p id={errorId} role="alert" className="m-0 text-danger-fg">
                {error}
              </p>
            ) : null}
            {hint ? (
              <p id={hintId} className="m-0 text-foreground-muted">
                {hint}
              </p>
            ) : null}
          </div>
          {counter ? (
            <span
              className={cn(
                'shrink-0 tabular-nums',
                counter.value > counter.max ? 'text-danger-fg' : 'text-foreground-muted',
              )}
            >
              {counter.value}/{counter.max}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
};
