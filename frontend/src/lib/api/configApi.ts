import { apiRequest } from '@/lib/api/client';
import type {
  ControlType,
  FormDefinitionSummary,
  FormFieldSnapshot,
  FormSnapshot,
  FormVersionSummary,
  VersionDiffResult,
} from '@/features/config/forms/types';
import type {
  AllowedStatus,
  OptionItem,
  OptionSet,
  SystemBehavior,
} from '@/features/config/options/types';
import type { RuleCondition, ValidationSpec } from '@/lib/rules';

/**
 * Config admin API (Form Builder, Option Sets) — an adapter between the backend contract
 * (backend/app/modules/config/{forms,options}/router.py + schemas.py) and the UI types the two
 * screens render.
 *
 * History: this module used to call `fetch` itself with `VITE_API_URL` (never set → always
 * http://localhost:8000, no Bearer token) against paths the backend does not have
 * (`/config/options/sets`, `/config/forms/{code}/versions`, `…/versions/{v}/publish` …), so both
 * screens never worked. It now goes through the shared `apiRequest` (VITE_API_BASE_URL, session
 * token, standard error envelope) and the real endpoints. Found by the DEC-79 Phase 0 tour.
 */

// --- backend shapes (subset actually read) ----------------------------------------------------
interface ApiOptionItem {
  id: string;
  option_set_id: string;
  code: string;
  label: string;
  allowed_status: AllowedStatus;
  rule_text: string | null;
  next_action_text: string | null;
  remarks: string | null;
  system_behavior: SystemBehavior | null;
  required_fields: string[];
  sort_order: number;
  is_active: boolean;
  source_ref: string | null;
  created_at: string;
  updated_at: string;
}

interface ApiOptionSet {
  id: string;
  code: string;
  name: string;
  description: string | null;
  control_type: string;
  is_system: boolean;
  is_active: boolean;
  items: ApiOptionItem[];
}

interface ApiFormDefinition {
  id: string;
  code: string;
  step_code: string | null;
  name: string;
  is_active: boolean;
  latest_published_version: number | null;
  has_draft: boolean;
  draft_version_no: number | null;
}

interface ApiOptionSnapshotItem {
  code: string;
  label: string;
  sort_order: number;
  allowed_status?: AllowedStatus;
  rule_text?: string | null;
  is_active?: boolean;
}

/** A field as stored in a version (`FormFieldOut`) or in the published snapshot. */
interface ApiFormField {
  id?: string;
  field_key: string;
  label: string;
  control_type: string;
  option_set_id?: string | null;
  option_set_code?: string | null;
  option_items?: ApiOptionSnapshotItem[];
  master_ref_type?: string | null;
  is_required: boolean;
  visible_when?: RuleCondition | null;
  required_when?: RuleCondition | null;
  validation?: ValidationSpec | null;
  default_value?: unknown;
  sort_order: number;
  section?: string | null;
  help_text?: string | null;
  is_core?: boolean;
  is_system_locked?: boolean;
}

interface ApiPublishedSnapshot {
  form_code: string;
  name: string;
  version_no: number;
  version_notes?: string | null;
  fields: ApiFormField[];
}

interface ApiFormVersion {
  id: string;
  form_definition_id: string;
  version_no: number;
  status: 'DRAFT' | 'PUBLISHED' | 'RETIRED';
  snapshot: { version_notes?: string | null } | null;
  published_at: string | null;
  created_at: string;
  fields?: ApiFormField[];
}

interface ApiFormDiff {
  version_a: number;
  version_b: number;
  added_fields: ApiFormField[];
  removed_fields: ApiFormField[];
  modified_fields: Array<{
    field_key: string;
    changes: Record<string, { from: unknown; to: unknown }>;
  }>;
}

// --- mapping ---------------------------------------------------------------------------------
const CONTROL_TYPES: ReadonlySet<string> = new Set<ControlType>([
  'text',
  'textarea',
  'number',
  'date',
  'dropdown',
  'radio',
  'checkbox',
  'multiselect',
  'file',
  'master_ref',
]);

