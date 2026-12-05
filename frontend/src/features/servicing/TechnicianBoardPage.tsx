import { useCallback, useMemo, useState } from 'react';
import { Plus, RefreshCw, CheckCircle, Clock, User, Layers } from 'lucide-react';
import { PageFrame, PageHeader } from '@/components/erp';
import { Badge, Button, Card, ErrorState, LoadingState, Progress } from '@/components/ui';
import { cn } from '@/lib/utils';
import { useApiQuery } from '@/hooks/useApiQuery';
import { servicingApi } from './api';
import type { BatchSummary } from './types';

const BOARD_COLUMNS: Array<{ status: BatchSummary['status']; title: string }> = [
  { status: 'ALLOTTED', title: 'Allotted (active)' },
  { status: 'PARTIALLY_RECEIVED', title: 'Partially received' },
  { status: 'COMPLETED', title: 'Completed' },
  { status: 'CANCELLED', title: 'Cancelled' },
];

/** Static class names (Tailwind JIT) for 1-4 board columns on desktop. */
const BOARD_GRID: Record<number, string> = {
  1: '',
  2: 'lg:grid-cols-2',
  3: 'lg:grid-cols-3',
  4: 'lg:grid-cols-2 xl:grid-cols-4',
};

interface Props {
  canAllot: boolean;
  onAllot: () => void;
  onReceive: (batchId: string) => void;
}

