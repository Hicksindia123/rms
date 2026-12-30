import { apiRequest } from '@/lib/api/client';

import type {
  CreatePayload,
  CreateResult,
  EntryCorrection,
  EcomReturn,
  EntryCheck,
  FormConfig,
  Media,
  MediaIn,
  MediaKind,
  MediaUpload,
  OrderMatch,
  PortalCheckQueue,
  ReportCheckResult,
  ProductLookup,
  ResolutionIn,
  FollowUpIn,
  RefundList,
  ReturnList,
  ReturnStatus,
  TicketQueue,
  TicketResponseIn,
} from './types';

const base = '/ecommerce-returns';
const one = (id: string) => `${base}/${encodeURIComponent(id)}`;
const media = (id: string, mediaId: string) => `${one(id)}/media/${encodeURIComponent(mediaId)}`;
const ticket = (id: string) => `/ecommerce-tickets/${encodeURIComponent(id)}`;

/** DEC-73. All business data flows through FastAPI (rule h). */
export const ecomApi = {
  formConfig: () => apiRequest<FormConfig>(`${base}/form-config`),
  products: (q: string) =>
    apiRequest<ProductLookup[]>(`${base}/lookups/products`, { query: { q: q.trim() || null } }),
  orderCheck: (platformCode: string, orderId: string) =>
    apiRequest<OrderMatch[]>(`${base}/order-check`, {
      query: { platform_code: platformCode, order_id: orderId },
    }),

  /** DRAFT + one signed upload per file. Idempotency-Key (G-16 pattern). */
  create: (payload: CreatePayload, idempotencyKey: string) =>
    apiRequest<CreateResult>(base, { method: 'POST', body: payload, idempotencyKey }),
  addMedia: (id: string, kind: MediaKind, file: MediaIn) =>
    apiRequest<MediaUpload>(`${one(id)}/media`, {
      method: 'POST',
      body: file,
      query: { kind },
    }),
  uploadUrl: (id: string, mediaId: string) =>
    apiRequest<MediaUpload>(`${media(id, mediaId)}/upload-url`, { method: 'POST' }),
  confirm: (id: string, mediaId: string, objectPath: string) =>
    apiRequest<Media>(`${media(id, mediaId)}/confirm`, {
      method: 'POST',
      body: { object_path: objectPath },
    }),
  discard: (id: string, mediaId: string) =>
    apiRequest<Media>(`${media(id, mediaId)}/discard`, { method: 'POST' }),
  submit: (id: string, idempotencyKey: string) =>
    apiRequest<EcomReturn>(`${one(id)}/submit`, { method: 'POST', idempotencyKey }),

  list: (q: string, status: ReturnStatus | '') =>
    apiRequest<ReturnList>(base, { query: { q: q.trim() || null, status: status || null } }),
  /** DEC-112: the gate entries compared with the imported reports (Admin). */
  entryCheck: () => apiRequest<EntryCheck>(`${base}/entry-check`),
  get: (id: string) => apiRequest<EcomReturn>(one(id)),
  downloadUrl: (mediaId: string) =>
    apiRequest<{ url: string; expires_in: number; mime_type: string }>(
      `${base}/media/${encodeURIComponent(mediaId)}/download-url`,
    ),
  /** DEC-116: the Admin corrects a wrong gate entry, with a reason. */
  correct: (id: string, body: EntryCorrection, idempotencyKey: string) =>
    apiRequest<EcomReturn>(`${one(id)}/correct`, { method: 'POST', body, idempotencyKey }),
  void: (id: string, reason: string, idempotencyKey: string) =>
    apiRequest<EcomReturn>(`${one(id)}/void`, {
      method: 'POST',
      body: { reason },
      idempotencyKey,
    }),

  tickets: (state: 'OPEN' | 'CLOSED' | 'ALL') =>
    apiRequest<TicketQueue>('/ecommerce-tickets', { query: { state } }),
  raise: (ticketId: string, idempotencyKey: string) =>
    apiRequest<EcomReturn>(`${ticket(ticketId)}/raise`, { method: 'POST', idempotencyKey }),
  respond: (ticketId: string, body: TicketResponseIn, idempotencyKey: string) =>
    apiRequest<EcomReturn>(`${ticket(ticketId)}/response`, {
      method: 'POST',
      body,
      idempotencyKey,
    }),
  /** DEC-76: closing carries the portal resolution (Free Replacement / Refund + qty). */
  close: (ticketId: string, body: ResolutionIn, idempotencyKey: string) =>
    apiRequest<EcomReturn>(`${ticket(ticketId)}/close`, {
      method: 'POST',
      body,
      idempotencyKey,
    }),
  followUp: (ticketId: string, body: FollowUpIn, idempotencyKey: string) =>
    apiRequest<EcomReturn>(`${ticket(ticketId)}/follow-up`, {
      method: 'POST',
      body,
      idempotencyKey,
    }),
  portalChecks: () => apiRequest<PortalCheckQueue>('/ecommerce-tickets/portal-checks'),
  portalCheckFromReports: (idempotencyKey: string) =>
    apiRequest<ReportCheckResult>('/ecommerce-tickets/portal-checks/from-reports', {
      method: 'POST',
      idempotencyKey,
    }),
  portalCheck: (returnId: string, body: ResolutionIn, idempotencyKey: string) =>
    apiRequest<EcomReturn>(`/ecommerce-tickets/portal-checks/${encodeURIComponent(returnId)}`, {
      method: 'POST',
      body,
      idempotencyKey,
    }),
};

const settle = '/ecommerce-settlement';

/** DEC-102: refund credit notes. The goods: handover.ts (DEC-109). */
export const settlementApi = {
  /** The credit note itself: features/cn-reconciliation (CN Preparation Sheet, DEC-104). */
  refunds: (query: Record<string, string>) =>
    apiRequest<RefundList>(`${settle}/refunds`, { query }),
};
