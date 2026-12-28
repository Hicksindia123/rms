/**
 * DEC-101: Technician work sheet on "Department Work" (Inspection -> Repair -> Cleaning &
 * Packaging, each stage saved on its own) and the store routing grid routing Visually Ok Digital
 * Thermometers to the Technician by default. Backend-shaped payloads; only the HTTP layer is
 * mocked.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ApiRequestOptions } from '@/lib/api/client';
import type { DepartmentWorkItem, WorkSheet } from '@/features/department-routing/types';

const apiRequestFn = vi.fn<(path: string, options?: ApiRequestOptions) => Promise<unknown>>();

vi.mock('@/lib/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/client')>();
  return {
    ...actual,
    apiRequest: (path: string, options?: ApiRequestOptions) => apiRequestFn(path, options),
  };
});

const { DepartmentWorkPage } = await import('@/features/department-work/DepartmentWorkPage');
const { StoreRoutingGsPage } = await import('@/features/department-routing/StoreRoutingGsPage');

const CONFIG = {
  results: [
    { code: 'OK', label: 'OK', is_ok: true, repair_steps: [] },
    {
      code: 'NOT_WORKING',
      label: 'Not Working',
      is_ok: false,
      repair_steps: [
        { code: 'BATTERY_CLEANING', label: 'Battery Clean' },
        { code: 'BATTERY_CHANGE', label: 'Battery Replace' },
        { code: 'SENSOR_WIRE', label: 'Sensor Wire Check' },
        { code: 'TIP', label: 'Tip Check' },
      ],
    },
    {
      code: 'ON_WITH_ERROR',
      label: 'On with Error',
      is_ok: false,
      repair_steps: [{ code: 'SENSOR_WIRE', label: 'Sensor Wire Check' }],
    },
    {
      code: 'LOW_BATTERY',
      label: 'Low Battery',
      is_ok: false,
      repair_steps: [
        { code: 'BATTERY_CLEANING', label: 'Battery Clean' },
        { code: 'BATTERY_CHANGE', label: 'Battery Replace' },
      ],
    },
  ],
  cleaning_methods: [
    { code: 'WATER_SOAP', label: 'Water / Soap' },
    { code: 'CHEMICAL', label: 'Chemical' },
  ],
};

const LINE = {
  routing_id: 'rtg-1',
  gs_item_id: 'it-1',
  item_name: 'DMT-101 DIGITAL THERMOMETER',
  qty_received: 0,
  sub_reason_code: 'INSPECTION',
  sub_reason_label: 'Inspection',
  condition_options: [],
  outcome_head_ids: [],
};
const ACKED = {
  routing: {
    id: 'rtg-1',
    routing_no: 'DIN/2026/00101',
    gs_id: 'gs-1',
    gs_no: 'GS/2026-27/00012',
    department_field_id: 'dept-rep',
    department_code: 'REPAIR',
    department_label: 'Technician',
    status: 'DISPATCHED',
    dispatched_at: '2026-12-28T09:00:00Z',
    lines: [
      {
        ...LINE,
        id: 'rl-ok',
        line_no: 1,
        source_bucket_label: 'Visually Ok (no packing)',
        qty_sent: 4,
        qty_pending: 4,
      },
    ],
  },
  gs_no: 'GS/2026-27/00012',
  party_name: 'Shree Medicals',
  store_name: 'Intermediate Store User 2',
  handshake_role_code: 'TECHNICIAN',
  dept_acknowledged_at: '2026-12-28T10:00:00Z',
  dept_acknowledged_by_name: 'Raj',
  open_report: null,
  can_acknowledge: false,
  can_report: false,
  count_required: true,
  check_sheet_line_ids: ['rl-ok'],
  check_sheets: [],
  work_sheets: [],
  can_fill_check_sheet: true,
} as unknown as DepartmentWorkItem;

const SHEET_BASE: WorkSheet = {
  id: 'ws-1',
  routing_line_id: 'rl-ok',
  qty: 4,
  stage: 'INSPECTED',
  ok_qty: 1,
  fault_qty: 3,
  repaired_qty: null,
  non_repairable_qty: null,
  working_qty: null,
  packed_qty: null,
  remarks: null,
  inspected_at: '2026-12-28T11:00:00Z',
  inspected_by_name: 'Raj',
  repair_done_at: null,
  repair_done_by_name: null,
  packed_at: null,
  packed_by_name: null,
  results: [
    { code: 'OK', label: 'OK', qty: 1 },
    { code: 'NOT_WORKING', label: 'Not Working', qty: 2 },
    { code: 'LOW_BATTERY', label: 'Low Battery', qty: 1 },
  ],
  repairs: [],
  cleaning: [],
};
const REPAIRED: WorkSheet = {
  ...SHEET_BASE,
  stage: 'REPAIRED',
  repaired_qty: 2,
  non_repairable_qty: 1,
  working_qty: 3,
  repair_done_at: '2026-12-28T12:00:00Z',
  repair_done_by_name: 'Raj',
  repairs: [
    { result_code: 'NOT_WORKING', step_code: 'TIP', step_label: 'Tip Check', qty: 1 },
    {
      result_code: 'LOW_BATTERY',
      step_code: 'BATTERY_CHANGE',
      step_label: 'Battery Replace',
      qty: 1,
    },
  ],
};
const PACKED: WorkSheet = {
  ...REPAIRED,
  stage: 'PACKED',
  packed_qty: 3,
  packed_at: '2026-12-28T13:00:00Z',
  packed_by_name: 'Raj',
  cleaning: [
    { code: 'CHEMICAL', label: 'Chemical', qty: 1 },
    { code: 'WATER_SOAP', label: 'Water / Soap', qty: 2 },
  ],
};
const withSheet = (ws: WorkSheet, extra: Record<string, unknown> = {}) =>
  ({ ...ACKED, work_sheets: [ws], ...extra }) as unknown as DepartmentWorkItem;

const setQty = (label: string, value: number) => {
  fireEvent.change(screen.getByRole('spinbutton', { name: label }), {
    target: { value: String(value) },
  });
};
const posts = () => apiRequestFn.mock.calls.filter(([, o]) => o?.method === 'POST');

describe('DEC-101 Technician work sheet', () => {
  beforeEach(() => {
    apiRequestFn.mockReset();
  });

  it('inspection, repair, cleaning & packaging: each stage counted and saved', async () => {
    apiRequestFn.mockImplementation((path, options) => {
      if (path.endsWith('/work-sheet-config')) return Promise.resolve(CONFIG);
      if (path.endsWith('/work-sheet/inspection')) return Promise.resolve(withSheet(SHEET_BASE));
      if (path.endsWith('/work-sheet/repair')) return Promise.resolve(withSheet(REPAIRED));
      if (path.endsWith('/work-sheet/packing'))
        return Promise.resolve(withSheet(PACKED, { can_report: true }));
      if (options?.method === 'POST') return Promise.reject(new Error(`unexpected ${path}`));
      return Promise.resolve([ACKED]);
    });
    render(<DepartmentWorkPage />);
    const card = await screen.findByTestId('department-work-item');
    expect(card).toHaveTextContent('Work sheet: inspection to do');
    fireEvent.click(within(card).getByRole('button', { name: 'Start inspection' }));
    await screen.findByTestId('work-sheet-inspection');

    // 1. Inspection: 4 pieces, one result each.
    const saveInsp = screen.getByRole('button', { name: 'Save inspection' });
    expect(saveInsp).toBeDisabled();
    setQty('OK', 1);
    setQty('Not Working', 2);
    expect(saveInsp).toBeDisabled();
    setQty('Low Battery', 1);
    expect(screen.getByTestId('work-sheet-total')).toHaveTextContent('4 of 4 pc(s) tested · 1 OK');
    fireEvent.click(saveInsp);
    await screen.findByTestId('work-sheet-repair');
    expect(posts()[0]?.[0]).toBe(
      '/department-routing/work/rtg-1/lines/rl-ok/work-sheet/inspection',
    );
    expect(posts()[0]?.[1]?.body).toEqual({
      results: [
        { code: 'OK', qty: 1 },
        { code: 'NOT_WORKING', qty: 2 },
        { code: 'LOW_BATTERY', qty: 1 },
      ],
      remarks: null,
    });
    expect(posts()[0]?.[1]?.idempotencyKey).toBeTruthy();

    // 2. Repair: only the faulty results found, each with its own steps.
    const repair = screen.getByTestId('work-sheet-repair');
    expect(within(repair).queryByText('On with Error')).toBeNull();
    const notWorking = within(repair).getByRole('region', { name: 'Not Working repair' });
    expect(within(notWorking).getAllByRole('spinbutton')).toHaveLength(4);
    const low = within(repair).getByRole('region', { name: 'Low Battery repair' });
    expect(within(low).getAllByRole('spinbutton')).toHaveLength(2);
    expect(screen.getByTestId('non-repairable-NOT_WORKING')).toHaveTextContent('Non-Repairable: 2');
    setQty('Not Working: Tip Check – made working', 1);
    setQty('Low Battery: Battery Replace – made working', 1);
    expect(screen.getByTestId('non-repairable-NOT_WORKING')).toHaveTextContent('Non-Repairable: 1');
    expect(screen.getByTestId('non-repairable-LOW_BATTERY')).toHaveTextContent('Non-Repairable: 0');
    expect(screen.getByTestId('work-sheet-total')).toHaveTextContent(
      'Working: 3 · Non-Repairable: 1',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save repairs' }));
    await screen.findByTestId('work-sheet-packing');
    expect(posts()[1]?.[1]?.body).toEqual({
      repairs: [
        { result_code: 'NOT_WORKING', step_code: 'TIP', qty: 1 },
        { result_code: 'LOW_BATTERY', step_code: 'BATTERY_CHANGE', qty: 1 },
      ],
    });

    // 3. Cleaning & Packaging: every working piece.
    const finish = screen.getByRole('button', { name: 'Save & finish' });
    setQty('Cleaned with Water / Soap', 2);
    expect(finish).toBeDisabled();
    setQty('Cleaned with Chemical', 1);
    expect(finish).toBeDisabled();
    setQty('Pieces packed', 3);
    expect(finish).toBeEnabled();
    fireEvent.click(finish);
    await screen.findByTestId('work-sheet-result');
    expect(posts()[2]?.[1]?.body).toEqual({
      cleaning: [
        { code: 'WATER_SOAP', qty: 2 },
        { code: 'CHEMICAL', qty: 1 },
      ],
      packed_qty: 3,
    });
    expect(screen.getByTestId('work-sheet-ready')).toHaveTextContent(
      'Ready to go (packed): 3 of 4',
    );
    expect(screen.getByTestId('work-sheet-non-repairable')).toHaveTextContent('Non-Repairable: 1');
    expect(screen.getByTestId('department-work-done')).toHaveTextContent('Work sheet of #1');
  });

  it('opens at the stage to do and shows the stage on the note', async () => {
    apiRequestFn.mockImplementation((path) =>
      Promise.resolve(path.endsWith('/work-sheet-config') ? CONFIG : [withSheet(REPAIRED)]),
    );
    render(<DepartmentWorkPage />);
    const card = await screen.findByTestId('department-work-item');
    expect(within(card).getByTestId('work-sheet-stage')).toHaveTextContent(
      'Repaired · cleaning & packaging next',
    );
    fireEvent.click(within(card).getByRole('button', { name: 'Continue work sheet' }));
    await screen.findByTestId('work-sheet-packing');
    expect(screen.getByText('Clean the 3 working pc(s), then pack them.')).toBeInTheDocument();
    // Back to the saved repairs: they are shown, Next returns to packing.
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(
      screen.getByRole('spinbutton', { name: 'Not Working: Tip Check – made working' }),
    ).toHaveValue(1);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByTestId('work-sheet-packing');
  });

  it('reports a finished work sheet straight from it', async () => {
    const done = withSheet(PACKED, { can_report: true });
    apiRequestFn.mockImplementation((_path, options) =>
      Promise.resolve(options?.method === 'POST' ? done : [done]),
    );
    render(<DepartmentWorkPage />);
    const card = await screen.findByTestId('department-work-item');
    expect(within(card).getByTestId('work-sheet-done')).toHaveTextContent(
      'Work sheet done: 3 packed · 1 non-repairable',
    );
    fireEvent.click(within(card).getByRole('button', { name: 'Report completion' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('#1 3 packed, 1 non-repairable');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send report' }));
    await waitFor(() => {
      expect(screen.getByTestId('department-work-done')).toHaveTextContent('from the work sheet');
    });
    expect(posts()[0]?.[0]).toBe('/department-routing/work/rtg-1/report');
    expect(posts()[0]?.[1]?.body).toEqual({ lines: [] });
  });
});

const DT = { id: 's-dt', code: 'DT', name: 'Intermediate Store User 2' };
const TECH = {
  field_id: 'd-tech',
  code: 'REPAIR',
  label: 'Technician',
  is_no_work: false,
  sub_reasons: [
    { code: 'REPAIR', label: 'Repair', books_mercury_ledger: false },
    { code: 'INSPECTION', label: 'Inspection', books_mercury_ledger: false },
  ],
};
const VIEW = {
  gs_id: 'gs-1',
  gs_no: 'GS/2026-27/00012',
  status: 'STORE_ACKNOWLEDGED',
  party_name: 'Shree Medicals',
  station_name: 'Agra',
  stores: [
    {
      store_id: DT.id,
      store_code: DT.code,
      store_name: DT.name,
      total_qty: 6,
      unrouted_qty: 6,
      at_dept_qty: 0,
      no_work_qty: 0,
      status: 'ROUTING_PENDING',
      is_mine: true,
    },
  ],
  items: [
    {
      item_id: 'i-1',
      line_no: 1,
      item_name: 'DMT-101 DIGITAL THERMOMETER',
      sku_code: 'ITM-00180',
      store: DT,
      is_mine: true,
      acknowledged: true,
      received_qty: 6,
      routable_qty: 6,
      at_departments_qty: 0,
      conditions: [
        {
          field_id: 'c-vok',
          field_code: 'COND_VISUALLY_OK_NO_PACKING',
          field_label: 'Visually Ok (no packing)',
          original_qty: 4,
          current_qty: 4,
          routable_qty: 4,
          default_department_field_id: 'd-tech',
          fixed_department_field_id: 'd-tech',
          fixed_sub_reason_code: 'INSPECTION',
        },
        {
          field_id: 'c-dmg',
          field_code: 'COND_DAMAGED_OTHER_BRAND',
          field_label: 'Damaged / Other Brand',
          original_qty: 2,
          current_qty: 2,
          routable_qty: 2,
          default_department_field_id: null,
          fixed_department_field_id: null,
          fixed_sub_reason_code: null,
        },
      ],
      allowed_departments: [
        TECH,
        {
          field_id: 'd-waste',
          code: 'WASTE_MANAGEMENT',
          label: 'Waste Management',
          is_no_work: false,
        },
      ],
      routed: [],
      undoable_line_ids: [],
    },
  ],
  dins: [],
  can_route: true,
};

describe('DEC-101 Visually Ok Digital Thermometers routed to the Technician by default', () => {
  beforeEach(() => {
    apiRequestFn.mockReset();
  });

  it('fills in the fixed rows on load; the store reviews them and routes the rest', async () => {
    apiRequestFn.mockImplementation((_path, options) =>
      Promise.resolve(
        options?.method === 'POST'
          ? { gs_id: 'gs-1', gs_status: 'STORE_PROCESSING', store: VIEW.stores[0], dins: [] }
          : VIEW,
      ),
    );
    render(
      <StoreRoutingGsPage gsId="gs-1" onBack={vi.fn()} onOpenGs={vi.fn()} onOpenPrint={vi.fn()} />,
    );
    await screen.findByText('Visually Ok (no packing)');
    await waitFor(() => {
      expect(document.getElementById('route-i-1|c-vok|d-tech')).toHaveValue(4);
    });
    expect(screen.getByLabelText('Reason for Technician')).toHaveValue('INSPECTION');
    expect(screen.getByLabelText('Reason for Technician')).toBeDisabled();
    // The other condition is the store's choice: empty.
    expect(document.getElementById('route-i-1|c-dmg|d-waste')).not.toHaveValue(2);
    const waste = document.getElementById('route-i-1|c-dmg|d-waste');
    if (!waste) throw new Error('no waste cell');
    fireEvent.change(waste, { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save routing' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /Save & issue/ }));
    await waitFor(() => {
      expect(posts()).toHaveLength(1);
    });
    expect((posts()[0]?.[1]?.body as { lines: unknown[] }).lines).toEqual([
      {
        gs_item_id: 'i-1',
        source_bucket_field_id: 'c-vok',
        department_field_id: 'd-tech',
        qty: 4,
        sub_reason_code: 'INSPECTION',
      },
      {
        gs_item_id: 'i-1',
        source_bucket_field_id: 'c-dmg',
        department_field_id: 'd-waste',
        qty: 2,
      },
    ]);
  });
});
