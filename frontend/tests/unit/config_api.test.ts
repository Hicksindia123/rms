import { beforeEach, describe, expect, it, vi } from 'vitest';

import { apiRequest } from '@/lib/api/client';
import { formsApi, optionsApi } from '@/lib/api/configApi';

// Form Builder / Option Sets talk to the real config endpoints (backend config/{forms,options}
// routers) through the shared client. They used to fetch `VITE_API_URL` (never set →
// http://localhost:8000, no token) on paths the API does not have.
vi.mock('@/lib/api/client', () => ({ apiRequest: vi.fn() }));
const call = vi.mocked(apiRequest);

const apiItem = {
  id: 'i1',
  option_set_id: 's1',
  code: 'DMT_BROKEN_BODY',
  label: 'Broken body',
  allowed_status: 'NO',
  rule_text: null,
  next_action_text: null,
  remarks: null,
  system_behavior: 'REJECT_HOLD',
  required_fields: [],
  sort_order: 10,
  is_active: true,
  source_ref: null,
  created_at: '2026-12-04T00:00:00Z',
  updated_at: '2026-12-04T00:00:00Z',
};
const apiSet = {
  id: 's1',
  code: 'DMT_CONDITION',
  name: 'DMT condition',
  description: null,
  control_type: 'dropdown',
  is_system: true,
  is_active: true,
  items: [apiItem],
};
const apiField = {
  id: 'f1',
  field_key: 'return_type',
  label: 'Return Type',
  control_type: 'radio',
  option_set_id: 's1',
  option_set_code: 'DMT_CONDITION',
  option_items: [{ code: 'OFFLINE_RETURN', label: 'Offline Return', sort_order: 1 }],
  is_required: true,
  sort_order: 5,
  section: 'Return Type',
  help_text: null,
  is_core: true,
  is_system_locked: false,
};

describe('optionsApi', () => {
  beforeEach(() => {
    call.mockReset();
  });

  it('lists /config/option-sets and maps items', async () => {
    call.mockResolvedValue([apiSet]);
    const [set] = await optionsApi.listSets();
    expect(call).toHaveBeenCalledWith('/config/option-sets');
    expect(set?.items?.[0]?.system_behavior).toBe('REJECT_HOLD');
    expect(set?.items_count).toBe(1);
  });

  it('creates under the set and updates with PUT under the set', async () => {
    call.mockResolvedValue(apiItem);
    await optionsApi.createItem('s1', { code: 'X', label: 'X', system_behavior: null });
    await optionsApi.updateItem('s1', 'i1', { label: 'Y', reason: 'why' });
    await optionsApi.getItemUsage('DMT_BROKEN_BODY');
    expect(call.mock.calls).toEqual([
      [
        '/config/option-sets/s1/items',
        { method: 'POST', body: { code: 'X', label: 'X', system_behavior: null } },
      ],
      ['/config/option-sets/s1/items/i1', { method: 'PUT', body: { label: 'Y', reason: 'why' } }],
      ['/config/option-items/DMT_BROKEN_BODY/usage'],
    ]);
  });
});

