import { useState } from 'react';

import { SettingCard } from '@/components/erp';
import { Button, Input } from '@/components/ui';

export const GP_REFRESH_KEY = 'invoice_finder.auto_refresh';
const MIN = 5;
const MAX = 1440;

interface Props {
  value: unknown;
  onSave: (value: { enabled: boolean; interval_minutes: number }) => Promise<void>;
}

/** DEC-104: how often the worker reads the GP Sheet. The new interval applies within a minute. */
export function GpRefreshCard({ value, onSave }: Props) {
  const saved = (value ?? {}) as { enabled?: unknown; interval_minutes?: unknown };
  const [enabled, setEnabled] = useState(saved.enabled === true);
  const [minutes, setMinutes] = useState(
    typeof saved.interval_minutes === 'number' ? String(saved.interval_minutes) : '',
  );
  const [busy, setBusy] = useState(false);
  const interval = Number(minutes);
  const valid = Number.isInteger(interval) && interval >= MIN && interval <= MAX;

  return (
    <SettingCard
      title="Automatic refresh of the GP Sheet"
      description="Credit Note prices come from this sheet. A change applies within a minute."
    >
      <div className="space-y-3" data-testid="gp-refresh-card">
        <label className="flex min-h-[44px] items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="h-5 w-5"
            checked={enabled}
            onChange={(e) => {
              setEnabled(e.target.checked);
            }}
          />
          Refresh automatically
        </label>
        <div>
          <label className="form-label" htmlFor="gp-refresh-minutes">
            Every (minutes)
          </label>
          <Input
            id="gp-refresh-minutes"
            type="number"
            inputMode="numeric"
            min={MIN}
            max={MAX}
            step={1}
            className="w-32"
            value={minutes}
            aria-invalid={!valid}
            aria-describedby="gp-refresh-hint"
            onChange={(e) => {
              setMinutes(e.target.value);
            }}
          />
          <p id="gp-refresh-hint" className="m-0 mt-1 text-xs text-foreground-muted">
            A whole number from {MIN} to {MAX} (24 hours).
          </p>
        </div>
        <Button
          type="button"
          className="min-h-[44px]"
          isLoading={busy}
          disabled={!valid}
          onClick={() => {
            setBusy(true);
            void onSave({ enabled, interval_minutes: interval }).finally(() => {
              setBusy(false);
            });
          }}
        >
          Save refresh interval
        </Button>
      </div>
    </SettingCard>
  );
}
