/**
 * DEC-73: E-Commerce Return gate entry (config-driven options, conditional product fields,
 * optional package-opening video (DEC-103), 50 MB image total) and the Ticket Handler queue (SLA flag,
 * actions). Rendered from backend-shaped payloads; only the HTTP layer is mocked.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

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

import { EcommerceGateEntryPage } from '@/features/ecommerce-returns/EcommerceGateEntryPage';
import { TicketQueuePage } from '@/features/ecommerce-returns/TicketQueuePage';
import { entryPath, itemPath } from '@/features/journey/screens';

const MB = 1024 * 1024;
const CONFIG = {
  return_types: [
    { code: 'OFFLINE_RETURN', label: 'Offline Return' },
    { code: 'ECOMMERCE_RETURN', label: 'E-Commerce Return' },
  ],
  platforms: [
    { code: 'AMAZON', label: 'Amazon' },
    { code: 'FLIPKART', label: 'Flipkart' },
    { code: 'WEBSITE', label: 'Website' },
  ],
  product_types: [
    { code: 'COMPANY_PRODUCT', label: 'Company Product' },
    { code: 'DIFFERENT_PRODUCT', label: 'Different Product' },
  ],
  item_qualities: [
    { code: 'GOOD', label: 'Good' },
    { code: 'DAMAGED', label: 'Damaged' },
    { code: 'OTHER_BRAND', label: 'Other Brand' },
    { code: 'WRONG_PRODUCT', label: 'Wrong / Different Product' },
  ],
  quality_choices: {
    ours: [
      { code: 'GOOD', label: 'Good' },
      { code: 'DAMAGED', label: 'Damage' },
      { code: 'WRONG_PRODUCT', label: 'Wrong Product' },
    ],
    different: [
      { code: 'OTHER_BRAND', label: 'Other Brand' },
      { code: 'WRONG_PRODUCT', label: 'Different Product' },
    ],
  },
  qc_routings: [
    { code: 'TICKET_RAISE', label: 'Ticket Raise' },
    { code: 'ISSUE_TO_CHECKING', label: 'Issue to Checking Department' },
  ],
  business_today: '2026-11-24',
  min_entry_date: '2026-11-17',
  order_id_pattern: '^[A-Za-z0-9-]{3,40}$',
  video: {
    mime_types: ['video/mp4', 'video/quicktime'],
    extensions: ['mov', 'mp4', 'qt'],
    max_bytes: 1024 * MB,
  },
  images: {
    mime_types: ['image/heic', 'image/heif', 'image/jpeg', 'image/png'],
    extensions: ['heic', 'heif', 'jpeg', 'jpg', 'png'],
    max_bytes_each: 25 * MB,
    max_total_bytes: 50 * MB,
  },
  ticket_sla_hours: 2,
  max_items: 50,
};

function file(name: string, type: string, size: number): File {
  const f = new File(['x'], name, { type });
  Object.defineProperty(f, 'size', { value: size });
  return f;
}

afterEach(() => {
  apiRequest.mockReset();
});

describe('E-Commerce gate entry (DEC-73)', () => {
  async function renderForm(onOffline?: () => void) {
    apiRequest.mockImplementation((path) => {
      if (path === '/ecommerce-returns/form-config') return Promise.resolve(CONFIG);
      return Promise.resolve([]);
    });
    render(<EcommerceGateEntryPage onOffline={onOffline} onOpen={vi.fn()} />);
    await screen.findByTestId('ecom-gate-entry');
  }

  it('renders the configured options and switches back to the offline form', async () => {
    const onOffline = vi.fn();
    await renderForm(onOffline);
    expect(screen.getByRole('option', { name: 'Flipkart' })).toBeTruthy();
    expect(screen.getByText('Issue to Checking Department')).toBeTruthy();
    fireEvent.click(screen.getByTestId('return-type-OFFLINE_RETURN'));
    expect(onOffline).toHaveBeenCalled();
  });

  it('hides the offline switch when the user cannot record offline returns', async () => {
    await renderForm(undefined);
    expect(screen.queryByTestId('return-type-OFFLINE_RETURN')).toBeNull();
  });

  it('shows the product field that matches the product type', async () => {
    await renderForm();
    expect(screen.queryByLabelText(/Different Product Name/)).toBeNull();
    fireEvent.click(screen.getByLabelText('Different Product'));
    expect(screen.getByLabelText(/Different Product Name/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Company Product'));
    expect(screen.queryByLabelText(/Different Product Name/)).toBeNull();
    expect(screen.getByLabelText('Product')).toBeTruthy();
  });

  it('takes an optional package video next to the images (DEC-103)', async () => {
    await renderForm();
    expect(screen.getByText(/Package Opening Video \(optional\)/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Platform/), { target: { value: 'AMAZON' } });
    fireEvent.change(screen.getByLabelText(/Order ID/), { target: { value: 'OD-1' } });
    fireEvent.click(screen.getByLabelText('Different Product'));
    fireEvent.change(screen.getByLabelText(/Different Product Name/), {
      target: { value: 'Toy car' },
    });
    fireEvent.click(screen.getByLabelText('Other Brand'));
    fireEvent.click(screen.getByLabelText('Ticket Raise'));
    const gallery = document.getElementById('ecom-video') as HTMLInputElement;
    // A wrong type is refused before anything is sent.
    fireEvent.change(gallery, { target: { files: [file('a.webm', 'video/webm', MB)] } });
    fireEvent.click(screen.getByTestId('ecom-record'));
    expect(await screen.findByText(/Choose a video file/)).toBeTruthy();
    expect(apiRequest).not.toHaveBeenCalledWith('/ecommerce-returns', expect.anything());

    fireEvent.click(screen.getByRole('button', { name: 'Remove a.webm' }));
    // The phone's camera input feeds the same list.
    fireEvent.change(screen.getByTestId('ecom-video-camera-input'), {
      target: { files: [file('VID_1.mp4', 'video/mp4', 9 * MB)] },
    });
    fireEvent.change(screen.getByTestId('ecom-images-camera-input'), {
      target: { files: [file('IMG_1.jpg', 'image/jpeg', MB)] },
    });
    apiRequest.mockImplementation((path) =>
      path === '/ecommerce-returns' ? Promise.reject(new Error('offline')) : Promise.resolve([]),
    );
    fireEvent.click(screen.getByTestId('ecom-record'));
    await waitFor(() => {
      expect(apiRequest).toHaveBeenCalledWith('/ecommerce-returns', expect.anything());
    });
    const call = apiRequest.mock.calls.find((c) => c[0] === '/ecommerce-returns');
    expect(call?.[1]?.body).toMatchObject({
      video: { mime_type: 'video/mp4', size_bytes: 9 * MB, file_name: 'VID_1.mp4' },
      images: [{ mime_type: 'image/jpeg', size_bytes: MB, file_name: 'IMG_1.jpg' }],
    });
  });

  it('blocks submit until the required fields are valid', async () => {
    await renderForm();
    fireEvent.click(screen.getByTestId('ecom-record'));
    expect(await screen.findByText('Choose the platform')).toBeTruthy();
    expect(screen.getByText('The Order ID is required')).toBeTruthy();
    expect(screen.getByText('Choose the product type')).toBeTruthy();
    expect(screen.getByText('Choose the QC status')).toBeTruthy();
    expect(screen.queryByText('The package opening video is required')).toBeNull();
    expect(apiRequest).not.toHaveBeenCalledWith('/ecommerce-returns', expect.anything());
  });

  it('rejects images over 50 MB together', async () => {
    await renderForm();
    const input = document.getElementById('ecom-images') as HTMLInputElement;
    fireEvent.change(input, {
      target: {
        files: [
          file('a.jpg', 'image/jpeg', 20 * MB),
          file('b.jpg', 'image/jpeg', 20 * MB),
          file('c.jpg', 'image/jpeg', 20 * MB),
        ],
      },
    });
    fireEvent.click(screen.getByTestId('ecom-record'));
    expect(await screen.findByText(/the limit is 50\.0 MB together/)).toBeTruthy();
  });

  it('sends only the active product field and the declared files', async () => {
    await renderForm();
    fireEvent.change(screen.getByLabelText(/Platform/), { target: { value: 'AMAZON' } });
    fireEvent.change(screen.getByLabelText(/Order ID/), { target: { value: ' 408-1234567 ' } });
    fireEvent.click(screen.getByLabelText('Different Product'));
    fireEvent.change(screen.getByLabelText(/Different Product Name/), {
      target: { value: 'Toy car' },
    });
    // DEC-123: a different product offers exactly Other Brand and Different Product.
    const quality = within(screen.getByTestId('ecom-quality-1'));
    expect(quality.getAllByRole('radio').map((r) => r.closest('label')?.textContent)).toEqual([
      'Other Brand',
      'Different Product',
    ]);
    fireEvent.click(quality.getByLabelText('Different Product'));
    fireEvent.click(screen.getByLabelText('Issue to Checking Department'));
    // The create call fails (network) so the test stops before real uploads.
    apiRequest.mockImplementation((path) =>
      path === '/ecommerce-returns' ? Promise.reject(new Error('offline')) : Promise.resolve([]),
    );
    fireEvent.click(screen.getByTestId('ecom-record'));
    await waitFor(() => {
      expect(apiRequest).toHaveBeenCalledWith('/ecommerce-returns', expect.anything());
    });
    const call = apiRequest.mock.calls.find((c) => c[0] === '/ecommerce-returns');
    const body = call?.[1]?.body as Record<string, unknown>;
    expect(body).toMatchObject({
      platform_code: 'AMAZON',
      order_id: '408-1234567',
      items: [
        {
          product_type_code: 'DIFFERENT_PRODUCT',
          product_id: null,
          different_product_desc: 'Toy car',
          qty: 1,
          qualities: [{ quality_code: 'WRONG_PRODUCT', qty: 1, found: [] }],
        },
      ],
      qc_routing_code: 'ISSUE_TO_CHECKING',
      images: [],
    });
    expect(body).not.toHaveProperty('video');
    expect(call?.[1]?.idempotencyKey).toBe('web-test-key');
    expect(await screen.findByText('offline')).toBeTruthy();
  });

  it('takes the same item of an order again only as another packet (DEC-119)', async () => {
    await renderForm();
    apiRequest.mockImplementation((path) => {
      if (path === '/ecommerce-returns/lookups/products')
        return Promise.resolve([
          { id: 'p-1', code: 'T1', name: 'Thermometer' },
          { id: 'p-2', code: 'B1', name: 'BP Monitor' },
        ]);
      if (path.startsWith('/ecommerce-returns/order-check'))
        return Promise.resolve([
          {
            id: 'r-1',
            return_no: 'ECR/1',
            entry_date: '2026-11-20',
            platform_label: 'Amazon',
            status: 'IN_CHECKING',
            status_label: 'In Checking',
            recorded_items: [{ product_id: 'p-1', name: 'Thermometer' }],
          },
        ]);
      if (path === '/ecommerce-returns') return Promise.reject(new Error('offline'));
      return Promise.resolve([]);
    });
    const line = within(screen.getByTestId('ecom-item-1'));
    const pick = async (name: RegExp) => {
      fireEvent.focus(line.getByLabelText('Product'));
      fireEvent.click(await line.findByRole('option', { name }));
    };
    const order = screen.getByLabelText(/Order ID/);
    fireEvent.change(screen.getByLabelText(/Platform/), { target: { value: 'AMAZON' } });
    fireEvent.change(order, { target: { value: 'OD123' } });
    fireEvent.blur(order);
    const note = await screen.findByTestId('order-repeat-warning');
    expect(note).toHaveTextContent('ECR/1');
    expect(note).toHaveTextContent('Thermometer');
    expect(note).toHaveTextContent('or for another packet of the same item.');
    fireEvent.click(screen.getByLabelText('Ticket Raise'));
    fireEvent.click(line.getByLabelText('Company Product'));
    await pick(/Thermometer/);
    fireEvent.click(line.getByLabelText('Good'));
    fireEvent.click(screen.getByTestId('ecom-record'));
    expect(await screen.findByText(/already recorded for this order in ECR\/1/)).toBeTruthy();
    expect(screen.getByText('Tick the box if this is another packet')).toBeTruthy();
    expect(apiRequest).not.toHaveBeenCalledWith('/ecommerce-returns', expect.anything());

    const packet = () => line.getByLabelText('This is another packet of the same order');
    fireEvent.click(packet());
    expect(screen.queryByText('Tick the box if this is another packet')).toBeNull();
    fireEvent.click(screen.getByTestId('ecom-record'));
    await waitFor(() => {
      expect(apiRequest).toHaveBeenCalledWith('/ecommerce-returns', expect.anything());
    });
    const sent = apiRequest.mock.calls.find(([p]) => p === '/ecommerce-returns')?.[1]?.body as {
      items: { product_id: string; another_packet: boolean }[];
    };
    expect(sent.items[0]).toMatchObject({ product_id: 'p-1', another_packet: true });
    await screen.findByText('offline');

    // The confirmation counts only for the item it was given for.
    await pick(/BP Monitor/);
    expect(line.queryByLabelText('This is another packet of the same order')).toBeNull();
    await pick(/Thermometer/);
    expect(packet()).not.toBeChecked();
    apiRequest.mockClear();

    // Another order id: the earlier answer no longer counts.
    fireEvent.change(order, { target: { value: 'OD124' } });
    expect(screen.queryByTestId('order-repeat-warning')).toBeNull();
    fireEvent.click(screen.getByTestId('ecom-record'));
    await waitFor(() => {
      expect(apiRequest).toHaveBeenCalledWith('/ecommerce-returns', expect.anything());
    });
  });

  it('records several products of one order id in one return (DEC-91)', async () => {
    await renderForm();
    apiRequest.mockImplementation((path) => {
      if (path === '/ecommerce-returns/lookups/products')
        return Promise.resolve([
          { id: 'p-1', code: 'T1', name: 'Thermometer' },
          { id: 'p-2', code: 'B1', name: 'BP Monitor' },
        ]);
      if (path === '/ecommerce-returns') return Promise.reject(new Error('offline'));
      return Promise.resolve([]);
    });
    const line = (n: number) => within(screen.getByTestId(`ecom-item-${String(n)}`));
    const pick = async (n: number, name: RegExp) => {
      fireEvent.click(line(n).getByLabelText('Company Product'));
      fireEvent.focus(line(n).getByLabelText('Product'));
      fireEvent.click(await line(n).findByRole('option', { name }));
    };
    fireEvent.change(screen.getByLabelText(/Platform/), { target: { value: 'FLIPKART' } });
    fireEvent.change(screen.getByLabelText(/Order ID/), { target: { value: 'OD123' } });
    fireEvent.click(screen.getByLabelText('Ticket Raise'));
    // One product: nothing to remove.
    expect(screen.queryByRole('button', { name: 'Remove Product 1' })).toBeNull();
    await pick(1, /Thermometer/);
    fireEvent.click(screen.getByTestId('ecom-add-item'));
    await pick(2, /Thermometer/);
    fireEvent.click(screen.getByTestId('ecom-add-item'));
    fireEvent.click(line(3).getByLabelText('Different Product'));

    fireEvent.click(screen.getByTestId('ecom-record'));
    expect(await line(2).findByText(/already in the list/)).toBeTruthy();
    expect(line(3).getByText('Enter the name of the item found in the packet')).toBeTruthy();
    expect(apiRequest).not.toHaveBeenCalledWith('/ecommerce-returns', expect.anything());

    // Product 1 is removed: the second line becomes the first one and keeps its values.
    fireEvent.click(screen.getByRole('button', { name: 'Remove Product 1' }));
    await pick(1, /BP Monitor/);
    fireEvent.change(line(1).getByLabelText(/^Qty/), { target: { value: '3' } });
    fireEvent.change(line(2).getByLabelText(/Different Product Name/), {
      target: { value: 'Toy car' },
    });
    expect(screen.getByTestId('ecom-items-total').textContent).toBe('2 product(s) · 4 pc(s)');
    // DEC-121: every piece needs a quality.
    fireEvent.click(
      within(screen.getByTestId('ecom-quality-2')).getByLabelText('Different Product'),
    );
    // DEC-123: our product offers Good, Damage and Wrong Product, no other brand.
    expect(line(1).getByLabelText('Damage')).toBeTruthy();
    expect(line(1).queryByLabelText('Other Brand')).toBeNull();
    fireEvent.change(line(1).getByLabelText('Good'), { target: { value: '1' } });
    fireEvent.click(screen.getByTestId('ecom-record'));
    expect(await line(1).findByText('The qualities add up to 1; 3 were received')).toBeTruthy();
    fireEvent.change(line(1).getByLabelText('Wrong Product'), { target: { value: '2' } });
    fireEvent.click(screen.getByTestId('ecom-record'));
    expect(await line(1).findByText('Choose the product that was received')).toBeTruthy();
    expect(apiRequest).not.toHaveBeenCalledWith('/ecommerce-returns', expect.anything());
    // DEC-124: which other product of ours came back, and its condition.
    const received = within(screen.getByTestId('ecom-quality-1-received'));
    fireEvent.focus(received.getByLabelText('Product received'));
    fireEvent.click(await received.findByRole('option', { name: /Thermometer/ }));
    fireEvent.click(received.getByLabelText('Damage'));
    fireEvent.click(screen.getByTestId('ecom-record'));
    await waitFor(() => {
      expect(apiRequest).toHaveBeenCalledWith('/ecommerce-returns', expect.anything());
    });
    const call = apiRequest.mock.calls.find((c) => c[0] === '/ecommerce-returns');
    expect(call?.[1]?.body).toMatchObject({
      platform_code: 'FLIPKART',
      order_id: 'OD123',
      items: [
        {
          product_type_code: 'COMPANY_PRODUCT',
          product_id: 'p-2',
          qty: 3,
          qualities: [
            { quality_code: 'GOOD', qty: 1, found: [] },
            {
              quality_code: 'WRONG_PRODUCT',
              qty: 2,
              found: [{ product_id: 'p-1', quality_code: 'DAMAGED', qty: 2 }],
            },
          ],
        },
        { product_type_code: 'DIFFERENT_PRODUCT', different_product_desc: 'Toy car', qty: 1 },
      ],
    });
  });
});

describe('Ticket Handler queue (DEC-73)', () => {
  const ticket = (over: Record<string, unknown>) => ({
    id: 't-1',
    sla_due_at: '2026-11-24T10:00:00Z',
    sla_state: 'OVERDUE',
    minutes_to_due: -35,
    assigned_handler_id: null,
    assigned_handler_name: null,
    raised_at: null,
    response_code: null,
    response_label: null,
    rejection_remark: null,
    claim_amount: null,
    responded_at: null,
    responded_by_name: null,
    closed_at: null,
    closed_by_name: null,
    follow_up_count: 0,
    last_follow_up_at: null,
    next_follow_up_on: null,
    ...over,
  });
  const row = (over: Record<string, unknown>) => ({
    return_id: 'r-1',
    return_no: 'ECR/2026-27/00001',
    entry_date: '2026-11-24',
    platform_label: 'Amazon',
    order_id: '408-1',
    items: [{ item_id: 'i-1', line_no: 1, product_text: 'Thermometer (T1)', qty: 1 }],
    qty: 1,
    status: 'PENDING_TICKET',
    status_label: 'Ticket Pending',
    ticket: ticket({}),
    ...over,
  });
  const RESPONSES = [
    { code: 'REJECTED', label: 'Rejected' },
    { code: 'CLAIM_RECEIVED', label: 'Claim Received' },
    { code: 'PENDING', label: 'Pending' },
  ];

  it('flags an overdue ticket and raises it with an Idempotency-Key', async () => {
    apiRequest.mockImplementation((path, options) => {
      if (path === '/ecommerce-tickets' && !options?.method)
        return Promise.resolve({
          response_options: RESPONSES,
          resolution_options: [],
          rows: [row({})],
        });
      return Promise.resolve({});
    });
    render(<TicketQueuePage canEdit onOpen={vi.fn()} />);
    expect((await screen.findByTestId('sla-overdue')).textContent).toContain('OVERDUE by 35 min');
    fireEvent.click(screen.getByTestId('ticket-raise'));
    await waitFor(() => {
      expect(apiRequest).toHaveBeenCalledWith(
        '/ecommerce-tickets/t-1/raise',
        expect.objectContaining({ method: 'POST', idempotencyKey: 'web-test-key' }),
      );
    });
  });

  it('cannot close a Pending ticket and requires the claim amount', async () => {
    apiRequest.mockImplementation((path, options) => {
      if (path === '/ecommerce-tickets' && !options?.method)
        return Promise.resolve({
          response_options: RESPONSES,
          resolution_options: [],
          rows: [
            row({
              status: 'TICKET_RAISED',
              status_label: 'Ticket Raised',
              ticket: ticket({
                sla_state: 'RAISED_ON_TIME',
                minutes_to_due: null,
                raised_at: '2026-11-24T09:00:00Z',
                assigned_handler_name: 'Handler',
                response_code: 'PENDING',
                response_label: 'Pending',
              }),
            }),
          ],
        });
      return Promise.resolve({});
    });
    render(<TicketQueuePage canEdit onOpen={vi.fn()} />);
    const close = await screen.findByTestId('ticket-close');
    expect((close as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('ticket-respond'));
    fireEvent.click(screen.getByLabelText('Claim Received'));
    fireEvent.click(screen.getByTestId('ticket-response-save'));
    expect(await screen.findByText('Enter the claim amount the platform granted')).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Claim amount/), { target: { value: '1499.5' } });
    fireEvent.click(screen.getByTestId('ticket-response-save'));
    await waitFor(() => {
      expect(apiRequest).toHaveBeenCalledWith(
        '/ecommerce-tickets/t-1/response',
        expect.objectContaining({
          body: {
            response_code: 'CLAIM_RECEIVED',
            rejection_remark: null,
            claim_amount: '1499.50',
          },
        }),
      );
    });
  });

  it('hides the actions without ecommerce_tickets.edit', async () => {
    apiRequest.mockResolvedValue({
      response_options: RESPONSES,
      resolution_options: [],
      rows: [row({})],
    });
    render(<TicketQueuePage canEdit={false} onOpen={vi.fn()} />);
    await screen.findByTestId('sla-overdue');
    expect(screen.queryByTestId('ticket-raise')).toBeNull();
  });
});

describe('journey screens (DEC-73)', () => {
  it('maps the e-commerce menu entries to their pages', () => {
    expect(entryPath({ code: 'ECOM_GATE_ENTRY', screen_key: 'ecom-return-new' })).toBe(
      '/ecom-returns/new',
    );
    expect(entryPath({ code: 'ECOM_TICKETS', screen_key: 'ecom-tickets' })).toBe('/ecom-tickets');
    expect(itemPath('ecom-return', { gs_id: '', target_id: 'r-9' })).toBe('/ecom-returns/r-9');
  });
});
