import React from 'react';
import {
  ShieldCheck,
  AlertTriangle,
  Layers,
  Store,
  Building2,
  CheckCircle2,
  Award,
} from 'lucide-react';
import { Badge, Button, Callout, Card, Skeleton } from '@/components/ui';
import type { GsReconciliationOut } from './types';

interface DepartmentReconciliationPanelProps {
  reconciliation: GsReconciliationOut | null;
  loading?: boolean;
  /** Load error (message incl. request id); shown with a retry button (CLAUDE.md rule h). */
  error?: string | null;
  onRefresh?: () => void;
}

const SKELETON_TILES = [0, 1, 2, 3, 4];

export const DepartmentReconciliationPanel: React.FC<DepartmentReconciliationPanelProps> = ({
  reconciliation,
  loading = false,
  error = null,
  onRefresh,
}) => {
  if (loading) {
    return (
      <Card as="div" className="p-6" aria-busy="true">
        <Skeleton className="mb-4 h-5 w-48" />
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          {SKELETON_TILES.map((i) => (
            <Skeleton key={i} className="h-16 rounded-control" />
          ))}
        </div>
      </Card>
    );
  }

  if (error) {
    return (
      <Callout
        tone="danger"
        role="alert"
        {...(onRefresh
          ? {
              actions: (
                <Button type="button" variant="outline" size="sm" onClick={onRefresh}>
                  Retry
                </Button>
              ),
            }
          : {})}
      >
        <span className="break-words">{error}</span>
      </Callout>
    );
  }

  if (!reconciliation) {
    return null;
  }

  const {
    is_fully_reconciled,
    total_counted,
    total_in_store,
    total_at_departments,
    total_outcomes,
    total_actioned,
    items,
  } = reconciliation;

  return (
    <Card as="div" className="p-4 sm:p-6">
      {/* Header with Guard G-20 Badge */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-border">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="m-0 font-display text-h3 font-semibold text-ink-950">
              Quantity Reconciliation Panel
            </h3>
            {is_fully_reconciled ? (
              <Badge variant="success">
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                Conserved
              </Badge>
            ) : (
              <Badge variant="danger">
                <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                Imbalance Detected
              </Badge>
            )}
          </div>
          <p className="text-xs text-foreground-muted mt-0.5">
            Counted = In Store + At Departments + Terminal Outcomes + Actioned
          </p>
        </div>

        {onRefresh && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="self-start sm:self-center"
            onClick={onRefresh}
          >
            Refresh Reconciliation
          </Button>
        )}
      </div>

      {/* Aggregate KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 sm:gap-4 my-4">
        {/* Counted */}
        <div className="rounded-control border border-border bg-raised p-3">
          <div className="flex items-center gap-1.5 text-foreground-muted text-xs font-medium">
            <Layers className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Total Counted</span>
          </div>
          <div className="mt-1 font-display text-xl font-bold tabular-nums text-ink-950 sm:text-2xl">
            {total_counted}
          </div>
          <div className="text-[10px] text-foreground-muted mt-0.5">Baseline (100%)</div>
        </div>

        {/* In Store */}
        <div className="rounded-control border border-brand-100 bg-brand-50 p-3">
          <div className="flex items-center gap-1.5 text-brand-700 text-xs font-medium">
            <Store className="h-3.5 w-3.5" aria-hidden="true" />
            <span>In Store</span>
          </div>
          <div className="mt-1 font-display text-xl font-bold tabular-nums text-brand-700 sm:text-2xl">
            {total_in_store}
          </div>
          <div className="mt-0.5 text-[10px] text-brand-700">
            {reconciliation.total_planned
              ? `${String(reconciliation.total_planned)} planned, not issued`
              : 'Available to route'}
            {reconciliation.total_no_work
              ? ` · ${String(reconciliation.total_no_work)} no work`
              : ''}
          </div>
        </div>

        {/* At Departments */}
        <div className="rounded-control border border-warning-border bg-warning-soft p-3">
          <div className="flex items-center gap-1.5 text-warning-fg text-xs font-medium">
            <Building2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>At Departments</span>
          </div>
          <div className="mt-1 font-display text-xl font-bold tabular-nums text-warning-fg sm:text-2xl">
            {total_at_departments}
          </div>
          <div className="mt-0.5 text-[10px] text-warning-fg">Under process</div>
        </div>

        {/* Terminal Outcomes */}
        <div className="rounded-control border border-pending-border bg-pending-soft p-3">
          <div className="flex items-center gap-1.5 text-pending-fg text-xs font-medium">
            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Outcomes</span>
          </div>
          <div className="mt-1 font-display text-xl font-bold tabular-nums text-pending-fg sm:text-2xl">
            {total_outcomes}
          </div>
          <div className="mt-0.5 text-[10px] text-pending-fg">Repaired / Wastage</div>
        </div>

        {/* Actioned */}
        <div className="col-span-2 rounded-control border border-success-border bg-success-soft p-3 sm:col-span-1">
          <div className="flex items-center gap-1.5 text-success-fg text-xs font-medium">
            <Award className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Actioned</span>
          </div>
          <div className="mt-1 font-display text-xl font-bold tabular-nums text-success-fg sm:text-2xl">
            {total_actioned}
          </div>
          <div className="mt-0.5 text-[10px] text-success-fg">By RM decision</div>
        </div>
      </div>

      {/* Per-Item Reconciliation Breakdown Table */}
      <div className="mt-4 overflow-x-auto">
        <table className="w-full text-left text-xs sm:text-sm">
          <thead className="bg-raised text-[11px] font-semibold uppercase text-foreground-muted">
            <tr>
              <th className="py-2 px-3 rounded-l"># Line</th>
              <th className="py-2 px-3">Item Name</th>
              <th className="py-2 px-3 text-right">Counted</th>
              <th className="py-2 px-3 text-right">In Store</th>
              <th className="py-2 px-3 text-right">At Dept</th>
              <th className="py-2 px-3 text-right">Outcomes</th>
              <th className="py-2 px-3 text-right">Actioned</th>
              <th className="py-2 px-3 text-center rounded-r">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border tabular-nums">
            {items.map((it) => (
              <tr key={it.gs_item_id} className="hover:bg-raised">
                <td className="py-2.5 px-3 font-mono text-xs text-foreground-muted">
                  #{it.line_no}
                </td>
                <td className="py-2.5 px-3 font-medium text-ink-900">
                  <div>{it.item_name}</div>
                  {it.sku_code && (
                    <div className="text-[10px] text-foreground-muted font-mono">{it.sku_code}</div>
                  )}
                </td>
                <td className="py-2.5 px-3 text-right font-semibold text-ink-900">
                  {it.counted_qty}
                </td>
                <td className="py-2.5 px-3 text-right text-brand-700 font-medium">
                  {it.in_store_qty}
                  {it.planned_qty ? (
                    <div className="text-[10px] font-normal text-warning-fg">
                      {it.planned_qty} planned
                    </div>
                  ) : null}
                </td>
                <td className="py-2.5 px-3 text-right text-warning-fg font-medium">
                  {it.at_departments_qty}
                </td>
                <td className="py-2.5 px-3 text-right text-pending-fg font-medium">
                  {it.outcome_heads_qty}
                </td>
                <td className="py-2.5 px-3 text-right text-success-fg font-medium">
                  {it.actioned_qty}
                </td>
                <td className="py-2.5 px-3 text-center">
                  {it.is_conserved ? (
                    <Badge variant="success">
                      <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                      100% Conserved
                    </Badge>
                  ) : (
                    <Badge variant="danger">
                      <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                      Mismatch
                    </Badge>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
};
