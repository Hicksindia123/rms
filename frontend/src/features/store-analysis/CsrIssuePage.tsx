/**
 * DEC-88: a Complete Sales Return at the Intermediate Store. No categorisation, no department
 * routing, no analysis: after acknowledging its transfer slip the store reviews its pieces and
 * marks them "Issue To Store". Every piece moves to the Main Store and is credited in full
 * (Issue CN, BR-09); once every store has issued its pieces the goods slip goes to Accounts for
 * the credit note. The server enforces the same rules (store user, acknowledged, full qty).
 */
import React, { useRef, useState } from 'react';
import { CheckCircle2, ExternalLink, PackageCheck } from 'lucide-react';

import { Badge, Button, Callout, Card, ErrorState, Modal, Textarea, toast } from '@/components/ui';
import { PageHeader, WorkspaceLayout } from '@/components/erp';
import { newIdempotencyKey, toApiError, type ApiError } from '@/lib/api/client';
import { formatDateTime } from '@/features/goods-slips/format';
import { StatusChip } from '@/features/goods-slips/display';

import { storeAnalysisApi } from './api';
import type { StoreAnalysisGs, StoreAnalysisStore } from './types';

interface Props {
  data: StoreAnalysisGs;
  onBack: () => void;
  onOpenGs: (gsId: string) => void;
  onChanged: (next: StoreAnalysisGs) => void;
}

function storeText(s: StoreAnalysisStore): string {
  if (s.analysis_status === 'SUBMITTED') return 'issued to store';
  if (s.analysis_status === 'PENDING') return 'ready to issue';
  return 'awaiting acknowledgement';
}

const AFTER_ISSUE: Record<string, string> = {
  ACCOUNTS_PENDING:
    'Every store has issued its pieces. The goods slip is at Accounts for the credit note.',
  IN_PROCESS: 'Accounts has entered the credit note.',
};

