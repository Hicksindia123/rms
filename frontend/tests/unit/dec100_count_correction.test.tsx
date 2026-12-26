/**
 * DEC-100: a Technician count that does not match goes to the store (Department Work), and the
 * store corrects the note or says the counts stand (Store Receiving). Only the HTTP layer is
 * mocked, with backend-shaped payloads (department_routing/schemas.py).
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ApiRequestOptions } from '@/lib/api/client';
import type { DepartmentWorkItem } from '@/features/department-routing/types';

const apiRequestFn = vi.fn<(path: string, options?: ApiRequestOptions) => Promise<unknown>>();

vi.mock('@/lib/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/client')>();
  return {
    ...actual,
    apiRequest: (path: string, options?: ApiRequestOptions) => apiRequestFn(path, options),
  };
});

const { DepartmentWorkPage } = await import('@/features/department-work/DepartmentWorkPage');
const { StoreReceivingPage } = await import('@/features/department-routing/StoreReceivingPage');

const LINE = {
  id: 'rl-ok',
  routing_id: 'rtg-1',
  gs_item_id: 'it-1',
  line_no: 1,
  item_name: 'DMT-101 DIGITAL THERMOMETER',
  source_bucket_label: 'Visually Ok (no packing)',
  qty_sent: 4,
  qty_received: 0,
  qty_pending: 4,
  sub_reason_code: 'REPAIR',
  sub_reason_label: 'Repair',
  condition_options: [],
  outcome_head_ids: [],
};
const WORK = {
  routing: {
    id: 'rtg-1',
    routing_no: 'DIN/2026-27/00007',
    gs_id: 'gs-1',
    gs_no: 'GS/2026-27/00012',
    department_field_id: 'dept-rep',
    department_code: 'REPAIR',
    department_label: 'Technician',
    status: 'DISPATCHED',
    dispatched_at: '2026-12-26T09:00:00Z',
    lines: [LINE],
  },
  gs_no: 'GS/2026-27/00012',
  party_name: 'Shree Medicals',
  store_name: 'Intermediate Store DT',
  handshake_role_code: 'TECHNICIAN',
  dept_acknowledged_at: null,
  dept_acknowledged_by_name: null,
  open_report: null,
  can_acknowledge: true,
  can_report: false,
  count_required: true,
  check_sheet_line_ids: [],
  check_sheets: [],
  can_fill_check_sheet: false,
} as unknown as DepartmentWorkItem;
const DISPUTE = {
  id: 'cd-1',
  status: 'OPEN',
  reported_at: '2026-12-26T10:00:00Z',
  reported_by_name: 'Raj Kumar',
  resolved_at: null,
  resolved_by_name: null,
  resolution_note: null,
  lines: [
    {
      routing_line_id: 'rl-ok',
      line_no: 1,
      item_name: 'DMT-101 DIGITAL THERMOMETER',
      source_bucket_label: 'Visually Ok (no packing)',
      sent_qty: 4,
      counted_qty: 3,
    },
  ],
};

describe('DEC-100 count correction', () => {
  beforeEach(() => {
    apiRequestFn.mockReset();
  });

  it('the Technician sends a count that does not match to the store', async () => {
    apiRequestFn.mockImplementation((_path, options) =>
      Promise.resolve(
        options?.method === 'POST'
          ? { ...WORK, can_acknowledge: false, open_count_dispute: DISPUTE }
          : [WORK],
      ),
    );
    render(<DepartmentWorkPage />);
    const card = await screen.findByTestId('department-work-item');
    fireEvent.click(within(card).getByRole('button', { name: 'Acknowledge goods' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).queryByTestId('count-difference')).not.toBeInTheDocument();
    fireEvent.change(
      within(dialog).getByRole('spinbutton', { name: 'Counted, item 1 Visually Ok (no packing)' }),
      { target: { value: '3' } },
    );
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Send the difference to the store' }),
    );
    await waitFor(() => {
      expect(screen.getByTestId('department-work-done')).toHaveTextContent(
        'the difference was sent to Intermediate Store DT',
      );
    });
    const post = apiRequestFn.mock.calls.find(([, o]) => o?.method === 'POST');
    expect(post?.[0]).toBe('/department-routing/work/rtg-1/count-dispute');
    expect(post?.[1]?.idempotencyKey).toBeTruthy();
    expect(post?.[1]?.body).toEqual({ counts: [{ routing_line_id: 'rl-ok', counted_qty: 3 }] });
  });

  it('shows the open difference instead of the acknowledgement, then the store answer', async () => {
    apiRequestFn.mockResolvedValue([
      { ...WORK, can_acknowledge: false, open_count_dispute: DISPUTE },
      {
        ...WORK,
        routing: { ...WORK.routing, id: 'rtg-2', routing_no: 'DIN/2026-27/00008' },
        last_count_dispute: { ...DISPUTE, status: 'COUNTS_STAND', resolution_note: 'Sent 4' },
      },
    ]);
    render(<DepartmentWorkPage />);
    const cards = await screen.findAllByTestId('department-work-item');
    const first = cards[0] as HTMLElement;
    const second = cards[1] as HTMLElement;
    expect(within(first).getByTestId('count-dispute-open')).toBeInTheDocument();
    expect(within(first).queryByRole('button', { name: 'Acknowledge goods' })).toBeNull();
    expect(within(second).getByTestId('count-dispute-resolved')).toHaveTextContent(
      'The store says the counts stand. Count the pieces again. Store: Sent 4',
    );
  });

  it('the store corrects the note or says the counts stand (note required)', async () => {
    const din = {
      id: 'rtg-1',
      routing_no: 'DIN/2026-27/00007',
      department_code: 'REPAIR',
      department_label: 'Technician',
      status: 'DISPATCHED',
      store_id: 's-dt',
      store_code: 'DT',
      store_name: 'Intermediate Store DT',
      dispatched_at: '2026-12-26T09:00:00Z',
      dispatched_by_name: 'Sahil',
      qty_sent: 4,
      qty_received: 0,
      qty_pending: 4,
      is_mine: true,
      handshake_role_code: 'TECHNICIAN',
      dept_acknowledged_at: null,
      dept_acknowledged_by_name: null,
      open_report: null,
      open_count_dispute: DISPUTE,
    };
    const queue = [
      {
        gs_id: 'gs-1',
        gs_no: 'GS/2026-27/00012',
        status: 'STORE_PROCESSING',
        party_name: 'Shree Medicals',
        station_name: null,
        since: '2026-12-26T09:00:00Z',
        stores: [],
        dins: [din],
      },
    ];
    apiRequestFn.mockImplementation((_path, options) =>
      Promise.resolve(options?.method === 'POST' ? { ...DISPUTE, status: 'CORRECTED' } : queue),
    );
    render(<StoreReceivingPage onShowAll={vi.fn()} onOpenGs={vi.fn()} onOpenPrint={vi.fn()} />);
    expect(await screen.findByTestId('din-count-dispute')).toHaveTextContent('sent 4, counted 3');
    // Counts stand needs a note.
    fireEvent.click(screen.getByRole('button', { name: 'Counts stand' }));
    let dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByRole('button', { name: 'Counts stand' })).toBeDisabled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    // Correct the note: 1 piece back to the store.
    fireEvent.click(screen.getByRole('button', { name: 'Correct the note' }));
    dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('1 back to the store (route again)');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Correct the note' }));
    await waitFor(() => {
      expect(screen.getByText(/DIN\/2026-27\/00007 corrected/)).toBeInTheDocument();
    });
    const post = apiRequestFn.mock.calls.find(([, o]) => o?.method === 'POST');
    expect(post?.[0]).toBe('/department-routing/store/routings/rtg-1/count-dispute/resolve');
    expect(post?.[1]?.body).toEqual({ resolution: 'CORRECT', note: null });
  });
});
