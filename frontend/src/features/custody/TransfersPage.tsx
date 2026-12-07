import { useCallback, useState } from 'react';

import { ArrowLeftRight } from 'lucide-react';

import { DataView, PageHeader, RegisterLayout } from '@/components/erp';
import { Checkbox, Field, Select, Tabs, type TabItem } from '@/components/ui';
import { useAuth } from '@/features/auth/useAuth';
import { formatDateTime, humanize } from '@/features/goods-slips/format';
import { useApiQuery } from '@/hooks/useApiQuery';
import { custodyApi } from './api';
import { TransferStatusBadge } from './display';
import { IntermediateStorePanel } from './IntermediateStorePanel';
import type { TransferPage, TransferSummary } from './types';

const STATUSES = ['INITIATED', 'DISCREPANCY', 'ACCEPTED', 'RECONCILED', 'CANCELLED'] as const;

interface Props {
  /** P4-01: status filter from the URL (dashboard click-through), e.g. INITIATED. */
  initialStatus?: string;
  tab: 'transfers' | 'store';
  onTab: (tab: 'transfers' | 'store') => void;
  onOpen: (id: string) => void;
  onOpenGs: (id: string) => void;
}

/** Custody transfers (all engine moves) and the Intermediate Store stock (BR-22). */
export function TransfersPage({ initialStatus = '', tab, onTab, onOpen, onOpenGs }: Props) {
  const { can } = useAuth();
  const tabs: TabItem[] = [
    { id: 'transfers', label: 'Transfers' },
    ...(can('custody', 'view') ? [{ id: 'store', label: 'Intermediate Store' }] : []),
  ];
  return (
    <RegisterLayout
      header={
        <PageHeader
          title="Custody"
          icon={<ArrowLeftRight size={20} />}
          subtitle="Two-phase transfers: initiate → in transit → count and accept."
        />
      }
    >
      <Tabs
        label="Custody"
        items={tabs}
        value={tab}
        onChange={(id) => {
          onTab(id === 'store' ? 'store' : 'transfers');
        }}
      >
        <div className="pt-4">
          {tab === 'store' ? (
            <IntermediateStorePanel onOpenGs={onOpenGs} />
          ) : (
            <TransferList onOpen={onOpen} initialStatus={initialStatus} />
          )}
        </div>
      </Tabs>
    </RegisterLayout>
  );
}

function TransferList({
  onOpen,
  initialStatus,
}: {
  onOpen: (id: string) => void;
  initialStatus: string;
}) {
  const [status, setStatus] = useState(initialStatus);
  const [mine, setMine] = useState(false);
  const [page, setPage] = useState(1);
  const fetcher = useCallback(
    () =>
      custodyApi.list({
        ...(status ? { status } : {}),
        mine_to_accept: mine,
        page,
      }),
    [status, mine, page],
  );
  const { data, error, loading, reload } = useApiQuery<TransferPage>(fetcher);

  return (
    <>
      <div className="mb-4 flex flex-wrap items-end gap-4">
        <Field id="transfer-status" label="Status" className="min-w-[200px] flex-[0_1_260px]">
          {(control) => (
            <Select
              {...control}
              value={status}
              placeholder="All statuses"
              options={STATUSES.map((s) => ({ value: s, label: humanize(s) }))}
              onChange={(e) => {
                setStatus(e.target.value);
                setPage(1);
              }}
            />
          )}
        </Field>
        <Checkbox
          id="transfer-mine"
          label="Waiting for my count"
          className="touch-label"
          checked={mine}
          onChange={(e) => {
            setMine(e.target.checked);
            setPage(1);
          }}
        />
      </div>
      <DataView<TransferSummary>
        rows={data?.items ?? null}
        rowKey={(r) => r.id}
        loading={loading}
        error={error}
        onRetry={reload}
        emptyTitle={mine ? 'Nothing waiting for your count' : 'No transfers'}
        onRowClick={(r) => {
          onOpen(r.id);
        }}
        rowLabel={(r) => `Open ${r.transfer_no}`}
        page={page}
        pageSize={data?.page_size ?? 25}
        {...(data ? { total: data.total } : {})}
        onPageChange={setPage}
        columns={[
          { key: 'no', header: 'Transfer', render: (r) => r.transfer_no },
          { key: 'gs', header: 'GS', render: (r) => r.gs_no ?? '—' },
          {
            key: 'route',
            header: 'From → To',
            render: (r) => `${r.from_location_name} → ${r.to_location_name}`,
          },
          {
            key: 'qty',
            header: 'Pcs',
            align: 'right',
            render: (r) => (r.total_qty === null ? '—' : String(r.total_qty)),
          },
          {
            key: 'status',
            header: 'Status',
            render: (r) => <TransferStatusBadge status={r.status} inTransit={r.stock_moved} />,
          },
          {
            key: 'at',
            header: 'Initiated',
            render: (r) => `${r.initiated_by_name ?? ''} · ${formatDateTime(r.initiated_at)}`,
          },
        ]}
        renderCard={(r) => (
          <div className="grid gap-1">
            <div className="flex flex-wrap justify-between gap-2">
              <strong className="break-all font-mono text-ink-950">{r.transfer_no}</strong>
              <TransferStatusBadge status={r.status} inTransit={r.stock_moved} />
            </div>
            <span>
              {r.from_location_name} → {r.to_location_name}
            </span>
            <span className="text-sm text-foreground-muted">
              {r.gs_no ? `GS ${r.gs_no} · ` : ''}
              {r.total_qty === null ? '' : `${String(r.total_qty)} pcs · `}
              {formatDateTime(r.initiated_at)}
            </span>
          </div>
        )}
      />
    </>
  );
}
