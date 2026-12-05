import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CommandPalette } from '@/features/search/CommandPalette';
import { ApiError } from '@/lib/api/client';
import { GsActivityTab } from '@/features/goods-slips/GsActivityTab';
import { AuditExplorerPage } from '@/features/admin/audit/AuditExplorerPage';
import { searchApi } from '@/features/search/api';
import { auditApi } from '@/features/audit/api';

vi.mock('@/features/search/api', () => ({
  searchApi: {
    search: vi.fn(),
    globalSearch: vi.fn(),
  },
}));

vi.mock('@/features/audit/api', () => ({
  auditApi: {
    fetchAuditLog: vi.fn(),
    fetchAuditTables: vi.fn(),
    fetchGsActivity: vi.fn(),
    fetchUserActivity: vi.fn(),
    getAuditExportUrl: vi.fn(),
  },
}));

// DEC-79 Phase 3: the command palette replaces GlobalSearchBar (same search behaviour).
describe('CommandPalette (P4-04 global search, DEC-79)', () => {
  const onNavigate = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  const entries = [{ id: 'GATE_ENTRY', label: 'Gate Entry', group: 'My Journey', path: '/gs/new' }];
  const renderPalette = (onScanQr?: () => void) =>
    render(
      <CommandPalette
        isOpen
        onClose={vi.fn()}
        onNavigate={onNavigate}
        entries={entries}
        {...(onScanQr ? { onScanQr } : {})}
      />,
    );

  it('renders the search combobox and jumps to a menu entry', () => {
    renderPalette();
    expect(screen.getByRole('dialog', { name: 'Search and jump' })).toBeInTheDocument();
    const input = screen.getByPlaceholderText(/search/i);
    expect(input).toHaveAttribute('role', 'combobox');
    fireEvent.change(input, { target: { value: 'gate' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onNavigate).toHaveBeenCalledWith('/gs/new');
  });

  it('offers the QR scanner when available', () => {
    const onScan = vi.fn();
    renderPalette(onScan);
    fireEvent.click(screen.getByRole('option', { name: /Scan QR or barcode/ }));
    expect(onScan).toHaveBeenCalled();
  });

  it('shows a search failure with its request id (not swallowed)', async () => {
    vi.mocked(searchApi.search).mockRejectedValue(
      new ApiError(500, 'INTERNAL', 'Search is down', null, 'req-9'),
    );
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    renderPalette();
    fireEvent.change(screen.getByPlaceholderText(/search/i), { target: { value: 'GS/2026' } });
    expect(await screen.findByRole('alert')).toHaveTextContent('Search is down · Request ID req-9');
  });

  it('searches and shows grouped dropdown results on input', async () => {
    vi.mocked(searchApi.search).mockResolvedValue({
      query: 'GS/2026',
      total: 1,
      is_qr_match: false,
      direct_route: null,
      groups: [
        {
          type: 'GOODS_SLIP',
          label: 'Goods Slips',
          count: 1,
          items: [
            {
              id: 'gs-1',
              type: 'GOODS_SLIP',
              title: 'GS/2026/00001',
              subtitle: 'ABC Electronics · DKT-100',
              badge: 'OPEN',
              route: '/gs/gs-1',
              details: {},
            },
          ],
        },
      ],
      took_ms: 12,
    });

    renderPalette();
    const input = screen.getByPlaceholderText(/search/i);
    fireEvent.change(input, { target: { value: 'GS/2026' } });

    await waitFor(() => {
      expect(screen.getByText('GS/2026/00001')).toBeInTheDocument();
      expect(screen.getByText(/ABC Electronics/)).toBeInTheDocument();
    });

    // Clicking item navigates
    fireEvent.click(screen.getByText('GS/2026/00001'));
    expect(onNavigate).toHaveBeenCalledWith('/gs/gs-1');
  });
});

describe('GsActivityTab (P4-04)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders merged activity timeline and toggles diff viewer', async () => {
    vi.mocked(auditApi.fetchGsActivity).mockResolvedValue({
      gs_id: 'gs-1',
      total: 2,
      items: [
        {
          id: 'act-1',
          category: 'STATUS',
          title: 'Status changed: GATE_INWARD → UNBOXING_PENDING',
          description: 'Inward verification completed',
          actor_id: 'user-1',
          actor_name: 'Anuj Kumar',
          at: '2026-11-06T10:00:00Z',
          step_code: 'STEP_1_INWARD',
          source_table: 'goods_slips',
          entity_id: 'gs-1',
          action: 'UPDATE',
          diffs: [
            {
              field: 'status',
              field_label: 'Status',
              old_value: 'GATE_INWARD',
              new_value: 'UNBOXING_PENDING',
            },
          ],
          metadata: {},
        },
      ],
    });

    render(<GsActivityTab gsId="gs-1" />);

    await waitFor(() => {
      expect(screen.getByText(/Status changed: GATE_INWARD/)).toBeInTheDocument();
      expect(screen.getByText('Anuj Kumar')).toBeInTheDocument();
    });

    // Expand field diffs
    const diffButton = screen.getByText(/View 1 changed field/);
    expect(diffButton).toBeInTheDocument();
    fireEvent.click(diffButton);

    expect(screen.getByText('GATE_INWARD')).toBeInTheDocument();
    expect(screen.getByText('UNBOXING_PENDING')).toBeInTheDocument();
  });
});