function toOptionItem(i: ApiOptionItem): OptionItem {
  return {
    id: i.id,
    option_set_id: i.option_set_id,
    code: i.code,
    label: i.label,
    sort_order: i.sort_order,
    is_active: i.is_active,
    allowed_status: i.allowed_status,
    rule_text: i.rule_text,
    next_action_text: i.next_action_text,
    remarks: i.remarks,
    system_behavior: i.system_behavior,
    required_fields: i.required_fields,
    source_ref: i.source_ref,
    created_at: i.created_at,
    updated_at: i.updated_at,
  };
}

function toOptionSet(s: ApiOptionSet): OptionSet {
  return {
    id: s.id,
    code: s.code,
    name: s.name,
    description: s.description,
    control_type: s.control_type,
    is_system: s.is_system,
    is_active: s.is_active,
    items_count: s.items.length,
    items: s.items.map(toOptionItem),
  };
}

function toField(f: ApiFormField): FormFieldSnapshot {
  return {
    ...(f.id ? { id: f.id } : {}),
    field_key: f.field_key,
    label: f.label,
    control_type: (CONTROL_TYPES.has(f.control_type) ? f.control_type : 'text') as ControlType,
    help_text: f.help_text ?? null,
    is_core: f.is_core ?? false,
    sort_order: f.sort_order,
    section: f.section ?? null,
    required: f.is_required,
    visible_when: f.visible_when ?? null,
    required_when: f.required_when ?? null,
    validation: f.validation ?? null,
    option_set_id: f.option_set_id ?? null,
    option_set_code: f.option_set_code ?? null,
    options: (f.option_items ?? []).map((o) => ({
      code: o.code,
      label: o.label,
      sort_order: o.sort_order,
      allowed_status: o.allowed_status,
      rule_text: o.rule_text ?? null,
      is_active: o.is_active,
    })),
    master_ref_type: f.master_ref_type ?? null,
    default_value: f.default_value ?? null,
    is_system_locked: f.is_system_locked ?? false,
  };
}

function fromPublished(s: ApiPublishedSnapshot): FormSnapshot {
  return {
    form_code: s.form_code,
    name: s.name,
    version: s.version_no,
    status: 'PUBLISHED',
    change_notes: s.version_notes ?? null,
    fields: s.fields.map(toField),
  };
}

function fromVersion(formCode: string, name: string, v: ApiFormVersion): FormSnapshot {
  return {
    form_code: formCode,
    name,
    version: v.version_no,
    status: v.status,
    published_at: v.published_at,
    change_notes: v.snapshot?.version_notes ?? null,
    fields: (v.fields ?? []).map(toField),
  };
}

/**
 * `option_set_id` for FormFieldCreate. The field editor picks an option set by code, so a code
 * wins; otherwise the id the field came with is kept (a new draft copied from the published
 * version, and the published snapshot, carry only the id). The DB requires one for dropdown /
 * radio / multiselect (`form_fields_check`).
 */
async function optionSetId(f: FormFieldSnapshot): Promise<string | null> {
  if (!f.option_set_code) return f.option_set_id ?? null;
  const set = await apiRequest<ApiOptionSet>(
    `/config/option-sets/${encodeURIComponent(f.option_set_code)}`,
  );
  return set.id;
}

/** Fills `option_set_code` from `option_set_id` where the API left it out, so the field editor
 * shows the field's option set. */
async function withSetCodes(form: FormSnapshot): Promise<FormSnapshot> {
  if (!form.fields.some((f) => f.option_set_id && !f.option_set_code)) return form;
  const sets = await apiRequest<ApiOptionSet[]>('/config/option-sets');
  const codeById = new Map(sets.map((s) => [s.id, s.code]));
  return {
    ...form,
    fields: form.fields.map((f) =>
      f.option_set_id && !f.option_set_code
        ? { ...f, option_set_code: codeById.get(f.option_set_id) ?? null }
        : f,
    ),
  };
}

