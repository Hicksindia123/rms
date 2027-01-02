import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { apiRequest } = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('@/lib/api/client', async (load) => ({
  ...(await load<typeof import('@/lib/api/client')>()),
  apiRequest,
}));

import { EcommerceReturnDetailPage } from '@/features/ecommerce-returns/EcommerceReturnDetailPage';

const item = (n: number, name: string) => ({
  id: `i-${String(n)}`,
  line_no: n,
  product_type_code: 'COMPANY_PRODUCT',
  product_type_label: 'Our product',
  product_id: `p-${String(n)}`,
  product_code: `ITM-${String(n)}`,
  product_name: name,
  different_product_desc: null,
  product_text: name,
  qty: 1,
  another_packet: false,
  qualities: [{ quality_code: 'GOOD', quality_label: 'Good', qty: 1, found_desc: null, found: [] }],
  resolution_code: null,
  resolution_label: null,
  resolution_qty: null,
});
const ret = {
  id: 'r-1',
  return_no: 'ECR/1',
  entry_date: '2026-12-28',
  platform_code: 'FLIPKART',
  platform_label: 'Flipkart',
  order_id: '406-1',
  items: [item(1, 'Thermometer'), item(2, 'Stethoscope')],
  handover: null,
  qty: 2,
  qc_routing_code: 'ISSUE_TO_CHECKING',
  qc_routing_label: 'Checking',
  status: 'IN_CHECKING',
  status_label: 'Portal Check Pending',
  created_at: '2026-12-28T10:00:00Z',
  media: [],
  events: [],
};
const cfg = {
  platforms: [
    { code: 'FLIPKART', label: 'Flipkart' },
    { code: 'AMAZON', label: 'Amazon' },
  ],
  product_types: [{ code: 'COMPANY_PRODUCT', label: 'Our product' }],
  item_qualities: [
    { code: 'GOOD', label: 'Good' },
    { code: 'DAMAGED', label: 'Damaged' },
    { code: 'OTHER_BRAND', label: 'Other Brand' },
    { code: 'WRONG_PRODUCT', label: 'Wrong / Different Product' },
  ],
  quality_choices: {
    ours: [
      { code: 'GOOD', label: 'Good' },
      { code: 'DAMAGED', label: 'Damage' },
      { code: 'WRONG_PRODUCT', label: 'Wrong Product' },
    ],
    different: [
      { code: 'OTHER_BRAND', label: 'Other Brand' },
      { code: 'WRONG_PRODUCT', label: 'Different Product' },
    ],
  },
  business_today: '2026-12-30',
  max_items: 50,
};
const corrected = {
  ...ret,
  platform_code: 'AMAZON',
  platform_label: 'Amazon',
  items: [ret.items[0]],
  qty: 1,
  events: [
    {
      event_code: 'ENTRY_CORRECTED',
      created_at: '2026-12-30T10:00:00Z',
      actor_name: 'Admin',
      details: {
        reason: 'Amazon order',
        changes: [{ field: 'Platform', from: 'Flipkart', to: 'Amazon' }],
        answer_removed: false,
      },
    },
  ],
};

const show = (canCorrect: boolean) =>
  render(
    <EcommerceReturnDetailPage
      returnId="r-1"
      canCreate={false}
      canVoid={false}
      canCorrect={canCorrect}
      onBack={vi.fn()}
    />,
  );

afterEach(() => {
  apiRequest.mockReset();
});

describe('Correct a gate entry (DEC-116)', () => {
  it('is offered only to the Admin and only without a credit note', async () => {
    apiRequest.mockResolvedValue(ret);
    const { unmount } = show(false);
    await screen.findByText('Thermometer');
    expect(screen.queryByRole('button', { name: 'Correct entry' })).toBeNull();
    unmount();
    apiRequest.mockResolvedValue({
      ...ret,
      settlement: { refund_qty: 1, credit_note: { cn_no: 'CN-1', cn_date: '2026-12-30' } },
    });
    const cn = show(true);
    await screen.findByText('Thermometer');
    expect(screen.queryByRole('button', { name: 'Correct entry' })).toBeNull();
    cn.unmount();
  });

  it('leaves only platform and Order ID open once the goods are on carton slips', async () => {
    const issued = {
      ...ret,
      handover: { status: 'HANDOVER', status_label: 'Slips made', handover_no: 'H1' },
    };
    apiRequest.mockImplementation((path: string) =>
      Promise.resolve(path.endsWith('form-config') ? cfg : issued),
    );
    show(true);
    fireEvent.click(await screen.findByRole('button', { name: 'Correct entry' }));
    const enabled = async (label: string) =>
      !(await screen.findAllByLabelText<HTMLInputElement>(new RegExp(`^${label}`)))[0]?.disabled;
    expect(await enabled('Platform')).toBe(true);
    expect(await enabled('Order ID')).toBe(true);
    expect(await enabled('Date')).toBe(false);
    expect(await enabled('Qty')).toBe(false);
    expect(screen.queryByRole('button', { name: /Remove Product|Add another/ })).toBeNull();
  });

  it('sends the whole entry with the reason and shows the change in the history', async () => {
    apiRequest.mockImplementation((path: string) =>
      Promise.resolve(
        path.endsWith('/correct') ? corrected : path.endsWith('form-config') ? cfg : ret,
      ),
    );
    show(true);
    fireEvent.click(await screen.findByRole('button', { name: 'Correct entry' }));
    fireEvent.change(await screen.findByLabelText('Platform'), { target: { value: 'AMAZON' } });
    fireEvent.click(screen.getByRole('button', { name: 'Remove Product 2' }));
    const save = screen.getByRole('button', { name: 'Save correction' });
    fireEvent.click(save);
    expect(await screen.findByText('Give a reason (3+ characters)')).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: 'Amazon order' } });
    fireEvent.click(save);
    expect((await screen.findByTestId('correction')).textContent).toContain('Flipkart → Amazon');
    await waitFor(() => {
      const call = apiRequest.mock.calls.find(([p]) => String(p).endsWith('/correct'));
      expect((call?.[1] as { body: unknown }).body).toEqual({
        entry_date: '2026-12-28',
        platform_code: 'AMAZON',
        order_id: '406-1',
        items: [
          {
            product_type_code: 'COMPANY_PRODUCT',
            product_id: 'p-1',
            different_product_desc: null,
            qty: 1,
            another_packet: false,
            qualities: [{ quality_code: 'GOOD', qty: 1, found: [] }],
          },
        ],
        reason: 'Amazon order',
      });
    });
  });
});
