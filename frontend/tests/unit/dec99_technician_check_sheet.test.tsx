/**
 * DEC-99: Technician counted receipt + check sheet on "Department Work". The API client is mocked
 * with backend-shaped payloads (department_routing/schemas.py).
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

const LINE = {
  routing_id: 'rtg-1',
  gs_item_id: 'it-1',
  item_name: 'DMT-101 DIGITAL THERMOMETER',
  qty_received: 0,
  sub_reason_code: 'REPAIR',
  sub_reason_label: 'Repair',
  condition_options: [],
  outcome_head_ids: [],
};
const BASE = {
  routing: {
    id: 'rtg-1',
    routing_no: 'DIN/2026/00099',
    gs_id: 'gs-1',
    gs_no: 'GS/2026-27/00011',
    department_field_id: 'dept-rep',
    department_code: 'REPAIR',
    department_label: 'Technician',
    status: 'DISPATCHED',
    dispatched_at: '2026-12-25T09:00:00Z',
    lines: [
      {
        ...LINE,
        id: 'rl-ok',
        line_no: 1,
        source_bucket_label: 'Visually Ok (no packing)',
        qty_sent: 4,
        qty_pending: 4,
      },
      {
        ...LINE,
        id: 'rl-dirty',
        line_no: 1,
        source_bucket_label: 'Dirty/Scratched',
        qty_sent: 1,
        qty_pending: 1,
      },
    ],
  },
  gs_no: 'GS/2026-27/00011',
  party_name: 'Shree Medicals',
  store_name: 'Intermediate Store User 2',
  handshake_role_code: 'TECHNICIAN',
  dept_acknowledged_at: null,
  dept_acknowledged_by_name: null,
  open_report: null,
  can_acknowledge: true,
  can_report: false,
  count_required: true,
  check_sheet_line_ids: ['rl-ok'],
  check_sheets: [],
  can_fill_check_sheet: false,
} as unknown as DepartmentWorkItem;
const ACKED = {
  ...BASE,
  dept_acknowledged_at: '2026-12-25T10:00:00Z',
  can_acknowledge: false,
  can_fill_check_sheet: true,
} as unknown as DepartmentWorkItem;
const FIXES = [
  { code: 'BATTERY_CLEANING', label: 'Battery Cleaning' },
  { code: 'BATTERY_CHANGE', label: 'Battery Change' },
  { code: 'SENSOR_WIRE', label: 'Sensor Wire' },
  { code: 'TIP', label: 'Tip' },
];

const setQty = (label: string, value: number) => {
  fireEvent.change(screen.getByRole('spinbutton', { name: label }), {
    target: { value: String(value) },
  });
};

describe('DEC-99 Technician check sheet', () => {
  beforeEach(() => {
    apiRequestFn.mockReset();
  });

  it('acknowledges only with every line counted and sends the counts', async () => {
    apiRequestFn.mockImplementation((_path, options) =>
      Promise.resolve(options?.method === 'POST' ? ACKED : [BASE]),
    );
    render(<DepartmentWorkPage />);
    const card = await screen.findByTestId('department-work-item');
    expect(card).toHaveTextContent('Check sheet to fill');
    fireEvent.click(within(card).getByRole('button', { name: 'Acknowledge goods' }));
    const dialog = await screen.findByRole('alertdialog');
    const confirm = within(dialog).getByRole('button', { name: 'Acknowledge' });
    expect(confirm).toBeDisabled();
    setQty('Counted, item 1 Visually Ok (no packing)', 3);
    expect(within(dialog).getByText('Does not match: 4 sent.')).toBeInTheDocument();
    setQty('Counted, item 1 Visually Ok (no packing)', 4);
    setQty('Counted, item 1 Dirty/Scratched', 1);
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);
    await waitFor(() => {
      expect(screen.getByTestId('department-work-done')).toBeInTheDocument();
    });
    const post = apiRequestFn.mock.calls.find(([, o]) => o?.method === 'POST');
    expect(post?.[0]).toBe('/department-routing/work/rtg-1/acknowledge');
    expect(post?.[1]?.body).toEqual({
      counts: [
        { routing_line_id: 'rl-ok', counted_qty: 4 },
        { routing_line_id: 'rl-dirty', counted_qty: 1 },
      ],
    });
  });

  it('walks the check sheet step by step and saves the totals', async () => {
    apiRequestFn.mockImplementation((path, options) => {
      if (path.endsWith('/repair-fixes')) return Promise.resolve(FIXES);
      if (options?.method === 'POST') return Promise.resolve(ACKED);
      return Promise.resolve([ACKED]);
    });
    render(<DepartmentWorkPage />);
    const card = await screen.findByTestId('department-work-item');
    fireEvent.click(within(card).getByRole('button', { name: 'Fill check sheet' }));
    await screen.findByTestId('check-sheet');
    const next = () => screen.getByRole('button', { name: 'Next' });
    await waitFor(() => {
      expect(screen.getByRole('spinbutton', { name: 'Functional pieces' })).toBeInTheDocument();
    });
    // 1. On-Off: 2 + 2 of 4.
    expect(next()).toBeDisabled();
    setQty('Functional pieces', 2);
    setQty('Non-functional pieces', 2);
    expect(next()).toBeEnabled();
    fireEvent.click(next());
    // 2. Screen test: 1 battery not required + 1 battery changed.
    setQty('Display fine (Battery Not Required)', 1);
    expect(next()).toBeDisabled();
    setQty('Low display (Battery Changed)', 1);
    fireEvent.click(next());
    // 3. Repairs: 1 by Battery Cleaning, 1 could not be repaired.
    setQty('Battery Cleaning', 1);
    expect(next()).toBeDisabled();
    setQty('Could not be repaired', 1);
    fireEvent.click(next());
    // 4. Result: 3 sellable of 4.
    expect(screen.getByTestId('check-sheet-sellable')).toHaveTextContent('Sellable pieces: 3 of 4');
    fireEvent.click(screen.getByRole('button', { name: 'Save check sheet' }));
    await waitFor(() => {
      expect(screen.getByTestId('department-work-done')).toHaveTextContent('Check sheet of #1');
    });
    const post = apiRequestFn.mock.calls.find(([, o]) => o?.method === 'POST');
    expect(post?.[0]).toBe('/department-routing/work/rtg-1/lines/rl-ok/check-sheet');
    expect(post?.[1]?.idempotencyKey).toBeTruthy();
    expect(post?.[1]?.body).toEqual({
      functional_qty: 2,
      non_functional_qty: 2,
      battery_not_required_qty: 1,
      battery_changed_qty: 1,
      fixes: [{ fix_code: 'BATTERY_CLEANING', qty: 1 }],
      not_repaired_qty: 1,
      remarks: null,
    });
  });

  it('reports a note of only sheet lines straight from the sheet', async () => {
    const done = {
      ...ACKED,
      routing: { ...ACKED.routing, lines: [ACKED.routing.lines[0]] },
      can_report: true,
      check_sheets: [
        {
          id: 'sh-1',
          routing_line_id: 'rl-ok',
          qty: 4,
          functional_qty: 2,
          non_functional_qty: 2,
          battery_not_required_qty: 1,
          battery_changed_qty: 1,
          not_repaired_qty: 1,
          sellable_qty: 3,
          remarks: null,
          created_at: '2026-12-25T11:00:00Z',
          created_by_name: 'Raj',
          fixes: [{ fix_code: 'BATTERY_CLEANING', fix_label: 'Battery Cleaning', qty: 1 }],
        },
      ],
    } as unknown as DepartmentWorkItem;
    apiRequestFn.mockImplementation((_path, options) =>
      Promise.resolve(options?.method === 'POST' ? done : [done]),
    );
    render(<DepartmentWorkPage />);
    const card = await screen.findByTestId('department-work-item');
    expect(within(card).getByTestId('check-sheet-done')).toHaveTextContent(
      'Check sheet: 3 sellable · 1 not repaired',
    );
    fireEvent.click(within(card).getByRole('button', { name: 'Report completion' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('3 sellable, 1 not repaired');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send report' }));
    await waitFor(() => {
      expect(screen.getByTestId('department-work-done')).toHaveTextContent('from the check sheet');
    });
    const post = apiRequestFn.mock.calls.find(([, o]) => o?.method === 'POST');
    expect(post?.[0]).toBe('/department-routing/work/rtg-1/report');
    expect(post?.[1]?.body).toEqual({ lines: [] });
  });
});
