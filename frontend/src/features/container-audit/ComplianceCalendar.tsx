import { useCallback, useMemo, useState } from 'react';
import {
  Badge,
  Calendar,
  Card,
  ErrorState,
  KeyValueGrid,
  LoadingState,
  type CalendarDay as KitCalendarDay,
  type CalendarTone,
} from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import { apiRequest } from '@/lib/api/client';
import type { CalendarDay, CalendarSummary } from './types';

const WEEKDAYS: [string, string, string, string, string, string, string] = [
  'Mon',
  'Tue',
  'Wed',
  'Thu',
  'Fri',
  'Sat',
  'Sun',
];

/** Day status (API code) -> calendar colour. */
const STATUS_TONE: Record<string, CalendarTone> = {
  CONFIRMED: 'success',
  LATE: 'warning',
  MISSED: 'danger',
  PENDING: 'neutral',
};

const LEGEND: Array<{ tone: CalendarTone; label: string }> = [
  { tone: 'success', label: 'Confirmed On-Time' },
  { tone: 'warning', label: 'Late Confirmation' },
  { tone: 'danger', label: 'Missed Day' },
  { tone: 'neutral', label: 'Pending / Uncounted' },
];

function formatMonthYear(d: Date): string {
  return d.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
}

function toIsoDate(d: Date): string {
  const year = String(d.getFullYear());
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function ComplianceCalendar() {
  const [currentDate, setCurrentDate] = useState(() => new Date());
  const [selectedDay, setSelectedDay] = useState<CalendarDay | null>(null);

  const { fromDate, toDate } = useMemo(() => {
    const y = currentDate.getFullYear();
    const m = currentDate.getMonth();
    const firstDay = new Date(y, m, 1);
    const lastDay = new Date(y, m + 1, 0);
    return {
      fromDate: toIsoDate(firstDay),
      toDate: toIsoDate(lastDay),
    };
  }, [currentDate]);

  const fetcher = useCallback(() => {
    return apiRequest<CalendarSummary>('/container-audits', {
      query: { from: fromDate, to: toDate },
    });
  }, [fromDate, toDate]);

  const { data, loading, error, reload } = useApiQuery<CalendarSummary>(fetcher);

  const daysMap = useMemo(() => {
    const map = new Map<string, CalendarDay>();
    data?.days.forEach((d) => {
      map.set(d.audit_date, d);
    });
    return map;
  }, [data?.days]);

  const kitDays = useMemo(() => {
    const out: Record<string, KitCalendarDay> = {};
    daysMap.forEach((d, date) => {
      out[date] = { tone: STATUS_TONE[d.status] ?? 'neutral', label: d.status };
    });
    return out;
  }, [daysMap]);

  const handlePrevMonth = () => {
    setCurrentDate((prev) => new Date(prev.getFullYear(), prev.getMonth() - 1, 1));
    setSelectedDay(null);
  };

  const handleNextMonth = () => {
    setCurrentDate((prev) => new Date(prev.getFullYear(), prev.getMonth() + 1, 1));
    setSelectedDay(null);
  };

  return (
    <div className="space-y-6">
      {loading ? <LoadingState label="Loading monthly compliance data..." /> : null}
      {error ? (
        <ErrorState error={error} onRetry={reload} title="Failed to load compliance calendar." />
      ) : null}

      {/* Kit calendar (DEC-79 §7): visible status colours + legend. Stays mounted while a month
          loads so the month navigation is always reachable. */}
      <Card className="p-4 sm:p-6" aria-label="Compliance calendar">
        <div aria-busy={loading} className={loading ? 'opacity-60' : undefined}>
          <Calendar
            year={currentDate.getFullYear()}
            month={currentDate.getMonth()}
            title={formatMonthYear(currentDate)}
            weekdays={WEEKDAYS}
            days={kitDays}
            legend={LEGEND}
            selected={selectedDay?.audit_date ?? null}
            onPrev={handlePrevMonth}
            onNext={handleNextMonth}
            // Status must not be conveyed by colour alone (WCAG 1.4.1, P2-08 fix); the wording
            // is pinned by phase2_gate.spec ("<date>: MISSED").
            dayLabel={(date) => `${date}: ${daysMap.get(date)?.status ?? 'no audit recorded'}`}
            onSelect={(date) => {
              setSelectedDay(
                daysMap.get(date) ?? {
                  audit_date: date,
                  status: 'PENDING',
                  is_late: false,
                  confirmed: false,
                  confirmed_at: null,
                  total_containers_counted: 0,
                  total_sellable_packaging_qty: 0,
                  remarks: null,
                },
              );
            }}
          />
        </div>
      </Card>

      {/* Selected Day Details Card */}
      {selectedDay && (
        <Card className="space-y-4 p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="m-0 text-body font-semibold text-ink-950">
              Audit Details for {selectedDay.audit_date}
            </h3>
            <Badge
              variant={
                selectedDay.status === 'CONFIRMED'
                  ? 'success'
                  : selectedDay.status === 'LATE'
                    ? 'warning'
                    : selectedDay.status === 'MISSED'
                      ? 'danger'
                      : 'default'
              }
            >
              {selectedDay.status}
            </Badge>
          </div>

          <KeyValueGrid
            cols={4}
            items={[
              { label: 'Confirmed', value: selectedDay.confirmed ? 'Yes' : 'No' },
              {
                label: 'DMT Pieces Counted',
                value: (
                  <span className="tabular-nums">{selectedDay.total_containers_counted} pcs</span>
                ),
              },
              {
                label: 'Sellable Packaging',
                value: (
                  <span className="tabular-nums">
                    {selectedDay.total_sellable_packaging_qty} pcs
                  </span>
                ),
              },
              { label: 'Late Entry', value: selectedDay.is_late ? 'Yes' : 'No' },
            ]}
          />

          {selectedDay.remarks && (
            <p className="m-0 rounded-control border border-border bg-raised p-3 text-sm text-ink-800">
              <span className="font-medium text-ink-950">Remarks: </span>
              {selectedDay.remarks}
            </p>
          )}
        </Card>
      )}
    </div>
  );
}
