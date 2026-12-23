/**
 * DEC-93: Party Invoice Finder screen. The API client is mocked with backend-shaped payloads
 * (invoice_finder/schemas.py): party search, invoice lines, quantity x original rate, summary,
 * filters keeping quantities, validation, missing rate, over-quantity warning, states.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DialogProvider } from '@/components/ui';
import type { ApiRequestOptions } from '@/lib/api/client';

const apiRequestFn = vi.fn<(path: string, options?: ApiRequestOptions) => Promise<unknown>>();

vi.mock('@/lib/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/client')>();
  return {
    ...actual,
    apiRequest: (path: string, options?: ApiRequestOptions) => apiRequestFn(path, options),
  };
});

const { InvoiceFinderPage } = await import('@/features/invoice-finder/InvoiceFinderPage');
const { ApiError } = await import('@/lib/api/client');

const DATASET = {
  import_id: 'imp-1',
  source: 'GOOGLE_SHEET',
  source_ref: 'Item wise (gid 248957347)',
  imported_at: '2026-12-22T11:13:17Z',
  imported_by_name: 'Deepak Ji',
  rows_read: 30548,
  lines_imported: 30548,
  rows_rejected: 0,
  party_count: 1400,
  invoice_count: 10551,
  issue_counts: { RATE_MISSING: 9, DUPLICATE_ROW: 7 },
  rejected_sample: [],
};
const STATUS = { dataset: DATASET, sheet_configured: true, sheet_name: 'Item wise' };
const PARTY = {
  party_key: 'CARE MEDICAL SUPPLIES GHAZIABAD',
  party_name: 'CARE MEDICAL SUPPLIES GHAZIABAD',
  name_variants: [],
  invoice_count: 2,
  line_count: 4,
  first_bill_date: '2025-06-02',
  last_bill_date: '2026-01-15',
};
const line = (key: string, product: string, quantity: string, rate: string | null, extra = {}) => ({
  line_key: key,
  source_row: 2,
  product_name: product,
  quantity,
  rate,
  discount_pct: null,
  line_value: null,
  flags: rate === null ? ['RATE_MISSING'] : [],
  gst_pct: null,
  gst_basis: null,
  ...extra,
});
const INVOICES = {
  party: PARTY,
  line_count: 4,
  truncated: false,
  dataset_imported_at: '2026-12-22T11:13:17Z',
  invoices: [
    {
      bill_no: 'SI-001500',
      bill_date: '2026-01-15',
      bill_amount: '1000',
      lines_value_total: '1000',
      flags: [],
      other_parties: [],
      lines: [
        line('k-bp', 'N-820 DIGITAL BP MONITOR', '2', '500', {
          discount_pct: '15',
          flags: ['DISCOUNTED'],
          gst_pct: '12',
          gst_basis: 'MANUAL',
        }),
        line('k-mask', 'NEBULIZER MASK ADULT', '2', null),
      ],
    },
    {
      bill_no: 'SI-000937',
      bill_date: '2025-06-02',
      bill_amount: '45000',
      lines_value_total: '45000',
      flags: [],
      other_parties: [],
      lines: [
        line('k-dmt', 'DMT 401R DIGITAL THERMOMETER', '500', '87.22', {
          gst_pct: '18',
          gst_basis: 'BILL',
        }),
        line('k-oval', 'OVAL THERMOMETER', '10', '139', { gst_pct: '18', gst_basis: 'LEARNED' }),
      ],
    },
  ],
};

const GST_RATES = {
  periods: [
    { start: null, next_start: '2025-09-22' },
    { start: '2025-09-22', next_start: null },
  ],
  rates: [
    {
      product_key: 'NEBULIZER MASK ADULT',
      product_name: 'NEBULIZER MASK ADULT',
      period_start: '2025-09-22',
      line_count: 1,
      learned_pct: null,
      manual_pct: null,
      manual_updated_at: null,
      manual_updated_by_name: null,
    },
    {
      product_key: 'OVAL THERMOMETER',
      product_name: 'OVAL THERMOMETER',
      period_start: null,
      line_count: 1,
      learned_pct: '18',
      manual_pct: null,
      manual_updated_at: null,
      manual_updated_by_name: null,
    },
  ],
};

function mockApi(overrides: Record<string, () => Promise<unknown>> = {}) {
  apiRequestFn.mockImplementation((path: string) => {
    const custom = overrides[path];
    if (custom) return custom();
    if (path === '/invoice-finder/status') return Promise.resolve(STATUS);
    if (path === '/invoice-finder/parties') return Promise.resolve({ parties: [PARTY] });
    if (path === '/invoice-finder/party-invoices') return Promise.resolve(INVOICES);
    if (path === '/invoice-finder/gst-rates') return Promise.resolve(GST_RATES);
    if (path === '/invoice-finder/calc-sheets') return Promise.resolve({ sheets: [] });
    return Promise.reject(new Error(`unexpected ${path}`));
  });
}

const renderPage = (canImport = true, canEditGst = true, canSheet = true) =>
  render(
    <DialogProvider>
      <InvoiceFinderPage canImport={canImport} canEditGst={canEditGst} canSheet={canSheet} />
    </DialogProvider>,
  );

async function choose() {
  renderPage();
  const box = await screen.findByLabelText('Party name');
  fireEvent.focus(box);
  fireEvent.change(box, { target: { value: 'care  ghaziabad' } });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 300)); // combobox debounce
  });
  fireEvent.click(await screen.findByRole('option', { name: /CARE MEDICAL SUPPLIES GHAZIABAD/ }));
  await screen.findByText('SI-000937');
}

const qtyInput = (product: string) =>
  screen.getByLabelText<HTMLInputElement>(`Credit note quantity for ${product}`);
const lineOf = (product: string) =>
  qtyInput(product).closest<HTMLElement>('[data-testid="invoice-line"]') ?? document.body;

describe('Party Invoice Finder (DEC-93)', () => {
  beforeEach(() => {
    apiRequestFn.mockReset();
    window.localStorage.clear(); // DEC-97: quantities / ticks are kept in localStorage
    mockApi();
  });

  it('shows the dataset and searches parties on the server (case / spacing as typed)', async () => {
    await choose();
    expect(screen.getByTestId('dataset-info')).toHaveTextContent('30,548 invoice lines');
    const search = apiRequestFn.mock.calls.find(([p]) => p === '/invoice-finder/parties');
    expect(search?.[1]?.query).toEqual({ q: 'care  ghaziabad', limit: 20 });
    expect(screen.getByTestId('selected-party')).toHaveTextContent('2 invoices');
    // Newest invoice first; one invoice keeps its two products as two lines.
    const invoices = screen.getAllByTestId('invoice');
    expect(within(invoices[0] as HTMLElement).getByText('SI-001500')).toBeInTheDocument();
    expect(within(invoices[1] as HTMLElement).getAllByTestId('invoice-line')).toHaveLength(2);
    expect(within(invoices[1] as HTMLElement).getByText('₹87.22')).toBeInTheDocument();
  });

  it('calculates qty x net rate at once, adds GST and sums several lines exactly', async () => {
    await choose();
    fireEvent.change(qtyInput('DMT 401R DIGITAL THERMOMETER'), { target: { value: '25' } });
    const dmt = lineOf('DMT 401R DIGITAL THERMOMETER');
    expect(within(dmt).getByTestId('line-amount')).toHaveTextContent('₹2,180.50');
    expect(within(dmt).getByTestId('line-gst')).toHaveTextContent(
      'GST 18% (shown by this bill): ₹392.49 · Total incl. GST ₹2,572.99',
    );
    expect(dmt).toHaveAttribute('data-entered', 'true');
    expect(screen.getByTestId('cn-total')).toHaveTextContent('₹2,180.50');

    fireEvent.change(qtyInput('OVAL THERMOMETER'), { target: { value: '3' } });
    expect(screen.getByTestId('cn-lines')).toHaveTextContent('2');
    expect(screen.getByTestId('cn-qty')).toHaveTextContent('28');
    expect(screen.getByTestId('cn-total')).toHaveTextContent('₹2,597.50'); // 2180.50 + 417.00

    // Discounted line (user decision): the credit note uses the NET rate (500 less 15% = 425);
    // the amount at the original rate is shown beside it.
    fireEvent.change(qtyInput('N-820 DIGITAL BP MONITOR'), { target: { value: '1' } });
    const bp = lineOf('N-820 DIGITAL BP MONITOR');
    expect(within(bp).getByTestId('line-amount')).toHaveTextContent('₹425.00');
    expect(within(bp).getByTestId('line-gross')).toHaveTextContent('would be ₹500.00');
    expect(within(bp).getByText(/net ₹425.00/)).toBeInTheDocument();
    expect(within(bp).getByTestId('line-gst')).toHaveTextContent(
      'GST 12% (set by Accounts): ₹51.00',
    );
    expect(screen.getByTestId('cn-total')).toHaveTextContent('₹3,022.50');
    expect(screen.getByTestId('cn-gross')).toHaveTextContent('₹3,097.50');
    // GST 392.49 + 75.06 + 51.00 = 518.55; total 3,022.50 + 518.55 = 3,541.05
    expect(screen.getByTestId('cn-gst')).toHaveTextContent('₹518.55');
    expect(screen.getByTestId('cn-grand')).toHaveTextContent('₹3,541.05');
    expect(screen.queryByTestId('cn-no-gst')).toBeNull();
  });

  it('accepts whole numbers only and warns above the invoice quantity', async () => {
    await choose();
    const input = qtyInput('OVAL THERMOMETER');
    for (const bad of ['-1', '2.5', 'abc', '1e3']) {
      fireEvent.change(input, { target: { value: bad } });
      expect(input.value).toBe('');
    }
    expect(screen.getByTestId('cn-total')).toHaveTextContent('₹0.00');
    fireEvent.change(input, { target: { value: '12' } });
    expect(within(lineOf('OVAL THERMOMETER')).getByRole('alert')).toHaveTextContent(
      'More than the invoice quantity (10)',
    );
    expect(screen.getByTestId('cn-summary')).toHaveTextContent('1 line above the invoice quantity');
    // Emptying the field removes the amount.
    fireEvent.change(input, { target: { value: '' } });
    expect(within(lineOf('OVAL THERMOMETER')).queryByTestId('line-amount')).toBeNull();
  });

  it('never calculates a line without a rate', async () => {
    await choose();
    const input = qtyInput('NEBULIZER MASK ADULT');
    expect(input).toBeDisabled();
    expect(lineOf('NEBULIZER MASK ADULT')).toHaveTextContent('Rate Not Available');
  });

  it('keeps entered quantities while filtering and clearing filters', async () => {
    await choose();
    fireEvent.change(qtyInput('DMT 401R DIGITAL THERMOMETER'), { target: { value: '25' } });
    fireEvent.change(screen.getByLabelText('Product name'), { target: { value: 'oval' } });
    expect(
      screen.queryByLabelText('Credit note quantity for DMT 401R DIGITAL THERMOMETER'),
    ).toBeNull();
    expect(
      screen.getByText('1 other line of this invoice hidden by the filters.'),
    ).toBeInTheDocument();
    expect(screen.getByTestId('cn-total')).toHaveTextContent('₹2,180.50'); // still counted

    fireEvent.change(screen.getByLabelText('Product name'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Invoice number'), { target: { value: '0937' } });
    expect(screen.getAllByTestId('invoice')).toHaveLength(1);
    fireEvent.change(screen.getByLabelText('Invoice date from'), {
      target: { value: '2026-01-01' },
    });
    expect(screen.getByText('No invoice lines match')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.getAllByTestId('invoice')).toHaveLength(2);
    expect(qtyInput('DMT 401R DIGITAL THERMOMETER').value).toBe('25');

    fireEvent.click(screen.getByLabelText('Only lines with a credit note quantity'));
    expect(screen.getAllByTestId('invoice-line')).toHaveLength(1);
  });

  it('clears quantities only after confirmation', async () => {
    await choose();
    fireEvent.change(qtyInput('OVAL THERMOMETER'), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Clear quantities' }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Clear' }));
    await waitFor(() => {
      expect(qtyInput('OVAL THERMOMETER').value).toBe('');
    });
    expect(screen.getByTestId('cn-total')).toHaveTextContent('₹0.00');
  });

  it('shows the error with retry and request id when the party fails to load', async () => {
    mockApi({
      '/invoice-finder/party-invoices': () =>
        Promise.reject(new ApiError(500, 'INTERNAL', 'Boom', null, 'req-42')),
    });
    renderPage();
    const box = await screen.findByLabelText('Party name');
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: 'care' } });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 300));
    });
    fireEvent.click(await screen.findByRole('option', { name: /CARE MEDICAL/ }));
    expect(await screen.findByText("The party's invoices could not be loaded")).toBeInTheDocument();
    expect(screen.getByText(/req-42/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
  });

  it('shows the empty state before any data and hides refresh without the permission', async () => {
    mockApi({
      '/invoice-finder/status': () => Promise.resolve({ ...STATUS, dataset: null }),
    });
    renderPage(false);
    expect(await screen.findByText('No invoice data yet')).toBeInTheDocument();
    expect(
      screen.getByText('Ask an Accounts user to refresh the invoice data.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Refresh from Google Sheet/ })).toBeNull();
  });

  it('refreshes from the Google Sheet with an Idempotency-Key', async () => {
    mockApi({
      '/invoice-finder/refresh': () => Promise.resolve({ dataset: DATASET, unchanged: true }),
    });
    renderPage(true);
    fireEvent.click(await screen.findByRole('button', { name: /Refresh from Google Sheet/ }));
    expect(await screen.findByText(/Already up to date/)).toBeInTheDocument();
    const call = apiRequestFn.mock.calls.find(([p]) => p === '/invoice-finder/refresh');
    expect(call?.[1]?.method).toBe('POST');
    expect(call?.[1]?.idempotencyKey).toMatch(/.{8,}/);
  });

  it('lists the GST rates and saves a manual GST % with an Idempotency-Key', async () => {
    mockApi({
      '/invoice-finder/gst-rates': () => Promise.resolve(GST_RATES),
    });
    renderPage();
    const panel = await screen.findByTestId('gst-panel');
    fireEvent.click(within(panel).getByText('GST % per product'));
    // Default: only the products without a GST %.
    const rows = await within(panel).findAllByTestId('gst-row');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent('not in the data');
    const box = within(panel).getByLabelText(/GST % for NEBULIZER MASK ADULT/);
    fireEvent.change(box, { target: { value: '12.345' } });
    expect((box as HTMLInputElement).value).toBe('');
    fireEvent.change(box, { target: { value: '12' } });
    apiRequestFn.mockImplementationOnce(() => Promise.resolve(GST_RATES));
    fireEvent.click(within(panel).getByRole('button', { name: 'Save 1 change' }));
    expect(await within(panel).findByText('Saved 1 GST rate.')).toBeInTheDocument();
    const call = apiRequestFn.mock.calls.find(
      ([p, o]) => p === '/invoice-finder/gst-rates' && o?.method === 'PUT',
    );
    expect(call?.[1]?.body).toEqual({
      rates: [{ product_key: 'NEBULIZER MASK ADULT', period_start: '2025-09-22', gst_pct: '12' }],
    });
    expect(call?.[1]?.idempotencyKey).toMatch(/.{8,}/);
  });

  it('shows the GST rates read-only without invoice_finder.edit', async () => {
    renderPage(true, false);
    const panel = await screen.findByTestId('gst-panel');
    fireEvent.click(within(panel).getByText('GST % per product'));
    const box = await within(panel).findByLabelText(/GST % for NEBULIZER MASK ADULT/);
    expect(box).toBeDisabled();
    expect(within(panel).queryByRole('button', { name: /Save/ })).toBeNull();
  });
});

// --- DEC-97: tick lines -> calculation sheet -> credit note ------------------------------------
const SHEET = {
  id: 'sheet-1',
  sheet_no: 'CS/2026-27/00001',
  party_key: PARTY.party_key,
  party_name: PARTY.party_name,
  line_count: 2,
  total_qty: 26,
  taxable_amount: '2605.50',
  gst_amount: '443.49',
  total_amount: '3048.99',
  gst_missing_lines: 0,
  remarks: null,
  created_at: '2026-12-23T10:00:00Z',
  created_by_name: 'Deepak Ji',
  dataset_imported_at: '2026-12-22T11:13:17Z',
  lines: [
    {
      line_no: 1,
      line_key: 'k-dmt',
      bill_no: 'SI-000937',
      bill_date: '2025-06-02',
      product_name: 'DMT 401R DIGITAL THERMOMETER',
      invoice_qty: '500',
      cn_qty: 25,
      rate: '87.22',
      discount_pct: null,
      net_rate: '87.22',
      taxable_amount: '2180.50',
      gst_pct: '18',
      gst_basis: 'BILL',
      gst_amount: '392.49',
      total_amount: '2572.99',
      qty_above_invoice: false,
    },
    {
      line_no: 2,
      line_key: 'k-bp',
      bill_no: 'SI-001500',
      bill_date: '2026-01-15',
      product_name: 'N-820 DIGITAL BP MONITOR',
      invoice_qty: '2',
      cn_qty: 1,
      rate: '500',
      discount_pct: '15',
      net_rate: '425',
      taxable_amount: '425.00',
      gst_pct: '12',
      gst_basis: 'MANUAL',
      gst_amount: '51.00',
      total_amount: '476.00',
      qty_above_invoice: false,
    },
  ],
  credit_note: null,
};

describe('Party Invoice Finder calculation sheet (DEC-97)', () => {
  beforeEach(() => {
    apiRequestFn.mockReset();
    window.localStorage.clear();
  });

  it('ticks entered lines, generates the sheet and issues the CN (changed value needs a reason)', async () => {
    let issued: unknown = null;
    apiRequestFn.mockImplementation((path: string, options?: ApiRequestOptions) => {
      if (path === '/invoice-finder/status') return Promise.resolve(STATUS);
      if (path === '/invoice-finder/parties') return Promise.resolve({ parties: [PARTY] });
      if (path === '/invoice-finder/party-invoices') return Promise.resolve(INVOICES);
      if (path === '/invoice-finder/gst-rates') return Promise.resolve(GST_RATES);
      if (path === '/invoice-finder/calc-sheets' && options?.method === 'POST')
        return Promise.resolve(SHEET);
      if (path === '/invoice-finder/calc-sheets') return Promise.resolve({ sheets: [] });
      if (path === '/invoice-finder/calc-sheets/sheet-1') return Promise.resolve(SHEET);
      if (path === '/invoice-finder/calc-sheets/sheet-1/credit-note') {
        issued = options?.body;
        return Promise.resolve({
          ...SHEET,
          credit_note: {
            id: 'cn-1',
            sheet_id: 'sheet-1',
            sheet_no: SHEET.sheet_no,
            party_name: SHEET.party_name,
            cn_no: 'CN/55',
            cn_date: '2026-12-23',
            sheet_value: '2605.50',
            cn_value: '2600.00',
            is_value_modified: true,
            value_difference: '-5.50',
            override_reason: 'Round off agreed',
            created_at: '2026-12-23T10:05:00Z',
            created_by_name: 'Deepak Ji',
          },
        });
      }
      return Promise.reject(new Error(`unexpected ${path}`));
    });
    await choose();
    const generate = screen.getByRole('button', { name: 'Generate Calculation Sheet' });
    expect(generate).toBeDisabled();
    // A line can be ticked once it has a qty; a line without a rate never.
    expect(screen.queryByLabelText(/Select DMT 401R/)).toBeNull();
    fireEvent.change(qtyInput('DMT 401R DIGITAL THERMOMETER'), { target: { value: '25' } });
    fireEvent.change(qtyInput('N-820 DIGITAL BP MONITOR'), { target: { value: '1' } });
    fireEvent.click(screen.getByLabelText(/Select DMT 401R/));
    fireEvent.click(screen.getByLabelText(/Select N-820/));
    expect(screen.getByTestId('ticked-summary')).toHaveTextContent(
      'Ticked for the calculation sheet: 2 lines · Taxable ₹2,605.50',
    );
    // Kept in the browser.
    expect(window.localStorage.getItem('rms.invoiceFinder.selection.v1')).toContain('k-dmt');
    // Clearing a qty un-ticks its line.
    fireEvent.change(qtyInput('N-820 DIGITAL BP MONITOR'), { target: { value: '' } });
    expect(screen.getByTestId('ticked-summary')).toHaveTextContent('1 line');
    fireEvent.change(qtyInput('N-820 DIGITAL BP MONITOR'), { target: { value: '1' } });
    fireEvent.click(screen.getByLabelText(/Select N-820/));

    fireEvent.click(generate);
    const sheet = await screen.findByTestId('calc-sheet');
    const post = apiRequestFn.mock.calls.find(
      ([p, o]) => p === '/invoice-finder/calc-sheets' && o?.method === 'POST',
    );
    expect(post?.[1]?.body).toEqual({
      party_key: PARTY.party_key,
      lines: [
        { line_key: 'k-bp', cn_qty: 1 },
        { line_key: 'k-dmt', cn_qty: 25 },
      ],
      remarks: null,
    });
    expect(post?.[1]?.idempotencyKey).toBeTruthy();
    expect(within(sheet).getByTestId('sheet-taxable')).toHaveTextContent('₹2,605.50');
    // The sheet's lines are cleared from the selection.
    expect(qtyInput('DMT 401R DIGITAL THERMOMETER').value).toBe('');

    const issue = within(sheet).getByTestId('issue-cn');
    const issueBtn = within(issue).getByRole('button', { name: 'Issue CN' });
    fireEvent.change(within(issue).getByLabelText('CN No.'), { target: { value: 'CN/55' } });
    expect(within(issue).getByLabelText('CN Value (₹)')).toHaveValue('2605.50');
    expect(issueBtn).toBeEnabled();
    fireEvent.change(within(issue).getByLabelText('CN Value (₹)'), {
      target: { value: '2600' },
    });
    expect(issueBtn).toBeDisabled(); // a changed value needs a reason
    fireEvent.change(within(issue).getByLabelText(/Reason for the changed value/), {
      target: { value: 'Round off agreed' },
    });
    fireEvent.click(issueBtn);
    expect(await within(sheet).findByTestId('sheet-cn')).toHaveTextContent('Value changed');
    expect(issued).toMatchObject({ cn_no: 'CN/55', cn_value: '2600', reason: 'Round off agreed' });
  });

  it('without invoice_finder.edit there is no tick and no Generate button', async () => {
    mockApi();
    renderPage(false, false, false);
    const box = await screen.findByLabelText('Party name');
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: 'care' } });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 300));
    });
    fireEvent.click(await screen.findByRole('option', { name: /CARE MEDICAL SUPPLIES/ }));
    await screen.findByText('SI-000937');
    fireEvent.change(qtyInput('DMT 401R DIGITAL THERMOMETER'), { target: { value: '2' } });
    expect(screen.queryByLabelText(/Select DMT 401R/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Generate Calculation Sheet' })).toBeNull();
  });
});