describe('AuditExplorerPage (P4-04)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auditApi.fetchAuditTables).mockResolvedValue([
      'goods_slips',
      'parties',
      'credit_notes',
    ]);
    vi.mocked(auditApi.getAuditExportUrl).mockReturnValue(
      '/api/v1/audit/export?table_name=goods_slips',
    );
    vi.mocked(auditApi.fetchAuditLog).mockResolvedValue({
      total: 1,
      limit: 25,
      offset: 0,
      items: [
        // Shape of GET /audit (backend audit/schemas.py AuditLogRow).
        {
          id: 1,
          table_name: 'goods_slips',
          row_id: 'gs-1',
          action: 'UPDATE',
          actor_id: 'u-1',
          actor_name: 'Super Admin',
          actor_email: 'admin@rms.local',
          at: '2026-11-06T11:00:00Z',
          request_id: 'req-12345',
          db_user: 'rms_api',
          changed_fields: ['status'],
          old_values: { status: 'OPEN', gs_no: 'GS/1' },
          new_values: { status: 'CLOSED', gs_no: 'GS/1' },
          reason: null,
        },
      ],
    });
  });

  it('renders table filters and audit log entries', async () => {
    render(<AuditExplorerPage />);

    await waitFor(() => {
      expect(screen.getAllByText('goods_slips').length).toBeGreaterThanOrEqual(1);
      expect(screen.getAllByText('UPDATE').length).toBeGreaterThanOrEqual(1);
      expect(screen.getByText('Super Admin')).toBeInTheDocument();
    });

    // Click view modal
    fireEvent.click(screen.getByRole('button', { name: /view/i }));
    expect(screen.getByText('Audit Entry: goods_slips (UPDATE)')).toBeInTheDocument();
    expect(screen.getByText('req-12345')).toBeInTheDocument();
    // Field diffs come from changed_fields + the old / new row images.
    expect(screen.getByText('Field Diffs')).toBeInTheDocument();
    expect(screen.getByText('OPEN')).toBeInTheDocument();
    expect(screen.getByText('CLOSED')).toBeInTheDocument();
  });

  it('renders rows without changed_fields (e.g. PRINT) instead of crashing', async () => {
    vi.mocked(auditApi.fetchAuditLog).mockResolvedValue({
      total: 1,
      limit: 25,
      offset: 0,
      items: [
        {
          id: 9006,
          table_name: 'goods_slips',
          row_id: 'gs-2',
          action: 'PRINT',
          actor_id: 'u-1',
          actor_name: 'Super Admin',
          actor_email: 'admin@rms.local',
          at: '2026-12-04T08:40:12Z',
          request_id: null,
          db_user: 'rms_api',
          changed_fields: null,
          old_values: null,
          new_values: { template: 'REPLACEMENT_SLIP', revision_no: 1 },
          reason: null,
        },
      ],
    });
    render(<AuditExplorerPage />);

    await waitFor(() => {
      expect(screen.getAllByText('PRINT').length).toBeGreaterThanOrEqual(1);
    });
    fireEvent.click(screen.getByRole('button', { name: /view/i }));
    expect(screen.getByText('Audit Entry: goods_slips (PRINT)')).toBeInTheDocument();
    expect(screen.queryByText('Field Diffs')).not.toBeInTheDocument();
  });
});
