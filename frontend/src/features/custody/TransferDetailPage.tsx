import { useCallback, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  Printer,
  ShieldCheck,
  Undo2,
} from 'lucide-react';

import { PageHeader, RecordHubLayout } from '@/components/erp';
import {
  Badge,
  Button,
  Callout,
  Card,
  CardHeader,
  CardSection,
  ErrorState,
  Field,
  KeyValueGrid,
  LoadingState,
  Modal,
  Select,
  Textarea,
  type KeyValueItem,
} from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import { newIdempotencyKey, toApiError, type ApiError } from '@/lib/api/client';
import { formatDateTime } from '@/features/goods-slips/format';
import { QtyStepper } from '@/features/itemization/LineParts';
import { custodyApi } from './api';
import { TransferStatusBadge } from './display';
import { countMismatches, lineTitle } from './rules';
import type { CustodyLookups, TransferDetail } from './types';

interface Props {
  transferId: string;
  onBack: () => void;
  onOpenTransfer: (id: string) => void;
  onOpenNote: (id: string) => void;
  onOpenGs?: (id: string) => void;
}

interface Loaded {
  transfer: TransferDetail;
  lookups: CustodyLookups;
}

export function TransferDetailPage({
  transferId,
  onBack,
  onOpenTransfer,
  onOpenNote,
  onOpenGs,
}: Props) {
  const fetcher = useCallback(
    () =>
      Promise.all([custodyApi.detail(transferId), custodyApi.lookups()]).then(
        ([transfer, lookups]): Loaded => ({ transfer, lookups }),
      ),
    [transferId],
  );
  const { data, error, loading, reload, setData } = useApiQuery<Loaded>(fetcher);
  const back = { label: 'Transfers', onClick: onBack };
  if (error) {
    return (
      <RecordHubLayout header={<PageHeader back={back} title="Custody transfer" />}>
        <ErrorState error={error} onRetry={reload} />
      </RecordHubLayout>
    );
  }
  if (loading || !data) {
    return (
      <RecordHubLayout header={<PageHeader back={back} title="Custody transfer" />}>
        <LoadingState />
      </RecordHubLayout>
    );
  }
  const t = data.transfer;
  const update = (next: TransferDetail) => {
    setData({ ...data, transfer: next });
  };
  const sum = (key: 'qty_counted' | 'qty_accepted' | 'qty_returned') =>
    t.lines.reduce((a, l) => a + (l[key] ?? 0), 0);

  const details: KeyValueItem[] = [
    ...(t.gs_no
      ? [
          {
            label: 'Goods slip',
            mono: true,
            value:
              onOpenGs && t.gs_id ? (
                <Button
                  type="button"
                  variant="ghost"
                  className="-ml-3 font-mono"
                  onClick={() => {
                    onOpenGs(t.gs_id ?? '');
                  }}
                >
                  {t.gs_no}
                </Button>
              ) : (
                t.gs_no
              ),
          },
        ]
      : []),
    {
      label: 'Initiated',
      value: (
        <>
          {t.initiated_by_name} · {formatDateTime(t.initiated_at)}
        </>
      ),
    },
    ...(t.accepted_by_name
      ? [
          {
            label: 'Counted by',
            value: (
              <>
                {t.accepted_by_name} · {formatDateTime(t.accepted_at)}
                {t.acceptance_label ? ` · ${t.acceptance_label}` : ''}
              </>
            ),
          },
        ]
      : []),
    {
      label: 'Quantity sent',
      value:
        t.total_qty === null
          ? 'Hidden until your count is submitted'
          : `${String(t.total_qty)} pcs`,
    },
    ...(t.status !== 'INITIATED' && t.status !== 'CANCELLED'
      ? [
          {
            label: 'Counted / accepted / returned',
            value: (
              <span className="tabular-nums">
                {String(sum('qty_counted'))} / {String(sum('qty_accepted'))} /{' '}
                {String(sum('qty_returned'))}
              </span>
            ),
          },
        ]
      : []),
    ...(t.cancel_reason ? [{ label: 'Cancelled', value: t.cancel_reason }] : []),
    ...(t.supersedes_transfer_id
      ? [
          {
            label: 'Corrected resend of',
            value: (
              <Button
                type="button"
                variant="ghost"
                className="-ml-3"
                onClick={() => {
                  onOpenTransfer(t.supersedes_transfer_id ?? '');
                }}
              >
                Original transfer
              </Button>
            ),
          },
        ]
      : []),
  ];

  return (
    <RecordHubLayout
      header={
        <PageHeader
          sticky
          back={back}
          icon={<ArrowLeftRight size={20} />}
          title={<span className="break-all font-mono">{t.transfer_no}</span>}
          meta={
            <>
              <TransferStatusBadge status={t.status} inTransit={t.stock_moved} />
              {t.with_packaging ? <Badge variant="info">With packaging</Badge> : null}
              <span className="min-w-0 break-words text-ink-800">
                {t.from_location_name} → {t.to_location_name}
                {t.mode_label ? ` · ${t.mode_label}` : ''}
              </span>
            </>
          }
        />
      }
      notice={
        <>
          {t.status === 'INITIATED' && t.stock_moved ? (
            <Callout tone="info" role="status">
              In transit — neither {t.from_location_name} nor {t.to_location_name} holds these goods
              until the count is accepted.
            </Callout>
          ) : null}
          {t.status === 'DISCREPANCY' ? (
            <Callout
              tone="danger"
              role="alert"
              icon={<AlertTriangle size={18} aria-hidden="true" />}
            >
              Discrepancy reported — the transfer is frozen in transit until both parties reconcile
              it. {t.discrepancy_notes ?? ''}
            </Callout>
          ) : null}
        </>
      }
      rail={
        <>
          <Card aria-label="Transfer details">
            <CardHeader title="Details" level={2} />
            <CardSection>
              <KeyValueGrid items={details} cols={1} />
            </CardSection>
          </Card>
          {t.permissions.can_print || t.permissions.can_cancel ? (
            <div className="no-print flex flex-wrap gap-2">
              {t.permissions.can_print ? (
                <Button
                  type="button"
                  variant="outline"
                  leftIcon={<Printer size={16} aria-hidden="true" />}
                  onClick={() => {
                    onOpenNote(t.id);
                  }}
                >
                  Transfer Note
                </Button>
              ) : null}
              {t.permissions.can_cancel ? <CancelButton transfer={t} onDone={update} /> : null}
            </div>
          ) : null}
        </>
      }
    >
      {t.permissions.can_accept ? (
        <ReceivePanel transfer={t} lookups={data.lookups} onDone={update} />
      ) : (
        <LinesTable transfer={t} />
      )}

      {t.reconciliations.length > 0 || t.status === 'DISCREPANCY' ? (
        <ReconcilePanel
          transfer={t}
          lookups={data.lookups}
          onDone={update}
          onOpenTransfer={onOpenTransfer}
        />
      ) : null}
    </RecordHubLayout>
  );
}

