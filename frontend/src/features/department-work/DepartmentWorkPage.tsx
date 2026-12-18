/**
 * DEC-92 (user spec 2026-12-18): "Department Work" for the Technician / Production users. Goods an
 * Intermediate Store issued to the user's department, per Department Issue Note: acknowledge the
 * goods, do the work, then report what came out in return heads + qty (a line may come back in
 * fewer or more heads than it was sent; what is not reported stays at the department). The store
 * then confirms the report as its receipt. Loading / empty / error (retry + request id) / success
 * states; 360 px friendly.
 */
import React, { useCallback, useRef, useState } from 'react';
import { ClipboardCheck, PackageCheck, RefreshCw, Wrench } from 'lucide-react';

import {
  Badge,
  Button,
  Callout,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  LoadingState,
} from '@/components/ui';
import { PageHeader } from '@/components/erp';
import { useApiQuery } from '@/hooks/useApiQuery';
import { newIdempotencyKey, toApiError, type ApiError } from '@/lib/api/client';
import { formatDateTime } from '@/features/goods-slips/format';
import { departmentRoutingApi } from '@/features/department-routing/api';
import { DepartmentReceiveModal } from '@/features/department-routing/DepartmentReceiveModal';
import type { DepartmentWorkItem } from '@/features/department-routing/types';

export function DepartmentWorkPage(): React.ReactElement {
  const fetcher = useCallback(() => departmentRoutingApi.departmentWork(), []);
  const query = useApiQuery<DepartmentWorkItem[]>(fetcher);
  const [acking, setAcking] = useState<DepartmentWorkItem | null>(null);
  const [ackBusy, setAckBusy] = useState(false);
  const [ackError, setAckError] = useState<ApiError | null>(null);
  const [reporting, setReporting] = useState<DepartmentWorkItem | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const ackKey = useRef<string>(newIdempotencyKey());

  const acknowledge = async () => {
    if (!acking) return;
    setAckBusy(true);
    setAckError(null);
    try {
      await departmentRoutingApi.acknowledgeWork(acking.routing.id, ackKey.current);
      ackKey.current = newIdempotencyKey();
      setDone(`${acking.routing.routing_no} acknowledged. Report the work when it is done.`);
      setAcking(null);
      query.reload();
    } catch (err) {
      setAckError(toApiError(err));
    } finally {
      setAckBusy(false);
    }
  };

  const header = (
    <PageHeader
      title="Department Work"
      icon={<Wrench size={20} aria-hidden="true" />}
      subtitle="Goods issued to your department: acknowledge them, then report what came out of the work."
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
      <div className="mx-auto flex max-w-4xl flex-col gap-4">
        {header}
        <ErrorState
          title="Department work could not be loaded"
          error={query.error}
          onRetry={query.reload}
        />
      </div>
    );
  }
  if (query.loading || !query.data) return <LoadingState label="Loading department work…" />;
  const items = query.data;

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-4 pb-24" data-testid="department-work">
      {header}
      {done ? (
        <Callout tone="success" role="status" data-testid="department-work-done">
          {done}
        </Callout>
      ) : null}
      {items.length === 0 ? (
        <EmptyState
          title="Nothing waiting for your department"
          hint="Goods appear here when an Intermediate Store issues them to your department."
        />
      ) : (
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {items.map((w) => (
            <li key={w.routing.id} data-testid="department-work-item">
              <Card as="div" className="space-y-3 p-3 sm:p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-sm font-bold text-ink-900">
                    {w.routing.routing_no}
                  </span>
                  <Badge variant="info">{w.routing.department_label}</Badge>
                  {w.open_report ? (
                    <Badge variant="success">Report sent · waiting for the store</Badge>
                  ) : w.dept_acknowledged_at ? (
                    <Badge variant="neutral">In work</Badge>
                  ) : (
                    <Badge variant="warning">To acknowledge</Badge>
                  )}
                </div>
                <p className="m-0 break-words text-sm text-ink-700">
                  {w.gs_no}
                  {w.party_name ? ` · ${w.party_name}` : ''}
                  {w.store_name ? ` · from ${w.store_name}` : ''}
                </p>
                <ul className="m-0 list-none space-y-1 p-0 text-xs text-ink-700">
                  {w.routing.lines.map((l) => (
                    <li key={l.id} className="break-words">
                      #{l.line_no} {l.item_name}
                      {l.source_bucket_label ? ` · ${l.source_bucket_label}` : ''}
                      {l.sub_reason_label ? (
                        <b className="text-ink-900"> · {l.sub_reason_label}</b>
                      ) : null}{' '}
                      · sent {l.qty_sent} · back {l.qty_received} ·{' '}
                      <span className="font-semibold">outstanding {l.qty_pending}</span>
                    </li>
                  ))}
                </ul>
                {w.dept_acknowledged_at ? (
                  <p className="m-0 text-xs text-foreground-muted">
                    Acknowledged {formatDateTime(w.dept_acknowledged_at)}
                    {w.dept_acknowledged_by_name ? ` by ${w.dept_acknowledged_by_name}` : ''}
                  </p>
                ) : null}
                {w.open_report ? (
                  <p className="m-0 break-words text-xs text-ink-700">
                    Reported:{' '}
                    {w.open_report.lines
                      .map((l) => `${l.item_name} – ${l.outcome_label} ${String(l.quantity)}`)
                      .join(' · ')}
                  </p>
                ) : null}
                <div className="flex flex-wrap gap-2">
                  {w.can_acknowledge ? (
                    <Button
                      type="button"
                      leftIcon={<PackageCheck size={16} aria-hidden="true" />}
                      onClick={() => {
                        setAckError(null);
                        setAcking(w);
                      }}
                    >
                      Acknowledge goods
                    </Button>
                  ) : null}
                  {w.can_report ? (
                    <Button
                      type="button"
                      leftIcon={<ClipboardCheck size={16} aria-hidden="true" />}
                      onClick={() => {
                        setReporting(w);
                      }}
                    >
                      Report completion
                    </Button>
                  ) : null}
                </div>
              </Card>
            </li>
          ))}
        </ul>
      )}

      <ConfirmDialog
        isOpen={acking !== null}
        onClose={() => {
          setAcking(null);
        }}
        onConfirm={acknowledge}
        isLoading={ackBusy}
        title={`Acknowledge ${acking?.routing.routing_no ?? ''}?`}
        confirmLabel="Acknowledge"
        description={
          acking ? (
            <span>
              You received {acking.routing.lines.reduce((s, l) => s + l.qty_pending, 0)} pc(s) from{' '}
              {acking.store_name ?? 'the store'} for {acking.routing.department_label}.
            </span>
          ) : undefined
        }
      >
        {ackError ? <ErrorState error={ackError} title="Not acknowledged" /> : null}
      </ConfirmDialog>

      {reporting ? (
        <DepartmentReceiveModal
          routing={reporting.routing}
          title="Report completion"
          submitLabel="Send report"
          submit={(payload, key) =>
            departmentRoutingApi.reportWork(
              reporting.routing.id,
              { lines: payload.lines, ...(payload.remarks ? { remarks: payload.remarks } : {}) },
              key,
            )
          }
          onClose={() => {
            setReporting(null);
          }}
          onSuccess={() => {
            setDone(
              `${reporting.routing.routing_no}: report sent. The store confirms it as its receipt.`,
            );
            setReporting(null);
            query.reload();
          }}
        />
      ) : null}
    </div>
  );
}
