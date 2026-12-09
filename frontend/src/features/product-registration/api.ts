import { apiDownload, apiRequest, newIdempotencyKey } from '@/lib/api/client';

import type {
  Batch,
  BatchStatus,
  Carton,
  CartonCheckRow,
  Customer,
  Dispatch,
  DispatchCreateIn,
  DocType,
  LookupResult,
  Overview,
  PackSize,
  PackSizeImportResult,
  Page,
  Party,
  Registration,
  RegistrationFilters,
  SummaryGroup,
  SummaryRow,
} from './types';

type Query = Record<string, string | number | boolean | undefined>;

function clean(q: Query): Query {
  return Object.fromEntries(Object.entries(q).filter(([, v]) => v !== undefined && v !== ''));
}

/** DEC-83: internal Product Registration API (QR codes, carton dispatch, registrations). */
export const qrApi = {
  packSizes: (q: { q?: string; missing_only?: boolean; page?: number; page_size?: number }) =>
    apiRequest<Page<PackSize>>('/qr/pack-sizes', { query: clean(q) }),
  setPackSize: (productId: string, units: number) =>
    apiRequest<PackSize>(`/qr/pack-sizes/${productId}`, {
      method: 'PUT',
      body: { units_per_carton: units },
    }),
  downloadTemplate: () =>
    apiDownload('/qr/pack-sizes/template', undefined, 'pack_sizes_template.xlsx'),
  importPackSizes: (fileName: string, contentBase64: string, dryRun: boolean) =>
    apiRequest<PackSizeImportResult>('/qr/pack-sizes/import', {
      method: 'POST',
      body: { file_name: fileName, content_base64: contentBase64, dry_run: dryRun },
    }),

  batches: (q: { q?: string; status?: BatchStatus; page?: number; page_size?: number }) =>
    apiRequest<Page<Batch>>('/qr/batches', { query: clean(q) }),
  batch: (id: string) => apiRequest<Batch>(`/qr/batches/${id}`),
  cartons: (id: string) => apiRequest<Carton[]>(`/qr/batches/${id}/cartons`),
  createBatch: (body: {
    product_id: string;
    cartons: number;
    units_per_carton: number;
    remarks?: string;
  }) =>
    apiRequest<Batch>('/qr/batches', {
      method: 'POST',
      body,
      idempotencyKey: newIdempotencyKey(),
    }),
  voidBatch: (id: string, reason: string) =>
    apiRequest<Batch>(`/qr/batches/${id}/void`, { method: 'POST', body: { reason } }),
  downloadUnitLabels: (batch: Batch, range?: { from: number; to: number }) =>
    apiDownload(
      `/qr/batches/${batch.id}/labels/units`,
      range ? { carton_from: range.from, carton_to: range.to } : undefined,
      `${batch.batch_no.replace(/\//g, '-')}_unit_labels${range ? `_cartons-${String(range.from)}-${String(range.to)}` : ''}.pdf`,
    ),
  downloadCartonLabels: (batch: Batch) =>
    apiDownload(
      `/qr/batches/${batch.id}/labels/cartons`,
      undefined,
      `${batch.batch_no.replace(/\//g, '-')}_carton_labels.pdf`,
    ),
  downloadCodes: (batch: Batch) =>
    apiDownload(
      `/qr/batches/${batch.id}/codes.csv`,
      undefined,
      `${batch.batch_no.replace(/\//g, '-')}_codes.csv`,
    ),
  lookup: (code: string) => apiRequest<LookupResult>('/qr/lookup', { query: { code } }),

  parties: (q: string) => apiRequest<Party[]>('/qr/parties', { query: { q } }),
  docTypes: () => apiRequest<DocType[]>('/qr/dispatch-doc-types'),
  checkCartons: (codes: string[]) =>
    apiRequest<CartonCheckRow[]>('/qr/dispatches/check', { method: 'POST', body: { codes } }),
  createDispatch: (body: DispatchCreateIn) =>
    apiRequest<Dispatch>('/qr/dispatches', {
      method: 'POST',
      body,
      idempotencyKey: newIdempotencyKey(),
    }),
  dispatches: (q: { q?: string; status?: string; page?: number; page_size?: number }) =>
    apiRequest<Page<Dispatch>>('/qr/dispatches', { query: clean(q) }),
  dispatch: (id: string) => apiRequest<Dispatch>(`/qr/dispatches/${id}`),
  cancelDispatch: (id: string, reason: string) =>
    apiRequest<Dispatch>(`/qr/dispatches/${id}/cancel`, { method: 'POST', body: { reason } }),
};

export const registrationsApi = {
  list: (f: RegistrationFilters, page: number, pageSize = 25) =>
    apiRequest<Page<Registration>>('/product-registrations', {
      query: clean({ ...f, page, page_size: pageSize }),
    }),
  customers: (f: { q?: string; state_id?: string; district_id?: string }, page: number) =>
    apiRequest<Page<Customer>>('/product-registrations/customers', {
      query: clean({ ...f, page, page_size: 25 }),
    }),
  summary: (group: SummaryGroup, f: RegistrationFilters) =>
    apiRequest<SummaryRow[]>('/product-registrations/summary', { query: clean({ ...f, group }) }),
  overview: () => apiRequest<Overview>('/product-registrations/overview'),
  exportCsv: (f: RegistrationFilters) =>
    apiDownload(
      '/product-registrations/export.csv',
      clean({ ...f }),
      `product_registrations_${new Date().toISOString().slice(0, 10)}.csv`,
    ),
};

/** Read a picked file as base64 (without the data-URL prefix). */
export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => {
      reject(reader.error ?? new Error('Could not read the file'));
    };
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      resolve(result.slice(result.indexOf(',') + 1));
    };
    reader.readAsDataURL(file);
  });
}
