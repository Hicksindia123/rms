/**
 * Admin -> Calculation Sheet CNs (DEC-97): credit notes issued by Accounts from Party Invoice
 * Finder calculation sheets. A CN whose value differs from the sheet's taxable total is flagged with
 * the sheet value, the entered value, the difference, the reason, who and when (user answer
 * 2026-12-23). Read-only. Loading / empty / error (retry + request id) states; cards on phones.
 */
import React, { useCallback, useState } from 'react';

import { PageFrame, PageHeader } from '@/components/erp';
import { Badge, Card, Checkbox, EmptyState, ErrorState, LoadingState } from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import { formatDate, formatDateTime } from '@/features/goods-slips/format';
import { invoiceFinderApi, type CreditNote } from '@/features/invoice-finder/api';
import { rupees } from '@/features/invoice-finder/money';

export function InvoiceCreditNotesPage(): React.ReactElement {
  const [modifiedOnly, setModifiedOnly] = useState(false);
  const fetcher = useCallback(() => invoiceFinderApi.creditNotes(modifiedOnly), [modifiedOnly]);
  const q = useApiQuery(fetcher);

  return (
    <PageFrame>
      <PageHeader
        title="Calculation Sheet CNs"
        subtitle="Credit notes issued by Accounts from Party Invoice Finder calculation sheets. A value different from the sheet's taxable total is flagged with its reason."
      />
      <div className="mb-4 flex min-h-11 flex-wrap items-center gap-3">
        <Checkbox
          id="icn-modified"
          label="Only credit notes with a changed value"
          checked={modifiedOnly}
          onChange={(e) => {
            setModifiedOnly(e.target.checked);
          }}
        />
        {q.data ? (
          <Badge variant={q.data.modified_count > 0 ? 'warning' : 'neutral'}>
            {q.data.modified_count} with a changed value
          </Badge>
        ) : null}
      </div>
      {q.error ? (
        <ErrorState title="Could not load the credit notes" error={q.error} onRetry={q.reload} />
      ) : q.loading || !q.data ? (
        <LoadingState label="Loading credit notes…" />
      ) : q.data.credit_notes.length === 0 ? (
        <EmptyState
          title={modifiedOnly ? 'No credit note with a changed value' : 'No credit notes yet'}
          hint="Accounts issue them from a calculation sheet in the Party Invoice Finder."
        />
      ) : (
        <ul
          className="m-0 grid list-none grid-cols-1 gap-3 p-0 lg:grid-cols-2"
          data-testid="icn-list"
        >
          {q.data.credit_notes.map((cn) => (
            <CnCard key={cn.id} cn={cn} />
          ))}
        </ul>
      )}
    </PageFrame>
  );
}

function CnCard({ cn }: { cn: CreditNote }): React.ReactElement {
  return (
    <li className="min-w-0" data-testid={`icn-${cn.cn_no}`}>
      <Card as="article" className="flex h-full min-w-0 flex-col gap-2 p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="m-0 break-words font-semibold text-ink-950">
              CN {cn.cn_no} · {formatDate(cn.cn_date)}
            </p>
            <p className="m-0 break-words text-xs text-foreground-muted">
              {cn.party_name} · sheet <span className="font-mono">{cn.sheet_no}</span>
            </p>
          </div>
          {cn.is_value_modified ? (
            <Badge variant="warning">Value changed</Badge>
          ) : (
            <Badge variant="success">Sheet value</Badge>
          )}
        </div>
        <dl className="m-0 grid grid-cols-3 gap-2 text-sm">
          <div>
            <dt className="text-xs text-foreground-muted">Sheet value</dt>
            <dd className="m-0 tabular-nums">{rupees(cn.sheet_value)}</dd>
          </div>
          <div>
            <dt className="text-xs text-foreground-muted">CN value</dt>
            <dd className="m-0 font-semibold tabular-nums">{rupees(cn.cn_value)}</dd>
          </div>
          <div>
            <dt className="text-xs text-foreground-muted">Difference</dt>
            <dd
              className={
                cn.is_value_modified
                  ? 'm-0 font-semibold tabular-nums text-warning-fg'
                  : 'm-0 tabular-nums'
              }
            >
              {rupees(cn.value_difference)}
            </dd>
          </div>
        </dl>
        {cn.override_reason ? (
          <p className="m-0 break-words text-sm">
            <span className="text-xs text-foreground-muted">Reason: </span>
            {cn.override_reason}
          </p>
        ) : null}
        <p className="m-0 text-xs text-foreground-muted">
          Issued by {cn.created_by_name ?? '—'} on {formatDateTime(cn.created_at)}
        </p>
      </Card>
    </li>
  );
}
