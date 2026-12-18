/**
 * DEC-92 P5 (user spec 2026-12-18, section 8): at any time, per item type, how many pieces were
 * received, came back fresh / repaired, are held for dismantling (Not Repaired), were destroyed
 * (Wastage) and sit in the mercury ledger. Read-only. Loading / empty / error (retry + request
 * id) states; 360 px friendly (cards, no wide table).
 */
import React, { useCallback } from 'react';
import { BookOpenCheck, RefreshCw } from 'lucide-react';

import { Button, Card, EmptyState, ErrorState, LoadingState } from '@/components/ui';
import { PageHeader } from '@/components/erp';
import { useApiQuery } from '@/hooks/useApiQuery';
import { formatDateTime } from '@/features/goods-slips/format';

import { type OfflineLedgers, offlineLedgersApi } from './api';

interface Props {
  onOpenGs: (gsId: string) => void;
}

function Figure({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] text-foreground-muted">{label}</dt>
      <dd className="m-0 text-sm font-semibold tabular-nums text-ink-900">{value}</dd>
    </div>
  );
}

export function OfflineLedgersPage({ onOpenGs }: Props): React.ReactElement {
  const fetcher = useCallback(() => offlineLedgersApi.all(), []);
  const query = useApiQuery<OfflineLedgers>(fetcher);

  const header = (
    <PageHeader
      title="Ledgers"
      icon={<BookOpenCheck size={20} aria-hidden="true" />}
      subtitle="Offline returns per item type: received, fresh, repaired, not repaired, wastage and mercury."
      actions={
        <Button
          type="button"
          variant="outline"
          leftIcon={<RefreshCw size={16} aria-hidden="true" />}
          onClick={query.reload}
        >
          Refresh
        </Button>
      }
    />
  );

  if (query.error) {
    return (
      <div className="mx-auto flex max-w-5xl flex-col gap-4">
        {header}
        <ErrorState
          title="The ledgers could not be loaded"
          error={query.error}
          onRetry={query.reload}
        />
      </div>
    );
  }
  if (query.loading || !query.data) return <LoadingState label="Loading the ledgers…" />;
  const d = query.data;

  const gsLink = (gsId: string, gsNo: string) => (
    <button
      type="button"
      className="inline-flex min-h-[44px] items-center break-all border-0 bg-transparent p-0 font-mono text-xs font-semibold text-brand-700 underline-offset-2 hover:underline"
      onClick={() => {
        onOpenGs(gsId);
      }}
    >
      {gsNo}
    </button>
  );

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-5 pb-24" data-testid="offline-ledgers">
      {header}

      <section aria-labelledby="ledger-summary" className="space-y-2">
        <h2 id="ledger-summary" className="m-0 text-base font-semibold text-ink-900">
          Per item type
        </h2>
        {d.summary.length === 0 ? (
          <EmptyState title="No offline returns yet" />
        ) : (
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {d.summary.map((t) => (
              <li key={t.item_type_key} data-testid="ledger-type">
                <Card as="div" className="space-y-2 p-3">
                  <p className="m-0 break-words text-sm font-semibold text-ink-900">
                    {t.item_type_label}
                  </p>
                  <dl className="m-0 grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">
                    <Figure label="Received" value={t.received_qty} />
                    <Figure label="Fresh" value={t.fresh_qty} />
                    <Figure label="Repaired" value={t.repaired_qty} />
                    <Figure label="Not repaired" value={t.not_repaired_qty} />
                    <Figure label="Wastage" value={t.wastage_qty} />
                    <Figure label="Mercury pending" value={t.mercury_pending_qty} />
                    <Figure
                      label="Mercury sent / received"
                      value={`${String(t.mercury_sent_qty)} / ${String(t.mercury_received_qty)}`}
                    />
                    <Figure
                      label="Hg extracted / received"
                      value={`${t.mercury_grams_extracted} / ${t.mercury_grams_received} g`}
                    />
                  </dl>
                </Card>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="ledger-nr" className="space-y-2">
        <h2 id="ledger-nr" className="m-0 text-base font-semibold text-ink-900">
          Not Repaired · held for dismantling
        </h2>
        {d.notRepaired.length === 0 ? (
          <EmptyState title="No piece held for dismantling" />
        ) : (
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {d.notRepaired.map((r) => (
              <li key={r.receipt_line_id} data-testid="ledger-nr">
                <Card as="div" className="p-3 text-xs text-ink-700">
                  {gsLink(r.gs_id, r.gs_no)} · #{r.line_no} {r.product_name} ·{' '}
                  <b>{r.quantity} pc</b> {r.outcome_label}
                  {r.store_name ? ` · ${r.store_name}` : ''} · {formatDateTime(r.received_at)}
                </Card>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="ledger-wastage" className="space-y-2">
        <h2 id="ledger-wastage" className="m-0 text-base font-semibold text-ink-900">
          Wastage · destroyed
        </h2>
        {d.wastage.length === 0 ? (
          <EmptyState title="Nothing destroyed" />
        ) : (
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {d.wastage.map((w) => (
              <li key={`${w.source}-${w.source_id}`} data-testid="ledger-wastage">
                <Card as="div" className="p-3 text-xs text-ink-700">
                  {gsLink(w.gs_id, w.gs_no)} · #{w.line_no} {w.product_name} ·{' '}
                  <b>{w.quantity} pc</b> {w.reason} · {formatDateTime(w.at)}
                </Card>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
