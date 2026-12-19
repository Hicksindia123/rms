/**
 * DEC-92 P6: Accounts Action Sheet (offline returns, read-only). Shapes mirror
 * backend/app/modules/ac_action_sheet/schemas.py. The columns (key + heading) come from the
 * setting accounts.action_sheet_columns, so the screen renders whatever columns the API returns.
 */
import { apiDownload, apiRequest } from '@/lib/api/client';

export interface SheetColumn {
  key: string;
  label: string;
}

export interface SheetItem {
  gs_item_id: string;
  line_no: number;
  product_code: string | null;
  product_name: string;
  store_name: string | null;
  received_qty: number;
  column_qty: Record<string, number>;
  other_qty: number;
}

export interface SheetGs {
  gs_id: string;
  gs_no: string;
  gs_date: string;
  category_code: string | null;
  gs_status: string;
  party_name: string | null;
  replacement_slip_no: string | null;
  accounts_completed: boolean;
  items: SheetItem[];
  received_total: number;
  column_totals: Record<string, number>;
  other_total: number;
}

export interface ActionSheet {
  received_label: string;
  other_label: string;
  columns: SheetColumn[];
  date_from: string | null;
  date_to: string | null;
  goods_slips: SheetGs[];
}

export interface SheetFilters {
  date_from?: string;
  date_to?: string;
  q?: string;
}

const query = (f: SheetFilters) =>
  Object.fromEntries(Object.entries(f).filter(([, v]) => v !== undefined && v !== ''));

export const acActionSheetApi = {
  list: (f: SheetFilters) => apiRequest<ActionSheet>('/ac-action-sheet', { query: query(f) }),
  gs: (gsId: string) => apiRequest<ActionSheet>(`/ac-action-sheet/gs/${encodeURIComponent(gsId)}`),
  exportCsv: (f: SheetFilters) =>
    apiDownload(
      '/ac-action-sheet/export',
      query(f),
      `accounts-action-sheet_${f.date_from ?? ''}_${f.date_to ?? ''}.csv`,
    ),
};
