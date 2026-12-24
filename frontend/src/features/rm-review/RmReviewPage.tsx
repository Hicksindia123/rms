import { useCallback, useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  FileCheck,
  FileText,
  History,
  Package,
  Printer,
  RotateCcw,
  Video,
} from 'lucide-react';

import { PageHeader, WorkspaceLayout } from '@/components/erp';
import {
  Badge,
  Button,
  Callout,
  Card,
  ErrorState,
  KeyValueGrid,
  LoadingState,
  Modal,
  Textarea,
} from '@/components/ui';
import { StatusChip } from '@/features/goods-slips/display';
import { formatDateTime } from '@/features/goods-slips/format';
import { newIdempotencyKey } from '@/features/itemization/api';
import { useApiQuery } from '@/hooks/useApiQuery';
import { toApiError, type ApiError } from '@/lib/api/client';
import { cn } from '@/lib/utils';

import { rmReviewApi } from './api';
import type { RmApproveResult, RmReviewData } from './types';
import { expiryText } from '@/features/itemization/expiry';

// External evidence link: 44 px tall touch target.
const LINK =
  'inline-flex min-h-[44px] shrink-0 items-center gap-1 text-sm font-medium text-brand-600 hover:text-brand-700';

interface Props {
  gsId: string;
  onBack: () => void;
  onOpenTransfer?: (transferId: string) => void;
}

/** Legacy RM Review (DEC-54) for GSs still in RM_REVIEW: read view, send back, approve. The RM's
 * edits were retired by DEC-64 (Q9); changes after the categorisation lock are made by Super Admin
 * / Management on the item screen. */
