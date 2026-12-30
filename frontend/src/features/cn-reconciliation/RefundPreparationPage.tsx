import { useCallback, useState } from 'react';
import { ArrowLeft } from 'lucide-react';

import {
  Badge,
  Button,
  Callout,
  ErrorState,
  Field,
  Input,
  LoadingState,
  Modal,
  Select,
  Textarea,
} from '@/components/ui';
import { formatDate, formatDateTime } from '@/features/goods-slips/format';
import { useApiQuery } from '@/hooks/useApiQuery';
import { newIdempotencyKey, toApiError, type ApiError } from '@/lib/api/client';

import { Amounts } from './Amounts';
import { refundCnApi } from './api';
import { EVENT_LABEL, MATCH_STATUS, percent, rupees } from './format';
import { IssueCnDialog } from './IssueCnDialog';
import type { CnLine, MatchChoiceIn, Preparation, PrepItem, SourceRow } from './types';

type Open =
  | { kind: 'issue' }
  | { kind: 'match'; item: PrepItem }
  | { kind: 'listing'; row: SourceRow }
  | null;

interface Props {
  returnId: string;
  onBack: () => void;
  onOpenReturn: (returnId: string) => void;
}

const FLAG: Record<string, string> = {
  TAX_MISMATCH: 'GST amount does not fit the GST rate',
  TOTAL_DIFFERS: 'Taxable value + GST differs from the invoice total',
};

function basis(line: CnLine): string {
  if (line.basis === 'FREE_ITEM') return 'Free piece of the set, no own value';
  if (line.basis === 'MANUAL') return `Value entered by hand for ${String(line.pieces)} pcs`;
  const what = line.basis === 'REFUND_ROW' ? 'marketplace refund' : 'original sale';
  return line.row_pieces !== null && line.row_pieces !== line.pieces
    ? `${String(line.pieces)} of ${String(line.row_pieces)} pcs of the ${what}, in proportion`
    : `The whole ${what} (${String(line.pieces)} pcs)`;
}

