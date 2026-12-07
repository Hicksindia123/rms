import { useCallback } from 'react';
import { ArrowLeft, Printer } from 'lucide-react';

import { DocumentLayout } from '@/components/erp';
import { Button, ErrorState, LoadingState } from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';

import { creditNotesApi } from './api';
import type { CreditNotePrint } from './types';

/** Decimal fields arrive as JSON strings (Pydantic v2 Decimal), so coerce at runtime. */
const toNum = (v: number | string): number => Number(v);

interface Props {
  cnId: string;
  onBack: () => void;
}

/** Money on the GST credit note: Indian digit grouping (as the CN workspace and queue show it),
 * always two decimals — DEC-79 P7 (was toFixed(2), ungrouped). */
const inr = (value: number | string): string =>
  toNum(value).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function CreditNotePrintPage({ cnId, onBack }: Props) {
  const fetcher = useCallback(() => creditNotesApi.getPrint(cnId), [cnId]);
  const { data, loading, error, reload } = useApiQuery<CreditNotePrint>(fetcher);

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
        Back to Workspace
      </Button>
      <Button
        type="button"
        variant="primary"
        disabled={!data}
        onClick={handlePrint}
        leftIcon={<Printer size={16} aria-hidden="true" />}
      >
        Print / Save PDF
      </Button>
    </>
  );

  if (loading) {
    return (
      <DocumentLayout toolbar={toolbar} sheetLabel="Credit Note">
        <LoadingState label="Preparing Credit Note print view..." />
      </DocumentLayout>
    );
  }

  if (error || !data) {
    return (
      <DocumentLayout toolbar={toolbar} sheetLabel="Credit Note">
        {/* The API error keeps its request id (CLAUDE.md h/j). */}
        <ErrorState
          title="Failed to load Credit Note print view"
          error={error ?? { message: 'Credit note data not found' }}
          onRetry={reload}
        />
      </DocumentLayout>
    );
  }

  const hasIgst = data.is_inter_state || toNum(data.igst_amount) > 0;

  return (
    <DocumentLayout
      toolbar={toolbar}
      sheetLabel="Credit Note"
      sheetClassName="font-sans text-xs leading-relaxed"
    >
      {/* Header */}
      <div className="border-b-2 border-ink-800 pb-4 mb-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            {/* DEC-80: issuing company from System Settings; unset lines are not printed. */}
            <h1 className="m-0 text-xl font-bold uppercase tracking-tight text-ink-950">
              {data.company_name ?? 'Replacement Management System'}
            </h1>
            <div className="text-ink-700 mt-1 space-y-0.5">
              {data.company_address ? (
                <div className="whitespace-pre-line">{data.company_address}</div>
              ) : null}
              {data.company_gstin ? (
                <div className="font-mono font-semibold">GSTIN: {data.company_gstin}</div>
              ) : null}
            </div>
          </div>

          <div className="text-right">
            <div className="inline-block rounded-xs bg-ink-950 px-3 py-1 text-sm font-bold uppercase tracking-wider text-white">
              {data.voucher_type_name || data.cn_type_label}
            </div>
            <div className="mt-2 space-y-0.5 font-mono">
              <div>
                <span className="text-foreground-muted font-sans">Voucher No: </span>
                <span className="font-bold text-ink-950">{data.voucher_no}</span>
              </div>
              <div>
                <span className="text-foreground-muted font-sans">Date: </span>
                <span>{data.voucher_date}</span>
              </div>
              <div>
                <span className="text-foreground-muted font-sans">GS Ref: </span>
                <span>{data.gs_no}</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Party Details & Document References */}
      <div className="mb-6 grid grid-cols-1 gap-6 sm:grid-cols-2">
        {/* Party Box */}
        <div className="rounded-xs border border-border-strong bg-raised p-3">
          <div className="text-[10px] font-bold uppercase tracking-wider text-foreground-muted mb-1">
            Customer / Party Details (Bill To)
          </div>
          <div className="font-bold text-sm text-ink-950">{data.party_name}</div>
          <div className="text-ink-700 mt-1 space-y-0.5">
            <div>Station: {data.party_station || 'N/A'}</div>
            <div>State: {data.party_state || 'N/A'}</div>
            <div className="font-mono font-semibold">
              GSTIN: {data.party_gstin || 'Unregistered / Not Provided'}
            </div>
          </div>
        </div>

        {/* Reference Box */}
        <div className="rounded-xs border border-border-strong bg-raised p-3">
          <div className="text-[10px] font-bold uppercase tracking-wider text-foreground-muted mb-1">
            Compliance & Verification References
          </div>
          <div className="space-y-1">
            <div className="flex justify-between">
              <span className="text-foreground-muted">Party Document:</span>
              <span className="font-mono font-medium">
                {data.party_doc_type
                  ? `${data.party_doc_type}: ${data.party_doc_no || 'N/A'}`
                  : 'None'}
              </span>
            </div>
            {data.party_doc_date && (
              <div className="flex justify-between">
                <span className="text-foreground-muted">Party Doc Date:</span>
                <span className="font-mono">{data.party_doc_date}</span>
              </div>
            )}
            <div className="flex justify-between">
              <span className="text-foreground-muted">GST Portal Status:</span>
              <span className="font-semibold text-ink-800">{data.gst_portal_status || 'N/A'}</span>
            </div>
            {data.gst_return_period && (
              <div className="flex justify-between">
                <span className="text-foreground-muted">GST Return Period:</span>
                <span className="font-mono">{data.gst_return_period}</span>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Line Items Table */}
      <div
        className="mb-6 overflow-x-auto"
        tabIndex={0}
        role="region"
        aria-label="Credit note lines"
      >
        <table className="w-full border-collapse border border-border-strong text-left tabular-nums">
          <thead>
            <tr className="bg-sunken text-[10px] uppercase tracking-wider text-ink-700">
              <th className="border border-border-strong p-2 text-center w-8">#</th>
              <th className="border border-border-strong p-2">Item Description / SKU</th>
              <th className="border border-border-strong p-2 text-right w-16">Qty</th>
              <th className="border border-border-strong p-2 text-right w-20">Rate</th>
              <th className="border border-border-strong p-2 text-right w-24">Taxable Value</th>
              {hasIgst ? (
                <th className="border border-border-strong p-2 text-right w-20">IGST</th>
              ) : (
                <>
                  <th className="border border-border-strong p-2 text-right w-16">CGST</th>
                  <th className="border border-border-strong p-2 text-right w-16">SGST</th>
                </>
              )}
              <th className="border border-border-strong p-2 text-right w-24">Total (₹)</th>
            </tr>
          </thead>
          <tbody>
            {data.lines.map((line, idx: number) => (
              <tr key={idx} className="border-b border-border">
                <td className="border border-border-strong p-2 text-center font-mono">
                  {line.line_no}
                </td>
                <td className="border border-border-strong p-2">
                  <div className="font-semibold text-ink-950">{line.product_name}</div>
                  <div className="text-[10px] text-foreground-muted font-mono">
                    Code: {line.product_code}
                  </div>
                  {line.rate_verified_doc && (
                    <div className="text-[9px] text-foreground-muted">
                      Ref: {line.rate_verified_doc}
                    </div>
                  )}
                </td>
                <td className="border border-border-strong p-2 text-right font-mono font-medium">
                  {line.qty}
                </td>
                <td className="border border-border-strong p-2 text-right font-mono">
                  ₹{inr(line.rate)}
                </td>
                <td className="border border-border-strong p-2 text-right font-mono font-medium">
                  ₹{inr(line.taxable_amount)}
                </td>
                {hasIgst ? (
                  <td className="border border-border-strong p-2 text-right font-mono">
                    ₹{inr(line.igst_amount)}
                  </td>
                ) : (
                  <>
                    <td className="border border-border-strong p-2 text-right font-mono">
                      ₹{inr(line.cgst_amount)}
                    </td>
                    <td className="border border-border-strong p-2 text-right font-mono">
                      ₹{inr(line.sgst_amount)}
                    </td>
                  </>
                )}
                <td className="border border-border-strong p-2 text-right font-mono font-bold text-ink-950">
                  ₹{inr(line.total_amount)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Totals + GST breakdown + signatures stay together on the last page (print-keep). */}
      <div className="print-keep">
        {/* Valuation & Totals Breakdown */}
        <div className="print-keep mb-8 flex justify-end">
          <div className="w-full max-w-72 space-y-1.5 rounded-xs border border-border-strong p-3 text-xs tabular-nums">
            <div className="flex justify-between">
              <span className="text-ink-700">Taxable Value:</span>
              <span className="font-mono font-medium">₹{inr(data.taxable_value)}</span>
            </div>
            {hasIgst ? (
              <div className="flex justify-between">
                <span className="text-ink-700">IGST Amount:</span>
                <span className="font-mono">₹{inr(data.igst_amount)}</span>
              </div>
            ) : (
              <>
                <div className="flex justify-between">
                  <span className="text-ink-700">CGST Amount:</span>
                  <span className="font-mono">₹{inr(data.cgst_amount)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-ink-700">SGST Amount:</span>
                  <span className="font-mono">₹{inr(data.sgst_amount)}</span>
                </div>
              </>
            )}
            <div className="border-t border-border-strong pt-1.5 flex justify-between font-bold text-sm text-ink-950">
              <span>Total Value:</span>
              <span className="font-mono">₹{inr(data.total_value)}</span>
            </div>
          </div>
        </div>

        {/* Signatures */}
        <div className="print-keep grid grid-cols-2 gap-8 border-t border-border-strong pt-8 text-center">
          {data.signature_blocks.length >= 2 ? (
            data.signature_blocks.map((sig, sIdx) => (
              <div key={sIdx} className="space-y-12">
                <div className="text-foreground-muted font-medium">{sig.label}</div>
                <div className="border-t border-dashed border-border-strong pt-1">
                  <div className="font-bold text-ink-950 min-h-[1.25rem]">{sig.name}</div>
                  <div className="text-[10px] text-foreground-muted">{sig.role}</div>
                </div>
              </div>
            ))
          ) : (
            <>
              <div className="space-y-12">
                <div className="text-foreground-muted font-medium">Prepared & Verified By</div>
                <div className="border-t border-dashed border-border-strong pt-1">
                  <div className="font-bold text-ink-950">Accounts Department</div>
                  <div className="text-[10px] text-foreground-muted">
                    Commercial / Accounts Signatory
                  </div>
                </div>
              </div>
              <div className="space-y-12">
                <div className="text-foreground-muted font-medium">Authorised Signatory</div>
                <div className="border-t border-dashed border-border-strong pt-1">
                  <div className="font-bold text-ink-950">Commercial Authority</div>
                  <div className="text-[10px] text-foreground-muted">
                    Replacement Management System
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </DocumentLayout>
  );
}
