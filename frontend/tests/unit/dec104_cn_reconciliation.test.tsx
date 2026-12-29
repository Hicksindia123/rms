import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  cnOverviewApi,
  cnReviewApi,
  marketplaceApi,
  refundCnApi,
} from '@/features/cn-reconciliation/api';
import { CnOverviewPage } from '@/features/cn-reconciliation/CnOverviewPage';
import { CnReviewSheetPage } from '@/features/cn-reconciliation/CnReviewSheetPage';
import { rupees } from '@/features/cn-reconciliation/format';
import { MarketplaceImportPage } from '@/features/cn-reconciliation/MarketplaceImportPage';
import { RefundPreparationPage } from '@/features/cn-reconciliation/RefundPreparationPage';
import type {
  ImportBatch,
  Overview,
  Preparation,
  ReviewLine,
  ReviewSheet,
  SourceRow,
} from '@/features/cn-reconciliation/types';
import { entryPath } from '@/features/journey/screens';
import { ApiError } from '@/lib/api/client';

/** DEC-104: Credit Note reconciliation screens, rendered from backend-shaped payloads. */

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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const AMOUNTS = {
  taxable_value: '175.00',
  cgst_amount: '0.00',
  sgst_amount: '0.00',
  igst_amount: '8.75',
  total_value: '183.75',
};

const line = (over: Partial<ReviewLine> = {}): ReviewLine => ({
  gs_item_id: 'i-1',
  line_no: 1,
  product_id: 'p-1',
  product_code: 'ITM-1',
  product_name: 'DMT-102',
  qty: 2,
  rate_source: 'GP_LATEST',
  rate_reason: null,
  bill_no: 'INV-9',
  bill_date: '2026-03-01',
  gp_party_name: 'SHARMA MED',
  gp_product_name: 'DMT 102',
  rate: '100.00',
  discount_pct: '12.50',
  net_rate: '87.50',
  gst_pct: '5.00',
  gst_basis: 'BILL',
  purchased_qty: '50',
  ...AMOUNTS,
  problem: null,
  warnings: [],
  candidates: [],
  ...over,
});

const sheet = (over: Partial<ReviewSheet> = {}): ReviewSheet => ({
  gs_id: 'gs-1',
  gs_no: 'GS/1',
  gs_status: 'ACCOUNTS_PENDING',
  gs_date: '2026-11-01',
  party_name: 'Sharma Medicos',
  slip_no: 'RSA/1',
  version_no: 1,
  approved_at: '2026-11-03T10:00:00Z',
  cn_qty: 2,
  cn_status: 'PENDING',
  cn_no: null,
  cn_date: null,
  cn_value: null,
  issued_by_name: null,
  issued_at: null,
  challan_status: 'PENDING',
  challan_no: null,
  slip_id: 'slip-1',
  party_id: 'party-1',
  party_code: 'P-1',
  state_code: 'DL',
  is_inter_state: true,
  gp_party_names: ['SHARMA MED'],
  lines: [line()],
  totals: { qty: 2, ...AMOUNTS },
  can_issue: true,
  can_map: true,
  blockers: [],
  gp: {
    imported_at: '2026-11-03T08:00:00Z',
    lines: 1000,
    last_bill_date: '2026-11-02',
    auto_enabled: true,
    interval_minutes: 60,
    checked_at: '2026-11-03T09:00:00Z',
    outcome: 'UNCHANGED',
    message: null,
  },
  ...over,
});

const renderSheet = () =>
  render(
    <CnReviewSheetPage
      gsId="gs-1"
      onBack={vi.fn()}
      onOpenGs={vi.fn()}
      onOpenAccountsEntry={vi.fn()}
    />,
  );

