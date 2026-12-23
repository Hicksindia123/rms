/**
 * DEC-97 (user request + answers 2026-12-23): one Calculation Sheet of a party (amounts computed by
 * the server): items, qty, rate, net rate, taxable amount, GST shown separately, totals; PDF
 * download; "Issue CN" in one click (CN No., CN Date, value pre-filled with the TAXABLE total; a
 * different value needs a reason and is shown in the Admin Panel). Loading / error (retry + request
 * id) / success states; table on wide screens, cards on phones (360 px).
 */
import React, { useCallback, useRef, useState } from 'react';
import { Download, FileCheck2 } from 'lucide-react';

import {
  Badge,
  Button,
  Callout,
  ErrorState,
  Input,
  LoadingState,
  Modal,
  Textarea,
} from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import { formatDate, formatDateTime } from '@/features/goods-slips/format';
import { newIdempotencyKey, toApiError, type ApiError } from '@/lib/api/client';

import { invoiceFinderApi, type CalcSheet } from './api';
import { formatQty, formatRate, rupees } from './money';

/** Today in the browser as YYYY-MM-DD (the server refuses a future CN date). */
function today(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const MONEY = /^\d{1,12}(\.\d{1,2})?$/;

interface Props {
  sheetId: string;
  /** invoice_finder.edit: may issue the credit note. */
  canIssue: boolean;
  onClose: () => void;
  /** After a credit note was issued (the party's list refreshes). */
  onChanged: (sheet: CalcSheet) => void;
}

export function CalcSheetModal({
  sheetId,
  canIssue,
  onClose,
  onChanged,
}: Props): React.ReactElement {
  const fetcher = useCallback(() => invoiceFinderApi.sheet(sheetId), [sheetId]);
  const q = useApiQuery<CalcSheet>(fetcher);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [pdfError, setPdfError] = useState<ApiError | null>(null);
  const s = q.data;

  const download = (sheet: CalcSheet) => {
    setPdfBusy(true);
    setPdfError(null);
    invoiceFinderApi.sheetPdf(sheet).then(
      () => {
        setPdfBusy(false);
      },
      (err: unknown) => {
        setPdfBusy(false);
        setPdfError(toApiError(err));
      },
    );
  };

  return (
    <Modal
      isOpen
      size="xl"
      onClose={onClose}
      closeOnBackdrop={false}
      title={s ? `Calculation Sheet ${s.sheet_no}` : 'Calculation Sheet'}
      footer={
        <>
          <Button type="button" variant="ghost" onClick={onClose}>
            Close
          </Button>
          {s ? (
            <Button
              type="button"
              variant="outline"
              isLoading={pdfBusy}
              disabled={pdfBusy}
              leftIcon={<Download size={16} aria-hidden="true" />}
              onClick={() => {
                download(s);
              }}
            >
              Download PDF
            </Button>
          ) : null}
        </>
      }
    >
      {q.error ? (
        <ErrorState
          title="The calculation sheet could not be loaded"
          error={q.error}
          onRetry={q.reload}
        />
      ) : q.loading || !s ? (
        <LoadingState label="Loading the calculation sheet…" />
      ) : (
        <div className="flex min-w-0 flex-col gap-4" data-testid="calc-sheet">
          <div className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
            <p className="m-0 min-w-0 break-words">
              <span className="block text-xs text-foreground-muted">Party</span>
              <span className="font-semibold text-ink-900" data-testid="sheet-party">
                {s.party_name}
              </span>
            </p>
            <p className="m-0 min-w-0">
              <span className="block text-xs text-foreground-muted">Prepared</span>
              {formatDateTime(s.created_at)} by {s.created_by_name ?? '—'}
            </p>
            {s.remarks ? (
              <p className="m-0 min-w-0 break-words sm:col-span-2">
                <span className="block text-xs text-foreground-muted">Remarks</span>
                {s.remarks}
              </p>
            ) : null}
          </div>

          {/* Wide screens: table */}
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full text-sm" data-testid="sheet-table">
              <thead>
                <tr className="border-b border-border text-left text-xs uppercase text-foreground-muted">
                  <th className="py-2 pr-2">#</th>
                  <th className="py-2 pr-2">Item</th>
                  <th className="py-2 pr-2">Bill</th>
                  <th className="py-2 pr-2 text-right">Qty</th>
                  <th className="py-2 pr-2 text-right">Rate</th>
                  <th className="py-2 pr-2 text-right">Net rate</th>
                  <th className="py-2 pr-2 text-right">Amount</th>
                  <th className="py-2 pr-2 text-right">GST</th>
                  <th className="py-2 text-right">Total</th>
                </tr>
              </thead>
              <tbody>
                {s.lines.map((ln) => (
                  <tr key={ln.line_key} className="border-b border-border align-top">
                    <td className="py-2 pr-2 tabular-nums">{ln.line_no}</td>
                    <td className="py-2 pr-2">{ln.product_name}</td>
                    <td className="py-2 pr-2 text-xs">
                      <span className="font-mono">{ln.bill_no}</span>
                      <br />
                      {formatDate(ln.bill_date)}
                    </td>
                    <td className="py-2 pr-2 text-right tabular-nums">
                      {ln.cn_qty}
                      {ln.qty_above_invoice ? (
                        <span className="block text-[11px] text-warning-fg">
                          invoice {formatQty(ln.invoice_qty)}
                        </span>
                      ) : null}
                    </td>
                    <td className="py-2 pr-2 text-right tabular-nums">
                      {formatRate(ln.rate)}
                      {ln.discount_pct ? (
                        <span className="block text-[11px] text-foreground-muted">
                          less {ln.discount_pct}%
                        </span>
                      ) : null}
                    </td>
                    <td className="py-2 pr-2 text-right tabular-nums">{formatRate(ln.net_rate)}</td>
                    <td className="py-2 pr-2 text-right font-semibold tabular-nums">
                      {rupees(ln.taxable_amount)}
                    </td>
                    <td className="py-2 pr-2 text-right tabular-nums">
                      {ln.gst_amount !== null && ln.gst_pct !== null ? (
                        <>
                          {rupees(ln.gst_amount)}
                          <span className="block text-[11px] text-foreground-muted">
                            {ln.gst_pct}%
                          </span>
                        </>
                      ) : (
                        <span className="text-warning-fg">no GST %</span>
                      )}
                    </td>
                    <td className="py-2 text-right tabular-nums">{rupees(ln.total_amount)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="font-semibold text-ink-900">
                  <td className="py-2 pr-2" colSpan={3}>
                    Grand total
                  </td>
                  <td className="py-2 pr-2 text-right tabular-nums">{s.total_qty}</td>
                  <td colSpan={2} />
                  <td className="py-2 pr-2 text-right tabular-nums">{rupees(s.taxable_amount)}</td>
                  <td className="py-2 pr-2 text-right tabular-nums">{rupees(s.gst_amount)}</td>
                  <td className="py-2 text-right tabular-nums">{rupees(s.total_amount)}</td>
                </tr>
              </tfoot>
            </table>
          </div>

          {/* Phones: cards */}
          <ul className="m-0 flex list-none flex-col gap-2 p-0 md:hidden">
            {s.lines.map((ln) => (
              <li key={ln.line_key} className="rounded-lg border border-border p-2 text-sm">
                <p className="m-0 break-words font-medium text-ink-900">
                  {ln.line_no}. {ln.product_name}
                </p>
                <p className="m-0 text-xs text-foreground-muted">
                  Bill <span className="font-mono">{ln.bill_no}</span> · {formatDate(ln.bill_date)}
                </p>
                <p className="m-0 mt-1 tabular-nums">
                  {ln.cn_qty} × {formatRate(ln.net_rate)} ={' '}
                  <span className="font-semibold">{rupees(ln.taxable_amount)}</span>
                </p>
                <p className="m-0 text-xs text-ink-700">
                  {ln.gst_amount !== null && ln.gst_pct !== null
                    ? `GST ${ln.gst_pct}%: ${rupees(ln.gst_amount)} · Total ${rupees(ln.total_amount)}`
                    : 'No GST % for this line'}
                </p>
              </li>
            ))}
          </ul>

          <div
            className="grid grid-cols-1 gap-2 rounded-lg border border-brand-300 bg-brand-50 p-3 text-sm sm:grid-cols-3"
            data-testid="sheet-totals"
          >
            <p className="m-0">
              <span className="block text-xs text-foreground-muted">Taxable amount</span>
              <span className="text-lg font-bold text-brand-700" data-testid="sheet-taxable">
                {rupees(s.taxable_amount)}
              </span>
            </p>
            <p className="m-0">
              <span className="block text-xs text-foreground-muted">GST (shown separately)</span>
              <span className="font-semibold text-ink-900">{rupees(s.gst_amount)}</span>
            </p>
            <p className="m-0">
              <span className="block text-xs text-foreground-muted">Total incl. GST</span>
              <span className="font-semibold text-ink-900">{rupees(s.total_amount)}</span>
            </p>
            {s.gst_missing_lines > 0 ? (
              <p className="m-0 text-xs font-medium text-warning-fg sm:col-span-3">
                {s.gst_missing_lines} line{s.gst_missing_lines === 1 ? '' : 's'} without a GST % (no
                GST added).
              </p>
            ) : null}
          </div>

          {pdfError ? (
            <ErrorState title="The PDF could not be downloaded" error={pdfError} />
          ) : null}

          {s.credit_note ? (
            <Callout tone="success" title="Credit note issued" data-testid="sheet-cn">
              CN {s.credit_note.cn_no} dated {formatDate(s.credit_note.cn_date)} for{' '}
              <strong>{rupees(s.credit_note.cn_value)}</strong>, by{' '}
              {s.credit_note.created_by_name ?? '—'}.
              {s.credit_note.is_value_modified ? (
                <span className="mt-1 block">
                  <Badge variant="warning">Value changed</Badge> Sheet value{' '}
                  {rupees(s.credit_note.sheet_value)}, difference{' '}
                  {rupees(s.credit_note.value_difference)}: {s.credit_note.override_reason}
                </span>
              ) : null}
            </Callout>
          ) : canIssue ? (
            <IssueCreditNote
              sheet={s}
              onIssued={(next) => {
                q.setData(next);
                onChanged(next);
              }}
            />
          ) : (
            <p className="m-0 text-sm text-foreground-muted">No credit note issued yet.</p>
          )}
        </div>
      )}
    </Modal>
  );
}

function IssueCreditNote({
  sheet,
  onIssued,
}: {
  sheet: CalcSheet;
  onIssued: (s: CalcSheet) => void;
}): React.ReactElement {
  const [cnNo, setCnNo] = useState('');
  const [cnDate, setCnDate] = useState(today());
  const [value, setValue] = useState(sheet.taxable_amount);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  // G-16: one key per form, reused on a retry.
  const idem = useRef(newIdempotencyKey());

  const valueOk = MONEY.test(value.trim()) && Number(value) > 0;
  const changed = valueOk && rupees(value.trim()) !== rupees(sheet.taxable_amount);
  const reasonOk = !changed || reason.trim().length >= 3;
  const valid = cnNo.trim() !== '' && cnDate !== '' && cnDate <= today() && valueOk && reasonOk;

  const submit = () => {
    setBusy(true);
    setError(null);
    invoiceFinderApi
      .issueCreditNote(
        sheet.id,
        {
          cn_no: cnNo.trim(),
          cn_date: cnDate,
          cn_value: value.trim(),
          reason: changed ? reason.trim() : null,
        },
        idem.current,
      )
      .then(
        (next) => {
          setBusy(false);
          onIssued(next);
        },
        (err: unknown) => {
          setBusy(false);
          setError(toApiError(err));
        },
      );
  };

  return (
    <section
      className="rounded-lg border border-border p-3"
      aria-label="Issue credit note"
      data-testid="issue-cn"
    >
      <h3 className="m-0 mb-2 text-sm font-semibold text-ink-900">Issue credit note</h3>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="min-w-0">
          <label htmlFor="cn-no" className="form-label">
            CN No.
          </label>
          <Input
            id="cn-no"
            value={cnNo}
            maxLength={60}
            autoComplete="off"
            onChange={(e) => {
              setCnNo(e.target.value);
            }}
          />
        </div>
        <div className="min-w-0">
          <label htmlFor="cn-date" className="form-label">
            CN Date
          </label>
          <Input
            id="cn-date"
            type="date"
            max={today()}
            value={cnDate}
            onChange={(e) => {
              setCnDate(e.target.value);
            }}
          />
        </div>
        <div className="min-w-0">
          <label htmlFor="cn-value" className="form-label">
            CN Value (₹)
          </label>
          <Input
            id="cn-value"
            inputMode="decimal"
            value={value}
            error={valueOk ? undefined : 'An amount above 0, at most 2 decimals'}
            helperText={`Sheet value (taxable) ${rupees(sheet.taxable_amount)}`}
            onChange={(e) => {
              setValue(e.target.value.replace(/[^\d.]/g, ''));
            }}
          />
        </div>
      </div>
      {changed ? (
        <div className="mt-3">
          <label htmlFor="cn-reason" className="form-label">
            Reason for the changed value (required, shown to the Admin)
          </label>
          <Textarea
            id="cn-reason"
            rows={2}
            maxLength={500}
            value={reason}
            onChange={(e) => {
              setReason(e.target.value);
            }}
          />
        </div>
      ) : null}
      {error ? <ErrorState title="The credit note was not issued" error={error} /> : null}
      <div className="mt-3 flex justify-end">
        <Button
          type="button"
          disabled={!valid || busy}
          isLoading={busy}
          leftIcon={<FileCheck2 size={16} aria-hidden="true" />}
          onClick={submit}
        >
          Issue CN
        </Button>
      </div>
    </section>
  );
}