async function toFieldCreate(f: FormFieldSnapshot): Promise<Record<string, unknown>> {
  return {
    field_key: f.field_key,
    label: f.label,
    control_type: f.control_type,
    option_set_id: await optionSetId(f),
    master_ref_type: f.master_ref_type ?? null,
    is_required: Boolean(f.required),
    visible_when: f.visible_when ?? null,
    required_when: f.required_when ?? null,
    validation: f.validation ?? null,
    default_value: f.default_value ?? null,
    sort_order: f.sort_order,
    section: f.section ?? null,
    help_text: f.help_text ?? null,
    is_core: Boolean(f.is_core),
    is_system_locked: Boolean(f.is_system_locked),
  };
}

const formPath = (code: string) => `/config/forms/${encodeURIComponent(code)}`;

async function formDefinition(code: string): Promise<ApiFormDefinition> {
  return apiRequest<ApiFormDefinition>(formPath(code));
}

// --- option sets -----------------------------------------------------------------------------
export const optionsApi = {
  listSets: async (): Promise<OptionSet[]> =>
    (await apiRequest<ApiOptionSet[]>('/config/option-sets')).map(toOptionSet),

  /** The API takes an option set id or code. */
  getSet: async (idOrCode: string): Promise<OptionSet> =>
    toOptionSet(
      await apiRequest<ApiOptionSet>(`/config/option-sets/${encodeURIComponent(idOrCode)}`),
    ),

  getSetByCode: async (code: string): Promise<OptionSet> => optionsApi.getSet(code),

  createItem: async (
    setId: string,
    payload: {
      code: string;
      label: string;
      sort_order?: number | undefined;
      is_active?: boolean | undefined;
      allowed_status?: AllowedStatus | undefined;
      rule_text?: string | null | undefined;
      next_action_text?: string | null | undefined;
      remarks?: string | null | undefined;
      system_behavior?: SystemBehavior | null | undefined;
    },
  ): Promise<OptionItem> =>
    toOptionItem(
      await apiRequest<ApiOptionItem>(`/config/option-sets/${encodeURIComponent(setId)}/items`, {
        method: 'POST',
        body: payload,
      }),
    ),

  updateItem: async (
    setId: string,
    itemId: string,
    payload: {
      label?: string | undefined;
      sort_order?: number | undefined;
      is_active?: boolean | undefined;
      allowed_status?: AllowedStatus | undefined;
      rule_text?: string | null | undefined;
      next_action_text?: string | null | undefined;
      remarks?: string | null | undefined;
      system_behavior?: SystemBehavior | null | undefined;
      reason?: string | null | undefined;
    },
  ): Promise<OptionItem> =>
    toOptionItem(
      await apiRequest<ApiOptionItem>(
        `/config/option-sets/${encodeURIComponent(setId)}/items/${encodeURIComponent(itemId)}`,
        { method: 'PUT', body: payload },
      ),
    ),

  /** How many transactions use an option code (codes are immutable once used, rule e). */
  getItemUsage: async (code: string): Promise<{ usage_count: number }> =>
    apiRequest<{ code: string; usage_count: number }>(
      `/config/option-items/${encodeURIComponent(code)}/usage`,
    ),
};

