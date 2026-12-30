/** DEC-112: the Admin's check of the E-Commerce gate entries; only the HTTP layer is mocked. */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const apiRequest = vi.fn<(path: string, options?: Record<string, unknown>) => Promise<unknown>>();
vi.mock('@/lib/api/client', () => ({
  apiRequest: (path: string, options?: Record<string, unknown>) => apiRequest(path, options),
  toApiError: (err: unknown) => ({
    message: err instanceof Error ? err.message : String(err),
    code: 'ERR',
    requestId: 'req-check',
    fieldErrors: {},
  }),
}));

import { EcommerceReturnsPage } from '@/features/ecommerce-returns/EcommerceReturnsPage';
import { EntryCheckPage } from '@/features/ecommerce-returns/EntryCheckPage';

const entry = (n: number, text: string, problem: boolean) => ({
  return_id: `r-${String(n)}`,
  return_no: `ECR/2026-27/0000${String(n)}`,
  entry_date: '2026-12-28',
  platform_label: 'Flipkart',
  order_id: `OD${String(n)}`,
  created_by_name: 'Gate',
  items: [{ item_id: `i-${String(n)}`, line_no: 1, product_text: 'Vaporiser', qty: 1 }],
  findings: [{ code: 'X', problem, text }],
});
const RESULT = {
  checked: 5,
  correct: 3,
  reports: [
    { platform_label: 'Amazon', last_day: null },
    { platform_label: 'Flipkart', last_day: '2026-12-13' },
  ],
  problems: [entry(1, 'Typing mistake? The report has OD9', true)],
  not_checked: [entry(2, 'Not in the reports yet', false)],
};

afterEach(() => {
  apiRequest.mockReset();
});

describe('Check gate entries (DEC-112)', () => {
  it('lists the wrong entries, opens one and checks again', async () => {
    apiRequest.mockResolvedValue(RESULT);
    const onOpen = vi.fn();
    render(<EntryCheckPage onOpen={onOpen} onBack={vi.fn()} />);
    expect(await screen.findByText('Typing mistake? The report has OD9')).toBeInTheDocument();
    expect(screen.getByText(/Amazon: no report uploaded · Flipkart: up to/)).toBeInTheDocument();
    expect(screen.getByText('Not checked yet (1)')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /ECR\/2026-27\/00001/ }));
    expect(onOpen).toHaveBeenCalledWith('r-1');
    fireEvent.click(screen.getByRole('button', { name: /Check again/ }));
    await waitFor(() => {
      expect(apiRequest).toHaveBeenCalledTimes(2);
    });
    expect(apiRequest).toHaveBeenLastCalledWith('/ecommerce-returns/entry-check', undefined);
  });

  it('says so when nothing is wrong, and shows an error with retry', async () => {
    apiRequest.mockResolvedValueOnce({ ...RESULT, problems: [], not_checked: [] });
    const { unmount } = render(<EntryCheckPage onOpen={vi.fn()} onBack={vi.fn()} />);
    expect(await screen.findByText('No wrong entry found')).toBeInTheDocument();
    unmount();
    apiRequest.mockRejectedValueOnce(new Error('down'));
    render(<EntryCheckPage onOpen={vi.fn()} onBack={vi.fn()} />);
    expect(await screen.findByText('The gate entries were not checked')).toBeInTheDocument();
  });

  it('shows the button only to the Admin', async () => {
    apiRequest.mockResolvedValue({ status_options: [], rows: [] });
    const onCheck = vi.fn();
    const { rerender } = render(<EcommerceReturnsPage onOpen={vi.fn()} />);
    expect(await screen.findByText('No e-commerce return yet')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Check gate entries/ })).toBeNull();
    rerender(<EcommerceReturnsPage onOpen={vi.fn()} onCheck={onCheck} />);
    fireEvent.click(screen.getByRole('button', { name: /Check gate entries/ }));
    expect(onCheck).toHaveBeenCalled();
  });
});