/** DEC-104: CN Preparation Sheet of one refunded E-Commerce order. */
export function RefundPreparationPage({ returnId, onBack, onOpenReturn }: Props) {
  const fetcher = useCallback(() => refundCnApi.sheet(returnId), [returnId]);
  const query = useApiQuery<Preparation>(fetcher);
  const [open, setOpen] = useState<Open>(null);
  const [done, setDone] = useState<string | null>(null);
  const s = query.data;
  const close = () => {
    setOpen(null);
  };
  const back = (
    <Button
      type="button"
      variant="ghost"
      className="min-h-[44px]"
      leftIcon={<ArrowLeft size={16} aria-hidden="true" />}
      onClick={onBack}
    >
      Refund CNs
    </Button>
  );
  if (query.error || !s) {
    return (
      <div className="mx-auto max-w-5xl space-y-4 p-4 sm:p-6">
        {back}
        <h1 className="m-0 text-h1">CN Preparation Sheet</h1>
        {query.error ? (
          <ErrorState
            error={query.error}
            onRetry={query.reload}
            title="Could not load the CN Preparation Sheet"
          />
        ) : (
          <LoadingState label="Loading the CN Preparation Sheet…" />
        )}
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-5xl space-y-5 p-4 sm:p-6" data-testid="refund-preparation">
      {back}
      <header className="space-y-2">
        <h1 className="m-0 break-words text-h1">CN Preparation Sheet · {s.return_no}</h1>
        <p className="m-0 break-all text-sm">
          {s.platform_label} · Order <strong>{s.order_id}</strong>
        </p>
        <p className="m-0 break-words text-xs text-foreground-muted">
          Return entered {formatDate(s.entry_date)} · refund recorded{' '}
          {formatDateTime(s.resolved_at)} · {s.status_label}
          {s.resolution_note ? ` · ${s.resolution_note}` : ''}
        </p>
        <Button
          type="button"
          variant="outline"
          className="min-h-[44px]"
          onClick={() => {
            onOpenReturn(s.return_id);
          }}
        >
          Open return
        </Button>
      </header>

      {done ? (
        <Callout tone="success" role="status" data-testid="refund-cn-done">
          {done}
        </Callout>
      ) : null}
      {s.credit_note ? (
        <Callout
          tone="success"
          title={`Credit Note ${s.credit_note.cn_no}`}
          data-testid="issued-cn"
        >
          Dated {formatDate(s.credit_note.cn_date)} · {rupees(s.credit_note.cn_value)} · issued by{' '}
          {s.credit_note.created_by_name ?? '—'} on {formatDateTime(s.credit_note.created_at)}
          {s.credit_note.remarks ? ` · ${s.credit_note.remarks}` : ''}
        </Callout>
      ) : null}
      {s.blockers.length > 0 ? (
        <Callout tone="danger" title="The Credit Note cannot be issued yet" data-testid="blockers">
          <ul className="m-0 list-disc pl-5">
            {s.blockers.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
        </Callout>
      ) : null}
      {s.warnings.length > 0 ? (
        <Callout tone="warning" title="Check these points">
          <ul className="m-0 list-disc pl-5">
            {s.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </Callout>
      ) : null}

      <section className="space-y-3" aria-label="Refunded items">
        <h2 className="m-0 text-h3">Refunded items</h2>
        {s.items.map((item) => {
          const [label, variant] = MATCH_STATUS[item.match_status];
          return (
            <article
              key={item.item_id}
              className="space-y-3 rounded-card border border-border bg-surface p-4 shadow-elev-sm"
              aria-label={item.product_text}
              data-testid={`prep-item-${String(item.line_no)}`}
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <p className="m-0 min-w-0 break-words font-semibold">{item.product_text}</p>
                <Badge variant={variant}>{label}</Badge>
              </div>
              <p className="m-0 text-sm">
                Refund {item.refund_qty} of {item.returned_qty} returned pcs
              </p>
              {item.lines.map((ln, n) => (
                <div
                  key={`${ln.transaction_id ?? 'manual'}-${String(n)}`}
                  className="space-y-2 border-t border-border pt-3"
                >
                  <p className="m-0 break-words text-sm">
                    {basis(ln)} · GST {percent(ln.gst_pct)}
                    {ln.reason ? ` · reason: ${ln.reason}` : ''}
                  </p>
                  <Amounts value={ln} />
                </div>
              ))}
              {s.can_edit ? (
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-[44px]"
                  onClick={() => {
                    setOpen({ kind: 'match', item });
                  }}
                >
                  Verify by hand
                </Button>
              ) : null}
            </article>
          );
        })}
      </section>

      {s.totals ? (
        <section
          className="space-y-3 rounded-card border border-border bg-raised p-4"
          aria-label="Total"
        >
          <h2 className="m-0 text-h3">Total</h2>
          <Amounts value={s.totals} testId="cn-totals" />
          {s.can_issue ? (
            <Button
              type="button"
              variant="primary"
              className="min-h-[44px] w-full sm:w-auto"
              onClick={() => {
                setOpen({ kind: 'issue' });
              }}
            >
              Issue CN
            </Button>
          ) : null}
        </section>
      ) : null}

      <section className="space-y-3" aria-label="Marketplace records">
        <h2 className="m-0 text-h3">What the marketplace reported for this order</h2>
        {s.rows.length === 0 ? (
          <Callout tone="neutral">
            No imported report has this order. The E-Commerce Executive imports the reports under
            Marketplace Import.
          </Callout>
        ) : (
          s.rows.map((row) => (
            <SourceRowCard
              key={row.id}
              row={row}
              onListing={
                s.can_edit && s.items.some((i) => i.product_id)
                  ? () => {
                      setOpen({ kind: 'listing', row });
                    }
                  : null
              }
            />
          ))
        )}
      </section>

      {open?.kind === 'issue' && s.totals ? (
        <IssueCnDialog
          title={`Issue Credit Note · ${s.return_no}`}
          subject={`${s.platform_label} · Order ${s.order_id}`}
          total={s.totals.total_value}
          today={s.business_today}
          withRemarks
          onClose={close}
          onIssue={async (v, key) => {
            query.setData(
              await refundCnApi.issue(
                s.return_id,
                {
                  cn_no: v.cnNo,
                  cn_date: v.cnDate,
                  expected_total: s.totals?.total_value ?? '',
                  remarks: v.remarks,
                },
                key,
              ),
            );
            setDone(`Credit Note ${v.cnNo} is issued for ${s.return_no}.`);
            close();
          }}
        />
      ) : null}
      {open?.kind === 'match' ? (
        <MatchDialog
          item={open.item}
          rows={s.rows}
          onClose={close}
          onSave={async (body) => {
            query.setData(
              await refundCnApi.chooseMatch(
                s.return_id,
                open.item.item_id,
                body,
                newIdempotencyKey(),
              ),
            );
            close();
          }}
          onClear={async () => {
            query.setData(
              await refundCnApi.clearMatch(s.return_id, open.item.item_id, newIdempotencyKey()),
            );
            close();
          }}
        />
      ) : null}
      {open?.kind === 'listing' ? (
        <ListingDialog
          row={open.row}
          items={s.items}
          onClose={close}
          onSave={async (body) => {
            query.setData(
              await refundCnApi.confirmListing(s.return_id, open.row.id, body, newIdempotencyKey()),
            );
            close();
          }}
        />
      ) : null}
    </div>
  );
}

function SourceRowCard({ row, onListing }: { row: SourceRow; onListing: (() => void) | null }) {
  const facts: [string, string][] = [
    ['Quantity', String(row.qty)],
    ['Price before discount', rupees(row.gross_amount)],
    ['Seller discount', rupees(row.seller_discount)],
    ['Marketplace / bank discount', rupees(row.platform_discount)],
    ['Shipping', rupees(row.shipping_amount)],
    ['GST rate', percent(row.gst_pct)],
    ['Invoice', row.invoice_no ? `${row.invoice_no}, ${formatDate(row.invoice_date)}` : '—'],
    [
      "Marketplace's own CN",
      row.marketplace_cn_no
        ? `${row.marketplace_cn_no}, ${formatDate(row.marketplace_cn_date)}`
        : '—',
    ],
    ['Delivery state', row.ship_state ?? '—'],
  ];
  return (
    <article className="space-y-2 rounded-card border border-border bg-surface p-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={row.event_type === 'REFUND' ? 'warning' : 'neutral'}>
          {EVENT_LABEL[row.event_type] ?? row.event_type}
        </Badge>
        <span>{formatDate(row.event_date)}</span>
        {row.taken_back ? <Badge variant="danger">Taken back by the marketplace</Badge> : null}
        {row.used > 0 ? <Badge variant="info">{row.used} pcs already credited</Badge> : null}
      </div>
      <p className="m-0 break-words font-medium">{row.product_title}</p>
      <p className="m-0 break-all font-mono text-xs text-foreground-muted">
        {row.listing_id} · SKU {row.sku || '—'}
      </p>
      <p className="m-0 break-words">
        {row.product_text ? (
          <>
            RMS product: <strong>{row.product_text}</strong> ({row.pieces} pcs)
          </>
        ) : (
          'Not matched to an RMS product yet.'
        )}
      </p>
      <Amounts value={row} totalLabel="Total reported" />
      {row.flags.map((f) => (
        <p key={f} className="m-0 text-warning-fg">
          {FLAG[f] ?? f}
        </p>
      ))}
      <details>
        <summary className="flex min-h-[44px] cursor-pointer items-center font-medium">
          Report details
        </summary>
        <dl className="m-0 grid grid-cols-1 gap-2 sm:grid-cols-3">
          {facts.map(([label, value]) => (
            <div key={label}>
              <dt className="text-xs text-foreground-muted">{label}</dt>
              <dd className="m-0 break-all">{value}</dd>
            </div>
          ))}
        </dl>
      </details>
      {onListing ? (
        <Button type="button" variant="outline" className="min-h-[44px]" onClick={onListing}>
          {row.product_id ? 'Change the RMS product' : 'Match to an RMS product'}
        </Button>
      ) : null}
    </article>
  );
}

function useSave(message: string) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      console.error(message, { err });
      setError(toApiError(err));
      setBusy(false);
    }
  };
  return { busy, error, run };
}

