import { useCallback, useState } from 'react';
import { ClipboardCheck, RefreshCw } from 'lucide-react';

import { DataView, FilterBar, PageHeader, type FilterField } from '@/components/erp';
import { Badge, Button, StatTile } from '@/components/ui';
import { formatDate, formatDateTime } from '@/features/goods-slips/format';
import { useApiQuery } from '@/hooks/useApiQuery';

import { cnOverviewApi } from './api';
import { CN_STATUS, MATCH_STATUS, rupees } from './format';
import type { CnStatus, Overview, OverviewRow } from './types';

const STATUS_CHOICES = Object.entries(CN_STATUS).map(([value, [label]]) => ({ value, label }));

const FIELDS: FilterField[] = [
  { key: 'q', label: 'GS / Order ID / party / CN / Challan', type: 'text' },
  {
    key: 'channel',
    label: 'Channel',
    type: 'enum',
    choices: [
      { value: 'OFFLINE', label: 'Offline' },
      { value: 'ECOMMERCE', label: 'E-Commerce' },
    ],
  },
  {
    key: 'platform',
    label: 'Marketplace',
    type: 'enum',
    choices: [
      { value: 'AMAZON', label: 'Amazon' },
      { value: 'FLIPKART', label: 'Flipkart' },
    ],
  },
  { key: 'cn_status', label: 'Credit Note', type: 'enum', choices: STATUS_CHOICES },
  { key: 'challan_status', label: 'Challan', type: 'enum', choices: STATUS_CHOICES },
  { key: 'done_by', label: 'Issued by', type: 'text' },
  { key: 'date_from', label: 'From', type: 'date' },
  { key: 'date_to', label: 'To', type: 'date' },
];

interface Props {
  onOpen: (row: OverviewRow) => void;
}

function DocStatus({
  status,
  no,
  by,
  at,
}: {
  status: CnStatus;
  no: string | null;
  by: string | null;
  at: string | null;
}) {
  const [label, variant] = CN_STATUS[status];
  return (
    <div className="space-y-0.5">
      <Badge variant={variant}>{no && status === 'ISSUED' ? `${label} · ${no}` : label}</Badge>
      {status === 'ISSUED' ? (
        <p className="m-0 text-xs text-foreground-muted">
          {[by, formatDateTime(at)].filter(Boolean).join(' · ')}
        </p>
      ) : null}
    </div>
  );
}

const credit = (r: OverviewRow) => (
  <>
    <DocStatus status={r.cn_status} no={r.cn_no} by={r.cn_by_name} at={r.cn_at} />
    {r.cn_status === 'PENDING' && r.match_status ? (
      <p className="m-0 text-xs text-foreground-muted">{MATCH_STATUS[r.match_status][0]}</p>
    ) : null}
  </>
);
const challan = (r: OverviewRow) => (
  <DocStatus status={r.challan_status} no={r.challan_no} by={r.challan_by_name} at={r.challan_at} />
);

/** DEC-104: Management's view of every Credit Note and Challan. The two are independent. */
export function CnOverviewPage({ onOpen }: Props) {
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [applied, setApplied] = useState<Record<string, string>>({});
  const fetcher = useCallback(() => cnOverviewApi.get(applied), [applied]);
  const query = useApiQuery<Overview>(fetcher);
  const c = query.data?.counts;
  const show = (next: Record<string, string>) => {
    setDraft(next);
    setApplied(next);
  };

  return (
    <div className="mx-auto max-w-7xl space-y-5 p-4 sm:p-6" data-testid="cn-overview">
      <PageHeader
        title="Credit Note and Challan Overview"
        icon={<ClipboardCheck size={20} aria-hidden="true" />}
        subtitle="Offline goods slips and E-Commerce refunds in Accounts. A Credit Note and a Challan are finished separately."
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
      {c ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatTile
            label="Offline CN pending"
            value={c.offline_cn_pending}
            hint={`${String(c.offline_cn_issued)} issued · ${rupees(c.offline_cn_value)}`}
            tone="warning"
          />
          <StatTile
            label="E-Commerce CN pending"
            value={c.ecom_cn_pending}
            hint={`${String(c.ecom_cn_issued)} issued · ${rupees(c.ecom_cn_value)}`}
            tone="warning"
          />
          <StatTile
            label="Challan pending"
            value={c.challan_pending}
            hint={`${String(c.challan_issued)} issued`}
            tone="info"
          />
          <StatTile label="Returns shown" value={c.rows} tone="neutral" />
        </div>
      ) : null}
      <FilterBar
        idPrefix="cn-overview"
        fields={FIELDS}
        values={draft}
        onChange={setDraft}
        onApply={() => {
          setApplied(draft);
        }}
        onReset={() => {
          show({});
        }}
        activeCount={Object.values(applied).filter(Boolean).length}
        applied={applied}
        onClear={(key) => {
          show({ ...applied, [key]: '' });
        }}
      />
      <DataView
        rows={query.data?.rows ?? null}
        loading={query.loading}
        error={query.error}
        onRetry={query.reload}
        rowKey={(r) => r.ref_id}
        onRowClick={onOpen}
        rowLabel={(r) => `Open ${r.ref_no}`}
        emptyTitle="No return fits these filters"
        columns={[
          {
            key: 'ref',
            header: 'Return',
            render: (r) => (
              <>
                <span className="font-medium">{r.ref_no}</span>
                <span className="block text-xs text-foreground-muted">
                  {r.platform_label ?? 'Offline'} · {formatDate(r.ref_date)}
                </span>
              </>
            ),
          },
          { key: 'party', header: 'Party / Order ID', render: (r) => r.party_or_order ?? '—' },
          { key: 'cn', header: 'Credit Note', render: credit },
          { key: 'value', header: 'CN value', align: 'right', render: (r) => rupees(r.cn_value) },
          { key: 'challan', header: 'Challan', render: challan },
        ]}
        renderCard={(r) => (
          <div className="space-y-2 text-sm">
            <div>
              <p className="m-0 font-semibold">{r.ref_no}</p>
              <p className="m-0 break-words text-xs text-foreground-muted">
                {r.platform_label ?? 'Offline'} · {r.party_or_order ?? '—'} ·{' '}
                {formatDate(r.ref_date)}
              </p>
            </div>
            <dl className="m-0 grid grid-cols-2 gap-2">
              <div>
                <dt className="text-xs text-foreground-muted">Credit Note</dt>
                <dd className="m-0">{credit(r)}</dd>
              </div>
              <div>
                <dt className="text-xs text-foreground-muted">Challan</dt>
                <dd className="m-0">{challan(r)}</dd>
              </div>
            </dl>
            {r.cn_value ? (
              <p className="m-0 font-mono font-semibold">{rupees(r.cn_value)}</p>
            ) : null}
          </div>
        )}
      />
      {query.data?.truncated ? (
        <p className="text-sm text-foreground-muted">
          Only the first {query.data.rows.length} of {query.data.counts.rows} returns are listed.
          Use the filters to narrow the list; the numbers above count all of them.
        </p>
      ) : null}
    </div>
  );
}
