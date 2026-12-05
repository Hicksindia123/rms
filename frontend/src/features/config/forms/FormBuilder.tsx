import React, { useState, useEffect, useMemo } from 'react';
import type {
  FormSnapshot,
  FormFieldSnapshot,
  FormDefinitionSummary,
  FormVersionSummary,
  VersionDiffResult,
  ControlType,
} from './types';
import { formsApi, optionsApi } from '@/lib/api/configApi';
import type { OptionSet } from '../options/types';
import { DynamicForm } from '@/components/erp/DynamicForm';
import { RuleBuilder } from './RuleBuilder';
import {
  Button,
  Badge,
  Callout,
  Card,
  Checkbox,
  Field,
  Input,
  Modal,
  Select,
  Textarea,
} from '@/components/ui';
import { PageFrame } from '@/components/erp/layouts/PageFrame';
import { toApiError } from '@/lib/api/client';
import { cn } from '@/lib/utils';

/** Error text for the banner: API message (or fallback) + request id, logged with context
 * (CLAUDE.md j / h: errors show the request id). */
function errorText(err: unknown, fallback: string): string {
  const e = toApiError(err);
  console.error(`[FormBuilder] ${fallback}`, e);
  const message = e.message || fallback;
  return e.requestId ? `${message} (Request ID: ${e.requestId})` : message;
}

