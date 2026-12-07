import { useCallback } from 'react';
import { ArrowLeft, Printer } from 'lucide-react';

import { DocumentLayout } from '@/components/erp';
import { Badge, Button, ErrorState, LoadingState } from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';

import { storeIssueApi } from './api';
import type { StoreIssuePrintResponse } from './types';

interface Props {
  issueId: string;
  onBack: () => void;
}

export function StoreIssuePrintPage({ issueId, onBack }: Props) {
  const fetcher = useCallback(() => storeIssueApi.getStoreIssuePrint(issueId), [issueId]);
  const { data, loading, error, reload } = useApiQuery<StoreIssuePrintResponse>(fetcher);

  const handlePrint = () => {
    window.print();
  };

  const toolbar = (
    <>
      <Button
        type="button"
        variant="ghost"
        onClick={onBack}
        leftIcon={<ArrowLeft size={16} aria-hidden="true" />}
      >
        Back to Store Issues
      </Button>
      <Button
        type="button"
        variant="primary"
        disabled={!data}
        onClick={handlePrint}
        leftIcon={<Printer size={16} aria-hidden="true" />}
      >
        Print Note
      </Button>
    </>
  );

  if (loading) {
    return (
      <DocumentLayout toolbar={toolbar} sheetLabel="Store Issue Note">
        <LoadingState label="Loading store issue print data..." />
      </DocumentLayout>
    );
  }

  if (error || !data) {
    return (
      <DocumentLayout toolbar={toolbar} sheetLabel="Store Issue Note">
        {/* The API error keeps its request id (CLAUDE.md h/j). */}
        <ErrorState
          title="Failed to load store issue note"
          error={error ?? { message: 'Store issue not found' }}
          onRetry={reload}
        />
      </DocumentLayout>
    );
  }

  return (
    <DocumentLayout toolbar={toolbar} sheetLabel="Store Issue Note">
      {/* Header */}
      <div className="mb-6 space-y-1 border-b border-border-strong pb-4 text-center">
        <h1 className="m-0 text-2xl font-bold uppercase tracking-tight">Store Issue Note</h1>
        <p className="text-xs text-foreground-muted uppercase tracking-widest font-mono">
          Replacement Management System • Step-6 Store Return
        </p>
      </div>

      {/* Issue Details Box */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 mb-6 rounded-xs border border-border-strong bg-raised p-4 text-xs sm:text-sm">
        <div>
          <div className="text-foreground-muted text-xs uppercase font-medium">Issue No</div>
          <div className="font-mono font-bold text-ink-900 text-sm sm:text-base">
            {data.issue_no}
          </div>
        </div>
        <div>
          <div className="text-foreground-muted text-xs uppercase font-medium">Date & Time</div>
          <div className="font-medium text-ink-900">{data.issue_date}</div>
        </div>
        <div>
          <div className="text-foreground-muted text-xs uppercase font-medium">From Location</div>
          <div className="font-medium text-ink-900">{data.from_location}</div>
        </div>
        <div>
          <div className="text-foreground-muted text-xs uppercase font-medium">To Location</div>
          <div className="font-medium text-ink-900">{data.to_location}</div>
        </div>
      </div>

      {/* Line Items Table */}
      <div
        className="mb-6 overflow-x-auto rounded-xs border border-border-strong"
        tabIndex={0}
        role="region"
        aria-label="Store issue lines"
      >
        <table className="w-full border-collapse text-left text-xs tabular-nums sm:text-sm">
          <thead>
            <tr className="border-b border-border-strong bg-sunken">
              <th className="p-3 font-semibold text-foreground-muted w-12 text-center">#</th>
              <th className="p-3 font-semibold text-foreground-muted">Product Code</th>
              <th className="p-3 font-semibold text-foreground-muted">Product Description</th>
              <th className="p-3 font-semibold text-foreground-muted">Condition</th>
              <th className="p-3 font-semibold text-foreground-muted">Source GS</th>
              <th className="p-3 font-semibold text-foreground-muted text-right w-24">Qty (Pcs)</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {data.lines.map((line) => (
              <tr key={line.line_no}>
                <td className="p-3 text-center text-foreground-muted">{line.line_no}</td>
                <td className="p-3 font-mono font-medium">{line.product_code}</td>
                <td className="p-3 font-medium">{line.product_name}</td>
                <td className="p-3">
                  <Badge variant="neutral" className="text-xs">
                    {line.condition_class}
                  </Badge>
                </td>
                <td className="p-3 font-mono text-xs text-foreground-muted">{line.gs_no || '—'}</td>
                <td className="p-3 text-right font-bold font-mono">{line.qty}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-ink-950 bg-raised font-semibold">
              <td colSpan={5} className="p-3 text-right uppercase text-xs tracking-wider">
                Total Issued Quantity:
              </td>
              <td className="p-3 text-right font-mono font-bold text-sm text-ink-900">
                {data.total_qty} pcs
              </td>
            </tr>
          </tfoot>
        </table>
      </div>

      {/* Notes */}
      {data.notes && (
        <div className="mb-8 rounded-xs border border-border bg-raised p-3 text-xs text-foreground-muted">
          <strong className="text-ink-900">Remarks:</strong> {data.notes}
        </div>
      )}

      {/* Signatures */}
      <div className="print-keep mt-12 grid grid-cols-2 gap-8 border-t border-border-strong pt-12 text-xs sm:text-sm">
        {data.signature_blocks.map((sig, idx) => (
          <div key={idx} className="space-y-4">
            <div className="border-b border-dashed border-border-strong pb-2 font-semibold text-ink-900">
              {sig.name}
            </div>
            <div className="space-y-0.5 text-xs text-foreground-muted">
              <div className="font-medium text-ink-900">{sig.label}</div>
              <div>{sig.role}</div>
            </div>
          </div>
        ))}
      </div>
    </DocumentLayout>
  );
}
