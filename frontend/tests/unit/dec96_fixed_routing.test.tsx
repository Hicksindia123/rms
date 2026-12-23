/**
 * DEC-96: a system rule fixes the department (and reason) of a condition. The store routing grid
 * then offers only that department, marks it "Fixed by system rule" and locks the reason; the
 * route request carries it. Backend-shaped payloads; only the HTTP layer is mocked.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const apiRequest = vi.fn<(path: string, options?: Record<string, unknown>) => Promise<unknown>>();
vi.mock('@/lib/api/client', () => ({
  apiRequest: (path: string, options?: Record<string, unknown>) => apiRequest(path, options),
  newIdempotencyKey: () => 'web-test-key',
  toApiError: (err: unknown) => ({
    message: err instanceof Error ? err.message : String(err),
    requestId: 'req-96',
  }),
}));

import { StoreRoutingGsPage } from '@/features/department-routing/StoreRoutingGsPage';

const RI = { id: 's-ri', code: 'RI', name: 'Intermediate Store RI' };
const DEPTS = [
  {
    field_id: 'd-tech',
    code: 'REPAIR',
    label: 'Technician',
    is_no_work: false,
    sub_reasons: [
      { code: 'REPAIR', label: 'Repair', books_mercury_ledger: false },
      { code: 'INSPECTION', label: 'Inspection', books_mercury_ledger: false },
    ],
  },
  { field_id: 'd-vendor', code: 'SEND_TO_VENDOR', label: 'Send To Vendor', is_no_work: false },
  { field_id: 'd-waste', code: 'WASTE_MANAGEMENT', label: 'Waste Management', is_no_work: false },
];

const VIEW = {
  gs_id: 'gs-1',
  gs_no: 'GS/2026-27/0096',
  status: 'STORE_ACKNOWLEDGED',
  party_name: 'Acme Pharma',
  station_name: 'Agra',
  stores: [
    {
      store_id: RI.id,
      store_code: RI.code,
      store_name: RI.name,
      total_qty: 3,
      unrouted_qty: 3,
      at_dept_qty: 0,
      no_work_qty: 0,
      status: 'ROUTING_PENDING',
      is_mine: true,
    },
  ],
  items: [
    {
      item_id: 'i-1',
      line_no: 1,
      item_name: 'NEB-217 COMPRESSURE NEBULIZER',
      sku_code: 'ITM-00035',
      store: RI,
      is_mine: true,
      acknowledged: true,
      received_qty: 3,
      routable_qty: 3,
      at_departments_qty: 0,
      conditions: [
        {
          field_id: 'c-cur',
          field_code: 'COND_CURRENT_MODEL',
          field_label: 'Current Model',
          original_qty: 2,
          current_qty: 2,
          routable_qty: 2,
          default_department_field_id: 'd-vendor',
          fixed_department_field_id: 'd-vendor',
          fixed_sub_reason_code: null,
        },
        {
          field_id: 'c-old',
          field_code: 'COND_OLD_MODEL',
          field_label: 'Old Model',
          original_qty: 1,
          current_qty: 1,
          routable_qty: 1,
          default_department_field_id: 'd-tech',
          fixed_department_field_id: 'd-tech',
          fixed_sub_reason_code: 'REPAIR',
        },
      ],
      allowed_departments: DEPTS,
      routed: [],
      undoable_line_ids: [],
    },
  ],
  dins: [],
  can_route: true,
};

afterEach(() => {
  apiRequest.mockReset();
});

/** A quantity input of the routing grid (id = route-<item>|<condition>|<department>). */
function cell(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`no input ${id}`);
  return el;
}

describe('DEC-96 fixed routing', () => {
  it('offers only the fixed department and sends the fixed reason', async () => {
    apiRequest.mockImplementation((_path, options) => {
      if (options?.method === 'POST') {
        return Promise.resolve({
          gs_id: 'gs-1',
          gs_status: 'STORE_PROCESSING',
          store: { ...VIEW.stores[0], status: 'AT_DEPARTMENTS', unrouted_qty: 0 },
          dins: [],
        });
      }
      return Promise.resolve(VIEW);
    });
    render(
      <StoreRoutingGsPage gsId="gs-1" onBack={vi.fn()} onOpenGs={vi.fn()} onOpenPrint={vi.fn()} />,
    );
    await screen.findByText('Current Model');
    // Only the fixed departments: no Waste Management cell at all.
    expect(document.getElementById('route-i-1|c-cur|d-vendor')).not.toBeNull();
    expect(document.getElementById('route-i-1|c-cur|d-tech')).toBeNull();
    expect(document.getElementById('route-i-1|c-cur|d-waste')).toBeNull();
    expect(document.getElementById('route-i-1|c-old|d-tech')).not.toBeNull();
    expect(document.getElementById('route-i-1|c-old|d-vendor')).toBeNull();
    expect(screen.getAllByText('Fixed by system rule')).toHaveLength(2);

    fireEvent.change(cell('route-i-1|c-cur|d-vendor'), {
      target: { value: '2' },
    });
    fireEvent.change(cell('route-i-1|c-old|d-tech'), {
      target: { value: '1' },
    });
    const reason = screen.getByLabelText('Reason for Technician');
    expect(reason).toBeDisabled();
    expect(reason).toHaveValue('REPAIR');
    expect(screen.queryByRole('option', { name: 'Inspection' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Save routing' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /Save & issue/ }));
    await waitFor(() => {
      expect(apiRequest.mock.calls.some(([, o]) => o?.method === 'POST')).toBe(true);
    });
    const post = apiRequest.mock.calls.find(([, o]) => o?.method === 'POST');
    expect((post?.[1]?.body as { lines: unknown[] }).lines).toEqual([
      {
        gs_item_id: 'i-1',
        source_bucket_field_id: 'c-cur',
        department_field_id: 'd-vendor',
        qty: 2,
      },
      {
        gs_item_id: 'i-1',
        source_bucket_field_id: 'c-old',
        department_field_id: 'd-tech',
        qty: 1,
        sub_reason_code: 'REPAIR',
      },
    ]);
  });
});