describe('CN Review Sheet', () => {
  it('issues the shown total once, even when the button is clicked twice', async () => {
    vi.spyOn(cnReviewApi, 'sheet').mockResolvedValue(sheet());
    const issue = vi
      .spyOn(cnReviewApi, 'issue')
      .mockResolvedValue(sheet({ cn_status: 'ISSUED', cn_no: 'CN-5', can_issue: false }));
    renderSheet();
    expect(await screen.findByTestId('cn-totals')).toHaveTextContent('₹ 183.75');
    expect(screen.getByTestId('cn-line-1')).toHaveTextContent('Approved qty 2');
    expect(screen.queryByRole('spinbutton')).toBeNull(); // no quantity can be typed

    fireEvent.click(screen.getByRole('button', { name: 'Issue CN' }));
    const confirm = screen.getByRole('button', { name: 'Issue CN for ₹ 183.75' });
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/CN Number/), { target: { value: ' CN-5 ' } });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(await screen.findByTestId('issued-cn')).toHaveTextContent('CN-5');
    expect(issue).toHaveBeenCalledTimes(1);
    expect(issue.mock.calls[0]?.[1]).toMatchObject({
      slip_id: 'slip-1',
      cn_no: 'CN-5',
      expected_total: '183.75',
    });
    // The Challan stays pending: the two are independent.
    expect(screen.getByText('Pending')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Issue CN' })).toBeNull();
  });

  it('shows no total and no issue button while a rate is unclear, and takes a choice', async () => {
    const candidate = {
      line_key: 'k-1',
      bill_no: 'A',
      bill_date: '2026-03-01',
      product_name: 'DMT 102',
      quantity: '10.000',
      rate: '100.00',
      discount_pct: '0.00',
      net_rate: '100.00',
      gst_pct: '5.00',
    };
    vi.spyOn(cnReviewApi, 'sheet').mockResolvedValue(
      sheet({
        lines: [line({ problem: 'RATE_CONFLICT', candidates: [candidate], total_value: null })],
        totals: null,
        can_issue: false,
        blockers: ['Item #1 DMT-102: the latest invoice date has different rates'],
      }),
    );
    const choose = vi.spyOn(cnReviewApi, 'chooseRate').mockResolvedValue(sheet());
    renderSheet();
    expect(await screen.findByTestId('blockers')).toHaveTextContent('different rates');
    expect(screen.queryByTestId('cn-totals')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Set the rate' }));
    const save = screen.getByRole('button', { name: 'Use this rate' });
    fireEvent.click(screen.getByRole('radio', { name: /A · / }));
    expect(save).toBeDisabled(); // a reason is required
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: 'Bill of this lot' } });
    fireEvent.click(save);
    await screen.findByTestId('cn-totals');
    expect(choose.mock.calls[0]?.slice(0, 3)).toEqual([
      'gs-1',
      'i-1',
      { line_key: 'k-1', reason: 'Bill of this lot' },
    ]);
  });

  it('shows an error with retry', async () => {
    const get = vi
      .spyOn(cnReviewApi, 'sheet')
      .mockRejectedValueOnce(new ApiError(500, 'X', 'Broken', null, 'req-1'))
      .mockResolvedValue(sheet());
    renderSheet();
    fireEvent.click(await screen.findByRole('button', { name: /retry|try again/i }));
    await screen.findByTestId('cn-totals');
    expect(get).toHaveBeenCalledTimes(2);
  });
});

const ROW: SourceRow = {
  id: 'tx-1',
  event_type: 'REFUND',
  event_date: '2026-10-20',
  order_date: '2026-10-01',
  listing_id: 'B0TEST',
  sku: 'DMT',
  product_title: 'Thermometer pack of 3',
  qty: 1,
  product_id: null,
  product_text: null,
  pieces: null,
  used: 0,
  taken_back: false,
  invoice_no: 'IN-1',
  invoice_date: '2026-10-02',
  marketplace_cn_no: 'C-1',
  marketplace_cn_date: '2026-10-20',
  ship_state: 'DELHI',
  gross_amount: '200.00',
  seller_discount: '0.00',
  platform_discount: '0.00',
  shipping_amount: '0.00',
  gst_pct: '5.00',
  flags: ['TOTAL_DIFFERS'],
  ...AMOUNTS,
};

const preparation = (over: Partial<Preparation> = {}): Preparation => ({
  return_id: 'r-1',
  return_no: 'ECR/1',
  entry_date: '2026-10-25',
  platform_code: 'AMAZON',
  platform_label: 'Amazon',
  order_id: '404-1',
  status: 'UNBOXED',
  status_label: 'Unboxed',
  resolved_at: '2026-10-25T10:00:00Z',
  resolution_note: null,
  items: [
    {
      item_id: 'i-1',
      line_no: 1,
      product_id: 'p-1',
      product_text: 'ITM-1 - DMT-102',
      returned_qty: 3,
      refund_qty: 2,
      match_status: 'ITEM_NOT_MATCHED',
      lines: [],
    },
  ],
  rows: [ROW],
  totals: null,
  warnings: [],
  blockers: ['ITM-1 - DMT-102: no listing of the order is confirmed as this product'],
  credit_note: null,
  can_edit: true,
  can_issue: false,
  business_today: '2026-10-26',
  ...over,
});

