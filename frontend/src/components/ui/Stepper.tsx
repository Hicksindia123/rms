import React from 'react';
import { Check } from 'lucide-react';

import { cn } from '@/lib/utils';

export interface StepItem {
  id: string;
  label: React.ReactNode;
  /** Optional one-line description (desktop only). */
  hint?: React.ReactNode;
}

/**
 * Stepper (DEC-79 kit) for guided workspaces (archetype F). Desktop (≥ 640 px): horizontal steps
 * with done / current / upcoming states. Phones: compact "Step n of N" + current label + progress.
 * `current` is the 0-based index of the active step; steps before it are done.
 */
export const Stepper: React.FC<{
  steps: StepItem[];
  current: number;
  label?: string;
  className?: string;
}> = ({ steps, current, label = 'Progress', className }) => {
  const total = steps.length;
  const idx = Math.min(Math.max(current, 0), Math.max(total - 1, 0));
  const pct = total > 1 ? (idx / (total - 1)) * 100 : 100;
  return (
    <nav aria-label={label} className={cn('kit-stepper', className)}>
      {/* phones */}
      <div className="sm:hidden">
        <p className="m-0 flex items-baseline justify-between gap-2 text-sm">
          <span className="font-semibold text-ink-900">{steps[idx]?.label}</span>
          <span className="shrink-0 text-xs font-medium tabular-nums text-foreground-muted">
            Step {idx + 1} of {total}
          </span>
        </p>
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-ink-100" aria-hidden="true">
          <div
            className="h-full rounded-full bg-module transition-[width] duration-200"
            // dynamic geometry: computed fill width (DEC-79 §9.3 item 9)
            style={{ width: `${String(Math.max(pct, 100 / Math.max(total, 1)))}%` }}
          />
        </div>
      </div>
      {/* desktop */}
      <ol className="m-0 hidden list-none items-start gap-2 p-0 sm:flex">
        {steps.map((s, i) => {
          const state = i < idx ? 'done' : i === idx ? 'current' : 'upcoming';
          return (
            <li
              key={s.id}
              aria-current={state === 'current' ? 'step' : undefined}
              className="flex min-w-0 flex-1 items-start gap-2.5"
            >
              <span
                className={cn(
                  'grid h-7 w-7 shrink-0 place-items-center rounded-full border text-xs font-bold tabular-nums',
                  state === 'done' && 'border-module bg-module text-primary-foreground',
                  state === 'current' && 'border-module bg-module-soft text-module',
                  state === 'upcoming' && 'border-border-strong bg-surface text-foreground-muted',
                )}
              >
                {state === 'done' ? (
                  <>
                    <Check size={14} aria-hidden="true" />
                    <span className="sr-only">done</span>
                  </>
                ) : (
                  i + 1
                )}
              </span>
              <span className="min-w-0 pt-0.5">
                <span
                  className={cn(
                    'block truncate text-sm',
                    state === 'upcoming' ? 'text-foreground-muted' : 'font-semibold text-ink-900',
                  )}
                >
                  {s.label}
                </span>
                {s.hint ? (
                  <span className="block truncate text-xs text-foreground-muted">{s.hint}</span>
                ) : null}
              </span>
              {i < total - 1 ? (
                <span
                  aria-hidden="true"
                  className={cn(
                    'mt-3.5 hidden h-px min-w-[1rem] flex-1 lg:block',
                    i < idx ? 'bg-module' : 'bg-border-strong',
                  )}
                />
              ) : null}
            </li>
          );
        })}
      </ol>
    </nav>
  );
};
