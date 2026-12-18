/**
 * DEC-92 P4: the mercury extraction ledger. Shapes mirror
 * backend/app/modules/mercury_ledger/schemas.py (grams arrive as decimal strings).
 */
import { apiRequest } from '@/lib/api/client';

export interface MercuryItemType {
  item_type_key: string;
  item_type_label: string;
  pending_qty: number;
  sent_qty: number;
  received_qty: number;
  grams_extracted: string;
  grams_received: string;
  can_send: boolean;
}

export interface MercuryBatch {
  id: string;
  batch_no: string;
  item_type_key: string;
  item_type_label: string;
  qty: number;
  status: 'SENT' | 'ACKNOWLEDGED' | 'RECEIVED';
  sent_by_name: string | null;
  sent_at: string;
  acknowledged_by_name: string | null;
  acknowledged_at: string | null;
  grams_extracted: string | null;
  received_by_name: string | null;
  received_at: string | null;
  grams_received: string | null;
  remarks: string | null;
  can_acknowledge: boolean;
  can_receive: boolean;
}

export interface MercuryLedger {
  threshold: number;
  item_types: MercuryItemType[];
  batches: MercuryBatch[];
  pending_qty: number;
  sent_qty: number;
  received_qty: number;
  grams_extracted: string;
  grams_received: string;
}

export const mercuryLedgerApi = {
  get: () => apiRequest<MercuryLedger>('/mercury-ledger'),

  send: (itemTypeKey: string, idempotencyKey: string) =>
    apiRequest<MercuryLedger>('/mercury-ledger/batches', {
      method: 'POST',
      body: { item_type_key: itemTypeKey },
      idempotencyKey,
    }),

  acknowledge: (batchId: string, grams: string, idempotencyKey: string) =>
    apiRequest<MercuryLedger>(
      `/mercury-ledger/batches/${encodeURIComponent(batchId)}/acknowledge`,
      { method: 'POST', body: { grams_extracted: grams }, idempotencyKey },
    ),

  receive: (batchId: string, grams: string, idempotencyKey: string) =>
    apiRequest<MercuryLedger>(`/mercury-ledger/batches/${encodeURIComponent(batchId)}/receive`, {
      method: 'POST',
      body: { grams_received: grams },
      idempotencyKey,
    }),
};
