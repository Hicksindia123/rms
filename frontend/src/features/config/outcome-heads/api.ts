import { apiRequest } from '@/lib/api/client';
import type { HeadDisposition } from '@/features/store-analysis/disposition';

/**
 * DEC-82: Received-back heads (department outcome heads) admin.
 * Shapes mirror backend/app/modules/config/outcome_heads/schemas.py.
 */
export interface ScopeCategory {
  id: string;
  code: string;
  name: string;
  is_active: boolean;
}

export interface ScopeSubcategory extends ScopeCategory {
  category_id: string;
  category_name: string;
}

export interface OutcomeHeadAdmin {
  id: string;
  code: string;
  label: string;
  description: string | null;
  is_wastage: boolean;
  returns_to_routing: boolean;
  forces_not_allowed: boolean;
  requires_weight: boolean;
  can_issue_to_store: boolean;
  /** DEC-92: where the pieces stand after the receipt (snapshotted on each receipt line). */
  disposition: HeadDisposition | null;
  /** System heads (e.g. MERCURY_PENDING): set by the system, not editable. */
  is_system: boolean;
  sort_order: number;
  is_active: boolean;
  destination_location_code: string | null;
  receipt_count: number;
  categories: ScopeCategory[];
  subcategories: ScopeSubcategory[];
  updated_at: string;
}

export interface HeadTreeSubcategory {
  id: string;
  code: string;
  name: string;
  is_active: boolean;
  active_head_count: number;
}

export interface HeadTreeCategory extends HeadTreeSubcategory {
  subcategories: HeadTreeSubcategory[];
}

export interface HeadFlags {
  is_wastage: boolean;
  returns_to_routing: boolean;
  forces_not_allowed: boolean;
  requires_weight: boolean;
  can_issue_to_store: boolean;
}

export interface HeadCreate extends HeadFlags {
  label: string;
  code?: string | null;
  description: string | null;
  disposition: HeadDisposition | null;
  sort_order?: number | null;
  category_ids: string[];
  subcategory_ids: string[];
  reason: string | null;
}

export type HeadUpdate = Partial<HeadFlags> & {
  label?: string;
  description?: string | null;
  /** null clears the disposition; leave it out to keep it. */
  disposition?: HeadDisposition | null;
  sort_order?: number;
  is_active?: boolean;
  category_ids?: string[];
  subcategory_ids?: string[];
  reason?: string | null;
};

const BASE = '/config/outcome-heads';

export function fetchHeads(): Promise<OutcomeHeadAdmin[]> {
  return apiRequest<OutcomeHeadAdmin[]>(BASE);
}

export function fetchHeadTree(): Promise<HeadTreeCategory[]> {
  return apiRequest<HeadTreeCategory[]>(`${BASE}/tree`);
}

export function createHead(body: HeadCreate, idempotencyKey: string): Promise<OutcomeHeadAdmin> {
  return apiRequest<OutcomeHeadAdmin>(BASE, { method: 'POST', body, idempotencyKey });
}

export function updateHead(id: string, body: HeadUpdate): Promise<OutcomeHeadAdmin> {
  return apiRequest<OutcomeHeadAdmin>(`${BASE}/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body,
  });
}
