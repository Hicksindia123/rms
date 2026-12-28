/**
 * DEC-102 (user request 2026-12-28): orders the E-Commerce Executive marked Refund (from the
 * portal / ticket). E-Commerce Accounts issues ONE credit note per order (CN no., date, value) -
 * right away, it does not wait for the goods. A free replacement never appears here. Read-only
 * roles (Management) see the list without the form.
 */
import React, { useCallback, useRef, useState } from 'react';
import { FileText, RefreshCw } from 'lucide-react';

import { PageHeader } from '@/components/erp';
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  Input,
  LoadingState,
  Modal,
  Textarea,
} from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import { newIdempotencyKey, toApiError, type ApiError } from '@/lib/api/client';
import { formatDateTime } from '@/features/goods-slips/format';
import { CHOICE_OPTION, CHOICE_STRIP } from './choiceStrip';

import { settlementApi } from './api';
import type { RefundList, RefundRow } from './types';

interface Props {
  onOpen: (returnId: string) => void;
}

type State = 'PENDING' | 'ISSUED';

export const EcomRefundCnsPage: React.FC<Props> = ({ onOpen }) => {
  const [state, setState] = useState<State>('PENDING');
  const fetcher = useCallback(() => settlementApi.refunds(state), [state]);
  const query = useApiQuery<RefundList>(fetcher);
  const [issuing, setIssuing] = useState<RefundRow | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const rows = query.data?.rows ?? [];
  const canIssue = query.data?.can_issue ?? false;

  return (
    <div className="mx-auto max-w-5xl space-y-4 p-4 sm:p-6" data-testid="ecom-refund-cns">
      <PageHeader
        title="E-Commerce Refund CN"
        icon={<FileText size={20} aria-hidden="true" />}
        subtitle="Orders the E-Commerce Executive marked Refund: issue the credit note (one per order). Free replacements need none."
        actions={
          <Button type="button" variant="outline" className="min-h-[44px]" onClick={query.reload}>
            <RefreshCw className="h-4 w-4" aria-hidden="true" /> Refresh
          </Button>
        }
      />
      <div className={CHOICE_STRIP} role="tablist" aria-label="Refunds">
        {(['PENDING', 'ISSUED'] as const).map((s) => (
          <button
            key={s}
            type="button"
            role="tab"
            aria-selected={state === s}
            className={CHOICE_OPTION}
            onClick={() => {
              setState(s);
            }}
          >
            {s === 'PENDING' ? 'CN to issue' : 'CN issued'}
          </button>
        ))}
      </div>
      {done ? (
        <p
          className="rounded-lg border border-success-border bg-success-soft p-3 text-sm text-success-fg"
          role="status"
          data-testid="refund-cn-done"
        >
          {done}
        </p>
      ) : null}

      {query.error ? (
        <ErrorState error={query.error} onRetry={query.reload} title="Could not load the refunds" />
      ) : !query.data ? (
        <LoadingState label="Loading refunds…" />
      ) : rows.length === 0 ? (
        <EmptyState
          title={state === 'PENDING' ? 'No credit note to issue' : 'No credit note issued yet'}
          hint="Orders appear here when the E-Commerce Executive records a Refund."
        />
      ) : (
        <ul className="m-0 list-none space-y-3 p-0" aria-label="Refunded orders">
          {rows.map((r) => (
            <li
              key={r.return_id}
              className="space-y-2 rounded-xl border border-border bg-surface p-4 shadow-sm"
              data-testid={`refund-${r.return_no}`}
            >
              <button
                type="button"
                className="min-h-[44px] w-full space-y-1 border-0 bg-transparent p-0 text-left"
                onClick={() => {
                  onOpen(r.return_id);
                }}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold">{r.return_no}</span>
                  <Badge variant="neutral">{r.platform_label}</Badge>
                  <span className="break-all text-sm text-ink-600">Order {r.order_id}</span>
                </div>
                <div className="break-words text-sm">{r.products}</div>
                <div className="flex flex-wrap items-center gap-2 text-xs text-foreground-muted">
                  <Badge variant="warning">Refund qty {r.refund_qty}</Badge>
                  <span>
                    {r.status_label} · refund recorded {formatDateTime(r.resolved_at)}
                  </span>
                </div>
              </button>
              {r.credit_note ? (
                <p className="m-0 text-sm text-ink-700" data-testid="refund-cn">
                  CN <strong>{r.credit_note.cn_no}</strong> · {r.credit_note.cn_date} · ₹
                  {r.credit_note.cn_value}
                  {r.credit_note.created_by_name ? ` · by ${r.credit_note.created_by_name}` : ''}
                  {r.credit_note.remarks ? ` · ${r.credit_note.remarks}` : ''}
                </p>
              ) : canIssue ? (
                <Button
                  type="button"
                  size="md"
                  onClick={() => {
                    setDone(null);
                    setIssuing(r);
                  }}
                >
                  Issue credit note
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {issuing && query.data ? (
        <IssueCnDialog
          row={issuing}
          today={query.data.business_today}
          onClose={() => {
            setIssuing(null);
          }}
          onDone={(text) => {
            setIssuing(null);
            setDone(text);
            query.reload();
          }}
        />
      ) : null}
    </div>
  );
};

function IssueCnDialog({
  row,
  today,
  onClose,
  onDone,
}: {
  row: RefundRow;
  today: string;
  onClose: () => void;
  onDone: (text: string) => void;
}): React.ReactElement {
  const [cnNo, setCnNo] = useState('');
  const [cnDate, setCnDate] = useState(today);
  const [cnValue, setCnValue] = useState('');
  const [remarks, setRemarks] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const key = useRef(newIdempotencyKey());
  const value = Number(cnValue);
  const valid = cnNo.trim() !== '' && cnDate !== '' && cnDate <= today && value > 0;

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await settlementApi.issueRefundCn(
        row.return_id,
        { cn_no: cnNo.trim(), cn_date: cnDate, cn_value: cnValue, remarks: remarks.trim() || null },
        key.current,
      );
      onDone(`${row.return_no}: credit note ${cnNo.trim()} issued.`);
    } catch (err) {
      console.error('Issuing the refund credit note failed', { err });
      setError(toApiError(err));
      key.current = newIdempotencyKey();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      closeOnBackdrop={false}
      title={`Credit note · ${row.return_no}`}
      footer={
        <div className="flex w-full flex-wrap justify-between gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            isLoading={busy}
            disabled={!valid}
            onClick={() => {
              void save();
            }}
          >
            Issue credit note
          </Button>
        </div>
      }
    >
      <div className="space-y-3" data-testid="refund-cn-dialog">
        <p className="m-0 text-sm text-ink-700">
          {row.platform_label} · Order {row.order_id} · refund qty {row.refund_qty}
        </p>
        <div>
          <label className="form-label" htmlFor="cn-no">
            CN No.
          </label>
          <Input
            id="cn-no"
            maxLength={60}
            value={cnNo}
            onChange={(e) => {
              setCnNo(e.target.value);
            }}
          />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="form-label" htmlFor="cn-date">
              CN date
            </label>
            <Input
              id="cn-date"
              type="date"
              max={today}
              value={cnDate}
              onChange={(e) => {
                setCnDate(e.target.value);
              }}
            />
          </div>
          <div>
            <label className="form-label" htmlFor="cn-value">
              CN value (₹)
            </label>
            <Input
              id="cn-value"
              type="number"
              inputMode="decimal"
              min="0.01"
              step="0.01"
              value={cnValue}
              onChange={(e) => {
                setCnValue(e.target.value);
              }}
            />
          </div>
        </div>
        <div>
          <label className="form-label" htmlFor="cn-remarks">
            Remarks (optional)
          </label>
          <Textarea
            id="cn-remarks"
            rows={2}
            maxLength={500}
            value={remarks}
            onChange={(e) => {
              setRemarks(e.target.value);
            }}
          />
        </div>
        {error ? <ErrorState error={error} title="Credit note not issued" /> : null}
      </div>
    </Modal>
  );
}
