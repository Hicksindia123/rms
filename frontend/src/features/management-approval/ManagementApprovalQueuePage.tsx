/**
 * Phase P10 (DEC-70): "Management Approval". Goods slips a store sent for approval (reason shown)
 * come first; below them every goods slip between the analysis and Accounts. A search finds any of
 * them by GS no., party or station. A row opens the goods slip for review / changes / approval.
 */
import React, { useEffect, useState } from 'react';
import { RefreshCw, Search, Stamp } from 'lucide-react';

import { Badge, Button, EmptyState, ErrorState, Input, LoadingState } from '@/components/ui';
import { PageHeader, QueueLayout, QueueList, QueueRowCard, SectionHeading } from '@/components/erp';
import { toApiError, type ApiError } from '@/lib/api/client';
import { formatDateTime } from '@/features/goods-slips/format';
import { StatusChip } from '@/features/goods-slips/display';

import { managementApprovalApi } from './api';
import type { ApprovalState, QueueRow } from './types';

interface Props {
  onOpenGs: (gsId: string) => void;
}

const STATE_BADGE: Record<ApprovalState, { text: string; variant: 'success' | 'warning' } | null> =
  {
    NONE: null,
    VALID: { text: 'Approved', variant: 'success' },
    CHANGED: { text: 'Changed after approval', variant: 'warning' },
  };

const Row: React.FC<{ r: QueueRow; onOpen: () => void }> = ({ r, onOpen }) => {
  const badge = STATE_BADGE[r.approval_state];
  const since = !r.request_id && r.since ? <span>Since {formatDateTime(r.since)}</span> : null;
  const waiting =
    r.waiting_store_codes.length > 0 ? (
      <span>Waiting for the analysis of {r.waiting_store_codes.join(', ')}</span>
    ) : null;
  return (
    <QueueRowCard
      onOpen={onOpen}
      docNo={r.gs_no}
      badges={
        <>
          <StatusChip status={r.status} />
          {badge ? <Badge variant={badge.variant}>{badge.text}</Badge> : null}
          {r.has_issue_cn ? <Badge variant="info">Issue CN</Badge> : null}
          {(r.cn_request_qty ?? 0) > 0 ? (
            <Badge variant="warning">Issue CN Request · {r.cn_request_qty} pcs</Badge>
          ) : null}
          {(r.requested_qty ?? 0) > 0 ? (
            <Badge variant="purple">Sent by store · {r.requested_qty} pcs</Badge>
          ) : null}
        </>
      }
      title={
        <span className="break-words">
          {r.party_name ?? '—'}
          {r.station_name ? ` · ${r.station_name}` : ''}
        </span>
      }
      meta={
        since || waiting ? (
          <span className="flex flex-col gap-1">
            {since}
            {waiting}
          </span>
        ) : undefined
      }
    />
  );
};

export const ManagementApprovalQueuePage: React.FC<Props> = ({ onOpenGs }) => {
  const [rows, setRows] = useState<QueueRow[] | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(true);
  const [term, setTerm] = useState('');
  const [query, setQuery] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  // State changes only in the request callbacks (the triggers set `loading`).
  useEffect(() => {
    let active = true;
    managementApprovalApi
      .getQueue(query)
      .then((data) => {
        if (active) {
          setRows(data);
          setError(null);
        }
      })
      .catch((err: unknown) => {
        if (active) setError(toApiError(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [query, reloadKey]);

  const load = () => {
    setLoading(true);
    setReloadKey((k) => k + 1);
  };

  const requested = rows?.filter((r) => r.request_id) ?? [];
  const others = rows?.filter((r) => !r.request_id) ?? [];

  return (
    <QueueLayout
      testId="management-approval-queue"
      header={
        <PageHeader
          title="Management Approval"
          icon={<Stamp size={20} />}
          subtitle="Goods slips sent by a store for approval, and every goods slip between the analysis and Accounts. Review, change any decision (incl. Issue CN) and approve."
          actions={
            <Button
              type="button"
              variant="outline"
              onClick={load}
              leftIcon={<RefreshCw size={16} aria-hidden="true" />}
            >
              Refresh
            </Button>
          }
        />
      }
      toolbar={
        <form
          role="search"
          className="flex w-full gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setLoading(true);
            setQuery(term);
          }}
        >
          <div className="min-w-0 flex-1">
            <Input
              aria-label="Search goods slips"
              placeholder="GS no., party or station"
              value={term}
              maxLength={100}
              onChange={(e) => {
                setTerm(e.target.value);
              }}
            />
          </div>
          <Button
            type="submit"
            variant="outline"
            className="shrink-0"
            leftIcon={<Search size={16} aria-hidden="true" />}
          >
            Search
          </Button>
        </form>
      }
    >
      {loading ? (
        <LoadingState label="Loading goods slips…" />
      ) : error ? (
        <ErrorState error={error} onRetry={load} title="Could not load the approval queue" />
      ) : !rows || rows.length === 0 ? (
        <EmptyState
          title={query ? 'No goods slip found' : 'Nothing waits for Management'}
          hint={
            query
              ? 'Only goods slips between the analysis and Accounts are listed.'
              : 'Goods slips appear here when a store sends one for approval or every store has submitted its analysis.'
          }
        />
      ) : (
        <>
          {requested.length > 0 ? (
            <section className="space-y-2">
              <SectionHeading title={`Sent for approval (${String(requested.length)})`} />
              <QueueList label="Sent for approval">
                {requested.map((r) => (
                  <Row
                    key={r.gs_id}
                    r={r}
                    onOpen={() => {
                      onOpenGs(r.gs_id);
                    }}
                  />
                ))}
              </QueueList>
            </section>
          ) : null}
          {others.length > 0 ? (
            <section className="space-y-2">
              <SectionHeading title={`Analysed, before Accounts (${String(others.length)})`} />
              <QueueList label="Analysed goods slips">
                {others.map((r) => (
                  <Row
                    key={r.gs_id}
                    r={r}
                    onOpen={() => {
                      onOpenGs(r.gs_id);
                    }}
                  />
                ))}
              </QueueList>
            </section>
          ) : null}
        </>
      )}
    </QueueLayout>
  );
};
