/**
 * DEC-92 P5: read-only offline-return ledgers. Shapes mirror
 * backend/app/modules/offline_ledgers/schemas.py (grams arrive as decimal strings).
 */
import { apiRequest } from '@/lib/api/client';

export interface ItemTypeSummary {
  item_type_key: string;
  item_type_label: string;
  received_qty: number;
  fresh_qty: number;
  repaired_qty: number;
  not_repaired_qty: number;
  wastage_qty: number;
  mercury_pending_qty: number;
  mercury_sent_qty: number;
  mercury_received_qty: number;
  mercury_grams_extracted: string;
  mercury_grams_received: string;
}

export interface NotRepairedLine {
  receipt_line_id: string;
  gs_id: string;
  gs_no: string;
  line_no: number;
  product_name: string;
  item_type_label: string;
  store_name: string | null;
  quantity: number;
  outcome_label: string;
  received_at: string;
}

export interface WastageLine {
  source: 'RECEIPT' | 'ROUTING';
  source_id: string;
  gs_id: string;
  gs_no: string;
  line_no: number;
  product_name: string;
  item_type_label: string;
  quantity: number;
  reason: string;
  at: string;
}

export interface OfflineLedgers {
  summary: ItemTypeSummary[];
  notRepaired: NotRepairedLine[];
  wastage: WastageLine[];
}

export const offlineLedgersApi = {
  all: async (): Promise<OfflineLedgers> => {
    const [summary, notRepaired, wastage] = await Promise.all([
      apiRequest<{ item_types: ItemTypeSummary[] }>('/offline-ledgers/summary'),
      apiRequest<NotRepairedLine[]>('/offline-ledgers/not-repaired'),
      apiRequest<WastageLine[]>('/offline-ledgers/wastage'),
    ]);
    return { summary: summary.item_types, notRepaired, wastage };
  },
};
