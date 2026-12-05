import React, { useId, useRef } from 'react';

import { cn } from '@/lib/utils';

export interface TabItem {
  id: string;
  label: React.ReactNode;
  /** Optional count pill (e.g. open items). */
  count?: number;
  disabled?: boolean;
}

function nextEnabled(
  items: ReadonlyArray<{ disabled?: boolean | undefined }>,
  from: number,
  step: 1 | -1,
): number {
  for (let i = 1; i <= items.length; i++) {
    const idx = (from + step * i + items.length) % items.length;
    if (!items[idx]?.disabled) return idx;
  }
  return from;
}

/** Arrow / Home / End navigation for a roving-tabindex group; returns the new index or null. */
function keyTarget(
  e: React.KeyboardEvent,
  items: ReadonlyArray<{ disabled?: boolean | undefined }>,
  index: number,
  orientation: 'horizontal' | 'vertical' = 'horizontal',
): number | null {
  const prev = orientation === 'horizontal' ? 'ArrowLeft' : 'ArrowUp';
  const next = orientation === 'horizontal' ? 'ArrowRight' : 'ArrowDown';
  if (e.key === next) return nextEnabled(items, index, 1);
  if (e.key === prev) return nextEnabled(items, index, -1);
  if (e.key === 'Home') return nextEnabled(items, -1, 1);
  if (e.key === 'End') return nextEnabled(items, items.length, -1);
  return null;
}

export interface TabsProps {
  items: TabItem[];
  value: string;
  onChange: (id: string) => void;
  /** Accessible name of the tab list. */
  label: string;
  /** Panel content for the selected tab (rendered in a role=tabpanel). Omit to render the panel
   * yourself: give `idBase` and put `role="tabpanel"`, `id={`${idBase}-panel-${value}`}` and
   * `aria-labelledby={`${idBase}-tab-${value}`}` on it. */
  children?: React.ReactNode;
  /** Stable id prefix for tab / panel ids (needed when the caller renders the panel). */
  idBase?: string;
  className?: string;
}

/**
 * Tabs (DEC-79 kit) — the ONE tab implementation: role=tablist/tab/tabpanel, roving tabindex,
 * arrow keys / Home / End (automatic activation), underline indicator, sideways scroll on phones,
 * optional counts. Emits the `tabs` / `tabs__tab` class hooks.
 */
export const Tabs: React.FC<TabsProps> = ({
  items,
  value,
  onChange,
  label,
  children,
  className,
  idBase,
}) => {
  const autoId = useId();
  const base = idBase ?? autoId;
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const selected = Math.max(
    0,
    items.findIndex((t) => t.id === value),
  );
  return (
    <div className={className}>
      <div role="tablist" aria-label={label} className="tabs">
        {items.map((t, i) => {
          const isSel = t.id === value;
          return (
            <button
              key={t.id}
              ref={(el) => {
                refs.current[i] = el;
              }}
              type="button"
              role="tab"
              id={`${base}-tab-${t.id}`}
              aria-selected={isSel}
              aria-controls={`${base}-panel-${t.id}`}
              tabIndex={isSel ? 0 : -1}
              disabled={t.disabled}
              className="tabs__tab"
              onClick={() => {
                onChange(t.id);
              }}
              onKeyDown={(e) => {
                const to = keyTarget(e, items, i);
                if (to === null) return;
                e.preventDefault();
                const item = items[to];
                if (!item) return;
                onChange(item.id);
                refs.current[to]?.focus();
              }}
            >
              {t.label}
              {t.count !== undefined ? (
                <span className="tabs__count" aria-label={`${String(t.count)} items`}>
                  {t.count}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
      {children !== undefined ? (
        <div
          role="tabpanel"
          id={`${base}-panel-${items[selected]?.id ?? ''}`}
          aria-labelledby={`${base}-tab-${items[selected]?.id ?? ''}`}
          tabIndex={0}
          className="focus-visible:rounded-card focus-visible:shadow-focus focus-visible:outline-none"
        >
          {children}
        </div>
      ) : null}
    </div>
  );
};

export interface SegmentOption {
  value: string;
  label: React.ReactNode;
  disabled?: boolean;
}

/**
 * SegmentedControl (DEC-79 kit) for 2–4 mutually exclusive filter options: role=radiogroup with
 * role=radio segments, roving tabindex, arrow keys.
 */
export const SegmentedControl: React.FC<{
  options: SegmentOption[];
  value: string;
  onChange: (value: string) => void;
  label: string;
  size?: 'sm' | 'md';
  className?: string;
}> = ({ options, value, onChange, label, size = 'md', className }) => {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cn(
        'kit-segmented inline-flex max-w-full gap-0.5 overflow-x-auto rounded-control border border-border bg-raised p-0.5',
        className,
      )}
    >
      {options.map((o, i) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            disabled={o.disabled}
            className={cn(
              'inline-flex shrink-0 items-center justify-center whitespace-nowrap rounded-input px-3 font-medium transition-colors duration-150 focus-visible:shadow-focus focus-visible:outline-none disabled:opacity-50',
              // 44 px targets at every size (rule h); sm is compact through type only
              size === 'sm' ? 'min-h-[44px] text-[0.8125rem]' : 'min-h-[44px] text-sm',
              on
                ? 'bg-surface text-ink-950 shadow-elev-sm'
                : 'text-foreground-muted hover:bg-surface/60 hover:text-ink-900',
            )}
            onClick={() => {
              onChange(o.value);
            }}
            onKeyDown={(e) => {
              const to = keyTarget(e, options, i);
              if (to === null) return;
              e.preventDefault();
              const opt = options[to];
              if (!opt) return;
              onChange(opt.value);
              refs.current[to]?.focus();
            }}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
};
