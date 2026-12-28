/**
 * DEC-73 / DEC-76 / DEC-102: one E-Commerce Return: gate data, files (view), platform ticket with
 * SLA and follow-ups, the E-Commerce Executive's portal resolution, the refund credit note, the
 * pieces in Intermediate Store RI's E-Commerce ledger (repair, issued to store, wastage) and the
 * history. A DRAFT (upload not finished) can be completed here by the E-Commerce gate user; Super
 * Admin / Management can void it with a reason until RI receives it.
 */
import React, { useCallback, useRef, useState } from 'react';
import { ArrowLeft, Eye, RefreshCw, Trash2, Upload } from 'lucide-react';

import { PageHeader } from '@/components/erp';
import { Button, CopyButton, ErrorState, LoadingState, Modal, Textarea } from '@/components/ui';
import type { ErrorLike } from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import { newIdempotencyKey, toApiError, type ApiError } from '@/lib/api/client';
import { formatDate, formatDateTime } from '@/features/goods-slips/format';

import { ecomApi } from './api';
import { EcomStatusChip, SlaChip } from './SlaChip';
import type { EcomReturn, FormConfig, ItemSettlement, Media, MediaKind } from './types';
import { checkImages, checkVideo, formatBytes, mimeOf, uploadAndConfirm } from './uploads';

interface Props {
  returnId: string;
  canCreate: boolean;
  canVoid: boolean;
  onBack: () => void;
}

