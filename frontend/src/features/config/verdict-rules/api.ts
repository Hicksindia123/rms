import { apiRequest } from '@/lib/api/client';

/**
 * DEC-95: verdict rules admin - automatic Allowed / Not Allowed for the Intermediate Store RI per
 * category / sub-category / product and condition. Shapes mirror
 * backend/app/modules/config/verdict_rules/schemas.py.
 */
export type RuleScope = 'CATEGORY' | 'SUBCATEGORY' | 'PRODUCT';
export type RuleVerdict = 'ALLOWED' | 'NOT_ALLOWED' | 'RI_DECIDES';

export interface VerdictRule {
  id: string;
  scope_type: RuleScope;
  category_id: string | null;
  subcategory_id: string | null;
  product_id: string | null;
  category_name: string | null;
  subcategory_name: string | null;
  product_code: string | null;
  product_name: string | null;
  condition_field_id: string;
  condition_code: string;
  condition_label: string;
  condition_is_active: boolean;
  verdict: RuleVerdict;
  /** DEC-96: fixed final action (Analysis) and fixed department / reason (routing). */
  fixed_action_code: string | null;
  fixed_action_label: string | null;
  route_department_code: string | null;
  route_department_label: string | null;
  route_sub_reason_code: string | null;
  route_sub_reason_label: string | null;
  is_active: boolean;
  note: string | null;
  source_ref: string | null;
  usage_count: number;
  updated_at: string;
}

export interface ConditionOption {
  id: string;
  code: string;
  label: string;
  is_active: boolean;
}

export interface CategoryOption {
  id: string;
  code: string;
  name: string;
  subcategories: Array<{ id: string; code: string; name: string }>;
}

export interface VerdictRules {
  rules: VerdictRule[];
  conditions: ConditionOption[];
  categories: CategoryOption[];
  labels: { allowed: string; not_allowed: string };
  /** DEC-96: Allowed final actions and work departments (with reasons) a rule may fix. */
  actions: Array<{ code: string; label: string }>;
  departments: Array<{
    code: string;
    label: string;
    reasons: Array<{ code: string; label: string }>;
  }>;
}

export interface ProductOption {
  id: string;
  code: string;
  name: string;
  category_name: string | null;
  subcategory_name: string | null;
}

export interface RuleCreate {
  scope_type: RuleScope;
  category_id?: string;
  subcategory_id?: string;
  product_id?: string;
  condition_field_id: string;
  verdict: RuleVerdict;
  fixed_action_code: string | null;
  route_department_code: string | null;
  route_sub_reason_code: string | null;
  note: string | null;
  reason: string | null;
}

export interface RuleUpdate {
  verdict?: RuleVerdict;
  fixed_action_code?: string | null;
  route_department_code?: string | null;
  route_sub_reason_code?: string | null;
  is_active?: boolean;
  note?: string | null;
  reason?: string | null;
}

const BASE = '/config/verdict-rules';

export function fetchVerdictRules(): Promise<VerdictRules> {
  return apiRequest<VerdictRules>(BASE);
}

export function searchRuleProducts(q: string): Promise<ProductOption[]> {
  return apiRequest<ProductOption[]>(`${BASE}/products?q=${encodeURIComponent(q)}&limit=20`);
}

export function createRule(body: RuleCreate, idempotencyKey: string): Promise<VerdictRule> {
  return apiRequest<VerdictRule>(BASE, { method: 'POST', body, idempotencyKey });
}

export function updateRule(id: string, body: RuleUpdate): Promise<VerdictRule> {
  return apiRequest<VerdictRule>(`${BASE}/${encodeURIComponent(id)}`, { method: 'PATCH', body });
}

/** Display text of a verdict with the configured labels (rule e). */
export function verdictText(v: RuleVerdict, labels: VerdictRules['labels']): string {
  if (v === 'ALLOWED') return labels.allowed;
  if (v === 'NOT_ALLOWED') return labels.not_allowed;
  return 'RI decides';
}

/** "Category › Sub-category › Product" of a rule. */
export function scopeText(r: VerdictRule): string {
  return [r.category_name, r.subcategory_name, r.product_name].filter(Boolean).join(' › ');
}