function LinesTable({ transfer }: { transfer: TransferDetail }) {
  return (
    <ul className="custody-lines" aria-label="Transfer lines">
      {transfer.lines.map((l) => (
        <li key={l.lot_id} className="card custody-line">
          <div className="custody-line__head">
            <strong>{lineTitle(l)}</strong>
            {l.condition_label ? <Badge variant="info">{l.condition_label}</Badge> : null}
          </div>
          <p className="m-0 mt-1 text-sm tabular-nums text-ink-800">
            Sent {l.qty_sent === null ? '—' : String(l.qty_sent)}
            {l.qty_counted !== null ? ` · counted ${String(l.qty_counted)}` : ''}
            {l.qty_accepted ? ` · accepted ${String(l.qty_accepted)}` : ''}
            {l.qty_returned ? ` · returned ${String(l.qty_returned)}` : ''}
            {l.qty_adjusted ? ` · adjusted ${String(l.qty_adjusted)}` : ''}
          </p>
        </li>
      ))}
    </ul>
  );
}

/** Sahil's physical count (BR-21). Blind count ([IMP] setting) hides the quantity sent. */
function ReceivePanel({
  transfer,
  lookups,
  onDone,
}: {
  transfer: TransferDetail;
  lookups: CustodyLookups;
  onDone: (t: TransferDetail) => void;
}) {
  const blind = transfer.blind_count;
  const [counts, setCounts] = useState<Record<string, number>>(() =>
    Object.fromEntries(transfer.lines.map((l) => [l.lot_id, blind ? 0 : (l.qty_sent ?? 0)])),
  );
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<ApiError | null>(null);
  const [idemKey, setIdemKey] = useState(newIdempotencyKey);
  const mismatched = new Set(countMismatches(transfer.lines, counts));
  const accepted = lookups.acceptance_options.find((o) => o.code === 'ACCEPTED_VERIFIED');
  const discrepancy = lookups.acceptance_options.find((o) => o.code === 'DISCREPANCY');

  const submit = async (code: string) => {
    setBusy(code);
    setFailure(null);
    try {
      const next = await custodyApi.accept(
        transfer.id,
        {
          lines: transfer.lines.map((l) => ({
            lot_id: l.lot_id,
            qty_counted: counts[l.lot_id] ?? 0,
          })),
          acceptance_code: code,
          notes: notes.trim() || null,
        },
        idemKey,
      );
      onDone(next);
    } catch (err) {
      const apiErr = toApiError(err);
      setFailure(apiErr);
      if (apiErr.status >= 400 && apiErr.status < 500) setIdemKey(newIdempotencyKey());
    } finally {
      setBusy(null);
    }
  };

  return (
    <section aria-label="Count and accept">
      <h2 className="m-0 mb-2 text-body font-semibold text-ink-950">Physical count</h2>
      {blind ? (
        <p className="m-0 mb-3 text-sm text-foreground-muted">
          Blind count: enter what you counted; the sent quantity is shown afterwards.
        </p>
      ) : null}
      <ul className="custody-lines">
        {transfer.lines.map((l) => (
          <li
            key={l.lot_id}
            className={`card custody-line${mismatched.has(l.lot_id) ? ' custody-line--alert' : ''}`}
          >
            <div className="custody-line__head">
              <strong>{lineTitle(l)}</strong>
              {l.condition_label ? <Badge variant="info">{l.condition_label}</Badge> : null}
            </div>
            <QtyStepper
              id={`count-${l.lot_id}`}
              label={blind ? 'Counted' : `Counted (sent ${String(l.qty_sent ?? 0)})`}
              value={counts[l.lot_id] ?? 0}
              onChange={(v) => {
                setCounts((c) => ({ ...c, [l.lot_id]: v }));
              }}
            />
          </li>
        ))}
      </ul>
      <Field
        id="receive-notes"
        label={
          <>
            Discrepancy details {mismatched.size > 0 ? '(required)' : '(only if the count differs)'}
          </>
        }
        className="mb-3"
      >
        {(control) => (
          <Textarea
            {...control}
            rows={2}
            value={notes}
            onChange={(e) => {
              setNotes(e.target.value);
            }}
          />
        )}
      </Field>
      {failure ? <ErrorState error={failure} title="Count not recorded" className="mb-3" /> : null}
      <div className="sticky-submit grid gap-2">
        {accepted ? (
          <Button
            type="button"
            variant="primary"
            size="lg"
            isLoading={busy === accepted.code}
            leftIcon={<CheckCircle2 size={18} aria-hidden="true" />}
            disabled={busy !== null || (!blind && mismatched.size > 0)}
            onClick={() => {
              void submit(accepted.code);
            }}
          >
            {accepted.label}
          </Button>
        ) : null}
        {discrepancy ? (
          <Button
            type="button"
            variant="danger"
            size="lg"
            isLoading={busy === discrepancy.code}
            leftIcon={<AlertTriangle size={18} aria-hidden="true" />}
            disabled={busy !== null || !notes.trim() || (!blind && mismatched.size === 0)}
            onClick={() => {
              void submit(discrepancy.code);
            }}
          >
            {discrepancy.label}
          </Button>
        ) : null}
      </div>
    </section>
  );
}

