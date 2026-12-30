/**
 * DEC-115: the credit notes of one date on one list. RMS fills in the amount of every order from the
 * marketplace report; E-Commerce Accounts enters our own numbers and issues them together, all or
 * none. An order that is not ready names its reason and opens its preparation sheet.
 */
import { useCallback, useRef, useState } from 'react';
import { ArrowLeft, ListChecks } from 'lucide-react';

import { PageHeader } from '@/components/erp';
import {
  Badge,
  Button,
  Callout,
  EmptyState,
  ErrorState,
  Field,
  Input,
  LoadingState,
  Modal,
} from '@/components/ui';
import { formatDate } from '@/features/goods-slips/format';
import { useApiQuery } from '@/hooks/useApiQuery';
import { newIdempotencyKey, toApiError, type ApiError } from '@/lib/api/client';

import { refundCnApi } from './api';
import { numbersFrom, PAYMENT_LABEL, rupees } from './format';
import type { CnList, CnListRow } from './types';

interface Props {
  onBack: () => void;
  onOpen: (returnId: string) => void;
}

const sum = (rows: CnListRow[]) =>
  (rows.reduce((t, r) => t + Math.round(Number(r.total ?? 0) * 100), 0) / 100).toFixed(2);

export function CnListPage({ onBack, onOpen }: Props) {
  const [date, setDate] = useState('');
  const query = useApiQuery<CnList>(useCallback(() => refundCnApi.list(date), [date]));
  const [numbers, setNumbers] = useState<Record<string, string>>({});
  const [first, setFirst] = useState('');
  const [cnDate, setCnDate] = useState('');
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const key = useRef(newIdempotencyKey());

  const data = query.data;
  const today = data?.business_today ?? '';
  const day = cnDate || today;
  const ready = data?.rows.filter((r) => r.total !== null) ?? [];
  const waiting = data?.rows.filter((r) => r.total === null) ?? [];
  const numberOf = (r: CnListRow) => (numbers[r.return_id] ?? '').trim();
  const chosen = ready.filter((r) => numberOf(r));
  const used = chosen.map((r) => numberOf(r).toLowerCase());
  const twice = new Set(used.filter((n, i) => used.indexOf(n) !== i));
  const series = numbersFrom(first, ready.length);

  const issue = async () => {
    if (!data?.entry_date) return;
    setBusy(true);
    setError(null);
    try {
      const next = await refundCnApi.issueList(
        {
          entry_date: data.entry_date,
          cn_date: day,
          lines: chosen.map((r) => ({
            return_id: r.return_id,
            cn_no: numberOf(r),
            expected_total: r.total ?? '',
          })),
        },
        key.current,
      );
      setDone(`${String(chosen.length)} credit note(s) issued for ${rupees(sum(chosen))}.`);
      setNumbers({});
      setFirst('');
      key.current = newIdempotencyKey();
      query.setData(next);
      setAsking(false);
    } catch (err) {
      console.error('Issuing the credit note list failed', { err });
      const apiError = toApiError(err);
      setError(apiError);
      if (apiError.status !== 0) key.current = newIdempotencyKey();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-4 p-4 sm:p-6" data-testid="cn-list">
      <Button
        type="button"
        variant="ghost"
        className="min-h-[44px]"
        leftIcon={<ArrowLeft size={16} aria-hidden="true" />}
        onClick={onBack}
      >
        All credit notes
      </Button>
      <PageHeader
        title="Credit Notes of a date"
        icon={<ListChecks size={20} aria-hidden="true" />}
        subtitle="Refunds and General Returns with the amount from the marketplace report. Enter our credit note numbers and issue them together."
      />
      {done ? <Callout tone="success" title={done} /> : null}
      {query.loading && !data ? <LoadingState /> : null}
      {query.error ? <ErrorState error={query.error} onRetry={query.reload} /> : null}
      {data && data.dates.length === 0 ? (
        <EmptyState
          title="No credit note to issue"
          hint="Orders appear here once they are recorded as Refund or General Return."
        />
      ) : null}
      {data && data.dates.length > 0 ? (
        <div className="grid gap-3 rounded-xl border border-border bg-surface p-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Return date">
            {(control) => (
              <select
                {...control}
                className="form-control min-h-[44px] w-full"
                value={data.entry_date ?? ''}
                onChange={(e) => {
                  setDate(e.target.value);
                  setNumbers({});
                  setDone(null);
                }}
              >
                {data.dates.some((d) => d.entry_date === data.entry_date) ? null : (
                  <option value={data.entry_date ?? ''}>{formatDate(data.entry_date)}</option>
                )}
                {data.dates.map((d) => (
                  <option key={d.entry_date} value={d.entry_date}>
                    {`${formatDate(d.entry_date)} (${String(d.orders)})`}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field
            label="CN Date"
            error={day > today ? 'The CN Date cannot be in the future.' : undefined}
          >
            {(control) => (
              <Input
                {...control}
                type="date"
                max={today}
                value={day}
                onChange={(e) => {
                  setCnDate(e.target.value);
                }}
              />
            )}
          </Field>
          <Field label="First CN Number">
            {(control) => (
              <Input
                {...control}
                maxLength={60}
                autoComplete="off"
                value={first}
                onChange={(e) => {
                  setFirst(e.target.value);
                }}
              />
            )}
          </Field>
          <div className="flex items-end">
            <Button
              type="button"
              variant="outline"
              className="min-h-[44px] w-full"
              disabled={!series || ready.length === 0}
              onClick={() => {
                setNumbers(
                  Object.fromEntries(ready.map((r, i) => [r.return_id, series?.[i] ?? ''])),
                );
              }}
            >
              Number all {ready.length} orders
            </Button>
          </div>
        </div>
      ) : null}

      {ready.length > 0 ? (
        <section aria-label="Ready" className="space-y-2">
          <h2 className="m-0 text-h3">
            Ready ({ready.length}) · {rupees(sum(ready))}
          </h2>
          <ul className="m-0 list-none divide-y divide-border rounded-xl border border-border bg-surface p-0">
            {ready.map((r) => (
              <li
                key={r.return_id}
                data-testid={`cn-row-${r.return_no}`}
                className="grid gap-2 p-3 text-sm md:grid-cols-[minmax(0,1fr)_8rem_14rem] md:items-center"
              >
                <Order row={r} />
                <strong className="font-mono md:text-right">{rupees(r.total)}</strong>
                <Input
                  aria-label={`CN Number for ${r.return_no}`}
                  aria-invalid={twice.has(numberOf(r).toLowerCase())}
                  placeholder="CN Number"
                  maxLength={60}
                  autoComplete="off"
                  value={numbers[r.return_id] ?? ''}
                  onChange={(e) => {
                    setNumbers((prev) => ({ ...prev, [r.return_id]: e.target.value }));
                  }}
                />
              </li>
            ))}
          </ul>
          {twice.size > 0 ? (
            <p className="form-control__error" role="alert">
              A credit note number is used twice: {[...twice].join(', ')}
            </p>
          ) : null}
          <Button
            type="button"
            className="min-h-[44px]"
            disabled={chosen.length === 0 || twice.size > 0 || day > today}
            onClick={() => {
              setError(null);
              setAsking(true);
            }}
          >
            Issue {chosen.length} credit note(s)
          </Button>
        </section>
      ) : null}

      {waiting.length > 0 ? (
        <section aria-label="Not ready" className="space-y-2">
          <h2 className="m-0 text-h3">Not ready ({waiting.length})</h2>
          <p className="m-0 text-sm text-foreground-muted">
            Most of them wait for a newer Sales Report. Open an order to check it by hand.
          </p>
          <ul className="m-0 list-none divide-y divide-border rounded-xl border border-border bg-surface p-0">
            {waiting.map((r) => (
              <li
                key={r.return_id}
                className="grid gap-2 p-3 text-sm md:grid-cols-[minmax(0,1fr)_8rem] md:items-center"
              >
                <div>
                  <Order row={r} />
                  <p className="m-0 mt-1 break-words text-foreground-muted">
                    {r.blockers.join('; ')}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-[44px]"
                  aria-label={`Open ${r.return_no}`}
                  onClick={() => {
                    onOpen(r.return_id);
                  }}
                >
                  Open
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {asking ? (
        <Modal
          isOpen
          onClose={() => {
            if (!busy) setAsking(false);
          }}
          closeOnBackdrop={false}
          title="Issue the credit notes"
          footer={
            <>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setAsking(false);
                }}
              >
                Cancel
              </Button>
              <Button
                type="button"
                isLoading={busy}
                onClick={() => {
                  void issue();
                }}
              >
                Issue for {rupees(sum(chosen))}
              </Button>
            </>
          }
        >
          <div className="space-y-3">
            <p className="m-0">
              <strong>{chosen.length}</strong> credit note(s), dated {formatDate(day)}, total{' '}
              <strong>{rupees(sum(chosen))}</strong>.
            </p>
            {ready.length > chosen.length ? (
              <p className="m-0">
                {ready.length - chosen.length} order(s) have no number and are left out.
              </p>
            ) : null}
            <Callout tone="warning">
              An issued Credit Note cannot be changed or issued again. All of them are issued, or
              none.
            </Callout>
            {error ? <ErrorState error={error} title="No credit note was issued" /> : null}
          </div>
        </Modal>
      ) : null}
    </div>
  );
}

function Order({ row }: { row: CnListRow }) {
  return (
    <div className="min-w-0 space-y-1">
      <p className="m-0 break-all font-medium">
        {row.order_id}{' '}
        <span className="text-xs font-normal text-foreground-muted">
          {row.platform_label} · {row.return_no}
        </span>
      </p>
      <p className="m-0 break-words">{row.products}</p>
      <div className="flex flex-wrap items-center gap-2">
        {row.answers.map((a) => (
          <Badge key={a} variant="neutral">
            {a}
          </Badge>
        ))}
        {row.payment_type ? (
          <Badge variant="neutral">{PAYMENT_LABEL[row.payment_type] ?? row.payment_type}</Badge>
        ) : null}
        {row.marketplace_docs.length > 0 ? (
          <span className="break-all text-xs text-foreground-muted">
            {row.platform_label} return document {row.marketplace_docs.join(', ')}
          </span>
        ) : null}
      </div>
      {row.warnings.map((w) => (
        <p key={w} className="m-0 break-words text-xs text-warning-fg">
          {w}
        </p>
      ))}
    </div>
  );
}
