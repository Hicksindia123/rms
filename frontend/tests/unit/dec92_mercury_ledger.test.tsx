/**
 * DEC-92 P4: the Mercury Ledger screen (empty, send a batch, acknowledge with grams, error).
 * The API client is mocked with backend-shaped payloads (mercury_ledger/schemas.py).
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ApiRequestOptions } from '@/lib/api/client';
import type { MercuryLedger } from '@/features/mercury-ledger/api';

const apiRequestFn = vi.fn<(path: string, options?: ApiRequestOptions) => Promise<unknown>>();

vi.mock('@/lib/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/client')>();
  return {
    ...actual,
    apiRequest: (path: string, options?: ApiRequestOptions) => apiRequestFn(path, options),
  };
});

const { MercuryLedgerPage } = await import('@/features/mercury-ledger/MercuryLedgerPage');
const { ApiError } = await import('@/lib/api/client');

const EMPTY: MercuryLedger = {
  threshold: 500,
  item_types: [],
  batches: [],
  pending_qty: 0,
  sent_qty: 0,
  received_qty: 0,
  grams_extracted: '0',
  grams_received: '0',
};

const READY: MercuryLedger = {
  ...EMPTY,
  pending_qty: 520,
  item_types: [
    {
      item_type_key: 'S:oval',
      item_type_label: 'Oval Thermometers',
      pending_qty: 520,
      sent_qty: 0,
      received_qty: 0,
      grams_extracted: '0',
      grams_received: '0',
      can_send: true,
    },
  ],
  batches: [
    {
      id: 'b-1',
      batch_no: 'MXB/2026-27/00001',
      item_type_key: 'S:prism',
      item_type_label: 'Prismatic Thermometers',
      qty: 500,
      status: 'SENT',
      sent_by_name: 'RI',
      sent_at: '2026-12-18T10:00:00Z',
      acknowledged_by_name: null,
      acknowledged_at: null,
      grams_extracted: null,
      received_by_name: null,
      received_at: null,
      grams_received: null,
      remarks: null,
      can_acknowledge: true,
      can_receive: false,
    },
  ],
};

describe('DEC-92 MercuryLedgerPage', () => {
  beforeEach(() => {
    apiRequestFn.mockReset();
  });

  it('shows the empty state', async () => {
    apiRequestFn.mockResolvedValue(EMPTY);
    render(<MercuryLedgerPage />);
    expect(await screen.findByText('Nothing booked for mercury extraction')).toBeInTheDocument();
  });

  it('sends a batch of one item type with an Idempotency-Key', async () => {
    apiRequestFn.mockResolvedValue(READY);
    render(<MercuryLedgerPage />);
    const type = await screen.findByTestId('mercury-type');
    expect(type).toHaveTextContent('Pending 520 / 500');
    fireEvent.click(within(type).getByRole('button', { name: 'Send for extraction' }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send batch' }));
    await waitFor(() => {
      expect(screen.getByTestId('mercury-done')).toBeInTheDocument();
    });
    const post = apiRequestFn.mock.calls.find(([, o]) => o?.method === 'POST');
    expect(post?.[0]).toBe('/mercury-ledger/batches');
    expect(post?.[1]?.body).toEqual({ item_type_key: 'S:oval' });
    expect(post?.[1]?.idempotencyKey).toBeTruthy();
  });

  it('acknowledges a batch only with valid grams', async () => {
    apiRequestFn.mockResolvedValue(READY);
    render(<MercuryLedgerPage />);
    const batch = await screen.findByTestId('mercury-batch');
    fireEvent.click(within(batch).getByRole('button', { name: /Acknowledge/ }));
    const dialog = await screen.findByRole('alertdialog');
    const save = within(dialog).getByRole('button', { name: 'Save' });
    expect(save).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText(/Mercury extracted/), {
      target: { value: '12.5' },
    });
    expect(save).toBeEnabled();
    fireEvent.click(save);
    await waitFor(() => {
      const post = apiRequestFn.mock.calls.find(([, o]) => o?.method === 'POST');
      expect(post?.[0]).toBe('/mercury-ledger/batches/b-1/acknowledge');
      expect(post?.[1]?.body).toEqual({ grams_extracted: '12.5' });
    });
  });

  it('shows the error with a retry', async () => {
    apiRequestFn.mockRejectedValue(
      new ApiError(403, 'PERMISSION_DENIED', 'No access to the mercury ledger', null, 'req-p4'),
    );
    render(<MercuryLedgerPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('No access to the mercury ledger');
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
  });
});
