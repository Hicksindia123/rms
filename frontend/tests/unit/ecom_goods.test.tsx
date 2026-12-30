/**
 * DEC-109: the E-Commerce goods of one date: the board, the item table and the step of each role.
 * Rendered from backend-shaped payloads (ecommerce_handover/schemas.py); only HTTP is mocked.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apiRequest = vi.fn<(path: string, options?: Record<string, unknown>) => Promise<unknown>>();
const apiDownload = vi.fn<(...args: unknown[]) => Promise<void>>();
vi.mock('@/lib/api/client', () => ({
  apiRequest: (path: string, options?: Record<string, unknown>) => apiRequest(path, options),
  apiDownload: (...args: unknown[]) => apiDownload(...args),
  newIdempotencyKey: () => 'web-test-key',
  toApiError: (err: unknown) => ({
    message: err instanceof Error ? err.message : String(err),
    code: 'ERR',
    requestId: 'req-goods',
    fieldErrors: {},
  }),
}));

import { EcomGoodsDayPage } from '@/features/ecommerce-returns/EcomGoodsDayPage';
import { EcomGoodsPage } from '@/features/ecommerce-returns/EcomGoodsPage';
import type { DayDetail, DayLine, DayStatus } from '@/features/ecommerce-returns/handover';

const DATE = '2026-12-28';
const ORDER: DayStatus[] = [
  'AT_GATE',
  'ISSUED',
  'AT_TECHNICIAN',
  'CATEGORISED',
  'ISSUED_TO_STORE',
  'STORE_RECEIVED',
  'ADJUSTED',
];
const stages = ORDER.map((code) => ({ code, label: `Stage ${code}` }));

const line = (extra: Partial<DayLine>): DayLine => ({
  id: 'l-1',
  line_no: 1,
  product_id: 'p-1',
  product_code: 'DT-1',
  product_name: 'Digital Thermometer',
  platform_qty: { Amazon: 3, Flipkart: 2 },
  qty: 5,
  tech_received_qty: null,
  tech_note: null,
  good_qty: null,
  damaged_qty: null,
  vendor_qty: null,
  store_received_qty: null,
  store_note: null,
  refund_qty: 2,
  replacement_qty: 1,
  general_qty: 0,
  open_qty: 2,
  cn_qty: 2,
  adjust_qty: null,
  ...extra,
});
const other = (extra: Partial<DayLine> = {}) =>
  line({
    id: 'l-2',
    line_no: 2,
    product_id: 'p-2',
    product_code: 'DT-2',
    product_name: 'Oval Thermometer',
    platform_qty: { Flipkart: 1 },
    qty: 1,
    cn_qty: 0,
    ...extra,
  });

function day(status: DayStatus, extra: Partial<DayDetail> = {}): DayDetail {
  return {
    entry_date: DATE,
    handover_no: status === 'AT_GATE' ? null : 'EGH/2026-27/0001',
    status,
    status_label: `Stage ${status}`,
    since: '2026-12-28T10:00:00Z',
    orders: 4,
    qty: 6,
    held_qty: 0,
    held: [],
    platform_qty: { Amazon: 3, Flipkart: 3 },
    drafts: 0,
    unanswered: 0,
    cn_open: 0,
    can_act: true,
    lines: [line({}), other()],
    steps: ORDER.slice(1, ORDER.indexOf(status) + 1).map((s) => ({
      status: s,
      label: `Stage ${s}`,
      at: '2026-12-29T10:00:00Z',
      by_name: 'Someone',
    })),
    adjust_note: null,
    result_labels: { GOOD: 'Good / Ok', DAMAGED: 'Damaged', VENDOR: 'To Vendor' },
    documents: ['GOODS_LIST'],
    ...extra,
  };
}

function serve(detail: DayDetail, after: DayDetail = detail) {
  apiRequest.mockImplementation((path, options) => {
    if (options?.method === 'POST') return Promise.resolve(after);
    if (path === '/ecommerce-handovers') return Promise.resolve({ stages, days: [detail] });
    return Promise.resolve(detail);
  });
}
const posted = () => apiRequest.mock.calls.find(([, o]) => o?.method === 'POST');

async function confirm(button: string) {
  fireEvent.click(await screen.findByRole('button', { name: button }));
  const dialog = await screen.findByRole('alertdialog');
  fireEvent.click(within(dialog).getByRole('button', { name: button }));
  await waitFor(() => {
    expect(posted()).toBeDefined();
  });
  return dialog;
}

beforeEach(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
});
afterEach(() => {
  apiRequest.mockReset();
  apiDownload.mockReset();
  vi.unstubAllGlobals();
});

describe('E-Commerce goods, all dates', () => {
  it('shows where each date stands and what is open', async () => {
    serve(day('AT_GATE', { drafts: 5, unanswered: 2 }));
    const onOpen = vi.fn();
    render(<EcomGoodsPage onOpen={onOpen} />);
    expect((await screen.findAllByText('Stage AT_GATE')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('5 gate entry not finished').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Your turn').length).toBeGreaterThan(0);
    fireEvent.change(screen.getByLabelText('Goods date from'), { target: { value: DATE } });
    fireEvent.click(screen.getByLabelText('Show finished dates also'));
    await waitFor(() => {
      expect(apiRequest).toHaveBeenLastCalledWith('/ecommerce-handovers', {
        query: { date_from: DATE, date_to: undefined, open_only: false },
      });
    });
    const [status] = await screen.findAllByText('Stage AT_GATE');
    if (!status) throw new Error('no row');
    fireEvent.click(status);
    expect(onOpen).toHaveBeenCalledWith(DATE);
  });
});

describe('E-Commerce goods of one date', () => {
  it('Executive: prints the list and issues the whole date', async () => {
    apiDownload.mockResolvedValue(undefined);
    serve(day('AT_GATE'), day('ISSUED', { can_act: false }));
    render(<EcomGoodsDayPage date={DATE} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Goods List' }));
    expect(apiDownload.mock.calls[0]?.[1]).toEqual({ document: 'GOODS_LIST' });
    await confirm('Issue to Technician');
    expect(posted()?.[0]).toBe(`/ecommerce-handovers/${DATE}/issue`);
    expect(posted()?.[1]?.idempotencyKey).toBe('web-test-key');
    expect(await screen.findByText(/Stage ISSUED\.$/)).toBeTruthy();
    expect(screen.queryByTestId('ecom-goods-next')).toBeNull();
  });

  it('a different product stays with the Executive (DEC-111)', async () => {
    serve(
      day('AT_GATE', {
        held_qty: 1,
        held: [
          {
            return_id: 'r-9',
            return_no: 'ECR/2026-27/00051',
            platform_label: 'Flipkart',
            order_id: 'OD-9',
            product_name: 'A toy car',
            qty: 1,
            status_label: 'Ticket pending',
          },
        ],
      }),
    );
    render(<EcomGoodsDayPage date={DATE} onBack={vi.fn()} />);
    const held = await screen.findByTestId('ecom-goods-held');
    expect(held).toHaveTextContent('Kept with E-Commerce Executive: 1 pc');
    expect(held).toHaveTextContent('A toy car');
    expect(held).toHaveTextContent('ECR/2026-27/00051');
    expect(screen.getAllByTestId('ecom-goods-line')).toHaveLength(2);
    const dialog = await confirm('Issue to Technician');
    expect(dialog).toHaveTextContent('Pieces to the Technician6');
    expect(dialog).toHaveTextContent('Different product, stays with you1');
  });

  it('an unfinished gate entry holds the date', async () => {
    serve(day('AT_GATE', { drafts: 1 }));
    render(<EcomGoodsDayPage date={DATE} onBack={vi.fn()} />);
    expect(await screen.findByTestId('ecom-goods-next')).toBeDisabled();
    expect(screen.getByText(/1 gate entry of this date is not finished/)).toBeTruthy();
  });

  it('Technician: a missing piece needs a reason', async () => {
    serve(day('ISSUED'));
    render(<EcomGoodsDayPage date={DATE} onBack={vi.fn()} />);
    const qty = await screen.findByLabelText('Received: Digital Thermometer');
    fireEvent.change(qty, { target: { value: '4' } });
    expect(screen.getByText('Give the reason')).toBeTruthy();
    expect(screen.getByTestId('ecom-goods-next')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Reason: Digital Thermometer'), {
      target: { value: 'Empty box' },
    });
    await confirm('Receive goods');
    expect(posted()?.[1]?.body).toEqual({
      lines: [
        { line_id: 'l-1', qty: 4, note: 'Empty box' },
        { line_id: 'l-2', qty: 1, note: null },
      ],
    });
  });

  it('Technician: the rest is good', async () => {
    serve(
      day('AT_TECHNICIAN', {
        lines: [line({ tech_received_qty: 5 }), other({ tech_received_qty: 1 })],
      }),
    );
    render(<EcomGoodsDayPage date={DATE} onBack={vi.fn()} />);
    const damaged = await screen.findByLabelText('Damaged: Digital Thermometer');
    fireEvent.change(damaged, { target: { value: '6' } });
    expect(screen.getByTestId('ecom-goods-next')).toBeDisabled();
    fireEvent.change(damaged, { target: { value: '1' } });
    fireEvent.change(screen.getByLabelText('To Vendor: Digital Thermometer'), {
      target: { value: '1' },
    });
    const dialog = await confirm('Save the result');
    expect(dialog).toHaveTextContent('Good / Ok4');
    expect(posted()?.[1]?.body).toEqual({
      lines: [
        { line_id: 'l-1', good_qty: 3, damaged_qty: 1, vendor_qty: 1 },
        { line_id: 'l-2', good_qty: 1, damaged_qty: 0, vendor_qty: 0 },
      ],
    });
  });

  it('Accounts: add at 0 value or remove; waits for open Credit Notes', async () => {
    const lines = [
      line({
        tech_received_qty: 5,
        good_qty: 3,
        damaged_qty: 1,
        vendor_qty: 1,
        store_received_qty: 3,
      }),
      line({
        id: 'l-3',
        product_name: 'Oval',
        tech_received_qty: 5,
        good_qty: 1,
        damaged_qty: 4,
        vendor_qty: 0,
        store_received_qty: 1,
        cn_qty: 3,
      }),
    ];
    serve(day('STORE_RECEIVED', { lines, cn_open: 1 }));
    const view = render(<EcomGoodsDayPage date={DATE} onBack={vi.fn()} />);
    expect(await screen.findByText('Add 1 at 0 value')).toBeTruthy();
    expect(screen.getByText('Remove 2')).toBeTruthy();
    expect(screen.getByTestId('ecom-goods-next')).toBeDisabled();
    view.unmount();
    serve(day('STORE_RECEIVED', { lines }));
    render(<EcomGoodsDayPage date={DATE} onBack={vi.fn()} />);
    fireEvent.change(await screen.findByLabelText(/Note for the slip/), {
      target: { value: ' JV 12 ' },
    });
    await confirm('Mark as adjusted');
    expect(posted()?.[1]?.body).toEqual({ note: 'JV 12' });
  });

  it('other roles only read; an error shows the request id and a retry', async () => {
    serve(day('CATEGORISED', { can_act: false }));
    const view = render(<EcomGoodsDayPage date={DATE} onBack={vi.fn()} />);
    expect(await screen.findAllByTestId('ecom-goods-line')).toHaveLength(2);
    expect(screen.queryByTestId('ecom-goods-next')).toBeNull();
    expect(screen.queryByRole('spinbutton')).toBeNull();
    view.unmount();
    apiRequest.mockRejectedValue(new Error('Not reachable'));
    render(<EcomGoodsDayPage date="2026-12-27" onBack={vi.fn()} />);
    expect(await screen.findByText(/req-goods/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /retry|try again/i })).toBeTruthy();
  });
});
