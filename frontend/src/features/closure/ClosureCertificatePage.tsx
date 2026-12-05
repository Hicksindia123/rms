import { useCallback } from 'react';
import { ArrowLeft, Printer } from 'lucide-react';

import { Button, EmptyState, ErrorState, LoadingState } from '@/components/ui';
import { formatDateTime, humanize } from '@/features/goods-slips/format';
import { useApiQuery } from '@/hooks/useApiQuery';

import { closureApi, formatDuration, type ClosureState } from './api';

interface Props {
  gsId: string;
  onBack: () => void;
}

/** Certificate table cell (printed as-is; the print system is redone in DEC-79 Phase 6). */
const cell = 'border border-border px-2 py-1.5 text-left align-top';

/** P3-07 [IMP]: printable closure certificate from the frozen closure record. */
export function ClosureCertificatePage({ gsId, onBack }: Props) {
  const fetcher = useCallback(() => closureApi.state(gsId), [gsId]);
  const query = useApiQuery<ClosureState>(fetcher);
  const back = (
    <Button
      type="button"
      variant="ghost"
      onClick={onBack}
      className="no-print"
      leftIcon={<ArrowLeft size={16} aria-hidden="true" />}
    >
      Goods slip
    </Button>
  );
  if (query.error) {
    return (
      <div className="page">
        {back}
        <ErrorState error={query.error} onRetry={query.reload} />
      </div>
    );
  }
  if (!query.data || query.data.gs_id !== gsId) {
    return (
      <div className="page">
        {back}
        <LoadingState />
      </div>
    );
  }
  const s = query.data;
  const c = s.closure;
  if (s.status !== 'CLOSED' || !c) {
    return (
      <div className="page">
        {back}
        <EmptyState title="Not closed" hint="The certificate is available once the GS is closed." />
      </div>
    );
  }
  const items = (c.checklist_snapshot.items ?? []) as Array<{
    code: string;
    rule_ref: string;
    applicable: boolean;
    passed: boolean;
    explanation: string;
  }>;
  return (
    <div className="page">
      <div className="no-print flex flex-wrap justify-between gap-2">
        {back}
        <Button
          type="button"
          variant="primary"
          onClick={() => {
            window.print();
          }}
          leftIcon={<Printer size={16} aria-hidden="true" />}
        >
          Print
        </Button>
      </div>
      <article
        className="card mt-4 p-5 !overflow-x-auto"
        tabIndex={0}
        aria-label="Closure certificate"
      >
        <h1 className="m-0 mb-1 text-[1.25rem]">Closure certificate</h1>
        <p className="m-0 break-all font-semibold">{s.gs_no}</p>
        <dl className="kv !mt-4">
          <div>
            <dt>Party</dt>
            <dd>{[s.party_name, s.station_name, s.state_name].filter(Boolean).join(' · ')}</dd>
          </div>
          <div>
            <dt>Closure</dt>
            <dd>{c.closure_label ?? humanize(c.closure_type)}</dd>
          </div>
          <div>
            <dt>Closed</dt>
            <dd>
              {formatDateTime(c.closed_at)}
              {c.closed_by_name ? ` · ${c.closed_by_name}` : ''}
            </dd>
          </div>
          <div>
            <dt>Lifecycle</dt>
            <dd>
              {formatDateTime(s.created_at)} → {formatDateTime(c.closed_at)} (
              {formatDuration(s.total_duration_seconds)})
            </dd>
          </div>
          {c.remarks ? (
            <div>
              <dt>Remarks</dt>
              <dd>{c.remarks}</dd>
            </div>
          ) : null}
        </dl>

        <h2 className="mx-0 mb-2 mt-5 text-[1rem]">Items</h2>
        <table className="w-full border-collapse text-[0.875rem]">
          <tbody>
            {s.lines.map((l) => (
              <tr key={l.line_no}>
                <td className={cell}>{l.line_no}</td>
                <td className={cell}>
                  {[l.product_code, l.product_name].filter(Boolean).join(' · ')}
                </td>
                <td className={cell}>{l.received_qty} pcs</td>
              </tr>
            ))}
          </tbody>
        </table>

        {s.credit_notes.length > 0 ? (
          <>
            <h2 className="mx-0 mb-2 mt-5 text-[1rem]">Credit notes / JV</h2>
            <ul className="m-0 pl-5">
              {s.credit_notes.map((cn) => (
                <li key={cn.id}>
                  {cn.voucher_no} · {cn.voucher_date ?? ''} ·{' '}
                  {cn.cn_type_label ?? humanize(cn.cn_type_code)} · {cn.total_value}
                </li>
              ))}
            </ul>
          </>
        ) : null}
        {s.dispatches.length > 0 ? (
          <>
            <h2 className="mx-0 mb-2 mt-5 text-[1rem]">Replacement dispatches</h2>
            <ul className="m-0 pl-5">
              {s.dispatches.map((d) => (
                <li key={d.id}>
                  {d.dispatch_no} · {d.qty} pcs · {d.transporter}
                  {d.docket_no ? ` · ${d.docket_no}` : ''} · {formatDateTime(d.dispatched_at)}
                </li>
              ))}
            </ul>
          </>
        ) : null}
        {s.notifications.length > 0 ? (
          <>
            <h2 className="mx-0 mb-2 mt-5 text-[1rem]">Party notified</h2>
            <ul className="m-0 pl-5">
              {s.notifications.map((n) => (
                <li key={n.id}>
                  {n.status_label ?? humanize(n.status_code)} · {humanize(n.channel_code)} ·{' '}
                  {n.recipient} · {formatDateTime(n.sent_at)}
                </li>
              ))}
            </ul>
          </>
        ) : null}

        <h2 className="mx-0 mb-2 mt-5 text-[1rem]">Closure checklist (frozen)</h2>
        <table className="w-full border-collapse text-[0.8125rem]">
          <tbody>
            {items.map((i) => (
              <tr key={i.code}>
                <td className={cell}>{i.applicable ? (i.passed ? 'Pass' : 'Fail') : 'N/A'}</td>
                <td className={cell}>
                  {humanize(i.code)} ({i.rule_ref})
                </td>
                <td className={cell}>{i.explanation}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </article>
    </div>
  );
}
