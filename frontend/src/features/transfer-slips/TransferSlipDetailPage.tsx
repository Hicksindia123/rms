/**
 * Phase P5 (DEC-65, Q20): on-screen view of one store's part of a transfer slip (DEC-110: the
 * PDF is the whole slip with every store's items):
 * header, a block per goods slip, the items for this store per GS with a subtotal, the other items
 * of these GSs greyed + struck through with the store they belong to, and the totals.
 *
 * Phase P6 (DEC-66; Q12, Q13): the users of the slip's Intermediate Store acknowledge the whole
 * slip (optional remark) or report a discrepancy (remark only; the slip stays open). Each GS block
 * also sums its items per condition. The other stores' items sit behind a toggle.
 */
import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, ArrowLeft, CheckCircle2, FileDown, FileText } from 'lucide-react';

import { Button, Callout, Card, Field, LoadingState, Modal, Textarea } from '@/components/ui';
import { PageFrame, PageHeader, RecordHubLayout } from '@/components/erp';
import { newIdempotencyKey } from '@/lib/api/client';
import { formatDate, formatDateTime } from '@/features/goods-slips/format';

import { type SlipDetail, type SlipLine, slipErrorMessage, transferSlipsApi } from './api';
import { SlipStatusBadge } from './SlipStatusBadge';

interface Props {
  slipId: string;
  onBack: () => void;
  onOpenGs: (gsId: string) => void;
  /** Label of the back button (the RM's list or the store's acknowledgement list). */
  backLabel?: string;
}

const LineRow: React.FC<{ ln: SlipLine; muted?: boolean }> = ({ ln, muted }) => (
  <li
    className={`flex items-start justify-between gap-3 px-3 py-2 text-xs ${
      muted ? 'text-foreground-muted line-through' : ''
    }`}
  >
    <span className="min-w-0 break-words">
      <span className={muted ? 'font-semibold' : 'font-semibold text-ink-900'}>
        #{ln.line_no} {ln.product_code ? `${ln.product_code} · ` : ''}
        {ln.product_name}
      </span>
      <span className="block">
        {ln.bucket_label ?? '—'}
        {muted ? ` · ${ln.belongs_store_name}` : ''}
      </span>
    </span>
    <span className="shrink-0 font-bold tabular-nums">{ln.qty}</span>
  </li>
);

/** GS → condition → qty (DEC-66: the store checks the goods per condition). */
function byCondition(lines: SlipLine[]): { label: string; qty: number }[] {
  const out = new Map<string, number>();
  for (const ln of lines) {
    const label = ln.bucket_label ?? '—';
    out.set(label, (out.get(label) ?? 0) + ln.qty);
  }
  return [...out.entries()].map(([label, qty]) => ({ label, qty }));
}

/** Mounted per opening, so each command starts empty with its own Idempotency-Key. */
const AcknowledgeModal: React.FC<{
  slip: SlipDetail;
  mode: 'acknowledge' | 'discrepancy';
  onClose: () => void;
  onDone: (slip: SlipDetail) => void;
}> = ({ slip, mode, onClose, onDone }) => {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const keyRef = useRef(newIdempotencyKey());
  const ack = mode === 'acknowledge';
  const valid = ack || text.trim().length >= 3;

  const submit = () => {
    setBusy(true);
    setError(null);
    const call = ack
      ? transferSlipsApi.acknowledge(slip.id, text.trim() || null, keyRef.current)
      : transferSlipsApi.reportDiscrepancy(slip.id, text.trim(), keyRef.current);
    call
      .then(onDone)
      .catch((err: unknown) => {
        setError(slipErrorMessage(err));
      })
      .finally(() => {
        setBusy(false);
      });
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={ack ? `Acknowledge ${slip.sheet_no}` : `Report discrepancy · ${slip.sheet_no}`}
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            type="button"
            variant={ack ? 'primary' : 'danger'}
            onClick={submit}
            disabled={!valid || busy}
            isLoading={busy}
          >
            {ack ? 'Confirm receipt' : 'Send report'}
          </Button>
        </>
      }
    >
      <div className="grid gap-3 text-sm">
        {ack ? (
          <p className="m-0 text-ink-700">
            You confirm that <strong>{slip.store.name}</strong> received all its{' '}
            <strong>{slip.relevant_qty} pc</strong> of this slip ({slip.gs_count} goods slip
            {slip.gs_count === 1 ? '' : 's'}). The goods move into the store; this cannot be undone.
            If anything is missing or different, cancel and report a discrepancy instead.
          </p>
        ) : (
          <p className="m-0 text-ink-700">
            The Intermediate Store RI, the Admin and Management are alerted. No quantity changes;
            the slip stays open until you acknowledge it.
          </p>
        )}
        <Field id="slip-ack-text" label={ack ? 'Remark (optional)' : 'What is wrong?'}>
          {(control) => (
            <Textarea
              {...control}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
              }}
              rows={3}
              maxLength={2000}
            />
          )}
        </Field>
        {error ? (
          <Callout tone="danger" role="alert" className="break-words">
            {error}
          </Callout>
        ) : null}
      </div>
    </Modal>
  );
};

