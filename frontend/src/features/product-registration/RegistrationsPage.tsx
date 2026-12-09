/**
 * DEC-83: Product Registrations — the retail-customer database built from scanned unit QR codes.
 * Views: every registration, customers, and counts by region (state → district), product and
 * distributor. A row of a count view filters the registrations list. Mobile numbers are masked
 * unless the user may export; the CSV export is audited.
 */
import React, { useCallback, useState } from 'react';
import { Download, Search, Users, X } from 'lucide-react';

import { PageHeader } from '@/components/erp';
import {
  Button,
  EmptyState,
  ErrorState,
  Input,
  LoadingState,
  StatTile,
  Tabs,
  useToast,
} from '@/components/ui';
import { formatDateTime } from '@/features/goods-slips/format';
import { useApiQuery } from '@/hooks/useApiQuery';
import { toApiError } from '@/lib/api/client';

import { registrationsApi } from './api';
import { Pager } from './QrCodesPage';
import type { RegistrationFilters, SummaryGroup, SummaryRow } from './types';

type View = 'list' | 'customers' | 'state' | 'district' | 'product' | 'distributor';

interface Chip {
  key: keyof RegistrationFilters;
  label: string;
}

const nf = new Intl.NumberFormat('en-IN');

// Bar widths in 10 % steps (static class names, no inline styles: design-token rule).
const BAR_WIDTHS = [
  'w-[4%]',
  'w-[10%]',
  'w-[20%]',
  'w-[30%]',
  'w-[40%]',
  'w-[50%]',
  'w-[60%]',
  'w-[70%]',
  'w-[80%]',
  'w-[90%]',
  'w-full',
] as const;

function barWidth(share: number): string {
  return BAR_WIDTHS[Math.min(10, Math.max(0, Math.round(share * 10)))] ?? 'w-full';
}

const FILTER_OF: Record<SummaryGroup, keyof RegistrationFilters> = {
  state: 'state_id',
  district: 'district_id',
  product: 'product_id',
  distributor: 'party_id',
};

