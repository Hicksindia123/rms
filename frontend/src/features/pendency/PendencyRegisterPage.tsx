import { useCallback, useState } from 'react';
import { AlertCircle, Clock, ExternalLink, Filter, Search } from 'lucide-react';

import { PageHeader, RegisterLayout } from '@/components/erp';
import {
  Badge,
  Button,
  Callout,
  ErrorState,
  Input,
  LoadingState,
  Modal,
  Textarea,
} from '@/components/ui';
import { useAuth } from '@/features/auth/useAuth';
import { useApiQuery } from '@/hooks/useApiQuery';
import { ApiError } from '@/lib/api/client';
import { pendencyApi } from './api';
import { PendencyResolutionNote, PendencyRowCard } from './PendencyRowCard';
import { ResolutionActionSelect } from './ResolutionActionSelect';
import type { ClearPendencyRequest, PendencyItem } from './types';

interface Props {
  onOpenGs: (gsId: string) => void;
}

export function PendencyRegisterPage({ onOpenGs }: Props) {
  const { me } = useAuth();
  const [statusFilter, setStatusFilter] = useState<'OPEN' | 'CLEARED' | 'ALL'>('OPEN');
  const [searchQuery, setSearchQuery] = useState('');

  const fetcher = useCallback(() => {
    const params: { status?: string } = {};
    if (statusFilter !== 'ALL') {
      params.status = statusFilter;
    }
    return pendencyApi.listPendencies(params);
  }, [statusFilter]);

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
    } catch (err: unknown) {
      // CLAUDE.md j/h: log with context and surface the request id with the message.
      console.error('Clear pendency failed', { pendencyId: selectedPendency.id, err });
      const message = err instanceof Error ? err.message : 'Failed to clear pendency.';
      const rid = err instanceof ApiError ? err.requestId : null;
      setSubmitError(rid ? `${message} (Request ID: ${rid})` : message);
    } finally {
      setSubmitting(false);
    }
  };

  const filteredItems = (pendencies || []).filter((p) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return (
      p.gs_no.toLowerCase().includes(q) ||
      p.party_name.toLowerCase().includes(q) ||
      (p.product_name && p.product_name.toLowerCase().includes(q)) ||
      p.reason.toLowerCase().includes(q)
    );
  });

  return (
    <RegisterLayout
      header={
        <PageHeader
          title="Pendency (BP) Register"
          subtitle="Items held in technical or commercial review (Branch Pending)"
          icon={<Clock size={20} aria-hidden="true" />}
        />
      }
      toolbar={
        <div className="flex flex-wrap items-center gap-3 rounded-card border border-border bg-surface px-4 py-3 shadow-xs">
          <div className="relative min-w-0 flex-[1_1_15rem] [&_.input]:pl-9">
            <Input
              id="pendency-search"
              type="search"
              aria-label="Search by GS no., party, or product"
              placeholder="Search GS, party, or product…"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
              }}
            />
            <Search
              size={16}
              aria-hidden="true"
              className="pointer-events-none absolute left-3 top-3 text-foreground-muted"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Filter size={16} aria-hidden="true" className="text-foreground-muted" />
            <span className="text-sm font-semibold text-ink-800">Status:</span>
            <div className="flex flex-wrap gap-1">
              {(['OPEN', 'CLEARED', 'ALL'] as const).map((st) => (
                <Button
                  key={st}
                  type="button"
                  variant={statusFilter === st ? 'primary' : 'outline'}
                  size="sm"
                  aria-pressed={statusFilter === st}
                  onClick={() => {
                    setStatusFilter(st);
                  }}
                >
                  {st}
                </Button>
              ))}
            </div>
          </div>
        </div>
      }
    >
      {loading && !pendencies ? (
        <LoadingState label="Loading pendency register…" />
      ) : error ? (
        <ErrorState error={error} onRetry={reload} title="Failed to load register" />
      ) : filteredItems.length === 0 ? (
        <div className="rounded-card border border-border bg-surface px-4 py-12 text-center">
          <Clock size={36} aria-hidden="true" className="mx-auto mb-2 text-foreground-muted" />
          <h3 className="m-0 text-base font-semibold text-ink-950">No Pendencies Found</h3>
          <p className="m-0 mt-1 text-sm text-foreground-muted">
            {searchQuery
              ? 'No items match your search term.'
              : `There are no ${statusFilter.toLowerCase()} pendencies at this time.`}
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {filteredItems.map((p) => {
            const isOpen = p.status === 'OPEN';
            return (
              <PendencyRowCard
                key={p.id}
                data-testid="pendency-row"
                actions={
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        onOpenGs(p.gs_id);
                      }}
                    >
                      View Goods Slip
                    </Button>
                    {isOpen && canClearItem(p) ? (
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
                    ) : null}
                  </>
                }
              >
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      onOpenGs(p.gs_id);
                    }}
                    className="inline-flex min-h-[44px] items-center gap-1 break-all rounded-control text-left font-mono text-base font-bold text-brand-700 hover:underline focus-visible:shadow-focus focus-visible:outline-none"
                  >
                    {p.gs_no}
                    <ExternalLink size={14} aria-hidden="true" className="shrink-0" />
                  </button>
                  <Badge variant={isOpen ? 'warning' : 'success'}>
                    {isOpen ? 'PENDING (BP)' : 'CLEARED'}
                  </Badge>
                  {p.blocks_gs && isOpen ? (
                    <Badge variant="danger">Blocks GS Transition</Badge>
                  ) : null}
                </div>

                <div className="break-words text-sm text-ink-900">
                  <strong>Party:</strong> {p.party_name}
                </div>

                <div className="break-words text-sm text-ink-800">
                  <strong>Item:</strong>{' '}
                  {p.product_name || (p.line_no ? `Line #${String(p.line_no)}` : 'Line —')}{' '}
                  <span className="font-semibold tabular-nums">(Held Qty: {p.qty})</span>
                </div>

                <div className="break-words text-sm text-ink-700">
                  <strong>Reason:</strong> {p.reason}
                  {p.sent_to ? (
                    <span>
                      {' '}
                      &bull; <strong>Sent To:</strong> {p.sent_to}
                    </span>
                  ) : null}
                </div>

                <div className="text-xs text-foreground-muted">
                  Opened by <strong>{p.opened_by_name}</strong> on{' '}
                  {new Date(p.opened_at).toLocaleDateString()} &bull; Age: {p.age_days} day
                  {p.age_days === 1 ? '' : 's'} ({p.age_hours % 24}h)
                </div>

                {!isOpen && p.cleared_at ? (
                  <PendencyResolutionNote>
                    <div>
                      <strong>Resolved to:</strong>{' '}
                      <Badge variant="info">{p.resolution_action || 'RESOLVED'}</Badge> by{' '}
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
      )}

      {/* Clear Modal */}
      {selectedPendency ? (
        <Modal
          title={`Clear Pendency: ${selectedPendency.gs_no} — ${selectedPendency.product_name || (selectedPendency.line_no ? `Line #${String(selectedPendency.line_no)}` : 'Line —')}`}
          isOpen={true}
          onClose={() => {
            if (!submitting) setSelectedPendency(null);
          }}
        >
          <div className="flex flex-col gap-4">
            <p className="m-0 text-sm text-ink-700">
              Clearing releases <strong>{selectedPendency.qty}</strong> piece(s) from{' '}
              <code>PENDING_HOLD</code> back to active stock staging and updates the RM segregation
              revision.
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
                htmlFor="pendency-reg-resolution-action"
                className="mb-1 block text-sm font-semibold text-ink-800"
              >
                Resolution Action <span className="text-danger-fg">*</span>
              </label>
              <ResolutionActionSelect
                id="pendency-reg-resolution-action"
                gsId={selectedPendency.gs_id}
                value={resolutionAction}
                onChange={setResolutionAction}
              />
            </div>

            <div>
              <label
                htmlFor="pendency-reg-clearance-notes"
                className="mb-1 block text-sm font-semibold text-ink-800"
              >
                Clearance Notes / Reason <span className="text-danger-fg">*</span>
              </label>
              <Textarea
                id="pendency-reg-clearance-notes"
                placeholder="e.g. Technical review complete; replaced by factory."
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
    </RegisterLayout>
  );
}
