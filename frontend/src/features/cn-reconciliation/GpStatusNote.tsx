import { Callout } from '@/components/ui';
import { formatDate, formatDateTime } from '@/features/goods-slips/format';

import type { GpStatus } from './types';

/** Which GP Sheet data the prices come from, and whether its automatic refresh works. */
export function GpStatusNote({ gp }: { gp: GpStatus }) {
  if (!gp.imported_at) {
    return (
      <Callout tone="danger" title="The GP Sheet is not loaded">
        No price can be found until it is imported.{gp.message ? ` ${gp.message}` : ''}
      </Callout>
    );
  }
  const auto = gp.auto_enabled
    ? `Refreshed automatically every ${String(gp.interval_minutes ?? '?')} minutes`
    : 'Automatic refresh is switched off';
  const failed = gp.outcome === 'FAILED';
  return (
    <Callout
      tone={failed ? 'warning' : 'neutral'}
      title={failed ? 'The last GP Sheet refresh failed; the earlier data is in use' : undefined}
      data-testid="gp-status"
    >
      {failed && gp.message ? <p className="m-0">{gp.message}</p> : null}
      GP Sheet: {gp.lines.toLocaleString('en-IN')} lines up to {formatDate(gp.last_bill_date)}.{' '}
      {auto}
      {gp.checked_at ? `; last checked ${formatDateTime(gp.checked_at)}` : ''}.
    </Callout>
  );
}