export function TechnicianBoardPage({ canAllot, onAllot, onReceive }: Props) {
  const [statusFilter, setStatusFilter] = useState<string>('ALL');

  const fetcher = useCallback(
    () => servicingApi.listBatches(statusFilter !== 'ALL' ? { status: statusFilter } : undefined),
    [statusFilter],
  );

  const { data: batchesData, loading, error, reload } = useApiQuery<BatchSummary[]>(fetcher);
  const batches = useMemo(() => batchesData ?? [], [batchesData]);

  const allottedCount = batches.filter((b) => b.status === 'ALLOTTED').length;
  const partialCount = batches.filter((b) => b.status === 'PARTIALLY_RECEIVED').length;
  const completedCount = batches.filter((b) => b.status === 'COMPLETED').length;

  const filters: Array<{ id: string; label: string; count: number; tone: string }> = [
    { id: 'ALL', label: 'TOTAL BATCHES', count: batches.length, tone: 'text-ink-950' },
    { id: 'ALLOTTED', label: 'ALLOTTED (ACTIVE)', count: allottedCount, tone: 'text-info-fg' },
    {
      id: 'PARTIALLY_RECEIVED',
      label: 'PARTIALLY RECEIVED',
      count: partialCount,
      tone: 'text-warning-fg',
    },
    { id: 'COMPLETED', label: 'COMPLETED', count: completedCount, tone: 'text-success-fg' },
  ];

  // Board columns (archetype C): one per status that has batches — side by side on desktop,
  // stacked on phones. Grouping only; the list and its order within a status are unchanged.
  const columns = BOARD_COLUMNS.map((col) => ({
    ...col,
    items: batches.filter((b) => b.status === col.status),
  })).filter((col) => col.items.length > 0);

  return (
    <PageFrame>
      <PageHeader
        title="Technician Servicing Board"
        subtitle="Allotment and receiving results for technician servicing (Raj Kumar Ji)"
        actions={
          <>
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                reload();
              }}
              leftIcon={<RefreshCw size={16} aria-hidden="true" />}
            >
              Refresh
            </Button>

            {canAllot && (
              <Button
                type="button"
                variant="primary"
                onClick={onAllot}
                leftIcon={<Plus size={18} aria-hidden="true" />}
              >
                Allot Batch
              </Button>
            )}
          </>
        }
      />

      {/* KPI tiles double as the status filter (radio semantics: one filter at a time). */}
      <div
        role="radiogroup"
        aria-label="Filter batches by status"
        className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4"
      >
        {filters.map((f) => {
          const selected = statusFilter === f.id;
          return (
            <button
              key={f.id}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => {
                setStatusFilter(f.id);
              }}
              className={cn(
                'min-h-[44px] rounded-card border bg-surface p-4 text-left shadow-xs transition-[box-shadow,border-color] duration-150 focus-visible:shadow-focus focus-visible:outline-none motion-reduce:transition-none',
                selected
                  ? 'border-brand-600 ring-1 ring-brand-600'
                  : 'border-border hover:border-border-strong',
              )}
            >
              <span className={cn('block text-overline uppercase', f.tone)}>{f.label}</span>
              <span
                className={cn('mt-1 block font-display text-h2 font-bold tabular-nums', f.tone)}
              >
                {f.count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Main Content Area */}
      {loading ? (
        <LoadingState />
      ) : error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : batches.length === 0 ? (
        <Card className="px-6 py-12 text-center text-foreground-muted">
          <Layers size={40} aria-hidden="true" className="mx-auto mb-4 text-foreground-muted" />
          <h3 className="m-0 mb-2 text-h3 font-semibold text-ink-900">
            No technician batches found
          </h3>
          <p className="m-0 mb-5 text-sm">
            {statusFilter !== 'ALL'
              ? `No batches matching status "${statusFilter}".`
              : 'Pick lots from Intermediate Store to allot the first batch to Raj Kumar Ji.'}
          </p>
          {canAllot && (
            <Button
              type="button"
              variant="primary"
              onClick={onAllot}
              leftIcon={<Plus size={16} aria-hidden="true" />}
            >
              Allot Batch Now
            </Button>
          )}
        </Card>
      ) : (
        <div className={cn('grid grid-cols-1 items-start gap-4', BOARD_GRID[columns.length])}>
          {columns.map((col) => (
            <section
              key={col.status}
              aria-label={col.title}
              className="flex min-w-0 flex-col gap-3 rounded-card bg-sunken p-3"
            >
              <h2 className="m-0 flex items-center justify-between gap-2 px-1 text-overline uppercase text-foreground-muted">
                <span>{col.title}</span>
                <span className="tabular-nums">{col.items.length}</span>
              </h2>
              {col.items.map((batch) => {
                const isPending =
                  batch.status === 'ALLOTTED' || batch.status === 'PARTIALLY_RECEIVED';
                return (
                  <Card
                    key={batch.id}
                    as="article"
                    className={cn(
                      'flex flex-col gap-3 p-4',
                      isPending ? 'border-border-strong' : 'border-border',
                    )}
                  >
                    {/* Left info */}
                    <div className="flex min-w-0 flex-col gap-1.5">
                      <div className="flex flex-wrap items-center gap-3">
                        <span className="break-all font-display text-h3 font-bold text-ink-950">
                          {batch.batch_no}
                        </span>
                        <Badge
                          variant={
                            batch.status === 'COMPLETED'
                              ? 'success'
                              : batch.status === 'PARTIALLY_RECEIVED'
                                ? 'warning'
                                : batch.status === 'CANCELLED'
                                  ? 'danger'
                                  : 'info'
                          }
                        >
                          {batch.status}
                        </Badge>
                      </div>

                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-ink-700">
                        <span className="inline-flex items-center gap-1.5">
                          <User
                            size={15}
                            aria-hidden="true"
                            className="shrink-0 text-foreground-muted"
                          />
                          Technician: <strong>{batch.technician_name}</strong>
                        </span>

                        <span>
                          Entry: <strong>{batch.entry_by_name}</strong>
                        </span>

                        <span className="inline-flex items-center gap-1.5">
                          <Clock
                            size={15}
                            aria-hidden="true"
                            className={cn(
                              'shrink-0',
                              batch.age_days > 2 ? 'text-danger' : 'text-foreground-muted',
                            )}
                          />
                          Age:{' '}
                          <strong>
                            {batch.age_days} {batch.age_days === 1 ? 'day' : 'days'}
                          </strong>
                        </span>
                      </div>
                    </div>

                    {/* Progress & counts */}
                    <div className="flex flex-col gap-2">
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <span className="text-overline uppercase text-foreground-muted">
                          PROGRESS
                        </span>
                        <span className="font-semibold tabular-nums text-ink-950">
                          {batch.total_qty_received} / {batch.total_qty_allotted} pcs
                        </span>
                      </div>
                      <Progress
                        value={batch.total_qty_received}
                        max={batch.total_qty_allotted}
                        label={`${batch.batch_no} received`}
                        tone={batch.status === 'COMPLETED' ? 'success' : 'brand'}
                      />
                      <div className="text-xs text-foreground-muted">
                        {batch.line_count} {batch.line_count === 1 ? 'line' : 'lines'}
                      </div>
                    </div>

                    {/* Action button */}
                    {isPending && (
                      <Button
                        type="button"
                        variant="primary"
                        className="w-full"
                        onClick={() => {
                          onReceive(batch.id);
                        }}
                        leftIcon={<CheckCircle size={16} aria-hidden="true" />}
                      >
                        Receive
                      </Button>
                    )}
                  </Card>
                );
              })}
            </section>
          ))}
        </div>
      )}
    </PageFrame>
  );
}
