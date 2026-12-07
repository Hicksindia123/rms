import { useCallback, useMemo, useState } from 'react';
import { ArrowLeft, Ban, PackageCheck, Send } from 'lucide-react';

import {
  Badge,
  Button,
  Callout,
  Card,
  EmptyState,
  ErrorState,
  Field,
  LoadingState,
  Select,
  Textarea,
} from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import { newIdempotencyKey, toApiError, type ApiError } from '@/lib/api/client';
import { QtyStepper } from '@/features/itemization/LineParts';
import { custodyApi } from './api';
import { TransferStatusBadge } from './display';
import { lineTitle } from './rules';
import type { HandoverPreview } from './types';

interface Props {
  gsId: string;
  onBack: () => void;
  onOpenTransfer: (id: string) => void;
}

/** Step-4 handover Aman → Sahil (BR-20/BR-21): eligible lines, held-back lines with reasons. */
export function HandoverPage({ gsId, onBack, onOpenTransfer }: Props) {
  const fetcher = useCallback(() => custodyApi.handoverPreview(gsId), [gsId]);
  const { data, error, loading, reload } = useApiQuery<HandoverPreview>(fetcher);
  const back = (
    <Button
      type="button"
      variant="ghost"
      leftIcon={<ArrowLeft size={16} aria-hidden="true" />}
      onClick={onBack}
    >
      Goods slip
    </Button>
  );

  if (error) {
    return (
      <div className="page page--narrow">
        {back}
        <h1 className="page__title">Handover to Intermediate Store</h1>
        <ErrorState error={error} onRetry={reload} />
      </div>
    );
  }
  if (loading || !data) {
    return (
      <div className="page page--narrow">
        {back}
        <h1 className="page__title">Handover to Intermediate Store</h1>
        <LoadingState />
      </div>
    );
  }
  return (
    <div className="page page--narrow">
      {back}
      <HandoverForm key={data.gs_id} data={data} onDone={onOpenTransfer} />
    </div>
  );
}

