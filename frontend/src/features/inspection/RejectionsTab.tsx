import React from 'react';
import { ShieldAlert, AlertTriangle } from 'lucide-react';
import { Badge, EmptyState, LoadingState } from '@/components/ui';
import type { InspectionGsOut } from './types';

interface RejectionsTabProps {
  data: InspectionGsOut | null;
  loading: boolean;
}

export const RejectionsTab: React.FC<RejectionsTabProps> = ({ data, loading }) => {
  if (loading && !data) {
    return <LoadingState label="Loading rejections..." className="justify-start p-4" />;
  }

  if (!data) {
    return null;
  }

  // Flatten all rejections across all lines with line metadata
  const allRejections = data.lines.flatMap((line) =>
    line.rejections.map((rej) => ({
      ...rej,
      line_no: line.line_no,
      product_code: line.product_code,
      product_name: line.product_name,
      category_code: line.category_code,
    })),
  );

  if (allRejections.length === 0) {
    return (
      <EmptyState
        title="No rejections recorded for this Goods Slip."
        hint="All inspected pieces were accepted under allowed conditions, or inspection is not yet finalised."
      />
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <span className="text-sm font-semibold text-ink-900">
          Total Segregated Rejections: <strong>{data.totals.total_rejected_qty} pieces</strong>{' '}
          across {allRejections.length} entries
        </span>
      </div>

      {/* Opt-in wide table: scrolls horizontally inside .table-responsive on phones. */}
      <div className="table-responsive">
        <table className="table text-sm">
          <thead>
            <tr>
              <th>Line</th>
              <th>Product</th>
              <th>Condition Code</th>
              <th>Qty (pcs)</th>
              <th>Disposition & Routing</th>
              <th>Classification</th>
              <th>Ledger Movement ID</th>
            </tr>
          </thead>
          <tbody>
            {allRejections.map((rej) => (
              <tr key={rej.id}>
                <td>
                  <strong>{rej.line_no}</strong>
                </td>
                <td>
                  <div>
                    <strong>{rej.product_code}</strong>
                  </div>
                  <div className="text-xs text-foreground-muted">{rej.product_name}</div>
                </td>
                <td>
                  <span className="font-semibold">{rej.condition_code}</span>
                </td>
                <td>
                  <span className="font-bold tabular-nums text-ink-950">{rej.qty}</span>
                </td>
                <td>
                  <span className="rounded-xs bg-neutral-soft px-2 py-0.5 text-xs font-semibold text-ink-800">
                    {rej.disposition}
                  </span>
                </td>
                <td>
                  {rej.hazard ? (
                    <Badge variant="danger">
                      <ShieldAlert size={14} aria-hidden="true" /> HAZARD
                    </Badge>
                  ) : (
                    <Badge variant="warning">
                      <AlertTriangle size={14} aria-hidden="true" /> NOT_ALLOWED
                    </Badge>
                  )}
                </td>
                <td>
                  {rej.stock_movement_id ? (
                    <code className="font-mono text-xs text-ink-700">
                      {rej.stock_movement_id.slice(0, 8)}...
                    </code>
                  ) : (
                    <span className="text-foreground-muted">&mdash;</span>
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