export const RegistrationsPage: React.FC<{ canExport: boolean }> = ({ canExport }) => {
  const { toast } = useToast();
  const [view, setView] = useState<View>('list');
  const [q, setQ] = useState('');
  const [filters, setFilters] = useState<RegistrationFilters>({});
  const [chips, setChips] = useState<Chip[]>([]);
  const [exporting, setExporting] = useState(false);
  const overviewFetcher = useCallback(() => registrationsApi.overview(), []);
  const overview = useApiQuery(overviewFetcher);

  const applySearch = () => {
    setFilters((f) => ({ ...f, q: q.trim() || undefined }));
  };

  const setFilter = (key: keyof RegistrationFilters, value: string | undefined, label?: string) => {
    setFilters((f) => ({ ...f, [key]: value }));
    setChips((c) => [
      ...c.filter((x) => x.key !== key),
      ...(value && label ? [{ key, label }] : []),
    ]);
  };

  const pick = (group: SummaryGroup, row: SummaryRow) => {
    if (group === 'distributor' && row.key === null) return;
    setFilter(FILTER_OF[group], row.key ?? undefined, row.label);
    setView(group === 'state' ? 'district' : 'list');
  };

  const exportCsv = async () => {
    setExporting(true);
    try {
      await registrationsApi.exportCsv(filters);
    } catch (err) {
      toast.error('Export failed', toApiError(err).message);
    } finally {
      setExporting(false);
    }
  };

  const o = overview.data;
  return (
    <div className="mx-auto max-w-6xl space-y-4 p-4 sm:p-6" data-testid="product-registrations">
      <PageHeader
        title="Product Registrations"
        subtitle="Retail customers who registered their units by scanning the product QR code."
        icon={<Users className="h-5 w-5" aria-hidden="true" />}
        actions={
          canExport ? (
            <Button
              variant="outline"
              className="min-h-[44px]"
              isLoading={exporting}
              onClick={() => void exportCsv()}
            >
              <Download className="h-4 w-4" aria-hidden="true" /> Export CSV
            </Button>
          ) : null
        }
      />
      {overview.error ? (
        <ErrorState
          error={overview.error}
          onRetry={overview.reload}
          title="Could not load the totals"
        />
      ) : !o ? (
        <LoadingState label="Loading totals…" />
      ) : (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatTile
            label="Registrations"
            value={nf.format(o.registrations)}
            hint={`${nf.format(o.registrations_last_30_days)} in the last 30 days`}
            tone="brand"
          />
          <StatTile label="Customers" value={nf.format(o.customers)} tone="success" />
          <StatTile
            label="Units registered"
            value={
              o.units_generated
                ? `${((o.units_registered / o.units_generated) * 100).toFixed(1)} %`
                : '—'
            }
            hint={`${nf.format(o.units_registered)} of ${nf.format(o.units_generated)} units`}
            tone="info"
          />
          <StatTile
            label="Cartons dispatched"
            value={nf.format(o.cartons_dispatched)}
            tone="neutral"
          />
        </div>
      )}

      <div className="space-y-2">
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            applySearch();
          }}
        >
          <Input
            aria-label="Search registrations"
            placeholder="Name, mobile, registration no, serial or product"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
            }}
            className="min-h-[44px]"
          />
          <Button type="submit" variant="outline" className="min-h-[44px]" aria-label="Search">
            <Search className="h-4 w-4" aria-hidden="true" />
          </Button>
        </form>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <label className="flex items-center gap-1">
            <span className="text-foreground-muted">From</span>
            <Input
              type="date"
              aria-label="From date"
              value={filters.date_from ?? ''}
              onChange={(e) => {
                setFilters((f) => ({ ...f, date_from: e.target.value || undefined }));
              }}
              className="min-h-[44px] w-40"
            />
          </label>
          <label className="flex items-center gap-1">
            <span className="text-foreground-muted">To</span>
            <Input
              type="date"
              aria-label="To date"
              value={filters.date_to ?? ''}
              onChange={(e) => {
                setFilters((f) => ({ ...f, date_to: e.target.value || undefined }));
              }}
              className="min-h-[44px] w-40"
            />
          </label>
          {chips.map((c) => (
            <button
              key={c.key}
              type="button"
              className="flex min-h-[36px] items-center gap-1 rounded-full border border-border bg-sunken px-3"
              onClick={() => {
                setFilter(c.key, undefined);
              }}
              aria-label={`Remove filter ${c.label}`}
            >
              {c.label} <X className="h-3 w-3" aria-hidden="true" />
            </button>
          ))}
        </div>
      </div>

      <Tabs
        label="Registration views"
        value={view}
        onChange={(id) => {
          setView(id as View);
        }}
        items={[
          { id: 'list', label: 'Registrations' },
          { id: 'customers', label: 'Customers' },
          { id: 'state', label: 'By state' },
          { id: 'district', label: 'By district' },
          { id: 'product', label: 'By product' },
          { id: 'distributor', label: 'By distributor' },
        ]}
      >
        {view === 'list' ? <RegistrationList filters={filters} /> : null}
        {view === 'customers' ? <CustomerList q={filters.q} /> : null}
        {view === 'state' || view === 'district' || view === 'product' || view === 'distributor' ? (
          <SummaryTable
            group={view}
            filters={filters}
            onPick={(row) => {
              pick(view, row);
            }}
          />
        ) : null}
      </Tabs>
    </div>
  );
};

const RegistrationList: React.FC<{ filters: RegistrationFilters }> = ({ filters }) => {
  const [page, setPage] = useState(1);
  const [lastFilters, setLastFilters] = useState(filters);
  if (lastFilters !== filters) {
    setLastFilters(filters);
    setPage(1);
  }
  const fetcher = useCallback(() => registrationsApi.list(filters, page), [filters, page]);
  const query = useApiQuery(fetcher);
  if (query.error)
    return (
      <ErrorState error={query.error} onRetry={query.reload} title="Could not load registrations" />
    );
  if (!query.data) return <LoadingState label="Loading registrations…" />;
  if (query.data.items.length === 0)
    return (
      <EmptyState
        title="No registration"
        hint="Registrations appear here when customers scan a unit QR code."
      />
    );
  const pages = Math.max(1, Math.ceil(query.data.total / query.data.page_size));
  return (
    <div className="space-y-3 pt-4">
      <ul
        className="m-0 list-none divide-y divide-border rounded-xl border border-border bg-surface p-0"
        aria-label="Registrations"
      >
        {query.data.items.map((r) => (
          <li
            key={r.id}
            className="grid grid-cols-1 gap-1 p-3 text-sm sm:grid-cols-[1.2fr_1.4fr_1fr] sm:gap-4"
          >
            <div className="min-w-0">
              <div className="font-semibold">{r.full_name}</div>
              <div className="font-mono text-xs">{r.mobile}</div>
              <div className="text-xs text-foreground-muted">
                {r.district_name}, {r.state_name}
              </div>
            </div>
            <div className="min-w-0">
              <div className="truncate">{r.product_name}</div>
              <div className="font-mono text-xs text-foreground-muted">{r.unit_serial}</div>
              <div className="truncate text-xs text-foreground-muted">
                {r.party_name ?? 'Not dispatched through RMS'}
              </div>
            </div>
            <div className="text-xs text-foreground-muted sm:text-right">
              <div className="font-medium text-foreground">{r.registration_no}</div>
              <div>{formatDateTime(r.created_at)}</div>
            </div>
          </li>
        ))}
      </ul>
      <Pager page={page} pages={pages} total={query.data.total} onPage={setPage} />
    </div>
  );
};

