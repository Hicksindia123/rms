/**
 * DEC-92 P4 (user spec 2026-12-18): the Mercury Extraction ledger. Pieces booked by the stores
 * (reason Mercury Extraction, mercury-bearing items) wait per item type; once an item type reaches
 * the threshold the Intermediate Store RI sends ONE batch of it; Production acknowledges it with
 * the grams extracted; RI confirms the grams received. Never holds a goods slip. Loading / empty /
 * error (retry + request id) / success states; 360 px friendly.
 */
import React, { useCallback, useRef, useState } from 'react';
import { FlaskConical, RefreshCw, Send } from 'lucide-react';

import {
  Badge,
  Button,
  Callout,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Input,
  LoadingState,
  StatTile,
} from '@/components/ui';
import { PageHeader } from '@/components/erp';
import { useApiQuery } from '@/hooks/useApiQuery';
import { newIdempotencyKey, toApiError, type ApiError } from '@/lib/api/client';
import { formatDateTime } from '@/features/goods-slips/format';

import {
  type MercuryBatch,
  type MercuryItemType,
  type MercuryLedger,
  mercuryLedgerApi,
} from './api';

type Action =
  | { kind: 'send'; type: MercuryItemType }
  | { kind: 'acknowledge'; batch: MercuryBatch }
  | { kind: 'receive'; batch: MercuryBatch };

const STATUS_LABEL: Record<MercuryBatch['status'], string> = {
  SENT: 'Sent · waiting for Production',
  ACKNOWLEDGED: 'Extracted · confirm receipt',
  RECEIVED: 'Received',
};

/** Grams: a positive number with at most 3 decimals (as the API accepts). */
const validGrams = (raw: string, allowZero: boolean): boolean => {
  const t = raw.trim();
  if (!/^\d+(\.\d{1,3})?$/.test(t)) return false;
  return allowZero ? Number(t) >= 0 : Number(t) > 0;
};

