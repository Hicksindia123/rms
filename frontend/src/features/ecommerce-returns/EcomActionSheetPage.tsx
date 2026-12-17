/**
 * DEC-76: one E-Commerce Action Sheet (the "replacement slip / advice" of an e-commerce batch).
 * Printable: company, sheet no, PLATFORM, date, every order id with Qty Received and Qty Issue CN
 * (Refund → the executive's qty; Free Replacement → 0). E-Commerce Accounts enters the credit note
 * (number, date, value, remarks: the offline Accounts data, DEC-71) and completes the sheet.
 */
import React, { useCallback, useRef, useState } from 'react';
import { ArrowLeft, Printer, RefreshCw } from 'lucide-react';

import { DocumentLayout } from '@/components/erp';
import { Badge, Button, ErrorState, Input, LoadingState, Textarea } from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import { newIdempotencyKey, toApiError, type ApiError } from '@/lib/api/client';
import { formatDate, formatDateTime } from '@/features/goods-slips/format';

import { settlementApi } from './api';
import type { ActionSheet } from './types';

interface Props {
  sheetId: string;
  canIssueCn: boolean;
  onBack: () => void;
  onOpenReturn: (returnId: string) => void;
}

export const EcomActionSheetPage: React.FC<Props> = ({
  sheetId,
  canIssueCn,
  onBack,
  onOpenReturn,
}) => {
  const fetcher = useCallback(() => settlementApi.sheet(sheetId), [sheetId]);
  const query = useApiQuery<ActionSheet>(fetcher);

  const toolbar = (
    <>
      <Button
        type="button"
        variant="ghost"
        onClick={onBack}
        leftIcon={<ArrowLeft size={16} aria-hidden="true" />}
      >
        Action sheets
      </Button>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={query.reload}
          leftIcon={<RefreshCw size={16} aria-hidden="true" />}
        >
          Refresh
        </Button>
        {query.data ? (
          <Button
            type="button"
            variant="primary"
            data-testid="sheet-print"
            onClick={() => {
              window.print();
            }}
            leftIcon={<Printer size={16} aria-hidden="true" />}
          >
            Print
          </Button>
        ) : null}
      </div>
    </>
  );

  if (query.error) {
    return (
      <DocumentLayout toolbar={toolbar} sheetLabel="Action sheet">
        <ErrorState error={query.error} onRetry={query.reload} title="Could not load the sheet" />
      </DocumentLayout>
    );
  }
  const s = query.data;
  if (!s) {
    return (
      <DocumentLayout toolbar={toolbar} sheetLabel="Action sheet">
        <LoadingState label="Loading action sheet…" />
      </DocumentLayout>
    );
  }

  /** Quantity cells: right-aligned figures (`!` beats the unlayered `.print-note__table` rule). */
  const qty = '!text-right tabular-nums';

  return (
    <div data-testid="ecom-action-sheet">
      <DocumentLayout
        toolbar={toolbar}
        sheetLabel={`Action sheet ${s.sheet_no}`}
        sheetClassName="print-note"
        notice={
          canIssueCn && s.status === 'PENDING_ACCOUNTS' && s.total_cn_qty > 0 ? (
            <IssueCnForm sheet={s} onDone={query.setData} />
          ) : undefined
        }
      >
        <div className="space-y-4">
          <header className="space-y-1 text-center">
            {s.company_name ? <div className="text-sm font-semibold">{s.company_name}</div> : null}
            <h1 className="m-0 text-lg font-bold">E-Commerce Action Sheet</h1>
            <div className="text-2xl font-extrabold tracking-wide" data-testid="sheet-platform">
              {s.platform_label}
            </div>
          </header>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm sm:grid-cols-4">
            <div>
              <dt className="text-xs text-foreground-muted">Sheet No</dt>
              <dd className="m-0 break-all font-semibold">{s.sheet_no}</dd>
            </div>
            <div>
              <dt className="text-xs text-foreground-muted">Date</dt>
              <dd className="m-0">{formatDate(s.created_at.slice(0, 10))}</dd>
            </div>
            <div>
              <dt className="text-xs text-foreground-muted">Status</dt>
              <dd className="m-0">
                <Badge variant={s.status === 'COMPLETED' ? 'success' : 'warning'}>
                  {s.status_label}
                </Badge>
              </dd>
            </div>
            <div>
              <dt className="text-xs text-foreground-muted">Prepared by</dt>
              <dd className="m-0">{s.created_by_name ?? '—'}</dd>
            </div>
          </dl>

          {/* Phones: one card per product line (DEC-91: an order can have several). Wider screens and print: the table. */}
          <ul className="m-0 list-none space-y-2 p-0 sm:hidden print:hidden" aria-label="Orders">
            {s.lines.map((l) => (
              <li key={l.item_id} className="rounded-card border border-border p-3 text-sm">
                <button
                  type="button"
                  className="min-h-[44px] w-full border-0 bg-transparent p-0 text-left"
                  onClick={() => {
                    onOpenReturn(l.return_id);
                  }}
                >
                  <div className="break-words font-semibold">Order {l.order_id}</div>
                  <div className="break-words text-ink-700">{l.product_text}</div>
                  <div className="tabular-nums">
                    Qty Received <strong>{l.qty_received}</strong> · Qty Issue CN{' '}
                    <strong>{l.cn_qty}</strong>
                  </div>
                  <div className="text-xs text-foreground-muted">
                    {l.resolution_label} {l.resolution_qty} · Store {l.good_qty} · Repair{' '}
                    {l.repair_qty} · Wastage {l.wastage_qty} · {l.status_label}
                  </div>
                </button>
              </li>
            ))}
          </ul>
          <div
            className="hidden overflow-x-auto sm:block print:block print:overflow-visible"
            tabIndex={0}
            role="region"
            aria-label="Orders table"
          >
            <table className="print-note__table" data-testid="sheet-table">
              <thead>
                <tr>
                  <th scope="col">#</th>
                  <th scope="col">Order ID</th>
                  <th scope="col">Product</th>
                  <th scope="col">Portal</th>
                  <th scope="col" className={qty}>
                    Qty Received
                  </th>
                  <th scope="col" className={qty}>
                    Qty Issue CN
                  </th>
                  <th scope="col">Store / Repair / Wastage</th>
                </tr>
              </thead>
              <tbody>
                {s.lines.map((l, i) => (
                  <tr key={l.item_id}>
                    <td className="tabular-nums">{i + 1}</td>
                    <td className="break-all">
                      <button
                        type="button"
                        className="border-0 bg-transparent p-0 text-left font-semibold text-brand-700 underline print:text-ink-950 print:no-underline"
                        onClick={() => {
                          onOpenReturn(l.return_id);
                        }}
                      >
                        {l.order_id}
                      </button>
                    </td>
                    <td>{l.product_text}</td>
                    <td>
                      {l.resolution_label} ({l.resolution_qty})
                    </td>
                    <td className={qty}>{l.qty_received}</td>
                    <td className={qty}>
                      <strong>{l.cn_qty}</strong>
                    </td>
                    <td className="tabular-nums">
                      {l.good_qty} / {l.repair_qty} / {l.wastage_qty}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th colSpan={4}>
                    Total ({s.orders} order(s)
                    {s.lines.length > s.orders ? `, ${String(s.lines.length)} products` : ''})
                  </th>
                  <th className={qty}>{s.total_received}</th>
                  <th className={qty}>{s.total_cn_qty}</th>
                  <th />
                </tr>
              </tfoot>
            </table>
          </div>
          <p className="m-0 text-sm tabular-nums sm:hidden print:hidden">
            Total: {s.orders} order(s) · Qty Received <strong>{s.total_received}</strong> · Qty
            Issue CN <strong>{s.total_cn_qty}</strong>
          </p>

          {/* The credit note and the signatures land on the last page together. */}
          <div className="print-keep space-y-4">
            <section className="space-y-1 text-sm" aria-label="Credit note">
              <h2 className="m-0 text-base font-semibold">Credit note</h2>
              {s.total_cn_qty === 0 ? (
                <p className="m-0">
                  No credit note: every order on this sheet is a free replacement.
                </p>
              ) : s.cn_no ? (
                <p className="m-0" data-testid="sheet-cn">
                  CN No <strong>{s.cn_no}</strong> · {s.cn_date ? formatDate(s.cn_date) : ''} · ₹
                  {s.cn_value}
                  {s.completed_by_name ? ` · by ${s.completed_by_name}` : ''}
                  {s.completed_at ? ` on ${formatDateTime(s.completed_at)}` : ''}
                  {s.remarks ? ` · “${s.remarks}”` : ''}
                </p>
              ) : (
                <p className="m-0">
                  Pending with Accounts: credit note for {s.total_cn_qty} pc(s).
                </p>
              )}
            </section>

            <div className="print-note__signatures">
              <div className="print-note__signature">Unboxing</div>
              <div className="print-note__signature">Accounts</div>
            </div>
          </div>
        </div>
      </DocumentLayout>
    </div>
  );
};

function IssueCnForm({ sheet, onDone }: { sheet: ActionSheet; onDone: (s: ActionSheet) => void }) {
  const [cnNo, setCnNo] = useState('');
  const [cnDate, setCnDate] = useState(sheet.business_today);
  const [cnValue, setCnValue] = useState('');
  const [remarks, setRemarks] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef(newIdempotencyKey());

  const save = async () => {
    setFieldError(null);
    if (!cnNo.trim() || !cnDate || !(Number(cnValue) > 0)) {
      setFieldError('Enter the CN number, date and value');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const done = await settlementApi.complete(
        sheet.id,
        {
          cn_no: cnNo.trim(),
          cn_date: cnDate,
          cn_value: Number(cnValue).toFixed(2),
          remarks: remarks.trim() || null,
        },
        key.current,
      );
      onDone(done);
    } catch (err) {
      console.error('Issuing the credit note failed', { sheetId: sheet.id, err });
      setError(toApiError(err));
      key.current = newIdempotencyKey();
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      className="no-print space-y-3 rounded-card border border-warning-border bg-warning-soft p-4"
      data-testid="sheet-issue-cn"
    >
      <h2 className="m-0 text-base font-semibold">
        Issue credit note · {sheet.total_cn_qty} pc(s)
      </h2>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div>
          <label htmlFor="cn-no" className="form-control__label">
            CN No <span className="text-danger-fg">*</span>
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
        <div>
          <label htmlFor="cn-date" className="form-control__label">
            CN Date <span className="text-danger-fg">*</span>
          </label>
          <Input
            id="cn-date"
            type="date"
            max={sheet.business_today}
            value={cnDate}
            onChange={(e) => {
              setCnDate(e.target.value);
            }}
          />
        </div>
        <div>
          <label htmlFor="cn-value" className="form-control__label">
            CN Value (₹) <span className="text-danger-fg">*</span>
          </label>
          <Input
            id="cn-value"
            type="number"
            inputMode="decimal"
            min={0.01}
            step={0.01}
            value={cnValue}
            onChange={(e) => {
              setCnValue(e.target.value);
            }}
          />
        </div>
      </div>
      <div>
        <label htmlFor="cn-remarks" className="form-control__label">
          Remarks
        </label>
        <Textarea
          id="cn-remarks"
          rows={2}
          maxLength={1000}
          value={remarks}
          onChange={(e) => {
            setRemarks(e.target.value);
          }}
        />
      </div>
      {fieldError ? (
        <p className="form-control__error m-0" role="alert">
          {fieldError}
        </p>
      ) : null}
      {error ? <ErrorState error={error} title="Could not issue the credit note" /> : null}
      <Button
        type="button"
        className="min-h-[44px] w-full sm:w-auto"
        disabled={busy}
        data-testid="sheet-complete"
        onClick={() => {
          void save();
        }}
      >
        Issue CN and complete
      </Button>
    </section>
  );
}
