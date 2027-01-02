/**
 * DEC-121: the online returns goods date by date: what was received, how it was classified and
 * which role still has pieces waiting.
 */
import React, { useCallback, useState } from 'react';
import { PackageSearch, RefreshCw } from 'lucide-react';

import { DataView, PageHeader } from '@/components/erp';
import { Badge, Button, Card, Field, Input } from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import { formatDate } from '@/features/goods-slips/format';

import { NARROW_TABLE, onlineApi, type Day, type DayList } from './online';
import { counted } from './quality';

const waits = (d: Day): string[] =>
  (
    [
      [d.drafts, 'gate entries not finished'],
      [d.wait_quality, 'pc without quality'],
      [d.wait_executive, 'pc with E-Commerce Executive'],
      [d.wait_packaging, 'pc with Packaging'],
      [d.not_available, 'pc Packaging Not Available'],
      [d.wait_store, 'pc with Main Store'],
      [d.discrepancy, 'pc count difference'],
      [d.wait_ri, 'pc with Intermediate Store RI'],
      [d.unanswered, 'without portal check'],
      [d.cn_open, 'Credit Note pending'],
    ] as const
  )
    .filter(([n]) => n > 0)
    .map(([n, text]) => `${String(n)} ${text}`);

export const EcomGoodsPage: React.FC<{ onOpen: (date: string) => void }> = ({ onOpen }) => {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [all, setAll] = useState(false);
  const fetcher = useCallback(
    () => onlineApi.days({ date_from: from, date_to: to, open_only: !all }),
    [from, to, all],
  );
  const query = useApiQuery<DayList>(fetcher);
  const label = (code: string) => query.data?.qualities.find((q) => q.code === code)?.label ?? code;
  const status = (d: Day) => (
    <span className="block space-y-1">
      <Badge variant={d.can_act ? 'warning' : d.stage === 'DONE' ? 'success' : 'info'}>
        {d.stage_label}
      </Badge>
      {d.can_act ? <span className="block text-xs font-semibold">Your turn</span> : null}
    </span>
  );
  const waiting = (d: Day) => {
    const lines = waits(d);
    return lines.length > 0 ? (
      <span className="block text-xs">
        {lines.map((t) => (
          <span key={t} className="block">
            {t}
          </span>
        ))}
      </span>
    ) : (
      '—'
    );
  };

  return (
    <div className="mx-auto max-w-6xl space-y-4 p-4 sm:p-6" data-testid="ecom-goods">
      <PageHeader
        title="Online Returns Goods"
        icon={<PackageSearch size={20} aria-hidden="true" />}
        subtitle="The returned goods of each date: quality, carton slips, packaging and Main Store."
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
      <Card className="grid grid-cols-1 gap-3 p-3 sm:grid-cols-3 sm:items-end">
        <Field label="Goods date from">
          {(control) => (
            <Input
              {...control}
              type="date"
              value={from}
              onChange={(e) => {
                setFrom(e.target.value);
              }}
            />
          )}
        </Field>
        <Field label="Goods date to">
          {(control) => (
            <Input
              {...control}
              type="date"
              value={to}
              onChange={(e) => {
                setTo(e.target.value);
              }}
            />
          )}
        </Field>
        <label className="flex min-h-[44px] items-center gap-3 text-sm font-medium">
          <input
            type="checkbox"
            className="h-5 w-5"
            checked={all}
            onChange={(e) => {
              setAll(e.target.checked);
            }}
          />
          Show finished dates also
        </label>
      </Card>
      <div className={NARROW_TABLE}>
        <DataView
          rows={query.data?.days ?? null}
          loading={query.loading}
          error={query.error}
          onRetry={query.reload}
          rowKey={(d) => d.entry_date}
          onRowClick={(d) => {
            onOpen(d.entry_date);
          }}
          rowLabel={(d) => `Open the goods of ${formatDate(d.entry_date)}`}
          emptyTitle="No online returns goods for these dates"
          columns={[
            {
              key: 'date',
              header: 'Goods date',
              render: (d) => (
                <>
                  <span className="font-semibold">{formatDate(d.entry_date)}</span>
                  <span className="block text-xs text-foreground-muted">
                    {d.batch_no ?? 'No slips yet'}
                  </span>
                </>
              ),
            },
            { key: 'status', header: 'Status', render: status },
            { key: 'open', header: 'Pending', render: waiting },
            { key: 'received', header: 'Received', align: 'right', render: (d) => d.received },
            { key: 'good', header: label('GOOD'), align: 'right', render: (d) => d.good },
            { key: 'damaged', header: label('DAMAGED'), align: 'right', render: (d) => d.damaged },
            {
              key: 'other',
              header: label('OTHER_BRAND'),
              align: 'right',
              render: (d) => d.other_brand,
            },
            {
              key: 'wrong',
              header: label('WRONG_PRODUCT'),
              align: 'right',
              render: (d) => d.wrong_product,
            },
            { key: 'store', header: 'In Main Store', align: 'right', render: (d) => d.store },
          ]}
          renderCard={(d) => (
            <div className="space-y-2 text-sm">
              <p className="m-0 flex flex-wrap items-baseline justify-between gap-2">
                <span className="text-base font-semibold">{formatDate(d.entry_date)}</span>
                <span className="tabular-nums">
                  {counted(d.orders, 'order')} · {d.received} pc
                </span>
              </p>
              {status(d)}
              <p className="m-0 text-xs text-foreground-muted">
                {label('GOOD')} {d.good} · {label('DAMAGED')} {d.damaged} · {label('OTHER_BRAND')}{' '}
                {d.other_brand} · {label('WRONG_PRODUCT')} {d.wrong_product} · In Main Store{' '}
                {d.store}
              </p>
              {waits(d).length > 0 ? waiting(d) : null}
            </div>
          )}
        />
      </div>
    </div>
  );
};
