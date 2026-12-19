/**
 * DEC-92: Admin -> Department Reasons. The API client is mocked with backend-shaped payloads
 * (backend/app/modules/config/department_reasons/schemas.py).
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

const { DepartmentReasonsPage } =
  await import('@/features/config/department-reasons/DepartmentReasonsPage');
const { ApiError } = await import('@/lib/api/client');

const reason = (code: string, label: string, extra: Record<string, unknown> = {}) => ({
  id: `r-${code}`,
  department_code: 'REPAIR',
  code,
  label,
  sort_order: 10,
  is_active: true,
  books_mercury_ledger: false,
  usage_count: 0,
  updated_at: '2026-12-19T10:00:00Z',
  ...extra,
});

const DEPTS = [
  {
    code: 'REPAIR',
    label: 'Technician / Repair',
    is_active: true,
    in_library: true,
    accepts_reasons: true,
    handshake_role_code: 'TECHNICIAN',
    handshake_role_name: 'Technician',
    reasons: [
      reason('REPAIR', 'Repair', { usage_count: 4 }),
      reason('INSPECTION', 'Inspection', { sort_order: 20 }),
      reason('OLD', 'Old reason', { sort_order: 30, is_active: false }),
    ],
  },
  {
    code: 'PRODUCTION',
    label: 'Production',
    is_active: true,
    in_library: true,
    accepts_reasons: true,
    handshake_role_code: 'PRODUCTION_USER',
    handshake_role_name: 'Production User',
    reasons: [
      reason('MERCURY_EXTRACTION', 'Mercury Extraction', {
        department_code: 'PRODUCTION',
        books_mercury_ledger: true,
      }),
    ],
  },
  {
    code: 'STORE',
    label: 'Store (no work)',
    is_active: true,
    in_library: true,
    accepts_reasons: false,
    handshake_role_code: null,
    handshake_role_name: null,
    reasons: [],
  },
];

describe('DEC-92: Department Reasons admin', () => {
  beforeEach(() => {
    apiRequestFn.mockReset();
  });

  it('lists reasons per department with the handshake role; inactive on demand', async () => {
    apiRequestFn.mockResolvedValue(DEPTS);
    render(<DepartmentReasonsPage canConfigure />);
    const repair = await screen.findByTestId('dept-REPAIR');
    expect(repair).toHaveTextContent('acknowledged and reported by: Technician');
    expect(repair).toHaveTextContent('must pick one of 2 active reasons');
    expect(within(repair).getByTestId('reason-REPAIR-REPAIR')).toHaveTextContent('used 4 times');
    expect(screen.queryByTestId('reason-REPAIR-OLD')).not.toBeInTheDocument();
    expect(screen.getByTestId('reason-PRODUCTION-MERCURY_EXTRACTION')).toHaveTextContent(
      'Books to the Mercury Ledger',
    );
    // A no-work department takes no reasons: not a card, only named below.
    expect(screen.queryByTestId('dept-STORE')).not.toBeInTheDocument();
    expect(screen.getByTestId('no-reason-depts')).toHaveTextContent('Store (no work)');
    fireEvent.click(screen.getByLabelText('Show inactive reasons'));
    expect(screen.getByTestId('reason-REPAIR-OLD')).toHaveTextContent('Inactive');
  });

  it('adds a reason with an Idempotency-Key and deactivates one', async () => {
    const sent: Array<[string, ApiRequestOptions | undefined]> = [];
    apiRequestFn.mockImplementation((path, opts) => {
      if (opts?.method) {
        sent.push([path, opts]);
        return Promise.resolve(reason('CALIBRATION', 'Calibration'));
      }
      return Promise.resolve(DEPTS);
    });
    render(<DepartmentReasonsPage canConfigure />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Add reason to Technician / Repair' }),
    );
    const dialog = await screen.findByRole('dialog');
    const add = within(dialog).getByRole('button', { name: 'Add reason' });
    expect(add).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText('Label'), { target: { value: 'Calibration' } });
    fireEvent.change(within(dialog).getByLabelText('Code (optional)'), {
      target: { value: '1bad' },
    });
    expect(add).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText('Code (optional)'), { target: { value: '' } });
    fireEvent.click(add);
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('Added Calibration (CALIBRATION).');
    });
    const [path, opts] = sent[0] ?? [];
    expect(path).toBe('/config/department-reasons');
    expect(opts?.idempotencyKey).toMatch(/^web-/);
    expect(opts?.body).toEqual({
      department_code: 'REPAIR',
      label: 'Calibration',
      code: null,
      sort_order: null,
      reason: null,
    });

    fireEvent.click(
      screen.getByRole('button', { name: 'Deactivate Inspection (Technician / Repair)' }),
    );
    await waitFor(() => {
      expect(sent[1]?.[0]).toBe('/config/department-reasons/r-INSPECTION');
    });
    expect(sent[1]?.[1]?.body).toEqual({ is_active: false });
  });

  it('read-only users see no controls; errors show a retry', async () => {
    apiRequestFn.mockResolvedValueOnce(DEPTS);
    const { unmount } = render(<DepartmentReasonsPage canConfigure={false} />);
    await screen.findByTestId('dept-REPAIR');
    expect(screen.queryByRole('button', { name: /^Add reason/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Edit / })).not.toBeInTheDocument();
    unmount();

    apiRequestFn.mockRejectedValue(
      new ApiError(403, 'PERMISSION_DENIED', 'No access to the configuration', null, 'req-9'),
    );
    render(<DepartmentReasonsPage canConfigure />);
    expect(await screen.findByRole('alert')).toHaveTextContent('No access to the configuration');
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
  });
});
