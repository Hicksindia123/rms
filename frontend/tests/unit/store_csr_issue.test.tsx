/**
 * DEC-88: a Complete Sales Return at the Intermediate Store is not analysed; the store reviews its
 * pieces and issues every one of them to the store. Rendered from backend-shaped payloads
 * (backend/app/modules/final_actions/schemas.py StoreAnalysisGsOut); only the HTTP layer is mocked.
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const apiRequest = vi.fn<(path: string, options?: Record<string, unknown>) => Promise<unknown>>();
vi.mock('@/lib/api/client', () => ({
  apiRequest: (path: string, options?: Record<string, unknown>) => apiRequest(path, options),
  newIdempotencyKey: () => 'web-csr-key',
  toApiError: (err: unknown) => ({
    message: err instanceof Error ? err.message : String(err),
    requestId: 'req-dec88',
    status: 409,
  }),
}));

import { StoreAnalysisGsPage } from '@/features/store-analysis/StoreAnalysisGsPage';

const store = (code: string, status: 'NOT_READY' | 'PENDING' | 'SUBMITTED', mine: boolean) => ({
  store_id: `st-${code}`,
  store_code: code,
  store_name: `${code} Store`,
  routing_status: status === 'NOT_READY' ? 'AWAITING_ACKNOWLEDGEMENT' : 'READY_FOR_ANALYSIS',
  analysis_status: status,
  submitted_at: status === 'SUBMITTED' ? '2026-12-12T10:00:00Z' : null,
  submitted_by_name: status === 'SUBMITTED' ? 'Dinesh' : null,
  remarks: null,
  total_qty: status === 'SUBMITTED' ? 3 : null,
  is_mine: mine,
});

const item = (line: number, code: string, qty: number, issued = 0) => ({
  gs_item_id: `gi-${String(line)}`,
  line_no: line,
  product_code: `ITM-0000${String(line)}`,
  product_name: `Product ${String(line)}`,
  received_qty: qty,
  store_id: `st-${code}`,
  store_code: code,
  store_name: `${code} Store`,
  is_mine: code === 'DT',
  outcomes: [],
  options: [],
  groups: [
    {
      condition_field_id: null,
      condition_code: null,
      condition_label: null,
      qty,
      decisions: [],
      management_lines: [],
    },
  ],
  issuable_qty: 0,
  issued_to_store_qty: issued,
});

const gs = (over: Record<string, unknown> = {}) => ({
  gs_id: 'gs-csr',
  gs_no: 'GS/2026-27/00001',
  status: 'TRANSFER_SLIP_GENERATED',
  party_name: 'LAJ PHARMACY',
  station_name: 'UNA',
  stores: [store('DT', 'PENDING', true), store('OP', 'NOT_READY', false)],
  items: [item(1, 'DT', 3), item(2, 'OP', 2)],
  submittable_store_ids: [],
  approval_store_ids: [],
  can_request_approval: false,
  open_approval_request: null,
  approval_requests: [],
  verdicts: null,
  proposals: [],
  request_lines: [],
  can_send_to_management: false,
  is_complete_sales_return: true,
  csr_issuable_store_ids: ['st-DT'],
  ...over,
});

/** Routes the page's requests: status labels, the GS view, then the issue command. */
function serve(view: unknown, issue: () => Promise<unknown>) {
  apiRequest.mockImplementation((path) => {
    if (path === '/gs/lookups/statuses') return Promise.resolve([]);
    if (path.endsWith('/csr-issue-to-store')) return issue();
    return Promise.resolve(view);
  });
}

const issueCalls = () => apiRequest.mock.calls.filter(([p]) => p.endsWith('/csr-issue-to-store'));

afterEach(() => {
  cleanup();
  apiRequest.mockReset();
});

describe('Complete Sales Return at the store (DEC-88)', () => {
  it('shows the pieces per store and issues the own store with one Idempotency-Key', async () => {
    const after = gs({
      stores: [store('DT', 'SUBMITTED', true), store('OP', 'NOT_READY', false)],
      items: [item(1, 'DT', 3, 3), item(2, 'OP', 2)],
      csr_issuable_store_ids: [],
    });
    serve(gs(), () => Promise.resolve(after));
    render(<StoreAnalysisGsPage gsId="gs-csr" onBack={vi.fn()} onOpenGs={vi.fn()} />);

    expect(await screen.findByTestId('csr-issue')).toBeInTheDocument();
    expect(screen.getByTestId('csr-note')).toHaveTextContent('working and sellable');
    expect(screen.getByTestId('csr-item-1')).toHaveTextContent('3 pc');
    expect(screen.getByTestId('csr-store-OP')).toHaveTextContent('acknowledge its transfer slip');
    // Only the user's acknowledged store can issue.
    expect(screen.getAllByTestId('csr-issue-open')).toHaveLength(1);

    fireEvent.click(screen.getByTestId('csr-issue-open'));
    fireEvent.change(screen.getByLabelText('Remarks (optional)'), {
      target: { value: 'All sellable' },
    });
    fireEvent.click(screen.getByTestId('csr-issue-confirm'));

    await waitFor(() => {
      expect(screen.queryByTestId('csr-issue-open')).not.toBeInTheDocument();
    });
    expect(issueCalls()).toHaveLength(1);
    const [path, options] = issueCalls()[0] ?? [];
    expect(path).toBe('/store-analysis/gs/gs-csr/csr-issue-to-store');
    expect(options).toMatchObject({
      method: 'POST',
      body: { store_id: 'st-DT', remarks: 'All sellable' },
      idempotencyKey: 'web-csr-key',
    });
    expect(screen.getByText('DT Store: issued to the store')).toBeInTheDocument();
    expect(screen.getByText('The goods slip waits for the other stores.')).toBeInTheDocument();
  });

  it('shows the server error with the request id and keeps the dialog open', async () => {
    serve(gs(), () => Promise.reject(new Error('Acknowledge the transfer slip first')));
    render(<StoreAnalysisGsPage gsId="gs-csr" onBack={vi.fn()} onOpenGs={vi.fn()} />);
    fireEvent.click(await screen.findByTestId('csr-issue-open'));
    fireEvent.click(screen.getByTestId('csr-issue-confirm'));
    expect(await screen.findByText(/Acknowledge the transfer slip first/)).toBeInTheDocument();
    expect(screen.getByTestId('csr-issue-confirm')).toBeInTheDocument();
  });
});
