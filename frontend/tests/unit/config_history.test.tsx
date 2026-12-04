import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ConfigHistoryViewer } from '@/features/config/history/ConfigHistoryViewer';
import { ApiError, apiRequest } from '@/lib/api/client';

// Config History must load through the shared client (API base + Bearer token) and show an error
// state; it used to fetch a relative URL without a token and silently showed nothing.
vi.mock('@/lib/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api/client')>()),
  apiRequest: vi.fn(),
}));

const PAGE = {
  items: [
    {
      id: 7,
      entity_type: 'option_item',
      entity_id: 'DMT_BROKEN_BODY',
      action: 'UPDATE',
      before: { label: 'Broken' },
      after: { label: 'Broken body' },
      reason: 'Relabel',
      actor_email: 'admin@rms.local',
      actor_name: 'RMS Super Admin',
      changed_at: '2026-12-04T10:00:00Z',
    },
  ],
  total: 1,
  page: 1,
  page_size: 50,
};

describe('ConfigHistoryViewer', () => {
  beforeEach(() => {
    vi.mocked(apiRequest).mockReset();
  });

  it('loads /config/history through apiRequest and lists the changes', async () => {
    vi.mocked(apiRequest).mockResolvedValue(PAGE);
    render(<ConfigHistoryViewer />);

    expect(await screen.findByText('Relabel')).toBeInTheDocument();
    expect(screen.getByText('RMS Super Admin')).toBeInTheDocument();
    expect(apiRequest).toHaveBeenCalledWith('/config/history', {
      query: { page: 1, page_size: 50, entity_type: undefined },
    });
  });

  it('shows the error with its request id and retries', async () => {
    vi.mocked(apiRequest)
      .mockRejectedValueOnce(new ApiError(403, 'FORBIDDEN', 'Not allowed', null, 'req-42'))
      .mockResolvedValueOnce(PAGE);
    render(<ConfigHistoryViewer />);

    expect(await screen.findByText('Could not load the change log')).toBeInTheDocument();
    expect(screen.getByText(/req-42/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Retry/ }));
    await waitFor(() => {
      expect(screen.getByText('Relabel')).toBeInTheDocument();
    });
  });
});