export const CsrIssuePage: React.FC<Props> = ({ data, onBack, onOpenGs, onChanged }) => {
  const [confirmFor, setConfirmFor] = useState<StoreAnalysisStore | null>(null);
  const [remarks, setRemarks] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [done, setDone] = useState<string | null>(null);
  // G-16: one key per store command; a retry after a network error reuses it.
  const keys = useRef(new Map<string, string>());

  const issuable = new Set(data.csr_issuable_store_ids ?? []);
  const stores = data.stores.filter((s) => data.items.some((it) => it.store_id === s.store_id));

  const issue = (store: StoreAnalysisStore) => {
    setBusy(true);
    setError(null);
    const idem = keys.current.get(store.store_id) ?? newIdempotencyKey();
    keys.current.set(store.store_id, idem);
    storeAnalysisApi
      .issueCompleteSalesReturn(data.gs_id, store.store_id, remarks.trim() || null, idem)
      .then((next) => {
        keys.current.delete(store.store_id);
        setConfirmFor(null);
        setRemarks('');
        setDone(store.store_name);
        toast.success(`${store.store_name}: pieces issued to the store`);
        onChanged(next);
      })
      .catch((err: unknown) => {
        const apiError = toApiError(err);
        if (apiError.status >= 400 && apiError.status < 500) keys.current.delete(store.store_id);
        setError(apiError);
      })
      .finally(() => {
        setBusy(false);
      });
  };

  return (
    <WorkspaceLayout
      testId="csr-issue"
      header={
        <PageHeader
          back={{ label: 'Analysis', onClick: onBack }}
          icon={<PackageCheck size={20} />}
          title={
            <span className="flex flex-wrap items-center gap-2">
              Issue To Store <span className="font-mono text-brand-700">{data.gs_no}</span>
            </span>
          }
          subtitle={`${data.party_name ?? '—'}${data.station_name ? ` · ${data.station_name}` : ''}`}
          meta={
            <>
              <StatusChip status={data.status} />
              {stores.map((s) => (
                <Badge
                  key={s.store_id}
                  variant={s.analysis_status === 'SUBMITTED' ? 'success' : 'warning'}
                >
                  {s.store_code}: {storeText(s)}
                </Badge>
              ))}
            </>
          }
          actions={
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                onOpenGs(data.gs_id);
              }}
              leftIcon={<ExternalLink size={16} aria-hidden="true" />}
            >
              Open goods slip
            </Button>
          }
        />
      }
      notice={
        <div className="flex flex-col gap-3">
          <Callout tone="info" role="note" data-testid="csr-note">
            Complete Sales Return: every piece is treated as working and sellable. Check the pieces
            of your store, then issue them to the store. Every piece issued is credited to the
            party; Accounts enters the credit note once every store has issued its pieces.
          </Callout>
          {done ? (
            <Callout
              role="status"
              tone="success"
              icon={<CheckCircle2 size={18} aria-hidden="true" />}
              title={`${done}: issued to the store`}
            >
              {AFTER_ISSUE[data.status] ?? 'The goods slip waits for the other stores.'}
            </Callout>
          ) : null}
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        {stores.map((s) => {
          const items = data.items.filter((it) => it.store_id === s.store_id);
          const total = items.reduce((n, it) => n + it.received_qty, 0);
          const canIssue = issuable.has(s.store_id);
          return (
            <Card key={s.store_id} className="p-4" data-testid={`csr-store-${s.store_code}`}>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="m-0 text-base font-semibold text-ink-900">{s.store_name}</h2>
                <span className="text-sm tabular-nums text-foreground-muted">
                  {items.length} line(s) · <b>{total} pc</b>
                </span>
              </div>
              <ul className="m-0 mt-3 list-none divide-y divide-border rounded-control border border-border p-0 text-sm">
                {items.map((it) => (
                  <li
                    key={it.gs_item_id}
                    className="flex flex-wrap items-baseline justify-between gap-2 px-3 py-2"
                    data-testid={`csr-item-${String(it.line_no)}`}
                  >
                    <span className="min-w-0 break-words font-medium text-ink-900">
                      #{it.line_no} {it.product_code ? `${it.product_code} · ` : ''}
                      {it.product_name}
                    </span>
                    <span className="shrink-0 tabular-nums text-ink-700">
                      {it.received_qty} pc
                      {it.issued_to_store_qty ? (
                        <Badge variant="success" className="ml-2">
                          Issued {it.issued_to_store_qty}
                        </Badge>
                      ) : null}
                    </span>
                  </li>
                ))}
              </ul>
              {s.analysis_status === 'SUBMITTED' ? (
                <p className="m-0 mt-3 text-sm text-foreground-muted">
                  Issued to the store
                  {s.submitted_by_name ? ` by ${s.submitted_by_name}` : ''}
                  {s.submitted_at ? ` on ${formatDateTime(s.submitted_at)}` : ''}
                  {s.remarks ? ` · ${s.remarks}` : ''}
                </p>
              ) : s.analysis_status === 'NOT_READY' ? (
                <p className="m-0 mt-3 text-sm text-foreground-muted">
                  Waiting for {s.store_name} to acknowledge its transfer slip.
                </p>
              ) : null}
              {canIssue ? (
                <div className="mt-3">
                  <Button
                    type="button"
                    variant="primary"
                    className="min-h-[44px] w-full sm:w-auto"
                    data-testid="csr-issue-open"
                    onClick={() => {
                      setError(null);
                      setConfirmFor(s);
                    }}
                  >
                    Issue To Store ({total} pc)
                  </Button>
                </div>
              ) : null}
            </Card>
          );
        })}
      </div>
      {confirmFor ? (
        <Modal
          isOpen
          onClose={() => {
            if (!busy) setConfirmFor(null);
          }}
          title={`Issue To Store · ${confirmFor.store_name}`}
          footer={
            <>
              <Button
                type="button"
                variant="secondary"
                className="min-h-[44px]"
                disabled={busy}
                onClick={() => {
                  setConfirmFor(null);
                }}
              >
                Back
              </Button>
              <Button
                type="button"
                variant="primary"
                className="min-h-[44px]"
                isLoading={busy}
                data-testid="csr-issue-confirm"
                onClick={() => {
                  issue(confirmFor);
                }}
              >
                Issue To Store
              </Button>
            </>
          }
        >
          <div className="space-y-3">
            <p className="m-0 text-sm text-ink-700">
              Every piece of {confirmFor.store_name} on {data.gs_no} moves into the store stock and
              is credited to the party. This cannot be undone.
            </p>
            <label htmlFor="csr-remarks" className="block text-sm font-medium text-ink-900">
              Remarks (optional)
            </label>
            <Textarea
              id="csr-remarks"
              value={remarks}
              maxLength={500}
              onChange={(e) => {
                setRemarks(e.target.value);
              }}
            />
            {error ? (
              <ErrorState
                error={error}
                onRetry={() => {
                  issue(confirmFor);
                }}
              />
            ) : null}
          </div>
        </Modal>
      ) : null}
    </WorkspaceLayout>
  );
};