export const TransferSlipDetailPage: React.FC<Props> = ({
  slipId,
  onBack,
  onOpenGs,
  backLabel = 'Transfer Slips',
}) => {
  const [slip, setSlip] = useState<SlipDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [reload, setReload] = useState(0);
  const [showOthers, setShowOthers] = useState(false);
  const [dialog, setDialog] = useState<'acknowledge' | 'discrepancy' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    transferSlipsApi
      .detail(slipId)
      .then((d) => {
        if (active) {
          setSlip(d);
          setError(null);
        }
      })
      .catch((err: unknown) => {
        if (active) setError(slipErrorMessage(err));
      });
    return () => {
      active = false;
    };
  }, [slipId, reload]);

  if (error) {
    return (
      <PageFrame width="wide">
        <Button
          type="button"
          variant="ghost"
          leftIcon={<ArrowLeft size={16} aria-hidden="true" />}
          className="self-start"
          onClick={onBack}
        >
          {backLabel}
        </Button>
        <Callout
          tone="danger"
          role="alert"
          actions={
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setError(null);
                setReload((k) => k + 1);
              }}
            >
              Retry
            </Button>
          }
        >
          <span className="break-words">{error}</span>
        </Callout>
      </PageFrame>
    );
  }
  if (!slip) {
    return <LoadingState label="Loading transfer slip…" />;
  }

  const others = slip.lines.filter((l) => !l.is_relevant);
  const download = () => {
    setDownloading(true);
    setPdfError(null);
    transferSlipsApi
      .downloadPdf(slip)
      .catch((err: unknown) => {
        setPdfError(slipErrorMessage(err));
      })
      .finally(() => {
        setDownloading(false);
      });
  };

  return (
    <div data-testid="transfer-slip-detail">
      <RecordHubLayout
        header={
          <PageHeader
            sticky
            back={{ label: backLabel, onClick: onBack }}
            icon={<FileText size={20} />}
            title={<span className="break-all font-mono">{slip.sheet_no}</span>}
            subtitle={`${slip.store.name} · ${formatDateTime(slip.generated_at)} · ${
              slip.generated_by_name ?? '—'
            }`}
            meta={
              <>
                <SlipStatusBadge status={slip.status} />
                {slip.void_reason ? (
                  <span className="break-words text-xs text-foreground-muted">
                    {slip.void_reason}
                  </span>
                ) : null}
              </>
            }
            actions={
              <Button
                type="button"
                variant="outline"
                onClick={download}
                isLoading={downloading}
                leftIcon={<FileDown size={16} aria-hidden="true" />}
              >
                Download PDF
              </Button>
            }
          />
        }
        notice={
          pdfError || notice ? (
            <>
              {pdfError ? (
                <Callout tone="danger" role="alert" className="break-words">
                  {pdfError}
                </Callout>
              ) : null}
              {notice ? (
                <Callout tone="success" role="status">
                  <span className="break-words">{notice}</span>
                </Callout>
              ) : null}
            </>
          ) : undefined
        }
        rail={
          <>
            {slip.can_acknowledge ? (
              <Card
                accent
                aria-label="Acknowledge receipt"
                className="flex flex-col gap-3 p-4"
                data-testid="slip-ack-panel"
              >
                <p className="m-0 text-sm text-ink-700">
                  Check the goods against this slip: <strong>{slip.relevant_qty} pc</strong> for{' '}
                  {slip.store.name}. Acknowledge only when everything is received.
                </p>
                <div className="grid grid-cols-1 gap-2">
                  <Button
                    type="button"
                    variant="primary"
                    leftIcon={<CheckCircle2 size={16} aria-hidden="true" />}
                    onClick={() => {
                      setNotice(null);
                      setDialog('acknowledge');
                    }}
                  >
                    Acknowledge receipt
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    leftIcon={<AlertTriangle size={16} aria-hidden="true" />}
                    onClick={() => {
                      setNotice(null);
                      setDialog('discrepancy');
                    }}
                  >
                    Report discrepancy
                  </Button>
                </div>
              </Card>
            ) : null}

            {slip.acknowledged_at ? (
              <Card className="p-4 text-sm" aria-label="Acknowledgement">
                <p className="m-0 font-semibold text-success-fg">
                  Acknowledged by {slip.acknowledged_by_name ?? '—'} ·{' '}
                  {formatDateTime(slip.acknowledged_at)}
                </p>
                {slip.acknowledge_remarks ? (
                  <p className="m-0 mt-1 break-words text-xs text-foreground-muted">
                    {slip.acknowledge_remarks}
                  </p>
                ) : null}
              </Card>
            ) : null}

            <Card className="divide-y divide-border text-sm">
              <div className="flex justify-between gap-3 px-4 py-3 font-bold text-ink-950">
                <span>Total relevant qty (this store)</span>
                <span className="tabular-nums" data-testid="slip-relevant-qty">
                  {slip.relevant_qty}
                </span>
              </div>
              <div className="flex justify-between gap-3 px-4 py-3 text-ink-800">
                <span>Grand total (all items of included GSs)</span>
                <span className="tabular-nums" data-testid="slip-grand-total">
                  {slip.grand_total_qty}
                </span>
              </div>
            </Card>
          </>
        }
      >
        {slip.discrepancies.length ? (
          <section aria-labelledby="slip-discrepancies" className="flex flex-col gap-2">
            <h2 id="slip-discrepancies" className="m-0 text-sm font-bold text-warning-fg">
              Discrepancies reported
            </h2>
            <Card as="div">
              <ul className="m-0 list-none divide-y divide-border p-0">
                {slip.discrepancies.map((d) => (
                  <li key={d.id} className="px-3 py-2 text-xs">
                    <span className="block break-words text-ink-800">{d.remark}</span>
                    <span className="text-foreground-muted">
                      {d.reported_by_name ?? '—'} · {formatDateTime(d.reported_at)}
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          </section>
        ) : null}

        <section aria-labelledby="slip-relevant" className="flex flex-col gap-3">
          <h2 id="slip-relevant" className="m-0 text-sm font-bold text-ink-900">
            Items for this store
          </h2>
          {slip.goods_slips.map((g) => {
            const rel = slip.lines.filter((l) => l.is_relevant && l.gs_id === g.gs_id);
            const conditions = byCondition(rel);
            return (
              <Card as="div" key={g.gs_id} className="overflow-hidden">
                <div className="border-b border-border p-3">
                  <button
                    type="button"
                    className="min-h-[44px] break-all border-0 bg-transparent p-0 font-mono text-sm font-bold text-brand-700 hover:underline"
                    onClick={() => {
                      onOpenGs(g.gs_id);
                    }}
                  >
                    {g.gs_no}
                  </button>
                  <p className="m-0 break-words text-xs text-foreground-muted">
                    {g.party_name ?? '—'}
                    {g.station_name ? ` · ${g.station_name}` : ''}
                    {g.state_name ? `, ${g.state_name}` : ''} · {g.cartons ?? '—'} carton(s) ·
                    received {formatDate(g.received_date)}
                  </p>
                  {conditions.length ? (
                    <ul
                      className="m-0 mt-2 flex list-none flex-wrap gap-1.5 p-0"
                      aria-label={`${g.gs_no} by condition`}
                    >
                      {conditions.map((c) => (
                        <li
                          key={c.label}
                          className="m-0 list-none rounded-full bg-neutral-soft px-2 py-0.5 text-xs font-semibold text-ink-700"
                        >
                          {c.label}: {c.qty}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>
                {rel.length ? (
                  <ul className="m-0 list-none divide-y divide-border p-0">
                    {rel.map((ln) => (
                      <LineRow key={ln.id} ln={ln} />
                    ))}
                  </ul>
                ) : (
                  <p className="m-0 px-3 py-2 text-xs text-foreground-muted">
                    No items for this store.
                  </p>
                )}
                <div className="flex justify-between bg-raised px-3 py-2 text-xs font-bold text-ink-900">
                  <span>Subtotal {g.gs_no}</span>
                  <span className="tabular-nums">{g.relevant_qty}</span>
                </div>
              </Card>
            );
          })}
        </section>

        {others.length ? (
          <section aria-labelledby="slip-others" className="flex flex-col gap-2">
            <label className="flex min-h-[44px] cursor-pointer items-center gap-3 text-sm font-medium text-ink-700">
              <input
                type="checkbox"
                className="h-5 w-5"
                checked={showOthers}
                onChange={(e) => {
                  setShowOthers(e.target.checked);
                }}
              />
              Show other items of these goods slips ({others.length})
            </label>
            {showOthers ? (
              <>
                <h2 id="slip-others" className="m-0 text-sm font-bold text-foreground-muted">
                  Other items of these goods slips (other stores)
                </h2>
                <Card as="div">
                  <ul className="m-0 list-none divide-y divide-border p-0">
                    {others.map((ln) => (
                      <LineRow key={ln.id} ln={ln} muted />
                    ))}
                  </ul>
                </Card>
              </>
            ) : null}
          </section>
        ) : null}
      </RecordHubLayout>

      {dialog ? (
        <AcknowledgeModal
          key={dialog}
          slip={slip}
          mode={dialog}
          onClose={() => {
            setDialog(null);
          }}
          onDone={(updated) => {
            setSlip(updated);
            setNotice(
              dialog === 'acknowledge'
                ? `${updated.sheet_no} acknowledged. The goods are now in ${updated.store.name}.`
                : 'Discrepancy reported to the Intermediate Store RI, the Admin and Management.',
            );
            setDialog(null);
          }}
        />
      ) : null}
    </div>
  );
};
