/**
 * DEC-97: Admin Panel list of credit notes issued from calculation sheets; a changed value shows
 * sheet value, CN value, difference and the reason; the filter asks the server for changed ones.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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

const { InvoiceCreditNotesPage } =
  await import('@/features/config/invoice-credit-notes/InvoiceCreditNotesPage');
const { ApiError } = await import('@/lib/api/client');

const CN = {
  id: 'cn-1',
  sheet_id: 's-1',
  sheet_no: 'CS/2026-27/00001',
  party_name: 'CARE MEDICAL SUPPLIES GHAZIABAD',
  cn_no: 'CN/101',
  cn_date: '2026-12-23',
  sheet_value: '686.66',
  cn_value: '700.00',
  is_value_modified: true,
  value_difference: '13.34',
  override_reason: 'Freight added as agreed',
  created_at: '2026-12-23T10:00:00Z',
  created_by_name: 'Deepak Ji',
};

describe('DEC-97 Calculation Sheet CNs (Admin)', () => {
  beforeEach(() => {
    apiRequestFn.mockReset();
  });

  it('lists credit notes with the changed value and filters on the server', async () => {
    apiRequestFn.mockResolvedValue({ credit_notes: [CN], modified_count: 1 });
    render(<InvoiceCreditNotesPage />);
    const card = await screen.findByTestId('icn-CN/101');
    expect(card).toHaveTextContent('Value changed');
    expect(card).toHaveTextContent('₹686.66');
    expect(card).toHaveTextContent('₹700.00');
    expect(card).toHaveTextContent('₹13.34');
    expect(card).toHaveTextContent('Freight added as agreed');
    expect(card).toHaveTextContent('Deepak Ji');
    fireEvent.click(screen.getByLabelText('Only credit notes with a changed value'));
    await waitFor(() => {
      expect(apiRequestFn).toHaveBeenLastCalledWith('/invoice-finder/credit-notes', {
        query: { modified_only: true, limit: 500 },
      });
    });
  });

  it('shows the error with a retry', async () => {
    apiRequestFn.mockRejectedValueOnce(
      new ApiError(403, 'PERMISSION_DENIED', 'No', null, 'req-97'),
    );
    render(<InvoiceCreditNotesPage />);
    expect(await screen.findByText('Could not load the credit notes')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
  });
});
