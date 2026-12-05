import React, { useState, useEffect } from 'react';
import { ArrowLeft, Printer } from 'lucide-react';
import { Button, ErrorState, LoadingState } from '@/components/ui';
import type { DepartmentRoutingOut } from './types';
import { departmentRoutingApi, routingErrorMessage } from './api';

interface DepartmentIssueNotePrintPageProps {
  routingId: string;
  onBack: () => void;
}

export const DepartmentIssueNotePrintPage: React.FC<DepartmentIssueNotePrintPageProps> = ({
  routingId,
  onBack,
}) => {
  const [routing, setRouting] = useState<DepartmentRoutingOut | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    departmentRoutingApi
      .getRouting(routingId)
      .then((data) => {
        if (mounted) {
          setRouting(data);
          setLoading(false);
        }
      })
      .catch((err: unknown) => {
        if (mounted) {
          setError(routingErrorMessage(err));
          setLoading(false);
        }
      });

    return () => {
      mounted = false;
    };
  }, [routingId]);

  const handlePrint = () => {
    window.print();
  };

  if (loading) {
    return (
      <div className="flex h-64 items-center justify-center">
        <LoadingState label="Loading Department Issue Note..." />
      </div>
    );
  }

  if (error || !routing) {
    return (
      <div className="mx-auto max-w-xl space-y-4 p-6">
        <ErrorState
          error={{ message: error || 'Routing not found' }}
          title="Could not load the Department Issue Note"
        />
        <Button
          type="button"
          variant="outline"
          onClick={onBack}
          leftIcon={<ArrowLeft className="h-4 w-4" aria-hidden="true" />}
        >
          <span>Back</span>
        </Button>
      </div>
    );
  }

  const totalQtySent = routing.lines.reduce((sum, l) => sum + l.qty_sent, 0);

  return (
    <div className="min-h-screen bg-sunken p-4 sm:p-8 print:bg-white print:p-0">
      {/* Non-printed Toolbar (DEC-79: kit buttons; the sheet below keeps its print structure) */}
      <div className="no-print mx-auto mb-4 flex max-w-4xl flex-wrap items-center justify-between gap-2 print:hidden">
        <Button
          type="button"
          variant="ghost"
          onClick={onBack}
          leftIcon={<ArrowLeft className="h-4 w-4" aria-hidden="true" />}
        >
          <span>Back to Details</span>
        </Button>

        <Button
          type="button"
          variant="primary"
          onClick={handlePrint}
          leftIcon={<Printer className="h-4 w-4" aria-hidden="true" />}
        >
          <span>Print Issue Note</span>
        </Button>
      </div>

      {/* Printable Sheet */}
      <div className="mx-auto max-w-4xl rounded-card border border-border bg-surface p-6 text-ink-900 shadow-elev-md sm:p-10 print:m-0 print:border-none print:bg-white print:p-6 print:shadow-none">
        {/* Document Header */}
        <div className="flex flex-col sm:flex-row justify-between items-start gap-4 pb-6 border-b-2 border-ink-900">
          <div>
            <div className="text-xs uppercase tracking-widest font-bold text-brand-600">
              Return Management System • RMS
            </div>
            <h1 className="text-2xl font-black tracking-tight mt-1">DEPARTMENT ISSUE NOTE (DIN)</h1>
            <p className="text-xs text-foreground-muted mt-0.5">
              Internal Transfer Document • Intermediate Store to Department
            </p>
          </div>

          <div className="text-left sm:text-right space-y-1">
            <div className="font-mono text-lg font-bold text-brand-600">{routing.routing_no}</div>
            <div className="text-xs text-foreground-muted">
              Date:{' '}
              <span className="font-medium text-ink-800">
                {new Date(routing.dispatched_at).toLocaleDateString()}
              </span>
            </div>
            <div className="text-xs text-foreground-muted">
              Status: <span className="font-semibold text-ink-800">{routing.status}</span>
            </div>
          </div>
        </div>

        {/* Dispatch Metadata Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 py-5 border-b border-border text-xs">
          <div>
            <span className="text-foreground-muted block font-medium">Source Location:</span>
            <span className="font-semibold text-ink-800">
              {routing.store_name ?? 'Intermediate Store (FUNCTIONAL)'}
            </span>
          </div>

          <div>
            <span className="text-foreground-muted block font-medium">Destination Department:</span>
            <span className="font-bold text-brand-600">
              {routing.department_label} ({routing.department_code})
            </span>
            {routing.location_name ? (
              <span className="block text-[11px] text-foreground-muted">
                Stock location: {routing.location_name}
              </span>
            ) : null}
          </div>

          <div>
            <span className="text-foreground-muted block font-medium">Goods Slip (GS) Ref:</span>
            <span className="font-mono font-semibold text-ink-800">{routing.gs_no}</span>
          </div>

          <div>
            <span className="text-foreground-muted block font-medium">Issued By:</span>
            <span className="font-medium text-ink-800">{routing.dispatched_by_name || '—'}</span>
          </div>
        </div>

        {routing.remarks && (
          <div className="my-4 rounded-control border border-border bg-raised px-3.5 py-3 text-xs italic text-ink-700">
            <span className="font-semibold not-italic">Remarks:</span> {routing.remarks}
          </div>
        )}

        {/* Lines Table */}
        <div className="mt-4">
          <table className="w-full text-left text-xs border border-border">
            <thead className="border-b border-border bg-raised text-[11px] font-bold uppercase text-ink-700">
              <tr>
                <th className="py-2.5 px-3 w-12 text-center">#</th>
                <th className="py-2.5 px-3">Item Description</th>
                <th className="py-2.5 px-3">Source Bucket</th>
                <th className="py-2.5 px-3 text-right w-24">Qty Sent</th>
                <th className="py-2.5 px-3">Notes / Instructions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border tabular-nums">
              {routing.lines.map((ln) => (
                <tr key={ln.id}>
                  <td className="py-2.5 px-3 text-center font-mono text-foreground-muted">
                    {ln.line_no}
                  </td>
                  <td className="py-2.5 px-3 font-semibold">
                    <div>{ln.item_name}</div>
                    {ln.sku_code && (
                      <div className="font-mono text-[10px] text-foreground-muted">
                        {ln.sku_code}
                      </div>
                    )}
                  </td>
                  <td className="py-2.5 px-3 text-ink-700">{ln.source_bucket_label || '—'}</td>
                  <td className="py-2.5 px-3 text-right font-black text-sm">{ln.qty_sent}</td>
                  <td className="py-2.5 px-3 text-foreground-muted italic">{ln.notes || '—'}</td>
                </tr>
              ))}
            </tbody>
            <tfoot className="border-t-2 border-ink-900 bg-raised font-bold tabular-nums">
              <tr>
                <td
                  colSpan={3}
                  className="py-2.5 px-3 text-right uppercase tracking-wider text-[11px]"
                >
                  Total Quantity Dispatched:
                </td>
                <td className="py-2.5 px-3 text-right text-base text-brand-600">
                  {totalQtySent} pcs
                </td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>

        {/* Authorization Signatures */}
        <div className="grid grid-cols-2 gap-8 mt-16 pt-8 border-t border-border text-xs">
          <div>
            <div className="h-14 border-b border-dashed border-border-strong" />
            <div className="mt-2 font-bold text-ink-800">Issued By (Intermediate Store)</div>
            <div className="text-[11px] text-foreground-muted">
              Name: {routing.dispatched_by_name || '______________________'}
            </div>
            <div className="text-[11px] text-foreground-muted">
              Date: {new Date(routing.dispatched_at).toLocaleDateString()}
            </div>
          </div>

          <div>
            <div className="h-14 border-b border-dashed border-border-strong" />
            <div className="mt-2 font-bold text-ink-800">
              Received By ({routing.department_label} Technician)
            </div>
            <div className="text-[11px] text-foreground-muted">Name: ______________________</div>
            <div className="text-[11px] text-foreground-muted">Date: ______________________</div>
          </div>
        </div>

        {/* Footer Note */}
        <div className="mt-12 text-center text-[10px] text-foreground-muted border-t border-border pt-3">
          This is an official stock issue note generated under Return Management System (RMS) Guard
          reconciliation guidelines.
        </div>
      </div>
    </div>
  );
};
