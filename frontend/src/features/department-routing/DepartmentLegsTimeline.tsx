import React, { useState } from 'react';
import {
  Building2,
  ChevronDown,
  ChevronRight,
  Printer,
  CheckCircle2,
  AlertCircle,
  RotateCcw,
  Clock,
} from 'lucide-react';
import type { DepartmentLegOut } from './types';

interface DepartmentLegsTimelineProps {
  legs: DepartmentLegOut[];
  onPrintRoutingNote?: (routingId: string) => void;
  onReceiveRouting?: (routingId: string) => void;
  canReceive?: boolean;
}

export const DepartmentLegsTimeline: React.FC<DepartmentLegsTimelineProps> = ({
  legs,
  onPrintRoutingNote,
  onReceiveRouting,
  canReceive = false,
}) => {
  const [expandedLegs, setExpandedLegs] = useState<Record<string, boolean>>({});

  const toggleLeg = (routingId: string) => {
    setExpandedLegs((prev) => ({ ...prev, [routingId]: !prev[routingId] }));
  };

  if (legs.length === 0) {
    return (
      <div className="rounded-xl border border-border bg-white p-6 text-center text-foreground-muted">
        <Building2 className="mx-auto h-8 w-8 text-foreground-muted mb-2" />
        <p className="text-sm font-medium">No department legs dispatched yet</p>
        <p className="text-xs text-foreground-muted mt-1">
          Dispatched legs to repair, mercury extraction or other departments will appear here.
        </p>
      </div>
    );
  }

  const getStatusBadge = (status: string) => {
    switch (status) {
      case 'COMPLETED':
        return (
          <span className="inline-flex items-center gap-1 rounded-full bg-success-soft px-2 py-0.5 text-xs font-semibold text-success-fg border border-success-border">
            <CheckCircle2 className="h-3 w-3" />
            Completed
          </span>
        );
      case 'PARTIALLY_RECEIVED':
        return (
          <span className="inline-flex items-center gap-1 rounded-full bg-warning-soft px-2 py-0.5 text-xs font-semibold text-warning-fg border border-warning-border">
            <Clock className="h-3 w-3" />
            Partially Received
          </span>
        );
      case 'DISPATCHED':
      default:
        return (
          <span className="inline-flex items-center gap-1 rounded-full bg-brand-50 px-2 py-0.5 text-xs font-semibold text-brand-700 border border-brand-200">
            <Building2 className="h-3 w-3" />
            Dispatched
          </span>
        );
    }
  };

  return (
    <div className="space-y-4">
      {legs.map((leg) => {
        const isExpanded = expandedLegs[leg.routing_id] ?? true;
        const pending = leg.qty_pending;

        return (
          <div
            key={leg.routing_id}
            className="rounded-xl border border-border bg-white shadow-sm overflow-hidden"
          >
            {/* Header */}
            <div className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-border bg-ink-50/50">
              <div className="flex items-start gap-3">
                <button
                  type="button"
                  onClick={() => {
                    toggleLeg(leg.routing_id);
                  }}
                  className="mt-0.5 text-foreground-muted hover:text-ink-600"
                  aria-label="Toggle details"
                >
                  {isExpanded ? (
                    <ChevronDown className="h-4 w-4" />
                  ) : (
                    <ChevronRight className="h-4 w-4" />
                  )}
                </button>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-bold text-ink-900">
                      {leg.routing_no}
                    </span>
                    <span className="text-xs font-medium text-foreground-muted">•</span>
                    <span className="inline-flex items-center gap-1 rounded bg-ink-100 px-2 py-0.5 text-xs font-semibold text-ink-700">
                      {leg.department_label} ({leg.department_code})
                    </span>
                    {getStatusBadge(leg.status)}
                  </div>
                  <div className="text-xs text-foreground-muted mt-1">
                    Dispatched on {new Date(leg.dispatched_at).toLocaleString()}
                    {leg.dispatched_by_name && ` by ${leg.dispatched_by_name}`}
                  </div>
                </div>
              </div>

              {/* Progress & Actions */}
              <div className="flex items-center gap-3 self-end sm:self-center">
                <div className="text-right text-xs">
                  <div className="font-semibold text-ink-900">
                    {leg.qty_received} / {leg.qty_sent} Received
                  </div>
                  {pending > 0 ? (
                    <div className="text-warning-fg font-medium">{pending} pending</div>
                  ) : (
                    <div className="text-success-fg font-medium">All received</div>
                  )}
                </div>

                {onPrintRoutingNote && (
                  <button
                    type="button"
                    onClick={() => {
                      onPrintRoutingNote(leg.routing_id);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-border-strong bg-white px-2.5 py-1.5 text-xs font-medium text-ink-700 shadow-sm hover:bg-ink-50"
                    title="Print Department Issue Note (DIN)"
                  >
                    <Printer className="h-3.5 w-3.5" />
                    <span>Print DIN</span>
                  </button>
                )}

                {canReceive && pending > 0 && onReceiveRouting && (
                  <button
                    type="button"
                    onClick={() => {
                      onReceiveRouting(leg.routing_id);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-medium text-white shadow-sm hover:bg-brand-700"
                  >
                    <span>Receive Items</span>
                  </button>
                )}
              </div>
            </div>

            {/* Expanded Body: Routing Lines & Receipts */}
            {isExpanded && (
              <div className="p-4 sm:p-5 space-y-4">
                {/* Dispatched Lines */}
                <div>
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-foreground-muted mb-2">
                    Dispatched Line Items
                  </h4>
                  <div className="overflow-x-auto rounded-lg border border-border">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-ink-50 text-foreground-muted font-medium">
                        <tr>
                          <th className="py-2 px-3">Item</th>
                          <th className="py-2 px-3">Bucket</th>
                          <th className="py-2 px-3 text-right">Sent</th>
                          <th className="py-2 px-3 text-right">Received</th>
                          <th className="py-2 px-3 text-right">Pending</th>
                          <th className="py-2 px-3">Notes</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-ink-100">
                        {leg.lines.map((ln) => (
                          <tr key={ln.id}>
                            <td className="py-2 px-3 font-medium text-ink-900">
                              #{ln.line_no} {ln.item_name}
                            </td>
                            <td className="py-2 px-3 text-foreground-muted">
                              {ln.source_bucket_label || '—'}
                            </td>
                            <td className="py-2 px-3 text-right font-semibold text-ink-900">
                              {ln.qty_sent}
                            </td>
                            <td className="py-2 px-3 text-right text-success-fg font-medium">
                              {ln.qty_received}
                            </td>
                            <td className="py-2 px-3 text-right text-warning-fg font-medium">
                              {ln.qty_pending}
                            </td>
                            <td className="py-2 px-3 text-foreground-muted text-[11px]">
                              {ln.notes || '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Receipts Leg */}
                {leg.receipts.length > 0 && (
                  <div>
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-foreground-muted mb-2">
                      Department Receipts & Outcomes
                    </h4>
                    <div className="space-y-2">
                      {leg.receipts.map((rc) => (
                        <div
                          key={rc.id}
                          className="rounded-lg border border-border/80 bg-ink-50/40 p-3 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-border/40">
                            <div className="flex items-center gap-2">
                              <span className="font-mono font-bold text-ink-800">
                                {rc.receipt_no}
                              </span>
                              <span className="text-foreground-muted">•</span>
                              <span className="text-foreground-muted">
                                Received {new Date(rc.received_at).toLocaleString()}
                                {rc.received_by_name && ` by ${rc.received_by_name}`}
                              </span>
                            </div>
                            {rc.remarks && (
                              <span className="text-foreground-muted italic text-[11px]">
                                "{rc.remarks}"
                              </span>
                            )}
                          </div>

                          {/* Outcome lines */}
                          <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2">
                            {rc.lines.map((ol) => (
                              <div
                                key={ol.id}
                                className="flex items-center justify-between rounded border bg-white p-2 border-border"
                              >
                                <div className="flex items-center gap-1.5">
                                  {ol.is_wastage ? (
                                    <span className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-semibold bg-danger-soft text-danger-fg border border-danger-border">
                                      <AlertCircle className="h-3 w-3" />
                                      Wastage
                                    </span>
                                  ) : ol.returns_to_routing ? (
                                    <span className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-semibold bg-pending-soft text-pending-fg border border-pending-border">
                                      <RotateCcw className="h-3 w-3" />
                                      Re-Route
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-semibold bg-success-soft text-success-fg border border-success-border">
                                      <CheckCircle2 className="h-3 w-3" />
                                      {ol.outcome_label}
                                    </span>
                                  )}
                                  <span className="font-medium text-ink-700">
                                    {ol.outcome_label}
                                  </span>
                                  {ol.condition_label ? (
                                    <span className="text-foreground-muted">
                                      → {ol.condition_label}
                                    </span>
                                  ) : null}
                                </div>
                                <span className="font-bold text-ink-900">{ol.quantity} pcs</span>
                              </div>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};
