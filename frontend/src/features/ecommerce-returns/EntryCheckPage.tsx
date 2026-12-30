/**
 * DEC-112: the Admin checks whether the E-Commerce gate entries were typed correctly. RMS compares
 * platform, order id, product, quantity and date with the imported marketplace reports. Read only.
 */
import React, { useCallback } from 'react';
import { ArrowLeft, ChevronRight, RefreshCw } from 'lucide-react';

import { PageHeader } from '@/components/erp';
import { Button, Callout, EmptyState, ErrorState, LoadingState, StatTile } from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import { formatDate } from '@/features/goods-slips/format';

import { ecomApi } from './api';
import { OrderItems } from './OrderItems';
import type { EntryCheck, EntryCheckRow } from './types';

interface Props {
  onOpen: (returnId: string) => void;
  onBack: () => void;
}

const Entries: React.FC<{
  title: string;
  rows: EntryCheckRow[];
  onOpen: (returnId: string) => void;
}> = ({ title, rows, onOpen }) => (
  <ul className="m-0 list-none space-y-3 p-0" aria-label={title}>
    {rows.map((r) => (
      <li key={r.return_id}>
        <button
          type="button"
          className="flex min-h-[44px] w-full items-center gap-3 rounded-xl border border-border bg-surface p-4 text-left shadow-sm hover:border-brand-300"
          onClick={() => {
            onOpen(r.return_id);
          }}
        >
          <div className="min-w-0 flex-1 space-y-1">
            <div className="font-semibold">{r.return_no}</div>
            {r.findings.map((f, n) => (
              <p
                key={n}
                className={`m-0 break-words text-sm ${f.problem ? 'font-semibold text-danger-fg' : 'text-ink-600'}`}
              >
                {f.text}
              </p>
            ))}
            <div className="break-words text-sm text-ink-600">
              {r.platform_label} · Order {r.order_id} · {formatDate(r.entry_date)}
              {r.created_by_name ? ` · by ${r.created_by_name}` : ''}
            </div>
            <OrderItems items={r.items} />
          </div>
          <ChevronRight className="h-5 w-5 shrink-0 text-foreground-muted" aria-hidden="true" />
        </button>
      </li>
    ))}
  </ul>
);

export const EntryCheckPage: React.FC<Props> = ({ onOpen, onBack }) => {
  const fetcher = useCallback(() => ecomApi.entryCheck(), []);
  const { data, error, loading, reload } = useApiQuery<EntryCheck>(fetcher);

  return (
    <div className="mx-auto max-w-5xl space-y-4 p-4 sm:p-6" data-testid="ecom-entry-check">
      <PageHeader
        title="Check Gate Entries"
        subtitle="Order ID, platform, product, quantity and date compared with the uploaded Amazon and Flipkart reports. Nothing is changed."
        actions={
          <>
            <Button type="button" variant="outline" className="min-h-[44px]" onClick={onBack}>
              <ArrowLeft className="h-4 w-4" aria-hidden="true" /> Back
            </Button>
            <Button type="button" className="min-h-[44px]" disabled={loading} onClick={reload}>
              <RefreshCw className="h-4 w-4" aria-hidden="true" />{' '}
              {loading ? 'Checking…' : 'Check again'}
            </Button>
          </>
        }
      />
      {error ? (
        <ErrorState error={error} onRetry={reload} title="The gate entries were not checked" />
      ) : !data ? (
        <LoadingState label="Checking the gate entries…" />
      ) : data.checked === 0 ? (
        <EmptyState
          title="No gate entry to check"
          hint="Returns appear here once they are recorded at the gate."
        />
      ) : (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <StatTile label="Please check" value={data.problems.length} tone="danger" />
            <StatTile label="Not checked yet" value={data.not_checked.length} tone="warning" />
            <StatTile label="Correct" value={data.correct} tone="success" />
          </div>
          <Callout tone="info" title="Uploaded reports">
            {data.reports
              .map((r) =>
                r.last_day
                  ? `${r.platform_label}: up to ${formatDate(r.last_day)}`
                  : `${r.platform_label}: no report uploaded`,
              )
              .join(' · ')}
          </Callout>
          <section className="space-y-3">
            <h2 className="m-0 text-lg font-semibold">Please check ({data.problems.length})</h2>
            {data.problems.length === 0 ? (
              <EmptyState title="No wrong entry found" />
            ) : (
              <Entries title="Entries to check" rows={data.problems} onOpen={onOpen} />
            )}
          </section>
          {data.not_checked.length > 0 ? (
            <details>
              <summary className="min-h-[44px] cursor-pointer py-2 text-lg font-semibold">
                Not checked yet ({data.not_checked.length})
              </summary>
              <p className="mb-3 mt-0 text-sm text-ink-600">
                The uploaded reports do not hold these orders or products yet. Upload newer reports
                and check again.
              </p>
              <Entries title="Entries not checked yet" rows={data.not_checked} onOpen={onOpen} />
            </details>
          ) : null}
        </>
      )}
    </div>
  );
};
