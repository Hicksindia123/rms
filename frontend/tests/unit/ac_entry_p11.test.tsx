import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { acEntryApi } from '@/features/ac-entry/api';
import { AccountsEntryPage } from '@/features/ac-entry/AccountsEntryPage';
import { AccountsEntryQueuePage } from '@/features/ac-entry/AccountsEntryQueuePage';
import {
  draftTotals,
  gsDraftComplete,
  gsDraftDirty,
  gsDraftIssues,
  localToday,
  toGsDraft,
  toGsEntryBody,
} from '@/features/ac-entry/rules';
import type { AcEntryState, AcGsEntry, AcItemValue } from '@/features/ac-entry/types';

/** Phase P11 (DEC-71): one Challan / Credit Note per goods slip on the Intermediate Store flow. */

vi.mock('@/features/auth/useAuth', () => ({
  useAuth: () => ({ can: () => true, me: null, status: 'signed-in' }),
}));

afterEach(() => {
  vi.restoreAllMocks();
});

const TODAY = localToday();

const entry = (over: Partial<AcGsEntry> = {}): AcGsEntry => ({
  requires_challan: true,
  requires_cn: false,
  challan_no: null,
  challan_date: null,
  cn_no: null,
  cn_date: null,
  cn_value: null,
  is_complete: false,
  entered_by_name: null,
  entered_at: null,
  ...over,
});

const state = (over: Partial<AcEntryState> = {}): AcEntryState => ({
  gs_id: 'gs-1',
  gs_no: 'GS/2026-27/00007',
  gs_status: 'ACCOUNTS_PENDING',
  party_name: 'Sharma Medicos',
  party_code: 'P-001',
  ac_action_slip_id: 'slip-1',
  slip_no: 'RSA/2026-27/00003',
  version_no: 2,
  lines: [
    {
      id: 'l-1',
      gs_item_id: 'i-1',
      line_no: 1,
      product_code: 'DMT-01',
      product_name: 'Digital Thermometer',
      action_code: 'SEND_NEW',
      action_label: 'Dispatch New Piece',
      condition_label: 'Broken Body',
      qty: 2,
      requires_cn: false,
      requires_challan: true,
      cn_no: null,
      cn_date: null,
      cn_value: null,
      challan_no: null,
      challan_date: null,
      is_complete: false,
      entered_by_name: null,
      entered_at: null,
    },
  ],
  lines_needing_data: 1,
  lines_complete: 0,
  shipping_lines: 1,
  is_completed: false,
  completed_by_name: null,
  completed_at: null,
  can_edit: true,
  can_complete: false,
  complete_blockers: ['Challan No. and Challan Date are missing.'],
  dispatch_slip: null,
  per_gs: true,
  gs_entry: entry(),
  slip_title: 'Replacement Slip',
  management_stamp: 'Digitally approved by Management — Mgmt, 23-11-2026 10:00, ref abcdef123456',
  ...over,
});

const ITEM: AcItemValue = {
  gs_item_id: 'item-1',
  line_no: 1,
  product_code: 'ITM-00001',
  product_name: 'DMT-102 Digital (with Beeper Alarm)',
  cn_qty: 2,
  challan_qty: 3,
  amount: null,
  invoice_date: null,
  cn_total: null,
  challan_total: null,
};

