/**
 * DEC-93 Party Invoice Finder. Shapes mirror backend/app/modules/invoice_finder/schemas.py.
 * Rates, quantities and amounts are decimal strings (exact); see ./money.ts.
 */
import { apiRequest } from '@/lib/api/client';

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
  importCsv: (fileName: string, csvText: string, idempotencyKey: string) =>
    apiRequest<ImportResult>('/invoice-finder/import', {
      method: 'POST',
      body: { file_name: fileName, csv_text: csvText },
      idempotencyKey,
    }),
};
