/**
 * DEC-82: Admin -> Received-Back Heads. The API client is mocked with backend-shaped payloads
 * (backend/app/modules/config/outcome_heads/schemas.py).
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

const { OutcomeHeadsPage } = await import('@/features/config/outcome-heads/OutcomeHeadsPage');

const THERMO = { id: 'cat-th', code: 'THERMOMETER', name: 'Thermometer', is_active: true };
const PRISM = {
  id: 'sub-pr',
  code: 'PRISMATIC_THERMOMETER',
  name: 'Prismatic Thermometer',
  is_active: true,
  category_id: 'cat-th',
  category_name: 'Thermometer',
};
const base = {
  description: null,
  is_wastage: false,
  returns_to_routing: false,
  forces_not_allowed: false,
  requires_weight: false,
  can_issue_to_store: false,
  disposition: null,
  is_system: false,
  is_active: true,
  destination_location_code: null,
  receipt_count: 0,
  categories: [],
  subcategories: [],
  updated_at: '2026-12-08T10:00:00Z',
};
const HEADS = [
  {
    ...base,
    id: 'h-hg',
    code: 'THP_MERCURY_RECEIVING',
    label: 'Mercury Receiving',
    requires_weight: true,
    sort_order: 1050,
    receipt_count: 3,
    subcategories: [PRISM],
  },
  { ...base, id: 'h-old', code: 'REPAIRED', label: 'Repaired', sort_order: 10, is_active: false },
  {
    ...base,
    id: 'h-oxm',
    code: 'OXM_NR',
    label: 'NR',
    sort_order: 1210,
    categories: [{ id: 'cat-ox', code: 'OXIMETER', name: 'Oximeter', is_active: true }],
  },
];
const TREE = [
  {
    ...THERMO,
    active_head_count: 0,
    subcategories: [{ ...PRISM, active_head_count: 1 }],
  },
  {
    id: 'cat-ox',
    code: 'OXIMETER',
    name: 'Oximeter',
    is_active: true,
    active_head_count: 1,
    subcategories: [],
  },
];

function serve(onCreate: (opts?: ApiRequestOptions) => unknown) {
  apiRequestFn.mockImplementation((path, opts) => {
    if (path === '/config/outcome-heads/tree') return Promise.resolve(TREE);
    if (path === '/config/outcome-heads' && opts?.method === 'POST') {
      return Promise.resolve(onCreate(opts));
    }
    if (path === '/config/outcome-heads') return Promise.resolve(HEADS);
    return Promise.reject(new Error(`unexpected ${path}`));
  });
}

describe('DEC-82: Received-Back Heads admin', () => {
  beforeEach(() => {
    apiRequestFn.mockReset();
  });

  it('lists active heads with scope and flags; filters by category; shows inactive on demand', async () => {
    serve(() => ({}));
    render(<OutcomeHeadsPage canConfigure />);
    const card = await screen.findByTestId('ohead-THP_MERCURY_RECEIVING');
    expect(within(card).getByText('Thermometer / Prismatic Thermometer')).toBeInTheDocument();
    expect(within(card).getByText('Requires weight')).toBeInTheDocument();
    expect(within(card).getByText('3 receipt lines')).toBeInTheDocument();
    expect(screen.queryByTestId('ohead-REPAIRED')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'cat-ox' } });
    expect(screen.queryByTestId('ohead-THP_MERCURY_RECEIVING')).not.toBeInTheDocument();
    expect(screen.getByTestId('ohead-OXM_NR')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Category'), { target: { value: '' } });
    fireEvent.click(screen.getByLabelText('Show inactive heads'));
    expect(screen.getByTestId('ohead-REPAIRED')).toBeInTheDocument();
  });

  it('creates a head for a sub-category with an Idempotency-Key; blocks conflicting flags', async () => {
    const created = {
      ...base,
      id: 'h-new',
      code: 'THP_CLEANED',
      label: 'Cleaned',
      sort_order: 1500,
    };
    let sent: ApiRequestOptions | undefined;
    serve((opts) => {
      sent = opts;
      return created;
    });
    render(<OutcomeHeadsPage canConfigure />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add head' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Label'), { target: { value: 'Cleaned' } });
    fireEvent.change(within(dialog).getByLabelText('Code (optional)'), {
      target: { value: 'thp_cleaned' },
    });
    fireEvent.click(await within(dialog).findByLabelText(/Prismatic Thermometer/));

    const create = within(dialog).getByRole('button', { name: 'Create head' });
    fireEvent.click(within(dialog).getByLabelText(/^Wastage/));
    fireEvent.click(within(dialog).getByLabelText(/^Forces Not Allowed/));
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/cannot be combined/);
    expect(create).toBeDisabled();
    fireEvent.click(within(dialog).getByLabelText(/^Wastage/));
    expect(create).toBeEnabled();

    fireEvent.click(create);
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('Created Cleaned (THP_CLEANED).');
    });
    expect(sent?.idempotencyKey).toMatch(/^web-/);
    expect(sent?.body).toEqual({
      label: 'Cleaned',
      code: 'THP_CLEANED',
      description: null,
      disposition: null,
      sort_order: null,
      is_wastage: false,
      returns_to_routing: false,
      forces_not_allowed: true,
      requires_weight: false,
      can_issue_to_store: false,
      category_ids: [],
      subcategory_ids: ['sub-pr'],
      reason: null,
    });
  });

  it('DEC-92: shows and edits the disposition; not with Wastage; fixed on system heads', async () => {
    const heads = [
      {
        ...base,
        id: 'h-rep',
        code: 'REPAIRED',
        label: 'Repaired',
        sort_order: 10,
        disposition: 'REPAIRED',
      },
      {
        ...base,
        id: 'h-hg',
        code: 'MERCURY_PENDING',
        label: 'Mercury (ledger)',
        sort_order: 1,
        is_system: true,
      },
    ];
    let patched: ApiRequestOptions | undefined;
    apiRequestFn.mockImplementation((path, opts) => {
      if (path === '/config/outcome-heads/tree') return Promise.resolve(TREE);
      if (path === '/config/outcome-heads/h-rep' && opts?.method === 'PATCH') {
        patched = opts;
        return Promise.resolve({ ...heads[0], disposition: 'NOT_REPAIRED' });
      }
      if (path === '/config/outcome-heads') return Promise.resolve(heads);
      return Promise.reject(new Error(`unexpected ${path}`));
    });
    render(<OutcomeHeadsPage canConfigure />);
    const card = await screen.findByTestId('ohead-REPAIRED');
    expect(within(card).getByTestId('ohead-disposition')).toHaveTextContent(
      'Repaired · held for dispatch',
    );

    fireEvent.click(within(card).getByRole('button', { name: /^Edit Repaired/ }));
    let dialog = await screen.findByRole('dialog');
    const select = within(dialog).getByLabelText('Disposition after the receipt');
    fireEvent.change(select, { target: { value: 'NOT_REPAIRED' } });
    fireEvent.click(within(dialog).getByLabelText(/^Wastage/));
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/stay in the store/);
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.click(within(dialog).getByLabelText(/^Wastage/));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('Saved Repaired.');
    });
    expect((patched?.body as { disposition: string }).disposition).toBe('NOT_REPAIRED');

    // A system head: the disposition cannot be changed.
    fireEvent.click(screen.getByRole('button', { name: /^Edit Mercury \(ledger\)/ }));
    dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('Disposition after the receipt')).toBeDisabled();
  });

  it('read-only users see no Add / Edit controls', async () => {
    serve(() => ({}));
    render(<OutcomeHeadsPage canConfigure={false} />);
    await screen.findByTestId('ohead-THP_MERCURY_RECEIVING');
    expect(screen.queryByRole('button', { name: 'Add head' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Edit / })).not.toBeInTheDocument();
  });
});
