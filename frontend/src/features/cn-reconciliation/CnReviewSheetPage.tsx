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
  Textarea,
} from '@/components/ui';
import { formatDate, formatDateTime } from '@/features/goods-slips/format';
import { localToday } from '@/features/ac-entry/rules';
import { useApiQuery } from '@/hooks/useApiQuery';
import { newIdempotencyKey, toApiError, type ApiError } from '@/lib/api/client';

import { Amounts } from './Amounts';
import { cnReviewApi } from './api';
import { CN_STATUS, percent, REVIEW_WARNING, rupees } from './format';
import { GpStatusNote } from './GpStatusNote';
import { IssueCnDialog } from './IssueCnDialog';
import type { GpNames, RateChoiceIn, ReviewLine, ReviewSheet } from './types';

const PROBLEM: Record<string, string> = {
  STATE_MISSING: 'The state of the party is missing, so CGST/SGST or IGST cannot be decided.',
  GP_NOT_LOADED: 'The GP Sheet is not loaded.',
  PARTY_NOT_MATCHED: 'The party is not matched to a name of the GP Sheet.',
  PRODUCT_NOT_MATCHED: 'The product is not matched to a name of the GP Sheet.',
  NO_INVOICE: 'The party has no GP invoice of this product up to the goods slip date.',
  NO_RATE: 'The GP invoices of this product have no usable rate.',
  RATE_CONFLICT: 'The latest invoice date has different rates. Choose the invoice.',
  GST_MISSING: 'The GST % of this product is not known.',
};
// The rate can be set by hand once the party's state is known.
const RATE_HELPS = new Set(['NO_INVOICE', 'NO_RATE', 'RATE_CONFLICT', 'GST_MISSING']);

type Open =
  | { kind: 'issue' }
  | { kind: 'rate'; line: ReviewLine }
  | { kind: 'party' }
  | { kind: 'product'; line: ReviewLine }
  | null;

interface Props {
  gsId: string;
  onBack: () => void;
  onOpenGs: (gsId: string) => void;
  onOpenAccountsEntry: (gsId: string) => void;
}

/** DEC-104: CN Review Sheet of one goods slip. Quantities are the approved ones (read-only); the
 * rate is the party's latest GP invoice up to the GS date, after discount. */
