import { useCallback, useState } from 'react';
import { AlertCircle, CheckCircle2, Clock } from 'lucide-react';

import { Badge, Button, Callout, ErrorState, LoadingState, Modal, Textarea } from '@/components/ui';
import { useAuth } from '@/features/auth/useAuth';
import { useApiQuery } from '@/hooks/useApiQuery';
import { ApiError } from '@/lib/api/client';
import { pendencyApi } from './api';
import { PendencyResolutionNote, PendencyRowCard } from './PendencyRowCard';
import { ResolutionActionSelect } from './ResolutionActionSelect';
import type { ClearPendencyRequest, PendencyItem } from './types';

interface Props {
  gsId: string;
  onCleared?: () => void;
}

export function PendencyTab({ gsId, onCleared }: Props) {
  const { me } = useAuth();
  const fetcher = useCallback(() => pendencyApi.listPendencies({ gs_id: gsId }), [gsId]);
  const { data: pendencies, error, loading, reload } = useApiQuery<PendencyItem[]>(fetcher);

  const [selectedPendency, setSelectedPendency] = useState<PendencyItem | null>(null);
  const [resolutionAction, setResolutionAction] = useState('SEND_REPAIRED');
  const [clearNotes, setClearNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const canClearItem = (item: PendencyItem) => {
    if (item.status !== 'OPEN') return false;
    const isRM =
      !!me && (me.profile.is_super_admin || me.roles.some((r) => r.code === 'REPLACEMENT_MANAGER'));
    const isOpener = !!me && item.opened_by === me.profile.id;
    return isRM || isOpener;
  };

  const handleOpenClearModal = (item: PendencyItem) => {
    setSelectedPendency(item);
    setResolutionAction('SEND_REPAIRED');
    setClearNotes('');
    setSubmitError(null);
  };

  const handleConfirmClear = async () => {
    if (!selectedPendency) return;
    if (!clearNotes.trim()) {
      setSubmitError('Please enter notes or explanation for clearing this pendency.');
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    try {
      const payload: ClearPendencyRequest = {
        resolution_action: resolutionAction,
        notes: clearNotes.trim(),
      };
      await pendencyApi.clearPendency(selectedPendency.id, payload);
      setSelectedPendency(null);
      reload();
      onCleared?.();
    } catch (err: unknown) {
      // CLAUDE.md j/h: log with context and surface the request id with the message.
      console.error('Clear pendency failed', { gsId, pendencyId: selectedPendency.id, err });
      const message = err instanceof Error ? err.message : 'Failed to clear pendency.';
      const rid = err instanceof ApiError ? err.requestId : null;
      setSubmitError(rid ? `${message} (Request ID: ${rid})` : message);
    } finally {
      setSubmitting(false);
    }
  };

  if (loading && !pendencies) {
    return <LoadingState label="Loading pendencies…" />;
  }

  if (error) {
    return <ErrorState error={error} onRetry={reload} title="Failed to load pendencies" />;
  }

  if (!pendencies || pendencies.length === 0) {
    return (
      <div className="px-4 py-10 text-center text-foreground-muted">
        <CheckCircle2 size={36} aria-hidden="true" className="mx-auto mb-2 text-success" />
        <h3 className="m-0 text-base font-semibold text-ink-950">No Pendencies</h3>
        <p className="m-0 mt-1 text-sm">
          No items have been held in Pending (BP) for this Goods Slip.
        </p>
      </div>
    );
  }

  const openCount = pendencies.filter((p) => p.status === 'OPEN').length;

  return (
    <div className="flex flex-col gap-4">
      {openCount > 0 ? (
        <div className="flex items-center gap-3 rounded-card border border-pending-border bg-pending-soft px-4 py-3 text-sm text-pending-fg">
          <Clock size={18} aria-hidden="true" className="shrink-0" />
          <div className="min-w-0">
            <strong>
              {openCount} Open Pendenc{openCount === 1 ? 'y' : 'ies'} (BP)
            </strong>
            <p className="m-0 text-sm">
              Pending pieces are physically held in segregation. Clear them once technical review or
              repair decision is reached.
            </p>
          </div>
        </div>
      ) : null}

      <div className="flex flex-col gap-3">
        {pendencies.map((p) => {
          const isOpen = p.status === 'OPEN';
          return (
            <PendencyRowCard
              key={p.id}
              actions={
                isOpen && canClearItem(p) ? (
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    onClick={() => {
                      handleOpenClearModal(p);
                    }}
                  >
                    Clear Pendency
                  </Button>
                ) : null
              }
            >
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={isOpen ? 'warning' : 'success'}>
                  {isOpen ? 'PENDING (BP)' : 'CLEARED'}
                </Badge>
                {p.blocks_gs && isOpen ? (
                  <Badge variant="danger">Blocks GS Transition</Badge>
                ) : null}
                <strong className="break-words text-body text-ink-950">
                  {p.product_name || (p.line_no ? `Line #${String(p.line_no)}` : 'Line —')}
                </strong>
                <span className="text-sm text-foreground-muted">
                  (Qty: <strong className="tabular-nums">{p.qty}</strong>)
                </span>
              </div>

              <div className="mt-1 break-words text-sm text-ink-800">
                <strong>Reason:</strong> {p.reason}
              </div>
              {p.sent_to ? (
                <div className="break-words text-sm text-foreground-muted">
                  <strong>Sent To:</strong> {p.sent_to}
                </div>
              ) : null}

              <div className="mt-1 text-xs text-foreground-muted">
                Opened by <strong>{p.opened_by_name}</strong> on{' '}
                {new Date(p.opened_at).toLocaleDateString()} (Age: {p.age_days}d {p.age_hours % 24}
                h)
              </div>

              {!isOpen && p.cleared_at ? (
                <PendencyResolutionNote>
                  <div>
                    <strong>Resolution:</strong> {p.resolution_action || 'RESOLVED'} by{' '}
                    <strong>{p.cleared_by_name}</strong> on{' '}
                    {new Date(p.cleared_at).toLocaleDateString()}
                  </div>
                  {p.clearance_notes ? (
                    <div className="mt-1 text-ink-700">
                      <em>"{p.clearance_notes}"</em>
                    </div>
                  ) : null}
                </PendencyResolutionNote>
              ) : null}
            </PendencyRowCard>
          );
        })}
      </div>

      {/* Clear Modal */}
      {selectedPendency ? (
        <Modal
          title={`Clear Pendency: ${selectedPendency.product_name || (selectedPendency.line_no ? `Line #${String(selectedPendency.line_no)}` : 'Line —')}`}
          isOpen={true}
          onClose={() => {
            if (!submitting) setSelectedPendency(null);
          }}
        >
          <div className="flex flex-col gap-4">
            <p className="m-0 text-sm text-ink-700">
              Clearing this pendency releases <strong>{selectedPendency.qty}</strong> piece(s) from{' '}
              <code>PENDING_HOLD</code> back to inventory staging and re-assigns them to the chosen
              action.
            </p>

            {submitError ? (
              <Callout
                tone="danger"
                role="alert"
                icon={<AlertCircle size={16} aria-hidden="true" />}
              >
                <span>{submitError}</span>
              </Callout>
            ) : null}

            <div>
              <label
                htmlFor="pendency-resolution-action"
                className="mb-1 block text-sm font-semibold text-ink-800"
              >
                Resolution Action <span className="text-danger-fg">*</span>
              </label>
              <ResolutionActionSelect
                id="pendency-resolution-action"
                gsId={gsId}
                value={resolutionAction}
                onChange={setResolutionAction}
              />
            </div>

            <div>
              <label
                htmlFor="pendency-clearance-notes"
                className="mb-1 block text-sm font-semibold text-ink-800"
              >
                Clearance Notes / Reason <span className="text-danger-fg">*</span>
              </label>
              <Textarea
                id="pendency-clearance-notes"
                placeholder="e.g. Repaired in-house, ready to send repaired to customer."
                value={clearNotes}
                onChange={(e) => {
                  setClearNotes(e.target.value);
                }}
                rows={3}
              />
            </div>

            <div className="mt-2 flex flex-wrap justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                disabled={submitting}
                onClick={() => {
                  setSelectedPendency(null);
                }}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="primary"
                disabled={submitting}
                onClick={() => {
                  void handleConfirmClear();
                }}
              >
                {submitting ? 'Clearing…' : 'Confirm Clearance'}
              </Button>
            </div>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
