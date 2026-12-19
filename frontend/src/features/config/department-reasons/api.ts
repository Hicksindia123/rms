import { apiRequest } from '@/lib/api/client';

/**
 * DEC-92: department reasons admin (Technician: Repair, Inspection; Production: Mercury
 * Extraction, Repackaging, Cleaning, Grading). Shapes mirror
 * backend/app/modules/config/department_reasons/schemas.py.
 */
export interface DepartmentReason {
  id: string;
  department_code: string;
  code: string;
  label: string;
  sort_order: number;
  is_active: boolean;
  books_mercury_ledger: boolean;
  usage_count: number;
  updated_at: string;
}

export interface DepartmentWithReasons {
  code: string;
  label: string;
  is_active: boolean;
  in_library: boolean;
  accepts_reasons: boolean;
  handshake_role_code: string | null;
  handshake_role_name: string | null;
  reasons: DepartmentReason[];
}

export interface ReasonCreate {
  department_code: string;
  label: string;
  code?: string | null;
  sort_order?: number | null;
  reason: string | null;
}

export interface ReasonUpdate {
  label?: string;
  sort_order?: number;
  is_active?: boolean;
  reason?: string | null;
}

const BASE = '/config/department-reasons';

export function fetchDepartmentReasons(): Promise<DepartmentWithReasons[]> {
  return apiRequest<DepartmentWithReasons[]>(BASE);
}

export function createReason(
  body: ReasonCreate,
  idempotencyKey: string,
): Promise<DepartmentReason> {
  return apiRequest<DepartmentReason>(BASE, { method: 'POST', body, idempotencyKey });
}

export function updateReason(id: string, body: ReasonUpdate): Promise<DepartmentReason> {
  return apiRequest<DepartmentReason>(`${BASE}/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body,
  });
}
