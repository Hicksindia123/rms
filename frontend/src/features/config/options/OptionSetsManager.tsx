import React, { useState, useEffect } from 'react';
import { SYSTEM_BEHAVIORS } from './types';
import type { OptionSet, OptionItem, AllowedStatus, SystemBehavior } from './types';
import { optionsApi } from '@/lib/api/configApi';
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

/** Error text: API message (or fallback) + request id, logged with context (CLAUDE.md j / h). */
function errorText(err: unknown, fallback: string): string {
  const e = toApiError(err);
  console.error(`[OptionSetsManager] ${fallback}`, e);
  const message = e.message || fallback;
  return e.requestId ? `${message} (Request ID: ${e.requestId})` : message;
}

/** System behaviours the API accepts (optional on an item). */
const BEHAVIOR_OPTIONS = [
  { value: '', label: '— none —' },
  ...SYSTEM_BEHAVIORS.map((b) => ({ value: b, label: b })),
];

const toBehavior = (value: string): SystemBehavior | null =>
  SYSTEM_BEHAVIORS.find((b) => b === value) ?? null;

export const OptionSetsManager: React.FC = () => {
  const [optionSets, setOptionSets] = useState<OptionSet[]>([]);
  const [selectedSetId, setSelectedSetId] = useState<string>('');
  const [currentSet, setCurrentSet] = useState<OptionSet | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshTrigger, setRefreshTrigger] = useState(0);

  // Edit / Add Item modal state
  const [editingItem, setEditingItem] = useState<OptionItem | null>(null);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  // New item form state
  const [newItem, setNewItem] = useState<{
    code: string;
    label: string;
    sort_order: number;
    is_active: boolean;
    allowed_status: AllowedStatus;
    system_behavior: SystemBehavior | null;
    rule_text: string;
    next_action_text: string;
  }>({
    code: '',
    label: '',
    sort_order: 10,
    is_active: true,
    allowed_status: 'YES',
    system_behavior: null,
    rule_text: '',
    next_action_text: '',
  });

  // Load option sets list
  useEffect(() => {
    let ignore = false;
    optionsApi
      .listSets()
      .then((sets) => {
        if (!ignore) {
          setOptionSets(sets);
          if (sets.length > 0 && !selectedSetId) {
            const first = sets[0];
            if (first) {
              setSelectedSetId(first.id);
            }
          }
          setIsLoading(false);
        }
      })
      .catch((err: unknown) => {
        if (!ignore) {
          setError(errorText(err, 'Failed to load option sets'));
          setIsLoading(false);
        }
      });
    return () => {
      ignore = true;
    };
  }, [selectedSetId]);

  // Load selected option set details
  useEffect(() => {
    if (!selectedSetId) return;
    let ignore = false;
    optionsApi
      .getSet(selectedSetId)
      .then((fullSet) => {
        if (!ignore) {
          setCurrentSet(fullSet);
        }
      })
      .catch((err: unknown) => {
        if (!ignore) {
          setError(errorText(err, 'Failed to load option set details'));
        }
      });
    return () => {
      ignore = true;
    };
  }, [selectedSetId, refreshTrigger]);

  const handleEditClick = (item: OptionItem) => {
    setEditingItem({ ...item });
    setReason('');
    setModalError(null);
    setIsEditModalOpen(true);
  };

  const handleSaveEdit = async () => {
    if (!editingItem) return;
    setModalError(null);

    // G-05 validation: system_behavior=HAZARD cannot have allowed_status=YES
    if (editingItem.system_behavior === 'HAZARD' && editingItem.allowed_status === 'YES') {
      setModalError('Hazardous items cannot be set to allowed_status = YES');
      return;
    }

    // Changing NO -> YES/CONDITIONAL requires mandatory reason
    const originalItem = currentSet?.items?.find((i) => i.id === editingItem.id);
    const wasNo = originalItem?.allowed_status === 'NO';
    const isNowAllowed =
      editingItem.allowed_status === 'YES' || editingItem.allowed_status === 'CONDITIONAL';

    if (wasNo && isNowAllowed && !reason.trim()) {
      setModalError(
        'A reason is mandatory when changing allowed status from NO to YES or CONDITIONAL.',
      );
      return;
    }

    setIsSubmitting(true);
    try {
      await optionsApi.updateItem(editingItem.option_set_id, editingItem.id, {
        label: editingItem.label,
        sort_order: editingItem.sort_order,
        is_active: editingItem.is_active,
        allowed_status: editingItem.allowed_status,
        rule_text: editingItem.rule_text ?? null,
        next_action_text: editingItem.next_action_text ?? null,
        remarks: editingItem.remarks ?? null,
        system_behavior: editingItem.system_behavior,
        reason: reason.trim() ? reason.trim() : null,
      });

      setIsEditModalOpen(false);
      setEditingItem(null);
      setRefreshTrigger((prev) => prev + 1);
    } catch (err: unknown) {
      setModalError(errorText(err, 'Failed to save changes'));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSaveNew = async () => {
    if (!selectedSetId) return;
    setModalError(null);

    if (!newItem.code.trim()) {
      setModalError('Code is required');
      return;
    }
    if (!newItem.label.trim()) {
      setModalError('Label is required');
      return;
    }
    if (newItem.system_behavior === 'HAZARD' && newItem.allowed_status === 'YES') {
      setModalError('Hazardous items cannot be set to allowed_status = YES');
      return;
    }

    setIsSubmitting(true);
    try {
      await optionsApi.createItem(selectedSetId, {
        code: newItem.code.trim().toUpperCase(),
        label: newItem.label.trim(),
        sort_order: newItem.sort_order,
        is_active: newItem.is_active,
        allowed_status: newItem.allowed_status,
        system_behavior: newItem.system_behavior,
        rule_text: newItem.rule_text.trim() ? newItem.rule_text.trim() : null,
        next_action_text: newItem.next_action_text.trim() ? newItem.next_action_text.trim() : null,
      });

      setIsAddModalOpen(false);
      setNewItem({
        code: '',
        label: '',
        sort_order: 10,
        is_active: true,
        allowed_status: 'YES',
        system_behavior: null,
        rule_text: '',
        next_action_text: '',
      });
      setRefreshTrigger((prev) => prev + 1);
    } catch (err: unknown) {
      setModalError(errorText(err, 'Failed to create item'));
    } finally {
      setIsSubmitting(false);
    }
  };

  const originalItem = currentSet?.items?.find((i) => i.id === editingItem?.id);
  const requiresReason =
    originalItem?.allowed_status === 'NO' &&
    (editingItem?.allowed_status === 'YES' || editingItem?.allowed_status === 'CONDITIONAL');

  return (
    <PageFrame className="option-sets-manager">
      <header>
        <h2 className="m-0 mb-2 font-display text-h2 font-bold text-ink-950">
          Option Sets & Dropdown Catalogue
        </h2>
        <p className="m-0 text-[0.9375rem] text-foreground-muted">
          Manage dropdown values, system behaviors, and hazard guards across the RMS workflow.
        </p>
      </header>

      {error && (
        <Callout tone="danger" role="alert">
          {error}
        </Callout>
      )}

      {/* Option set selector bar */}
      <Card className="flex flex-wrap items-end gap-4 p-4">
        <div className="min-w-0 flex-[1_1_240px]">
          <label
            htmlFor="option-set-select"
            className="mb-1 block text-sm font-semibold text-ink-800"
          >
            Select Option Set ({optionSets.length} sets):
          </label>
          <select
            id="option-set-select"
            className="select"
            value={selectedSetId}
            onChange={(e) => {
              setSelectedSetId(e.target.value);
            }}
            disabled={isLoading}
          >
            {Array.isArray(optionSets)
              ? optionSets.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.code}) - {s.items_count ?? 0} items
                  </option>
                ))
              : null}
          </select>
        </div>

        {currentSet && (
          <div className="flex items-end gap-2">
            <Button
              variant="primary"
              size="md"
              onClick={() => {
                setModalError(null);
                setIsAddModalOpen(true);
              }}
            >
              + Add Option Item
            </Button>
          </div>
        )}
      </Card>

      {/* Option set items list */}
      {currentSet && (
        <Card className="min-w-0 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-4 sm:px-5">
            <div className="min-w-0">
              <h2 className="m-0 text-lg font-semibold text-ink-950">{currentSet.name}</h2>
              <span className="break-words text-[0.8125rem] text-foreground-muted">
                Code: <code className="font-mono">{currentSet.code}</code> | Control:{' '}
                {currentSet.control_type ?? '—'}
              </span>
            </div>
            <Badge variant="info">{(currentSet.items || []).length} Options</Badge>
          </div>

          {/* The table scrolls sideways inside the card on phones. */}
          <div className="min-w-0 overflow-x-auto">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="bg-raised text-left text-ink-700">
                  <th className="px-4 py-3">Sort</th>
                  <th className="px-4 py-3">Code</th>
                  <th className="px-4 py-3">Label</th>
                  <th className="px-4 py-3">Allowed Status</th>
                  <th className="px-4 py-3">System Behavior</th>
                  <th className="px-4 py-3">Active</th>
                  <th className="px-4 py-3">Rule Text</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {(currentSet.items || []).length === 0 ? (
                  <tr>
                    <td colSpan={8} className="p-8 text-center text-foreground-muted">
                      No option items configured for this set yet.
                    </td>
                  </tr>
                ) : (
                  (currentSet.items || [])
                    .sort((a, b) => a.sort_order - b.sort_order)
                    .map((item) => (
                      <tr
                        key={item.id}
                        className={cn('border-b border-border', !item.is_active && 'bg-raised')}
                      >
                        <td className="px-4 py-3 tabular-nums text-foreground-muted">
                          {item.sort_order}
                        </td>
                        <td className="px-4 py-3">
                          <code className="font-mono font-semibold text-ink-900">{item.code}</code>
                        </td>
                        <td className="px-4 py-3 font-medium text-ink-900">{item.label}</td>
                        <td className="px-4 py-3">
                          {item.allowed_status === 'YES' && <Badge variant="success">YES</Badge>}
                          {item.allowed_status === 'NO' && <Badge variant="danger">NO</Badge>}
                          {item.allowed_status === 'CONDITIONAL' && (
                            <Badge variant="warning">CONDITIONAL</Badge>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <Badge
                            variant={
                              item.system_behavior === 'HAZARD'
                                ? 'danger'
                                : item.system_behavior === 'REJECT_HOLD' ||
                                    item.system_behavior === 'REJECT_RECORD'
                                  ? 'warning'
                                  : 'neutral'
                            }
                          >
                            {item.system_behavior ?? '—'}
                          </Badge>
                        </td>
                        <td className="px-4 py-3">
                          {item.is_active ? (
                            <span className="font-semibold text-success-fg">Active</span>
                          ) : (
                            <span className="font-medium text-ink-700">Inactive</span>
                          )}
                        </td>
                        <td
                          className={cn(
                            'max-w-[220px] truncate px-4 py-3',
                            item.rule_text ? 'text-warning-fg' : 'text-foreground-muted',
                          )}
                        >
                          {item.rule_text || '—'}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              handleEditClick(item);
                            }}
                          >
                            Edit
                          </Button>
                        </td>
                      </tr>
                    ))
                )}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* Edit Option Item Modal (data entry: a backdrop click does not discard edits) */}
      {editingItem && (
        <Modal
          isOpen={isEditModalOpen}
          onClose={() => {
            setIsEditModalOpen(false);
          }}
          title={`Edit Option: ${editingItem.code}`}
          closeOnBackdrop={false}
          footer={
            <>
              <Button
                variant="outline"
                size="md"
                onClick={() => {
                  setIsEditModalOpen(false);
                }}
                disabled={isSubmitting}
              >
                Cancel
              </Button>
              <Button
                variant="primary"
                size="md"
                onClick={() => {
                  void handleSaveEdit();
                }}
                isLoading={isSubmitting}
              >
                Save Changes
              </Button>
            </>
          }
        >
          {modalError && (
            <Callout tone="danger" className="mb-4">
              {modalError}
            </Callout>
          )}

          <div className="flex flex-col gap-4">
            <Field label="Option Code (Immutable after creation):">
              {(control) => <Input {...control} value={editingItem.code} disabled />}
            </Field>

            <Field label="Label:">
              {(control) => (
                <Input
                  {...control}
                  value={editingItem.label}
                  onChange={(e) => {
                    setEditingItem({ ...editingItem, label: e.target.value });
                  }}
                />
              )}
            </Field>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Sort Order:">
                {(control) => (
                  <Input
                    {...control}
                    type="number"
                    value={editingItem.sort_order}
                    onChange={(e) => {
                      setEditingItem({
                        ...editingItem,
                        sort_order: parseInt(e.target.value, 10) || 0,
                      });
                    }}
                  />
                )}
              </Field>

              <Field label="System Behavior:">
                {(control) => (
                  <Select
                    {...control}
                    options={BEHAVIOR_OPTIONS}
                    value={editingItem.system_behavior ?? ''}
                    onChange={(e) => {
                      setEditingItem({
                        ...editingItem,
                        system_behavior: toBehavior(e.target.value),
                      });
                    }}
                  />
                )}
              </Field>
            </div>

            <div className="flex flex-col gap-1">
              <Field label="Allowed Status:">
                {(control) => (
                  <Select
                    {...control}
                    options={[
                      {
                        value: 'YES',
                        label: 'YES (Allowed)',
                        disabled: editingItem.system_behavior === 'HAZARD',
                      },
                      { value: 'NO', label: 'NO (Not Allowed)' },
                      { value: 'CONDITIONAL', label: 'CONDITIONAL (Allowed under conditions)' },
                    ]}
                    value={editingItem.allowed_status}
                    onChange={(e) => {
                      setEditingItem({
                        ...editingItem,
                        allowed_status: e.target.value as AllowedStatus,
                      });
                    }}
                  />
                )}
              </Field>
              {editingItem.system_behavior === 'HAZARD' && (
                <p className="m-0 text-xs text-danger-fg">
                  System behavior HAZARD strictly forbids allowed_status = YES.
                </p>
              )}
            </div>

            {requiresReason && (
              <div className="rounded-control border border-warning-border bg-warning-soft p-3 [&_label]:text-warning-fg">
                <Field
                  label={`Mandatory Audit Reason (Status change NO → ${editingItem.allowed_status}):`}
                >
                  {(control) => (
                    <Textarea
                      {...control}
                      value={reason}
                      onChange={(e) => {
                        setReason(e.target.value);
                      }}
                      placeholder="Enter business justification for overriding the disallowed status..."
                      rows={2}
                    />
                  )}
                </Field>
              </div>
            )}

            <Field label="Rule Text (Displayed as helper in forms):">
              {(control) => (
                <Textarea
                  {...control}
                  value={editingItem.rule_text || ''}
                  onChange={(e) => {
                    setEditingItem({ ...editingItem, rule_text: e.target.value });
                  }}
                  rows={2}
                />
              )}
            </Field>

            <Field label="Next Action Text:">
              {(control) => (
                <Input
                  {...control}
                  value={editingItem.next_action_text || ''}
                  onChange={(e) => {
                    setEditingItem({ ...editingItem, next_action_text: e.target.value });
                  }}
                />
              )}
            </Field>

            <div>
              <Checkbox
                id="edit-item-active"
                label="Option is Active (Deactivation hides from new entries only)"
                checked={editingItem.is_active}
                onChange={(e) => {
                  setEditingItem({ ...editingItem, is_active: e.target.checked });
                }}
              />
            </div>
          </div>
        </Modal>
      )}

      {/* Add New Option Item Modal (data entry: a backdrop click does not discard input) */}
      <Modal
        isOpen={isAddModalOpen}
        onClose={() => {
          setIsAddModalOpen(false);
        }}
        title={`Add Option to ${currentSet?.name || 'Set'}`}
        closeOnBackdrop={false}
        footer={
          <>
            <Button
              variant="outline"
              size="md"
              onClick={() => {
                setIsAddModalOpen(false);
              }}
              disabled={isSubmitting}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              size="md"
              onClick={() => {
                void handleSaveNew();
              }}
              isLoading={isSubmitting}
            >
              Create Option
            </Button>
          </>
        }
      >
        {modalError && (
          <Callout tone="danger" className="mb-4">
            {modalError}
          </Callout>
        )}

        <div className="flex flex-col gap-4">
          <Field label="Option Code (e.g. DIRECT_TRUCK, BATTERY):">
            {(control) => (
              <Input
                {...control}
                value={newItem.code}
                onChange={(e) => {
                  setNewItem({ ...newItem, code: e.target.value.toUpperCase() });
                }}
                placeholder="UNIQUE_CODE"
              />
            )}
          </Field>

          <Field label="Label:">
            {(control) => (
              <Input
                {...control}
                value={newItem.label}
                onChange={(e) => {
                  setNewItem({ ...newItem, label: e.target.value });
                }}
                placeholder="User-facing display name"
              />
            )}
          </Field>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Sort Order:">
              {(control) => (
                <Input
                  {...control}
                  type="number"
                  value={newItem.sort_order}
                  onChange={(e) => {
                    setNewItem({
                      ...newItem,
                      sort_order: parseInt(e.target.value, 10) || 0,
                    });
                  }}
                />
              )}
            </Field>

            <Field label="System Behavior:">
              {(control) => (
                <Select
                  {...control}
                  options={BEHAVIOR_OPTIONS}
                  value={newItem.system_behavior ?? ''}
                  onChange={(e) => {
                    setNewItem({
                      ...newItem,
                      system_behavior: toBehavior(e.target.value),
                    });
                  }}
                />
              )}
            </Field>
          </div>

          <Field label="Allowed Status:">
            {(control) => (
              <Select
                {...control}
                options={[
                  {
                    value: 'YES',
                    label: 'YES (Allowed)',
                    disabled: newItem.system_behavior === 'HAZARD',
                  },
                  { value: 'NO', label: 'NO (Disallowed)' },
                  { value: 'CONDITIONAL', label: 'CONDITIONAL' },
                ]}
                value={newItem.allowed_status}
                onChange={(e) => {
                  setNewItem({
                    ...newItem,
                    allowed_status: e.target.value as AllowedStatus,
                  });
                }}
              />
            )}
          </Field>

          <Field label="Rule Text:">
            {(control) => (
              <Textarea
                {...control}
                value={newItem.rule_text}
                onChange={(e) => {
                  setNewItem({ ...newItem, rule_text: e.target.value });
                }}
                rows={2}
              />
            )}
          </Field>
        </div>
      </Modal>
    </PageFrame>
  );
};