// --- forms -----------------------------------------------------------------------------------
export const formsApi = {
  listForms: async (): Promise<FormDefinitionSummary[]> =>
    (await apiRequest<ApiFormDefinition[]>('/config/forms')).map((f) => ({
      id: f.id,
      code: f.code,
      name: f.name,
      category: f.step_code,
      is_active: f.is_active,
      ...(f.latest_published_version !== null
        ? { latest_version: f.latest_published_version }
        : {}),
      has_published: f.latest_published_version !== null,
    })),

  /** The API has no version list: versions are 1 … latest published, plus the open draft.
   * Newest first (FormBuilder diffs the last entry, the oldest, against the first, the newest). */
  listVersions: async (formCode: string): Promise<FormVersionSummary[]> => {
    const def = await formDefinition(formCode);
    const numbers = new Set<number>();
    for (let n = 1; n <= (def.latest_published_version ?? 0); n++) numbers.add(n);
    if (def.draft_version_no !== null) numbers.add(def.draft_version_no);
    const versions = await Promise.all(
      [...numbers]
        .sort((a, b) => b - a)
        .map((n) => apiRequest<ApiFormVersion>(`${formPath(formCode)}/versions/${String(n)}`)),
    );
    return versions.map((v) => ({
      id: v.id,
      form_id: v.form_definition_id,
      version: v.version_no,
      status: v.status,
      change_notes: v.snapshot?.version_notes ?? null,
      published_at: v.published_at,
      created_at: v.created_at,
    }));
  },

  getPublished: async (formCode: string): Promise<FormSnapshot> =>
    withSetCodes(
      fromPublished(await apiRequest<ApiPublishedSnapshot>(`${formPath(formCode)}/published`)),
    ),

  getVersion: async (formCode: string, version: number): Promise<FormSnapshot> => {
    const [def, v] = await Promise.all([
      formDefinition(formCode),
      apiRequest<ApiFormVersion>(`${formPath(formCode)}/versions/${String(version)}`),
    ]);
    return withSetCodes(fromVersion(formCode, def.name, v));
  },

  /** Opens (or returns) the form's draft, copied from the published version by the API. */
  createDraft: async (formCode: string): Promise<FormSnapshot> => {
    const [def, v] = await Promise.all([
      formDefinition(formCode),
      apiRequest<ApiFormVersion>(`${formPath(formCode)}/draft`, { method: 'POST' }),
    ]);
    return withSetCodes(fromVersion(formCode, def.name, v));
  },

  /** Replaces the draft's fields (a form has at most one draft). */
  updateDraftFields: async (
    formCode: string,
    fields: FormFieldSnapshot[],
  ): Promise<FormSnapshot> => {
    const body = { fields: await Promise.all(fields.map(toFieldCreate)) };
    const [def, v] = await Promise.all([
      formDefinition(formCode),
      apiRequest<ApiFormVersion>(`${formPath(formCode)}/draft/fields`, { method: 'PUT', body }),
    ]);
    return withSetCodes(fromVersion(formCode, def.name, v));
  },

  validateDraft: async (formCode: string): Promise<{ valid: boolean; errors: string[] }> => {
    const res = await apiRequest<{ is_valid: boolean; errors: string[] }>(
      `${formPath(formCode)}/draft/validate`,
      { method: 'POST' },
    );
    return { valid: res.is_valid, errors: res.errors };
  },

  /** Publishes the draft, then returns the new published snapshot (with its fields). */
  publishVersion: async (formCode: string, changeNotes: string): Promise<FormSnapshot> => {
    await apiRequest<ApiFormVersion>(`${formPath(formCode)}/draft/publish`, {
      method: 'POST',
      body: { version_notes: changeNotes },
    });
    return formsApi.getPublished(formCode);
  },

  diffVersions: async (formCode: string, v1: number, v2: number): Promise<VersionDiffResult> => {
    const d = await apiRequest<ApiFormDiff>(`${formPath(formCode)}/diff`, { query: { v1, v2 } });
    const uiProp = (p: string) => (p === 'is_required' ? 'required' : p);
    return {
      v1: d.version_a,
      v2: d.version_b,
      added_fields: d.added_fields.map(toField),
      removed_fields: d.removed_fields.map(toField),
      modified_fields: d.modified_fields.map((m) => ({
        field_key: m.field_key,
        before: Object.fromEntries(Object.entries(m.changes).map(([p, c]) => [uiProp(p), c.from])),
        after: Object.fromEntries(Object.entries(m.changes).map(([p, c]) => [uiProp(p), c.to])),
      })),
    };
  },
};
