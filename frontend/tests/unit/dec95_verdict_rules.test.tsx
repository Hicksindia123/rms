/**
 * DEC-95: system verdict rules. RI's screen locks the lines a rule decides and sends only the
 * other lines; the Admin's Verdict Rules screen lists, adds and deactivates rules; the Short
 * Expiry entry takes an expiry date (MM/YY) or the time left (YY/MM). The API client is mocked
 * with backend-shaped payloads (item_verdicts / config/verdict_rules schemas).
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ApiRequestOptions } from '@/lib/api/client';
import type { GsVerdict, VerdictLine } from '@/features/item-verdicts/api';
import type { VerdictRules } from '@/features/config/verdict-rules/api';

const apiRequestFn = vi.fn<(path: string, options?: ApiRequestOptions) => Promise<unknown>>();

vi.mock('@/lib/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/client')>();
  return {
    ...actual,
    apiRequest: (path: string, options?: ApiRequestOptions) => apiRequestFn(path, options),
  };
});

const { ItemVerdictPage } = await import('@/features/item-verdicts/ItemVerdictPage');
const { VerdictRulesPage } = await import('@/features/config/verdict-rules/VerdictRulesPage');
const { expiryFromSaved, expiryPayload, expiryText } =
  await import('@/features/itemization/expiry');

const line = (over: Partial<VerdictLine>): VerdictLine => ({
  gs_item_id: 'it-1',
  line_no: 1,
  product_id: 'p-1',
  product_code: 'ITM-00019',
  product_name: "FLEXI CREPE 4''",
  store_code: 'RI',
  store_name: 'Intermediate Store RI',
  condition_field_id: 'c-short',
  condition_code: 'COND_SHORT_EXPIRY',
  condition_label: 'Short Expiry',
  qty: 2,
  allowed_qty: null,
  not_allowed_qty: null,
  rule_verdict: 'NOT_ALLOWED',
  ...over,
});

const VIEW: GsVerdict = {
  gs_id: 'gs-1',
  gs_no: 'GS/2026-27/00042',
  status: 'PENDING_TRANSFER_SLIP',
  party_name: 'Shree Medicals',
  verdict_required: true,
  finalised: false,
  finalised_at: null,
  finalised_by_name: null,
  can_edit: true,
  labels: { allowed: 'Allowed', not_allowed: 'Not Allowed' },
  lines: [
    line({}),
    line({
      condition_field_id: 'c-good',
      condition_code: 'COND_GOOD_PIECE',
      condition_label: 'Good Piece (Over 1 yr to expire)',
      qty: 3,
      rule_verdict: 'ALLOWED',
    }),
    line({
      gs_item_id: 'it-2',
      line_no: 2,
      product_name: 'KNEE CAP (LARGE)',
      condition_field_id: 'c-dmg',
      condition_code: 'COND_DAMAGED',
      condition_label: 'Damaged',
      qty: 4,
      rule_verdict: null,
    }),
  ],
  total_qty: 9,
  allowed_qty: 0,
  not_allowed_qty: 0,
};

describe('DEC-95 RI verdict page with system rules', () => {
  beforeEach(() => {
    apiRequestFn.mockReset();
  });

  it('locks rule lines and sends only the lines RI decides', async () => {
    apiRequestFn.mockImplementation((_path, options) => {
      if (options?.method === 'POST') {
        return Promise.resolve({ ...VIEW, finalised: true, allowed_qty: 6, not_allowed_qty: 3 });
      }
      return Promise.resolve(VIEW);
    });
    render(<ItemVerdictPage gsId="gs-1" onBack={vi.fn()} />);

    expect(await screen.findByTestId('verdict-rule-note')).toHaveTextContent(
      '2 lines are decided by a system rule and locked',
    );
    const rows = screen.getAllByTestId('verdict-line');
    expect(rows).toHaveLength(3);
    const [first, second] = rows as [HTMLElement, HTMLElement, HTMLElement];
    // Rule lines: badge, fixed values, no stepper.
    expect(within(first).getByTestId('verdict-rule-badge')).toBeInTheDocument();
    expect(within(first).getByTestId('verdict-allowed')).toHaveTextContent('Allowed: 0');
    expect(within(second).getByTestId('verdict-allowed')).toHaveTextContent('Allowed: 3');
    expect(within(first).queryByRole('spinbutton')).toBeNull();
    // "All Not Allowed" changes only RI's line; the totals include the rule lines.
    fireEvent.click(screen.getByRole('button', { name: 'All Not Allowed' }));
    expect(screen.getByTestId('verdict-totals')).toHaveTextContent('3 Allowed · 6 Not Allowed');

    fireEvent.click(screen.getByRole('button', { name: 'Finalise' }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Finalise' }));
    await waitFor(() => {
      expect(screen.getByTestId('verdict-saved')).toBeInTheDocument();
    });
    const post = apiRequestFn.mock.calls.find(([, o]) => o?.method === 'POST');
    expect(post?.[0]).toBe('/gs/gs-1/verdicts/finalise');
    expect(post?.[1]?.body).toEqual({
      lines: [{ gs_item_id: 'it-2', condition_field_id: 'c-dmg', not_allowed_qty: 4 }],
    });
  });
});

const RULES: VerdictRules = {
  labels: { allowed: 'Allowed', not_allowed: 'Not Allowed' },
  actions: [
    { code: 'SEND_NEW', label: 'Send New Pieces to Party' },
    { code: 'SEND_REPAIRED', label: 'Send Repaired Pieces to Party' },
  ],
  departments: [
    {
      code: 'REPAIR',
      label: 'Technician',
      reasons: [
        { code: 'REPAIR', label: 'Repair' },
        { code: 'INSPECTION', label: 'Inspection' },
      ],
    },
    { code: 'SEND_TO_VENDOR', label: 'Send To Vendor', reasons: [] },
  ],
  conditions: [
    { id: 'c-short', code: 'COND_SHORT_EXPIRY', label: 'Short Expiry', is_active: true },
    { id: 'c-good', code: 'COND_GOOD_PIECE', label: 'Good Piece', is_active: true },
  ],
  categories: [
    {
      id: 'cat-w',
      code: 'WOUND_CARE_DRESSINGS',
      name: 'Wound Care & Dressings',
      subcategories: [{ id: 'sub-b', code: 'BANDAGES', name: 'Bandages' }],
    },
  ],
  rules: [
    {
      id: 'r-1',
      scope_type: 'SUBCATEGORY',
      category_id: null,
      subcategory_id: 'sub-b',
      product_id: null,
      category_name: 'Wound Care & Dressings',
      subcategory_name: 'Bandages',
      product_code: null,
      product_name: null,
      condition_field_id: 'c-short',
      condition_code: 'COND_SHORT_EXPIRY',
      condition_label: 'Short Expiry',
      condition_is_active: true,
      verdict: 'NOT_ALLOWED',
      fixed_action_code: null,
      fixed_action_label: null,
      route_department_code: null,
      route_department_label: null,
      route_sub_reason_code: null,
      route_sub_reason_label: null,
      is_active: true,
      note: null,
      source_ref: 'DEC-95',
      usage_count: 4,
      updated_at: '2026-12-23T10:00:00Z',
    },
  ],
};

describe('DEC-95 Verdict Rules admin', () => {
  beforeEach(() => {
    apiRequestFn.mockReset();
  });

  it('lists rules and adds a sub-category rule with an Idempotency-Key', async () => {
    apiRequestFn.mockImplementation((path, options) => {
      if (options?.method === 'POST') {
        return Promise.resolve({
          ...RULES.rules[0],
          id: 'r-2',
          condition_field_id: 'c-good',
          condition_code: 'COND_GOOD_PIECE',
          condition_label: 'Good Piece',
          verdict: 'ALLOWED',
          usage_count: 0,
        });
      }
      expect(path).toBe('/config/verdict-rules');
      return Promise.resolve(RULES);
    });
    render(<VerdictRulesPage canConfigure />);

    const card = await screen.findByTestId('vrule-r-1');
    expect(card).toHaveTextContent('Short Expiry');
    expect(card).toHaveTextContent('Not Allowed');
    expect(card).toHaveTextContent('used 4 times');
    expect(screen.getByText('Wound Care & Dressings › Bandages')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Add rule' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Category'), { target: { value: 'cat-w' } });
    fireEvent.change(within(dialog).getByLabelText('Sub-category'), {
      target: { value: 'sub-b' },
    });
    fireEvent.change(within(dialog).getByLabelText('Condition'), { target: { value: 'c-good' } });
    fireEvent.change(within(dialog).getByLabelText('Verdict'), { target: { value: 'ALLOWED' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add rule' }));

    await waitFor(() => {
      expect(apiRequestFn.mock.calls.some(([, o]) => o?.method === 'POST')).toBe(true);
    });
    const post = apiRequestFn.mock.calls.find(([, o]) => o?.method === 'POST');
    expect(post?.[1]?.idempotencyKey).toBeTruthy();
    expect(post?.[1]?.body).toEqual({
      scope_type: 'SUBCATEGORY',
      subcategory_id: 'sub-b',
      condition_field_id: 'c-good',
      verdict: 'ALLOWED',
      fixed_action_code: null,
      route_department_code: null,
      route_sub_reason_code: null,
      note: null,
      reason: null,
    });
    expect(await screen.findByRole('status')).toHaveTextContent('Added Good Piece');
  });

  it('read-only without config:configure and shows the error with retry', async () => {
    apiRequestFn.mockResolvedValueOnce(RULES);
    const { unmount } = render(<VerdictRulesPage canConfigure={false} />);
    await screen.findByTestId('vrule-r-1');
    expect(screen.queryByRole('button', { name: 'Add rule' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Deactivate/ })).toBeNull();
    unmount();

    const { ApiError } = await import('@/lib/api/client');
    apiRequestFn.mockRejectedValueOnce(new ApiError(500, 'INTERNAL', 'boom', null, 'req-95'));
    render(<VerdictRulesPage canConfigure />);
    expect(await screen.findByText('Could not load the verdict rules')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
  });
});

describe('DEC-95 Short Expiry entry', () => {
  const today = new Date(2026, 11, 23); // 23 Dec 2026

  it('expiry date MM/YY -> expiry_on; time left YY/MM -> months', () => {
    expect(expiryPayload({ mode: 'date', a: '8', b: '27' }, today)).toEqual({
      payload: { expiry_on: '2027-08-01' },
    });
    expect(expiryPayload({ mode: 'date', a: '12', b: '26' }, today)).toEqual({
      payload: { expiry_on: '2026-12-01' },
    });
    expect(expiryPayload({ mode: 'date', a: '11', b: '26' }, today)).toEqual({
      error: 'This date has passed: book the pieces as Expired',
    });
    expect(expiryPayload({ mode: 'date', a: '13', b: '27' }, today)).toHaveProperty('error');
    expect(expiryPayload({ mode: 'left', a: '1', b: '3' }, today)).toEqual({
      payload: { expiry_months: 15 },
    });
    expect(expiryPayload({ mode: 'left', a: '', b: '9' }, today)).toEqual({
      payload: { expiry_months: 9 },
    });
    expect(expiryPayload({ mode: 'left', a: '', b: '' }, today)).toHaveProperty('error');
    expect(expiryPayload({ mode: 'left', a: '0', b: '12' }, today)).toHaveProperty('error');
    expect(expiryPayload({ mode: 'left', a: '11', b: '0' }, today)).toHaveProperty('error');
  });

  it('seeds from a saved bucket and describes it', () => {
    expect(expiryFromSaved({ expiry_on: '2027-08-01', expiry_months: 8 })).toEqual({
      mode: 'date',
      a: '8',
      b: '27',
    });
    expect(expiryFromSaved({ expiry_on: null, expiry_months: 15 })).toEqual({
      mode: 'left',
      a: '1',
      b: '3',
    });
    expect(expiryText({ expiry_on: '2027-08-01', expiry_months: 8 })).toBe(' (expires 08/2027)');
    expect(expiryText({ expiry_months: 0 })).toBe(' (expires this month)');
    expect(expiryText({ expiry_months: 6 })).toBe(' (expires in 6 mo)');
  });
});