function ListingDialog({
  row,
  items,
  onClose,
  onSave,
}: {
  row: SourceRow;
  items: PrepItem[];
  onClose: () => void;
  onSave: (body: { product_id: string; pieces_per_unit: number }) => Promise<void>;
}) {
  const products = [
    ...new Map(
      items.flatMap((i) => (i.product_id ? [[i.product_id, i.product_text] as const] : [])),
    ),
  ];
  const [product, setProduct] = useState('');
  const [pieces, setPieces] = useState('1');
  const { busy, error, run } = useSave('Matching the listing failed');
  const count = Number(pieces);
  const valid = product !== '' && Number.isInteger(count) && count >= 1 && count <= 1000;
  return (
    <Modal
      isOpen
      onClose={onClose}
      closeOnBackdrop={false}
      title="Match the listing"
      footer={
        <>
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="primary"
            isLoading={busy}
            disabled={!valid}
            onClick={() => {
              void run(() => onSave({ product_id: product, pieces_per_unit: count }));
            }}
          >
            Confirm the match
          </Button>
        </>
      }
    >
      <div className="space-y-4" data-testid="listing-dialog">
        <p className="m-0 break-words">
          <strong>{row.product_title}</strong>
          <span className="block break-all font-mono text-xs">
            {row.listing_id} · SKU {row.sku || '—'}
          </span>
        </p>
        <Field label="RMS product" required>
          {(control) => (
            <Select
              {...control}
              placeholder="Choose the product"
              value={product}
              options={products.map(([value, label]) => ({ value, label }))}
              onChange={(e) => {
                setProduct(e.target.value);
              }}
            />
          )}
        </Field>
        <Field
          label="Pieces in one unit sold"
          required
          hint="1 for a single piece; 3 when the listing is a pack of 3."
        >
          {(control) => (
            <Input
              {...control}
              inputMode="numeric"
              value={pieces}
              onChange={(e) => {
                setPieces(e.target.value);
              }}
            />
          )}
        </Field>
        <Callout tone="info">
          The match is remembered: later orders of this listing are matched by themselves.
        </Callout>
        {error ? <ErrorState error={error} title="Not matched" /> : null}
      </div>
    </Modal>
  );
}

