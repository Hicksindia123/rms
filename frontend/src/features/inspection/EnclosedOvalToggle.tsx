import React from 'react';
import { Lock, Unlock } from 'lucide-react';
import { cn } from '@/lib/utils';

interface EnclosedOvalToggleProps {
  /** Unique per line card so the label binds to its own checkbox. */
  idPrefix: string;
  confirmed: boolean;
  disabled?: boolean;
  onChange: (confirmed: boolean) => void;
}

export const EnclosedOvalToggle: React.FC<EnclosedOvalToggleProps> = ({
  idPrefix,
  confirmed,
  disabled = false,
  onChange,
}) => {
  return (
    <div
      className={cn(
        'flex items-center justify-between gap-3 rounded-card border px-4 py-3 transition-colors',
        confirmed
          ? 'border-success-border bg-success-soft text-success-fg'
          : 'border-warning-border bg-warning-soft text-warning-fg',
      )}
    >
      <div className="flex min-w-0 items-center gap-3">
        {confirmed ? (
          <Unlock size={20} className="shrink-0 text-success" aria-hidden="true" />
        ) : (
          <Lock size={20} className="shrink-0 text-warning" aria-hidden="true" />
        )}
        <div className="flex min-w-0 flex-col">
          <label
            htmlFor={`${idPrefix}-eo-full-opening`}
            className={cn(
              'text-sm font-semibold',
              disabled ? 'cursor-not-allowed' : 'cursor-pointer',
            )}
          >
            Enclosed Oval Protocol: Full Opening Confirmation
          </label>
          <span className="text-xs">
            {confirmed
              ? 'Complete unboxing and visual verification confirmed. Condition grading unlocked.'
              : 'Protocol requirement: You must confirm full opening of the enclosed oval thermometer casing before grading.'}
          </span>
        </div>
      </div>

      {/* 44 px touch target around the native checkbox (label also toggles it). */}
      <div className="grid min-h-[44px] min-w-[44px] shrink-0 place-items-center">
        <input
          id={`${idPrefix}-eo-full-opening`}
          type="checkbox"
          checked={confirmed}
          disabled={disabled}
          onChange={(e) => {
            onChange(e.target.checked);
          }}
          className={cn(
            'h-5 w-5 accent-brand-600',
            disabled ? 'cursor-not-allowed' : 'cursor-pointer',
          )}
          aria-label="Confirm Enclosed Oval full opening"
        />
      </div>
    </div>
  );
};