const CustomerList: React.FC<{ q: string | undefined }> = ({ q }) => {
  const [page, setPage] = useState(1);
  const fetcher = useCallback(() => registrationsApi.customers(q ? { q } : {}, page), [q, page]);
  const query = useApiQuery(fetcher);
  if (query.error)
    return (
      <ErrorState error={query.error} onRetry={query.reload} title="Could not load customers" />
    );
  if (!query.data) return <LoadingState label="Loading customers…" />;
  if (query.data.items.length === 0) return <EmptyState title="No customer yet" />;
  const pages = Math.max(1, Math.ceil(query.data.total / query.data.page_size));
  return (
    <div className="space-y-3 pt-4">
      <ul
        className="m-0 list-none divide-y divide-border rounded-xl border border-border bg-surface p-0"
        aria-label="Customers"
      >
        {query.data.items.map((c) => (
          <li
            key={c.id}
            className="flex flex-col gap-1 p-3 text-sm sm:flex-row sm:items-center sm:gap-4"
          >
            <div className="min-w-0 flex-1">
              <div className="font-semibold">{c.full_name}</div>
              <div className="font-mono text-xs">{c.mobile}</div>
            </div>
            <div className="text-foreground-muted sm:w-64">
              {c.district_name}, {c.state_name}
            </div>
            <div className="tabular-nums sm:w-40 sm:text-right">
              <strong>{nf.format(c.registrations)}</strong> unit(s)
              <div className="text-xs text-foreground-muted">
                last {formatDateTime(c.last_registered_at)}
              </div>
            </div>
          </li>
        ))}
      </ul>
      <Pager page={page} pages={pages} total={query.data.total} onPage={setPage} />
    </div>
  );
};

const SummaryTable: React.FC<{
  group: SummaryGroup;
  filters: RegistrationFilters;
  onPick: (row: SummaryRow) => void;
}> = ({ group, filters, onPick }) => {
  const fetcher = useCallback(() => registrationsApi.summary(group, filters), [group, filters]);
  const query = useApiQuery(fetcher);
  if (query.error)
    return (
      <ErrorState error={query.error} onRetry={query.reload} title="Could not load the counts" />
    );
  if (!query.data) return <LoadingState label="Counting…" />;
  if (query.data.length === 0)
    return <EmptyState title="No registration" hint="Nothing matches the filters." />;
  const max = Math.max(...query.data.map((r) => r.registrations));
  const total = query.data.reduce((s, r) => s + r.registrations, 0);
  return (
    <div className="pt-4">
      <ul
        className="m-0 list-none divide-y divide-border rounded-xl border border-border bg-surface p-0"
        aria-label="Counts"
      >
        {query.data.map((r) => (
          <li key={r.key ?? 'none'}>
            <button
              type="button"
              className="flex min-h-[44px] w-full items-center gap-3 p-3 text-left text-sm disabled:cursor-default"
              disabled={group === 'distributor' && r.key === null}
              onClick={() => {
                onPick(r);
              }}
            >
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{r.label}</div>
                {r.sublabel ? (
                  <div className="truncate text-xs text-foreground-muted">{r.sublabel}</div>
                ) : null}
                <div className="mt-1 h-1.5 rounded-full bg-sunken" aria-hidden="true">
                  <div
                    className={`h-1.5 rounded-full bg-primary ${barWidth(r.registrations / max)}`}
                  />
                </div>
              </div>
              <div className="w-28 text-right tabular-nums">
                <div className="font-semibold">{nf.format(r.registrations)}</div>
                <div className="text-xs text-foreground-muted">
                  {((r.registrations / total) * 100).toFixed(1)} % · {nf.format(r.customers)} cust.
                </div>
              </div>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
};
