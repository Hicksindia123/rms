/**
 * DEC-92 P5: the Ledgers screen (per item type, not repaired, wastage, error).
 * The API client is mocked with backend-shaped payloads (offline_ledgers/schemas.py).
 */
import { fireEvent, render, screen } from '@testing-library/react';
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

const { OfflineLedgersPage } = await import('@/features/offline-ledgers/OfflineLedgersPage');
const { ApiError } = await import('@/lib/api/client');

const SUMMARY = {
  item_types: [
    {
      item_type_key: 'S:oval',
      item_type_label: 'Oval Thermometers',
      received_qty: 12,
      fresh_qty: 3,
      repaired_qty: 2,
      not_repaired_qty: 1,
      wastage_qty: 4,
      mercury_pending_qty: 2,
      mercury_sent_qty: 0,
      mercury_received_qty: 0,
      mercury_grams_extracted: '0',
      mercury_grams_received: '0',
    },
  ],
};
const NR = [
  {
    receipt_line_id: 'rcl-1',
    gs_id: 'gs-1',
    gs_no: 'GS/2026-27/00011',
    line_no: 1,
    product_name: 'DMT-101',
    item_type_label: 'Digital',
    store_name: 'Intermediate Store User 2',
    quantity: 1,
    outcome_label: 'Not Repaired',
    received_at: '2026-12-18T10:00:00Z',
  },
];

describe('DEC-92 OfflineLedgersPage', () => {
  beforeEach(() => {
    apiRequestFn.mockReset();
  });

  it('shows the figures per item type and opens a goods slip from the Not Repaired list', async () => {
    apiRequestFn.mockImplementation((path) => {
      if (path === '/offline-ledgers/summary') return Promise.resolve(SUMMARY);
      if (path === '/offline-ledgers/not-repaired') return Promise.resolve(NR);
      return Promise.resolve([]);
    });
    const onOpenGs = vi.fn();
    render(<OfflineLedgersPage onOpenGs={onOpenGs} />);
    const card = await screen.findByTestId('ledger-type');
    expect(card).toHaveTextContent('Oval Thermometers');
    expect(card).toHaveTextContent('Received12');
    expect(card).toHaveTextContent('Wastage4');
    expect(screen.getByText('Nothing destroyed')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'GS/2026-27/00011' }));
    expect(onOpenGs).toHaveBeenCalledWith('gs-1');
  });

  it('shows the error with a retry', async () => {
    apiRequestFn.mockRejectedValue(
      new ApiError(403, 'PERMISSION_DENIED', 'No access to the ledgers', null, 'req-p5'),
    );
    render(<OfflineLedgersPage onOpenGs={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('No access to the ledgers');
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
  });
});
