import React from 'react';
import { clsx } from 'clsx';
import { Badge } from './Badge';

export interface RadioOption {
  value: string;
  label: string;
  disabled?: boolean | undefined;
  allowed_status?: ('YES' | 'NO' | 'CONDITIONAL') | undefined;
  rule_text?: string | null | undefined;
}

export interface RadioGroupProps {
  name: string;
  options: RadioOption[];
  value?: string | undefined;
  onChange?: ((value: string) => void) | undefined;
  error?: string | undefined;
  helperText?: string | undefined;
  id?: string | undefined;
  disabled?: boolean | undefined;
}

export const RadioGroup: React.FC<RadioGroupProps> = ({
  name,
  options,
  value,
  onChange,
  error,
  helperText,
  id,
  disabled = false,
}) => {
  return (
    <div
      className="form-control-wrapper"
      id={id}
      role="radiogroup"
      aria-invalid={error ? 'true' : 'false'}
    >
      {/* space-y-2 + gap-2 together reproduce the pre-DEC-79 option spacing exactly. */}
      <div className="flex flex-col gap-2 space-y-2">
        {options.map((opt) => {
          const isSelected = value === opt.value;
          const isOptDisabled = disabled || opt.disabled;

          return (
            <label
              key={opt.value}
              // `!` utilities: the .radio-option hook rule (styles/components.css, unlayered, loads
              // after utilities) sets gap / padding / border / radius / background / cursor.
              className={clsx(
                'radio-option !gap-2.5 !rounded-md !border-border !px-3 !py-2',
                isSelected && 'radio-option--selected !bg-brand-50',
                !isSelected && '!bg-surface',
                isOptDisabled ? 'radio-option--disabled !cursor-not-allowed' : '!cursor-pointer',
              )}
            >
              <input
                type="radio"
                name={name}
                value={opt.value}
                checked={isSelected}
                disabled={isOptDisabled}
                onChange={() => onChange?.(opt.value)}
                className="!mt-[0.2rem] min-h-5 min-w-5"
              />
              <div className="flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-body font-medium">{opt.label}</span>
                  {opt.allowed_status === 'NO' && <Badge variant="danger">Not allowed</Badge>}
                  {opt.allowed_status === 'CONDITIONAL' && (
                    <Badge variant="warning">Conditional</Badge>
                  )}
                </div>
                {opt.rule_text ? (
                  <p className="mb-0 mt-1 text-[0.8125rem] text-warning-fg">ℹ️ {opt.rule_text}</p>
                ) : null}
              </div>
            </label>
          );
        })}
      </div>

      {/* `!mt-1.5`: the .form-control__* hook rules (unlayered, load after utilities) set margin. */}
      {error ? (
        <p className="form-control__error !mt-1.5" role="alert">
          {error}
        </p>
      ) : helperText ? (
        <p className="form-control__helper !mt-1.5">{helperText}</p>
      ) : null}
    </div>
  );
};
