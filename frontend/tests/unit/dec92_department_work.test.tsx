/**
 * DEC-92 P3: the Technician / Production "Department Work" screen (empty, list + acknowledge, error).
 * The API client is mocked with backend-shaped payloads (department_routing/schemas.py).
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
const { ApiError } = await import('@/lib/api/client');

const ITEM = {
  routing: {
    id: 'rtg-1',
    routing_no: 'DIN/2026/00042',
    gs_id: 'gs-1',
    gs_no: 'GS/2026-27/00009',
    department_field_id: 'dept-rep',
    department_code: 'REPAIR',
    department_label: 'Technician / Repair',
    status: 'DISPATCHED',
    dispatched_at: '2026-12-18T09:00:00Z',
    dispatched_by: null,
    dispatched_by_name: 'DT store',
    remarks: null,
    location_code: 'DEPT_TECHNICIAN_REPAIR',
    location_name: 'Department: Technician / Repair',
    lines: [
      {
        id: 'rl-1',
        routing_id: 'rtg-1',
        gs_item_id: 'it-1',
        line_no: 1,
        item_name: 'DMT-101 Digital Thermometer',
        source_bucket_label: 'Body Broken',
        qty_sent: 3,
        qty_received: 0,
        qty_pending: 3,
        sub_reason_code: 'REPAIR',
        sub_reason_label: 'Repair',
      },
    ],
  },
  gs_no: 'GS/2026-27/00009',
  party_name: 'Shree Medicals',
  store_name: 'Intermediate Store User 2',
  handshake_role_code: 'TECHNICIAN',
  dept_acknowledged_at: null,
  dept_acknowledged_by_name: null,
  open_report: null,
  can_acknowledge: true,
  can_report: false,
} as unknown as DepartmentWorkItem;

describe('DEC-92 DepartmentWorkPage', () => {
  beforeEach(() => {
    apiRequestFn.mockReset();
  });

  it('shows the empty state', async () => {
    apiRequestFn.mockResolvedValue([]);
    render(<DepartmentWorkPage />);
    expect(await screen.findByText('Nothing waiting for your department')).toBeInTheDocument();
  });

  it('lists a note with its sub-reason and acknowledges it with an Idempotency-Key', async () => {
    apiRequestFn.mockImplementation((_path, options) => {
      if (options?.method === 'POST') {
        return Promise.resolve({ ...ITEM, can_acknowledge: false, can_report: true });
      }
      return Promise.resolve([ITEM]);
    });
    render(<DepartmentWorkPage />);
    const card = await screen.findByTestId('department-work-item');
    expect(card).toHaveTextContent('DIN/2026/00042');
    expect(card).toHaveTextContent('Repair');
    expect(card).toHaveTextContent('outstanding 3');
    fireEvent.click(within(card).getByRole('button', { name: 'Acknowledge goods' }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Acknowledge' }));
    await waitFor(() => {
      expect(screen.getByTestId('department-work-done')).toBeInTheDocument();
    });
    const post = apiRequestFn.mock.calls.find(([, o]) => o?.method === 'POST');
    expect(post?.[0]).toBe('/department-routing/work/rtg-1/acknowledge');
    expect(post?.[1]?.idempotencyKey).toBeTruthy();
  });

  it('shows the error with a retry and the request id', async () => {
    apiRequestFn.mockRejectedValue(
      new ApiError(403, 'PERMISSION_DENIED', 'No access to department work', null, 'req-p3'),
    );
    render(<DepartmentWorkPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('No access to department work');
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
  });
});
