import { useCallback } from 'react';
import { ArrowLeft, Printer } from 'lucide-react';

import { Button, ErrorState, LoadingState } from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import { cn } from '@/lib/utils';
import { rmActionsApi } from './api';
import type { ReplacementSlipLine, ReplacementSlipResponse, SignatureBlock } from './types';

interface Props {
  gsId: string;
  onBack: () => void;
}

export function ReplacementSlipPrintPage({ gsId, onBack }: Props) {
  const fetcher = useCallback(() => rmActionsApi.getReplacementSlip(gsId), [gsId]);
  const query = useApiQuery<ReplacementSlipResponse>(fetcher);
  const slip = query.data?.gs_id === gsId ? query.data : null;
  const error = query.error;
  const load = query.reload;

  const toolbar = (
    <div className="no-print mb-5 flex flex-wrap items-center justify-between gap-3">
      <Button
        type="button"
        variant="ghost"
        onClick={onBack}
        leftIcon={<ArrowLeft size={16} aria-hidden="true" />}
      >
        Back to Goods Slip
      </Button>
      <div className="flex flex-wrap items-center gap-3">
        {slip?.is_reprint ? (
          <span className="rounded-xs bg-warning-soft px-2 py-1 text-sm font-semibold text-warning-fg">
            Reprint #{slip.print_count}
          </span>
        ) : null}
        <Button
          type="button"
          variant="primary"
          leftIcon={<Printer size={16} aria-hidden="true" />}
          onClick={() => {
            window.print();
          }}
        >
          Print / Save as PDF
        </Button>
      </div>
    </div>
  );

  if (error) {
    return (
      <div className="page">
        {toolbar}
        <ErrorState error={error} onRetry={load} title="Could not load Replacement Slip" />
      </div>
    );
  }

  if (!slip) {
    return (
      <div className="page">
        {toolbar}
        <LoadingState label="Preparing Replacement Slip…" />
      </div>
    );
  }

  // Header text comes from the published REPLACEMENT_SLIP print template (rule e, P1-08).
  const headerTitle = typeof slip.layout.header_title === 'string' ? slip.layout.header_title : '';
  const headerSubtitle =
    typeof slip.layout.header_subtitle === 'string' ? slip.layout.header_subtitle : '';

  return (
    <div className="page">
      {toolbar}

      {/* Printable Sheet (A4 portrait). Sizes in mm / pt are the printed sizes (arbitrary values);
          the @media print block below still overrides padding / border / shadow with !important. */}
      <div className="replacement-slip-sheet relative mx-auto box-border min-h-[297mm] max-w-[210mm] border border-border bg-surface p-[24mm_20mm] font-[system-ui,-apple-system,sans-serif] text-[11pt] leading-[1.4] text-ink-950 shadow-elev-md">
        {/* Reprint / Revision Watermark */}
        {slip.watermark ? (
          <div className="pointer-events-none absolute left-1/2 top-[40%] z-0 -translate-x-1/2 -translate-y-1/2 -rotate-[30deg] select-none whitespace-nowrap text-[52pt] font-extrabold tracking-[0.15em] text-border-strong/35">
            {slip.watermark}
          </div>
        ) : null}

        <div className="relative z-[1]">
          {/* Header */}
          <header className="mb-5 border-b-2 border-ink-950 pb-3 text-center">
            <h1 className="m-0 text-[18pt] font-extrabold uppercase tracking-[0.02em]">
              {headerTitle}
            </h1>
            <p className="m-0 mt-1 text-[13pt] font-bold uppercase tracking-[0.05em] text-ink-800">
              {headerSubtitle}
            </p>
          </header>

          {/* Metadata Grid */}
          <div className="mb-5 grid grid-cols-2 gap-x-6 gap-y-2 rounded-xs border border-border-strong bg-raised px-4 py-3 text-[10pt]">
            <div>
              <strong>Goods Slip No:</strong>{' '}
              <span className="font-mono font-bold">{slip.gs_no}</span>
            </div>
            <div>
              <strong>Date:</strong> {slip.date}
            </div>
            <div>
              <strong>Party:</strong> {slip.party_name}{' '}
              {slip.party_code ? `(${slip.party_code})` : ''}
            </div>
            <div>
              <strong>Revision No:</strong> #{slip.revision_no}
            </div>
            <div>
              <strong>Station / State:</strong>{' '}
              {[slip.station_name, slip.state_name].filter(Boolean).join(', ') || '—'}
            </div>
            <div>
              <strong>RM Officer:</strong> {slip.rm_name}
            </div>
            <div>
              <strong>Prepared By:</strong> {slip.prepared_by}
            </div>
            <div>
              <strong>Print Status:</strong>{' '}
              {slip.print_count > 1 ? `Reprint (Count: ${String(slip.print_count)})` : 'Original'}
            </div>
          </div>

          {/* Items Table */}
          <div className="mb-6 overflow-x-auto" tabIndex={0} role="region" aria-label="Slip lines">
            <table className="w-full border-collapse text-left text-[9.5pt]">
              <thead>
                <tr className="bg-ink-950 text-white">
                  <th className="border border-ink-950 px-2 py-1.5 w-[32px]">#</th>
                  <th className="border border-ink-950 px-2 py-1.5">Item Description</th>
                  <th className="border border-ink-950 px-2 py-1.5 w-[45px] text-right">Recv</th>
                  <th className="border border-ink-950 px-2 py-1.5 w-[50px] text-right">
                    Send New
                  </th>
                  <th className="border border-ink-950 px-2 py-1.5 w-[50px] text-right">
                    Send Rep
                  </th>
                  <th className="border border-ink-950 px-2 py-1.5 w-[50px] text-right">CN</th>
                  <th className="border border-ink-950 px-2 py-1.5 w-[50px] text-right">
                    Not Allw
                  </th>
                  <th className="border border-ink-950 px-2 py-1.5 w-[50px] text-right">Pending</th>
                  <th className="border border-ink-950 px-2 py-1.5 w-[90px]">Rejections</th>
                </tr>
              </thead>
              <tbody>
                {slip.lines.map((line: ReplacementSlipLine) => (
                  <tr key={line.line_no} className="border-b border-border">
                    <td className="border border-border-strong px-2 py-1.5 text-center">
                      {line.line_no}
                    </td>
                    <td className="border border-border-strong px-2 py-1.5">
                      <div className="font-semibold">{line.product_name}</div>
                      <div className="font-mono text-[8pt] text-foreground-muted">
                        {line.product_code}
                      </div>
                    </td>
                    <td className="border border-border-strong px-2 py-1.5 text-right font-semibold">
                      {line.received_qty}
                    </td>
                    <td
                      className={cn(
                        'border border-border-strong px-2 py-1.5 text-right',
                        line.send_new_qty ? 'text-success-fg' : 'text-foreground-muted',
                      )}
                    >
                      {line.send_new_qty || '-'}
                    </td>
                    <td
                      className={cn(
                        'border border-border-strong px-2 py-1.5 text-right',
                        line.send_repaired_qty ? 'text-info-fg' : 'text-foreground-muted',
                      )}
                    >
                      {line.send_repaired_qty || '-'}
                    </td>
                    <td
                      className={cn(
                        'border border-border-strong px-2 py-1.5 text-right',
                        line.issue_cn_qty ? 'text-warning-fg' : 'text-foreground-muted',
                      )}
                    >
                      {line.issue_cn_qty || '-'}
                    </td>
                    <td
                      className={cn(
                        'border border-border-strong px-2 py-1.5 text-right',
                        line.not_allowed_qty
                          ? 'text-danger-fg font-semibold'
                          : 'text-foreground-muted',
                      )}
                    >
                      {line.not_allowed_qty || '-'}
                    </td>
                    <td
                      className={cn(
                        'border border-border-strong px-2 py-1.5 text-right',
                        line.pending_bp_qty ? 'text-pending-fg' : 'text-foreground-muted',
                      )}
                    >
                      {line.pending_bp_qty || '-'}
                    </td>
                    <td className="border border-border-strong px-2 py-1.5 text-[8pt]">
                      {line.rejected_qty > 0 ? (
                        <span className="text-danger-fg">
                          Qty: {line.rejected_qty}
                          {line.rejection_reasons.length > 0
                            ? ` (${line.rejection_reasons.join(', ')})`
                            : ''}
                        </span>
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-ink-950 bg-raised font-bold">
                  <td colSpan={2} className="border border-border-strong p-2 text-right">
                    Total:
                  </td>
                  <td className="border border-border-strong p-2 text-right">
                    {slip.totals.received_qty ?? 0}
                  </td>
                  <td className="border border-border-strong p-2 text-right text-success-fg">
                    {slip.totals.send_new_qty ?? 0}
                  </td>
                  <td className="border border-border-strong p-2 text-right text-info-fg">
                    {slip.totals.send_repaired_qty ?? 0}
                  </td>
                  <td className="border border-border-strong p-2 text-right text-warning-fg">
                    {slip.totals.issue_cn_qty ?? 0}
                  </td>
                  <td className="border border-border-strong p-2 text-right text-danger-fg">
                    {slip.totals.not_allowed_qty ?? 0}
                  </td>
                  <td className="border border-border-strong p-2 text-right text-pending-fg">
                    {slip.totals.pending_bp_qty ?? 0}
                  </td>
                  <td className="border border-border-strong p-2" />
                </tr>
              </tfoot>
            </table>
          </div>

          {/* Signatures */}
          <div
            className="mt-14 grid gap-6 text-center"
            // Dynamic geometry: one column per configured signature block (print template).
            style={{
              gridTemplateColumns: `repeat(${String(slip.signature_blocks.length || 3)}, 1fr)`,
            }}
          >
            {slip.signature_blocks.map((block: SignatureBlock) => (
              <div key={block.role} className="flex flex-col items-center">
                <div className="min-h-[40px] w-4/5 border-t border-dashed border-foreground-muted pt-2" />
                <div className="text-[10pt] font-bold text-ink-950">
                  {block.name || '________________'}
                </div>
                <div className="text-[8.5pt] uppercase tracking-[0.05em] text-foreground-muted">
                  {block.role}
                </div>
              </div>
            ))}
          </div>

          {/* Footer note */}
          <footer className="mt-10 flex justify-between border-t border-border pt-3 text-[8pt] text-foreground-muted">
            <span>Computer-generated Replacement Slip (RMS)</span>
            <span>Page 1 of 1</span>
          </footer>
        </div>
      </div>

      <style>{`
        @media print {
          body {
            background-color: white !important;
            margin: 0 !important;
            padding: 0 !important;
          }
          .no-print, header.no-print, nav {
            display: none !important;
          }
          .app-shell, main, .page {
            padding: 0 !important;
            margin: 0 !important;
            background: none !important;
          }
          .replacement-slip-sheet {
            box-shadow: none !important;
            border: none !important;
            padding: 10mm 15mm !important;
            margin: 0 auto !important;
            width: 100% !important;
            max-width: none !important;
            min-height: auto !important;
          }
        }
      `}</style>
    </div>
  );
}
