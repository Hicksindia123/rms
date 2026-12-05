import React from 'react';
import { Eye, CheckCircle2, AlertTriangle, AlertOctagon } from 'lucide-react';
import { Badge, Button, EmptyState, LoadingState } from '@/components/ui';
import type { InspectionGsOut } from './types';

interface InspectionTabProps {
  data: InspectionGsOut | null;
  loading: boolean;
  onOpenInspectionPage: () => void;
}

export const InspectionTab: React.FC<InspectionTabProps> = ({
  data,
  loading,
  onOpenInspectionPage,
}) => {
  if (loading && !data) {
    return <LoadingState label="Loading inspection records..." className="justify-start p-4" />;
  }

  if (!data || data.lines.length === 0) {
    return <EmptyState title="No inspection lines recorded for this Goods Slip yet." />;
  }

  const { totals, lines, has_hazard } = data;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <span className="text-sm font-semibold text-ink-900">
            Inspection Summary: {totals.lines_finalised} / {totals.lines_count} lines finalised
          </span>
          {has_hazard && (
            <Badge variant="danger">
              <AlertOctagon size={14} aria-hidden="true" /> Hazard Quarantined
            </Badge>
          )}
        </div>

        <Button
          type="button"
          variant="primary"
          leftIcon={<Eye size={16} aria-hidden="true" />}
          onClick={onOpenInspectionPage}
        >
          Open Inspection Workspace
        </Button>
      </div>

      {/* Opt-in wide table: scrolls horizontally inside .table-responsive on phones. */}
      <div className="table-responsive">
        <table className="table text-sm">
          <thead>
            <tr>
              <th>Line</th>
              <th>Product</th>
              <th>Category</th>
              <th>Received</th>
              <th>Graded Allocations</th>
              <th>Extraction</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line) => {
              const isFinal = line.inspection_status === 'FINAL';
              const activeAllocs = line.allocations.filter((a) => a.qty > 0);
              return (
                <tr key={line.gs_item_id}>
                  <td>
                    <strong>{line.line_no}</strong>
                  </td>
                  <td>
                    <div>
                      <strong>{line.product_code}</strong>
                    </div>
                    <div className="text-xs text-foreground-muted">{line.product_name}</div>
                  </td>
                  <td>
                    <Badge variant="info">{line.category_code}</Badge>
                  </td>
                  <td className="tabular-nums">{line.received_qty}</td>
                  <td>
                    {activeAllocs.length > 0 ? (
                      <div className="flex flex-col gap-0.5">
                        {activeAllocs.map((a) => (
                          <span key={a.condition_code} className="text-xs">
                            &bull; {a.qty} &times; {a.label || a.condition_code}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <span className="italic text-foreground-muted">Pending</span>
                    )}
                  </td>
                  <td>
                    {line.extraction ? (
                      <span className="text-xs tabular-nums">
                        Pkg: {line.extraction.packaging_qty} / Cnt: {line.extraction.container_qty}
                      </span>
                    ) : (
                      <span className="italic text-foreground-muted">Pending</span>
                    )}
                  </td>
                  <td>
                    {isFinal ? (
                      <span className="inline-flex items-center gap-1 font-semibold text-success-fg">
                        <CheckCircle2 size={14} aria-hidden="true" /> Finalised
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 font-semibold text-warning-fg">
                        <AlertTriangle size={14} aria-hidden="true" />{' '}
                        {line.inspection_status || 'Draft'}
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};