describe('P11 per-GS entry rules (DEC-71, DEC-85 item values)', () => {
  it('sends only the groups the goods slip needs, with the valued items', () => {
    const e = entry();
    const d = { ...toGsDraft(e, [ITEM]), challan_no: ' CH-1 ', challan_date: TODAY, cn_no: 'X' };
    expect(gsDraftDirty(e, [ITEM], d)).toBe(true);
    expect(toGsEntryBody(e, [ITEM], d)).toEqual({
      challan_no: 'CH-1',
      challan_date: TODAY,
      items: [],
    });
    const valued = { ...d, items: { 'item-1': { amount: '12.50', invoice_date: TODAY } } };
    const cn = entry({ requires_challan: false, requires_cn: true });
    expect(toGsEntryBody(cn, [ITEM], { ...valued, cn_no: 'CN-1', cn_date: TODAY })).toEqual({
      cn_no: 'CN-1',
      cn_date: TODAY,
      items: [{ gs_item_id: 'item-1', amount: '12.50', invoice_date: TODAY }],
    });
  });

  it('flags partial groups, amounts, missing item values and future dates', () => {
    const both = entry({ requires_cn: true });
    const d = {
      challan_no: 'CH',
      challan_date: '',
      cn_no: 'CN',
      cn_date: TODAY,
      items: { 'item-1': { amount: '0', invoice_date: TODAY } },
    };
    const issues = gsDraftIssues(both, [ITEM], d, TODAY);
    expect(issues).toContain('Challan No. and Challan Date are entered together.');
    expect(issues).toContain('Item #1: Amount must be a positive amount with at most 2 decimals.');
    expect(issues).toContain(
      'Enter the Amount and Invoice Date of every item before the CN / Challan details.',
    );
    const ok = {
      ...d,
      challan_date: TODAY,
      items: { 'item-1': { amount: '5', invoice_date: TODAY } },
    };
    expect(gsDraftIssues(both, [ITEM], ok, TODAY)).toEqual([]);
    expect(gsDraftIssues(both, [ITEM], { ...ok, challan_date: '2999-01-01' }, TODAY)).toContain(
      'Challan Date cannot be in the future.',
    );
    expect(gsDraftComplete(both, [ITEM], ok)).toBe(true);
    expect(gsDraftComplete(both, [ITEM], { ...ok, items: {} })).toBe(false);
    expect(gsDraftComplete(both, [ITEM], { ...ok, cn_no: '' })).toBe(false);
  });

  it('calculates item values and grand totals as qty x amount', () => {
    const two: AcItemValue = {
      ...ITEM,
      gs_item_id: 'item-2',
      line_no: 2,
      cn_qty: 1,
      challan_qty: 0,
    };
    const d = {
      ...toGsDraft(entry(), [ITEM, two]),
      items: {
        'item-1': { amount: '10.10', invoice_date: TODAY },
        'item-2': { amount: '99.99', invoice_date: TODAY },
      },
    };
    const t = draftTotals([ITEM, two], d);
    expect(t.items['item-1']).toEqual({ cn: 20.2, challan: 30.3 });
    expect(t.items['item-2']).toEqual({ cn: 99.99, challan: null });
    expect(t.cn).toBeCloseTo(120.19, 2);
    expect(t.challan).toBeCloseTo(30.3, 2);
    // A missing amount: no grand total.
    expect(
      draftTotals([ITEM, two], { ...d, items: { 'item-1': d.items['item-1'] } }).cn,
    ).toBeNull();
  });
});

