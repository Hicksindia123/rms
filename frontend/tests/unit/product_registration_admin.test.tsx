/**
 * DEC-83: internal Product Registration screens (QR Codes, Carton Dispatch, Registrations).
 * Rendered from backend-shaped payloads (backend/app/modules/product_registration/schemas.py);
 * only the HTTP layer is mocked.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apiRequest = vi.fn<(path: string, options?: Record<string, unknown>) => Promise<unknown>>();
const apiDownload = vi.fn<(path: string, query: unknown, name: string) => Promise<void>>();
vi.mock('@/lib/api/client', () => ({
  apiRequest: (path: string, options?: Record<string, unknown>) => apiRequest(path, options),
  apiDownload: (path: string, query: unknown, name: string) => apiDownload(path, query, name),
  newIdempotencyKey: () => 'web-test-key',
  toApiError: (err: unknown) => ({
    message: err instanceof Error ? err.message : String(err),
    code: 'X',
    requestId: 'req-dec83',
  }),
}));

import { DialogProvider } from '@/components/ui';
import { entryPath } from '@/features/journey/screens';
import { QrBatchPage } from '@/features/product-registration/QrBatchPage';
import { QrCodesPage } from '@/features/product-registration/QrCodesPage';
import { QrDispatchNewPage } from '@/features/product-registration/QrDispatchPage';
import { RegistrationsPage } from '@/features/product-registration/RegistrationsPage';

const BATCH = {
  id: 'b-1',
  batch_no: 'QRB/2026-27/00001',
  product_id: 'p-1',
  product_code: 'DT-101',
  product_name: 'Digital Thermometer DT-101',
  units_per_carton: 1000,
  carton_count: 3,
  unit_count: 3000,
  first_carton_serial: 'C0000001',
  last_carton_serial: 'C0000003',
  status: 'ACTIVE',
  remarks: null,
  void_reason: null,
  voided_at: null,
  created_at: '2026-12-09T10:00:00Z',
  created_by_name: 'Priya Product',
  registered_units: 0,
  dispatched_cartons: 0,
};

const page = <T,>(items: T[]) => ({ items, total: items.length, page: 1, page_size: 20 });

beforeEach(() => {
  apiRequest.mockReset();
  apiDownload.mockReset();
});
afterEach(() => {
  cleanup();
});

describe('QR Codes', () => {
  it('lists batches and maps the menu screen keys', async () => {
    apiRequest.mockResolvedValue(page([BATCH]));
    const onOpen = vi.fn();
    render(
      <QrCodesPage view="batches" canCreate canConfigure onView={vi.fn()} onOpenBatch={onOpen} />,
    );
    fireEvent.click(await screen.findByText('QRB/2026-27/00001'));
    expect(onOpen).toHaveBeenCalledWith('b-1');
    expect(screen.getByText('3,000')).toBeTruthy();
    expect(entryPath({ code: 'QR_CODES', screen_key: 'qr-codes' })).toBe('/qr-codes');
    expect(entryPath({ code: 'QR_DISPATCH', screen_key: 'qr-dispatch' })).toBe('/qr-dispatch');
    expect(entryPath({ code: 'PRODUCT_REGISTRATIONS', screen_key: 'product-registrations' })).toBe(
      '/product-registrations',
    );
  });

  it('edits a pack size', async () => {
    apiRequest.mockImplementation((path: string) =>
      Promise.resolve(
        path === '/qr/pack-sizes'
          ? {
              ...page([
                {
                  product_id: 'p-1',
                  product_code: 'DT-101',
                  product_name: 'Digital Thermometer DT-101',
                  category_name: 'Thermometers',
                  is_active: true,
                  units_per_carton: null,
                  updated_at: null,
                },
              ]),
              page_size: 25,
            }
          : {},
      ),
    );
    render(
      <QrCodesPage
        view="pack-sizes"
        canCreate
        canConfigure
        onView={vi.fn()}
        onOpenBatch={vi.fn()}
      />,
    );
    expect(await screen.findByText('Not set')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Units per carton for DT-101'), {
      target: { value: '1000' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(apiRequest).toHaveBeenCalledWith('/qr/pack-sizes/p-1', {
        method: 'PUT',
        body: { units_per_carton: 1000 },
      });
    });
  });

  it('batch page downloads labels for a carton range', async () => {
    apiRequest.mockImplementation((path: string) =>
      Promise.resolve(
        path.endsWith('/cartons')
          ? [
              {
                id: 'c-1',
                carton_no: 1,
                serial_no: 'C0000001',
                token: 'ABCDEFGHJK',
                url: 'https://hicks.example/r/ABCDEFGHJK',
                status: 'ACTIVE',
                unit_count: 1000,
                registered_units: 0,
                dispatch_id: null,
                dispatch_no: null,
                party_name: null,
              },
            ]
          : BATCH,
      ),
    );
    apiDownload.mockResolvedValue(undefined);
    render(
      <DialogProvider>
        <QrBatchPage batchId="b-1" canCreate onBack={vi.fn()} />
      </DialogProvider>,
    );
    expect(await screen.findByText('C0000001 – C0000003')).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('1'), { target: { value: '2' } });
    fireEvent.change(screen.getByPlaceholderText('3'), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: /Unit labels \(PDF\)/ }));
    await waitFor(() => {
      expect(apiDownload).toHaveBeenCalledWith(
        '/qr/batches/b-1/labels/units',
        { carton_from: 2, carton_to: 3 },
        'QRB-2026-27-00001_unit_labels_cartons-2-3.pdf',
      );
    });
    fireEvent.change(screen.getByPlaceholderText('1'), { target: { value: '4' } });
    expect(screen.getByRole('alert').textContent).toContain('between 1 and 3');
    expect(screen.getByRole('button', { name: 'Void batch' })).toBeTruthy();
  });
});

describe('Carton Dispatch', () => {
  it('checks scanned cartons and blocks saving while one has a problem', async () => {
    apiRequest.mockImplementation((path: string, options?: Record<string, unknown>) => {
      if (path === '/qr/dispatch-doc-types')
        return Promise.resolve([
          { code: 'TAX_INVOICE', label: 'Tax Invoice' },
          { code: 'DELIVERY_CHALLAN', label: 'Delivery Challan' },
        ]);
      if (path === '/qr/dispatches/check') {
        const codes = (options?.body as { codes: string[] }).codes;
        return Promise.resolve(
          codes.map((c) =>
            c === 'C0000009'
              ? {
                  input: c,
                  ok: false,
                  carton_id: 'c-9',
                  serial_no: c,
                  product_code: 'DT-101',
                  product_name: 'DT',
                  unit_count: 1000,
                  problem: 'Already dispatched (QRD/2026-27/00001)',
                }
              : {
                  input: c,
                  ok: true,
                  carton_id: 'c-1',
                  serial_no: 'C0000001',
                  product_code: 'DT-101',
                  product_name: 'DT',
                  unit_count: 1000,
                  problem: null,
                },
          ),
        );
      }
      return Promise.resolve([]);
    });
    render(<QrDispatchNewPage onBack={vi.fn()} onCreated={vi.fn()} />);
    const scan = await screen.findByLabelText('Scan carton QR or type serials');
    fireEvent.change(scan, { target: { value: 'https://hicks.example/r/ABCDEFGHJK C0000009' } });
    fireEvent.submit(scan.closest('form') as HTMLFormElement);
    const list = await screen.findByRole('list', { name: 'Cartons in this dispatch' });
    expect(within(list).getByText('Already dispatched (QRD/2026-27/00001)')).toBeTruthy();
    expect(screen.getByText(/remove 1 carton\(s\) with a problem/)).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save dispatch' }).disabled).toBe(
      true,
    );
  });
});

describe('Product Registrations', () => {
  it('shows totals, counts by state, and filters the list from a count row', async () => {
    apiRequest.mockImplementation((path: string, options?: Record<string, unknown>) => {
      if (path === '/product-registrations/overview')
        return Promise.resolve({
          registrations: 12,
          customers: 9,
          units_generated: 3000,
          units_registered: 12,
          cartons_dispatched: 2,
          registrations_last_30_days: 5,
        });
      if (path === '/product-registrations/summary')
        return Promise.resolve([
          { key: 's-tn', label: 'Tamil Nadu', sublabel: null, registrations: 8, customers: 6 },
          { key: 's-ka', label: 'Karnataka', sublabel: null, registrations: 4, customers: 3 },
        ]);
      if (path === '/product-registrations')
        return Promise.resolve({
          ...page([
            {
              id: 'r-1',
              registration_no: 'PR/2026-27/000001',
              created_at: '2026-12-09T10:00:00Z',
              product_id: 'p-1',
              product_code: 'DT-101',
              product_name: 'Digital Thermometer DT-101',
              unit_serial: 'C0000001-0001',
              carton_serial: 'C0000001',
              customer_id: 'cu-1',
              full_name: 'Ravi Kumar',
              mobile: '98*****210',
              state_name: 'Tamil Nadu',
              district_name: 'Chennai',
              party_name: 'Sri Distributors',
              language: 'ta',
            },
          ]),
          query: options?.query,
        });
      return Promise.resolve(page([]));
    });
    render(<RegistrationsPage canExport={false} />);
    expect(await screen.findByText('0.4 %')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Export CSV/ })).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'By state' }));
    fireEvent.click(await screen.findByText('Tamil Nadu'));
    // A state row opens its districts, filtered by that state.
    await waitFor(() => {
      expect(apiRequest).toHaveBeenCalledWith('/product-registrations/summary', {
        query: { state_id: 's-tn', group: 'district' },
      });
    });
    expect(screen.getByRole('button', { name: 'Remove filter Tamil Nadu' })).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Registrations' }));
    expect(await screen.findByText('Ravi Kumar')).toBeTruthy();
    expect(screen.getByText('98*****210')).toBeTruthy();
    expect(apiRequest).toHaveBeenCalledWith('/product-registrations', {
      query: { state_id: 's-tn', page: 1, page_size: 25 },
    });
  });
});