export function MercuryLedgerPage(): React.ReactElement {
  const fetcher = useCallback(() => mercuryLedgerApi.get(), []);
  const query = useApiQuery<MercuryLedger>(fetcher);
  const [action, setAction] = useState<Action | null>(null);
  const [grams, setGrams] = useState('');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<ApiError | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const idem = useRef<string>(newIdempotencyKey());

  const open = (a: Action) => {
    setGrams('');
    setActionError(null);
    setAction(a);
  };

  const run = async () => {
    if (!action) return;
    setBusy(true);
    setActionError(null);
    try {
      let out: MercuryLedger;
      let msg: string;
      if (action.kind === 'send') {
        out = await mercuryLedgerApi.send(action.type.item_type_key, idem.current);
        msg = `${String(action.type.pending_qty)} pc(s) of ${action.type.item_type_label} sent for mercury extraction.`;
      } else if (action.kind === 'acknowledge') {
        out = await mercuryLedgerApi.acknowledge(action.batch.id, grams.trim(), idem.current);
        msg = `${action.batch.batch_no}: ${grams.trim()} g extracted recorded.`;
      } else {
        out = await mercuryLedgerApi.receive(action.batch.id, grams.trim(), idem.current);
        msg = `${action.batch.batch_no}: ${grams.trim()} g received recorded.`;
      }
      idem.current = newIdempotencyKey();
      query.setData(out);
      setDone(msg);
      setAction(null);
    } catch (err) {
      setActionError(toApiError(err));
    } finally {
      setBusy(false);
    }
  };

  const header = (
    <PageHeader
      title="Mercury Ledger"
      icon={<FlaskConical size={20} aria-hidden="true" />}
      subtitle="Pieces waiting for mercury extraction per item type, batches, and grams extracted / received."
      actions={
        <Button
          type="button"
          variant="outline"
          leftIcon={<RefreshCw size={16} aria-hidden="true" />}
          onClick={query.reload}
        >
          Refresh
        </Button>
      }
    />
  );

  if (query.error) {
    return (
      <div className="mx-auto flex max-w-5xl flex-col gap-4">
        {header}
        <ErrorState
          title="The mercury ledger could not be loaded"
          error={query.error}
          onRetry={query.reload}
        />
      </div>
    );
  }
  if (query.loading || !query.data) return <LoadingState label="Loading the mercury ledger…" />;
  const d = query.data;
  const needsGrams = action !== null && action.kind !== 'send';
  const gramsOk = !needsGrams || validGrams(grams, action.kind === 'receive');

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-4 pb-24" data-testid="mercury-ledger">
      {header}
      {done ? (
        <Callout tone="success" role="status" data-testid="mercury-done">
          {done}
        </Callout>
      ) : null}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <StatTile label="Pending pieces" value={d.pending_qty} />
        <StatTile label="Sent for extraction" value={d.sent_qty} />
        <StatTile label="Mercury extracted" value={`${d.grams_extracted} g`} />
        <StatTile label="Mercury received" value={`${d.grams_received} g`} />
      </div>
      <p className="m-0 text-xs text-foreground-muted">
        A batch holds one item type and is sent once {d.threshold} pieces of it are pending.
      </p>

      <section aria-labelledby="mercury-types" className="space-y-2">
        <h2 id="mercury-types" className="m-0 text-base font-semibold text-ink-900">
          Item types
        </h2>
        {d.item_types.length === 0 ? (
          <EmptyState
            title="Nothing booked for mercury extraction"
            hint="Pieces appear here when a store routes them to Production for Mercury Extraction."
          />
        ) : (
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {d.item_types.map((t) => (
              <li key={t.item_type_key} data-testid="mercury-type">
                <Card
                  as="div"
                  className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 space-y-0.5">
                    <p className="m-0 break-words text-sm font-semibold text-ink-900">
                      {t.item_type_label}
                    </p>
                    <p className="m-0 text-xs tabular-nums text-ink-700">
                      Pending <b>{t.pending_qty}</b> / {d.threshold} · sent {t.sent_qty} · received{' '}
                      {t.received_qty} · {t.grams_extracted} g extracted · {t.grams_received} g
                      received
                    </p>
                  </div>
                  {t.can_send ? (
                    <Button
                      type="button"
                      leftIcon={<Send size={16} aria-hidden="true" />}
                      onClick={() => {
                        open({ kind: 'send', type: t });
                      }}
                    >
                      Send for extraction
                    </Button>
                  ) : null}
                </Card>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="mercury-batches" className="space-y-2">
        <h2 id="mercury-batches" className="m-0 text-base font-semibold text-ink-900">
          Batches
        </h2>
        {d.batches.length === 0 ? (
          <EmptyState title="No batch sent yet" />
        ) : (
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {d.batches.map((b) => (
              <li key={b.id} data-testid="mercury-batch">
                <Card as="div" className="space-y-2 p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-bold text-ink-900">{b.batch_no}</span>
                    <Badge variant={b.status === 'RECEIVED' ? 'success' : 'warning'}>
                      {STATUS_LABEL[b.status]}
                    </Badge>
                  </div>
                  <p className="m-0 break-words text-xs text-ink-700">
                    {b.item_type_label} · {b.qty} pc(s) · sent {formatDateTime(b.sent_at)}
                    {b.sent_by_name ? ` by ${b.sent_by_name}` : ''}
                    {b.grams_extracted ? ` · ${b.grams_extracted} g extracted` : ''}
                    {b.grams_received ? ` · ${b.grams_received} g received` : ''}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {b.can_acknowledge ? (
                      <Button
                        type="button"
                        onClick={() => {
                          open({ kind: 'acknowledge', batch: b });
                        }}
                      >
                        Acknowledge · grams extracted
                      </Button>
                    ) : null}
                    {b.can_receive ? (
                      <Button
                        type="button"
                        onClick={() => {
                          open({ kind: 'receive', batch: b });
                        }}
                      >
                        Confirm grams received
                      </Button>
                    ) : null}
                  </div>
                </Card>
              </li>
            ))}
          </ul>
        )}
      </section>

      <ConfirmDialog
        isOpen={action !== null}
        onClose={() => {
          setAction(null);
        }}
        onConfirm={run}
        isLoading={busy}
        confirmDisabled={!gramsOk}
        title={
          action?.kind === 'send'
            ? `Send ${action.type.item_type_label} for extraction?`
            : action?.kind === 'acknowledge'
              ? `Acknowledge ${action.batch.batch_no}`
              : action?.kind === 'receive'
                ? `Confirm receipt of ${action.batch.batch_no}`
                : ''
        }
        confirmLabel={action?.kind === 'send' ? 'Send batch' : 'Save'}
        description={
          action?.kind === 'send'
            ? `All ${String(action.type.pending_qty)} pending piece(s) go to Production in one batch.`
            : undefined
        }
      >
        {needsGrams ? (
          <label className="block text-sm text-ink-700">
            {action.kind === 'acknowledge'
              ? 'Mercury extracted (grams)'
              : 'Mercury received (grams)'}
            <Input
              inputMode="decimal"
              value={grams}
              onChange={(e) => {
                setGrams(e.target.value);
              }}
              className="mt-1"
            />
          </label>
        ) : null}
        {actionError ? <ErrorState error={actionError} title="Nothing was saved" /> : null}
      </ConfirmDialog>
    </div>
  );
}