describe('P11 Accounts entry page (per goods slip)', () => {
  it('shows only the Challan, the stamp and read-only lines, and saves the GS entry', async () => {
    vi.spyOn(acEntryApi, 'get').mockResolvedValue(state());
    const saved = state({
      gs_entry: entry({ challan_no: 'CH-9', challan_date: TODAY, is_complete: true }),
      can_complete: true,
      complete_blockers: [],
    });
    const save = vi.spyOn(acEntryApi, 'saveGsEntry').mockResolvedValue(saved);
    render(<AccountsEntryPage gsId="gs-1" onBack={vi.fn()} onOpenGs={vi.fn()} />);

    await screen.findByText('Accounts entry (whole goods slip)');
    expect(screen.getByLabelText('Challan No.')).toBeInTheDocument();
    expect(screen.queryByLabelText('CN No.')).not.toBeInTheDocument();
    expect(screen.getByTestId('ac-stamp')).toHaveTextContent('Digitally approved by Management');
    expect(screen.getByRole('button', { name: /Print Replacement Slip/ })).toBeInTheDocument();
    const sheet = screen.getByTestId('action-sheet');
    expect(sheet).toHaveTextContent(/Broken Body/);
    expect(sheet).toHaveTextContent(/Dispatch New Piece/);
    // Lines are read-only: no per-line inputs.
    expect(screen.getAllByRole('textbox')).toHaveLength(1);

    fireEvent.change(screen.getByLabelText('Challan No.'), { target: { value: 'CH-9' } });
    fireEvent.change(screen.getByLabelText('Challan Date'), { target: { value: TODAY } });
    fireEvent.click(screen.getByRole('button', { name: /Save/ }));
    await waitFor(() => {
      expect(save).toHaveBeenCalled();
    });
    const [gsId, body] = save.mock.calls[0] ?? [];
    expect(gsId).toBe('gs-1');
    expect(body).toEqual({
      ac_action_slip_id: 'slip-1',
      challan_no: 'CH-9',
      challan_date: TODAY,
      items: [],
    });
    expect(await screen.findByText('Saved.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Complete/ })).toBeEnabled();
  });

  it('DEC-85: takes item-wise Amount + Invoice Date and shows the calculated values', async () => {
    const both = state({
      gs_entry: entry({ requires_cn: true }),
      item_values: [ITEM],
    });
    vi.spyOn(acEntryApi, 'get').mockResolvedValue(both);
    const save = vi.spyOn(acEntryApi, 'saveGsEntry').mockResolvedValue(both);
    render(<AccountsEntryPage gsId="gs-1" onBack={vi.fn()} onOpenGs={vi.fn()} />);

    await screen.findByTestId('ac-item-values');
    expect(screen.queryByLabelText(/CN Value/)).not.toBeInTheDocument(); // never typed
    expect(screen.getByTestId('ac-cn-value')).toHaveTextContent('—');
    fireEvent.change(screen.getByLabelText('Amount (₹ per pc)'), { target: { value: '12.5' } });
    fireEvent.change(screen.getByLabelText('Invoice Date'), { target: { value: TODAY } });
    expect(screen.getByTestId('ac-item-total-1')).toHaveTextContent('CN ₹ 25.00');
    expect(screen.getByTestId('ac-item-total-1')).toHaveTextContent('Challan ₹ 37.50');
    expect(screen.getByTestId('ac-cn-value')).toHaveTextContent('₹ 25.00');
    expect(screen.getByTestId('ac-challan-value')).toHaveTextContent('₹ 37.50');
    fireEvent.change(screen.getByLabelText('CN No.'), { target: { value: 'CN-7' } });
    fireEvent.change(screen.getByLabelText('CN Date'), { target: { value: TODAY } });
    fireEvent.change(screen.getByLabelText('Challan No.'), { target: { value: 'CH-7' } });
    fireEvent.change(screen.getByLabelText('Challan Date'), { target: { value: TODAY } });
    fireEvent.click(screen.getByRole('button', { name: /Save/ }));
    await waitFor(() => {
      expect(save).toHaveBeenCalled();
    });
    expect(save.mock.calls[0]?.[1]).toEqual({
      ac_action_slip_id: 'slip-1',
      challan_no: 'CH-7',
      challan_date: TODAY,
      cn_no: 'CN-7',
      cn_date: TODAY,
      items: [{ gs_item_id: 'item-1', amount: '12.5', invoice_date: TODAY }],
    });
  });

  it('explains a goods slip that has no Replacement Slip at Accounts', async () => {
    vi.spyOn(acEntryApi, 'get').mockResolvedValue(
      state({
        ac_action_slip_id: null,
        slip_no: null,
        version_no: null,
        lines: [],
        gs_entry: null,
        can_edit: false,
        complete_blockers: [
          'No Replacement Slip at Accounts: the goods slip waits for the store analysis or Management approval.',
        ],
      }),
    );
    render(<AccountsEntryPage gsId="gs-1" onBack={vi.fn()} onOpenGs={vi.fn()} />);
    expect(await screen.findByText('No Replacement Slip at Accounts')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Save/ })).not.toBeInTheDocument();
  });
});

describe('P11 Accounts queue: goods slips on hold (Q21)', () => {
  it('lists the hold read-only and opens the goods slip', async () => {
    vi.spyOn(acEntryApi, 'queue').mockResolvedValue([]);
    vi.spyOn(acEntryApi, 'hold').mockResolvedValue([
      {
        gs_id: 'gs-9',
        gs_no: 'GS/2026-27/00009',
        gs_status: 'NOT_ALLOWED_HOLD',
        party_name: 'Gupta Traders',
        since: '2026-11-23T08:00:00Z',
        total_qty: 4,
      },
    ]);
    const onOpenGs = vi.fn();
    const onOpen = vi.fn();
    render(<AccountsEntryQueuePage onOpen={onOpen} onOpenGs={onOpenGs} />);
    await screen.findByText('Nothing to enter');
    fireEvent.click(screen.getByRole('button', { name: 'On hold' }));
    fireEvent.click(await screen.findByRole('button', { name: /GS\/2026-27\/00009/ }));
    expect(screen.getByText(/all Not Allowed · no Accounts entry/)).toBeInTheDocument();
    expect(onOpenGs).toHaveBeenCalledWith('gs-9');
    expect(onOpen).not.toHaveBeenCalled();
  });
});