export const FormBuilder: React.FC = () => {
  const [forms, setForms] = useState<FormDefinitionSummary[]>([]);
  const [selectedFormCode, setSelectedFormCode] = useState<string>('S1_GATE_INWARD');
  const [currentForm, setCurrentForm] = useState<FormSnapshot | null>(null);
  const [versions, setVersions] = useState<FormVersionSummary[]>([]);
  const [optionSets, setOptionSets] = useState<OptionSet[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  // Live preview "Test Submit": the valid payload is shown in a dialog (was window.alert).
  const [previewPayload, setPreviewPayload] = useState<Record<string, unknown> | null>(null);

  // View state
  const [activeTab, setActiveTab] = useState<'editor' | 'preview'>('editor');
  const [previewDevice, setPreviewDevice] = useState<'desktop' | 'mobile'>('desktop');

  // Field editing state
  const [editingFieldIndex, setEditingFieldIndex] = useState<number | null>(null);
  const [editingField, setEditingField] = useState<FormFieldSnapshot | null>(null);
  const [isFieldDrawerOpen, setIsFieldDrawerOpen] = useState(false);

  // Publish modal state
  const [isPublishModalOpen, setIsPublishModalOpen] = useState(false);
  const [changeNotes, setChangeNotes] = useState('');
  const [isPublishing, setIsPublishing] = useState(false);

  // Diff modal state
  const [isDiffModalOpen, setIsDiffModalOpen] = useState(false);
  const [diffResult, setDiffResult] = useState<VersionDiffResult | null>(null);
  const [diffV1, setDiffV1] = useState<number>(1);
  const [diffV2, setDiffV2] = useState<number>(2);

  // Load forms list and option sets on mount
  useEffect(() => {
    let ignore = false;
    // Errors reach setError below (they used to be swallowed into empty lists, CLAUDE.md j).
    Promise.all([formsApi.listForms(), optionsApi.listSets()])
      .then(([formsList, sets]) => {
        if (!ignore) {
          setForms(formsList);
          setOptionSets(sets);
          if (formsList.length > 0 && !selectedFormCode && formsList[0]) {
            setSelectedFormCode(formsList[0].code);
          }
        }
      })
      .catch((err: unknown) => {
        if (!ignore) {
          setError(errorText(err, 'Failed to initialize Form Builder'));
        }
      });
    return () => {
      ignore = true;
    };
  }, [selectedFormCode]);

  // Load selected form version
  useEffect(() => {
    if (!selectedFormCode) return;
    let ignore = false;
    Promise.all([formsApi.getPublished(selectedFormCode), formsApi.listVersions(selectedFormCode)])
      .then(([published, vers]) => {
        if (!ignore) {
          setCurrentForm(published);
          setVersions(vers);
        }
      })
      .catch((err: unknown) => {
        if (!ignore) {
          setError(errorText(err, `Failed to load form ${selectedFormCode}`));
        }
      });
    return () => {
      ignore = true;
    };
  }, [selectedFormCode]);

  // Create draft version from published
  const handleCreateDraft = async () => {
    if (!selectedFormCode) return;
    setIsLoading(true);
    setError(null);
    try {
      const draft = await formsApi.createDraft(selectedFormCode);
      setCurrentForm(draft);
      const vers = await formsApi.listVersions(selectedFormCode);
      setVersions(vers);
      setSuccessMsg(`Draft v${String(draft.version)} created! You can now edit fields.`);
    } catch (err: unknown) {
      setError(errorText(err, 'Failed to create draft'));
    } finally {
      setIsLoading(false);
    }
  };

  // Reorder fields
  const handleMoveField = (index: number, direction: 'up' | 'down') => {
    if (!currentForm) return;
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= currentForm.fields.length) return;

    const newFields = [...currentForm.fields];
    const [moved] = newFields.splice(index, 1);
    if (!moved) return;
    newFields.splice(targetIndex, 0, moved);

    // Update sort orders
    newFields.forEach((f, idx) => {
      f.sort_order = (idx + 1) * 10;
    });

    setCurrentForm({ ...currentForm, fields: newFields });
  };

  // Open field drawer
  const handleEditField = (index: number) => {
    if (!currentForm) return;
    const target = currentForm.fields[index];
    if (!target) return;
    setEditingFieldIndex(index);
    setEditingField({ ...target });
    setIsFieldDrawerOpen(true);
  };

  // Add new field
  const handleAddNewField = () => {
    if (!currentForm) return;
    const nextSort = (currentForm.fields.length + 1) * 10;
    const newField: FormFieldSnapshot = {
      field_key: `custom_field_${String(currentForm.fields.length + 1)}`,
      label: 'New Field',
      control_type: 'text',
      sort_order: nextSort,
      is_core: false,
      is_active: true,
      required: false,
    };
    setEditingFieldIndex(currentForm.fields.length);
    setEditingField(newField);
    setIsFieldDrawerOpen(true);
  };

  // Save edited field into form fields
  const handleSaveField = () => {
    if (!currentForm || !editingField || editingFieldIndex === null) return;
    const newFields = [...currentForm.fields];
    const fieldToSave = { ...editingField };

    // If option set selected, attach option set options if available
    if (fieldToSave.option_set_code) {
      const optSet = optionSets.find((s) => s.code === fieldToSave.option_set_code);
      if (optSet && optSet.items) {
        fieldToSave.options = optSet.items.map((i) => ({
          code: i.code,
          label: i.label,
          sort_order: i.sort_order,
          allowed_status: i.allowed_status,
          rule_text: i.rule_text ?? null,
          is_active: i.is_active,
        }));
      }
    }

    if (editingFieldIndex >= newFields.length) {
      newFields.push(fieldToSave);
    } else {
      newFields[editingFieldIndex] = fieldToSave;
    }

    setCurrentForm({ ...currentForm, fields: newFields });
    setIsFieldDrawerOpen(false);
    setEditingField(null);
    setEditingFieldIndex(null);
  };

  // Delete field (allowed only if not core)
  const handleDeleteField = (index: number) => {
    if (!currentForm) return;
    const field = currentForm.fields[index];
    if (!field) return;
    if (field.is_core) {
      setSuccessMsg(null);
      setError('Cannot delete core field bound to workflow tables.');
      return;
    }
    const newFields = currentForm.fields.filter((_, i) => i !== index);
    setCurrentForm({ ...currentForm, fields: newFields });
  };

  // Save draft fields to backend
  const handleSaveDraft = async () => {
    if (!currentForm) return;
    setIsLoading(true);
    setError(null);
    try {
      const updated = await formsApi.updateDraftFields(currentForm.form_code, currentForm.fields);
      setCurrentForm(updated);
      setSuccessMsg('Draft fields saved successfully.');
    } catch (err: unknown) {
      setError(errorText(err, 'Failed to save draft fields'));
    } finally {
      setIsLoading(false);
    }
  };

  // Validate draft
  const handleValidateDraft = async () => {
    if (!currentForm) return;
    setIsLoading(true);
    setError(null);
    try {
      const result = await formsApi.validateDraft(currentForm.form_code);
      if (result.valid) {
        setSuccessMsg('Draft passed all validation checks! Ready to publish.');
      } else {
        setError(`Validation failed: ${result.errors.join(', ')}`);
      }
    } catch (err: unknown) {
      setError(errorText(err, 'Validation request failed'));
    } finally {
      setIsLoading(false);
    }
  };

  // Publish draft
  const handlePublish = async () => {
    if (!currentForm) return;
    setIsPublishing(true);
    setError(null);
    try {
      const published = await formsApi.publishVersion(
        currentForm.form_code,
        changeNotes.trim() || `Published version ${String(currentForm.version)}`,
      );
      setCurrentForm(published);
      const vers = await formsApi.listVersions(currentForm.form_code);
      setVersions(vers);
      setIsPublishModalOpen(false);
      setChangeNotes('');
      setSuccessMsg(`Form version ${String(published.version)} published successfully!`);
    } catch (err: unknown) {
      setError(errorText(err, 'Failed to publish version'));
    } finally {
      setIsPublishing(false);
    }
  };

  // View diff
  const handleViewDiff = async () => {
    if (!currentForm) return;
    setIsLoading(true);
    try {
      const diff = await formsApi.diffVersions(currentForm.form_code, diffV1, diffV2);
      setDiffResult(diff);
      setIsDiffModalOpen(true);
    } catch (err: unknown) {
      setError(errorText(err, 'Failed to calculate diff'));
    } finally {
      setIsLoading(false);
    }
  };

  // Available field keys for visual rule builder
  const availableFieldKeys = useMemo(() => {
    if (!currentForm) return [];
    return currentForm.fields.map((f) => f.field_key);
  }, [currentForm]);

  return (
    <PageFrame width="wide" className="form-builder">
      <header>
        <h2 className="m-0 mb-2 font-display text-h2 font-bold text-ink-950">
          Form Builder & Version Manager
        </h2>
        <p className="m-0 text-[0.9375rem] text-foreground-muted">
          Customize workflow step forms, configure conditional visibility, validate drafts, and
          publish version snapshots.
        </p>
      </header>

      {/* Notifications */}
      {error && (
        <Callout tone="danger" role="alert">
          {error}
        </Callout>
      )}
      {successMsg && (
        <Callout tone="success" role="alert">
          {successMsg}
        </Callout>
      )}

      {/* Header controls bar */}
      <Card className="flex flex-wrap items-end justify-between gap-4 p-4">
        <div className="flex min-w-0 flex-wrap items-end gap-3">
          <div className="flex w-full min-w-0 flex-col gap-1 sm:w-auto sm:min-w-[220px]">
            <label htmlFor="form-select" className="text-xs font-semibold text-foreground-muted">
              Workflow Step Form:
            </label>
            <select
              id="form-select"
              className="select"
              value={selectedFormCode}
              onChange={(e) => {
                setSelectedFormCode(e.target.value);
              }}
              disabled={isLoading}
            >
              {Array.isArray(forms)
                ? forms.map((f) => (
                    <option key={f.code} value={f.code}>
                      {f.code} — {f.name}
                    </option>
                  ))
                : null}
            </select>
          </div>

          {currentForm && (
            <div className="flex min-h-[44px] items-center gap-2">
              <Badge variant={currentForm.status === 'PUBLISHED' ? 'success' : 'warning'}>
                {currentForm.status} v{currentForm.version}
              </Badge>
              <span className="text-[0.8125rem] text-foreground-muted">
                ({currentForm.fields.length} fields)
              </span>
            </div>
          )}
        </div>

        {/* Action buttons */}
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <div className="inline-flex max-w-full gap-0.5 rounded-control bg-raised p-0.5">
            <Button
              variant={activeTab === 'editor' ? 'primary' : 'ghost'}
              size="sm"
              onClick={() => {
                setActiveTab('editor');
              }}
            >
              Form Editor
            </Button>
            <Button
              variant={activeTab === 'preview' ? 'primary' : 'ghost'}
              size="sm"
              onClick={() => {
                setActiveTab('preview');
              }}
            >
              Live Preview
            </Button>
          </div>

          {currentForm?.status === 'PUBLISHED' && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                void handleCreateDraft();
              }}
            >
              + Create New Draft
            </Button>
          )}

          {currentForm?.status === 'DRAFT' && (
            <>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  void handleSaveDraft();
                }}
              >
                Save Draft
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  void handleValidateDraft();
                }}
              >
                Validate
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  setIsPublishModalOpen(true);
                }}
              >
                Publish...
              </Button>
            </>
          )}

          {versions.length > 1 && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                const last = versions[versions.length - 1];
                const first = versions[0];
                setDiffV1(last ? last.version : 1);
                setDiffV2(first ? first.version : 2);
                void handleViewDiff();
              }}
            >
              Diff Versions
            </Button>
          )}
        </div>
      </Card>

      {/* Main Tab Content */}
      {activeTab === 'editor' ? (
        <Card className="min-w-0 p-4 sm:p-5">
          <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="m-0 text-lg font-semibold text-ink-950">Form Fields Configuration</h2>
              <p className="m-0 text-[0.8125rem] text-foreground-muted">
                {currentForm?.status === 'PUBLISHED'
                  ? 'Viewing published snapshot. Create a draft to edit or reorder fields.'
                  : 'Editing draft version. Save fields when done and validate before publishing.'}
              </p>
            </div>

            {currentForm?.status === 'DRAFT' && (
              <Button variant="primary" size="sm" onClick={handleAddNewField}>
                + Add Custom Field
              </Button>
            )}
          </div>

          {/* Fields list table (scrolls sideways inside its own container on phones) */}
          <div className="min-w-0 overflow-x-auto">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="bg-raised text-left text-ink-700">
                  <th className="w-[50px] px-3 py-2.5">Order</th>
                  <th className="px-3 py-2.5">Field Key</th>
                  <th className="px-3 py-2.5">Label</th>
                  <th className="px-3 py-2.5">Section</th>
                  <th className="px-3 py-2.5">Control Type</th>
                  <th className="px-3 py-2.5">Status</th>
                  <th className="px-3 py-2.5">Conditional Rules</th>
                  <th className="px-3 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {(() => {
                  const fieldsList = currentForm?.fields ?? [];
                  const total = fieldsList.length;

                  return fieldsList.map((field, idx) => (
                    <tr
                      key={field.field_key}
                      className={cn(
                        'border-b border-border',
                        field.is_active === false && 'bg-sunken',
                      )}
                    >
                      <td className="px-3 py-2.5">
                        {currentForm?.status === 'DRAFT' ? (
                          <div className="flex gap-0.5">
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="btn--icon"
                              disabled={idx === 0}
                              onClick={() => {
                                handleMoveField(idx, 'up');
                              }}
                            >
                              ▲
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="btn--icon"
                              disabled={idx === total - 1}
                              onClick={() => {
                                handleMoveField(idx, 'down');
                              }}
                            >
                              ▼
                            </Button>
                          </div>
                        ) : (
                          <span className="tabular-nums">{field.sort_order}</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <code className="font-mono font-semibold text-ink-900">
                          {field.field_key}
                        </code>
                        {field.is_core && (
                          <Badge variant="neutral" className="ml-2 text-[0.6875rem]">
                            CORE
                          </Badge>
                        )}
                      </td>
                      <td className="px-3 py-2.5 font-medium text-ink-900">
                        {field.label}
                        {field.required && <span className="text-danger"> *</span>}
                      </td>
                      <td className="px-3 py-2.5 text-foreground-muted">
                        {field.section || 'General'}
                      </td>
                      <td className="px-3 py-2.5">
                        <Badge variant="info">{field.control_type}</Badge>
                        {field.option_set_code && (
                          <span className="block text-xs text-foreground-muted">
                            set: {field.option_set_code}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        {field.is_active === false ? (
                          <span className="text-foreground-muted">Inactive</span>
                        ) : (
                          <span className="text-success-fg">Active</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-xs">
                        {field.visible_when ? (
                          <span className="block text-info-fg">👁️ conditional</span>
                        ) : null}
                        {field.required_when ? (
                          <span className="block text-warning-fg">⚠️ req-when</span>
                        ) : null}
                        {!field.visible_when && !field.required_when && '—'}
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <div className="flex justify-end gap-1.5">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              handleEditField(idx);
                            }}
                          >
                            Edit
                          </Button>
                          {currentForm?.status === 'DRAFT' && !field.is_core && (
                            <Button
                              variant="danger-soft"
                              size="sm"
                              onClick={() => {
                                handleDeleteField(idx);
                              }}
                            >
                              Delete
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ));
                })()}
              </tbody>
            </table>
          </div>
        </Card>
      ) : (
        /* Live Preview Tab */
        <Card className="min-w-0 p-4 sm:p-5">
          {/* Device viewport toggle */}
          <div className="mb-6 flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
            <div className="min-w-0">
              <h2 className="m-0 text-lg font-semibold text-ink-950">
                Live Form Preview: {currentForm?.name}
              </h2>
              <p className="m-0 text-[0.8125rem] text-foreground-muted">
                Test conditional visibility rules and submission validation live.
              </p>
            </div>

            <div className="inline-flex max-w-full gap-0.5 rounded-control bg-raised p-0.5">
              <Button
                variant={previewDevice === 'desktop' ? 'primary' : 'ghost'}
                size="sm"
                onClick={() => {
                  setPreviewDevice('desktop');
                }}
              >
                Desktop Full
              </Button>
              <Button
                variant={previewDevice === 'mobile' ? 'primary' : 'ghost'}
                size="sm"
                onClick={() => {
                  setPreviewDevice('mobile');
                }}
              >
                Mobile (360px)
              </Button>
            </div>
          </div>

          {currentForm && (
            <div
              className={cn(
                'flex justify-center rounded-card',
                previewDevice === 'mobile' && 'bg-sunken px-3 py-8 sm:px-4',
              )}
            >
              {/* The phone frame is 360 px wide but shrinks with the screen (never overflows). */}
              <div
                className={cn(
                  'w-full bg-surface p-6',
                  previewDevice === 'mobile'
                    ? 'mobile-preview-frame max-w-[360px] rounded-[1.5rem] shadow-elev-lg ring-8 ring-ink-900'
                    : 'max-w-[720px] rounded-card border border-border',
                )}
              >
                <DynamicForm
                  key={`${currentForm.form_code}-${String(currentForm.version)}-${previewDevice}`}
                  formSnapshot={currentForm}
                  submitLabel="Test Submit Form"
                  onSubmit={(data) => {
                    setPreviewPayload(data);
                  }}
                />
              </div>
            </div>
          )}
        </Card>
      )}

      <Modal
        isOpen={previewPayload !== null}
        onClose={() => {
          setPreviewPayload(null);
        }}
        title="Form submitted valid payload"
        footer={
          <Button
            type="button"
            variant="primary"
            onClick={() => {
              setPreviewPayload(null);
            }}
          >
            Close
          </Button>
        }
      >
        <p className="m-0 mb-2 text-sm text-foreground-muted">
          Sample preview only: nothing is saved.
        </p>
        <pre className="m-0 max-h-[50vh] overflow-auto rounded-control bg-raised p-3 font-mono text-xs text-ink-800">
          {JSON.stringify(previewPayload, null, 2)}
        </pre>
      </Modal>

      {/* Field Editor (inspector dialog; data entry, so a backdrop click does not discard edits) */}
      {editingField && (
        <Modal
          isOpen={isFieldDrawerOpen}
          onClose={() => {
            setIsFieldDrawerOpen(false);
          }}
          title={`Edit Field: ${editingField.field_key}`}
          size="lg"
          closeOnBackdrop={false}
          footer={
            <>
              <Button
                variant="outline"
                size="md"
                onClick={() => {
                  setIsFieldDrawerOpen(false);
                }}
              >
                Cancel
              </Button>
              <Button variant="primary" size="md" onClick={handleSaveField}>
                Apply Field Changes
              </Button>
            </>
          }
        >
          <div className="flex flex-col gap-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Field Key:">
                {(control) => (
                  <Input
                    {...control}
                    value={editingField.field_key}
                    disabled={editingField.is_core}
                    onChange={(e) => {
                      setEditingField({ ...editingField, field_key: e.target.value });
                    }}
                  />
                )}
              </Field>

              <Field label="Label:">
                {(control) => (
                  <Input
                    {...control}
                    value={editingField.label}
                    onChange={(e) => {
                      setEditingField({ ...editingField, label: e.target.value });
                    }}
                  />
                )}
              </Field>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Control Type:">
                {(control) => (
                  <Select
                    {...control}
                    options={[
                      { value: 'text', label: 'Text Input' },
                      { value: 'textarea', label: 'Textarea' },
                      { value: 'number', label: 'Number' },
                      { value: 'date', label: 'Date' },
                      { value: 'dropdown', label: 'Dropdown (Select)' },
                      { value: 'radio', label: 'Radio Group' },
                      { value: 'checkbox', label: 'Checkbox' },
                      { value: 'multiselect', label: 'MultiSelect' },
                      { value: 'file', label: 'File Upload' },
                      { value: 'master_ref', label: 'Master Ref (Combobox)' },
                    ]}
                    value={editingField.control_type}
                    disabled={editingField.is_core}
                    onChange={(e) => {
                      setEditingField({
                        ...editingField,
                        control_type: e.target.value as ControlType,
                      });
                    }}
                  />
                )}
              </Field>

              <Field label="Section Name:">
                {(control) => (
                  <Input
                    {...control}
                    value={editingField.section || ''}
                    placeholder="e.g. Inward Header, Dispatch Info"
                    onChange={(e) => {
                      setEditingField({ ...editingField, section: e.target.value });
                    }}
                  />
                )}
              </Field>
            </div>

            {['dropdown', 'radio', 'checkbox', 'multiselect'].includes(
              editingField.control_type,
            ) && (
              <Field label="Option Set:">
                {(control) => (
                  <Select
                    {...control}
                    options={[
                      { value: '', label: '-- None (Custom) --' },
                      ...optionSets.map((s) => ({
                        value: s.code,
                        label: `${s.name} (${s.code})`,
                      })),
                    ]}
                    value={editingField.option_set_code || ''}
                    onChange={(e) => {
                      setEditingField({
                        ...editingField,
                        option_set_code: e.target.value || null,
                      });
                    }}
                  />
                )}
              </Field>
            )}

            <Field label="Help Text / Instructions:">
              {(control) => (
                <Input
                  {...control}
                  value={editingField.help_text || ''}
                  placeholder="Guidance displayed beneath the control"
                  onChange={(e) => {
                    setEditingField({ ...editingField, help_text: e.target.value });
                  }}
                />
              )}
            </Field>

            <div className="flex flex-wrap items-center gap-6">
              <Checkbox
                id="edit-field-req"
                label="Required Field"
                checked={Boolean(editingField.required)}
                onChange={(e) => {
                  setEditingField({ ...editingField, required: e.target.checked });
                }}
              />
              <Checkbox
                id="edit-field-active"
                label="Active"
                checked={editingField.is_active !== false}
                onChange={(e) => {
                  setEditingField({ ...editingField, is_active: e.target.checked });
                }}
              />
            </div>

            {/* Visual Rule Builder for Visible When */}
            <div className="mt-2 flex min-w-0 flex-col gap-1.5">
              <label className="text-sm font-semibold text-ink-800">
                Visible When (Conditional Display Rule):
              </label>
              <RuleBuilder
                value={editingField.visible_when}
                onChange={(rule) => {
                  setEditingField({ ...editingField, visible_when: rule });
                }}
                availableFields={availableFieldKeys}
              />
            </div>

            {/* Visual Rule Builder for Required When */}
            <div className="mt-2 flex min-w-0 flex-col gap-1.5">
              <label className="text-sm font-semibold text-ink-800">
                Required When (Conditional Required Rule):
              </label>
              <RuleBuilder
                value={editingField.required_when}
                onChange={(rule) => {
                  setEditingField({ ...editingField, required_when: rule });
                }}
                availableFields={availableFieldKeys}
              />
            </div>
          </div>
        </Modal>
      )}

      {/* Publish Confirmation Modal (data entry: a backdrop click does not discard the notes) */}
      <Modal
        isOpen={isPublishModalOpen}
        onClose={() => {
          setIsPublishModalOpen(false);
        }}
        title={`Publish Form ${currentForm?.form_code ?? ''} (v${String(currentForm?.version ?? '')})`}
        closeOnBackdrop={false}
        footer={
          <>
            <Button
              variant="outline"
              size="md"
              onClick={() => {
                setIsPublishModalOpen(false);
              }}
              disabled={isPublishing}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              size="md"
              onClick={() => {
                void handlePublish();
              }}
              isLoading={isPublishing}
            >
              Confirm & Publish
            </Button>
          </>
        }
      >
        <p className="m-0 mb-4 text-sm">
          Publishing freezes this version snapshot and retires the previous published version.
          Operational screens will immediately use this new published version.
        </p>

        <Field label="Version Notes / Change Description:">
          {(control) => (
            <Textarea
              {...control}
              value={changeNotes}
              onChange={(e) => {
                setChangeNotes(e.target.value);
              }}
              placeholder="e.g. Added vehicle verification and conditional transporter remarks."
              rows={3}
            />
          )}
        </Field>
      </Modal>

      {/* Version Diff Modal */}
      <Modal
        isOpen={isDiffModalOpen}
        onClose={() => {
          setIsDiffModalOpen(false);
        }}
        title={`Diff: Version ${String(diffResult?.v1 ?? '')} vs Version ${String(diffResult?.v2 ?? '')}`}
        size="lg"
        footer={
          <Button
            variant="primary"
            size="md"
            onClick={() => {
              setIsDiffModalOpen(false);
            }}
          >
            Close
          </Button>
        }
      >
        {diffResult && (
          <div className="flex flex-col gap-4 text-sm">
            <div>
              <h3 className="m-0 mb-2 text-[0.9375rem] font-semibold text-success-fg">
                Added Fields ({diffResult.added_fields.length})
              </h3>
              {diffResult.added_fields.length === 0 ? (
                <p className="m-0 text-foreground-muted">None</p>
              ) : (
                <ul>
                  {diffResult.added_fields.map((f) => (
                    <li key={f.field_key}>
                      <code className="font-mono">{f.field_key}</code> — {f.label} ({f.control_type}
                      )
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div>
              <h3 className="m-0 mb-2 text-[0.9375rem] font-semibold text-danger-fg">
                Removed Fields ({diffResult.removed_fields.length})
              </h3>
              {diffResult.removed_fields.length === 0 ? (
                <p className="m-0 text-foreground-muted">None</p>
              ) : (
                <ul>
                  {diffResult.removed_fields.map((f) => (
                    <li key={f.field_key}>
                      <code className="font-mono">{f.field_key}</code> — {f.label}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div>
              <h3 className="m-0 mb-2 text-[0.9375rem] font-semibold text-warning-fg">
                Modified Fields ({diffResult.modified_fields.length})
              </h3>
              {diffResult.modified_fields.length === 0 ? (
                <p className="m-0 text-foreground-muted">None</p>
              ) : (
                <div className="flex flex-col gap-2">
                  {diffResult.modified_fields.map((m) => (
                    <div key={m.field_key} className="rounded-xs bg-raised p-2">
                      <strong>{m.field_key}:</strong>
                      <pre className="m-0 mt-1 whitespace-pre-wrap break-all font-mono text-xs">
                        Before: {JSON.stringify(m.before)}
                        {'\n'}
                        After: {JSON.stringify(m.after)}
                      </pre>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </Modal>
    </PageFrame>
  );
};
