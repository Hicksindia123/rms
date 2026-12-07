import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

import { cn } from '@/lib/utils';

import { IconButton } from './Button';

export type CalendarTone = 'success' | 'warning' | 'danger' | 'info' | 'neutral' | 'pending';

export interface CalendarDay {
  tone: CalendarTone;
  /** Status text for the day (announced with the date). */
  label: string;
}

const TONE: Record<CalendarTone, string> = {
  success: 'bg-success-soft text-success-fg border-success-border',
  warning: 'bg-warning-soft text-warning-fg border-warning-border',
  danger: 'bg-danger-soft text-danger-fg border-danger-border',
  info: 'bg-info-soft text-info-fg border-info-border',
  neutral: 'bg-raised text-ink-700 border-border',
  pending: 'bg-pending-soft text-pending-fg border-pending-border',
};
const SWATCH: Record<CalendarTone, string> = {
  success: 'bg-success',
  warning: 'bg-warning',
  danger: 'bg-danger',
  info: 'bg-info',
  neutral: 'bg-ink-300',
  pending: 'bg-pending',
};

const iso = (y: number, m: number, d: number) =>
  `${String(y)}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

export interface CalendarProps {
  year: number;
  /** 0-based month. */
  month: number;
  /** Status per ISO date (YYYY-MM-DD); days without an entry are plain. */
  days: Record<string, CalendarDay>;
  /** Legend entries (tone + text), shown under the grid. */
  legend?: Array<{ tone: CalendarTone; label: string }>;
  selected?: string | null;
  onSelect?: (isoDate: string) => void;
  onPrev?: () => void;
  onNext?: () => void;
  /** Month heading, already formatted by the screen (locale / settings). */
  title: string;
  /** Weekday headers starting Monday, formatted by the screen. */
  weekdays: [string, string, string, string, string, string, string];
  /** Accessible name of a day button; default "<date>, <status label>". Screens whose tests pin
   * another wording pass their own. */
  dayLabel?: (isoDate: string, day: CalendarDay | undefined) => string;
  className?: string;
}

/**
 * Month calendar (DEC-79 kit) with visible status colours + legend (replaces the
 * ComplianceCalendar classes that compiled to nothing). Weeks start on Monday. Each day is a
 * button whose accessible name carries the date and the status.
 */
export const Calendar: React.FC<CalendarProps> = ({
  year,
  month,
  days,
  legend,
  selected,
  onSelect,
  onPrev,
  onNext,
  title,
  weekdays,
  dayLabel,
  className,
}) => {
  const first = new Date(Date.UTC(year, month, 1));
  const lead = (first.getUTCDay() + 6) % 7; // Monday = 0
  const count = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const cells: Array<number | null> = [
    ...Array.from({ length: lead }, () => null),
    ...Array.from({ length: count }, (_, i) => i + 1),
  ];
  while (cells.length % 7 !== 0) cells.push(null);
  const weeks = Array.from({ length: cells.length / 7 }, (_, w) => cells.slice(w * 7, w * 7 + 7));

  return (
    <div className={cn('kit-calendar', className)}>
      <div className="mb-3 flex items-center justify-between gap-2">
        {onPrev ? (
          <IconButton
            aria-label="Previous month"
            icon={<ChevronLeft size={18} />}
            onClick={onPrev}
          />
        ) : (
          <span />
        )}
        <h3 className="m-0 font-display text-h3 font-semibold text-ink-950" aria-live="polite">
          {title}
        </h3>
        {onNext ? (
          <IconButton aria-label="Next month" icon={<ChevronRight size={18} />} onClick={onNext} />
        ) : (
          <span />
        )}
      </div>
      <table className="w-full table-fixed border-separate border-spacing-1" role="grid">
        <thead>
          <tr>
            {weekdays.map((w) => (
              <th
                key={w}
                scope="col"
                className="pb-1 text-center text-overline uppercase text-foreground-muted"
              >
                {w}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {weeks.map((week, wi) => (
            <tr key={wi}>
              {week.map((d, di) => {
                if (d === null) return <td key={di} />;
                const date = iso(year, month, d);
                const info = days[date];
                const isSel = selected === date;
                return (
                  <td key={di} className="p-0">
                    <button
                      type="button"
                      aria-label={
                        dayLabel ? dayLabel(date, info) : `${date}${info ? `, ${info.label}` : ''}`
                      }
                      aria-pressed={onSelect ? isSel : undefined}
                      disabled={!onSelect}
                      onClick={() => onSelect?.(date)}
                      className={cn(
                        'grid aspect-square min-h-[44px] w-full place-items-center rounded-input border text-sm font-semibold tabular-nums transition-shadow focus-visible:shadow-focus focus-visible:outline-none disabled:cursor-default',
                        info ? TONE[info.tone] : 'border-transparent text-ink-700 hover:bg-raised',
                        isSel && 'ring-2 ring-brand-600 ring-offset-1',
                      )}
                    >
                      {d}
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {legend && legend.length > 0 ? (
        <ul className="m-0 mt-3 flex list-none flex-wrap gap-x-4 gap-y-1.5 p-0 text-xs text-ink-700">
          {legend.map((l) => (
            <li key={l.label} className="inline-flex items-center gap-1.5">
              <span className={cn('h-2.5 w-2.5 rounded-full', SWATCH[l.tone])} aria-hidden="true" />
              {l.label}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
};