export function CnReviewSheetPage({ gsId, onBack, onOpenGs, onOpenAccountsEntry }: Props) {
  const fetcher = useCallback(() => cnReviewApi.sheet(gsId), [gsId]);
  const query = useApiQuery<ReviewSheet>(fetcher);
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
      CN Review
    </Button>
  );
  if (query.error || !s) {
    return (
      <div className="mx-auto max-w-6xl space-y-4 p-4 sm:p-6">
        {back}
        <h1 className="m-0 text-h1">CN Review Sheet</h1>
        {query.error ? (
          <ErrorState
            error={query.error}
            onRetry={query.reload}
            title="Could not load the CN Review Sheet"
          />
        ) : (
          <LoadingState label="Loading the CN Review Sheet…" />
        )}
      </div>
    );
  }

  const [cnLabel, cnVariant] = CN_STATUS[s.cn_status];
  const [challanLabel, challanVariant] = CN_STATUS[s.challan_status];
  return (
    <div className="mx-auto max-w-6xl space-y-5 p-4 sm:p-6" data-testid="cn-review-sheet">
      {back}
      <header className="space-y-2">
        <h1 className="m-0 break-words text-h1">CN Review Sheet · {s.gs_no}</h1>
        <p className="m-0 break-words text-sm">
          <strong>{s.party_name ?? '—'}</strong>
          {s.party_code ? ` (${s.party_code})` : ''} · GS date {formatDate(s.gs_date)} ·{' '}
          {s.state_code
            ? `${s.state_code}, ${s.is_inter_state ? 'IGST' : 'CGST + SGST'}`
            : 'state unknown'}
        </p>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          Credit Note <Badge variant={cnVariant}>{cnLabel}</Badge> Challan{' '}
          <Badge variant={challanVariant}>{challanLabel}</Badge>
        </div>
        <p className="m-0 text-xs text-foreground-muted">
          Approved quantities: {s.slip_no} v{s.version_no}, {formatDateTime(s.approved_at)}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            className="min-h-[44px]"
            onClick={() => {
              onOpenGs(s.gs_id);
            }}
          >
            Open goods slip
          </Button>
          {s.challan_status !== 'NOT_REQUIRED' ? (
            <Button
              type="button"
              variant="outline"
              className="min-h-[44px]"
              onClick={() => {
                onOpenAccountsEntry(s.gs_id);
              }}
            >
              Open Challan entry
            </Button>
          ) : null}
        </div>
      </header>

      {done ? (
        <Callout tone="success" role="status">
          {done}
        </Callout>
      ) : null}
      {s.cn_status === 'ISSUED' ? (
        <Callout tone="success" title={`Credit Note ${s.cn_no ?? ''}`} data-testid="issued-cn">
          Dated {formatDate(s.cn_date)} · {rupees(s.cn_value)} · issued by {s.issued_by_name ?? '—'}{' '}
          on {formatDateTime(s.issued_at)}
        </Callout>
      ) : (
        <GpStatusNote gp={s.gp} />
      )}
      {s.blockers.length > 0 ? (
        <Callout tone="danger" title="The Credit Note cannot be issued yet" data-testid="blockers">
          <ul className="m-0 list-disc pl-5">
            {s.blockers.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
        </Callout>
      ) : null}

      {s.lines.length === 0 ? (
        <Callout tone="neutral">
          This Credit Note was typed before the CN Review Sheet existed, so no item-wise calculation
          is stored with it.
        </Callout>
      ) : (
        <ul className="m-0 list-none space-y-3 p-0" aria-label="Items">
          {s.lines.map((line) => (
            <ReviewLineCard
              key={line.gs_item_id}
              line={line}
              editable={s.can_map}
              onRate={() => {
                setOpen({ kind: 'rate', line });
              }}
              onParty={() => {
                setOpen({ kind: 'party' });
              }}
              onProduct={() => {
                setOpen({ kind: 'product', line });
              }}
            />
          ))}
        </ul>
      )}

      {s.totals ? (
        <section
          className="space-y-3 rounded-card border border-border bg-raised p-4"
          aria-label="Total"
        >
          <h2 className="m-0 text-h3">Total · {s.totals.qty} pcs</h2>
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
      ) : s.cn_status === 'PENDING' ? (
        <p className="text-sm text-foreground-muted">
          The total is shown once every item has a confirmed rate.
        </p>
      ) : null}

      {open?.kind === 'issue' && s.totals ? (
        <IssueCnDialog
          title={`Issue Credit Note · ${s.gs_no}`}
          subject={`${s.party_name ?? s.gs_no} · ${String(s.totals.qty)} pcs`}
          total={s.totals.total_value}
          today={localToday()}
          onClose={close}
          onIssue={async (v, key) => {
            const total = s.totals?.total_value ?? '';
            query.setData(
              await cnReviewApi.issue(
                s.gs_id,
                { slip_id: s.slip_id, cn_no: v.cnNo, cn_date: v.cnDate, expected_total: total },
                key,
              ),
            );
            setDone(`Credit Note ${v.cnNo} is issued for ${s.gs_no}.`);
            close();
          }}
        />
      ) : null}
      {open?.kind === 'rate' ? (
        <RateDialog
          line={open.line}
          onClose={close}
          onSave={async (body, key) => {
            query.setData(await cnReviewApi.chooseRate(s.gs_id, open.line.gs_item_id, body, key));
            close();
          }}
          onClear={async (key) => {
            query.setData(await cnReviewApi.clearRate(s.gs_id, open.line.gs_item_id, key));
            close();
          }}
        />
      ) : null}
      {open?.kind === 'party' && s.party_id ? (
        <GpNameDialog
          kind="party"
          rmsId={s.party_id}
          rmsName={s.party_name ?? ''}
          onClose={close}
          onDone={() => {
            close();
            query.reload();
          }}
        />
      ) : null}
      {open?.kind === 'product' && open.line.product_id ? (
        <GpNameDialog
          kind="product"
          rmsId={open.line.product_id}
          rmsName={open.line.product_name}
          onClose={close}
          onDone={() => {
            close();
            query.reload();
          }}
        />
      ) : null}
    </div>
  );
}

