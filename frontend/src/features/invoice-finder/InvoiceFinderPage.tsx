/**
 * DEC-93 (user request 2026-12-22): Party Invoice Finder for the Accounts Department.
 *
 * Search a party -> every historical invoice with its product lines (bill no., date, product,
 * original qty, original rate) -> enter a credit-note quantity on any line -> amount = qty x the
 * line's NET rate (original Rate less the invoice line discount; the amount at the original Rate is
 * shown beside it, user decision 2026-12-22), shown at once, with a running summary. A calculation helper only: nothing
 * is posted, saved or sent; the invoice data (a read-only copy of the Google Sheet "Item wise")
 * never changes here.
 *
 * Quantities live in memory per party (switching party and back keeps them; filters never clear
 * them). Money is exact (BigInt paise, ./money.ts). Loading / empty / error (retry + request id)
 * states; 360 px: each line is a labelled card, no horizontal scroll; >= 768 px: aligned columns.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CloudDownload,
  Eraser,
  FileSearch,
  FileSpreadsheet,
  FilterX,
  RefreshCw,
  Upload,
  X,
} from 'lucide-react';

import {
  AsyncCombobox,
  Badge,
  Button,
  Callout,
  Card,
  Checkbox,
  EmptyState,
  ErrorState,
  Input,
  LoadingState,
  StickyActionBar,
  type ComboboxOption,
} from '@/components/ui';
import { useConfirm } from '@/components/ui/dialog-api';
import { PageHeader } from '@/components/erp';
import { useApiQuery } from '@/hooks/useApiQuery';
import { formatDate, formatDateTime } from '@/features/goods-slips/format';
import { newIdempotencyKey, toApiError, type ApiError } from '@/lib/api/client';
import { cn } from '@/lib/utils';

import { CalcSheetModal } from './CalcSheetModal';
import { GstRatesPanel } from './GstRatesPanel';
import { loadSelection, saveSelection, type QtyMap } from './selection';
import {
  invoiceFinderApi,
  type Dataset,
  type FinderStatus,
  type Invoice,
  type InvoiceLine,
  type CalcSheet,
  type PartyInvoices,
} from './api';
import {
  QTY_PATTERN,
  amountPaise,
  exceeds,
  gstPaise,
  formatPaise,
  formatQty,
  formatRate,
  parseQty,
  rupees,
} from './money';

interface Props {
  /** invoice_finder.create: refresh the dataset from the Google Sheet / upload a CSV. */
  canImport: boolean;
  /** invoice_finder.edit: set the GST % per product (DEC-93). */
  canEditGst: boolean;
  /** DEC-97 invoice_finder.edit: tick lines, generate calculation sheets, issue their CN. */
  canSheet: boolean;
}

const PAGE_SIZE = 20;

/** Where a line's GST % comes from (DEC-93). */
const GST_BASIS: Record<string, string> = {
  BILL: 'shown by this bill',
  LEARNED: 'learned from other bills',
  MANUAL: 'set by Accounts',
};

/** Plain-language names of the data checks (codes from the backend import). */
const ISSUE_TEXT: Record<string, string> = {
  RATE_MISSING: 'lines without a rate',
  RATE_ZERO: 'lines with a zero rate',
  DISCOUNTED: 'lines with a line discount (Rate is before the discount)',
  VALUE_MISMATCH: 'lines whose value differs from Qty × Rate',
  DUPLICATE_ROW: 'repeated rows (kept, flagged)',
  INV_MULTI_PARTY: 'lines of a bill no. used for more than one party',
  INV_MULTI_DATE: 'lines of a bill no. with more than one date',
  INV_MULTI_AMOUNT: 'lines of a bill no. with more than one Bill Amount',
  INV_TOTAL_MISMATCH: 'lines of bills whose Bill Amount differs from the sum of their lines',
  GST_UNKNOWN: 'lines whose GST % could not be learned (set it under "GST % per product")',
};

interface Filters {
  product: string;
  invoice: string;
  from: string;
  to: string;
  onlyEntered: boolean;
}
const NO_FILTERS: Filters = { product: '', invoice: '', from: '', to: '', onlyEntered: false };

interface LineCalc {
  qty: bigint | null;
  /** The credit-note amount: qty x the NET rate (original Rate less the line discount). */
  amount: bigint | null;
  /** qty x the original Rate (before the line discount); shown beside a discounted amount. */
  gross: bigint | null;
  /** GST on `amount` at the line's GST % (null = GST % not known or no amount). */
  gst: bigint | null;
  over: boolean;
}

/** DEC-93 (user decision 2026-12-22): credit notes use the net rate after the invoice line
 * discount; the amount at the original Rate is shown alongside. Without a discount both agree. */
function calcLine(line: InvoiceLine, raw: string | undefined): LineCalc {
  const parsed = parseQty(raw ?? '');
  if (parsed.kind !== 'ok') return { qty: null, amount: null, gross: null, gst: null, over: false };
  const usable = line.rate !== null && !line.flags.includes('RATE_ZERO');
  const amount = usable ? amountPaise(parsed.qty, line.rate, line.discount_pct) : null;
  return {
    qty: parsed.qty,
    amount,
    gross: usable ? amountPaise(parsed.qty, line.rate) : null,
    gst: amount !== null ? gstPaise(amount, line.gst_pct) : null,
    over: exceeds(parsed.qty, line.quantity),
  };
}

