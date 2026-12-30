/**
 * DEC-109 (user request 2026-12-30): where the E-Commerce goods of every date stand. One date
 * (Amazon and Flipkart together) is one row and always moves as a whole.
 */
import React, { useCallback, useState } from 'react';
import { PackageSearch, RefreshCw } from 'lucide-react';

import { DataView, PageHeader } from '@/components/erp';
import { Badge, Button, Card, Field, Input } from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import { formatDate, formatDateTime } from '@/features/goods-slips/format';

import { handoverApi, type Day, type DayList } from './handover';

const platforms = (d: Day) =>
  Object.entries(d.platform_qty)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, qty]) => `${name} ${String(qty)}`)
    .join(' · ');

/** What still has to be done outside the goods flow. */
const open = (d: Day) =>
  [
    d.drafts ? `${String(d.drafts)} gate entry not finished` : '',
    d.unanswered ? `${String(d.unanswered)} without Refund / Replacement` : '',
    d.cn_open ? `${String(d.cn_open)} Credit Note pending` : '',
    d.held_qty ? `${String(d.held_qty)} different product, with E-Commerce Executive` : '',
  ].filter(Boolean);

export const EcomGoodsPage: React.FC<{ onOpen: (date: string) => void }> = ({ onOpen }) => {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [all, setAll] = useState(false);
  const fetcher = useCallback(
    () => handoverApi.days({ date_from: from, date_to: to, open_only: !all }),
    [from, to, all],
  );
  const query = useApiQuery<DayList>(fetcher);
  const stages = query.data?.stages ?? [];
  const status = (d: Day) => (
    <span className="block space-y-1">
      <Badge variant={d.can_act ? 'warning' : d.status === 'ADJUSTED' ? 'success' : 'info'}>
        {d.status_label}
      </Badge>
      <span className="block text-xs text-foreground-muted">
        Step {stages.findIndex((s) => s.code === d.status) + 1} of {stages.length} · since{' '}
        {formatDateTime(d.since)}
      </span>
      {d.can_act ? <span className="block text-xs font-semibold">Your turn</span> : null}
    </span>
  );
  const waiting = (d: Day) => {
    const items = open(d);
    return items.length ? (
      <span className="block text-xs">
        {items.map((t) => (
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
        title="E-Commerce Goods"
        icon={<PackageSearch size={20} aria-hidden="true" />}
        subtitle="Where the returned goods of each date stand. All our products of a date move together."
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
        emptyTitle="No E-Commerce goods for these dates"
        columns={[
          {
            key: 'date',
            header: 'Goods date',
            render: (d) => (
              <>
                <span className="font-semibold">{formatDate(d.entry_date)}</span>
                <span className="block text-xs text-foreground-muted">
                  {d.handover_no ?? 'Not issued yet'}
                </span>
              </>
            ),
          },
          { key: 'status', header: 'Where it stands', render: status },
          { key: 'orders', header: 'Orders', align: 'right', render: (d) => d.orders },
          { key: 'qty', header: 'Qty', align: 'right', render: (d) => d.qty },
          { key: 'platforms', header: 'Marketplace', render: platforms },
          { key: 'open', header: 'Still open', render: waiting },
        ]}
        renderCard={(d) => (
          <div className="space-y-2 text-sm">
            <p className="m-0 flex flex-wrap items-baseline justify-between gap-2">
              <span className="text-base font-semibold">{formatDate(d.entry_date)}</span>
              <span className="tabular-nums">
                {d.orders} orders · {d.qty} pc
              </span>
            </p>
            {status(d)}
            <p className="m-0 text-xs text-foreground-muted">{platforms(d)}</p>
            {open(d).length ? waiting(d) : null}
          </div>
        )}
      />
    </div>
  );
};
