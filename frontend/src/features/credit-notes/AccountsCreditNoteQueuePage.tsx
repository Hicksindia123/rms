import { useCallback, useMemo, useState } from 'react';
import {
  FileText,
  PlusCircle,
  RefreshCw,
  Search,
  ExternalLink,
  Split,
  AlertCircle,
} from 'lucide-react';

import { PageHeader, RegisterLayout } from '@/components/erp';
import { Badge, Button, Callout, ErrorState, LoadingState, Modal } from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';
import { cn as cx } from '@/lib/utils';

import { creditNotesApi } from './api';
import type {
  CreditNoteWorkQueue,
  CreditNoteWorkQueueItem,
  CnTypeCode,
  GstPortalCode,
} from './types';

/** Decimal fields arrive as JSON strings (Pydantic v2 Decimal), so coerce at runtime. */
const toNum = (v: number | string): number => Number(v);

interface AccountsCreditNoteQueuePageProps {
  onOpenCn: (id: string) => void;
  onOpenGs?: (id: string) => void;
  onOpenCnDecision?: (id: string) => void;
}

export function AccountsCreditNoteQueuePage({
  onOpenCn,
  onOpenGs,
  onOpenCnDecision,
}: AccountsCreditNoteQueuePageProps) {
  const [activeTab, setActiveTab] = useState<'pending' | 'register'>('pending');
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [typeFilter, setTypeFilter] = useState<string>('ALL');

  // Work queue query
  const queueFetcher = useCallback(() => creditNotesApi.getWorkQueue(), []);
  const {
    data: workQueue,
    loading: loadingQueue,
    error: queueError,
    reload: reloadQueue,
  } = useApiQuery<CreditNoteWorkQueue>(queueFetcher);

  // Draft Creation Modal state
  const [draftingGs, setDraftingGs] = useState<CreditNoteWorkQueueItem | null>(null);
  const [draftCnType, setDraftCnType] = useState<CnTypeCode>('GENERAL_CN');
  const [draftGstCode, setDraftGstCode] = useState<GstPortalCode | ''>('');
  const [draftQty, setDraftQty] = useState<number>(1);
  const [draftSubmitting, setDraftSubmitting] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);

  const handleOpenDraftModal = (gs: CreditNoteWorkQueueItem) => {
    setDraftingGs(gs);
    setDraftQty(Math.max(1, gs.pending_to_credit_qty));
    setDraftCnType('GENERAL_CN');
    setDraftGstCode('');
    setDraftError(null);
  };

  const handleCreateDraft = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draftingGs) return;
    setDraftSubmitting(true);
    setDraftError(null);
    try {
      // Fetch GS CN decision prefill to get gs_item_ids
      const prefill = await creditNotesApi.getCnDecisionPrefill(draftingGs.gs_id);
      const allowedLines = prefill.prefill_lines.filter(
        (l) => l.default_decision_code === 'ALLOW_CN' && l.allowed_qty > 0,
      );

      if (allowedLines.length === 0) {
        throw new Error('No items in this Goods Slip have been allowed for Credit Note by RM.');
      }

      // Distribute draftQty across allowed lines
      let remaining = draftQty;
      const linesPayload = [];
      for (const line of allowedLines) {
        if (remaining <= 0) break;
        const take = Math.min(remaining, line.allowed_qty);
        linesPayload.push({
          gs_item_id: line.gs_item_id,
          qty: take,
        });
        remaining -= take;
      }

      const created = await creditNotesApi.create({
        gs_id: draftingGs.gs_id,
        cn_type_code: draftCnType,
        gst_portal_code: draftGstCode ? draftGstCode : undefined,
        lines: linesPayload,
      });

      setDraftingGs(null);
      reloadQueue();
      onOpenCn(created.id);
    } catch (err: unknown) {
      console.error('Draft credit note failed', { gsId: draftingGs.gs_id, err });
      setDraftError(err instanceof Error ? err.message : 'Failed to draft credit note');
    } finally {
      setDraftSubmitting(false);
    }
  };

  // Filtered register items
  const filteredRegister = useMemo(() => {
    if (!workQueue?.active_notes) return [];
    return workQueue.active_notes.filter((item) => {
      if (statusFilter !== 'ALL' && item.status !== statusFilter) return false;
      if (typeFilter !== 'ALL' && item.cn_type_code !== typeFilter) return false;
      if (!searchQuery.trim()) return true;
      const q = searchQuery.toLowerCase();
      return (
        item.gs_no.toLowerCase().includes(q) ||
        item.party_name.toLowerCase().includes(q) ||
        (item.cn_no && item.cn_no.toLowerCase().includes(q)) ||
        (item.jv_no && item.jv_no.toLowerCase().includes(q))
      );
    });
  }, [workQueue, statusFilter, typeFilter, searchQuery]);

  // Filtered pending items
  const filteredPending = useMemo(() => {
    if (!workQueue?.pending_gs) return [];
    return workQueue.pending_gs.filter((item) => {
      if (!searchQuery.trim()) return true;
      const q = searchQuery.toLowerCase();
      return item.gs_no.toLowerCase().includes(q) || item.party_name.toLowerCase().includes(q);
    });
  }, [workQueue, searchQuery]);

  const getStatusBadge = (status: string) => {
    switch (status) {
      case 'DRAFT':
        return <Badge variant="neutral">Draft</Badge>;
      case 'VERIFIED':
        return <Badge variant="info">Verified</Badge>;
      case 'ISSUED':
        return <Badge variant="success">Issued</Badge>;
      case 'CANCELLED':
        return <Badge variant="danger">Cancelled</Badge>;
      default:
        return <Badge variant="default">{status}</Badge>;
    }
  };

  // Display text unchanged (rule-e residual: CN type labels are hard-coded here, see DEC-79 5.4).
  const getTypeBadge = (type: CnTypeCode) => {
    switch (type) {
      case 'GST_CN':
        return <Badge variant="info">GST CN</Badge>;
      case 'GENERAL_CN':
        return <Badge variant="warning">General CN</Badge>;
      case 'JV_ONLY':
        return <Badge variant="pending">JV Only</Badge>;
      default:
        return <Badge>{type}</Badge>;
    }
  };

  if (loadingQueue && !workQueue) {
    return <LoadingState label="Loading Accounts Credit Note Queue..." />;
  }

  if (queueError && !workQueue) {
    return (
      <ErrorState
        error={queueError}
        onRetry={() => {
          reloadQueue();
        }}
      />
    );
  }

  const tabClass = (active: boolean) =>
    cx(
      '-mb-px flex min-h-[44px] items-center gap-2 border-b-2 px-4 py-2 text-[0.9375rem] transition-colors focus-visible:shadow-focus focus-visible:outline-none',
      active
        ? 'border-brand-600 font-semibold text-brand-700'
        : 'border-transparent font-medium text-foreground-muted hover:text-ink-800',
    );
  const countClass = (active: boolean) =>
    cx(
      'rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums',
      active ? 'bg-brand-100 text-brand-700' : 'bg-raised text-ink-700',
    );
  const thClass = 'px-4 py-3 font-semibold';
  const tdClass = 'px-4 py-3';

  return (
    <RegisterLayout
      header={
        <PageHeader
          title="Credit Notes & Accounts Work Queue"
          subtitle={
            <>
              Accounts verification (Deepak Ji), GST portal checks, commercial rate verification &
              voucher issuance (Step-7)
            </>
          }
          actions={
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                reloadQueue();
              }}
              disabled={loadingQueue}
              leftIcon={
                <RefreshCw
                  size={14}
                  className={loadingQueue ? 'animate-spin' : ''}
                  aria-hidden="true"
                />
              }
            >
              Refresh
            </Button>
          }
        />
      }
      toolbar={
        <>
          {/* Tabs: kept as plain buttons (tests locate them by role=button). */}
          <div className="flex gap-1 overflow-x-auto border-b border-border sm:gap-4">
            <button
              type="button"
              aria-pressed={activeTab === 'pending'}
              onClick={() => {
                setActiveTab('pending');
              }}
              className={tabClass(activeTab === 'pending')}
            >
              <FileText size={16} aria-hidden="true" />
              Pending Goods Slips
              {workQueue?.pending_gs && (
                <span className={countClass(activeTab === 'pending')}>
                  {workQueue.pending_gs.length}
                </span>
              )}
            </button>

            <button
              type="button"
              aria-pressed={activeTab === 'register'}
              onClick={() => {
                setActiveTab('register');
              }}
              className={tabClass(activeTab === 'register')}
            >
              <Split size={16} aria-hidden="true" />
              Credit Notes Register
              {workQueue?.active_notes && (
                <span className={countClass(activeTab === 'register')}>
                  {workQueue.active_notes.length}
                </span>
              )}
            </button>
          </div>

          {/* Search & Filter Toolbar */}
          <div className="flex flex-col gap-3 rounded-card border border-border bg-surface p-3 shadow-elev-sm sm:flex-row sm:flex-wrap sm:items-center">
            <div className="relative min-w-0 flex-1 sm:min-w-[240px] [&_.input]:pl-9">
              <Search
                size={16}
                aria-hidden="true"
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-foreground-muted"
              />
              <input
                type="text"
                aria-label="Search credit notes by GS No, party or voucher No"
                placeholder="Search GS No, Party Name, Voucher No..."
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                }}
                className="input"
              />
            </div>

            {activeTab === 'register' && (
              <>
                <div className="min-w-0 sm:w-auto">
                  <select
                    aria-label="Filter by Credit Note Status"
                    value={statusFilter}
                    onChange={(e) => {
                      setStatusFilter(e.target.value);
                    }}
                    className="select"
                  >
                    <option value="ALL">All Statuses</option>
                    <option value="DRAFT">Draft</option>
                    <option value="VERIFIED">Verified</option>
                    <option value="ISSUED">Issued</option>
                    <option value="CANCELLED">Cancelled</option>
                  </select>
                </div>

                <div className="min-w-0 sm:w-auto">
                  <select
                    aria-label="Filter by Credit Note Type"
                    value={typeFilter}
                    onChange={(e) => {
                      setTypeFilter(e.target.value);
                    }}
                    className="select"
                  >
                    <option value="ALL">All Types</option>
                    <option value="GST_CN">GST Credit Note</option>
                    <option value="GENERAL_CN">General Credit Note</option>
                    <option value="JV_ONLY">Journal Voucher (JV Only)</option>
                  </select>
                </div>
              </>
            )}
          </div>
        </>
      }
    >
      {/* Tab 1: Pending Goods Slips */}
      {activeTab === 'pending' && (
        <div
          className="overflow-x-auto rounded-card border border-border bg-surface shadow-elev-sm focus-visible:shadow-focus focus-visible:outline-none"
          role="region"
          aria-label="Pending goods slips"
          tabIndex={0}
        >
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-border bg-raised text-ink-700">
                <th className={thClass}>Goods Slip</th>
                <th className={thClass}>Party Name</th>
                <th className={cx(thClass, 'text-center')}>RM Allowed Qty</th>
                <th className={cx(thClass, 'text-center')}>Already Drafted</th>
                <th className={cx(thClass, 'text-center')}>Issued Qty</th>
                <th className={cx(thClass, 'text-center')}>Pending to Credit</th>
                <th className={thClass}>RM Decision Date</th>
                <th className={cx(thClass, 'text-right')}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredPending.length === 0 ? (
                <tr>
                  <td colSpan={8} className="p-8 text-center text-foreground-muted">
                    No pending goods slips awaiting credit note drafting.
                  </td>
                </tr>
              ) : (
                filteredPending.map((item) => (
                  <tr key={item.gs_id} className="border-b border-border last:border-b-0">
                    <td className={cx(tdClass, 'font-semibold text-ink-950')}>
                      <div className="flex items-center gap-1">
                        <span className="break-all">{item.gs_no}</span>
                        {onOpenGs && (
                          <button
                            type="button"
                            onClick={() => {
                              onOpenGs(item.gs_id);
                            }}
                            title="Open GS details"
                            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-control text-foreground-muted hover:bg-raised hover:text-ink-800 focus-visible:shadow-focus focus-visible:outline-none"
                          >
                            <ExternalLink size={14} aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </td>
                    <td className={cx(tdClass, 'text-ink-800')}>{item.party_name}</td>
                    <td className={cx(tdClass, 'text-center font-semibold tabular-nums')}>
                      {item.allowed_cn_qty}
                    </td>
                    <td className={cx(tdClass, 'text-center tabular-nums text-foreground-muted')}>
                      {item.draft_cn_qty}
                    </td>
                    <td
                      className={cx(
                        tdClass,
                        'text-center font-semibold tabular-nums text-success-fg',
                      )}
                    >
                      {item.issued_cn_qty}
                    </td>
                    <td className={cx(tdClass, 'text-center')}>
                      <span
                        className={cx(
                          'rounded-full px-2 py-0.5 font-semibold tabular-nums',
                          item.pending_to_credit_qty > 0
                            ? 'bg-warning-soft text-warning-fg'
                            : 'bg-raised text-foreground-muted',
                        )}
                      >
                        {item.pending_to_credit_qty}
                      </span>
                    </td>
                    <td className={cx(tdClass, 'whitespace-nowrap text-foreground-muted')}>
                      {new Date(item.rm_decision_date).toLocaleDateString()}
                    </td>
                    <td className={cx(tdClass, 'text-right')}>
                      <div className="flex justify-end gap-2">
                        {onOpenCnDecision && (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              onOpenCnDecision(item.gs_id);
                            }}
                          >
                            View Decision
                          </Button>
                        )}
                        <Button
                          variant="primary"
                          size="sm"
                          disabled={item.pending_to_credit_qty <= 0}
                          onClick={() => {
                            handleOpenDraftModal(item);
                          }}
                          leftIcon={<PlusCircle size={14} aria-hidden="true" />}
                        >
                          Draft CN
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Tab 2: Credit Notes Register */}
      {activeTab === 'register' && (
        <div
          className="overflow-x-auto rounded-card border border-border bg-surface shadow-elev-sm focus-visible:shadow-focus focus-visible:outline-none"
          role="region"
          aria-label="Credit notes register"
          tabIndex={0}
        >
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-border bg-raised text-ink-700">
                <th className={thClass}>Voucher / CN No</th>
                <th className={thClass}>Goods Slip</th>
                <th className={thClass}>Party Name</th>
                <th className={thClass}>Type</th>
                <th className={thClass}>Status</th>
                <th className={cx(thClass, 'text-center')}>Total Qty</th>
                <th className={cx(thClass, 'text-right')}>Taxable Value</th>
                <th className={cx(thClass, 'text-right')}>Total Value</th>
                <th className={thClass}>Date</th>
                <th className={cx(thClass, 'text-right')}>Action</th>
              </tr>
            </thead>
            <tbody>
              {filteredRegister.length === 0 ? (
                <tr>
                  <td colSpan={10} className="p-8 text-center text-foreground-muted">
                    No credit notes found matching filters.
                  </td>
                </tr>
              ) : (
                filteredRegister.map((cn) => (
                  <tr key={cn.id} className="border-b border-border last:border-b-0">
                    <td className={cx(tdClass, 'font-semibold text-ink-950')}>
                      {cn.cn_no || cn.jv_no || (
                        <span className="text-foreground-muted">DRAFT (Unassigned)</span>
                      )}
                    </td>
                    <td className={cx(tdClass, 'text-ink-800')}>{cn.gs_no}</td>
                    <td className={cx(tdClass, 'text-ink-800')}>{cn.party_name}</td>
                    <td className={tdClass}>{getTypeBadge(cn.cn_type_code)}</td>
                    <td className={tdClass}>{getStatusBadge(cn.status)}</td>
                    <td className={cx(tdClass, 'text-center font-semibold tabular-nums')}>
                      {cn.total_qty}
                    </td>
                    <td className={cx(tdClass, 'whitespace-nowrap text-right tabular-nums')}>
                      ₹
                      {toNum(cn.taxable_value).toLocaleString('en-IN', {
                        minimumFractionDigits: 2,
                      })}
                    </td>
                    <td
                      className={cx(
                        tdClass,
                        'whitespace-nowrap text-right font-bold tabular-nums text-ink-950',
                      )}
                    >
                      ₹{toNum(cn.total_value).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                    </td>
                    <td className={cx(tdClass, 'whitespace-nowrap text-foreground-muted')}>
                      {cn.issued_at
                        ? new Date(cn.issued_at).toLocaleDateString()
                        : new Date(cn.created_at).toLocaleDateString()}
                    </td>
                    <td className={cx(tdClass, 'text-right')}>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          onOpenCn(cn.id);
                        }}
                      >
                        Open Workspace
                      </Button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Modal: Draft Credit Note (kit Modal; data entry, so no backdrop close; Escape / X
          close like Cancel, but not while the draft is being created). */}
      {draftingGs && (
        <Modal
          isOpen
          onClose={() => {
            if (!draftSubmitting) setDraftingGs(null);
          }}
          title="Draft New Credit Note"
          size="md"
          closeOnBackdrop={false}
          footer={
            <>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setDraftingGs(null);
                }}
                disabled={draftSubmitting}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                form="draft-cn-form"
                variant="primary"
                disabled={
                  draftSubmitting || draftQty <= 0 || draftQty > draftingGs.pending_to_credit_qty
                }
              >
                {draftSubmitting ? 'Creating Draft...' : 'Create Draft'}
              </Button>
            </>
          }
        >
          <p className="m-0 mb-5 text-sm text-foreground-muted">
            Goods Slip: <strong className="text-ink-900">{draftingGs.gs_no}</strong> (
            {draftingGs.party_name})
          </p>

          {draftError && (
            <Callout
              tone="danger"
              icon={<AlertCircle size={16} aria-hidden="true" />}
              className="mb-4"
            >
              <span>{draftError}</span>
            </Callout>
          )}

          <form id="draft-cn-form" onSubmit={(e) => void handleCreateDraft(e)}>
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="draft-cn-type-select"
                  className="text-sm font-semibold text-ink-800"
                >
                  Initial Credit Note Type
                </label>
                <select
                  id="draft-cn-type-select"
                  value={draftCnType}
                  onChange={(e) => {
                    setDraftCnType(e.target.value as CnTypeCode);
                  }}
                  className="select"
                >
                  <option value="GST_CN">
                    GST Credit Note (Tax Invoice credit for Good units)
                  </option>
                  <option value="GENERAL_CN">General / Commercial CN (For Repaired units)</option>
                  <option value="JV_ONLY">Journal Voucher (JV Only - GST Not Reflected)</option>
                </select>
              </div>

              {draftCnType === 'GST_CN' && (
                <div className="flex flex-col gap-1">
                  <label
                    htmlFor="draft-gst-portal-select"
                    className="text-sm font-semibold text-ink-800"
                  >
                    GST Portal Reflection Status
                  </label>
                  <select
                    id="draft-gst-portal-select"
                    value={draftGstCode}
                    onChange={(e) => {
                      setDraftGstCode(e.target.value as GstPortalCode);
                    }}
                    className="select"
                  >
                    <option value="">Select GST Portal Status...</option>
                    <option value="GST_REFLECTED">GST_REFLECTED (Reflected in GSTR-1/2B)</option>
                    <option value="GST_NOT_REFLECTED">GST_NOT_REFLECTED (Not Reflected)</option>
                  </select>
                </div>
              )}

              <div className="flex flex-col gap-1">
                <label htmlFor="draft-qty-input" className="text-sm font-semibold text-ink-800">
                  Quantity to Credit (Max Allowed: {draftingGs.pending_to_credit_qty})
                </label>
                <input
                  id="draft-qty-input"
                  type="number"
                  min={1}
                  max={draftingGs.pending_to_credit_qty}
                  value={draftQty}
                  onChange={(e) => {
                    setDraftQty(parseInt(e.target.value, 10) || 1);
                  }}
                  className="input tabular-nums"
                />
              </div>
            </div>
          </form>
        </Modal>
      )}
    </RegisterLayout>
  );
}
