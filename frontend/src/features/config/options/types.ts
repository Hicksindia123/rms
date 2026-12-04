export type AllowedStatus = 'YES' | 'NO' | 'CONDITIONAL';

/** Mirrors `SystemBehavior` in backend config/options/schemas.py: a schema enum the API validates,
 * not a DB-configured option. (The screen used to offer ALLOW / SCRAP / RTV / HOLD / ESCALATE,
 * which the API rejects.) */
export const SYSTEM_BEHAVIORS = [
  'SELLABLE',
  'REPACK_OR_TECHNICIAN',
  'TO_TECHNICIAN',
  'TO_SPARE_PARTS',
  'REJECT_HOLD',
  'REJECT_RECORD',
  'HAZARD',
  'SHORT_QTY',
] as const;

export type SystemBehavior = (typeof SYSTEM_BEHAVIORS)[number];

export interface OptionItem {
  id: string;
  option_set_id: string;
  code: string;
  label: string;
  sort_order: number;
  is_active: boolean;
  allowed_status: AllowedStatus;
  rule_text?: string | null | undefined;
  next_action_text?: string | null | undefined;
  remarks?: string | null | undefined;
  system_behavior: SystemBehavior | null;
  required_fields?: string[] | undefined;
  source_ref?: string | null | undefined;
  created_at?: string | undefined;
  updated_at?: string | undefined;
}

export interface OptionSet {
  id: string;
  code: string;
  name: string;
  description?: string | null | undefined;
  control_type?: string | undefined;
  is_system?: boolean | undefined;
  is_active: boolean;
  items_count?: number | undefined;
  items?: OptionItem[] | undefined;
}