export function RmReviewPage({ gsId, onBack, onOpenTransfer }: Props) {
  const fetchReviewData = useCallback(() => rmReviewApi.getReviewData(gsId), [gsId]);
  const { data, error, loading, reload: loadData } = useApiQuery<RmReviewData>(fetchReviewData);

  // Send Back modal state
  const [sendBackOpen, setSendBackOpen] = useState(false);
  const [sendBackRemarks, setSendBackRemarks] = useState('');
  const [sendingBack, setSendingBack] = useState(false);
  const [sendBackError, setSendBackError] = useState<ApiError | null>(null);

  // Approve state
  const [approveOpen, setApproveOpen] = useState(false);
  const [approveRemarks, setApproveRemarks] = useState('');
  const [approving, setApproving] = useState(false);
  const [approveError, setApproveError] = useState<ApiError | null>(null);
  const [approveResult, setApproveResult] = useState<RmApproveResult | null>(null);

  // Show revisions accordion
  const [showRevisions, setShowRevisions] = useState(false);

  if (loading && !data) return <LoadingState />;
  if (error) return <ErrorState error={error} onRetry={loadData} />;
  if (!data) return null;

  const gs = data.goods_slip;
  // DEC-54: After approval (or once transfer slip exists): read-only
  const transferIdToOpen = data.transfer_slip?.id || approveResult?.transfer_id;
  const isReviewable = data.can_review && gs.status === 'RM_REVIEW' && !data.transfer_slip;

  const handleSendBack = async () => {
    if (sendBackRemarks.trim().length < 3) {
      setSendBackError({
        message: 'A remark of at least 3 characters is required to send back',
      } as ApiError);
      return;
    }
    try {
      setSendingBack(true);
      setSendBackError(null);
      await rmReviewApi.sendBack(gsId, { remarks: sendBackRemarks.trim() }, newIdempotencyKey());
      setSendBackOpen(false);
      loadData();
    } catch (err) {
      setSendBackError(toApiError(err));
    } finally {
      setSendingBack(false);
    }
  };

  const handleApprove = async () => {
    try {
      setApproving(true);
      setApproveError(null);
      const res = await rmReviewApi.approve(
        gsId,
        { remarks: approveRemarks.trim() || null },
        newIdempotencyKey(),
      );
      setApproveResult(res);
      setApproveOpen(false);
      loadData();
    } catch (err) {
      setApproveError(toApiError(err));
    } finally {
      setApproving(false);
    }
  };

  // Archetype F (guided workspace, DEC-79 §5): task (items + audit trail) with the evidence
  // (documents, carton videos) in the context column; it moves under the task on phones.
  return (
    <WorkspaceLayout
      testId="rm-review-workspace"
      asideLabel="Evidence"
      header={
        <PageHeader
          back={{ label: 'Back', onClick: onBack }}
          title={<>RM Review: {gs.gs_no}</>}
          meta={<StatusChip status={gs.status} />}
          actions={
            isReviewable ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  leftIcon={<RotateCcw size={16} aria-hidden="true" />}
                  onClick={() => {
                    setSendBackRemarks('');
                    setSendBackError(null);
                    setSendBackOpen(true);
                  }}
                >
                  Send Back
                </Button>

                <Button
                  type="button"
                  variant="primary"
                  disabled={!data.all_conserved}
                  leftIcon={<CheckCircle2 size={16} aria-hidden="true" />}
                  onClick={() => {
                    setApproveRemarks('');
                    setApproveError(null);
                    setApproveOpen(true);
                  }}
                >
                  Approve &amp; Handover
                </Button>
              </>
            ) : undefined
          }
        />
      }
      notice={
        <>
          {/* Goods slip summary */}
          <Card className="p-4 sm:p-5">
            <KeyValueGrid
              cols={4}
              items={[
                { label: 'Party', value: <strong>{gs.party_name || 'N/A'}</strong> },
                { label: 'Station', value: <strong>{gs.station_name || 'N/A'}</strong> },
                { label: 'Transporter', value: <strong>{gs.transporter_name || 'N/A'}</strong> },
                { label: 'Docket', value: <strong>{gs.docket_no || 'N/A'}</strong>, mono: true },
                {
                  label: 'Counted By',
                  value: <strong>{gs.counted_by_name || 'Inward Verifier'}</strong>,
                },
                { label: 'Cartons', value: <strong>{gs.carton_count}</strong> },
                { label: 'Inwarded', value: formatDateTime(gs.created_at) },
              ]}
            />
          </Card>

          {/* Transfer Slip Note Banner (if approved or transfer exists) */}
          {(data.transfer_slip || approveResult) && (
            <Callout
              role="status"
              tone="success"
              icon={<FileCheck size={20} aria-hidden="true" />}
              title={
                <>
                  Transfer Slip Auto-Generated:{' '}
                  {approveResult?.transfer_no || data.transfer_slip?.transfer_no}
                </>
              }
              actions={
                onOpenTransfer && transferIdToOpen ? (
                  <Button
                    type="button"
                    variant="outline"
                    leftIcon={<Printer size={16} aria-hidden="true" />}
                    onClick={() => {
                      onOpenTransfer(transferIdToOpen);
                    }}
                  >
                    Print Transfer Note
                  </Button>
                ) : undefined
              }
            >
              Goods handed to <strong>INTERMEDIATE_STORE</strong> (Total Qty:{' '}
              {data.transfer_slip?.total_qty || 'All lines'}) &bull; Status:{' '}
              <Badge variant="success">{data.transfer_slip?.status || 'INITIATED'}</Badge>
            </Callout>
          )}
        </>
      }
      aside={
        <>
          {/* Documents */}
          <Card className="p-4">
            <h3 className="m-0 mb-3 flex items-center gap-2 font-display text-body font-semibold text-ink-950">
              <FileText size={18} aria-hidden="true" className="shrink-0 text-brand-600" />
              Uploaded Documents ({data.documents.length})
            </h3>
            {data.documents.length === 0 ? (
              <p className="m-0 text-sm text-foreground-muted">No documents uploaded.</p>
            ) : (
              <div className="flex flex-col gap-2">
                {data.documents.map((doc) => (
                  <div
                    key={doc.id}
                    className="flex items-center justify-between gap-2 rounded-control border border-border bg-raised px-3 py-2"
                  >
                    <div className="min-w-0 break-words">
                      <div className="text-sm font-semibold text-ink-900">
                        {doc.document_type} {doc.document_number ? `(${doc.document_number})` : ''}
                      </div>
                      {doc.file_name && (
                        <div className="text-xs text-foreground-muted">{doc.file_name}</div>
                      )}
                    </div>
                    {doc.file_url ? (
                      <a
                        href={doc.file_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={LINK}
                      >
                        View <ExternalLink size={14} aria-hidden="true" />
                      </a>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </Card>

          {/* Carton Videos */}
          <Card className="p-4">
            <h3 className="m-0 mb-3 flex items-center gap-2 font-display text-body font-semibold text-ink-950">
              <Video size={18} aria-hidden="true" className="shrink-0 text-brand-600" />
              Carton Opening Videos ({data.carton_videos.length})
            </h3>
            {data.carton_videos.length === 0 ? (
              <p className="m-0 text-sm text-foreground-muted">No carton videos uploaded.</p>
            ) : (
              <div className="flex flex-col gap-2">
                {data.carton_videos.map((vid) => (
                  <div
                    key={vid.id}
                    className="flex items-center justify-between gap-2 rounded-control border border-border bg-raised px-3 py-2"
                  >
                    <div className="min-w-0 break-words">
                      <div className="text-sm font-semibold text-ink-900">
                        Carton #{vid.carton_no || '1'} Video
                      </div>
                      <div className="text-xs text-foreground-muted">{vid.file_name}</div>
                    </div>
                    {vid.file_url ? (
                      <a
                        href={vid.file_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={LINK}
                      >
                        Play <ExternalLink size={14} aria-hidden="true" />
                      </a>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </Card>
        </>
      }
    >
      {/* Items & Categorisation Table */}
      <Card className="p-4 sm:p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h2 className="m-0 flex items-center gap-2 font-display text-h3 font-semibold text-ink-950">
            <Package size={20} aria-hidden="true" className="shrink-0 text-brand-600" />
            Counted Items &amp; Categorisation Breakdown
          </h2>
          <div className="flex flex-wrap items-center gap-3">
            {data.all_conserved ? (
              <Badge variant="success">All lines conserved</Badge>
            ) : (
              <Badge variant="danger">Mismatch present: Must resolve before approval</Badge>
            )}
          </div>
        </div>

        <div className="flex flex-col gap-4">
          {data.items.map((it, idx) => (
            <div key={it.item_id} className="rounded-card border border-border bg-raised p-4">
              {/* Item Header */}
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
                <div className="min-w-0 break-words">
                  <span className="text-body font-bold text-ink-950">
                    #{idx + 1}. {it.sku_name}
                  </span>{' '}
                  <span className="text-sm text-foreground-muted">({it.sku_code})</span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm text-ink-800">
                    Doc: <strong>{it.documented_qty}</strong>
                  </span>
                  <span className="text-sm text-ink-800">
                    Counted: <strong>{it.received_qty}</strong>
                  </span>
                  {it.short_qty > 0 && <Badge variant="warning">Short: {it.short_qty}</Badge>}
                  {it.excess_qty > 0 && <Badge variant="info">Excess: {it.excess_qty}</Badge>}
                  {it.is_conserved ? (
                    <Badge variant="success">
                      Conserved ({it.total_bucket_qty}/{it.received_qty})
                    </Badge>
                  ) : (
                    <Badge variant="danger">
                      Mismatch ({it.total_bucket_qty}/{it.received_qty})
                    </Badge>
                  )}
                </div>
              </div>

              {/* Bucket details chips */}
              <div className="mt-2 flex flex-wrap gap-2">
                {it.buckets.map((b) => (
                  <div
                    key={b.field_code}
                    className={cn(
                      'flex items-center gap-1.5 rounded-xs border border-border px-2 py-1 text-xs',
                      b.qty > 0 ? 'bg-surface' : 'bg-transparent',
                    )}
                  >
                    <span className="text-foreground-muted">{b.field_label || b.field_code}:</span>
                    <strong className="text-ink-900">{b.qty}</strong>
                    {expiryText(b) ? (
                      <span className="text-foreground-muted">{expiryText(b).trim()}</span>
                    ) : null}
                    {b.model_no ? (
                      <span className="text-foreground-muted">(Model No. {b.model_no})</span>
                    ) : null}
                  </div>
                ))}
              </div>

              {/* Counts details */}
              {it.counts.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-4 text-xs text-foreground-muted">
                  {it.counts.map((c) => (
                    <span key={c.count_type}>
                      {c.field_label || c.count_type}: <strong>{c.count_value}</strong>
                    </span>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      </Card>

      {/* Revision History Section */}
      <Card className="p-4">
        <button
          type="button"
          aria-expanded={showRevisions}
          onClick={() => {
            setShowRevisions(!showRevisions);
          }}
          className="flex min-h-[44px] w-full cursor-pointer items-center justify-between gap-2 rounded-control border-0 bg-transparent p-0 text-left focus-visible:shadow-focus focus-visible:outline-none"
        >
          <div className="flex items-center gap-2 text-body font-semibold text-ink-950">
            <History size={18} aria-hidden="true" className="shrink-0 text-brand-600" />
            Revision Audit Trail ({data.revisions.length} revision
            {data.revisions.length === 1 ? '' : 's'})
          </div>
          <span className="shrink-0 text-sm text-foreground-muted">
            {showRevisions ? 'Collapse ▲' : 'Expand ▼'}
          </span>
        </button>

        {showRevisions && (
          <div className="mt-4 flex flex-col gap-3">
            {data.revisions.map((rev) => (
              <div key={rev.id} className="border-l-[3px] border-brand-600 py-1 pl-3">
                <div className="flex flex-wrap items-center gap-2">
                  <strong className="text-ink-950">Revision #{rev.revision_no}</strong>
                  <Badge
                    variant={
                      rev.action === 'RM_APPROVED'
                        ? 'success'
                        : rev.action === 'RM_SENT_BACK'
                          ? 'warning'
                          : rev.action === 'RM_REMOVE_LINE'
                            ? 'danger'
                            : rev.action === 'RM_CHANGE_PRODUCT'
                              ? 'warning'
                              : rev.action === 'RM_ADD_LINE'
                                ? 'success'
                                : 'info'
                    }
                  >
                    {rev.action}
                  </Badge>
                  <span className="text-xs text-foreground-muted">
                    by {rev.created_by_name || 'System'} at {formatDateTime(rev.created_at)}
                  </span>
                </div>
                {rev.remarks && (
                  <p className="m-0 mt-1 text-sm italic text-ink-800">"{rev.remarks}"</p>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* Send Back Modal */}
      {sendBackOpen && (
        <Modal
          isOpen={true}
          onClose={() => {
            setSendBackOpen(false);
          }}
          title="Send Back to Categorisation"
        >
          <div className="flex flex-col gap-4">
            <p className="m-0 text-sm text-foreground-muted">
              This will transition the Goods Slip back to <strong>Categorisation</strong> so the
              inward verifier can re-verify quantities and condition buckets.
            </p>
            <div>
              <label className="form-label" htmlFor="sendback-remarks">
                Remarks for Inward Verifier (Mandatory)
              </label>
              <Textarea
                id="sendback-remarks"
                rows={3}
                value={sendBackRemarks}
                placeholder="e.g. Please verify packaging condition for remaining 2 pieces"
                onChange={(e) => {
                  setSendBackRemarks(e.target.value);
                }}
              />
            </div>
            {sendBackError && (
              <p role="alert" className="form-control__error">
                {sendBackError.message}
                {sendBackError.requestId ? ` (request id ${sendBackError.requestId})` : ''}
              </p>
            )}
            <div className="flex flex-wrap justify-end gap-3">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setSendBackOpen(false);
                }}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="primary"
                isLoading={sendingBack}
                disabled={sendBackRemarks.trim().length < 3}
                onClick={() => void handleSendBack()}
              >
                Confirm Send Back
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {/* Approve Modal */}
      {approveOpen && (
        <Modal
          isOpen={true}
          onClose={() => {
            setApproveOpen(false);
          }}
          title="Approve &amp; Generate Custody Transfer Slip"
        >
          <div className="flex flex-col gap-4">
            <p className="m-0 text-sm">
              Approving this goods slip will automatically generate a{' '}
              <strong>Transfer Slip (TRF/...)</strong> handing over all items to the{' '}
              <strong>Intermediate Store Manager</strong>.
            </p>
            <div>
              <label className="form-label" htmlFor="approve-remarks">
                Approval Remarks (Optional)
              </label>
              <Textarea
                id="approve-remarks"
                rows={2}
                value={approveRemarks}
                placeholder="e.g. All pieces verified and approved for Intermediate Store handover"
                onChange={(e) => {
                  setApproveRemarks(e.target.value);
                }}
              />
            </div>
            {approveError && (
              <p role="alert" className="form-control__error">
                {approveError.message}
                {approveError.requestId ? ` (request id ${approveError.requestId})` : ''}
              </p>
            )}
            <div className="flex flex-wrap justify-end gap-3">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setApproveOpen(false);
                }}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="primary"
                isLoading={approving}
                onClick={() => void handleApprove()}
              >
                Approve &amp; Generate Transfer
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </WorkspaceLayout>
  );
}