const ready = preparation({
  items: [
    {
      item_id: 'i-1',
      line_no: 1,
      product_id: 'p-1',
      product_text: 'ITM-1 - DMT-102',
      returned_qty: 3,
      refund_qty: 2,
      match_status: 'CONFIRMED',
      lines: [
        {
          item_id: 'i-1',
          basis: 'REFUND_ROW',
          pieces: 2,
          gst_pct: '5.00',
          reason: 'Two came back',
          transaction_id: 'tx-1',
          row_pieces: 3,
          ...AMOUNTS,
        },
      ],
    },
  ],
  rows: [{ ...ROW, product_id: 'p-1', product_text: 'ITM-1 - DMT-102', pieces: 3 }],
  totals: AMOUNTS,
  blockers: [],
  can_issue: true,
});

const renderPreparation = () =>
  render(<RefundPreparationPage returnId="r-1" onBack={vi.fn()} onOpenReturn={vi.fn()} />);

describe('E-Commerce CN Preparation Sheet', () => {
  it('matches a listing, verifies a refund with a reason and issues the credit note', async () => {
    vi.spyOn(refundCnApi, 'sheet').mockResolvedValue(preparation());
    const listing = vi
      .spyOn(refundCnApi, 'confirmListing')
      .mockResolvedValue({ ...ready, totals: null, can_issue: false });
    const choose = vi.spyOn(refundCnApi, 'chooseMatch').mockResolvedValue(ready);
    const issue = vi.spyOn(refundCnApi, 'issue').mockResolvedValue({
      ...ready,
      can_issue: false,
      can_edit: false,
      credit_note: {
        cn_no: 'E-1',
        cn_date: '2026-10-26',
        cn_value: '183.75',
        remarks: null,
        created_at: '2026-10-26T10:00:00Z',
        created_by_name: 'Accounts',
      },
    });
    renderPreparation();
    expect(await screen.findByTestId('blockers')).toHaveTextContent('no listing');
    expect(screen.getByText('Product not matched')).toBeInTheDocument();
    expect(
      screen.getByText('Taxable value + GST differs from the invoice total'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Issue CN' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Match to an RMS product' }));
    fireEvent.change(screen.getByLabelText(/RMS product/), { target: { value: 'p-1' } });
    fireEvent.change(screen.getByLabelText(/Pieces in one unit/), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm the match' }));
    await waitFor(() => {
      expect(screen.queryByTestId('listing-dialog')).toBeNull();
    });
    expect(listing.mock.calls[0]?.slice(0, 3)).toEqual([
      'r-1',
      'tx-1',
      { product_id: 'p-1', pieces_per_unit: 3 },
    ]);

    fireEvent.click(screen.getByRole('button', { name: 'Verify by hand' }));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.click(dialog.getByRole('checkbox'));
    expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.change(dialog.getByLabelText(/Reason/), { target: { value: 'Two came back' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
    await screen.findByTestId('cn-totals');
    expect(choose.mock.calls[0]?.[2]).toEqual({
      transaction_ids: ['tx-1'],
      reason: 'Two came back',
    });
    expect(screen.getByText(/2 of 3 pcs of the marketplace refund/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Issue CN' }));
    fireEvent.change(screen.getByLabelText(/CN Number/), { target: { value: 'E-1' } });
    fireEvent.click(screen.getByRole('button', { name: /^Issue CN for/ }));
    expect(await screen.findByTestId('issued-cn')).toHaveTextContent('E-1');
    expect(issue.mock.calls[0]?.[1]).toEqual({
      cn_no: 'E-1',
      cn_date: '2026-10-26',
      expected_total: '183.75',
      remarks: null,
    });
  });

  it('is read-only without the right to issue', async () => {
    vi.spyOn(refundCnApi, 'sheet').mockResolvedValue({
      ...ready,
      can_edit: false,
      can_issue: false,
    });
    renderPreparation();
    await screen.findByTestId('cn-totals');
    for (const name of ['Issue CN', 'Verify by hand', 'Change the RMS product']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
  });
});

const BATCH: ImportBatch = {
  id: 'b-1',
  marketplace: 'AMAZON',
  report_kind: 'AMAZON_MTR_B2C',
  file_name: 'mtr.zip',
  rows_total: 10,
  rows_new: 6,
  rows_duplicate: 2,
  rows_updated: 0,
  rows_locked: 1,
  rows_failed: 1,
  first_event: '2026-10-01',
  last_event: '2026-10-31',
  uploaded_at: '2026-11-01T10:00:00Z',
  uploaded_by_name: 'Exec',
};

describe('Marketplace import', () => {
  it('uploads one report, shows its statistics and the rows that need attention', async () => {
    vi.spyOn(marketplaceApi, 'history').mockResolvedValue({
      can_import: true,
      max_file_mb: 40,
      batches: [],
    });
    vi.spyOn(marketplaceApi, 'returnMatches').mockResolvedValue({ rows: [] });
    vi.spyOn(marketplaceApi, 'issues').mockResolvedValue({
      batch: BATCH,
      issues: [{ source_row: 4, kind: 'FAILED', order_id: '404-1', reason: 'No quantity' }],
      truncated: false,
    });
    const upload = vi.spyOn(marketplaceApi, 'upload').mockResolvedValue(BATCH);
    render(<MarketplaceImportPage />);
    const amazon = within(await screen.findByTestId('import-amazon'));
    expect(amazon.getByRole('button', { name: 'Import Amazon report' })).toBeDisabled();
    const file = new File(['x'], 'mtr.zip');
    fireEvent.change(amazon.getByLabelText('Amazon report file'), { target: { files: [file] } });
    fireEvent.click(amazon.getByRole('button', { name: 'Import Amazon report' }));
    expect(await amazon.findByRole('status')).toHaveTextContent(
      '6 new · 2 already there · 0 changed · 1 kept (CN issued) · 1 not read',
    );
    expect(upload.mock.calls[0]?.slice(0, 2)).toEqual(['AMAZON', file]);
    fireEvent.click(amazon.getByRole('button', { name: 'See the rows' }));
    expect(await screen.findByText('No quantity')).toBeInTheDocument();
  });

  it('has no upload without the right to import', async () => {
    vi.spyOn(marketplaceApi, 'history').mockResolvedValue({
      can_import: false,
      max_file_mb: 40,
      batches: [BATCH],
    });
    vi.spyOn(marketplaceApi, 'returnMatches').mockResolvedValue({ rows: [] });
    render(<MarketplaceImportPage />);
    await screen.findAllByText('mtr.zip');
    expect(screen.queryByTestId('import-amazon')).toBeNull();
  });
});

describe('Credit Note and Challan overview', () => {
  it('shows both statuses apart and filters', async () => {
    const data: Overview = {
      counts: {
        rows: 1,
        offline_cn_pending: 1,
        offline_cn_issued: 0,
        offline_cn_value: '0',
        ecom_cn_pending: 0,
        ecom_cn_issued: 0,
        ecom_cn_value: '0',
        challan_pending: 0,
        challan_issued: 1,
      },
      rows: [
        {
          channel: 'OFFLINE',
          ref_id: 'gs-1',
          ref_no: 'GS/1',
          ref_date: '2026-11-01',
          platform_code: null,
          platform_label: null,
          party_or_order: 'Sharma Medicos',
          cn_status: 'PENDING',
          match_status: null,
          cn_no: null,
          cn_date: null,
          cn_value: null,
          cn_by_name: null,
          cn_at: null,
          challan_status: 'ISSUED',
          challan_no: 'CH/A7',
          challan_date: '2026-11-04',
          challan_by_name: 'Accounts',
          challan_at: '2026-11-04T10:00:00Z',
        },
      ],
      truncated: false,
    };
    const get = vi.spyOn(cnOverviewApi, 'get').mockResolvedValue(data);
    const onOpen = vi.fn();
    render(<CnOverviewPage onOpen={onOpen} />);
    const [doc] = await screen.findAllByText('Issued · CH/A7');
    expect(doc).toBeInTheDocument();
    expect(screen.getAllByText('Pending').length).toBeGreaterThan(0);
    const [cell] = screen.getAllByText('Sharma Medicos');
    if (cell) fireEvent.click(cell);
    expect(onOpen).toHaveBeenCalledWith(data.rows[0]);
    const [channel] = screen.getAllByLabelText('Channel');
    if (channel) fireEvent.change(channel, { target: { value: 'OFFLINE' } });
    const [apply] = screen.getAllByRole('button', { name: /apply/i });
    if (apply) fireEvent.click(apply);
    await waitFor(() => {
      expect(get).toHaveBeenLastCalledWith(expect.objectContaining({ channel: 'OFFLINE' }));
    });
  });

  it('formats money and knows the menu paths', () => {
    expect(rupees('1234567.5')).toBe('₹ 12,34,567.50');
    expect(rupees(null)).toBe('—');
    for (const key of ['marketplace-import', 'cn-review', 'cn-overview']) {
      expect(entryPath({ code: 'X', screen_key: key })).toBe(`/${key}`);
    }
  });
});