/** BR-21: both parties sign the same resolution, or the RM overrides (audited). */
function ReconcilePanel({
  transfer,
  lookups,
  onDone,
  onOpenTransfer,
}: {
  transfer: TransferDetail;
  lookups: CustodyLookups;
  onDone: (t: TransferDetail) => void;
  onOpenTransfer: (id: string) => void;
}) {
  const open = transfer.reconciliations.find(
    (r) => r.status === 'PROPOSED' || r.status === 'AWAITING_RM_APPROVAL',
  );
  const [resolution, setResolution] = useState(open?.resolution_code ?? '');
  const [disposition, setDisposition] = useState(open?.difference_disposition ?? '');
  const [notes, setNotes] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ApiError | null>(null);
  const [idemKey, setIdemKey] = useState(newIdempotencyKey);
  const perms = transfer.permissions;
  const canAct =
    transfer.status === 'DISCREPANCY' && (perms.reconcile_side !== null || perms.can_override);
  const needsDisposition = resolution === 'ACCEPT_COUNTED_WITH_ADJUSTMENT';

  const run = async (action: () => Promise<TransferDetail>) => {
    setBusy(true);
    setFailure(null);
    try {
      onDone(await action());
      setNotes('');
      setReason('');
      setIdemKey(newIdempotencyKey());
    } catch (err) {
      const apiErr = toApiError(err);
      setFailure(apiErr);
      if (apiErr.status >= 400 && apiErr.status < 500) setIdemKey(newIdempotencyKey());
    } finally {
      setBusy(false);
    }
  };
  const body = (override: boolean) => ({
    resolution_code: resolution,
    notes: notes.trim(),
    ...(needsDisposition ? { difference_disposition: disposition || null } : {}),
    ...(override ? { override: true } : {}),
  });

  return (
    <section aria-label="Reconciliation">
      <h2 className="m-0 mb-2 text-body font-semibold text-ink-950">Reconciliation</h2>
      {transfer.reconciliations.length > 0 ? (
        <ul className="custody-lines">
          {transfer.reconciliations.map((r) => (
            <li
              key={r.id}
              className={`card custody-line${r.status === 'SUPERSEDED' ? ' custody-line--muted' : ''}`}
            >
              <div className="custody-line__head">
                <strong>{r.resolution_label}</strong>
                <Badge
                  variant={
                    r.status === 'APPLIED'
                      ? 'success'
                      : r.status === 'SUPERSEDED'
                        ? 'neutral'
                        : 'warning'
                  }
                >
                  {r.status === 'AWAITING_RM_APPROVAL'
                    ? 'Awaiting RM approval'
                    : r.status.toLowerCase()}
                </Badge>
                {r.is_rm_override ? <Badge variant="danger">RM override</Badge> : null}
              </div>
              <p className="m-0 mt-1 text-sm text-ink-800">{r.notes}</p>
              <p className="m-0 mt-1 text-sm text-foreground-muted">
                Sender: {r.initiator_signed_by_name ?? 'not signed'} · Receiver:{' '}
                {r.receiver_signed_by_name ?? 'not signed'}
                {r.rm_approved_by_name
                  ? ` · RM: ${r.rm_approved_by_name} (${r.rm_reason ?? ''})`
                  : ''}
              </p>
              {r.resend_transfer_id ? (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    onOpenTransfer(r.resend_transfer_id ?? '');
                  }}
                >
                  Open corrected transfer
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}

      {canAct ? (
        <Card aria-label="Resolve the discrepancy">
          <div className="grid gap-3 p-4 sm:p-5">
            <Field
              id="recon-resolution"
              label="Resolution"
              hint={lookups.resolution_options.find((o) => o.code === resolution)?.description}
            >
              {(control) => (
                <Select
                  {...control}
                  value={resolution}
                  options={lookups.resolution_options.map((o) => ({
                    value: o.code,
                    label: o.label,
                  }))}
                  onChange={(e) => {
                    setResolution(e.target.value);
                  }}
                />
              )}
            </Field>
            {needsDisposition ? (
              <Field id="recon-disposition" label="Pieces not counted">
                {(control) => (
                  <Select
                    {...control}
                    value={disposition}
                    options={lookups.disposition_options.map((o) => ({
                      value: o.code,
                      label: o.label,
                    }))}
                    onChange={(e) => {
                      setDisposition(e.target.value);
                    }}
                  />
                )}
              </Field>
            ) : null}
            <Field id="recon-notes" label="Notes">
              {(control) => (
                <Textarea
                  {...control}
                  rows={2}
                  value={notes}
                  onChange={(e) => {
                    setNotes(e.target.value);
                  }}
                />
              )}
            </Field>
            {failure ? <ErrorState error={failure} title="Reconciliation not recorded" /> : null}
            <div className="grid gap-2">
              {perms.reconcile_side ? (
                <Button
                  type="button"
                  variant="primary"
                  size="lg"
                  isLoading={busy}
                  leftIcon={<ShieldCheck size={18} aria-hidden="true" />}
                  disabled={!resolution || !notes.trim() || (needsDisposition && !disposition)}
                  onClick={() => {
                    void run(() => custodyApi.reconcile(transfer.id, body(false), idemKey));
                  }}
                >
                  Sign as {perms.reconcile_side === 'INITIATOR' ? 'sender' : 'receiver'}
                </Button>
              ) : null}
              {perms.can_override ? (
                <Button
                  type="button"
                  variant="danger"
                  isLoading={busy}
                  disabled={!resolution || !notes.trim() || (needsDisposition && !disposition)}
                  onClick={() => {
                    void run(() => custodyApi.reconcile(transfer.id, body(true), idemKey));
                  }}
                >
                  RM override (audited)
                </Button>
              ) : null}
            </div>
          </div>
        </Card>
      ) : null}

      {perms.can_approve_adjustment ? (
        <Card aria-label="Approve adjustment" className="mt-3">
          <div className="grid gap-3 p-4 sm:p-5">
            <Field id="recon-approve" label="Approve the stock adjustment — reason">
              {(control) => (
                <Textarea
                  {...control}
                  rows={2}
                  value={reason}
                  onChange={(e) => {
                    setReason(e.target.value);
                  }}
                />
              )}
            </Field>
            <Button
              type="button"
              variant="primary"
              isLoading={busy}
              disabled={!reason.trim()}
              onClick={() => {
                void run(() => custodyApi.approve(transfer.id, reason.trim(), idemKey));
              }}
            >
              Approve adjustment
            </Button>
          </div>
        </Card>
      ) : null}
    </section>
  );
}

function CancelButton({
  transfer,
  onDone,
}: {
  transfer: TransferDetail;
  onDone: (t: TransferDetail) => void;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ApiError | null>(null);
  const [idemKey, setIdemKey] = useState(newIdempotencyKey);
  const confirm = async () => {
    setBusy(true);
    setFailure(null);
    try {
      onDone(await custodyApi.cancel(transfer.id, reason.trim(), idemKey));
      setOpen(false);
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
      <Button
        type="button"
        variant="outline"
        leftIcon={<Undo2 size={16} aria-hidden="true" />}
        onClick={() => {
          setOpen(true);
        }}
      >
        Cancel transfer
      </Button>
      <Modal
        isOpen={open}
        onClose={() => {
          setOpen(false);
        }}
        title={`Cancel ${transfer.transfer_no}`}
        footer={
          <Button
            type="button"
            variant="danger"
            isLoading={busy}
            disabled={!reason.trim()}
            onClick={() => {
              void confirm();
            }}
          >
            Return goods to {transfer.from_location_name}
          </Button>
        }
      >
        <div className="grid gap-3">
          <Field id="cancel-reason" label="Reason">
            {(control) => (
              <Textarea
                {...control}
                rows={3}
                value={reason}
                onChange={(e) => {
                  setReason(e.target.value);
                }}
              />
            )}
          </Field>
          {failure ? <ErrorState error={failure} title="Not cancelled" /> : null}
        </div>
      </Modal>
    </>
  );
}