function ReviewLineCard({
  line,
  editable,
  onRate,
  onParty,
  onProduct,
}: {
  line: ReviewLine;
  editable: boolean;
  onRate: () => void;
  onParty: () => void;
  onProduct: () => void;
}) {
  const rateAction = !line.problem || RATE_HELPS.has(line.problem);
  return (
    <li
      className="space-y-3 rounded-card border border-border bg-surface p-4 shadow-elev-sm"
      data-testid={`cn-line-${String(line.line_no)}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="m-0 break-words font-semibold">
            #{line.line_no} {line.product_name}
          </p>
          {line.product_code ? (
            <p className="m-0 font-mono text-xs text-foreground-muted">{line.product_code}</p>
          ) : null}
        </div>
        <Badge variant="info">Approved qty {line.qty}</Badge>
      </div>
      {line.problem ? (
        <Callout tone="danger">{PROBLEM[line.problem] ?? line.problem}</Callout>
      ) : (
        <>
          <p className="m-0 break-words text-sm">
            {line.bill_no ? (
              <>
                Invoice <strong>{line.bill_no}</strong> of {formatDate(line.bill_date)}:{' '}
              </>
            ) : null}
            rate {rupees(line.rate)}
            {Number(line.discount_pct ?? 0) > 0 ? ` less ${percent(line.discount_pct)}` : ''} ={' '}
            <strong>{rupees(line.net_rate)}</strong> per piece · GST {percent(line.gst_pct)}
          </p>
          {line.rate_reason ? (
            <p className="m-0 break-words text-xs text-foreground-muted">
              Chosen by Accounts: {line.rate_reason}
            </p>
          ) : null}
          {line.gp_product_name ? (
            <p className="m-0 break-words text-xs text-foreground-muted">
              GP Sheet: {line.gp_party_name} · {line.gp_product_name}
            </p>
          ) : null}
          <Amounts
            value={{
              taxable_value: line.taxable_value ?? '',
              cgst_amount: line.cgst_amount ?? '',
              sgst_amount: line.sgst_amount ?? '',
              igst_amount: line.igst_amount ?? '',
              total_value: line.total_value ?? '',
            }}
          />
        </>
      )}
      {line.warnings.length > 0 ? (
        <Callout tone="warning">
          {line.warnings.map((w) => REVIEW_WARNING[w] ?? w).join('. ')}.
        </Callout>
      ) : null}
      {editable ? (
        <div className="flex flex-wrap gap-2">
          {line.problem === 'PARTY_NOT_MATCHED' ? (
            <Button type="button" className="min-h-[44px]" onClick={onParty}>
              Match the party
            </Button>
          ) : null}
          {line.problem === 'PRODUCT_NOT_MATCHED' && line.product_id ? (
            <Button type="button" className="min-h-[44px]" onClick={onProduct}>
              Match the product
            </Button>
          ) : null}
          {rateAction ? (
            <Button type="button" variant="outline" className="min-h-[44px]" onClick={onRate}>
              {line.problem ? 'Set the rate' : 'Change the rate'}
            </Button>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

/** Choose one of the party's invoices, or type the rate of the original invoice, with a reason. */
function RateDialog({
  line,
  onClose,
  onSave,
  onClear,
}: {
  line: ReviewLine;
  onClose: () => void;
  onSave: (body: RateChoiceIn, key: string) => Promise<void>;
  onClear: (key: string) => Promise<void>;
}) {
  const [choice, setChoice] = useState(line.candidates.length > 0 ? '' : 'manual');
  const [rate, setRate] = useState('');
  const [gst, setGst] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const chosen = line.rate_source !== null && line.rate_source !== 'GP_LATEST';
  const manualOk = Number(rate) > 0 && gst.trim() !== '' && Number(gst) >= 0;
  const valid = reason.trim().length >= 5 && (choice === 'manual' ? manualOk : choice !== '');

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      console.error('Setting the CN rate failed', { err });
      setError(toApiError(err));
      setBusy(false);
    }
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      closeOnBackdrop={false}
      size="lg"
      title={`Rate · ${line.product_name}`}
      footer={
        <>
          {chosen ? (
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => {
                void run(() => onClear(newIdempotencyKey()));
              }}
            >
              Back to the automatic rate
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
                  choice === 'manual'
                    ? {
                        manual_rate: rate.trim(),
                        manual_gst_pct: gst.trim(),
                        reason: reason.trim(),
                      }
                    : { line_key: choice, reason: reason.trim() },
                  newIdempotencyKey(),
                ),
              );
            }}
          >
            Use this rate
          </Button>
        </>
      }
    >
      <div className="space-y-4" data-testid="rate-dialog">
        <fieldset className="m-0 min-w-0 space-y-2 border-0 p-0">
          <legend className="mb-1 text-sm font-medium">Where the rate comes from</legend>
          {line.candidates.map((c) => (
            <label
              key={c.line_key}
              className="flex min-h-[44px] cursor-pointer items-start gap-3 rounded-control border border-border p-3"
            >
              <input
                type="radio"
                name="rate-choice"
                className="mt-1"
                checked={choice === c.line_key}
                onChange={() => {
                  setChoice(c.line_key);
                }}
              />
              <span className="min-w-0 break-words">
                <strong>{c.bill_no}</strong> · {formatDate(c.bill_date)} · {Number(c.quantity)} pcs
                <span className="block">
                  {rupees(c.rate)} less {percent(c.discount_pct)} = {rupees(c.net_rate)} · GST{' '}
                  {percent(c.gst_pct)}
                </span>
                <span className="block text-xs text-foreground-muted">{c.product_name}</span>
              </span>
            </label>
          ))}
          <label className="flex min-h-[44px] cursor-pointer items-center gap-3 rounded-control border border-border p-3">
            <input
              type="radio"
              name="rate-choice"
              checked={choice === 'manual'}
              onChange={() => {
                setChoice('manual');
              }}
            />
            <span>Rate of the original invoice, typed</span>
          </label>
        </fieldset>
        {choice === 'manual' ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Rate per piece after discount (₹)" required>
              {(control) => (
                <Input
                  {...control}
                  inputMode="decimal"
                  value={rate}
                  onChange={(e) => {
                    setRate(e.target.value);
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
          </div>
        ) : null}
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
        {error ? <ErrorState error={error} title="The rate was not changed" /> : null}
      </div>
    </Modal>
  );
}

/** Confirm which name of the GP Sheet is this party / product (kept for every later sheet). */
function GpNameDialog({
  kind,
  rmsId,
  rmsName,
  onClose,
  onDone,
}: {
  kind: 'party' | 'product';
  rmsId: string;
  rmsName: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [text, setText] = useState(rmsName.split(/\s+/)[0] ?? '');
  const [found, setFound] = useState<GpNames | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState<'search' | 'save' | null>(null);
  const [error, setError] = useState<ApiError | null>(null);

  const run = async (what: 'search' | 'save', action: () => Promise<void>) => {
    setBusy(what);
    setError(null);
    try {
      await action();
    } catch (err) {
      console.error('Matching the GP name failed', { kind, err });
      setError(toApiError(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      closeOnBackdrop={false}
      size="lg"
      title={kind === 'party' ? 'Match the party' : 'Match the product'}
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="primary"
            disabled={!picked || busy !== null}
            isLoading={busy === 'save'}
            onClick={() => {
              void run('save', async () => {
                await cnReviewApi.mapName(kind, rmsId, picked ?? '', newIdempotencyKey());
                onDone();
              });
            }}
          >
            Confirm this name
          </Button>
        </>
      }
    >
      <div className="space-y-4" data-testid="gp-name-dialog">
        <p className="m-0 break-words">
          RMS name: <strong>{rmsName}</strong>. Choose the same {kind} in the GP Sheet. The match is
          used for every later Credit Note.
        </p>
        <form
          className="flex flex-col gap-2 sm:flex-row"
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim().length < 2) return;
            void run('search', async () => {
              setPicked(null);
              setFound(await cnReviewApi.names(kind, text.trim()));
            });
          }}
        >
          <Input
            type="search"
            aria-label="Search the GP Sheet"
            maxLength={100}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
            }}
          />
          <Button
            type="submit"
            variant="outline"
            className="min-h-[44px]"
            isLoading={busy === 'search'}
          >
            Search
          </Button>
        </form>
        {found?.names.length === 0 ? (
          <Callout tone="neutral">
            The GP Sheet has no such name. Try fewer letters or words.
          </Callout>
        ) : null}
        {found && found.names.length > 0 ? (
          <div role="radiogroup" aria-label="Names in the GP Sheet" className="space-y-2">
            {found.names.map((n) => (
              <label
                key={n.key}
                className="flex min-h-[44px] cursor-pointer items-start gap-3 rounded-control border border-border p-3"
              >
                <input
                  type="radio"
                  name="gp-name"
                  className="mt-1"
                  checked={picked === n.key}
                  onChange={() => {
                    setPicked(n.key);
                  }}
                />
                <span className="min-w-0 break-words">
                  {n.name}
                  <span className="block text-xs text-foreground-muted">
                    Last invoice {formatDate(n.last_bill_date)}
                    {n.mapped_to ? ` · now matched to ${n.mapped_to}` : ''}
                  </span>
                </span>
              </label>
            ))}
            {found.truncated ? (
              <p className="m-0 text-xs text-foreground-muted">
                More names fit. Search with more words.
              </p>
            ) : null}
          </div>
        ) : null}
        {error ? <ErrorState error={error} title="Not matched" /> : null}
      </div>
    </Modal>
  );
}
