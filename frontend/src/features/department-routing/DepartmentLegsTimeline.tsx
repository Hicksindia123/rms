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
import { Badge, Button, Card, EmptyState, IconButton } from '@/components/ui';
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
      <EmptyState
        icon={<Building2 className="h-6 w-6" aria-hidden="true" />}
        title="No department legs dispatched yet"
        hint="Dispatched legs to repair, mercury extraction or other departments will appear here."
      />
    );
  }

  const getStatusBadge = (status: string) => {
    switch (status) {
      case 'COMPLETED':
        return (
          <Badge variant="success">
            <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
            Completed
          </Badge>
        );
      case 'PARTIALLY_RECEIVED':
        return (
          <Badge variant="warning">
            <Clock className="h-3 w-3" aria-hidden="true" />
            Partially Received
          </Badge>
        );
      case 'DISPATCHED':
      default:
        return (
          <Badge variant="info">
            <Building2 className="h-3 w-3" aria-hidden="true" />
            Dispatched
          </Badge>
        );
    }
  };

  return (
    <div className="space-y-4">
      {legs.map((leg) => {
        const isExpanded = expandedLegs[leg.routing_id] ?? true;
        const pending = leg.qty_pending;

        return (
          <Card as="div" key={leg.routing_id} className="overflow-hidden">
            {/* Header */}
            <div className="flex flex-col justify-between gap-3 border-b border-border bg-raised p-4 sm:flex-row sm:items-center sm:p-5">
              <div className="flex min-w-0 items-start gap-2">
                <IconButton
                  type="button"
                  size="sm"
                  className="-ml-2 -mt-2 shrink-0"
                  onClick={() => {
                    toggleLeg(leg.routing_id);
                  }}
                  aria-label="Toggle details"
                  aria-expanded={isExpanded}
                  icon={
                    isExpanded ? (
                      <ChevronDown className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <ChevronRight className="h-4 w-4" aria-hidden="true" />
                    )
                  }
                />
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="break-all font-mono text-sm font-semibold text-ink-950">
                      {leg.routing_no}
                    </span>
                    <span className="text-xs font-medium text-foreground-muted" aria-hidden="true">
                      •
                    </span>
                    <Badge variant="neutral">
                      {leg.department_label} ({leg.department_code})
                    </Badge>
                    {getStatusBadge(leg.status)}
                  </div>
                  <div className="text-xs text-foreground-muted mt-1">
                    Dispatched on {new Date(leg.dispatched_at).toLocaleString()}
                    {leg.dispatched_by_name && ` by ${leg.dispatched_by_name}`}
                  </div>
                </div>
              </div>

              {/* Progress & Actions */}
              <div className="flex flex-wrap items-center justify-end gap-3 self-end sm:self-center">
                <div className="text-right text-xs tabular-nums">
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
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      onPrintRoutingNote(leg.routing_id);
                    }}
                    title="Print Department Issue Note (DIN)"
                    leftIcon={<Printer className="h-4 w-4" aria-hidden="true" />}
                  >
                    <span>Print DIN</span>
                  </Button>
                )}

                {canReceive && pending > 0 && onReceiveRouting && (
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    onClick={() => {
                      onReceiveRouting(leg.routing_id);
                    }}
                  >
                    <span>Receive Items</span>
                  </Button>
                )}
              </div>
            </div>

            {/* Expanded Body: Routing Lines & Receipts */}
            {isExpanded && (
              <div className="p-4 sm:p-5 space-y-4">
                {/* Dispatched Lines */}
                <div>
                  <h4 className="mb-2 text-overline text-foreground-muted">
                    Dispatched Line Items
                  </h4>
                  <div className="overflow-x-auto rounded-control border border-border">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-raised font-medium text-foreground-muted">
                        <tr>
                          <th className="py-2 px-3">Item</th>
                          <th className="py-2 px-3">Bucket</th>
                          <th className="py-2 px-3 text-right">Sent</th>
                          <th className="py-2 px-3 text-right">Received</th>
                          <th className="py-2 px-3 text-right">Pending</th>
                          <th className="py-2 px-3">Notes</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border tabular-nums">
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
                    <h4 className="mb-2 text-overline text-foreground-muted">
                      Department Receipts & Outcomes
                    </h4>
                    <div className="space-y-2">
                      {leg.receipts.map((rc) => (
                        <div
                          key={rc.id}
                          className="rounded-control border border-border bg-raised p-3 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
                            <div className="flex flex-wrap items-center gap-2">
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
                                className="flex items-center justify-between gap-2 rounded-xs border border-border bg-surface p-2"
                              >
                                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                  {ol.is_wastage ? (
                                    <Badge variant="danger">
                                      <AlertCircle className="h-3 w-3" aria-hidden="true" />
                                      Wastage
                                    </Badge>
                                  ) : ol.returns_to_routing ? (
                                    <Badge variant="pending">
                                      <RotateCcw className="h-3 w-3" aria-hidden="true" />
                                      Re-Route
                                    </Badge>
                                  ) : (
                                    <Badge variant="success">
                                      <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                                      {ol.outcome_label}
                                    </Badge>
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
                                <span className="shrink-0 font-bold tabular-nums text-ink-900">
                                  {ol.quantity} pcs
                                </span>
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
          </Card>
        );
      })}
    </div>
  );
};
