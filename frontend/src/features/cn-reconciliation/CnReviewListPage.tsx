import { useCallback, useState } from 'react';
import { FileText, RefreshCw } from 'lucide-react';

import { DataView, FilterBar, PageHeader, type FilterField } from '@/components/erp';
import { Badge, Button } from '@/components/ui';
import { formatDate, formatDateTime } from '@/features/goods-slips/format';
import { useApiQuery } from '@/hooks/useApiQuery';

import { cnReviewApi } from './api';
import { CN_STATUS, rupees } from './format';
import { GpStatusNote } from './GpStatusNote';
import type { ReviewList, ReviewRow } from './types';

const FIELDS: FilterField[] = [
  { key: 'q', label: 'GS ID, party or CN No.', type: 'text' },
  {
    key: 'state',
    label: 'Credit Note',
    type: 'enum',
    required: true,
    choices: [
      { value: 'PENDING', label: 'Pending' },
      { value: 'ISSUED', label: 'Issued' },
      { value: 'ALL', label: 'All' },
    ],
  },
  { key: 'date_from', label: 'GS date from', type: 'date' },
  { key: 'date_to', label: 'GS date to', type: 'date' },
];
const START = { state: 'PENDING' };

const cnBadge = (r: ReviewRow) => {
  const [label, variant] = CN_STATUS[r.cn_status];
  return <Badge variant={variant}>{r.cn_no ? `${label} · ${r.cn_no}` : label}</Badge>;
};
const challanBadge = (r: ReviewRow) => {
  const [label, variant] = CN_STATUS[r.challan_status];
  return <Badge variant={variant}>{label}</Badge>;
};

/** DEC-104: goods slips with a quantity approved for a Credit Note. */
export function CnReviewListPage({ onOpen }: { onOpen: (gsId: string) => void }) {
  const [draft, setDraft] = useState<Record<string, string>>(START);
  const [applied, setApplied] = useState<Record<string, string>>(START);
  const fetcher = useCallback(() => cnReviewApi.list(applied), [applied]);
  const query = useApiQuery<ReviewList>(fetcher);
  const show = (next: Record<string, string>) => {
    setDraft(next);
    setApplied(next);
  };

  return (
    <div className="mx-auto max-w-6xl space-y-5 p-4 sm:p-6" data-testid="cn-review-list">
      <PageHeader
        title="CN Review"
        icon={<FileText size={20} aria-hidden="true" />}
        subtitle="Goods slips with an approved Credit Note quantity. The Challan is a separate job in Accounts Entry."
        actions={
          <Button
            type="button"
            variant="outline"
            className="min-h-[44px]"
            leftIcon={<RefreshCw size={16} aria-hidden="true" />}
            onClick={query.reload}
          >
            Refresh
          </Button>
        }
      />
      {query.data ? <GpStatusNote gp={query.data.gp} /> : null}
      <FilterBar
        idPrefix="cn-review"
        fields={FIELDS}
        values={draft}
        onChange={setDraft}
        onApply={() => {
          setApplied({ ...draft, state: draft.state || 'PENDING' });
        }}
        onReset={() => {
          show(START);
        }}
        activeCount={Object.entries(applied).filter(([k, v]) => v && k !== 'state').length}
      />
      <DataView
        rows={query.data?.rows ?? null}
        loading={query.loading}
        error={query.error}
        onRetry={query.reload}
        rowKey={(r) => r.gs_id}
        onRowClick={(r) => {
          onOpen(r.gs_id);
        }}
        rowLabel={(r) => `Open the CN Review Sheet of ${r.gs_no}`}
        emptyTitle={applied.state === 'PENDING' ? 'No Credit Note is pending' : 'Nothing found'}
        emptyHint="Goods slips appear here when Management approved a quantity for a Credit Note."
        columns={[
          {
            key: 'gs',
            header: 'GS ID',
            render: (r) => <span className="font-medium">{r.gs_no}</span>,
          },
          { key: 'date', header: 'GS date', render: (r) => formatDate(r.gs_date) },
          { key: 'party', header: 'Party', render: (r) => r.party_name ?? '—' },
          { key: 'qty', header: 'CN qty', align: 'right', render: (r) => r.cn_qty },
          { key: 'cn', header: 'Credit Note', render: cnBadge },
          { key: 'value', header: 'CN value', align: 'right', render: (r) => rupees(r.cn_value) },
          {
            key: 'by',
            header: 'Issued',
            render: (r) =>
              r.issued_at ? `${formatDateTime(r.issued_at)} · ${r.issued_by_name ?? ''}` : '—',
          },
          { key: 'challan', header: 'Challan', render: challanBadge },
        ]}
        renderCard={(r) => (
          <div className="space-y-1.5 text-sm">
            <p className="m-0 font-semibold">{r.gs_no}</p>
            <p className="m-0 break-words">{r.party_name ?? '—'}</p>
            <p className="m-0 text-xs text-foreground-muted">
              {formatDate(r.gs_date)} · {r.cn_qty} pcs for CN
              {r.cn_value ? ` · ${rupees(r.cn_value)}` : ''}
            </p>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              CN {cnBadge(r)} Challan {challanBadge(r)}
            </div>
          </div>
        )}
      />
    </div>
  );
}
