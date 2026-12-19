/**
 * DEC-92 P6: the Accounts Action Sheet screen (list, filters, one goods slip, empty, error).
 * The API client is mocked with backend-shaped payloads (ac_action_sheet/schemas.py).
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ApiRequestOptions } from '@/lib/api/client';

const apiRequestFn = vi.fn<(path: string, options?: ApiRequestOptions) => Promise<unknown>>();

vi.mock('@/lib/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/client')>();
  return {
    ...actual,
    apiRequest: (path: string, options?: ApiRequestOptions) => apiRequestFn(path, options),
  };
});

const { AcActionSheetPage } = await import('@/features/ac-action-sheet/AcActionSheetPage');
const { ApiError } = await import('@/lib/api/client');

const COLUMNS = [
  { key: 'SEND_NEW', label: 'Sending New Qty' },
  { key: 'ISSUE_CN', label: 'Issuing CN Qty' },
  { key: 'SEND_REPAIRED', label: 'Sending Repaired Qty (Challan)' },
];

const SHEET = {
  received_label: 'Received Qty',
  other_label: 'Other / Not Decided',
  columns: COLUMNS,
  date_from: '2026-11-19',
  date_to: '2026-12-19',
  goods_slips: [
    {
      gs_id: 'gs-1',
      gs_no: 'GS/2026-27/00021',
      gs_date: '2026-12-18',
      category_code: 'RO',
      gs_status: 'ACCOUNTS_PENDING',
      party_name: 'Sharma Medicos',
      replacement_slip_no: 'RSA/2026-27/00004',
      accounts_completed: false,
      items: [
        {
          gs_item_id: 'i-1',
          line_no: 1,
          product_code: 'DMT-101',
          product_name: 'Digital Thermometer',
          store_name: 'Intermediate Store User 2',
          received_qty: 3,
          column_qty: { SEND_NEW: 1, ISSUE_CN: 0, SEND_REPAIRED: 1 },
          other_qty: 1,
        },
        {
          gs_item_id: 'i-2',
          line_no: 2,
          product_code: 'OVL-1',
          product_name: 'Oval Thermometer',
          store_name: 'Intermediate Store User 2',
          received_qty: 2,
          column_qty: { SEND_NEW: 0, ISSUE_CN: 2, SEND_REPAIRED: 0 },
          other_qty: 0,
        },
      ],
      received_total: 5,
      column_totals: { SEND_NEW: 1, ISSUE_CN: 2, SEND_REPAIRED: 1 },
      other_total: 1,
    },
  ],
};

const props = () => ({
  canExport: true,
  onOpenGs: vi.fn(),
  onOpenSheet: vi.fn(),
  onBack: vi.fn(),
});

describe('DEC-92 AcActionSheetPage', () => {
  beforeEach(() => {
    apiRequestFn.mockReset();
  });

  it('shows the configured columns per item and the GS total', async () => {
    apiRequestFn.mockResolvedValue(SHEET);
    const p = props();
    render(<AcActionSheetPage {...p} />);
    const items = await screen.findAllByTestId('sheet-item');
    expect(items).toHaveLength(2);
    const first = within(items[0] as HTMLElement);
    expect(first.getByTestId('sheet-received')).toHaveTextContent('Received Qty3');
    expect(first.getByTestId('sheet-SEND_NEW')).toHaveTextContent('Sending New Qty1');
    expect(first.getByTestId('sheet-ISSUE_CN')).toHaveTextContent('Issuing CN Qty0');
    expect(first.getByTestId('sheet-SEND_REPAIRED')).toHaveTextContent(
      'Sending Repaired Qty (Challan)1',
    );
    expect(first.getByTestId('sheet-other')).toHaveTextContent('Other / Not Decided1');
    const total = within(screen.getByTestId('sheet-total'));
    expect(total.getByTestId('sheet-ISSUE_CN')).toHaveTextContent('2');
    expect(total.getByTestId('sheet-received')).toHaveTextContent('5');
    // The date inputs show the range the API used; the GS links open the GS and its sheet.
    expect(screen.getByLabelText('From (gate entry)')).toHaveValue('2026-11-19');
    fireEvent.click(screen.getByRole('button', { name: 'GS/2026-27/00021' }));
    expect(p.onOpenGs).toHaveBeenCalledWith('gs-1');
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(p.onOpenSheet).toHaveBeenCalledWith('gs-1');
  });

  it('applies the filters with the shown dates', async () => {
    apiRequestFn.mockResolvedValue(SHEET);
    render(<AcActionSheetPage {...props()} />);
    await screen.findAllByTestId('sheet-item');
    fireEvent.change(screen.getByLabelText('GS no. or party'), { target: { value: ' Sharma ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    await screen.findAllByTestId('sheet-item');
    expect(apiRequestFn).toHaveBeenLastCalledWith('/ac-action-sheet', {
      query: { date_from: '2026-11-19', date_to: '2026-12-19', q: 'Sharma' },
    });
  });

  it('loads one goods slip and hides the list filters', async () => {
    apiRequestFn.mockResolvedValue(SHEET);
    const p = props();
    render(<AcActionSheetPage {...p} gsId="gs-1" />);
    await screen.findAllByTestId('sheet-item');
    expect(apiRequestFn).toHaveBeenCalledWith('/ac-action-sheet/gs/gs-1', undefined);
    expect(screen.queryByLabelText('From (gate entry)')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /back/i }));
    expect(p.onBack).toHaveBeenCalled();
  });

  it('shows the empty state and hides CSV without the export permission', async () => {
    apiRequestFn.mockResolvedValue({ ...SHEET, goods_slips: [] });
    render(<AcActionSheetPage {...props()} canExport={false} />);
    expect(await screen.findByText('No goods slips')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /csv/i })).not.toBeInTheDocument();
  });

  it('shows the error with a retry', async () => {
    apiRequestFn.mockRejectedValue(
      new ApiError(422, 'DATE_RANGE_INVALID', 'The start date is after the end date', null, 'r-6'),
    );
    render(<AcActionSheetPage {...props()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The start date is after the end date',
    );
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
  });
});
