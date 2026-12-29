import { cn } from '@/lib/utils';

import { rupees } from './format';
import type { TaxAmounts } from './types';

const PARTS: [keyof TaxAmounts, string][] = [
  ['taxable_value', 'Taxable value'],
  ['cgst_amount', 'CGST'],
  ['sgst_amount', 'SGST'],
  ['igst_amount', 'IGST'],
  ['total_value', 'Total'],
];

/** Taxable value, GST and total, always shown apart (DEC-104). */
export function Amounts({
  value,
  totalLabel = 'Credit Note value',
  testId,
}: {
  value: TaxAmounts;
  totalLabel?: string;
  testId?: string;
}) {
  return (
    <dl
      className="m-0 grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-5"
      data-testid={testId}
    >
      {PARTS.map(([key, label]) => (
        <div key={key} className={cn(key === 'total_value' && 'col-span-2 sm:col-span-1')}>
          <dt className="text-xs text-foreground-muted">
            {key === 'total_value' ? totalLabel : label}
          </dt>
          <dd
            className={cn(
              'm-0 font-mono tabular-nums',
              key === 'total_value' ? 'text-base font-bold text-ink-950' : 'font-medium',
            )}
          >
            {rupees(value[key])}
          </dd>
        </div>
      ))}
    </dl>
  );
}
