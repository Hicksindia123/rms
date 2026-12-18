/**
 * DEC-92: RI's Allowed / Not Allowed screen (loading -> lines -> finalise) and its error state.
 * The API client is mocked with backend-shaped payloads (item_verdicts/schemas.py).
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ApiRequestOptions } from '@/lib/api/client';
import type { GsVerdict } from '@/features/item-verdicts/api';

const apiRequestFn = vi.fn<(path: string, options?: ApiRequestOptions) => Promise<unknown>>();

vi.mock('@/lib/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/client')>();
  return {
    ...actual,
    apiRequest: (path: string, options?: ApiRequestOptions) => apiRequestFn(path, options),
  };
});

const { ItemVerdictPage } = await import('@/features/item-verdicts/ItemVerdictPage');
const { ApiError } = await import('@/lib/api/client');

const VIEW: GsVerdict = {
  gs_id: 'gs-1',
  gs_no: 'GS/2026-27/00007',
  status: 'PENDING_TRANSFER_SLIP',
  party_name: 'Shree Medicals',
  verdict_required: true,
  finalised: false,
  finalised_at: null,
  finalised_by_name: null,
  can_edit: true,
  labels: { allowed: 'Allowed', not_allowed: 'Not Allowed' },
  lines: [
    {
      gs_item_id: 'it-1',
      line_no: 1,
      product_id: 'p-1',
      product_code: 'ITM-1',
      product_name: 'DMT-101 Digital Thermometer',
      store_code: 'DT',
      store_name: 'Intermediate Store User 2',
      condition_field_id: 'c-1',
      condition_code: 'COND_BODY_BROKEN',
      condition_label: 'Body Broken',
      qty: 3,
      allowed_qty: null,
      not_allowed_qty: null,
    },
  ],
  total_qty: 3,
  allowed_qty: 0,
  not_allowed_qty: 0,
};

describe('DEC-92 ItemVerdictPage', () => {
  beforeEach(() => {
    apiRequestFn.mockReset();
  });

  it('decides Not Allowed pieces and finalises with an Idempotency-Key', async () => {
    apiRequestFn.mockImplementation((path, options) => {
      if (options?.method === 'POST') {
        return Promise.resolve({
          ...VIEW,
          finalised: true,
          finalised_by_name: 'RI',
          finalised_at: '2026-12-18T10:00:00Z',
          allowed_qty: 2,
          not_allowed_qty: 1,
          lines: [{ ...VIEW.lines[0], allowed_qty: 2, not_allowed_qty: 1 }],
        });
      }
      expect(path).toBe('/gs/gs-1/verdicts');
      return Promise.resolve(VIEW);
    });
    render(<ItemVerdictPage gsId="gs-1" onBack={vi.fn()} />);

    expect(await screen.findByText('#1 DMT-101 Digital Thermometer')).toBeInTheDocument();
    expect(screen.getByTestId('verdict-totals')).toHaveTextContent('3 Allowed · 0 Not Allowed');
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Increase Not Allowed pieces, DMT-101 Digital Thermometer, Body Broken',
      }),
    );
    expect(screen.getByTestId('verdict-totals')).toHaveTextContent('2 Allowed · 1 Not Allowed');

    fireEvent.click(screen.getByRole('button', { name: 'Finalise' }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Finalise' }));

    await waitFor(() => {
      expect(screen.getByTestId('verdict-saved')).toBeInTheDocument();
    });
    const post = apiRequestFn.mock.calls.find(([, o]) => o?.method === 'POST');
    expect(post?.[0]).toBe('/gs/gs-1/verdicts/finalise');
    expect(post?.[1]?.idempotencyKey).toBeTruthy();
    expect(post?.[1]?.body).toEqual({
      lines: [{ gs_item_id: 'it-1', condition_field_id: 'c-1', not_allowed_qty: 1 }],
    });
  });

  it('shows the error with a retry and the request id', async () => {
    apiRequestFn.mockRejectedValue(
      new ApiError(403, 'PERMISSION_DENIED', 'Not allowed for this role', null, 'req-92'),
    );
    render(<ItemVerdictPage gsId="gs-1" onBack={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Not allowed for this role');
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('req-92');
  });
});