describe('formsApi', () => {
  beforeEach(() => {
    call.mockReset();
  });

  it('maps the published snapshot (version_no / is_required / option_items)', async () => {
    call.mockResolvedValue({
      form_code: 'S1_GATE_INWARD',
      name: 'Gate',
      version_no: 4,
      fields: [apiField],
    });
    const form = await formsApi.getPublished('S1_GATE_INWARD');
    expect(call).toHaveBeenCalledWith('/config/forms/S1_GATE_INWARD/published');
    expect(form.version).toBe(4);
    expect(form.fields[0]?.required).toBe(true);
    expect(form.fields[0]?.options?.[0]?.code).toBe('OFFLINE_RETURN');
  });

  it('lists versions 1 … latest published plus the draft, newest first', async () => {
    call.mockImplementation((path: string) => {
      if (path === '/config/forms/F') {
        return Promise.resolve({ name: 'F', latest_published_version: 2, draft_version_no: 3 });
      }
      const n = Number(path.split('/').pop());
      return Promise.resolve({
        id: `v${String(n)}`,
        form_definition_id: 'd',
        version_no: n,
        status: n === 3 ? 'DRAFT' : n === 2 ? 'PUBLISHED' : 'RETIRED',
        snapshot: null,
        published_at: null,
        created_at: 'now',
      });
    });
    const versions = await formsApi.listVersions('F');
    expect(versions.map((v) => [v.version, v.status])).toEqual([
      [3, 'DRAFT'],
      [2, 'PUBLISHED'],
      [1, 'RETIRED'],
    ]);
  });

  it('saves draft fields as FormFieldCreate with the option set id', async () => {
    call.mockImplementation((path: string) => {
      if (path === '/config/option-sets/DMT_CONDITION') return Promise.resolve(apiSet);
      if (path === '/config/forms/F') return Promise.resolve({ name: 'F' });
      return Promise.resolve({ version_no: 5, status: 'DRAFT', fields: [apiField] });
    });
    const form = await formsApi.updateDraftFields('F', [
      {
        field_key: 'return_type',
        label: 'Return Type',
        control_type: 'radio',
        sort_order: 5,
        required: true,
        is_core: true,
        option_set_code: 'DMT_CONDITION',
      },
    ]);
    const put = call.mock.calls.find(([p]) => p === '/config/forms/F/draft/fields');
    expect(put?.[1]).toMatchObject({
      method: 'PUT',
      body: {
        fields: [
          {
            field_key: 'return_type',
            option_set_id: 's1',
            is_required: true,
            is_core: true,
            is_system_locked: false,
          },
        ],
      },
    });
    expect(form.status).toBe('DRAFT');
    expect(form.version).toBe(5);
  });

  it('keeps option_set_id for id-only fields and fills their code (new draft / published)', async () => {
    const idOnly = { ...apiField, option_set_code: undefined };
    call.mockImplementation((path: string) => {
      if (path === '/config/option-sets') return Promise.resolve([apiSet]);
      if (path === '/config/forms/F') return Promise.resolve({ name: 'F' });
      return Promise.resolve({ version_no: 2, status: 'DRAFT', fields: [idOnly] });
    });
    const draft = await formsApi.createDraft('F');
    expect(draft.fields[0]).toMatchObject({
      option_set_id: 's1',
      option_set_code: 'DMT_CONDITION',
    });

    call.mockClear();
    const [field] = draft.fields;
    if (!field) throw new Error('no field');
    await formsApi.updateDraftFields('F', [{ ...field, option_set_code: null }]);
    const put = call.mock.calls.find(([p]) => p === '/config/forms/F/draft/fields');
    expect(put?.[1]).toMatchObject({ body: { fields: [{ option_set_id: 's1' }] } });
  });

  it('validates, publishes and diffs on the draft endpoints', async () => {
    call.mockImplementation((path: string) => {
      if (path.endsWith('/draft/validate')) {
        return Promise.resolve({ is_valid: false, errors: ['x'], warnings: [] });
      }
      if (path.endsWith('/published')) {
        return Promise.resolve({ form_code: 'F', name: 'F', version_no: 6, fields: [] });
      }
      if (path.endsWith('/diff')) {
        return Promise.resolve({
          version_a: 1,
          version_b: 2,
          added_fields: [apiField],
          removed_fields: [],
          modified_fields: [
            { field_key: 'k', changes: { is_required: { from: false, to: true } } },
          ],
        });
      }
      return Promise.resolve({});
    });
    expect(await formsApi.validateDraft('F')).toEqual({ valid: false, errors: ['x'] });
    expect((await formsApi.publishVersion('F', 'notes')).version).toBe(6);
    const diff = await formsApi.diffVersions('F', 1, 2);
    expect(call).toHaveBeenCalledWith('/config/forms/F/draft/publish', {
      method: 'POST',
      body: { version_notes: 'notes' },
    });
    expect(call).toHaveBeenCalledWith('/config/forms/F/diff', { query: { v1: 1, v2: 2 } });
    expect(diff.modified_fields[0]).toEqual({
      field_key: 'k',
      before: { required: false },
      after: { required: true },
    });
    expect(diff.added_fields[0]?.field_key).toBe('return_type');
  });

  it('propagates API errors to the screen', async () => {
    call.mockRejectedValue(new Error('Forbidden'));
    await expect(formsApi.listForms()).rejects.toThrow('Forbidden');
  });
});
