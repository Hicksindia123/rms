/**
 * DEC-93 Party Invoice Finder. Shapes mirror backend/app/modules/invoice_finder/schemas.py.
 * Rates, quantities and amounts are decimal strings (exact); see ./money.ts.
 */
import { apiDownload, apiRequest } from '@/lib/api/client';

export interface RejectedRow {
  row: number;
  reason: string;
}

export interface Dataset {
  import_id: string;
  source: 'GOOGLE_SHEET' | 'CSV_UPLOAD';
  source_ref: string;
  imported_at: string;
  imported_by_name: string | null;
  rows_read: number;
  lines_imported: number;
  rows_rejected: number;
  party_count: number;
  invoice_count: number;
  issue_counts: Record<string, number>;
  rejected_sample: RejectedRow[];
}

export interface FinderStatus {
  dataset: Dataset | null;
  sheet_configured: boolean;
  sheet_name: string | null;
}

export interface Party {
  party_key: string;
  party_name: string;
  name_variants: string[];
  invoice_count: number;
  line_count: number;
  first_bill_date: string;
  last_bill_date: string;
}

export interface InvoiceLine {
  line_key: string;
  source_row: number;
  product_name: string;
  quantity: string;
  rate: string | null;
  discount_pct: string | null;
  line_value: string | null;
  flags: string[];
  /** GST % of the product in the bill's GST period; null = not known. */
  gst_pct: string | null;
  /** BILL = this bill's Bill Amount shows it, LEARNED = other bills, MANUAL = set by Accounts. */
  gst_basis: 'BILL' | 'LEARNED' | 'MANUAL' | null;
}

export interface Invoice {
  bill_no: string;
  bill_date: string;
  bill_amount: string | null;
  lines_value_total: string | null;
  flags: string[];
  other_parties: string[];
  lines: InvoiceLine[];
}

export interface PartyInvoices {
  party: Party;
  invoices: Invoice[];
  line_count: number;
  truncated: boolean;
  dataset_imported_at: string;
}

export interface ImportResult {
  dataset: Dataset;
  unchanged: boolean;
}

export interface GstPeriod {
  start: string | null;
  next_start: string | null;
}

export interface GstRateRow {
  product_key: string;
  product_name: string;
  period_start: string | null;
  line_count: number;
  learned_pct: string | null;
  manual_pct: string | null;
  manual_updated_at: string | null;
  manual_updated_by_name: string | null;
}

export interface GstRates {
  periods: GstPeriod[];
  rates: GstRateRow[];
}

export interface GstRateInput {
  product_key: string;
  period_start: string | null;
  /** '' removes the manual rate. */
  gst_pct: string;
}

// --- DEC-97 calculation sheets + credit notes ----------------------------------------------------

export interface CalcSheetLine {
  line_no: number;
  line_key: string;
  bill_no: string;
  bill_date: string;
  product_name: string;
  invoice_qty: string;
  cn_qty: number;
  rate: string;
  discount_pct: string | null;
  net_rate: string;
  taxable_amount: string;
  gst_pct: string | null;
  gst_basis: 'BILL' | 'LEARNED' | 'MANUAL' | null;
  gst_amount: string | null;
  total_amount: string;
  qty_above_invoice: boolean;
}

export interface CreditNote {
  id: string;
  sheet_id: string;
  sheet_no: string;
  party_name: string;
  cn_no: string;
  cn_date: string;
  sheet_value: string;
  cn_value: string;
  is_value_modified: boolean;
  value_difference: string;
  override_reason: string | null;
  created_at: string;
  created_by_name: string | null;
}

export interface CalcSheet {
  id: string;
  sheet_no: string;
  party_key: string;
  party_name: string;
  line_count: number;
  total_qty: number;
  taxable_amount: string;
  gst_amount: string;
  total_amount: string;
  gst_missing_lines: number;
  remarks: string | null;
  created_at: string;
  created_by_name: string | null;
  dataset_imported_at: string;
  /** Empty in the party's list; filled when one sheet is read. */
  lines: CalcSheetLine[];
  credit_note: CreditNote | null;
}

export interface CreditNoteInput {
  cn_no: string;
  cn_date: string;
  cn_value: string;
  reason: string | null;
}

export const invoiceFinderApi = {
  status: () => apiRequest<FinderStatus>('/invoice-finder/status'),
  parties: (q: string) =>
    apiRequest<{ parties: Party[] }>('/invoice-finder/parties', { query: { q, limit: 20 } }),
  partyInvoices: (partyKey: string) =>
    apiRequest<PartyInvoices>('/invoice-finder/party-invoices', {
      query: { party_key: partyKey },
    }),
  refresh: (idempotencyKey: string) =>
    apiRequest<ImportResult>('/invoice-finder/refresh', { method: 'POST', idempotencyKey }),
  gstRates: () => apiRequest<GstRates>('/invoice-finder/gst-rates'),
  saveGstRates: (rates: GstRateInput[], idempotencyKey: string) =>
    apiRequest<GstRates>('/invoice-finder/gst-rates', {
      method: 'PUT',
      body: { rates },
      idempotencyKey,
    }),
  /** DEC-97: the party's calculation sheets (newest first, without lines). */
  partySheets: (partyKey: string) =>
    apiRequest<{ sheets: CalcSheet[] }>('/invoice-finder/calc-sheets', {
      query: { party_key: partyKey },
    }),
  sheet: (id: string) =>
    apiRequest<CalcSheet>(`/invoice-finder/calc-sheets/${encodeURIComponent(id)}`),
  /** The server recomputes every amount from the invoice data (Idempotency-Key). */
  createSheet: (
    partyKey: string,
    lines: Array<{ line_key: string; cn_qty: number }>,
    remarks: string | null,
    idempotencyKey: string,
  ) =>
    apiRequest<CalcSheet>('/invoice-finder/calc-sheets', {
      method: 'POST',
      body: { party_key: partyKey, lines, remarks },
      idempotencyKey,
    }),
  sheetPdf: (sheet: Pick<CalcSheet, 'id' | 'sheet_no'>) =>
    apiDownload(
      `/invoice-finder/calc-sheets/${encodeURIComponent(sheet.id)}/pdf`,
      undefined,
      `${sheet.sheet_no.replace(/\//g, '-')}.pdf`,
    ),
  issueCreditNote: (sheetId: string, body: CreditNoteInput, idempotencyKey: string) =>
    apiRequest<CalcSheet>(
      `/invoice-finder/calc-sheets/${encodeURIComponent(sheetId)}/credit-note`,
      { method: 'POST', body, idempotencyKey },
    ),
  /** Admin Panel (config.view): credit notes from calculation sheets. */
  creditNotes: (modifiedOnly: boolean) =>
    apiRequest<{ credit_notes: CreditNote[]; modified_count: number }>(
      '/invoice-finder/credit-notes',
      { query: { modified_only: modifiedOnly, limit: 500 } },
    ),
  importCsv: (fileName: string, csvText: string, idempotencyKey: string) =>
    apiRequest<ImportResult>('/invoice-finder/import', {
      method: 'POST',
      body: { file_name: fileName, csv_text: csvText },
      idempotencyKey,
    }),
};
