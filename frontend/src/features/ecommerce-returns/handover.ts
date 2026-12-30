import { apiDownload, apiRequest } from '@/lib/api/client';

/** DEC-109: the E-Commerce goods of one date, moved as a whole. Labels come from the API. */
export type DayStatus =
  | 'AT_GATE'
  | 'ISSUED'
  | 'AT_TECHNICIAN'
  | 'CATEGORISED'
  | 'ISSUED_TO_STORE'
  | 'STORE_RECEIVED'
  | 'ADJUSTED';

export type HandoverDocument = 'GOODS_LIST' | 'TECHNICIAN_SLIP' | 'STORE_SLIP' | 'ADJUSTMENT_SLIP';

export interface Stage {
  code: DayStatus;
  label: string;
}

export interface Day {
  entry_date: string;
  handover_no: string | null;
  status: DayStatus;
  status_label: string;
  since: string | null;
  orders: number;
  qty: number;
  /** Different products: kept by the E-Commerce Executive (DEC-111). */
  held_qty: number;
  platform_qty: Record<string, number>;
  drafts: number;
  unanswered: number;
  cn_open: number;
  can_act: boolean;
}

export interface DayList {
  stages: Stage[];
  days: Day[];
}

export interface DayLine {
  id: string | null;
  line_no: number;
  product_id: string;
  product_code: string | null;
  product_name: string;
  platform_qty: Record<string, number>;
  qty: number;
  tech_received_qty: number | null;
  tech_note: string | null;
  good_qty: number | null;
  damaged_qty: number | null;
  vendor_qty: number | null;
  store_received_qty: number | null;
  store_note: string | null;
  refund_qty: number;
  replacement_qty: number;
  general_qty: number;
  open_qty: number;
  cn_qty: number;
  adjust_qty: number | null;
}

export interface HeldItem {
  return_id: string;
  return_no: string;
  platform_label: string;
  order_id: string;
  product_name: string;
  qty: number;
  status_label: string;
}

export interface DayDetail extends Day {
  lines: DayLine[];
  held: HeldItem[];
  steps: { status: DayStatus; label: string; at: string; by_name: string | null }[];
  adjust_note: string | null;
  result_labels: Record<string, string>;
  documents: HandoverDocument[];
}

export type Step =
  'issue' | 'receive' | 'categorise' | 'issue-to-store' | 'store-receive' | 'adjust';

export type StepBody =
  | { lines: { line_id: string; qty: number; note: string | null }[] }
  | { lines: { line_id: string; good_qty: number; damaged_qty: number; vendor_qty: number }[] }
  | { note: string | null };

const base = '/ecommerce-handovers';

export const handoverApi = {
  days: (query: { date_from: string; date_to: string; open_only: boolean }) =>
    apiRequest<DayList>(base, {
      query: {
        date_from: query.date_from || undefined,
        date_to: query.date_to || undefined,
        open_only: query.open_only,
      },
    }),
  day: (date: string) => apiRequest<DayDetail>(`${base}/${encodeURIComponent(date)}`),
  /** Every step moves the whole date and stock with it: Idempotency-Key (G-16). */
  step: (date: string, step: Step, body: StepBody | undefined, idempotencyKey: string) =>
    apiRequest<DayDetail>(`${base}/${encodeURIComponent(date)}/${step}`, {
      method: 'POST',
      ...(body ? { body } : {}),
      idempotencyKey,
    }),
  pdf: (date: string, document: HandoverDocument) =>
    apiDownload(
      `${base}/${encodeURIComponent(date)}/pdf`,
      { document },
      `${document.toLowerCase().replace(/_/g, '-')}-${date}.pdf`,
    ),
};
