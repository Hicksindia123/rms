import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SystemSettingsManager } from '@/features/config/settings/SystemSettingsManager';
import { apiRequest } from '@/lib/api/client';

vi.mock('@/lib/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api/client')>()),
  apiRequest: vi.fn(),
}));

const SETTINGS = [
  {
    id: '1',
    key: 'skip_technician_for_sellable',
    value: true,
    category: 'provisional',
    description: 'Allow visually OK packed items to bypass technician servicing.',
    source_ref: 'DEC-14',
  },
  {
    id: '2',
    key: 'company_name',
    value: 'Acme Test Industries',
    category: 'branding',
    description: null,
    source_ref: 'P1-05',
  },
  {
    id: '3',
    key: 'company_address',
    value: '',
    category: 'branding',
    description: null,
    source_ref: 'DEC-80',
  },
  {
    id: '4',
    key: 'company_gstin',
    value: '',
    category: 'branding',
    description: null,
    source_ref: 'DEC-80',
  },
  {
    id: '5',
    key: 'invoice_finder.auto_refresh',
    value: { enabled: true, interval_minutes: 60 },
    category: 'accounts',
    description: null,
    source_ref: 'DEC-104',
  },
];

describe('SystemSettingsManager (DEC-79 archetype G, DEC-80)', () => {
  beforeEach(() => {
    vi.mocked(apiRequest).mockReset();
    vi.mocked(apiRequest).mockImplementation((path: string) =>
      Promise.resolve(
        path === '/config/settings'
          ? SETTINGS
          : path.endsWith('contrast-check')
            ? { contrast_ratio: 7.1, normal_text_aa: true }
            : {},
      ),
    );
  });

  it('toggles a provisional rule through PUT /config/settings/{key}', async () => {
    render(<SystemSettingsManager />);
    const toggle = await screen.findByRole('button', {
      name: 'skip_technician_for_sellable: enabled',
    });
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(toggle);
    await waitFor(() => {
      expect(apiRequest).toHaveBeenCalledWith('/config/settings/skip_technician_for_sellable', {
        method: 'PUT',
        body: { value: false, reason: 'Admin updated setting skip_technician_for_sellable' },
      });
    });
  });

  it('changes the refresh interval of the GP Sheet within its limits (DEC-104)', async () => {
    render(<SystemSettingsManager />);
    fireEvent.click(await screen.findByRole('tab', { name: /General/ }));
    const minutes = await screen.findByLabelText('Every (minutes)');
    const save = screen.getByRole('button', { name: 'Save refresh interval' });
    expect(minutes).toHaveValue(60);
    for (const wrong of ['4', '1441', '7.5', '']) {
      fireEvent.change(minutes, { target: { value: wrong } });
      expect(save).toBeDisabled();
    }
    fireEvent.change(minutes, { target: { value: '30' } });
    fireEvent.click(save);
    await waitFor(() => {
      expect(apiRequest).toHaveBeenCalledWith('/config/settings/invoice_finder.auto_refresh', {
        method: 'PUT',
        body: {
          value: { enabled: true, interval_minutes: 30 },
          reason: 'Admin updated setting invoice_finder.auto_refresh',
        },
      });
    });
  });

  it('edits the company GSTIN printed on documents (DEC-80)', async () => {
    render(<SystemSettingsManager />);
    fireEvent.click(await screen.findByRole('tab', { name: /Branding & Shell/ }));
    const gstin = await screen.findByLabelText('Company GSTIN');
    const save = screen.getByRole('button', { name: 'Save Company GSTIN' });
    expect(save).toBeDisabled(); // nothing changed yet
    fireEvent.change(gstin, { target: { value: '09testx0000t1z1' } });
    expect(gstin).toHaveValue('09TESTX0000T1Z1');
    fireEvent.click(save);
    await waitFor(() => {
      expect(apiRequest).toHaveBeenCalledWith('/config/settings/company_gstin', {
        method: 'PUT',
        body: { value: '09TESTX0000T1Z1', reason: 'Admin updated setting company_gstin' },
      });
    });
    expect(await screen.findByRole('status')).toHaveTextContent(
      "Setting 'company_gstin' updated successfully.",
    );
  });
});
