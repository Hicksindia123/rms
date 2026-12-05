import React, { useState, useEffect } from 'react';
import { ArrowLeft, Printer } from 'lucide-react';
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
        <div className="text-sm text-foreground-muted animate-pulse">
          Loading Department Issue Note...
        </div>
      </div>
    );
  }

  if (error || !routing) {
    return (
      <div className="p-6 max-w-xl mx-auto text-center space-y-4">
        <div className="text-sm text-danger-fg font-medium">{error || 'Routing not found'}</div>
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-ink-100 hover:bg-ink-200"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Back</span>
        </button>
      </div>
    );
  }

  const totalQtySent = routing.lines.reduce((sum, l) => sum + l.qty_sent, 0);

  return (
    <div className="min-h-screen bg-ink-100 p-4 sm:p-8 print:bg-white print:p-0">
      {/* Non-printed Toolbar */}
      <div className="mx-auto max-w-4xl mb-4 flex items-center justify-between print:hidden">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-600 hover:text-ink-900"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Back to Details</span>
        </button>

        <button
          type="button"
          onClick={handlePrint}
          className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-brand-700"
        >
          <Printer className="h-4 w-4" />
          <span>Print Issue Note</span>
        </button>
      </div>

      {/* Printable Sheet */}
      <div className="mx-auto max-w-4xl rounded-2xl bg-white p-6 sm:p-10 shadow-lg border border-border print:shadow-none print:border-none print:p-6 print:m-0 text-ink-900">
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
          <div className="py-3 px-3.5 my-4 bg-ink-50 rounded-lg text-xs italic text-ink-600 border border-border">
            <span className="font-semibold not-italic">Remarks:</span> {routing.remarks}
          </div>
        )}

        {/* Lines Table */}
        <div className="mt-4">
          <table className="w-full text-left text-xs border border-border">
            <thead className="bg-ink-50 text-ink-600 font-bold uppercase text-[11px] border-b border-border">
              <tr>
                <th className="py-2.5 px-3 w-12 text-center">#</th>
                <th className="py-2.5 px-3">Item Description</th>
                <th className="py-2.5 px-3">Source Bucket</th>
                <th className="py-2.5 px-3 text-right w-24">Qty Sent</th>
                <th className="py-2.5 px-3">Notes / Instructions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ink-200">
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
                  <td className="py-2.5 px-3 text-ink-600">{ln.source_bucket_label || '—'}</td>
                  <td className="py-2.5 px-3 text-right font-black text-sm">{ln.qty_sent}</td>
                  <td className="py-2.5 px-3 text-foreground-muted italic">{ln.notes || '—'}</td>
                </tr>
              ))}
            </tbody>
            <tfoot className="bg-ink-50 font-bold border-t-2 border-ink-900">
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
