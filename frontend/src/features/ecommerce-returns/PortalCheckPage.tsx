/**
 * DEC-76: Portal Check queue of the E-Commerce Executive. Returns recorded without a ticket wait
 * here (oldest first); the executive searches the order id on the platform portal and records
 * whether it shows a Free Replacement, a Refund or a General Return, with the qty and a short note. The return then
 * waits for the unboxing user. DEC-91: an order can hold several products, each recorded on its own;
 * DEC-108: "Record from the reports" records every return whose answer the imported
 * reports prove; each card shows what they say. "Copy Order ID" copies the order id for the portal search. DEC-51: any executive may work any return.
 */
import React, { useCallback, useRef, useState } from 'react';
import { ChevronRight, RefreshCw } from 'lucide-react';

import { PageHeader } from '@/components/erp';
import {
  Badge,
  Button,
  Callout,
  CopyButton,
  EmptyState,
  ErrorState,
  LoadingState,
} from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import { formatDate, formatDateTime } from '@/features/goods-slips/format';

import { ecomApi } from './api';
import { OrderItems } from './OrderItems';
import { ResolutionModal } from './ResolutionModal';
import type { PortalCheckQueue, PortalCheckRow, ReportCheckResult } from './types';

const PAYMENT = { PREPAID: 'Prepaid', POSTPAID: 'Postpaid', PART_PAID: 'Part paid' } as const;

/** What the imported reports say about the order, one line per product. */
const ReportAnswers: React.FC<{ row: PortalCheckRow }> = ({ row }) => (
  <div className="space-y-1 text-sm" data-testid="report-answers">
    {row.payment_type ? <Badge variant="neutral">{PAYMENT[row.payment_type]}</Badge> : null}
    {row.report_answers.map((a, n) => (
      <p key={row.items[n]?.item_id ?? n} className="m-0 break-words text-ink-600">
        {row.items.length > 1 && row.items[n] ? <>{row.items[n].product_text}: </> : null}
        {a.resolution_label ? (
          <strong className="text-ink-900">
            {a.proven ? a.resolution_label : `Probably ${a.resolution_label}`}
            {' · '}
          </strong>
        ) : null}
        {a.text}
      </p>
    ))}
  </div>
);

interface Props {
  canEdit: boolean;
  onOpen: (returnId: string) => void;
}

export const PortalCheckPage: React.FC<Props> = ({ canEdit, onOpen }) => {
  const fetcher = useCallback(() => ecomApi.portalChecks(), []);
  const query = useApiQuery<PortalCheckQueue>(fetcher);
  const [checking, setChecking] = useState<PortalCheckRow | null>(null);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<ReportCheckResult | null>(null);
  const [failed, setFailed] = useState<Error | null>(null);
  const key = useRef(crypto.randomUUID());
  const proven = query.data?.rows.filter((r) => r.report_proven).length ?? 0;

  const recordFromReports = async () => {
    setSaving(true);
    setFailed(null);
    try {
      setResult(await ecomApi.portalCheckFromReports(key.current));
      key.current = crypto.randomUUID();
      query.reload();
    } catch (err) {
      console.error('Recording from the reports failed', err);
      setFailed(err instanceof Error ? err : new Error(String(err)));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mx-auto max-w-5xl space-y-4 p-4 sm:p-6" data-testid="ecom-portal-check">
      <PageHeader
        title="Portal Check"
        subtitle="Returns without a ticket. RMS answers from the imported Amazon and Flipkart reports; check only the others on the portal."
        actions={
          <Button type="button" variant="outline" className="min-h-[44px]" onClick={query.reload}>
            <RefreshCw className="h-4 w-4" aria-hidden="true" /> Refresh
          </Button>
        }
      />
      {failed ? (
        <ErrorState
          error={failed}
          title="Nothing was recorded"
          onRetry={() => {
            void recordFromReports();
          }}
        />
      ) : null}
      {result ? (
        <Callout
          tone="success"
          title={`${String(result.recorded.length)} recorded from the reports`}
        >
          <ul className="m-0 list-none space-y-1 p-0">
            {result.recorded.map((r) => (
              <li key={r.return_id} className="break-words">
                {r.return_no} · {r.order_id}: {r.resolution_labels.join(', ')}
              </li>
            ))}
          </ul>
        </Callout>
      ) : null}
      {canEdit && proven > 0 ? (
        <Callout tone="info" title={`The reports answer ${String(proven)} of these returns`}>
          <p className="m-0 mb-2">A recorded answer cannot be changed later.</p>
          <Button
            type="button"
            className="min-h-[44px] w-full sm:w-auto"
            disabled={saving}
            onClick={() => {
              void recordFromReports();
            }}
          >
            {saving ? 'Recording…' : `Record ${String(proven)} from the reports`}
          </Button>
        </Callout>
      ) : null}
      {query.error ? (
        <ErrorState error={query.error} onRetry={query.reload} title="Could not load the returns" />
      ) : !query.data ? (
        <LoadingState label="Loading returns…" />
      ) : query.data.rows.length === 0 ? (
        <EmptyState
          title="Nothing to check"
          hint="Returns recorded at the gate without Ticket Raise appear here."
        />
      ) : (
        <ul className="m-0 list-none space-y-3 p-0" aria-label="Returns waiting for a portal check">
          {query.data.rows.map((r) => (
            <li
              key={r.return_id}
              className="space-y-2 rounded-xl border border-border bg-surface p-4 shadow-sm"
              data-testid={`portal-${r.return_no}`}
            >
              <button
                type="button"
                className="flex min-h-[44px] w-full items-center gap-3 border-0 bg-transparent p-0 text-left"
                onClick={() => {
                  onOpen(r.return_id);
                }}
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="font-semibold">{r.return_no}</div>
                  <div className="break-words text-sm text-ink-600">
                    {r.platform_label} · Order {r.order_id} · {formatDate(r.entry_date)}
                  </div>
                  <OrderItems items={r.items} />
                  {r.submitted_at ? (
                    <div className="text-xs text-foreground-muted">
                      Waiting since {formatDateTime(r.submitted_at)}
                    </div>
                  ) : null}
                </div>
                <ChevronRight
                  className="h-5 w-5 shrink-0 text-foreground-muted"
                  aria-hidden="true"
                />
              </button>
              <ReportAnswers row={r} />
              <div className="flex flex-col gap-2 sm:flex-row">
                <CopyButton
                  showLabel
                  value={r.order_id}
                  label="Copy Order ID"
                  className="w-full sm:w-auto"
                />
                {canEdit ? (
                  <Button
                    type="button"
                    className="min-h-[44px] w-full sm:w-auto"
                    data-testid="portal-check-record"
                    onClick={() => {
                      setChecking(r);
                    }}
                  >
                    Record portal check
                  </Button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}

      {checking && query.data ? (
        <ResolutionModal
          title={`Portal check · ${checking.return_no}`}
          intro={
            <p className="m-0 text-sm text-ink-600">
              {checking.platform_label} · Order {checking.order_id}
            </p>
          }
          options={query.data.resolution_options}
          items={checking.items}
          submitLabel="Save"
          onSubmit={(body, key) => ecomApi.portalCheck(checking.return_id, body, key)}
          onClose={() => {
            setChecking(null);
          }}
          onDone={() => {
            setChecking(null);
            query.reload();
          }}
        />
      ) : null}
    </div>
  );
};