function MatchDialog({
  item,
  rows,
  onClose,
  onSave,
  onClear,
}: {
  item: PrepItem;
  rows: SourceRow[];
  onClose: () => void;
  onSave: (body: MatchChoiceIn) => Promise<void>;
  onClear: () => Promise<void>;
}) {
  const usable = rows.filter(
    (r) =>
      (r.event_type === 'REFUND' || r.event_type === 'SALE') &&
      !r.taken_back &&
      r.pieces !== null &&
      r.pieces > r.used,
  );
  const [mode, setMode] = useState<'rows' | 'manual'>(usable.length > 0 ? 'rows' : 'manual');
  const [picked, setPicked] = useState<string[]>([]);
  const [taxable, setTaxable] = useState('');
  const [gst, setGst] = useState('');
  const [interState, setInterState] = useState('');
  const [reason, setReason] = useState('');
  const { busy, error, run } = useSave('Verifying the refund failed');
  const manualOk =
    Number(taxable) > 0 && gst.trim() !== '' && Number(gst) >= 0 && interState !== '';
  const valid = reason.trim().length >= 5 && (mode === 'rows' ? picked.length > 0 : manualOk);

  return (
    <Modal
      isOpen
      onClose={onClose}
      closeOnBackdrop={false}
      size="lg"
      title="Verify by hand"
      footer={
        <>
          {item.match_status === 'CONFIRMED' ? (
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => {
                void run(onClear);
              }}
            >
              Back to the automatic match
            </Button>
          ) : null}
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="primary"
            isLoading={busy}
            disabled={!valid}
            onClick={() => {
              void run(() =>
                onSave(
                  mode === 'rows'
                    ? { transaction_ids: picked, reason: reason.trim() }
                    : {
                        manual_taxable: taxable.trim(),
                        manual_gst_pct: gst.trim(),
                        is_inter_state: interState === 'yes',
                        reason: reason.trim(),
                      },
                ),
              );
            }}
          >
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4" data-testid="match-dialog">
        <p className="m-0 break-words">
          <strong>{item.product_text}</strong> · refund {item.refund_qty} pcs
        </p>
        <fieldset className="m-0 min-w-0 space-y-2 border-0 p-0">
          <legend className="mb-1 text-sm font-medium">Value from</legend>
          {(
            [
              ['rows', 'The records of the marketplace report', usable.length === 0],
              ['manual', 'The seller portal or the invoice, typed', false],
            ] as const
          ).map(([value, label, disabled]) => (
            <label key={value} className="flex min-h-[44px] items-center gap-3">
              <input
                type="radio"
                name="match-mode"
                disabled={disabled}
                checked={mode === value}
                onChange={() => {
                  setMode(value);
                }}
              />
              <span>
                {label}
                {disabled ? ' (none is matched to an RMS product with pieces left)' : ''}
              </span>
            </label>
          ))}
        </fieldset>
        {mode === 'rows' ? (
          <div role="group" aria-label="Marketplace records" className="space-y-2">
            {usable.map((r) => (
              <label
                key={r.id}
                className="flex min-h-[44px] cursor-pointer items-start gap-3 rounded-control border border-border p-3"
              >
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={picked.includes(r.id)}
                  onChange={(e) => {
                    setPicked((p) =>
                      e.target.checked ? [...p, r.id] : p.filter((x) => x !== r.id),
                    );
                  }}
                />
                <span className="min-w-0 break-words">
                  <strong>{EVENT_LABEL[r.event_type]}</strong> {formatDate(r.event_date)} ·{' '}
                  {(r.pieces ?? 0) - r.used} pcs left · {rupees(r.total_value)}
                  <span className="block text-xs text-foreground-muted">{r.product_text}</span>
                </span>
              </label>
            ))}
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-3">
            <Field
              label="Taxable value (₹)"
              required
              hint={`For all ${String(item.refund_qty)} pcs`}
            >
              {(control) => (
                <Input
                  {...control}
                  inputMode="decimal"
                  value={taxable}
                  onChange={(e) => {
                    setTaxable(e.target.value);
                  }}
                />
              )}
            </Field>
            <Field label="GST %" required>
              {(control) => (
                <Input
                  {...control}
                  inputMode="decimal"
                  value={gst}
                  onChange={(e) => {
                    setGst(e.target.value);
                  }}
                />
              )}
            </Field>
            <Field label="Tax type" required>
              {(control) => (
                <Select
                  {...control}
                  placeholder="Choose"
                  value={interState}
                  options={[
                    { value: 'yes', label: 'IGST (other state)' },
                    { value: 'no', label: 'CGST + SGST (same state)' },
                  ]}
                  onChange={(e) => {
                    setInterState(e.target.value);
                  }}
                />
              )}
            </Field>
          </div>
        )}
        <Field label="Reason" required hint="At least 5 characters; stored with the Credit Note.">
          {(control) => (
            <Textarea
              {...control}
              rows={2}
              maxLength={500}
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
              }}
            />
          )}
        </Field>
        {error ? <ErrorState error={error} title="Not saved" /> : null}
      </div>
    </Modal>
  );
}
