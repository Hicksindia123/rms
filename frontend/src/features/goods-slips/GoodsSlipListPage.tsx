import { useCallback, useEffect, useState } from 'react';
import { Package, Plus, Search, X } from 'lucide-react';

import { DataView, PageHeader, RegisterLayout } from '@/components/erp';
import { Badge, Button, Checkbox, Input } from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';

import { gsApi, type GsListItem, type Page } from './api';
import { FlagIcons, StatusChip } from './display';
import { age, formatDateTime, humanize } from './format';

interface Props {
  /** P4-01: filters from the URL (dashboard click-through), e.g. `#/gs?status=INSPECTION`. */
  initialStatuses?: string[];
  initialDateFrom?: string | null;
  initialDateTo?: string | null;
  initialFlags?: string[];
  onClearFilters?: () => void;
  canCreate: boolean;
  onOpen: (id: string) => void;
  onNew: () => void;
}

const NO_FILTERS: string[] = [];

export function GoodsSlipListPage({
  initialStatuses = NO_FILTERS,
  initialDateFrom = null,
  initialDateTo = null,
  initialFlags = NO_FILTERS,
  onClearFilters,
  canCreate,
  onOpen,
  onNew,
}: Props) {
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [missingDocsOnly, setMissingDocsOnly] = useState(
    initialFlags.includes('missing_documentation'),
  );
  const urlFilters = [
    ...initialStatuses.map(humanize),
    ...(initialDateFrom || initialDateTo
      ? [
          initialDateFrom === initialDateTo
            ? `Created ${initialDateFrom ?? ''}`
            : `Created ${initialDateFrom ?? '…'} – ${initialDateTo ?? '…'}`,
        ]
      : []),
  ];
  const [page, setPage] = useState(1);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebounced(query.trim());
      setPage(1);
    }, 300);
    return () => {
      clearTimeout(t);
    };
  }, [query]);

  const fetcher = useCallback(
    () =>
      gsApi.list({
        page,
        ...(debounced ? { q: debounced } : {}),
        ...(missingDocsOnly ? { flag: ['missing_documentation'] } : {}),
        ...(initialStatuses.length ? { status: initialStatuses } : {}),
        ...(initialDateFrom ? { date_from: initialDateFrom } : {}),
        ...(initialDateTo ? { date_to: initialDateTo } : {}),
      }),
    [page, debounced, missingDocsOnly, initialStatuses, initialDateFrom, initialDateTo],
  );
  const { data, error, loading, reload: load } = useApiQuery<Page<GsListItem>>(fetcher);

  return (
    <RegisterLayout
      header={
        <PageHeader
          title="Goods Slips"
          subtitle="Gate inward consignments"
          icon={<Package size={20} />}
          meta={
            data ? (
              <span className="tabular-nums">
                {data.total} goods slip{data.total === 1 ? '' : 's'}
              </span>
            ) : undefined
          }
          actions={
            canCreate ? (
              <Button
                type="button"
                variant="primary"
                onClick={onNew}
                leftIcon={<Plus size={16} aria-hidden="true" />}
              >
                New Goods Slip
              </Button>
            ) : undefined
          }
        />
      }
      toolbar={
        <>
          <div className="flex flex-col gap-3 rounded-card border border-border bg-surface p-3 shadow-elev-sm sm:flex-row sm:flex-wrap sm:items-center">
            <div className="relative min-w-0 sm:flex-[1_1_240px] [&_.input]:pl-9">
              <Input
                id="gs-search"
                type="search"
                aria-label="Search by GS number or party"
                placeholder="Search GS no. or party"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                }}
              />
              <Search
                size={16}
                aria-hidden="true"
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-foreground-muted"
              />
            </div>
            <Checkbox
              id="gs-filter-missing-docs"
              label="Missing documentation only"
              checked={missingDocsOnly}
              onChange={(e) => {
                setMissingDocsOnly(e.target.checked);
                setPage(1);
              }}
            />
          </div>
          {urlFilters.length > 0 ? (
            <div
              role="group"
              aria-label="Active filters"
              className="flex flex-wrap items-center gap-2"
            >
              {urlFilters.map((f) => (
                <Badge key={f} variant="info">
                  {f}
                </Badge>
              ))}
              {onClearFilters ? (
                <Button
                  type="button"
                  variant="secondary"
                  onClick={onClearFilters}
                  rightIcon={<X size={14} aria-hidden="true" />}
                >
                  Clear filters
                </Button>
              ) : null}
            </div>
          ) : null}
        </>
      }
    >
      <DataView<GsListItem>
        rows={data?.items ?? null}
        rowKey={(r) => r.id}
        loading={loading}
        error={error}
        onRetry={load}
        emptyTitle={
          debounced || missingDocsOnly || urlFilters.length
            ? 'No goods slips match the filters'
            : 'No goods slips yet'
        }
        {...(canCreate && !debounced ? { emptyHint: 'Create one from "New Goods Slip".' } : {})}
        onRowClick={(r) => {
          onOpen(r.id);
        }}
        rowLabel={(r) => `Open ${r.gs_no}`}
        page={page}
        pageSize={data?.page_size ?? 25}
        {...(data ? { total: data.total } : {})}
        onPageChange={setPage}
        columns={[
          {
            key: 'gs_no',
            header: 'GS No.',
            render: (r) => (
              <span className="whitespace-nowrap font-mono font-semibold text-ink-950">
                {r.gs_no}
              </span>
            ),
          },
          {
            key: 'party',
            header: 'Party',
            render: (r) => (
              <>
                {r.party_name}
                {r.party_is_provisional ? (
                  <span className="text-foreground-muted"> (provisional)</span>
                ) : null}
              </>
            ),
          },
          { key: 'station', header: 'Station', render: (r) => r.station_name },
          { key: 'cartons', header: 'Cartons', align: 'right', render: (r) => r.carton_count },
          {
            key: 'status',
            header: 'Status',
            render: (r) => (
              <div className="inline-flex flex-wrap items-center gap-1.5">
                <StatusChip status={r.status} />
                {r.has_open_pendency ? <Badge variant="warning">Pending (BP)</Badge> : null}
              </div>
            ),
          },
          { key: 'flags', header: 'Flags', render: (r) => <FlagIcons flags={r} /> },
          {
            key: 'created',
            header: 'Created',
            render: (r) => (
              <span className="whitespace-nowrap" title={formatDateTime(r.created_at)}>
                {age(r.created_at)} ago
              </span>
            ),
          },
        ]}
        renderCard={(r) => (
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between gap-2">
              <strong className="break-all font-mono text-ink-950">{r.gs_no}</strong>
              <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                <StatusChip status={r.status} />
                {r.has_open_pendency ? <Badge variant="warning">Pending (BP)</Badge> : null}
              </div>
            </div>
            <span className="text-ink-800">
              {r.party_name}
              {r.party_is_provisional ? (
                <span className="text-foreground-muted"> (provisional)</span>
              ) : null}
            </span>
            <span className="flex flex-wrap items-center gap-2 text-[0.8125rem] text-foreground-muted">
              {r.station_name ? <span>{r.station_name}</span> : null}
              <span>
                {String(r.carton_count)} carton{r.carton_count === 1 ? '' : 's'}
              </span>
              <span>{age(r.created_at)} ago</span>
              <FlagIcons flags={r} />
            </span>
          </div>
        )}
      />
    </RegisterLayout>
  );
}
