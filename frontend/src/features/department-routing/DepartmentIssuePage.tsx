/**
 * DEC-55 (gap plan G2, Q5): the Intermediate Store Manager issues the pieces the Replacement
 * Manager planned, one department at a time. Issuing moves stock from the Intermediate Store to
 * the department's own location (rms_move_stock, idempotent) and creates the Department Issue Note
 * (DIN) to print. Departments have no login.
 */
import React, { useEffect, useRef, useState } from 'react';
import { PackageCheck, RefreshCw, Printer, Inbox, Eye } from 'lucide-react';
import {
  Badge,
  Button,
  Callout,
  Card,
  EmptyState,
  ErrorState,
  LoadingState,
} from '@/components/ui';
import { PageHeader, QueueLayout } from '@/components/erp';
import type { IssueQueueGroup } from './types';
import { departmentRoutingApi, routingErrorMessage } from './api';
import { newIdempotencyKey } from '@/lib/api/client';

interface DepartmentIssuePageProps {
  canIssue: boolean;
  onOpenGs: (gsId: string) => void;
  onOpenPrint: (routingId: string) => void;
}

const groupKey = (g: IssueQueueGroup) => `${g.gs_id}|${g.department_field_id}`;

const IssueGroupCard: React.FC<{
  group: IssueQueueGroup;
  canIssue: boolean;
  onOpenGs: (gsId: string) => void;
  onIssued: (routingId: string) => void;
}> = ({ group, canIssue, onOpenGs, onIssued }) => {
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(group.lines.map((l) => l.id)),
  );
  const [remarks, setRemarks] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // G-16: one key per selection; a retry of the same selection reuses it (stock moves once).
  const keyRef = useRef<{ sel: string; key: string } | null>(null);

  const selectedQty = group.lines.filter((l) => selected.has(l.id)).reduce((a, l) => a + l.qty, 0);

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const issue = () => {
    const ids = group.lines.filter((l) => selected.has(l.id)).map((l) => l.id);
    if (ids.length === 0) return;
    const sel = ids.join(',');
    if (keyRef.current?.sel !== sel) keyRef.current = { sel, key: newIdempotencyKey() };
    setBusy(true);
    setError(null);
    departmentRoutingApi
      .issueToDepartment(
        {
          gs_id: group.gs_id,
          department_field_id: group.department_field_id,
          plan_line_ids: ids,
          remarks: remarks.trim() || undefined,
        },
        keyRef.current.key,
      )
      .then((routing) => {
        onIssued(routing.id);
      })
      .catch((err: unknown) => {
        setError(routingErrorMessage(err));
      })
      .finally(() => {
        setBusy(false);
      });
  };

  return (
    <Card as="div" className="space-y-3 p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="break-all font-mono text-sm font-semibold text-ink-950">
              {group.gs_no}
            </span>
            <Badge variant="info">→ {group.department_label}</Badge>
          </div>
          <div className="mt-1 text-sm text-foreground-muted break-words">
            Party: {group.party_name || '—'} • planned{' '}
            {new Date(group.planned_since).toLocaleString()} • {group.total_qty} pcs
          </div>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          leftIcon={<Eye className="h-4 w-4" aria-hidden="true" />}
          onClick={() => {
            onOpenGs(group.gs_id);
          }}
        >
          GS Details
        </Button>
      </div>

      {error && (
        <Callout tone="danger" role="alert">
          <span className="break-words">{error}</span>
        </Callout>
      )}

      <ul className="m-0 list-none divide-y divide-border rounded-control border border-border p-0">
        {group.lines.map((l) => (
          <li key={l.id}>
            <label className="flex min-h-[44px] cursor-pointer items-center gap-3 px-3 py-2 text-sm">
              <input
                type="checkbox"
                className="h-5 w-5 shrink-0 accent-brand-600"
                checked={selected.has(l.id)}
                disabled={!canIssue || busy}
                onChange={() => {
                  toggle(l.id);
                }}
              />
              <span className="min-w-0 flex-1">
                <span className="font-semibold text-ink-900">
                  #{l.line_no} {l.item_name}
                </span>
                <span className="block text-foreground-muted">
                  {l.source_bucket_label ?? 'All pieces'}
                  {l.notes ? ` • ${l.notes}` : ''}
                </span>
              </span>
              <span className="shrink-0 font-bold tabular-nums text-ink-900">{l.qty} pcs</span>
            </label>
          </li>
        ))}
      </ul>

      {canIssue ? (
        <div className="flex flex-col sm:flex-row gap-2">
          <label className="sr-only" htmlFor={`issue-remarks-${groupKey(group)}`}>
            Remarks for the department
          </label>
          <input
            id={`issue-remarks-${groupKey(group)}`}
            type="text"
            value={remarks}
            onChange={(e) => {
              setRemarks(e.target.value);
            }}
            placeholder="Remarks for the department (optional)"
            className="min-h-[44px] min-w-0 flex-1 rounded-input border border-border-strong bg-surface px-3 text-sm text-ink-900 focus:border-brand-500 focus:shadow-focus focus:outline-none"
          />
          <Button
            type="button"
            variant="primary"
            disabled={busy || selectedQty === 0}
            onClick={issue}
            leftIcon={<Printer className="h-4 w-4" aria-hidden="true" />}
          >
            {busy ? 'Issuing…' : `Issue ${String(selectedQty)} pcs & print DIN`}
          </Button>
        </div>
      ) : null}
    </Card>
  );
};

export const DepartmentIssuePage: React.FC<DepartmentIssuePageProps> = ({
  canIssue,
  onOpenGs,
  onOpenPrint,
}) => {
  const [groups, setGroups] = useState<IssueQueueGroup[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let active = true;
    departmentRoutingApi
      .getIssueQueue()
      .then((data) => {
        if (!active) return;
        setGroups(data);
        setError(null);
      })
      .catch((err: unknown) => {
        if (active) setError(routingErrorMessage(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [reloadKey]);

  const reload = () => {
    setLoading(true);
    setReloadKey((k) => k + 1);
  };

  return (
    <QueueLayout
      header={
        <PageHeader
          title="Department Issue"
          icon={<PackageCheck size={20} />}
          subtitle="Issue the pieces the Replacement Manager planned to each department and print the Department Issue Note (DIN)."
          actions={
            <Button
              type="button"
              variant="outline"
              onClick={reload}
              disabled={loading}
              leftIcon={
                <RefreshCw
                  size={16}
                  aria-hidden="true"
                  className={loading ? 'animate-spin motion-reduce:animate-none' : ''}
                />
              }
            >
              Refresh
            </Button>
          }
        />
      }
    >
      {loading ? (
        <LoadingState label="Loading planned issues…" />
      ) : error ? (
        <ErrorState
          error={{ message: error }}
          onRetry={reload}
          title="Could not load the planned issues"
        />
      ) : groups.length === 0 ? (
        <EmptyState
          icon={<Inbox className="h-6 w-6" aria-hidden="true" />}
          title="Nothing to issue"
          hint="When the Replacement Manager plans department routing, the pieces to issue appear here."
        />
      ) : (
        <div className="space-y-3">
          {groups.map((g) => (
            <IssueGroupCard
              key={groupKey(g)}
              group={g}
              canIssue={canIssue}
              onOpenGs={onOpenGs}
              onIssued={onOpenPrint}
            />
          ))}
        </div>
      )}
    </QueueLayout>
  );
};
