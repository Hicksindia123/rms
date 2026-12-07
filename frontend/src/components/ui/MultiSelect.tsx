import React from 'react';
import { clsx } from 'clsx';
import { Badge } from './Badge';

export interface MultiSelectOption {
  value: string;
  label: string;
  disabled?: boolean | undefined;
  allowed_status?: ('YES' | 'NO' | 'CONDITIONAL') | undefined;
  rule_text?: string | null | undefined;
}

export interface MultiSelectProps {
  name: string;
  options: MultiSelectOption[];
  value?: string[] | undefined;
  onChange?: ((value: string[]) => void) | undefined;
  error?: string | undefined;
  helperText?: string | undefined;
  id?: string | undefined;
  disabled?: boolean | undefined;
}

export const MultiSelect: React.FC<MultiSelectProps> = ({
  name,
  options,
  value = [],
  onChange,
  error,
  helperText,
  id,
  disabled = false,
}) => {
  const handleToggle = (optValue: string) => {
    if (disabled) return;
    const current = new Set(value);
    if (current.has(optValue)) {
      current.delete(optValue);
    } else {
      current.add(optValue);
    }
    onChange?.(Array.from(current));
  };

  return (
    <div className="form-control-wrapper" id={id}>
      <div className="multiselect-list flex max-h-[220px] flex-col gap-1.5 overflow-y-auto rounded-md border border-border bg-surface p-2">
        {options.map((opt) => {
          const isChecked = value.includes(opt.value);
          const isOptDisabled = disabled || opt.disabled;

          return (
            <label
              key={opt.value}
              className={clsx(
                'flex items-center gap-2 rounded-sm px-2 py-1.5',
                isChecked ? 'bg-brand-50' : 'bg-transparent',
                isOptDisabled ? 'cursor-not-allowed' : 'cursor-pointer',
              )}
            >
              <input
                type="checkbox"
                name={name}
                value={opt.value}
                checked={isChecked}
                disabled={isOptDisabled}
                onChange={() => {
                  handleToggle(opt.value);
                }}
                className="min-h-[1.125rem] min-w-[1.125rem]"
              />
              <span className="flex-1 text-sm">{opt.label}</span>
              {opt.allowed_status === 'NO' && <Badge variant="danger">Not allowed</Badge>}
              {opt.allowed_status === 'CONDITIONAL' && <Badge variant="warning">Conditional</Badge>}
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