function HandoverForm({ data, onDone }: { data: HandoverPreview; onDone: (id: string) => void }) {
  const fixed = data.proposal_transfer_id !== null;
  const [qty, setQty] = useState<Record<string, number>>(() =>
    Object.fromEntries(data.eligible.map((e) => [e.lot_id, e.qty])),
  );
  const [mode, setMode] = useState(data.default_mode_code ?? data.mode_options[0]?.code ?? '');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ApiError | null>(null);
  // One key per confirmed intent: a retry after a network error is replayed, never duplicated.
  const [idemKey, setIdemKey] = useState(newIdempotencyKey);
  const total = useMemo(() => Object.values(qty).reduce((a, b) => a + b, 0), [qty]);

  const submit = async () => {
    setBusy(true);
    setFailure(null);
    try {
      const lines = fixed
        ? undefined
        : data.eligible
            .filter((e) => (qty[e.lot_id] ?? 0) > 0)
            .map((e) => ({ lot_id: e.lot_id, qty: qty[e.lot_id] ?? 0 }));
      const transfer = await custodyApi.handover(
        data.gs_id,
        {
          mode_code: mode,
          ...(lines ? { lines } : {}),
          ...(notes.trim() ? { notes: notes.trim() } : {}),
        },
        idemKey,
      );
      onDone(transfer.id);
    } catch (err) {
      const apiErr = toApiError(err);
      setFailure(apiErr);
      if (apiErr.status >= 400 && apiErr.status < 500) setIdemKey(newIdempotencyKey());
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <h1 className="page__title">Handover to {data.to_location_name}</h1>
      <p className="page__subtitle">
        GS {data.gs_no} · from {data.from_location_name}
        {fixed ? ' · Complete Sales Return with packaging (fixed lines)' : ''}
      </p>

      {data.blocked ? (
        <Callout
          tone="warning"
          role="status"
          icon={<Ban size={18} aria-hidden="true" />}
          className="mb-4"
        >
          {data.blocked.message}
        </Callout>
      ) : null}

      {data.live_transfers.length > 0 ? (
        <Card className="mb-4 p-4" aria-label="Open transfers">
          <div>
            <strong className="text-ink-950">Open transfers of this GS</strong>
            <ul className="m-0 mt-2 list-none p-0">
              {data.live_transfers.map((t) => (
                <li key={t.id} className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      onDone(t.id);
                    }}
                  >
                    {t.transfer_no}
                  </Button>
                  <TransferStatusBadge status={t.status} inTransit={t.stock_moved} />
                </li>
              ))}
            </ul>
          </div>
        </Card>
      ) : null}

      <section aria-label="Eligible lines" className="mb-4">
        <h2 className="m-0 mb-2 text-body font-semibold text-ink-950">
          To hand over ({String(fixed ? data.eligible.reduce((a, e) => a + e.qty, 0) : total)} pcs)
        </h2>
        {data.eligible.length === 0 ? (
          <EmptyState
            title="Nothing eligible"
            hint="No allowed, non-pending stock waits in staging."
          />
        ) : (
          <ul className="custody-lines">
            {data.eligible.map((e) => (
              <li key={e.lot_id} className="card custody-line">
                <div className="custody-line__head">
                  <strong>{lineTitle(e)}</strong>
                  {e.condition_label ? <Badge variant="info">{e.condition_label}</Badge> : null}
                </div>
                {fixed ? (
                  <p className="m-0 mt-1 tabular-nums">{String(e.qty)} pcs</p>
                ) : (
                  <QtyStepper
                    id={`handover-${e.lot_id}`}
                    label={`Quantity (max ${String(e.qty)})`}
                    value={qty[e.lot_id] ?? 0}
                    disabled={!data.can_initiate}
                    onChange={(v) => {
                      setQty((q) => ({ ...q, [e.lot_id]: Math.min(v, e.qty) }));
                    }}
                  />
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {data.excluded.length > 0 ? (
        <section aria-label="Held back" className="mb-4">
          <h2 className="m-0 mb-2 text-body font-semibold text-ink-950">
            Held back (not transferred)
          </h2>
          <ul className="custody-lines">
            {data.excluded.map((x, i) => (
              <li
                key={`${x.lot_id ?? 'x'}-${x.reason_code}-${String(i)}`}
                className="card custody-line custody-line--muted"
              >
                <div className="custody-line__head">
                  <strong>{lineTitle(x)}</strong>
                  <Badge variant={x.reason_code === 'HAZARD' ? 'danger' : 'warning'}>
                    {x.reason_label}
                  </Badge>
                </div>
                <p className="m-0 mt-1 text-sm text-ink-700">
                  {String(x.qty)} pcs
                  {x.condition_label ? ` · ${x.condition_label}` : ''}
                  {x.location_name ? ` · ${x.location_name}` : ''}
                  {x.detail ? ` · ${x.detail}` : ''}
                </p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {data.can_initiate ? (
        <Card aria-label="Confirm handover">
          <div className="grid gap-3 p-4 sm:p-5">
            <Field id="handover-mode" label="Custody transfer mode">
              {(f) => (
                <Select
                  {...f}
                  value={mode}
                  options={data.mode_options.map((o) => ({ value: o.code, label: o.label }))}
                  onChange={(e) => {
                    setMode(e.target.value);
                  }}
                />
              )}
            </Field>
            <Field id="handover-notes" label="Notes (optional)">
              {(f) => (
                <Textarea
                  {...f}
                  rows={2}
                  value={notes}
                  onChange={(e) => {
                    setNotes(e.target.value);
                  }}
                />
              )}
            </Field>
            {failure ? <ErrorState error={failure} title="Handover not started" /> : null}
            <div className="sticky-submit">
              <Button
                type="button"
                variant="primary"
                size="lg"
                className="w-full"
                isLoading={busy}
                disabled={!mode || (!fixed && total === 0)}
                onClick={() => {
                  void submit();
                }}
                leftIcon={
                  fixed ? (
                    <PackageCheck size={18} aria-hidden="true" />
                  ) : (
                    <Send size={18} aria-hidden="true" />
                  )
                }
              >
                Confirm handover
              </Button>
            </div>
          </div>
        </Card>
      ) : null}
    </>
  );
}
