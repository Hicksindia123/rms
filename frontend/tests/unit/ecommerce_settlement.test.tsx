/**
 * DEC-76 / DEC-102: E-Commerce settlement screens: the executive's portal resolution (ticket close,
 * portal check), Intermediate Store RI's receipt and E-Commerce ledger (repair, issue to store,
 * wastage) and the refund credit note per order. Rendered from backend-shaped payloads; only the
 * HTTP layer is mocked.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apiRequest = vi.fn<(path: string, options?: Record<string, unknown>) => Promise<unknown>>();
vi.mock('@/lib/api/client', () => ({
  apiRequest: (path: string, options?: Record<string, unknown>) => apiRequest(path, options),
  newIdempotencyKey: () => 'web-test-key',
  toApiError: (err: unknown) => ({
    message: err instanceof Error ? err.message : String(err),
    code: 'ERR',
    requestId: 'req-ecom',
    fieldErrors: {},
  }),
}));

import { EcomRefundCnsPage } from '@/features/ecommerce-returns/EcomRefundCnsPage';
import { EcomRiLedgerPage } from '@/features/ecommerce-returns/EcomRiLedgerPage';
import { EcomRiReceiptsPage } from '@/features/ecommerce-returns/EcomRiReceiptsPage';
import { PortalCheckPage } from '@/features/ecommerce-returns/PortalCheckPage';
import { TicketQueuePage } from '@/features/ecommerce-returns/TicketQueuePage';
import { entryPath, itemPath } from '@/features/journey/screens';

const RESOLUTIONS = [
  { code: 'FREE_REPLACEMENT', label: 'Free Replacement' },
  { code: 'REFUND', label: 'Refund' },
];

beforeEach(() => {
  // jsdom has no matchMedia: report a desktop viewport (inline filter bar).
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
});

afterEach(() => {
  apiRequest.mockReset();
  vi.unstubAllGlobals();
});

describe('E-Commerce Executive (DEC-76)', () => {
  const ticket = {
    id: 't-1',
    sla_due_at: '2026-11-26T10:00:00Z',
    sla_state: 'RAISED_ON_TIME',
    minutes_to_due: null,
    assigned_handler_id: 'u-1',
    assigned_handler_name: 'Exec',
    raised_at: '2026-11-26T09:00:00Z',
    response_code: 'CLAIM_RECEIVED',
    response_label: 'Claim Received',
    rejection_remark: null,
    claim_amount: '250.00',
    responded_at: '2026-11-26T09:30:00Z',
    responded_by_name: 'Exec',
    closed_at: null,
    closed_by_name: null,
    follow_up_count: 2,
    last_follow_up_at: '2026-11-26T09:20:00Z',
    next_follow_up_on: '2026-11-28',
  };
  const row = {
    return_id: 'r-1',
    return_no: 'ECR/2026-27/00001',
    entry_date: '2026-11-26',
    platform_label: 'Amazon',
    order_id: '408-1',
    items: [{ item_id: 'i-1', line_no: 1, product_text: 'Thermometer', qty: 3 }],
    qty: 3,
    status: 'TICKET_RAISED',
    status_label: 'Ticket Raised',
    ticket,
  };

  it('closes a ticket with the portal resolution and records follow-ups', async () => {
    apiRequest.mockImplementation((path, options) => {
      if (path === '/ecommerce-tickets' && !options?.method)
        return Promise.resolve({
          response_options: [{ code: 'CLAIM_RECEIVED', label: 'Claim Received' }],
          resolution_options: RESOLUTIONS,
          rows: [row],
        });
      return Promise.resolve({});
    });
    render(<TicketQueuePage canEdit onOpen={vi.fn()} />);
    expect((await screen.findByTestId('ticket-follow-ups')).textContent).toContain('2 follow-up');

    fireEvent.click(screen.getByTestId('ticket-close'));
    fireEvent.click(screen.getByTestId('resolution-save'));
    expect(await screen.findByText('Choose what the portal shows for this order')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Refund'));
    fireEvent.change(screen.getByLabelText(/^Qty/), { target: { value: '4' } });
    fireEvent.click(screen.getByTestId('resolution-save'));
    expect(await screen.findByText('Qty must be 1 to 3')).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/^Qty/), { target: { value: '2' } });
    expect(screen.getByText('Accounts issues a credit note for 2 pc(s).')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Short note'), { target: { value: ' Refunded ' } });
    fireEvent.click(screen.getByTestId('resolution-save'));
    await waitFor(() => {
      expect(apiRequest).toHaveBeenCalledWith(
        '/ecommerce-tickets/t-1/close',
        expect.objectContaining({
          method: 'POST',
          idempotencyKey: 'web-test-key',
          body: {
            lines: [{ item_id: 'i-1', resolution_code: 'REFUND', resolution_qty: 2 }],
            resolution_note: 'Refunded',
          },
        }),
      );
    });

    fireEvent.click(screen.getByTestId('ticket-follow-up'));
    fireEvent.change(screen.getByLabelText(/What happened/), {
      target: { value: 'Called support' },
    });
    fireEvent.click(screen.getByTestId('follow-up-save'));
    await waitFor(() => {
      expect(apiRequest).toHaveBeenCalledWith(
        '/ecommerce-tickets/t-1/follow-up',
        expect.objectContaining({ body: { note: 'Called support', next_follow_up_on: null } }),
      );
    });
  });

  it('records a portal check for a return without a ticket', async () => {
    apiRequest.mockImplementation((path, options) => {
      if (path === '/ecommerce-tickets/portal-checks' && !options?.method)
        return Promise.resolve({
          resolution_options: RESOLUTIONS,
          rows: [
            {
              return_id: 'r-2',
              return_no: 'ECR/2026-27/00002',
              entry_date: '2026-11-26',
              platform_label: 'Flipkart',
              order_id: 'OD1',
              items: [{ item_id: 'i-2', line_no: 1, product_text: 'Thermometer', qty: 1 }],
              qty: 1,
              submitted_at: '2026-11-26T08:00:00Z',
              payment_type: null,
              report_proven: false,
              report_answers: [],
            },
          ],
        });
      return Promise.resolve({});
    });
    render(<PortalCheckPage canEdit onOpen={vi.fn()} />);
    fireEvent.click(await screen.findByTestId('portal-check-record'));
    fireEvent.click(screen.getByLabelText('Free Replacement'));
    expect(screen.getByText('No credit note for this product.')).toBeTruthy();
    fireEvent.click(screen.getByTestId('resolution-save'));
    await waitFor(() => {
      expect(apiRequest).toHaveBeenCalledWith(
        '/ecommerce-tickets/portal-checks/r-2',
        expect.objectContaining({
          body: {
            lines: [{ item_id: 'i-2', resolution_code: 'FREE_REPLACEMENT', resolution_qty: 1 }],
            resolution_note: null,
          },
        }),
      );
    });
  });

  it('resolves every product of an order and copies the order id in one click (DEC-91)', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    apiRequest.mockImplementation((path, options) => {
      if (path === '/ecommerce-tickets/portal-checks' && !options?.method)
        return Promise.resolve({
          resolution_options: RESOLUTIONS,
          rows: [
            {
              return_id: 'r-3',
              return_no: 'ECR/2026-27/00003',
              entry_date: '2026-12-17',
              platform_label: 'Amazon',
              order_id: '408-1234567-7654321',
              items: [
                { item_id: 'i-a', line_no: 1, product_text: 'Thermometer', qty: 2 },
                { item_id: 'i-b', line_no: 2, product_text: 'BP Monitor', qty: 1 },
              ],
              qty: 3,
              submitted_at: null,
              payment_type: null,
              report_proven: false,
              report_answers: [],
            },
          ],
        });
      return Promise.resolve({});
    });
    const onOpen = vi.fn();
    render(<PortalCheckPage canEdit onOpen={onOpen} />);
    expect((await screen.findByTestId('order-items')).textContent).toContain('2 products');
    fireEvent.click(screen.getByRole('button', { name: 'Copy Order ID' }));
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith('408-1234567-7654321');
    expect(onOpen).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('portal-check-record'));
    const one = within(screen.getByTestId('resolution-line-1'));
    const two = within(screen.getByTestId('resolution-line-2'));
    fireEvent.click(one.getByLabelText('Refund'));
    fireEvent.click(screen.getByTestId('resolution-save'));
    expect(await screen.findByText('Product 2: choose what the portal shows')).toBeTruthy();
    fireEvent.click(two.getByLabelText('Free Replacement'));
    fireEvent.click(screen.getByTestId('resolution-save'));
    await waitFor(() => {
      expect(apiRequest).toHaveBeenCalledWith(
        '/ecommerce-tickets/portal-checks/r-3',
        expect.objectContaining({
          body: {
            lines: [
              { item_id: 'i-a', resolution_code: 'REFUND', resolution_qty: 2 },
              { item_id: 'i-b', resolution_code: 'FREE_REPLACEMENT', resolution_qty: 1 },
            ],
            resolution_note: null,
          },
        }),
      );
    });
    Reflect.deleteProperty(navigator, 'clipboard');
  });

  it('records the answers the reports prove and says why the others wait (DEC-108)', async () => {
    const base = {
      entry_date: '2026-12-28',
      platform_label: 'Flipkart',
      qty: 1,
      submitted_at: null,
      items: [{ item_id: 'i', line_no: 1, product_text: 'Thermometer', qty: 1 }],
    };
    let done = false;
    const waiting = {
      ...base,
      return_id: 'w',
      return_no: 'ECR/2',
      order_id: 'OD2',
      payment_type: null,
      report_proven: false,
      report_answers: [
        {
          status: 'WAIT_FOR_REPORT',
          resolution_label: 'Free Replacement',
          proven: false,
          text: 'Import the reports up to 28 Dec 2026',
        },
      ],
    };
    const proven = {
      ...base,
      return_id: 'p',
      return_no: 'ECR/1',
      order_id: 'OD1',
      payment_type: 'POSTPAID',
      report_proven: true,
      report_answers: [
        { status: 'REFUND', resolution_label: 'Refund', proven: true, text: 'returned on 28 Nov' },
      ],
    };
    apiRequest.mockImplementation((_path, options) => {
      if (options?.method === 'POST') {
        done = true;
        return Promise.resolve({
          checked: 2,
          recorded: [
            { return_id: 'p', return_no: 'ECR/1', order_id: 'OD1', resolution_labels: ['Refund'] },
          ],
        });
      }
      return Promise.resolve({
        resolution_options: RESOLUTIONS,
        rows: done ? [waiting] : [proven, waiting],
      });
    });
    render(<PortalCheckPage canEdit onOpen={vi.fn()} />);
    const card = within(await screen.findByTestId('portal-ECR/1'));
    expect(card.getByText('Postpaid')).toBeTruthy();
    expect(screen.getByText(/Probably Free Replacement/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Record 1 from the reports' }));
    expect(await screen.findByText('ECR/1 · OD1: Refund')).toBeTruthy();
    expect(apiRequest).toHaveBeenCalledWith(
      '/ecommerce-tickets/portal-checks/from-reports',
      expect.objectContaining({ method: 'POST' }),
    );
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /from the reports/ })).toBeNull();
    });
  });

  it('hides the portal check action without ecommerce_tickets.edit', async () => {
    apiRequest.mockResolvedValue({ resolution_options: RESOLUTIONS, rows: [] });
    render(<PortalCheckPage canEdit={false} onOpen={vi.fn()} />);
    expect(await screen.findByText('Nothing to check')).toBeTruthy();
  });
});

describe('Intermediate Store RI receipt (DEC-102)', () => {
  const row = (over: Record<string, unknown>) => ({
    item_id: 'i-1',
    line_no: 1,
    return_id: 'r-1',
    return_no: 'ECR/2026-27/00001',
    entry_date: '2026-12-28',
    platform_code: 'AMAZON',
    platform_label: 'Amazon',
    order_id: '408-1',
    product_text: 'DMT-101 DIGITAL THERMOMETER (ITM-1)',
    is_company_product: true,
    qty: 3,
    resolution_code: 'REFUND',
    resolution_label: 'Refund',
    resolution_qty: 2,
    resolution_note: null,
    resolved_at: '2026-12-28T09:00:00Z',
    ...over,
  });
  const QUEUE = {
    store_name: 'Intermediate Store RI',
    rows: [
      row({}),
      row({
        item_id: 'i-2',
        line_no: 2,
        product_text: 'A toy car',
        is_company_product: false,
        qty: 1,
        resolution_code: 'FREE_REPLACEMENT',
        resolution_label: 'Free Replacement',
        resolution_qty: 1,
      }),
      row({ item_id: 'i-3', return_id: 'r-2', return_no: 'ECR/2026-27/00002', order_id: '408-2' }),
    ],
  };

  it('groups products per order and receives the selected orders', async () => {
    apiRequest.mockImplementation((_path, options) =>
      Promise.resolve(
        options?.method === 'POST'
          ? { received: ['ECR/2026-27/00001'], pieces: 3, wastage: 1 }
          : QUEUE,
      ),
    );
    render(<EcomRiReceiptsPage canEdit onOpen={vi.fn()} />);
    const order = await screen.findByTestId('ri-order-ECR/2026-27/00001');
    expect(within(order).getByText('A toy car')).toBeInTheDocument();
    expect(within(order).getByText('Not our product → wastage')).toBeInTheDocument();
    expect(within(order).getByText('Refund 2')).toBeInTheDocument();
    const receive = screen.getByTestId('ri-receive');
    expect(receive).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select ECR/2026-27/00001' }));
    fireEvent.click(receive);
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('3 piece(s) enter the E-Commerce ledger');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Receive' }));
    await waitFor(() => {
      expect(screen.getByTestId('ri-receipt-done')).toHaveTextContent('1 return(s) received');
    });
    const post = apiRequest.mock.calls.find(([, o]) => o?.method === 'POST');
    expect(post?.[0]).toBe('/ecommerce-settlement/ri/receipts');
    expect(post?.[1]?.body).toEqual({ return_ids: ['r-1'] });
    expect(post?.[1]?.idempotencyKey).toBe('web-test-key');
  });

  it('read-only: no selection and no receive button', async () => {
    apiRequest.mockResolvedValue(QUEUE);
    render(<EcomRiReceiptsPage canEdit={false} onOpen={vi.fn()} />);
    await screen.findByTestId('ri-order-ECR/2026-27/00001');
    expect(screen.queryByTestId('ri-receive')).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });
});

describe('E-Commerce ledger at RI (DEC-102)', () => {
  const LINE = {
    item_id: 'i-1',
    return_id: 'r-1',
    return_no: 'ECR/2026-27/00001',
    platform_label: 'Amazon',
    order_id: '408-1',
    product_id: 'p-1',
    product_text: 'DMT-101 DIGITAL THERMOMETER (ITM-1)',
    received_qty: 3,
    at_ri: 2,
    at_repair: 1,
    issued: 0,
    wastage: 0,
    received_at: '2026-12-28T10:00:00Z',
    repairs: [{ location_id: 'loc-rep', location_name: 'Department: Technician / Repair', qty: 1 }],
  };
  const LEDGER = {
    store_name: 'Intermediate Store RI',
    issue_location_name: 'Main Store',
    wastage_location_name: 'Rejected Hold',
    repair_locations: [
      { id: 'loc-rep', code: 'DEPT_TECHNICIAN_REPAIR', name: 'Department: Technician / Repair' },
    ],
    can_act: true,
    products: [
      {
        product_id: 'p-1',
        product_text: LINE.product_text,
        at_ri: 2,
        at_repair: 1,
        issued: 0,
        wastage: 0,
      },
    ],
    lines: [LINE],
  };

  it('shows the items and issues pieces to the store', async () => {
    apiRequest.mockImplementation((_path, options) =>
      Promise.resolve(options?.method === 'POST' ? { ...LINE, at_ri: 0, issued: 2 } : LEDGER),
    );
    render(<EcomRiLedgerPage onOpen={vi.fn()} />);
    const products = await screen.findByTestId('ri-products');
    expect(within(products).getByText('At RI 2')).toBeInTheDocument();
    expect(within(products).getByText('At repair 1')).toBeInTheDocument();
    const line = screen.getByTestId('ri-line-ECR/2026-27/00001');
    fireEvent.click(within(line).getByRole('button', { name: 'Issue to store' }));
    const dialog = await screen.findByTestId('ri-ledger-dialog');
    expect(dialog).toHaveTextContent('2 pc(s) at RI');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(screen.getByTestId('ri-ledger-done')).toHaveTextContent(
        'Issue to store to Main Store',
      );
    });
    const post = apiRequest.mock.calls.find(([, o]) => o?.method === 'POST');
    expect(post?.[0]).toBe('/ecommerce-settlement/ri/lines/i-1/move');
    expect(post?.[1]?.body).toEqual({
      action: 'ISSUE_TO_STORE',
      qty: 2,
      location_id: null,
      note: null,
    });
  });

  it('records pieces back from repair: OK and scrap', async () => {
    apiRequest.mockImplementation((_path, options) =>
      Promise.resolve(options?.method === 'POST' ? { ...LINE, at_repair: 0, repairs: [] } : LEDGER),
    );
    render(<EcomRiLedgerPage onOpen={vi.fn()} />);
    const line = await screen.findByTestId('ri-line-ECR/2026-27/00001');
    fireEvent.click(
      within(line).getByRole('button', { name: 'Back from Department: Technician / Repair' }),
    );
    await screen.findByTestId('ri-ledger-dialog');
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Repaired pieces' }), {
      target: { value: '0' },
    });
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Scrap pieces' }), {
      target: { value: '1' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(screen.getByTestId('ri-ledger-done')).toHaveTextContent('0 OK back at RI, 1 scrap');
    });
    const post = apiRequest.mock.calls.find(([, o]) => o?.method === 'POST');
    expect(post?.[0]).toBe('/ecommerce-settlement/ri/lines/i-1/repair-back');
    expect(post?.[1]?.body).toEqual({
      location_id: 'loc-rep',
      qty_ok: 0,
      qty_scrap: 1,
      note: null,
    });
  });

  it('read-only ledger has no actions', async () => {
    apiRequest.mockResolvedValue({ ...LEDGER, can_act: false });
    render(<EcomRiLedgerPage onOpen={vi.fn()} />);
    const line = await screen.findByTestId('ri-line-ECR/2026-27/00001');
    expect(within(line).queryByRole('button', { name: 'Issue to store' })).toBeNull();
  });
});

describe('E-Commerce refund credit note (DEC-102)', () => {
  const ROW = {
    return_id: 'r-1',
    return_no: 'ECR/2026-27/00001',
    platform_code: 'AMAZON',
    platform_label: 'Amazon',
    order_id: '408-1',
    entry_date: '2026-12-28',
    match_status: 'REFUND_PENDING',
    status: 'PENDING_UNBOXING',
    status_label: 'Awaiting RI Receipt',
    products: 'DMT-101 DIGITAL THERMOMETER (ITM-1) x 2',
    refund_qty: 2,
    resolved_at: '2026-12-28T09:00:00Z',
    credit_note: null,
  };

  it('lists the refunds with their marketplace status and opens the preparation sheet', async () => {
    apiRequest.mockResolvedValue({ business_today: '2026-12-28', can_issue: true, rows: [ROW] });
    const onOpen = vi.fn();
    render(<EcomRefundCnsPage onOpen={onOpen} onMatchProducts={vi.fn()} />);
    const [row] = await screen.findAllByText('408-1');
    if (!row) throw new Error('no row');
    expect(screen.getAllByText('Refund not in report yet').length).toBeGreaterThan(0);
    fireEvent.click(row);
    expect(onOpen).toHaveBeenCalledWith('r-1');
    fireEvent.click(screen.getByRole('tab', { name: 'CN issued' }));
    await waitFor(() => {
      expect(apiRequest).toHaveBeenLastCalledWith('/ecommerce-settlement/refunds', {
        query: { state: 'ISSUED' },
      });
    });
  });
});

describe('journey screens (DEC-76 / DEC-102)', () => {
  it('maps the settlement menu entries to their pages', () => {
    expect(entryPath({ code: 'ECOM_PORTAL_CHECK', screen_key: 'ecom-portal-check' })).toBe(
      '/ecom-portal-check',
    );
    expect(entryPath({ code: 'ECOM_RI_RECEIPT', screen_key: 'ecom-ri-receipts' })).toBe(
      '/ecom-ri-receipts',
    );
    expect(entryPath({ code: 'ECOM_RI_LEDGER', screen_key: 'ecom-ri-ledger' })).toBe(
      '/ecom-ri-ledger',
    );
    expect(entryPath({ code: 'ECOM_REFUND_CN', screen_key: 'ecom-refund-cns' })).toBe(
      '/ecom-refund-cns',
    );
    expect(itemPath('ecom-return', { gs_id: '', target_id: 'r-9' })).toBe('/ecom-returns/r-9');
  });
});
