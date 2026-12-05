/**
 * Phase P7 (DEC-67; Q29): "Department Routing" for the Intermediate Store users. One row per goods
 * slip (party-wise) with the progress of each store the user sees; a store user sees only its own
 * stores. "To route" lists the goods slips with goods still to route; "All" every goods slip on
 * the stores. A row opens the routing view of the goods slip.
 */
import React, { useEffect, useState } from 'react';
import { Building2, RefreshCw } from 'lucide-react';

import { Button, EmptyState, ErrorState, LoadingState } from '@/components/ui';
import { PageHeader, QueueLayout, QueueList, QueueRowCard } from '@/components/erp';
import { toApiError, type ApiError } from '@/lib/api/client';
import { formatDateTime } from '@/features/goods-slips/format';
import { StatusChip } from '@/features/goods-slips/display';

import { departmentRoutingApi } from './api';
import { StoreProgressChip } from './storeRoutingDisplay';
import type { StoreRoutingQueueRow } from './types';

interface Props {
  onOpenGs: (gsId: string) => void;
}

type Tab = 'pending' | 'all';

export const StoreRoutingQueuePage: React.FC<Props> = ({ onOpenGs }) => {
  const [tab, setTab] = useState<Tab>('pending');
  const [rows, setRows] = useState<StoreRoutingQueueRow[] | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(true);

  const [reloadKey, setReloadKey] = useState(0);

  // State changes only in the request callbacks (the triggers set `loading`).
  useEffect(() => {
    let active = true;
    departmentRoutingApi
      .getStoreQueue(tab === 'pending')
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
  }, [tab, reloadKey]);

  const load = () => {
    setLoading(true);
    setReloadKey((k) => k + 1);
  };

  // Kept as aria-pressed buttons (not the kit SegmentedControl / role=radio): tests click them
  // as buttons by name.
  const tabButton = (value: Tab, label: string) => (
    <Button
      type="button"
      variant={tab === value ? 'primary' : 'outline'}
      aria-pressed={tab === value}
      onClick={() => {
        if (value !== tab) {
          setLoading(true);
          setTab(value);
        }
      }}
      className="flex-1 sm:flex-none"
    >
      {label}
    </Button>
  );

  return (
    <QueueLayout
      testId="store-routing-queue"
      header={
        <PageHeader
          title="Department Routing"
          icon={<Building2 size={20} />}
          subtitle="Goods slips acknowledged by your Intermediate Store. Route each condition to a department; saving issues the goods (DIN)."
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
        <div className="flex w-full gap-2 sm:w-auto" role="group" aria-label="Which goods slips">
          {tabButton('pending', 'To route')}
          {tabButton('all', 'All on stores')}
        </div>
      }
    >
      {loading ? (
        <LoadingState label="Loading goods slips…" />
      ) : error ? (
        <ErrorState error={error} onRetry={load} title="Could not load the routing queue" />
      ) : !rows || rows.length === 0 ? (
        <EmptyState
          title={tab === 'pending' ? 'Nothing to route' : 'No goods slips on your stores'}
          {...(tab === 'pending'
            ? {
                hint: 'Goods slips appear here once your store has acknowledged their transfer slip.',
              }
            : {})}
        />
      ) : (
        <QueueList label="Goods slips">
          {rows.map((r) => (
            <QueueRowCard
              key={r.gs_id}
              onOpen={() => {
                onOpenGs(r.gs_id);
              }}
              docNo={r.gs_no}
              badges={<StatusChip status={r.status} />}
              title={
                <span className="break-words">
                  {r.party_name ?? '—'}
                  {r.station_name ? ` · ${r.station_name}` : ''}
                </span>
              }
              meta={
                <span className="flex flex-col gap-1.5">
                  {r.since ? <span>Acknowledged {formatDateTime(r.since)}</span> : null}
                  <span className="flex flex-wrap gap-1.5">
                    {r.stores.map((p) => (
                      <StoreProgressChip key={p.store_id} p={p} />
                    ))}
                  </span>
                </span>
              }
            />
          ))}
        </QueueList>
      )}
    </QueueLayout>
  );
};