export const EcommerceReturnDetailPage: React.FC<Props> = ({
  returnId,
  canCreate,
  canVoid,
  onBack,
}) => {
  const fetcher = useCallback(() => ecomApi.get(returnId), [returnId]);
  const query = useApiQuery<EcomReturn>(fetcher);
  const [viewError, setViewError] = useState<ApiError | null>(null);
  const [voidOpen, setVoidOpen] = useState(false);

  const back = (
    <Button type="button" variant="outline" className="min-h-[44px]" onClick={onBack}>
      <ArrowLeft className="h-4 w-4" aria-hidden="true" /> E-Commerce Returns
    </Button>
  );
  if (query.error) {
    return (
      <div className="mx-auto max-w-3xl space-y-4 p-4 sm:p-6">
        {back}
        <ErrorState error={query.error} onRetry={query.reload} title="Could not load the return" />
      </div>
    );
  }
  const r = query.data;
  if (!r) {
    return (
      <div className="mx-auto max-w-3xl space-y-4 p-4 sm:p-6">
        <LoadingState label="Loading return…" />
      </div>
    );
  }

  const openFile = async (m: Media) => {
    setViewError(null);
    try {
      const { url } = await ecomApi.downloadUrl(m.id);
      window.open(url, '_blank', 'noopener');
    } catch (err) {
      console.error('Opening the file failed', { mediaId: m.id, err });
      setViewError(toApiError(err));
    }
  };

  const facts: Array<[string, string]> = [
    ['Date', formatDate(r.entry_date)],
    ['Platform', r.platform_label],
    ['Order ID', r.order_id],
    ['Total Qty', String(r.qty)],
    ['QC Status', r.qc_routing_label],
    [
      'Recorded',
      `${formatDateTime(r.created_at)}${r.created_by_name ? ` by ${r.created_by_name}` : ''}`,
    ],
  ];
  const live = r.media.filter((m) => m.status !== 'REJECTED');

  return (
    <div className="mx-auto max-w-3xl space-y-4 p-4 sm:p-6" data-testid="ecom-return-detail">
      {back}
      <PageHeader
        title={r.return_no}
        subtitle={<EcomStatusChip status={r.status} label={r.status_label} />}
        actions={
          <>
            <Button type="button" variant="outline" className="min-h-[44px]" onClick={query.reload}>
              <RefreshCw className="h-4 w-4" aria-hidden="true" /> Refresh
            </Button>
            {canVoid && r.status !== 'CLOSED' && r.status !== 'VOIDED' && r.status !== 'UNBOXED' ? (
              <Button
                type="button"
                variant="danger"
                className="min-h-[44px]"
                onClick={() => {
                  setVoidOpen(true);
                }}
              >
                Void
              </Button>
            ) : null}
          </>
        }
      />

      {r.status === 'VOIDED' ? (
        <p className="rounded-lg border border-border-strong bg-ink-50 p-3 text-sm">
          Voided {formatDateTime(r.voided_at)}: “{r.void_reason}”
        </p>
      ) : null}
      {r.status === 'IN_CHECKING' ? (
        <p className="rounded-lg border border-info-border bg-info-soft p-3 text-sm text-info-fg">
          Waiting for the E-Commerce Executive to check the portal (Free Replacement / Refund).
        </p>
      ) : null}
      {r.status === 'PENDING_UNBOXING' ? (
        <p className="rounded-lg border border-warning-border bg-warning-soft p-3 text-sm text-warning-fg">
          Waiting for Intermediate Store RI to receive the pieces.
        </p>
      ) : null}

      <dl className="grid grid-cols-1 gap-x-6 gap-y-2 rounded-xl border border-border bg-surface p-4 sm:grid-cols-2">
        {facts.map(([k, v]) => (
          <div key={k} className="min-w-0">
            <dt className="text-xs text-foreground-muted">{k}</dt>
            <dd className="m-0 break-words">
              {v}
              {k === 'Order ID' ? <CopyButton value={v} label="Copy Order ID" /> : null}
            </dd>
          </div>
        ))}
      </dl>

      <section
        className="space-y-2 rounded-xl border border-border bg-surface p-4"
        data-testid="ecom-products"
      >
        <h2 className="m-0 text-base font-semibold">Products ({r.items.length})</h2>
        <ol className="m-0 list-none divide-y divide-border p-0">
          {r.items.map((i) => (
            <li key={i.id} className="flex items-start gap-3 py-2">
              <div className="min-w-0 flex-1">
                <div className="break-words">{i.product_text}</div>
                <div className="text-xs text-foreground-muted">{i.product_type_label}</div>
              </div>
              <span className="shrink-0 font-semibold tabular-nums">Qty {i.qty}</span>
            </li>
          ))}
        </ol>
      </section>

      {r.status === 'DRAFT' && canCreate ? <FinishDraft ret={r} onChanged={query.setData} /> : null}

      <section className="space-y-2">
        <h2 className="text-base font-semibold">Files</h2>
        {viewError ? <ErrorState error={viewError} title="Could not open the file" /> : null}
        {live.length === 0 ? (
          <p className="text-sm text-foreground-muted">No file uploaded.</p>
        ) : (
          <ul className="m-0 list-none space-y-2 p-0">
            {live.map((m) => (
              <li
                key={m.id}
                className="flex min-h-[44px] flex-wrap items-center gap-2 rounded-lg border border-border bg-surface px-3 py-2"
              >
                <span className="min-w-0 flex-1 truncate text-sm">
                  {m.kind === 'PACKAGE_VIDEO' ? 'Package opening video' : 'Image'}
                  {m.file_name ? ` · ${m.file_name}` : ''} · {formatBytes(m.size_bytes)}
                </span>
                {m.status === 'CONFIRMED' ? (
                  <Button
                    type="button"
                    variant="ghost"
                    className="min-h-[44px]"
                    onClick={() => {
                      void openFile(m);
                    }}
                  >
                    <Eye className="h-4 w-4" aria-hidden="true" /> View
                  </Button>
                ) : (
                  <span className="text-sm text-warning-fg">Not uploaded</span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {r.ticket ? (
        <section className="space-y-2 rounded-xl border border-border bg-surface p-4">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="m-0 text-base font-semibold">Platform ticket</h2>
            {r.status !== 'VOIDED' ? <SlaChip ticket={r.ticket} /> : null}
          </div>
          <p className="m-0 text-sm">SLA due {formatDateTime(r.ticket.sla_due_at)}</p>
          {r.ticket.raised_at ? (
            <p className="m-0 text-sm">
              Raised {formatDateTime(r.ticket.raised_at)} by {r.ticket.assigned_handler_name ?? '—'}
            </p>
          ) : (
            <p className="m-0 text-sm text-foreground-muted">Not raised yet.</p>
          )}
          {r.ticket.response_label ? (
            <p className="m-0 text-sm">
              Response: <strong>{r.ticket.response_label}</strong>
              {r.ticket.rejection_remark ? ` · “${r.ticket.rejection_remark}”` : ''}
              {r.ticket.claim_amount ? ` · Claim ₹${r.ticket.claim_amount}` : ''}
            </p>
          ) : null}
          {r.ticket.closed_at ? (
            <p className="m-0 text-sm">
              Closed {formatDateTime(r.ticket.closed_at)} by {r.ticket.closed_by_name ?? '—'}
            </p>
          ) : null}
        </section>
      ) : null}

      {r.resolved_at ? (
        <section
          className="space-y-1 rounded-xl border border-border bg-surface p-4 text-sm"
          data-testid="ecom-resolution"
        >
          <h2 className="m-0 text-base font-semibold">Portal resolution</h2>
          {r.items.map((i) => (
            <p key={i.id} className="m-0 break-words">
              <strong>{i.resolution_label}</strong> · Qty {i.resolution_qty}
              {r.items.length > 1 ? ` · ${i.product_text}` : ''}
            </p>
          ))}
          {r.resolution_note ? <p className="m-0 break-words">“{r.resolution_note}”</p> : null}
          <p className="m-0 text-xs text-foreground-muted">
            {formatDateTime(r.resolved_at)}
            {r.resolved_by_name ? ` by ${r.resolved_by_name}` : ''}
          </p>
        </section>
      ) : null}

      {r.settlement ? (
        <section
          className="space-y-2 rounded-xl border border-border bg-surface p-4 text-sm"
          data-testid="ecom-settlement"
        >
          <h2 className="m-0 text-base font-semibold">Settlement</h2>
          {r.settlement.refund_qty > 0 ? (
            <p className="m-0" data-testid="ecom-refund-cn">
              Refund {r.settlement.refund_qty} pc(s):{' '}
              {r.settlement.credit_note ? (
                <>
                  credit note <strong>{r.settlement.credit_note.cn_no}</strong> ·{' '}
                  {formatDate(r.settlement.credit_note.cn_date)} · ₹
                  {r.settlement.credit_note.cn_value}
                  {r.settlement.credit_note.created_by_name
                    ? ` · by ${r.settlement.credit_note.created_by_name}`
                    : ''}
                </>
              ) : (
                'credit note pending with E-Commerce Accounts'
              )}
            </p>
          ) : (
            <p className="m-0">Free replacement: no credit note.</p>
          )}
          {r.settlement.received_at ? (
            <>
              <p className="m-0 text-xs text-foreground-muted">
                Received by Intermediate Store RI {formatDateTime(r.settlement.received_at)}
                {r.settlement.received_by_name ? ` by ${r.settlement.received_by_name}` : ''}
                {r.settlement.legacy_sheet_no
                  ? ` · action sheet ${r.settlement.legacy_sheet_no}`
                  : ''}
              </p>
              {r.settlement.items.map((i) => (
                <ItemSettlementLines
                  key={i.item_id}
                  item={i}
                  showProduct={(r.settlement?.items.length ?? 0) > 1}
                />
              ))}
            </>
          ) : (
            <p className="m-0 text-xs text-foreground-muted">
              Waiting for Intermediate Store RI to receive the pieces.
            </p>
          )}
        </section>
      ) : null}

      <section className="space-y-2">
        <h2 className="text-base font-semibold">History</h2>
        <ol className="m-0 list-none space-y-1 p-0 text-sm">
          {r.events.map((e, i) => (
            <li key={`${e.created_at}-${String(i)}`} className="break-words">
              <span className="text-foreground-muted">{formatDateTime(e.created_at)}</span> ·{' '}
              {e.event_code.replace(/_/g, ' ').toLowerCase()}
              {e.actor_name ? ` · ${e.actor_name}` : ''}
            </li>
          ))}
        </ol>
      </section>

      <VoidModal
        open={voidOpen}
        ret={r}
        onClose={() => {
          setVoidOpen(false);
        }}
        onDone={(updated) => {
          setVoidOpen(false);
          query.setData(updated);
        }}
      />
    </div>
  );
};

const MOVE_LABEL: Record<ItemSettlement['movements'][number]['kind'], string> = {
  RECEIVED: 'Received at RI',
  TO_REPAIR: 'To repair',
  REPAIR_OK: 'Back from repair (OK)',
  REPAIR_SCRAP: 'Scrap after repair',
  ISSUED_TO_STORE: 'Issued to store',
  WASTAGE: 'Wastage',
};

/** DEC-102: where the pieces of one product are (RI ledger), with its movements. */
function ItemSettlementLines({
  item,
  showProduct,
}: {
  item: ItemSettlement;
  showProduct: boolean;
}) {
  return (
    <div className={showProduct ? 'space-y-1 border-t border-border pt-2' : 'space-y-1'}>
      {showProduct ? <p className="m-0 break-words font-semibold">{item.product_text}</p> : null}
      {item.received_qty === 0 && (item.wastage_at_receipt ?? 0) > 0 ? (
        <p className="m-0">Not our product: {item.wastage_at_receipt} pc(s) wastage.</p>
      ) : (
        <p className="m-0" data-testid="ecom-item-balance">
          At RI {item.at_ri} · At repair {item.at_repair} · Issued to store {item.issued} · Wastage{' '}
          {item.wastage}
        </p>
      )}
      {item.movements.length > 0 ? (
        <ol className="m-0 list-none space-y-0.5 p-0 text-xs text-ink-700">
          {item.movements.map((m) => (
            <li key={m.id} className="break-words">
              {formatDateTime(m.created_at)} · {MOVE_LABEL[m.kind]} {m.qty}
              {m.location_name ? ` · ${m.location_name}` : ''}
              {m.created_by_name ? ` · ${m.created_by_name}` : ''}
              {m.note ? ` · “${m.note}”` : ''}
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}

function VoidModal({
  open,
  ret,
  onClose,
  onDone,
}: {
  open: boolean;
  ret: EcomReturn;
  onClose: () => void;
  onDone: (r: EcomReturn) => void;
}) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef(newIdempotencyKey());
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      onDone(await ecomApi.void(ret.id, reason.trim(), key.current));
    } catch (err) {
      console.error('Void failed', { returnId: ret.id, err });
      setError(toApiError(err));
      key.current = newIdempotencyKey();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      isOpen={open}
      onClose={onClose}
      title={`Void ${ret.return_no}`}
      footer={
        <>
          <Button type="button" variant="outline" className="min-h-[44px]" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="danger"
            className="min-h-[44px]"
            disabled={busy || reason.trim().length < 3}
            onClick={() => {
              void save();
            }}
          >
            Void
          </Button>
        </>
      }
    >
      <label htmlFor="ecom-void-reason" className="form-control__label">
        Reason <span className="text-danger-fg">*</span>
      </label>
      <Textarea
        id="ecom-void-reason"
        rows={3}
        maxLength={500}
        value={reason}
        onChange={(e) => {
          setReason(e.target.value);
        }}
      />
      {error ? <ErrorState error={error} title="Could not void" /> : null}
    </Modal>
  );
}

/** Finish a DRAFT: upload the files that are still waiting (pick them again) or remove them,
 * then submit. DEC-90: no package-opening video is needed. */
function FinishDraft({ ret, onChanged }: { ret: EcomReturn; onChanged: (r: EcomReturn) => void }) {
  const cfgFetcher = useCallback(() => ecomApi.formConfig(), []);
  const cfg = useApiQuery<FormConfig>(cfgFetcher);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorLike | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const submitKey = useRef(newIdempotencyKey());

  const reload = async () => {
    onChanged(await ecomApi.get(ret.id));
  };
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      await reload();
    } catch (err) {
      console.error('Finishing the e-commerce return failed', { returnId: ret.id, err });
      setError(toApiError(err));
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };
  const pickAndUpload = (kind: MediaKind, pending: Media | null) => {
    const input = document.createElement('input');
    input.type = 'file';
    if (cfg.data) {
      const rule = kind === 'PACKAGE_VIDEO' ? cfg.data.video : cfg.data.images;
      input.accept = [...rule.mime_types, ...rule.extensions.map((e) => `.${e}`)].join(',');
    }
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file || !cfg.data) return;
      const c = cfg.data;
      const problem = kind === 'PACKAGE_VIDEO' ? checkVideo(file, c) : checkImages([file], c);
      if (problem) {
        setError({ message: problem });
        return;
      }
      void run(async () => {
        const rule = kind === 'PACKAGE_VIDEO' ? c.video : c.images;
        const meta = { mime_type: mimeOf(file, rule), size_bytes: file.size, file_name: file.name };
        // The same file again for a waiting row (same size and type), otherwise a new row.
        const sameFile =
          pending !== null &&
          pending.size_bytes === file.size &&
          pending.mime_type === meta.mime_type;
        if (pending && !sameFile) await ecomApi.discard(ret.id, pending.id);
        const ticket = sameFile
          ? await ecomApi.uploadUrl(ret.id, pending.id)
          : await ecomApi.addMedia(ret.id, kind, meta);
        await uploadAndConfirm(ret.id, ticket, file, setProgress);
      });
    };
    input.click();
  };

  const pending = ret.media.filter((m) => m.status === 'PENDING_UPLOAD');

  return (
    <section
      className="space-y-3 rounded-xl border border-warning-border bg-warning-soft p-4"
      data-testid="ecom-finish-draft"
    >
      <h2 className="m-0 text-base font-semibold">Finish this return</h2>
      <p className="m-0 text-sm">
        The return was recorded but not submitted. Upload or remove any waiting file, then submit.
      </p>
      {cfg.error ? <ErrorState error={cfg.error} onRetry={cfg.reload} /> : null}
      <ul className="m-0 list-none space-y-2 p-0">
        {pending.map((m) => (
          <li key={m.id} className="flex flex-wrap items-center gap-2 text-sm">
            <span className="min-w-0 flex-1 truncate">
              {m.kind === 'PACKAGE_VIDEO' ? 'Video' : 'Image'} waiting: {m.file_name ?? ''} (
              {formatBytes(m.size_bytes)})
            </span>
            <Button
              type="button"
              variant="outline"
              className="min-h-[44px]"
              disabled={busy || !cfg.data}
              onClick={() => {
                pickAndUpload(m.kind, m);
              }}
            >
              <Upload className="h-4 w-4" aria-hidden="true" /> Choose file
            </Button>
            <Button
              type="button"
              variant="ghost"
              className="min-h-[44px]"
              disabled={busy}
              onClick={() => {
                void run(async () => {
                  await ecomApi.discard(ret.id, m.id);
                });
              }}
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" /> Remove
            </Button>
          </li>
        ))}
      </ul>
      {progress !== null ? <p className="m-0 text-sm">Uploading… {progress}%</p> : null}
      {error ? <ErrorState error={error} title="Could not finish" /> : null}
      <Button
        type="button"
        className="min-h-[44px] w-full"
        disabled={busy || pending.length > 0}
        onClick={() => {
          void run(async () => {
            await ecomApi.submit(ret.id, submitKey.current);
          });
        }}
      >
        Submit
      </Button>
    </section>
  );
}
