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
      <div className="rounded-xl border border-border bg-white p-6 shadow-sm animate-pulse">
        <div className="h-5 w-48 bg-ink-200 rounded mb-4" />
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          {SKELETON_TILES.map((i) => (
            <div key={i} className="h-16 bg-ink-100 rounded-lg" />
          ))}
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div
        role="alert"
        className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-danger-border bg-danger-soft p-4 text-xs font-medium text-danger-fg"
      >
        <span className="break-words">{error}</span>
        {onRefresh && (
          <button
            type="button"
            onClick={onRefresh}
            className="min-h-[44px] rounded-lg border border-danger-border bg-white px-4 text-xs font-semibold text-danger-fg hover:bg-danger-soft"
          >
            Retry
          </button>
        )}
      </div>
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
    <div className="rounded-xl border border-border bg-white p-4 sm:p-6 shadow-sm">
      {/* Header with Guard G-20 Badge */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-border">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-base font-semibold text-ink-900">Quantity Reconciliation Panel</h3>
            {is_fully_reconciled ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-success-soft px-2.5 py-0.5 text-xs font-semibold text-success-fg border border-success-border">
                <ShieldCheck className="h-3.5 w-3.5" />
                Conserved
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 rounded-full bg-danger-soft px-2.5 py-0.5 text-xs font-semibold text-danger-fg border border-danger-border">
                <AlertTriangle className="h-3.5 w-3.5" />
                Imbalance Detected
              </span>
            )}
          </div>
          <p className="text-xs text-foreground-muted mt-0.5">
            Counted = In Store + At Departments + Terminal Outcomes + Actioned
          </p>
        </div>

        {onRefresh && (
          <button
            type="button"
            onClick={onRefresh}
            className="self-start sm:self-center text-xs font-medium text-brand-600 hover:text-brand-700"
          >
            Refresh Reconciliation
          </button>
        )}
      </div>

      {/* Aggregate KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 sm:gap-4 my-4">
        {/* Counted */}
        <div className="rounded-lg bg-ink-50 p-3 border border-border/60">
          <div className="flex items-center gap-1.5 text-foreground-muted text-xs font-medium">
            <Layers className="h-3.5 w-3.5 text-ink-600" />
            <span>Total Counted</span>
          </div>
          <div className="mt-1 text-xl sm:text-2xl font-bold text-ink-900">{total_counted}</div>
          <div className="text-[10px] text-foreground-muted mt-0.5">Baseline (100%)</div>
        </div>

        {/* In Store */}
        <div className="rounded-lg bg-brand-50/60 p-3 border border-brand-200/60">
          <div className="flex items-center gap-1.5 text-brand-700 text-xs font-medium">
            <Store className="h-3.5 w-3.5" />
            <span>In Store</span>
          </div>
          <div className="mt-1 text-xl sm:text-2xl font-bold text-brand-900">{total_in_store}</div>
          <div className="text-[10px] text-brand-600/80 mt-0.5">
            {reconciliation.total_planned
              ? `${String(reconciliation.total_planned)} planned, not issued`
              : 'Available to route'}
            {reconciliation.total_no_work
              ? ` · ${String(reconciliation.total_no_work)} no work`
              : ''}
          </div>
        </div>

        {/* At Departments */}
        <div className="rounded-lg bg-warning-soft/60 p-3 border border-warning-border/60">
          <div className="flex items-center gap-1.5 text-warning-fg text-xs font-medium">
            <Building2 className="h-3.5 w-3.5" />
            <span>At Departments</span>
          </div>
          <div className="mt-1 text-xl sm:text-2xl font-bold text-warning-fg">
            {total_at_departments}
          </div>
          <div className="text-[10px] text-warning-fg/80 mt-0.5">Under process</div>
        </div>

        {/* Terminal Outcomes */}
        <div className="rounded-lg bg-pending-soft/60 p-3 border border-pending-border/60">
          <div className="flex items-center gap-1.5 text-pending-fg text-xs font-medium">
            <CheckCircle2 className="h-3.5 w-3.5" />
            <span>Outcomes</span>
          </div>
          <div className="mt-1 text-xl sm:text-2xl font-bold text-pending-fg">{total_outcomes}</div>
          <div className="text-[10px] text-pending-fg/80 mt-0.5">Repaired / Wastage</div>
        </div>

        {/* Actioned */}
        <div className="rounded-lg bg-success-soft/60 p-3 border border-success-border/60 col-span-2 sm:col-span-1">
          <div className="flex items-center gap-1.5 text-success-fg text-xs font-medium">
            <Award className="h-3.5 w-3.5" />
            <span>Actioned</span>
          </div>
          <div className="mt-1 text-xl sm:text-2xl font-bold text-success-fg">{total_actioned}</div>
          <div className="text-[10px] text-success-fg/80 mt-0.5">By RM decision</div>
        </div>
      </div>

      {/* Per-Item Reconciliation Breakdown Table */}
      <div className="mt-4 overflow-x-auto">
        <table className="w-full text-left text-xs sm:text-sm">
          <thead className="bg-ink-50 text-foreground-muted uppercase text-[11px] font-semibold">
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
          <tbody className="divide-y divide-ink-100">
            {items.map((it) => (
              <tr key={it.gs_item_id} className="hover:bg-ink-50/60">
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
                <td className="py-2.5 px-3 text-right text-brand-600 font-medium">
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
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-success-fg bg-success-soft px-2 py-0.5 rounded-full">
                      <ShieldCheck className="h-3 w-3" />
                      100% Conserved
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-danger-fg bg-danger-soft px-2 py-0.5 rounded-full">
                      <AlertTriangle className="h-3 w-3" />
                      Mismatch
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
