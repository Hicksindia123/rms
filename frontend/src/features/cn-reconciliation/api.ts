import { apiRequest, type ApiRequestOptions } from '@/lib/api/client';

import type {
  CnList,
  GpNames,
  ImportBatch,
  ImportHistory,
  ImportIssues,
  ListingChoiceIn,
  Listings,
  Marketplace,
  MatchChoiceIn,
  Overview,
  Preparation,
  RateChoiceIn,
  ReturnMatch,
  ReviewList,
  ReviewSheet,
  SheetChoiceIn,
  SheetPreview,
} from './types';

const id = encodeURIComponent;
type Query = NonNullable<ApiRequestOptions['query']>;

/** DEC-104: Credit Note reconciliation. All business data flows through FastAPI (rule h). */
export const cnReviewApi = {
  list: (query: Query) => apiRequest<ReviewList>('/cn-review', { query }),
  sheet: (gsId: string) => apiRequest<ReviewSheet>(`/cn-review/${id(gsId)}`),
  chooseRate: (gsId: string, itemId: string, body: RateChoiceIn, idempotencyKey: string) =>
    apiRequest<ReviewSheet>(`/cn-review/${id(gsId)}/items/${id(itemId)}/rate`, {
      method: 'PUT',
      body,
      idempotencyKey,
    }),
  clearRate: (gsId: string, itemId: string, idempotencyKey: string) =>
    apiRequest<ReviewSheet>(`/cn-review/${id(gsId)}/items/${id(itemId)}/rate`, {
      method: 'DELETE',
      idempotencyKey,
    }),
  names: (kind: 'party' | 'product', q: string) =>
    apiRequest<GpNames>(`/cn-review/gp-names/${kind}`, { query: { q } }),
  mapName: (kind: 'party' | 'product', rmsId: string, key: string, idempotencyKey: string) =>
    apiRequest<GpNames>(`/cn-review/gp-names/${kind}`, {
      method: 'POST',
      body:
        kind === 'party'
          ? { party_id: rmsId, party_key: key }
          : { product_id: rmsId, product_key: key },
      idempotencyKey,
    }),
  issue: (
    gsId: string,
    body: { slip_id: string; cn_no: string; cn_date: string; expected_total: string },
    idempotencyKey: string,
  ) =>
    apiRequest<ReviewSheet>(`/cn-review/${id(gsId)}/issue`, {
      method: 'POST',
      body,
      idempotencyKey,
    }),
};

export const marketplaceApi = {
  history: () => apiRequest<ImportHistory>('/marketplace-imports'),
  issues: (batchId: string) =>
    apiRequest<ImportIssues>(`/marketplace-imports/${id(batchId)}/issues`),
  returnMatches: (query: Query) =>
    apiRequest<{ rows: ReturnMatch[] }>('/marketplace-imports/return-matches', { query }),
  upload: (marketplace: Marketplace, file: File, idempotencyKey: string) =>
    apiRequest<ImportBatch>(`/marketplace-imports/${marketplace}`, {
      method: 'POST',
      query: { file_name: file.name },
      file,
      idempotencyKey,
    }),
};

const refund = (returnId: string) => `/ecommerce-settlement/refunds/${id(returnId)}`;

export const refundCnApi = {
  /** DEC-115: the orders of one date that wait for a credit note. */
  list: (entryDate: string) =>
    apiRequest<CnList>('/ecommerce-settlement/cn-list', {
      query: entryDate ? { entry_date: entryDate } : {},
    }),
  issueList: (
    body: {
      entry_date: string;
      cn_date: string;
      lines: { return_id: string; cn_no: string; expected_total: string }[];
    },
    idempotencyKey: string,
  ) =>
    apiRequest<CnList>('/ecommerce-settlement/cn-list', { method: 'POST', body, idempotencyKey }),
  sheet: (returnId: string) => apiRequest<Preparation>(refund(returnId)),
  chooseMatch: (returnId: string, itemId: string, body: MatchChoiceIn, idempotencyKey: string) =>
    apiRequest<Preparation>(`${refund(returnId)}/items/${id(itemId)}/match`, {
      method: 'PUT',
      body,
      idempotencyKey,
    }),
  clearMatch: (returnId: string, itemId: string, idempotencyKey: string) =>
    apiRequest<Preparation>(`${refund(returnId)}/items/${id(itemId)}/match`, {
      method: 'DELETE',
      idempotencyKey,
    }),
  confirmListing: (
    returnId: string,
    rowId: string,
    body: { product_id: string; pieces_per_unit: number },
    idempotencyKey: string,
  ) =>
    apiRequest<Preparation>(`${refund(returnId)}/rows/${id(rowId)}/listing`, {
      method: 'PUT',
      body,
      idempotencyKey,
    }),
  issue: (
    returnId: string,
    body: { cn_no: string; cn_date: string; expected_total: string; remarks: string | null },
    idempotencyKey: string,
  ) =>
    apiRequest<Preparation>(`${refund(returnId)}/credit-note`, {
      method: 'POST',
      body,
      idempotencyKey,
    }),
};

const LISTINGS = '/ecommerce-settlement/listings';

/** DEC-106: which RMS product each marketplace listing is. */
export const listingsApi = {
  list: () => apiRequest<Listings>(LISTINGS),
  autoMatch: (idempotencyKey: string) =>
    apiRequest<Listings>(`${LISTINGS}/auto-match`, { method: 'POST', idempotencyKey }),
  choose: (body: ListingChoiceIn, idempotencyKey: string) =>
    apiRequest<Listings>(LISTINGS, { method: 'PUT', body, idempotencyKey }),
  /** Reads the mapping sheet; saves nothing. */
  previewSheet: (file: File) =>
    apiRequest<SheetPreview>(`${LISTINGS}/sheet`, { method: 'POST', file }),
  saveSheet: (rows: SheetChoiceIn[], idempotencyKey: string) =>
    apiRequest<Listings>(`${LISTINGS}/sheet/save`, {
      method: 'POST',
      body: { rows },
      idempotencyKey,
    }),
};

export const cnOverviewApi = {
  get: (query: Query) => apiRequest<Overview>('/cn-overview', { query }),
};