/** Net rate for display: Rate less the line discount, in paise precision (₹97.75). */
function netRate(rate: string | null, discountPct: string | null): string {
  const p = amountPaise(1n, rate, discountPct);
  return p === null ? '' : formatPaise(p);
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toUpperCase();

const hasQty = (raw: string | undefined): boolean => {
  const p = parseQty(raw ?? '');
  return p.kind === 'ok' && p.qty > 0n;
};

// ------------------------------------------------------------------ dataset panel

function DatasetPanel({
  status,
  canImport,
  onImported,
}: {
  status: FinderStatus;
  canImport: boolean;
  onImported: (ds: Dataset) => void;
}): React.ReactElement {
  const [busy, setBusy] = useState<'sheet' | 'file' | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const ds = status.dataset;

  const run = (
    kind: 'sheet' | 'file',
    call: () => Promise<{ dataset: Dataset; unchanged: boolean }>,
  ) => {
    setBusy(kind);
    setError(null);
    setMessage(null);
    call()
      .then((res) => {
        setMessage(
          res.unchanged
            ? 'Already up to date: the data has not changed since the last refresh.'
            : `Loaded ${res.dataset.lines_imported.toLocaleString('en-IN')} invoice lines.`,
        );
        onImported(res.dataset);
      })
      .catch((err: unknown) => {
        setError(toApiError(err));
      })
      .finally(() => {
        setBusy(null);
      });
  };

  const issues = ds ? Object.entries(ds.issue_counts).filter(([, n]) => n > 0) : [];

  return (
    <Card as="section" className="space-y-3 p-3" aria-label="Invoice data">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 text-xs text-foreground-muted" data-testid="dataset-info">
          {ds ? (
            <>
              <p className="m-0 text-sm font-medium text-ink-900">
                {ds.lines_imported.toLocaleString('en-IN')} invoice lines ·{' '}
                {ds.invoice_count.toLocaleString('en-IN')} invoices ·{' '}
                {ds.party_count.toLocaleString('en-IN')} parties
              </p>
              <p className="m-0 break-words">
                Refreshed {formatDateTime(ds.imported_at)}
                {ds.imported_by_name ? ` by ${ds.imported_by_name}` : ''} from{' '}
                {ds.source === 'GOOGLE_SHEET' ? `Google Sheet "${ds.source_ref}"` : ds.source_ref}
                {ds.rows_rejected > 0 ? ` · ${String(ds.rows_rejected)} rows not loaded` : ''}
              </p>
            </>
          ) : (
            <p className="m-0 text-sm text-ink-900">No invoice data has been loaded yet.</p>
          )}
        </div>
        {canImport ? (
          <div className="flex flex-wrap gap-2">
            {status.sheet_configured ? (
              <Button
                type="button"
                variant="outline"
                className="min-h-[44px]"
                leftIcon={<CloudDownload size={16} aria-hidden="true" />}
                disabled={busy !== null}
                onClick={() => {
                  run('sheet', () => invoiceFinderApi.refresh(newIdempotencyKey()));
                }}
              >
                {busy === 'sheet' ? 'Refreshing…' : 'Refresh from Google Sheet'}
              </Button>
            ) : null}
            <label
              className={cn(
                'btn btn--outline inline-flex min-h-[44px] cursor-pointer items-center gap-2',
                busy !== null && 'pointer-events-none opacity-60',
              )}
            >
              <Upload size={16} aria-hidden="true" />
              {busy === 'file' ? 'Uploading…' : 'Upload CSV'}
              <input
                type="file"
                accept=".csv,text/csv"
                className="sr-only"
                disabled={busy !== null}
                aria-label="Upload the Item wise CSV"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file) return;
                  run('file', async () =>
                    invoiceFinderApi.importCsv(file.name, await file.text(), newIdempotencyKey()),
                  );
                }}
              />
            </label>
          </div>
        ) : null}
      </div>
      {message ? (
        <Callout tone="success" role="status">
          {message}
        </Callout>
      ) : null}
      {error ? <ErrorState title="The invoice data could not be refreshed" error={error} /> : null}
      {ds && (issues.length > 0 || ds.rejected_sample.length > 0) ? (
        <details className="text-xs text-ink-700">
          <summary className="min-h-[44px] cursor-pointer py-3 font-medium sm:min-h-0 sm:py-1">
            Data checks on the source sheet (flagged for review, never changed)
          </summary>
          <ul className="m-0 mt-1 list-disc space-y-0.5 pl-5">
            {issues.map(([code, n]) => (
              <li key={code}>
                {n.toLocaleString('en-IN')} {ISSUE_TEXT[code] ?? code}
              </li>
            ))}
            {ds.rejected_sample.slice(0, 20).map((r) => (
              <li key={`row-${String(r.row)}`}>
                Sheet row {r.row} not loaded: {r.reason}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </Card>
  );
}

// ------------------------------------------------------------------ one product line

function LineRow({
  line,
  value,
  onChange,
  ticked,
  onTick,
  canTick,
}: {
  line: InvoiceLine;
  value: string;
  onChange: (v: string) => void;
  /** DEC-97: ticked for the calculation sheet. */
  ticked: boolean;
  onTick: (on: boolean) => void;
  canTick: boolean;
}): React.ReactElement {
  const calc = calcLine(line, value);
  const entered = calc.qty !== null && calc.qty > 0n;
  const tickable = canTick && entered && calc.amount !== null;
  const zero = line.flags.includes('RATE_ZERO');
  const noRate = line.rate === null;
  const inputId = `cn-qty-${line.line_key}`;

  let amountCell: React.ReactNode;
  if (noRate) amountCell = <span className="text-danger-fg">Rate Not Available</span>;
  else if (zero) amountCell = <span className="text-warning-fg">Zero rate on invoice</span>;
  else if (calc.amount !== null)
    amountCell = (
      <span className="text-base font-bold text-brand-700" data-testid="line-amount">
        {formatPaise(calc.amount)}
      </span>
    );
  else amountCell = <span className="text-foreground-muted">—</span>;

  return (
    <li
      className={cn(
        'grid grid-cols-2 gap-x-3 gap-y-2 rounded-lg border p-2 md:grid-cols-[minmax(0,2.4fr)_minmax(0,0.8fr)_minmax(0,1fr)_minmax(0,1.1fr)_minmax(0,1.2fr)] md:items-center',
        entered ? 'border-brand-400 bg-brand-50/60' : 'border-border',
        ticked && tickable && 'ring-2 ring-brand-500',
      )}
      data-testid="invoice-line"
      data-entered={entered ? 'true' : 'false'}
      data-ticked={ticked && tickable ? 'true' : 'false'}
    >
      <div className="col-span-2 min-w-0 md:col-span-1">
        <p className="m-0 break-words text-sm font-medium text-ink-900">{line.product_name}</p>
        <div className="mt-0.5 flex flex-wrap gap-1">
          {line.discount_pct && line.flags.includes('DISCOUNTED') ? (
            <Badge variant="info">
              Line discount {line.discount_pct}% · net {netRate(line.rate, line.discount_pct)}
            </Badge>
          ) : null}
          {line.flags.includes('DUPLICATE_ROW') ? (
            <Badge variant="warning">Repeated row in sheet</Badge>
          ) : null}
          {line.flags.includes('VALUE_MISMATCH') ? (
            <Badge variant="warning">Value ≠ Qty × Rate</Badge>
          ) : null}
        </div>
      </div>
      <div className="min-w-0">
        <span className="block text-[11px] text-foreground-muted md:hidden">Invoice qty</span>
        <span className="text-sm tabular-nums text-ink-900">{formatQty(line.quantity)}</span>
      </div>
      <div className="min-w-0">
        <span className="block text-[11px] text-foreground-muted md:hidden">Original rate</span>
        <span className="text-sm tabular-nums text-ink-900">
          {noRate ? (
            <span className="text-danger-fg">Rate Not Available</span>
          ) : (
            formatRate(line.rate ?? '')
          )}
        </span>
      </div>
      <div className="min-w-0">
        <label
          htmlFor={inputId}
          className="block text-[11px] font-medium text-brand-700 md:sr-only"
        >
          Credit note qty
        </label>
        <Input
          id={inputId}
          inputMode="numeric"
          autoComplete="off"
          placeholder={noRate || zero ? 'n/a' : '0'}
          aria-label={`Credit note quantity for ${line.product_name}`}
          className={cn(
            'min-h-[44px] w-full border-brand-300 bg-brand-50/40 text-right tabular-nums',
            calc.over && 'border-warning-border',
          )}
          disabled={noRate || zero}
          value={value}
          onChange={(e) => {
            const v = e.target.value.trim();
            // Whole numbers only: anything else is simply not accepted (no sign, no decimals).
            if (QTY_PATTERN.test(v)) onChange(v);
          }}
        />
      </div>
      <div className="min-w-0 text-right md:text-right">
        <span className="block text-[11px] text-foreground-muted md:hidden">
          Amount (before GST)
        </span>
        {amountCell}
      </div>
      {entered && calc.amount !== null ? (
        <p
          className="col-span-2 m-0 text-right text-xs text-ink-700 md:col-span-5"
          data-testid="line-gst"
        >
          {calc.gst !== null && line.gst_pct !== null ? (
            <>
              GST {line.gst_pct}% ({GST_BASIS[line.gst_basis ?? ''] ?? ''}): {formatPaise(calc.gst)}{' '}
              · Total incl. GST{' '}
              <span className="font-semibold text-ink-900">
                {formatPaise(calc.amount + calc.gst)}
              </span>
            </>
          ) : (
            <span className="text-warning-fg">GST % not known for this product and date</span>
          )}
        </p>
      ) : null}
      {tickable ? (
        <div className="col-span-2 md:col-span-5">
          <Checkbox
            id={`cn-tick-${line.line_key}`}
            label="Select for the calculation sheet"
            aria-label={`Select ${line.product_name} for the calculation sheet`}
            checked={ticked}
            onChange={(e) => {
              onTick(e.target.checked);
            }}
          />
        </div>
      ) : null}
      {calc.over ? (
        <p
          className="col-span-2 m-0 flex items-start gap-1 text-xs font-medium text-warning-fg md:col-span-5"
          role="alert"
        >
          <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
          {`More than the invoice quantity (${formatQty(line.quantity)}). Check before using this amount.`}
        </p>
      ) : null}
      {calc.gross !== null && calc.amount !== null && calc.gross !== calc.amount ? (
        <p className="col-span-2 m-0 text-xs text-ink-700 md:col-span-5" data-testid="line-gross">
          Net of the {line.discount_pct}% line discount (net rate{' '}
          {netRate(line.rate, line.discount_pct)}). At the original rate{' '}
          {formatRate(line.rate ?? '')} the amount would be{' '}
          <span className="font-semibold">{formatPaise(calc.gross)}</span>.
        </p>
      ) : null}
    </li>
  );
}

// ------------------------------------------------------------------ one invoice

function InvoiceCard({
  invoice,
  lines,
  qty,
  onQty,
  ticked,
  onTick,
  canTick,
}: {
  invoice: Invoice;
  lines: InvoiceLine[];
  qty: QtyMap;
  onQty: (lineKey: string, v: string) => void;
  ticked: ReadonlySet<string>;
  onTick: (lineKey: string, on: boolean) => void;
  canTick: boolean;
}): React.ReactElement {
  const hidden = invoice.lines.length - lines.length;
  return (
    <Card
      as="section"
      className="space-y-2 p-3"
      aria-label={`Invoice ${invoice.bill_no}`}
      data-testid="invoice"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="m-0 break-all font-mono text-sm font-semibold text-ink-900">
            {invoice.bill_no}
          </p>
          <p className="m-0 text-xs text-foreground-muted">
            {formatDate(invoice.bill_date)} · {invoice.lines.length} product line
            {invoice.lines.length === 1 ? '' : 's'}
            {invoice.bill_amount ? ` · Bill Amount ${formatRate(invoice.bill_amount)}` : ''}
          </p>
        </div>
        <div className="flex flex-wrap gap-1">
          {invoice.flags.includes('INV_MULTI_PARTY') ? (
            <Badge variant="warning">Bill no. also under another party</Badge>
          ) : null}
          {invoice.flags.includes('INV_MULTI_DATE') ? (
            <Badge variant="warning">Bill no. has several dates</Badge>
          ) : null}
          {invoice.flags.includes('INV_MULTI_AMOUNT') ? (
            <Badge variant="warning">Several Bill Amounts</Badge>
          ) : null}
          {invoice.flags.includes('INV_TOTAL_MISMATCH') ? (
            <Badge variant="neutral">Bill Amount ≠ sum of lines</Badge>
          ) : null}
        </div>
      </div>
      {invoice.other_parties.length > 0 ? (
        <p className="m-0 text-xs text-warning-fg">
          The same bill no. also appears under: {invoice.other_parties.join(', ')}
        </p>
      ) : null}
      {invoice.flags.includes('INV_TOTAL_MISMATCH') && invoice.lines_value_total ? (
        <p className="m-0 text-xs text-foreground-muted">
          Sum of the product lines {formatRate(invoice.lines_value_total)}
          {invoice.bill_amount ? ` vs Bill Amount ${formatRate(invoice.bill_amount)}` : ''}. The
          credit-note amount always uses each line&apos;s own (net) rate.
        </p>
      ) : null}
      <div
        className="hidden grid-cols-[minmax(0,2.4fr)_minmax(0,0.8fr)_minmax(0,1fr)_minmax(0,1.1fr)_minmax(0,1.2fr)] gap-x-3 px-2 text-[11px] font-medium uppercase tracking-wide text-foreground-muted md:grid"
        aria-hidden="true"
      >
        <span>Product</span>
        <span>Invoice qty</span>
        <span>Original rate</span>
        <span className="text-brand-700">Credit note qty</span>
        <span className="text-right">Amount (net, before GST)</span>
      </div>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {lines.map((ln) => (
          <LineRow
            key={ln.line_key}
            line={ln}
            value={qty[ln.line_key] ?? ''}
            onChange={(v) => {
              onQty(ln.line_key, v);
            }}
            ticked={ticked.has(ln.line_key)}
            onTick={(on) => {
              onTick(ln.line_key, on);
            }}
            canTick={canTick}
          />
        ))}
      </ul>
      {hidden > 0 ? (
        <p className="m-0 text-xs text-foreground-muted">
          {hidden} other line{hidden === 1 ? '' : 's'} of this invoice hidden by the filters.
        </p>
      ) : null}
    </Card>
  );
}

// ------------------------------------------------------------------ party view

function PartyView({
  data,
  qty,
  onQty,
  onClear,
  ticked,
  onTick,
  canSheet,
  onSheetGenerated,
}: {
  data: PartyInvoices;
  qty: QtyMap;
  onQty: (lineKey: string, v: string) => void;
  onClear: () => void;
  /** DEC-97: lines ticked for the calculation sheet (kept in the browser). */
  ticked: ReadonlySet<string>;
  onTick: (lineKey: string, on: boolean) => void;
  /** invoice_finder.edit: generate calculation sheets and issue their credit notes. */
  canSheet: boolean;
  /** The sheet was generated from these lines (their ticks and quantities are cleared). */
  onSheetGenerated: (lineKeys: string[]) => void;
}): React.ReactElement {
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [shown, setShown] = useState(PAGE_SIZE);
  const [openSheet, setOpenSheet] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [genError, setGenError] = useState<ApiError | null>(null);
  // G-16: one key per selection; a retry after an error reuses it.
  const genKey = useRef(newIdempotencyKey());
  const sheetsFetcher = useCallback(
    () => invoiceFinderApi.partySheets(data.party.party_key),
    [data.party.party_key],
  );
  const sheets = useApiQuery<{ sheets: CalcSheet[] }>(sheetsFetcher);

  // DEC-97: ticked lines that still have a qty and an amount go on the sheet.
  const tickedLines = useMemo(() => {
    const out: { line: InvoiceLine; qty: bigint; amount: bigint }[] = [];
    for (const inv of data.invoices) {
      for (const ln of inv.lines) {
        if (!ticked.has(ln.line_key)) continue;
        const c = calcLine(ln, qty[ln.line_key]);
        if (c.qty !== null && c.qty > 0n && c.amount !== null) {
          out.push({ line: ln, qty: c.qty, amount: c.amount });
        }
      }
    }
    return out;
  }, [data.invoices, ticked, qty]);
  const tickedAmount = tickedLines.reduce((a, t) => a + t.amount, 0n);
  const tickableCount = useMemo(
    () =>
      data.invoices.reduce(
        (n, inv) =>
          n +
          inv.lines.filter((ln) => {
            const c = calcLine(ln, qty[ln.line_key]);
            return c.qty !== null && c.qty > 0n && c.amount !== null;
          }).length,
        0,
      ),
    [data.invoices, qty],
  );

  const generate = () => {
    setGenerating(true);
    setGenError(null);
    invoiceFinderApi
      .createSheet(
        data.party.party_key,
        tickedLines.map((t) => ({ line_key: t.line.line_key, cn_qty: Number(t.qty) })),
        null,
        genKey.current,
      )
      .then(
        (sheet) => {
          setGenerating(false);
          genKey.current = newIdempotencyKey();
          onSheetGenerated(tickedLines.map((t) => t.line.line_key));
          setOpenSheet(sheet.id);
          sheets.reload();
        },
        (err: unknown) => {
          setGenerating(false);
          setGenError(toApiError(err));
        },
      );
  };
  const tickAll = () => {
    for (const inv of data.invoices) {
      for (const ln of inv.lines) {
        const c = calcLine(ln, qty[ln.line_key]);
        if (c.qty !== null && c.qty > 0n && c.amount !== null) onTick(ln.line_key, true);
      }
    }
  };

  const visible = useMemo(() => {
    const product = norm(filters.product);
    const invoice = norm(filters.invoice);
    const out: { invoice: Invoice; lines: InvoiceLine[] }[] = [];
    for (const inv of data.invoices) {
      if (invoice && !norm(inv.bill_no).includes(invoice)) continue;
      if (filters.from && inv.bill_date < filters.from) continue;
      if (filters.to && inv.bill_date > filters.to) continue;
      const lines = inv.lines.filter(
        (ln) =>
          (!product || norm(ln.product_name).includes(product)) &&
          (!filters.onlyEntered || hasQty(qty[ln.line_key])),
      );
      if (lines.length > 0) out.push({ invoice: inv, lines });
    }
    return out;
  }, [data.invoices, filters, qty]);

  const summary = useMemo(() => {
    let lines = 0;
    let totalQty = 0n;
    let amount = 0n;
    let gross = 0n;
    let gst = 0n;
    let noGst = 0;
    let discounted = 0;
    let over = 0;
    let noRate = 0;
    for (const inv of data.invoices) {
      for (const ln of inv.lines) {
        const c = calcLine(ln, qty[ln.line_key]);
        if (c.qty === null || c.qty === 0n) continue;
        lines += 1;
        totalQty += c.qty;
        if (c.over) over += 1;
        if (c.amount === null) {
          noRate += 1;
          continue;
        }
        amount += c.amount;
        gross += c.gross ?? c.amount;
        if (c.gst === null) noGst += 1;
        else gst += c.gst;
        if (c.gross !== null && c.gross !== c.amount) discounted += 1;
      }
    }
    return { lines, totalQty, amount, gross, gst, noGst, discounted, over, noRate };
  }, [data.invoices, qty]);

  const filtered =
    filters.product !== '' ||
    filters.invoice !== '' ||
    filters.from !== '' ||
    filters.to !== '' ||
    filters.onlyEntered;
  const set = (patch: Partial<Filters>) => {
    setFilters((f) => ({ ...f, ...patch }));
    setShown(PAGE_SIZE);
  };

  return (
    <div className="flex flex-col gap-3">
      {data.truncated ? (
        <Callout tone="warning" title="Very long history">
          Only the newest {data.line_count.toLocaleString('en-IN')} lines of this party are shown.
        </Callout>
      ) : null}
      <form
        className="grid grid-cols-1 gap-3 rounded-xl border border-border bg-surface p-3 sm:grid-cols-2 lg:grid-cols-[2fr_1.4fr_1fr_1fr_auto] lg:items-end"
        aria-label="Filters"
        onSubmit={(e) => {
          e.preventDefault();
        }}
      >
        <div className="min-w-0">
          <label htmlFor="if-product" className="mb-1 block text-xs font-medium text-ink-700">
            Product name
          </label>
          <Input
            id="if-product"
            type="search"
            maxLength={100}
            value={filters.product}
            onChange={(e) => {
              set({ product: e.target.value });
            }}
          />
        </div>
        <div className="min-w-0">
          <label htmlFor="if-invoice" className="mb-1 block text-xs font-medium text-ink-700">
            Invoice number
          </label>
          <Input
            id="if-invoice"
            type="search"
            maxLength={100}
            value={filters.invoice}
            onChange={(e) => {
              set({ invoice: e.target.value });
            }}
          />
        </div>
        <div className="min-w-0">
          <label htmlFor="if-from" className="mb-1 block text-xs font-medium text-ink-700">
            Invoice date from
          </label>
          <Input
            id="if-from"
            type="date"
            value={filters.from}
            onChange={(e) => {
              set({ from: e.target.value });
            }}
          />
        </div>
        <div className="min-w-0">
          <label htmlFor="if-to" className="mb-1 block text-xs font-medium text-ink-700">
            To
          </label>
          <Input
            id="if-to"
            type="date"
            value={filters.to}
            onChange={(e) => {
              set({ to: e.target.value });
            }}
          />
        </div>
        <Button
          type="button"
          variant="outline"
          className="min-h-[44px]"
          leftIcon={<FilterX size={16} aria-hidden="true" />}
          disabled={!filtered}
          onClick={() => {
            set(NO_FILTERS);
          }}
        >
          Clear filters
        </Button>
        <div className="sm:col-span-2 lg:col-span-5">
          <Checkbox
            label="Only lines with a credit note quantity"
            checked={filters.onlyEntered}
            onChange={(e) => {
              set({ onlyEntered: e.target.checked });
            }}
          />
        </div>
      </form>

      <p className="m-0 text-xs text-foreground-muted" role="status">
        {filtered
          ? `${String(visible.length)} of ${String(data.invoices.length)} invoices match the filters`
          : `${String(data.invoices.length)} invoices, newest first`}
      </p>

      {visible.length === 0 ? (
        <EmptyState
          title="No invoice lines match"
          hint="Change or clear the filters. Quantities already entered are kept."
        />
      ) : (
        <div className="flex flex-col gap-3">
          {visible.slice(0, shown).map(({ invoice, lines }) => (
            <InvoiceCard
              key={`${invoice.bill_no}|${invoice.bill_date}`}
              invoice={invoice}
              lines={lines}
              qty={qty}
              onQty={onQty}
              ticked={ticked}
              onTick={onTick}
              canTick={canSheet}
            />
          ))}
          {visible.length > shown ? (
            <Button
              type="button"
              variant="outline"
              className="min-h-[44px] self-center"
              onClick={() => {
                setShown((n) => n + PAGE_SIZE);
              }}
            >
              Show {Math.min(PAGE_SIZE, visible.length - shown)} more invoices (
              {visible.length - shown} not shown)
            </Button>
          ) : null}
        </div>
      )}

      <PartySheets
        sheets={sheets}
        onOpen={(id) => {
          setOpenSheet(id);
        }}
      />
      {genError ? (
        <ErrorState title="The calculation sheet was not generated" error={genError} />
      ) : null}
      {openSheet ? (
        <CalcSheetModal
          sheetId={openSheet}
          canIssue={canSheet}
          onClose={() => {
            setOpenSheet(null);
          }}
          onChanged={() => {
            sheets.reload();
          }}
        />
      ) : null}

      <StickyActionBar
        label="Credit note calculation"
        summary={
          <div className="space-y-0.5" data-testid="cn-summary">
            <p className="m-0">
              <span className="font-semibold text-ink-900" data-testid="cn-lines">
                {summary.lines}
              </span>{' '}
              line{summary.lines === 1 ? '' : 's'} selected · Total qty{' '}
              <span className="font-semibold text-ink-900" data-testid="cn-qty">
                {summary.totalQty.toLocaleString('en-IN')}
              </span>
            </p>
            <p className="m-0">
              Taxable{' '}
              <span className="font-semibold text-ink-900" data-testid="cn-total">
                {formatPaise(summary.amount)}
              </span>{' '}
              + GST{' '}
              <span className="font-semibold text-ink-900" data-testid="cn-gst">
                {formatPaise(summary.gst)}
              </span>{' '}
              = Credit note total{' '}
              <span className="text-lg font-bold text-brand-700" data-testid="cn-grand">
                {formatPaise(summary.amount + summary.gst)}
              </span>
            </p>
            {summary.noGst > 0 ? (
              <p className="m-0 text-xs font-medium text-warning-fg" data-testid="cn-no-gst">
                {summary.noGst} line{summary.noGst === 1 ? '' : 's'} without a GST % (no GST added
                for {summary.noGst === 1 ? 'it' : 'them'})
              </p>
            ) : null}
            {summary.discounted > 0 ? (
              <p className="m-0 text-xs" data-testid="cn-gross">
                Net of the line discounts on {summary.discounted} line
                {summary.discounted === 1 ? '' : 's'}. At the original rates:{' '}
                {formatPaise(summary.gross)}
              </p>
            ) : null}
            {summary.over > 0 ? (
              <p className="m-0 text-xs font-medium text-warning-fg">
                {summary.over} line{summary.over === 1 ? '' : 's'} above the invoice quantity
              </p>
            ) : null}
            {summary.noRate > 0 ? (
              <p className="m-0 text-xs text-danger-fg">
                {summary.noRate} line{summary.noRate === 1 ? '' : 's'} without a usable rate (not in
                the amount)
              </p>
            ) : null}
            {canSheet ? (
              <p className="m-0 text-xs font-medium text-ink-900" data-testid="ticked-summary">
                Ticked for the calculation sheet: {tickedLines.length} line
                {tickedLines.length === 1 ? '' : 's'} · Taxable {formatPaise(tickedAmount)}
              </p>
            ) : null}
          </div>
        }
      >
        {canSheet ? (
          <>
            <Button
              type="button"
              variant="outline"
              className="min-h-[44px]"
              disabled={tickableCount === 0 || tickedLines.length === tickableCount}
              onClick={tickAll}
            >
              Tick all entered
            </Button>
            <Button
              type="button"
              className="min-h-[44px]"
              leftIcon={<FileSpreadsheet size={16} aria-hidden="true" />}
              disabled={tickedLines.length === 0 || generating}
              isLoading={generating}
              onClick={generate}
            >
              Generate Calculation Sheet
            </Button>
          </>
        ) : null}
        <Button
          type="button"
          variant="outline"
          className="min-h-[44px]"
          leftIcon={<Eraser size={16} aria-hidden="true" />}
          disabled={Object.keys(qty).length === 0}
          onClick={onClear}
        >
          Clear quantities
        </Button>
      </StickyActionBar>
    </div>
  );
}

// ------------------------------------------------------------------ DEC-97 the party's sheets

function PartySheets({
  sheets,
  onOpen,
}: {
  sheets: ReturnType<typeof useApiQuery<{ sheets: CalcSheet[] }>>;
  onOpen: (id: string) => void;
}): React.ReactElement | null {
  if (sheets.error) {
    return (
      <ErrorState
        title="The party's calculation sheets could not be loaded"
        error={sheets.error}
        onRetry={sheets.reload}
      />
    );
  }
  if (sheets.loading || !sheets.data) return <LoadingState label="Loading calculation sheets…" />;
  const list = sheets.data.sheets;
  if (list.length === 0) return null;
  return (
    <Card as="section" className="space-y-2 p-3" aria-label="Calculation sheets of this party">
      <h2 className="m-0 text-sm font-semibold text-ink-900">
        Calculation sheets of this party ({list.length})
      </h2>
      <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="party-sheets">
        {list.map((sh) => (
          <li
            key={sh.id}
            className="flex flex-col gap-2 rounded-lg border border-border p-2 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="min-w-0 text-sm">
              <p className="m-0 font-mono font-semibold text-ink-900">{sh.sheet_no}</p>
              <p className="m-0 text-xs text-foreground-muted">
                {formatDateTime(sh.created_at)} · {sh.line_count} line
                {sh.line_count === 1 ? '' : 's'} · Taxable {rupees(sh.taxable_amount)}
              </p>
              <div className="mt-1 flex flex-wrap gap-1">
                {sh.credit_note ? (
                  <Badge variant="success">
                    CN {sh.credit_note.cn_no} · {rupees(sh.credit_note.cn_value)}
                  </Badge>
                ) : (
                  <Badge variant="warning">No credit note yet</Badge>
                )}
                {sh.credit_note?.is_value_modified ? (
                  <Badge variant="warning">Value changed</Badge>
                ) : null}
              </div>
            </div>
            <Button
              type="button"
              variant="secondary"
              className="min-h-[44px] shrink-0"
              onClick={() => {
                onOpen(sh.id);
              }}
            >
              Open
            </Button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

// ------------------------------------------------------------------ page

export function InvoiceFinderPage({ canImport, canEditGst, canSheet }: Props): React.ReactElement {
  const confirm = useConfirm();
  const statusFetcher = useCallback(() => invoiceFinderApi.status(), []);
  const status = useApiQuery<FinderStatus>(statusFetcher);
  const [partyKey, setPartyKey] = useState('');
  const [searchError, setSearchError] = useState<ApiError | null>(null);
  // Entered quantities and DEC-97 ticks per party, then per line: kept in this browser
  // (localStorage) until a calculation sheet is generated or the user clears them.
  const [initial] = useState(loadSelection);
  const [qtyByParty, setQtyByParty] = useState<Record<string, QtyMap>>(initial.qty);
  const [tickedByParty, setTickedByParty] = useState<Record<string, string[]>>(initial.ticked);
  useEffect(() => {
    saveSelection({ qty: qtyByParty, ticked: tickedByParty });
  }, [qtyByParty, tickedByParty]);

  const invoicesFetcher = useCallback(
    () =>
      partyKey
        ? invoiceFinderApi.partyInvoices(partyKey)
        : Promise.resolve<PartyInvoices | null>(null),
    [partyKey],
  );
  const invoices = useApiQuery<PartyInvoices | null>(invoicesFetcher);

  const loadParties = useCallback(async (q: string): Promise<ComboboxOption[]> => {
    if (q.trim() === '') return [];
    try {
      const res = await invoiceFinderApi.parties(q);
      setSearchError(null);
      return res.parties.map((p) => ({
        value: p.party_key,
        label: p.party_name,
        sublabel: `${String(p.invoice_count)} invoice${p.invoice_count === 1 ? '' : 's'} · last ${formatDate(p.last_bill_date)}`,
      }));
    } catch (err: unknown) {
      setSearchError(toApiError(err));
      return [];
    }
  }, []);

  const qty = qtyByParty[partyKey] ?? {};
  const tickedKeys = tickedByParty[partyKey];
  const ticked = useMemo(() => new Set(tickedKeys ?? []), [tickedKeys]);
  const setTick = (lineKey: string, on: boolean) => {
    setTickedByParty((all) => {
      const rest = (all[partyKey] ?? []).filter((k) => k !== lineKey);
      return { ...all, [partyKey]: on ? [...rest, lineKey] : rest };
    });
  };
  const setQty = (lineKey: string, v: string) => {
    setQtyByParty((all) => {
      const mine = Object.fromEntries(
        Object.entries(all[partyKey] ?? {}).filter(([k]) => k !== lineKey),
      );
      if (v !== '') mine[lineKey] = v;
      return { ...all, [partyKey]: mine };
    });
    // A line without a qty cannot stay ticked.
    if (!hasQty(v)) setTick(lineKey, false);
  };
  const forgetLines = (lineKeys: string[]) => {
    const gone = new Set(lineKeys);
    setQtyByParty((all) => ({
      ...all,
      [partyKey]: Object.fromEntries(
        Object.entries(all[partyKey] ?? {}).filter(([k]) => !gone.has(k)),
      ),
    }));
    setTickedByParty((all) => ({
      ...all,
      [partyKey]: (all[partyKey] ?? []).filter((k) => !gone.has(k)),
    }));
  };
  const clearQty = () => {
    void confirm({
      title: 'Clear all entered quantities?',
      description: 'The quantities of this party are removed. The invoice data does not change.',
      confirmLabel: 'Clear',
      danger: true,
    }).then((ok) => {
      if (ok) {
        setQtyByParty((all) => {
          return Object.fromEntries(Object.entries(all).filter(([k]) => k !== partyKey));
        });
        setTickedByParty((all) => {
          return Object.fromEntries(Object.entries(all).filter(([k]) => k !== partyKey));
        });
      }
    });
  };

  const header = (
    <PageHeader
      title="Party Invoice Finder"
      icon={<FileSearch size={20} aria-hidden="true" />}
      subtitle="Find a party's invoice line and calculate the credit-note amount from its original rate, net of the line discount, plus GST. A calculation helper: nothing is posted."
      actions={
        <Button
          type="button"
          variant="outline"
          leftIcon={<RefreshCw size={16} aria-hidden="true" />}
          onClick={() => {
            status.reload();
            if (partyKey) invoices.reload();
          }}
        >
          Reload
        </Button>
      }
    />
  );

  let body: React.ReactNode;
  if (status.error) {
    body = (
      <ErrorState
        title="The Party Invoice Finder could not be loaded"
        error={status.error}
        onRetry={status.reload}
      />
    );
  } else if (status.loading || !status.data) {
    body = <LoadingState label="Loading the invoice data…" />;
  } else {
    const st = status.data;
    const party = invoices.data?.party;
    body = (
      <div className="flex flex-col gap-3">
        <DatasetPanel
          status={st}
          canImport={canImport}
          onImported={(ds) => {
            status.setData({ ...st, dataset: ds });
            if (partyKey) invoices.reload();
          }}
        />
        {!st.dataset ? (
          <EmptyState
            title="No invoice data yet"
            hint={
              canImport
                ? 'Refresh from the Google Sheet (or upload the Item wise CSV) to start.'
                : 'Ask an Accounts user to refresh the invoice data.'
            }
          />
        ) : (
          <>
            <GstRatesPanel
              key={st.dataset.import_id}
              canEdit={canEditGst}
              onSaved={() => {
                if (partyKey) invoices.reload();
              }}
            />
            <div className="sticky top-0 z-20 -mx-1 rounded-xl border border-border bg-surface/95 p-3 shadow-sm backdrop-blur">
              <label htmlFor="if-party" className="mb-1 block text-sm font-semibold text-ink-900">
                Party name
              </label>
              <AsyncCombobox
                id="if-party"
                name="party"
                ariaLabel="Party name"
                placeholder="Type part of the party name…"
                value={partyKey}
                selectedLabel={party?.party_name}
                loadOptions={loadParties}
                onChange={(v) => {
                  setPartyKey(v);
                }}
              />
              {party ? (
                <div
                  className="mt-2 flex flex-wrap items-center justify-between gap-2"
                  data-testid="selected-party"
                >
                  <div className="min-w-0 text-xs text-foreground-muted">
                    <p className="m-0 break-words text-base font-semibold text-ink-900">
                      {party.party_name}
                    </p>
                    <p className="m-0">
                      {party.invoice_count} invoice{party.invoice_count === 1 ? '' : 's'} ·{' '}
                      {party.line_count} product line{party.line_count === 1 ? '' : 's'} ·{' '}
                      {formatDate(party.first_bill_date)} – {formatDate(party.last_bill_date)}
                    </p>
                    {party.name_variants.length > 0 ? (
                      <p className="m-0 break-words">
                        Also written in the sheet as:{' '}
                        {party.name_variants.map((n) => `"${n}"`).join(', ')}
                      </p>
                    ) : null}
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="min-h-[44px]"
                    leftIcon={<X size={16} aria-hidden="true" />}
                    onClick={() => {
                      setPartyKey('');
                    }}
                  >
                    Change party
                  </Button>
                </div>
              ) : null}
            </div>
            {searchError ? (
              <ErrorState title="The party search failed" error={searchError} />
            ) : null}
            {!partyKey ? (
              <EmptyState
                title="Choose a party"
                hint="Type part of the party name, e.g. a word of the name and the city, then pick it from the list."
              />
            ) : invoices.error ? (
              <ErrorState
                title="The party's invoices could not be loaded"
                error={invoices.error}
                onRetry={invoices.reload}
              />
            ) : invoices.loading || !invoices.data ? (
              <LoadingState label="Loading the party's invoices…" />
            ) : invoices.data.invoices.length === 0 ? (
              <EmptyState title="No invoices" hint="This party has no invoice lines in the data." />
            ) : (
              <PartyView
                key={partyKey}
                data={invoices.data}
                qty={qty}
                onQty={setQty}
                onClear={clearQty}
                ticked={ticked}
                onTick={setTick}
                canSheet={canSheet}
                onSheetGenerated={forgetLines}
              />
            )}
          </>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {header}
      {body}
    </div>
  );
}
