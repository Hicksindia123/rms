import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { apiRequest } = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('@/lib/api/client', async (load) => ({
  ...(await load<typeof import('@/lib/api/client')>()),
  apiRequest,
}));

import { CnListPage } from '@/features/cn-reconciliation/CnListPage';
import { numbersFrom } from '@/features/cn-reconciliation/format';

const row = (n: number, total: string | null) => ({
  return_id: `r-${String(n)}`,
  return_no: `ECR/${String(n)}`,
  platform_label: 'Flipkart',
  order_id: `OD${String(n)}`,
  products: 'Thermometer x 1',
  answers: ['General Return'],
  payment_type: 'POSTPAID',
  marketplace_docs: [],
  total,
  warnings: [],
  blockers: total ? [] : ['the order is not in the imported reports'],
});
const list = {
  business_today: '2026-12-30',
  dates: [{ entry_date: '2026-12-28', orders: 3 }],
  entry_date: '2026-12-28',
  rows: [row(1, '197.00'), row(2, '1096.10'), row(3, null)],
};

afterEach(() => {
  apiRequest.mockReset();
});

describe('Credit Notes of a date (DEC-115)', () => {
  it('counts the last digits of a number up', () => {
    expect(numbersFrom('CN/26-27/099', 3)).toEqual([
      'CN/26-27/099',
      'CN/26-27/100',
      'CN/26-27/101',
    ]);
    expect(numbersFrom('CN-A', 2)).toBeNull();
  });

  it('numbers the ready orders and issues them together', async () => {
    apiRequest.mockImplementation((_path: string, o?: { method?: string }) =>
      Promise.resolve(o?.method === 'POST' ? { ...list, rows: [row(3, null)] } : list),
    );
    render(<CnListPage onBack={vi.fn()} onOpen={vi.fn()} />);
    expect(await screen.findByText(/Not ready \(1\)/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('First CN Number'), { target: { value: 'CN-09' } });
    fireEvent.click(screen.getByRole('button', { name: 'Number all 2 orders' }));
    const second = screen.getByLabelText<HTMLInputElement>('CN Number for ECR/2');
    expect(second.value).toBe('CN-10');
    fireEvent.change(second, { target: { value: 'cn-09' } });
    expect(screen.getByRole('alert').textContent).toContain('used twice');
    fireEvent.change(second, { target: { value: 'CN-10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Issue 2 credit note(s)' }));
    fireEvent.click(screen.getByRole('button', { name: /^Issue for ₹ 1,293\.10/ }));
    await waitFor(() => {
      expect(apiRequest).toHaveBeenCalledWith(
        '/ecommerce-settlement/cn-list',
        expect.objectContaining({
          body: {
            entry_date: '2026-12-28',
            cn_date: '2026-12-30',
            lines: [
              { return_id: 'r-1', cn_no: 'CN-09', expected_total: '197.00' },
              { return_id: 'r-2', cn_no: 'CN-10', expected_total: '1096.10' },
            ],
          },
        }),
      );
    });
    expect(await screen.findByText(/2 credit note\(s\) issued/)).toBeTruthy();
  });
});
