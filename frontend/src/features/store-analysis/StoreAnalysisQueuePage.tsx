/**
 * Phase P9 (DEC-69): "Analysis" for the Intermediate Store users. One row per goods slip
 * (party-wise) with the analysis state of each store the user sees; a store user sees only its own
 * stores. "To analyse" lists the goods slips its store may submit now; "All" every goods slip in
 * the analysis stage. A row opens the analysis of the goods slip.
 */
import React, { useEffect, useState } from 'react';
import { ClipboardCheck, RefreshCw } from 'lucide-react';

import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  LoadingState,
  SegmentedControl,
} from '@/components/ui';
import { PageHeader, QueueLayout, QueueList, QueueRowCard } from '@/components/erp';
import { toApiError, type ApiError } from '@/lib/api/client';
import { formatDateTime } from '@/features/goods-slips/format';
import { StatusChip } from '@/features/goods-slips/display';

import { storeAnalysisApi } from './api';
import { StoreAnalysisChip } from './display';
import type { StoreAnalysisQueueRow } from './types';

interface Props {
  onOpenGs: (gsId: string) => void;
}

type Tab = 'pending' | 'all';

export const StoreAnalysisQueuePage: React.FC<Props> = ({ onOpenGs }) => {
  const [tab, setTab] = useState<Tab>('pending');
  const [rows, setRows] = useState<StoreAnalysisQueueRow[] | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);

  // State changes only in the request callbacks (the triggers set `loading`).
  useEffect(() => {
    let active = true;
    storeAnalysisApi
      .getQueue(tab === 'pending')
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

  return (
    <QueueLayout
      testId="store-analysis-queue"
      header={
        <PageHeader
          title="Analysis"
          icon={<ClipboardCheck size={20} />}
          subtitle="Goods of your Intermediate Store that are back from the departments (or had no work). Decide per item and condition, then submit your store's part."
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
        <>
          <SegmentedControl
            label="Which goods slips"
            value={tab}
            onChange={(v) => {
              if (v !== tab) {
                setLoading(true);
                setTab(v as Tab);
              }
            }}
            options={[
              { value: 'pending', label: 'To analyse' },
              { value: 'all', label: 'All in analysis' },
            ]}
          />
          {!loading && !error && rows ? (
            <span className="text-sm text-foreground-muted sm:ml-auto">
              {rows.length} goods slip{rows.length === 1 ? '' : 's'}
            </span>
          ) : null}
        </>
      }
    >
      {loading ? (
        <LoadingState label="Loading goods slips…" />
      ) : error ? (
        <ErrorState error={error} onRetry={load} title="Could not load the analysis queue" />
      ) : !rows || rows.length === 0 ? (
        <EmptyState
          title={tab === 'pending' ? 'Nothing to analyse' : 'No goods slips in analysis'}
          {...(tab === 'pending'
            ? {
                hint: 'Goods slips appear here once everything your store routed is back from the departments.',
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
              badges={
                <>
                  <StatusChip status={r.status} />
                  {r.approval_requested ? (
                    <Badge variant="warning">Sent for Management approval</Badge>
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
                <span className="flex flex-col gap-1.5">
                  {r.since ? <span>Since {formatDateTime(r.since)}</span> : null}
                  <span className="flex flex-wrap gap-1.5">
                    {r.stores.map((s) => (
                      <StoreAnalysisChip key={s.store_id} s={s} />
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
