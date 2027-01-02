/**
 * DEC-121: the online returns goods: quality, carton slips, packaging, Main Store, RI ledger,
 * vendor and reconciliation. Payloads have the shape of backend online_returns/schemas.py; only
 * HTTP is mocked.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { apiRequest, apiDownload } = vi.hoisted(() => ({
  apiRequest: vi.fn<(path: string, options?: Record<string, unknown>) => Promise<unknown>>(),
  apiDownload: vi.fn<(...args: unknown[]) => Promise<void>>(),
}));
vi.mock('@/lib/api/client', async (load) => ({
  ...(await load<typeof import('@/lib/api/client')>()),
  apiRequest,
  apiDownload,
  newIdempotencyKey: () => 'web-test-key',
}));

import { EcomGoodsDayPage } from '@/features/ecommerce-returns/EcomGoodsDayPage';
import { EcomGoodsPage } from '@/features/ecommerce-returns/EcomGoodsPage';
import { EcomLedgerPage } from '@/features/ecommerce-returns/EcomLedgerPage';
import { EcomReconciliationDayPage } from '@/features/ecommerce-returns/EcomReconciliationPage';
import type {
  CartonSlip,
  CategorySlip,
  DayDetail,
  GoodsItem,
  PackagingLine,
  ReconDetail,
  RiEntry,
  Transfer,
  TransferLine,
} from '@/features/ecommerce-returns/online';
import {
  followQty,
  noQuality,
  qualityError,
  toApi,
  type QualityDraft,
} from '@/features/ecommerce-returns/quality';

const DATE = '2026-12-30';
const qualities = [
  { code: 'GOOD', label: 'Good' },
  { code: 'DAMAGED', label: 'Damaged' },
  { code: 'OTHER_BRAND', label: 'Other Brand' },
  { code: 'WRONG_PRODUCT', label: 'Wrong / Different Product' },
];
const nobody = {
  quality: false,
  executive: false,
  packaging: false,
  ri: false,
  store: false,
  accounts: false,
  correct: false,
};
const item = (extra: Partial<GoodsItem> = {}): GoodsItem => ({
  item_id: 'i-1',
  return_id: 'r-1',
  return_no: 'ECR/1',
  platform_label: 'Amazon',
  order_id: '408-1',
  return_status: 'IN_CHECKING',
  is_ours: true,
  product_code: 'NEB-210',
  product_name: 'Nebulizer',
  qty: 3,
  qualities: [],
  hint: null,
  ...extra,
});
const slip = (extra: Partial<CartonSlip> = {}): CartonSlip => ({
  id: 's-1',
  slip_no: 'ECS/1',
  product_code: 'NEB-210',
  product_name: 'Nebulizer',
  quality_code: 'GOOD',
  qty: 2,
  carton_no: 1,
  carton_count: 1,
  status: 'OPEN',
  handover_no: null,
  handed_at: null,
  handed_by: null,
  prints: 0,
  last_printed_at: null,
  return_nos: ['ECR/1'],
  ...extra,
});
const category = (extra: Partial<CategorySlip> = {}): CategorySlip => ({
  code: 'GOOD',
  label: 'Good',
  slip_no: 'ECB/1-G',
  qty: 2,
  returns: 1,
  lines: [
    {
      product_code: 'NEB-210',
      product_name: 'Nebulizer',
      quality_code: 'GOOD',
      qty: 2,
      vendor: false,
    },
  ],
  return_nos: ['ECR/1'],
  slip_ids: ['s-1'],
  open_ids: ['s-1'],
  handed_at: null,
  handed_by: null,
  prints: 0,
  last_printed_at: null,
  ...extra,
});
const pack = (extra: Partial<PackagingLine> = {}): PackagingLine => ({
  id: 'p-1',
  source: 'GATE',
  product_code: 'NEB-210',
  product_name: 'Nebulizer',
  handed_qty: 20,
  received_qty: null,
  receive_note: null,
  corrected_out: 0,
  packaged_qty: null,
  not_available_qty: null,
  sent_qty: 0,
  stored_qty: 0,
  missing_qty: 0,
  ready_qty: 0,
  received_by: null,
  remarks: null,
  ...extra,
});
const entry = (extra: Partial<RiEntry> = {}): RiEntry => ({
  id: 'e-1',
  entry_date: DATE,
  return_id: 'r-1',
  return_no: 'ECR/1',
  order_id: '408-1',
  item_id: 'i-1',
  quality_code: 'DAMAGED',
  product_code: 'NEB-210',
  product_name: 'Nebulizer',
  found_desc: null,
  instead_of: null,
  handed_qty: 3,
  received_qty: 3,
  receive_note: null,
  received_at: '2026-12-30T10:00:00Z',
  vendor_eligible: true,
  available: 3,
  vendor_pending: 3,
  vendor_sent: 0,
  vendor_back: 0,
  at_vendor: 0,
  to_check: 0,
  corrected_out: 0,
  vendor_state: 'NOT_SENT',
  ...extra,
});
const day = (extra: Partial<DayDetail> = {}): DayDetail => ({
  entry_date: DATE,
  batch_no: 'ECB/1',
  stage: 'IN_PROGRESS',
  stage_label: 'Goods moving',
  since: null,
  orders: 1,
  drafts: 0,
  received: 3,
  good: 2,
  damaged: 1,
  other_brand: 0,
  wrong_product: 0,
  unclassified: 0,
  cn: 0,
  store: 0,
  adjusted: 0,
  wait_quality: 0,
  wait_executive: 0,
  wait_packaging: 0,
  wait_ri: 0,
  wait_store: 0,
  not_available: 0,
  discrepancy: 0,
  unanswered: 0,
  cn_open: 0,
  posted: false,
  can_act: true,
  qualities,
  quality_choices: {
    ours: qualities.filter((q) => q.code !== 'OTHER_BRAND'),
    different: [
      { code: 'OTHER_BRAND', label: 'Other Brand' },
      { code: 'WRONG_PRODUCT', label: 'Different Product' },
    ],
  },
  can: nobody,
  items: [item({ qualities: [{ quality_code: 'GOOD', qty: 3, found_desc: null, found: [] }] })],
  slip_groups: [],
  slips: [],
  category_slips: [],
  packaging: [],
  transfers: [],
  ri_entries: [],
  ...extra,
});

function serve(detail: unknown) {
  apiRequest.mockResolvedValue(detail);
}
const posts = () => apiRequest.mock.calls.filter(([, o]) => o?.method === 'POST');
async function posted() {
  await waitFor(() => {
    expect(posts().length).toBeGreaterThan(0);
  });
  const [path, options] = posts()[0] ?? [];
  expect(options?.idempotencyKey).toBe('web-test-key');
  return { path, body: options?.body };
}
const show = (detail: DayDetail) => {
  serve(detail);
  render(<EcomGoodsDayPage date={DATE} onBack={vi.fn()} />);
};
const set = (label: string, value: string) => {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
};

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

describe('item quality', () => {
  const draft = (counts: QualityDraft['counts'], received: QualityDraft['received'] = []) => ({
    counts,
    received,
  });
  it('accounts for every piece exactly', () => {
    expect(qualityError(noQuality, 3, true)).toMatch(/Choose/);
    expect(qualityError(draft({ GOOD: '2' }), 3, true)).toMatch(/add up to 2; 3/);
    expect(qualityError(draft({ GOOD: '3', DAMAGED: '1' }), 3, true)).toMatch(/add up to 4; 3/);
    expect(qualityError(draft({ GOOD: '2.5', DAMAGED: '0.5' }), 3, true)).toMatch(/whole/);
  });
  it('DEC-124: Wrong Product names the other product of ours and its condition', () => {
    const wrong = { GOOD: '1', WRONG_PRODUCT: '2', DAMAGED: '0' };
    const b = { productId: 'b', condition: 'GOOD' as const, qty: '' };
    expect(qualityError(draft(wrong), 3, true)).toMatch(/Choose the product that was received/);
    expect(qualityError(draft(wrong, [{ ...b, condition: '' }]), 3, true)).toMatch(/condition/);
    expect(qualityError(draft(wrong, [b]), 3, true, 'b')).toMatch(/the one we sent/);
    // One received product takes all pieces; several are counted.
    expect(qualityError(draft(wrong, [b]), 3, true, 'a')).toBeNull();
    expect(toApi(draft(wrong, [b]), true)).toEqual([
      { quality_code: 'GOOD', qty: 1, found: [] },
      {
        quality_code: 'WRONG_PRODUCT',
        qty: 2,
        found: [{ product_id: 'b', quality_code: 'GOOD', qty: 2 }],
      },
    ]);
    const two = [
      { ...b, qty: '1' },
      { ...b, condition: 'DAMAGED' as const, qty: '2' },
    ];
    expect(qualityError(draft(wrong, two), 3, true)).toMatch(/add up to 3; 2/);
    // A different product keeps its own text; nothing of ours was received.
    expect(qualityError(draft({ WRONG_PRODUCT: '3' }), 3, false)).toBeNull();
    expect(toApi(draft({ WRONG_PRODUCT: '3' }), false)[0]?.found).toEqual([]);
  });
  it('follows the quantity only while all pieces have one quality', () => {
    expect(followQty(draft({ GOOD: '1' }), '5').counts).toEqual({ GOOD: '5' });
    const split = draft({ GOOD: '1', DAMAGED: '1' });
    expect(followQty(split, '5')).toBe(split);
  });
});

describe('all dates', () => {
  it('shows what waits and opens a date', async () => {
    const onOpen = vi.fn();
    serve({
      qualities,
      stages: [],
      days: [day({ stage_label: 'Quality', wait_packaging: 5, cn_open: 2 })],
    });
    render(<EcomGoodsPage onOpen={onOpen} />);
    expect((await screen.findAllByText('5 pc with Packaging')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('2 Credit Note pending').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByLabelText('Show finished dates also'));
    await waitFor(() => {
      expect(apiRequest).toHaveBeenLastCalledWith('/online-returns/days', {
        query: { date_from: undefined, date_to: undefined, open_only: false },
      });
    });
    fireEvent.click((await screen.findAllByText('Quality'))[0] as HTMLElement);
    expect(onOpen).toHaveBeenCalledWith(DATE);
  });
});

describe('one date', () => {
  it('Gate User records the quality of pieces without one', async () => {
    show(
      day({
        batch_no: null,
        stage: 'QUALITY',
        unclassified: 3,
        can: { ...nobody, quality: true },
        items: [item({ hint: 'Technician result of this product: 9 Good, 1 Vendor' })],
      }),
    );
    expect(await screen.findByText(/9 Good, 1 Vendor/)).toBeTruthy();
    const save = screen.getByTestId('save-qualities');
    expect(save).toBeDisabled();
    set('Good', '2');
    expect(save).toBeDisabled();
    set('Damaged', '1');
    fireEvent.click(save);
    expect(await posted()).toEqual({
      path: `/online-returns/days/${DATE}/qualities`,
      body: {
        items: [
          {
            item_id: 'i-1',
            qualities: [
              { quality_code: 'GOOD', qty: 2, found: [] },
              { quality_code: 'DAMAGED', qty: 1, found: [] },
            ],
          },
        ],
        reason: null,
      },
    });
  });

  const handed = (qualities: GoodsItem['qualities']) =>
    day({ can: { ...nobody, correct: true }, items: [item({ qualities })] });
  const openReturns = async () => {
    fireEvent.click(await screen.findByRole('button', { name: /Returns of this date/ }));
  };
  const serveWithProducts = (detail: DayDetail) => {
    apiRequest.mockImplementation((path: string) =>
      Promise.resolve(
        path === '/ecommerce-returns/lookups/products'
          ? [{ id: 'b', code: 'NEB-215', name: 'Small Nebulizer' }]
          : detail,
      ),
    );
    render(<EcomGoodsDayPage date={DATE} onBack={vi.fn()} />);
  };

  it('DEC-124: after the handover a good piece becomes the product really received', async () => {
    serveWithProducts(handed([{ quality_code: 'GOOD', qty: 3, found_desc: null, found: [] }]));
    await openReturns();
    fireEvent.click(await screen.findByRole('button', { name: /Change the quality of ECR\/1/ }));
    fireEvent.change(screen.getByLabelText('To'), { target: { value: 'WRONG_PRODUCT' } });
    const save = screen.getByRole('button', { name: 'Save' });
    fireEvent.change(screen.getByLabelText(/^Reason/), { target: { value: 'Opened the box' } });
    expect(save).toBeDisabled();
    fireEvent.focus(screen.getByLabelText('Product received'));
    fireEvent.click(await screen.findByRole('option', { name: /Small Nebulizer/ }));
    fireEvent.click(screen.getByLabelText('Damaged'));
    fireEvent.click(save);
    expect((await posted()).body).toEqual({
      item_id: 'i-1',
      from_quality: 'GOOD',
      to_quality: 'WRONG_PRODUCT',
      qty: 1,
      from_found: null,
      to_found: { product_id: 'b', quality_code: 'DAMAGED' },
      found_desc: null,
      product_id: null,
      reason: 'Opened the box',
    });
  });

  it('DEC-124: a received product can be taken back to the product we sent', async () => {
    serveWithProducts(
      handed([
        { quality_code: 'GOOD', qty: 1, found_desc: null, found: [] },
        {
          quality_code: 'WRONG_PRODUCT',
          qty: 2,
          found_desc: 'Small Nebulizer (NEB-215) x 2, Good',
          found: [
            {
              product_id: 'b',
              product_code: 'NEB-215',
              product_name: 'Small Nebulizer',
              quality_code: 'GOOD',
              qty: 2,
            },
          ],
        },
      ]),
    );
    await openReturns();
    expect(await screen.findByText(/Received instead: Small Nebulizer/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Change the quality of ECR\/1/ }));
    fireEvent.change(screen.getByLabelText('From'), { target: { value: 'b-GOOD' } });
    fireEvent.change(screen.getByLabelText('To'), { target: { value: 'GOOD' } });
    fireEvent.change(screen.getByLabelText(/^Reason/), { target: { value: 'It is ours' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect((await posted()).body).toMatchObject({
      from_quality: 'WRONG_PRODUCT',
      from_found: { product_id: 'b', quality_code: 'GOOD' },
      to_quality: 'GOOD',
      to_found: null,
    });
  });

  it('Executive makes one slip per category', async () => {
    show(
      day({
        batch_no: null,
        stage: 'SLIPS',
        can: { ...nobody, executive: true },
        category_slips: [
          category({ slip_no: null, slip_ids: [], open_ids: [] }),
          category({ code: 'DIFFERENT', label: 'Different / Wrong', slip_ids: [], open_ids: [] }),
        ],
      }),
    );
    fireEvent.click(await screen.findByTestId('make-slips'));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('Make 2 slips?');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Make the slips' }));
    expect(await posted()).toEqual({
      path: `/online-returns/days/${DATE}/slips`,
      body: {},
    });
  });

  it('printing never hands goods over; Handover Goods names both destinations', async () => {
    apiDownload.mockResolvedValue(undefined);
    show(
      day({
        can: { ...nobody, executive: true },
        slips: [
          slip(),
          slip({ id: 's-2', slip_no: 'ECS/2', quality_code: 'DAMAGED', qty: 1 }),
          slip({
            id: 's-3',
            slip_no: 'ECS/3',
            status: 'HANDED_OVER',
            handed_at: `${DATE}T10:00:00Z`,
          }),
        ],
        category_slips: [
          category(),
          category({
            code: 'DAMAGED',
            label: 'Damaged / Wastage',
            slip_ids: ['s-2'],
            open_ids: ['s-2'],
          }),
          category({
            code: 'DIFFERENT',
            label: 'Different / Wrong',
            slip_ids: ['s-3'],
            open_ids: [],
          }),
        ],
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Print all 3 slips' }));
    await waitFor(() => {
      expect(apiDownload).toHaveBeenCalledWith(
        `/online-returns/days/${DATE}/slips/print`,
        undefined,
        expect.any(String),
        { categories: ['GOOD', 'DAMAGED', 'DIFFERENT'] },
      );
    });
    expect(posts()).toHaveLength(0);
    fireEvent.click(await screen.findByTestId('handover-goods'));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('2 pc to Packaging');
    expect(dialog).toHaveTextContent('1 pc to Intermediate Store RI');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Handover Goods' }));
    expect((await posted()).body).toEqual({ slip_ids: ['s-1', 's-2'] });
  });

  it('Packaging: 20 received = 15 packaged + 5 not available', async () => {
    show(
      day({
        can: { ...nobody, packaging: true },
        packaging: [pack({ received_qty: 20 })],
      }),
    );
    const box = await screen.findByLabelText(/^Not available/);
    fireEvent.change(box, { target: { value: '21' } });
    expect(screen.getByRole('button', { name: 'Save packaging result' })).toBeDisabled();
    fireEvent.change(box, { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save packaging result' }));
    expect((await posted()).body).toEqual({
      lines: [{ id: 'p-1', packaged_qty: 15, not_available_qty: 5, remarks: null }],
    });
  });

  it('Main Store needs a reason for missing pieces', async () => {
    show(
      day({
        can: { ...nobody, store: true },
        transfers: [
          {
            id: 't-1',
            transfer_no: 'EST/1',
            created_at: `${DATE}T10:00:00Z`,
            created_by_name: 'Packer',
            received_at: null,
            received_by_name: null,
            lines: [
              {
                id: 'tl-1',
                product_code: 'NEB-210',
                product_name: 'Nebulizer',
                qty: 15,
                received_qty: null,
                note: null,
                resolution: null,
                resolve_note: null,
              },
            ],
          },
        ],
      }),
    );
    const accept = await screen.findByRole('button', { name: 'Accept into Main Store' });
    fireEvent.change(screen.getByLabelText(/^Counted/), { target: { value: '14' } });
    expect(accept).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/^Reason/), { target: { value: 'One missing' } });
    fireEvent.click(accept);
    expect(await posted()).toEqual({
      path: '/online-returns/store-transfers/t-1/receive',
      body: { lines: [{ id: 'tl-1', qty: 14, note: 'One missing' }] },
    });
  });

  const tline = (over: Partial<TransferLine> = {}): TransferLine => ({
    id: 'tl-1',
    product_code: 'HWB',
    product_name: 'Hot Water Bottle',
    qty: 23,
    received_qty: null,
    note: null,
    resolution: null,
    resolve_note: null,
    ...over,
  });
  const transfer = (over: Partial<Transfer> = {}): Transfer => ({
    id: 't-1',
    transfer_no: 'OGS/2026-27/0002',
    created_at: `${DATE}T10:00:00Z`,
    created_by_name: 'Packer',
    received_at: null,
    received_by_name: null,
    lines: [tline()],
    ...over,
  });
  const SHEET = [
    '/online-returns/store-transfers/t-1/handover-sheet.pdf',
    undefined,
    'OGS-2026-27-0002-returns-of-30-12-2026.pdf',
  ];
  const packed = () =>
    day({
      can: { ...nobody, packaging: true },
      packaging: [
        pack({ received_qty: 20, packaged_qty: 20, not_available_qty: 0, ready_qty: 20 }),
      ],
    });
  const issue = async () => {
    const before = packed();
    apiRequest.mockImplementation((_path: string, o?: { method?: string }) =>
      Promise.resolve(o?.method === 'POST' ? { ...before, transfers: [transfer()] } : before),
    );
    render(<EcomGoodsDayPage date={DATE} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Issue to Main Store' }));
    expect(await screen.findByText(/Issued to Main Store\. Print the handover/)).toBeVisible();
  };

  it('DEC-125: the handover sheet downloads right after the issue', async () => {
    apiDownload.mockResolvedValue(undefined);
    await issue();
    await waitFor(() => {
      expect(apiDownload.mock.calls).toEqual([SHEET]);
    });
  });

  it('DEC-125: a failed print keeps the issue and can be repeated', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    apiDownload.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
    await issue();
    expect(await screen.findByText('Could not print')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Print handover sheet OGS/2026-27/0002' }));
    await waitFor(() => {
      expect(apiDownload.mock.calls).toEqual([SHEET, SHEET]);
    });
    expect(screen.queryByText('Could not print')).toBeNull();
  });

  it('DEC-125: the Main Store counts a product once, as on the sheet', async () => {
    show(
      day({
        can: { ...nobody, store: true },
        transfers: [transfer({ lines: [tline(), tline({ id: 'tl-2', qty: 1 })] })],
      }),
    );
    const count = await screen.findByLabelText(/^Counted/);
    expect(count).toHaveValue(24);
    expect(screen.getByText(/sign the printed handover sheet/)).toBeVisible();
    fireEvent.change(count, { target: { value: '22' } });
    fireEvent.change(screen.getByLabelText(/^Reason/), { target: { value: 'Two missing' } });
    fireEvent.click(screen.getByRole('button', { name: 'Accept into Main Store' }));
    expect((await posted()).body).toEqual({
      lines: [
        { id: 'tl-1', qty: 22, note: 'Two missing' },
        { id: 'tl-2', qty: 0, note: 'Two missing' },
      ],
    });
  });

  it('keeps the qualities apart and gives other roles no controls', async () => {
    show(
      day({
        packaging: [pack()],
        slips: [slip()],
        category_slips: [category()],
        ri_entries: [entry(), entry({ id: 'e-2', quality_code: 'OTHER_BRAND', vendor_pending: 0 })],
      }),
    );
    expect(await screen.findByTestId('ri-DAMAGED')).toHaveTextContent('3 pc at RI');
    expect(screen.getByTestId('ri-DAMAGED')).toHaveTextContent('Send To Vendor - Pending 3');
    expect(screen.getByTestId('ri-OTHER_BRAND')).not.toHaveTextContent('Send To Vendor');
    expect(screen.queryByTestId('ri-WRONG_PRODUCT')).toBeNull();
    for (const name of [/Handover/, /Receive goods/, /Save/, /Print/, /Change quality/])
      expect(screen.queryByRole('button', { name })).toBeNull();
  });

  it('a date of the earlier flow offers nothing until it is moved', async () => {
    show(
      day({
        batch_no: null,
        stage: 'OLD_FLOW',
        can: { ...nobody, quality: true, executive: true },
        items: [item()],
        slip_groups: [],
      }),
    );
    expect(await screen.findByText('Recorded in the earlier Technician flow')).toBeTruthy();
    expect(screen.queryByTestId('quality-review')).toBeNull();
    expect(screen.queryByTestId('slips')).toBeNull();
  });
});

describe('ledger', () => {
  it('sends eligible damaged pieces to a vendor', async () => {
    apiRequest.mockImplementation((path) =>
      Promise.resolve(
        path.endsWith('/vendor-dispatches')
          ? { can_act: true, vendors: ['Care Tech'], rows: [] }
          : {
              qualities: qualities.slice(1),
              can_act: true,
              can_correct: false,
              can_edit_rules: false,
              totals: [
                {
                  quality_code: 'DAMAGED',
                  received: 3,
                  available: 3,
                  vendor_pending: 3,
                  at_vendor: 0,
                  to_check: 0,
                },
              ],
              rows: [entry()],
              truncated: false,
            },
      ),
    );
    render(<EcomLedgerPage />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Send To Vendor' }));
    const send = await screen.findByRole('button', { name: 'Send to vendor' });
    set('Vendor name', 'Care Tech');
    set('Challan / reference no.', 'CH-9');
    set('Date sent', '2026-12-31');
    expect(send).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/^Send \(of 3\)/), { target: { value: '2' } });
    fireEvent.click(send);
    expect(await posted()).toEqual({
      path: '/online-returns/vendor-dispatches',
      body: {
        vendor_name: 'Care Tech',
        challan_no: 'CH-9',
        sent_on: '2026-12-31',
        remarks: null,
        lines: [{ id: 'e-1', qty: 2 }],
      },
    });
  });
});

describe('reconciliation of one date', () => {
  const recon = (extra: Partial<ReconDetail> = {}): ReconDetail => ({
    entry_date: DATE,
    stage: 'ACCOUNTS',
    stage_label: 'Accounts',
    received: 10,
    good: 8,
    damaged: 2,
    other_brand: 0,
    wrong_product: 0,
    unclassified: 0,
    cn: 10,
    store: 8,
    adjusted: 0,
    batch_no: 'ECB/1',
    can_post: true,
    can_reverse: false,
    waiting: { slips: 0, cn_open: 0 },
    products: [],
    proposal: [
      {
        product_code: 'NEB-210',
        product_name: 'Nebulizer',
        cn: 10,
        store: 8,
        head_code: 'RECEIVED_DAMAGED',
        head_label: 'Received Damaged',
        qty: -2,
      },
    ],
    adjustments: [],
    returns: [],
    ...extra,
  });
  it('posts CN 10 / store 8 as -2 Received Damaged', async () => {
    serve(recon());
    render(<EcomReconciliationDayPage date={DATE} onBack={vi.fn()} />);
    const box = await screen.findByTestId('recon-adjust');
    expect(box).toHaveTextContent('CN 10 · store 8 · Received Damaged');
    expect(box).toHaveTextContent('-2');
    fireEvent.click(screen.getByTestId('post-adjustment'));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Post the adjustment' }));
    expect((await posted()).path).toBe(`/online-returns/reconciliation/${DATE}/adjustments`);
  });
  it('says why an open date cannot be posted', async () => {
    serve(
      recon({
        can_post: false,
        stage: 'IN_PROGRESS',
        waiting: { packaging_not_available: 5, cn_open: 1, slips: 0 },
      }),
    );
    render(<EcomReconciliationDayPage date={DATE} onBack={vi.fn()} />);
    expect(await screen.findByText('5 pc Packaging Not Available')).toBeTruthy();
    expect(screen.getByText('1 Credit Notes pending')).toBeTruthy();
    expect(screen.queryByTestId('post-adjustment')).toBeNull();
  });
});
