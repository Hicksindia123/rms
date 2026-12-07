import { useCallback, useState } from 'react';
import { Bookmark } from 'lucide-react';
import { Button, ErrorState, Field, Input, Modal, Select } from '@/components/ui';
import { toApiError, type ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/hooks/useApiQuery';
import { viewsApi, type SavedView, type SavedViewIn } from './api';

interface SavedViewSelectorProps {
  resourceCode: string;
  currentFilters: Record<string, unknown>;
  onSelectView: (view: SavedView) => void;
  selectedViewId?: string | null;
}

export function SavedViewSelector({
  resourceCode,
  currentFilters,
  onSelectView,
  selectedViewId,
}: SavedViewSelectorProps) {
  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const [newViewName, setNewViewName] = useState('');
  const [isDefault, setIsDefault] = useState(false);
  const [saving, setSaving] = useState(false);

  // A failed load leaves the list empty (only "Default View"), as before.
  const fetchViews = useCallback(() => viewsApi.fetchSavedViews(resourceCode), [resourceCode]);
  const { data: viewsData, setData: setViews } = useApiQuery(fetchViews);
  const views: SavedView[] = viewsData ?? [];

  const [failure, setFailure] = useState<ApiError | null>(null);

  const handleCreate = async () => {
    if (!newViewName.trim()) return;
    setSaving(true);
    setFailure(null);
    try {
      const payload: SavedViewIn = {
        resource_code: resourceCode,
        name: newViewName.trim(),
        filters: currentFilters,
        is_default: isDefault,
      };
      const created = await viewsApi.createSavedView(payload);
      setSaveModalOpen(false);
      setNewViewName('');
      setIsDefault(false);
      setViews(await viewsApi.fetchSavedViews(resourceCode));
      onSelectView(created);
    } catch (err) {
      // CLAUDE.md j: no swallowed errors — log with context and show it (with the request id).
      console.error(`[views] saving a view preset for ${resourceCode} failed`, err);
      setFailure(toApiError(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select
        aria-label="Saved view"
        className="min-w-[150px] text-sm"
        value={selectedViewId || ''}
        placeholder="Default View"
        options={views.map((v) => ({ value: v.id, label: `${v.name} ${v.is_default ? '★' : ''}` }))}
        onChange={(e) => {
          const v = views.find((item) => item.id === e.target.value);
          if (v) onSelectView(v);
        }}
      />

      <Button
        variant="secondary"
        size="sm"
        onClick={() => {
          setSaveModalOpen(true);
        }}
        title="Save current filters as a view preset"
        leftIcon={<Bookmark size={14} aria-hidden="true" />}
      >
        Save View
      </Button>

      {saveModalOpen && (
        <Modal
          isOpen={true}
          onClose={() => {
            setSaveModalOpen(false);
          }}
          title="Save Current View Preset"
        >
          <div className="flex flex-col gap-4">
            <Field label="View Name">
              {(control) => (
                <Input
                  {...control}
                  type="text"
                  placeholder="e.g. Inward Pendencies, High Value Returns..."
                  value={newViewName}
                  onChange={(e) => {
                    setNewViewName(e.target.value);
                  }}
                  autoFocus
                />
              )}
            </Field>

            <label className="flex min-h-[44px] cursor-pointer items-center gap-2 text-sm text-ink-800">
              <input
                type="checkbox"
                checked={isDefault}
                onChange={(e) => {
                  setIsDefault(e.target.checked);
                }}
              />
              <span>Set as my default view for this page</span>
            </label>

            {failure ? <ErrorState error={failure} title="View not saved" /> : null}

            <div className="mt-2 flex flex-wrap justify-end gap-2">
              <Button
                variant="secondary"
                onClick={() => {
                  setSaveModalOpen(false);
                }}
              >
                Cancel
              </Button>
              <Button
                onClick={() => {
                  void handleCreate();
                }}
                isLoading={saving}
                disabled={!newViewName.trim()}
              >
                Save Preset
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
