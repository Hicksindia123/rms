import { useCallback, useState } from 'react';
import { Printer, Ban, Split, Eye, Save, Send, ShieldAlert, CheckCircle2 } from 'lucide-react';

import { PageHeader, WorkspaceLayout } from '@/components/erp';
import {
  Badge,
  Button,
  Callout,
  Card,
  CardHeader,
  CardSection,
  ErrorState,
  Field,
  Input,
  KeyValueGrid,
  LoadingState,
  Modal,
  Textarea,
  toast,
  useConfirm,
} from '@/components/ui';
import { toApiError } from '@/lib/api/client';
import { useApiQuery } from '@/hooks/useApiQuery';
// `cn` is the credit note below, so the class-name helper is imported as `cx`.
import { cn as cx } from '@/lib/utils';

import { creditNotesApi } from './api';
import type {
  CreditNoteDetail,
  PartyDocCode,
  GstPortalCode,
  GstReturnType,
  CnTypeCode,
  RateReferenceCode,
} from './types';

// Line table cells; money columns are right-aligned tabular figures (DEC-79 §7).
const TH = 'px-3 py-2';
const TD = 'px-3 py-2 align-middle';
const MONEY = 'whitespace-nowrap text-right tabular-nums';
// CN type option buttons (Card 3).
const TYPE_OPTION =
  'min-h-[44px] rounded-control border px-4 py-2.5 text-left text-sm font-semibold transition-colors focus-visible:shadow-focus focus-visible:outline-none disabled:cursor-default';
const TYPE_OPTION_IDLE = 'border-border-strong bg-surface text-ink-800 enabled:hover:bg-raised';
// Modal footers sit outside the forms; the submit buttons point at them with `form=`.
const RATE_FORM_ID = 'cn-rate-verification-form';
const CANCEL_FORM_ID = 'cn-cancel-form';

/** Decimal fields arrive as JSON strings (Pydantic v2 Decimal), so coerce at runtime. */
const toNum = (v: number | string): number => Number(v);

interface CreditNoteWorkspacePageProps {
  cnId: string;
  onBack: () => void;
  onOpenPrint: () => void;
}

/** Command failure: a toast with the API message and request id (was window.alert). */
function showError(title: string, err: unknown): void {
  const e = toApiError(err);
  console.error(title, e);
  toast.error(title, e.requestId ? `${e.message} · Request ID ${e.requestId}` : e.message);
}

/** Inline error text with the request id, logged with context (CLAUDE.md j / h). */
function errorText(context: string, err: unknown, fallback: string): string {
  const e = toApiError(err);
  console.error(context, e);
  const msg = e.message || fallback;
  return e.requestId ? `${msg} (Request ID: ${e.requestId})` : msg;
}

export function CreditNoteWorkspacePage({
  cnId,
  onBack,
  onOpenPrint,
}: CreditNoteWorkspacePageProps) {
  const confirm = useConfirm();
  const fetcher = useCallback(() => creditNotesApi.get(cnId), [cnId]);
  const { data: cn, loading, error, reload } = useApiQuery<CreditNoteDetail>(fetcher);

  // Card 1: Party Document form
  const [partyDocCode, setPartyDocCode] = useState<PartyDocCode>('PARTY_INVOICE');
  const [partyDocNo, setPartyDocNo] = useState('');
  const [partyDocDate, setPartyDocDate] = useState('');
  const [partyDocAmount, setPartyDocAmount] = useState<number | ''>('');
  const [partyDocNotes, setPartyDocNotes] = useState('');
  const [savingPartyDoc, setSavingPartyDoc] = useState(false);
  const [partyDocSuccess, setPartyDocSuccess] = useState(false);

  // Card 2: GST Check form
  const [gstPortalCode, setGstPortalCode] = useState<GstPortalCode>('GST_REFLECTED');
  const [gstReturnType, setGstReturnType] = useState<GstReturnType>('GSTR-1');
  const [gstPeriod, setGstPeriod] = useState('102026');
  const [gstCheckedOn, setGstCheckedOn] = useState(new Date().toISOString().slice(0, 10));
  const [savingGst, setSavingGst] = useState(false);
  const [gstSuccess, setGstSuccess] = useState(false);

  // Card 3: Type Selection
  const [savingType, setSavingType] = useState(false);
  const [typeError, setTypeError] = useState<string | null>(null);

  // Card 4: Rate Verification Modal
  const [rateModalLineId, setRateModalLineId] = useState<string | null>(null);
  const [rateRefCode, setRateRefCode] = useState<RateReferenceCode>('RATE_SALES');
  const [rateDocNo, setRateDocNo] = useState('');
  const [rateDocDate, setRateDocDate] = useState(new Date().toISOString().slice(0, 10));
  const [rateVal, setRateVal] = useState<number | ''>('');
  const [rateNotes, setRateNotes] = useState('');
  const [savingRate, setSavingRate] = useState(false);
  const [rateWarning, setRateWarning] = useState<string | null>(null);
  const [rateModalError, setRateModalError] = useState<string | null>(null);

  // Card 5: Issue Form
  const [voucherNo, setVoucherNo] = useState('');
  const [voucherDate, setVoucherDate] = useState(new Date().toISOString().slice(0, 10));
  const [issuing, setIssuing] = useState(false);
  const [issueError, setIssueError] = useState<string | null>(null);

  // Cancel Modal
  const [isCancelModalOpen, setIsCancelModalOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);

  // Split CN state
  const [splitting, setSplitting] = useState(false);
  const [splitMsg, setSplitMsg] = useState<string | null>(null);

  // Sync state once data loaded
  const [initialLoaded, setInitialLoaded] = useState(false);
  if (cn && !initialLoaded) {
    if (cn.party_doc_code) setPartyDocCode(cn.party_doc_code);
    if (cn.party_doc_no) setPartyDocNo(cn.party_doc_no);
    if (cn.party_doc_date) setPartyDocDate(cn.party_doc_date);
    if (cn.party_doc_amount !== null) setPartyDocAmount(cn.party_doc_amount);
    if (cn.party_doc_notes) setPartyDocNotes(cn.party_doc_notes);

    if (cn.gst_portal_code) setGstPortalCode(cn.gst_portal_code);
    if (cn.gst_return_type) setGstReturnType(cn.gst_return_type);
    if (cn.gst_return_period) setGstPeriod(cn.gst_return_period);
    if (cn.gst_checked_on) setGstCheckedOn(cn.gst_checked_on);

    if (cn.cn_no) setVoucherNo(cn.cn_no);
    else if (cn.jv_no) setVoucherNo(cn.jv_no);
    if (cn.cn_date) setVoucherDate(cn.cn_date);
    else if (cn.jv_date) setVoucherDate(cn.jv_date);

    setInitialLoaded(true);
  }

  const handleSavePartyDoc = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingPartyDoc(true);
    setPartyDocSuccess(false);
    try {
      await creditNotesApi.verifyPartyDoc(cnId, {
        party_doc_code: partyDocCode,
        doc_no: partyDocNo.trim() || undefined,
        doc_date: partyDocDate || undefined,
        amount: typeof partyDocAmount === 'number' ? partyDocAmount : undefined,
        notes: partyDocNotes.trim() || undefined,
      });
      setPartyDocSuccess(true);
      reload();
      setTimeout(() => {
        setPartyDocSuccess(false);
      }, 3000);
    } catch (err: unknown) {
      showError('Could not save the party document verification', err);
    } finally {
      setSavingPartyDoc(false);
    }
  };

  const handleSaveGstCheck = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingGst(true);
    setGstSuccess(false);
    try {
      await creditNotesApi.verifyGstCheck(cnId, {
        gst_portal_code: gstPortalCode,
        return_type: gstReturnType,
        return_period: gstPeriod.trim() || undefined,
        checked_on: gstCheckedOn,
      });
      setGstSuccess(true);
      reload();
      setTimeout(() => {
        setGstSuccess(false);
      }, 3000);
    } catch (err: unknown) {
      showError('Could not save the GST portal check', err);
    } finally {
      setSavingGst(false);
    }
  };

  const handleUpdateType = async (type: CnTypeCode) => {
    setSavingType(true);
    setTypeError(null);
    try {
      await creditNotesApi.updateType(cnId, type);
      reload();
    } catch (err: unknown) {
      setTypeError(errorText('CN type update failed', err, 'Failed to update CN type'));
    } finally {
      setSavingType(false);
    }
  };

  const handleSplitCn = async () => {
    if (
      !(await confirm({
        title: 'Split this credit note?',
        description:
          'Split good pieces (GST CN) and repaired pieces (General CN) into separate credit notes?',
        confirmLabel: 'Split credit note',
      }))
    ) {
      return;
    }
    setSplitting(true);
    setSplitMsg(null);
    try {
      const res = await creditNotesApi.split(cnId);
      setSplitMsg(res.message);
      reload();
    } catch (err: unknown) {
      showError('Could not split the credit note', err);
    } finally {
      setSplitting(false);
    }
  };

  const handleOpenRateModal = (lineId: string) => {
    setRateModalLineId(lineId);
    setRateRefCode('RATE_SALES');
    setRateDocNo('');
    setRateVal('');
    setRateNotes('');
    setRateWarning(null);
    setRateModalError(null);
  };

  const handleSaveRate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rateModalLineId || typeof rateVal !== 'number' || rateVal <= 0) return;
    setSavingRate(true);
    setRateModalError(null);
    setRateWarning(null);
    try {
      const res = await creditNotesApi.verifyRate(rateModalLineId, {
        reference_code: rateRefCode,
        ref_doc_no: rateDocNo.trim(),
        ref_doc_date: rateDocDate,
        rate: rateVal,
        notes: rateNotes.trim() || undefined,
      });

      if (res.has_variance_warning && res.variance_warning_message) {
        setRateWarning(res.variance_warning_message);
      } else {
        setRateModalLineId(null);
      }
      reload();
    } catch (err: unknown) {
      setRateModalError(
        errorText('Rate verification failed', err, 'Failed to record rate verification'),
      );
    } finally {
      setSavingRate(false);
    }
  };

  const handleIssueVoucher = async (e: React.FormEvent) => {
    e.preventDefault();
    setIssuing(true);
    setIssueError(null);
    try {
      const isJv = cn?.cn_type_code === 'JV_ONLY';
      await creditNotesApi.issue(cnId, {
        cn_no: isJv ? undefined : voucherNo.trim(),
        cn_date: isJv ? undefined : voucherDate,
        jv_no: isJv ? voucherNo.trim() : undefined,
        jv_date: isJv ? voucherDate : undefined,
      });
      reload();
    } catch (err: unknown) {
      setIssueError(errorText('Voucher issue failed', err, 'Failed to issue voucher'));
    } finally {
      setIssuing(false);
    }
  };

  const handleCancelCn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancelReason.trim()) return;
    setCancelling(true);
    setCancelError(null);
    try {
      await creditNotesApi.cancel(cnId, cancelReason.trim());
      setIsCancelModalOpen(false);
      reload();
    } catch (err: unknown) {
      setCancelError(errorText('Credit note cancel failed', err, 'Failed to cancel credit note'));
    } finally {
      setCancelling(false);
    }
  };

  if (loading && !cn) {
    return <LoadingState label="Loading Credit Note Workspace..." />;
  }

  if (error && !cn) {
    return <ErrorState error={error} onRetry={reload} />;
  }

  if (!cn) return null;

  const isIssued = cn.status === 'ISSUED';
  const isCancelled = cn.status === 'CANCELLED';
  const isReadOnly = isIssued || isCancelled;
  const isJv = cn.cn_type_code === 'JV_ONLY';

  // Escape / the header X close the dialogs like their footer "Close" button, and are ignored
  // while saving (that button is disabled then).
  const closeRateModal = () => {
    if (!savingRate) setRateModalLineId(null);
  };
  const closeCancelModal = () => {
    if (!cancelling) setIsCancelModalOpen(false);
  };

  return (
    <WorkspaceLayout
      testId="cn-workspace"
      asideLabel="Goods slip context"
      header={
        <PageHeader
          back={{ label: 'Back to Queue', onClick: onBack }}
          title={<>Credit Note Workspace: {cn.cn_no || cn.jv_no || 'DRAFT'}</>}
          meta={
            <>
              <Badge variant={isIssued ? 'success' : isCancelled ? 'danger' : 'neutral'}>
                {cn.status}
              </Badge>
              <Badge variant={isJv ? 'pending' : cn.cn_type_code === 'GST_CN' ? 'info' : 'warning'}>
                {cn.cn_type_label}
              </Badge>
            </>
          }
          subtitle={
            <>
              Goods Slip: <strong>{cn.gs_no}</strong> | Party: <strong>{cn.party_name}</strong> |
              Created by {cn.created_by_name} on {new Date(cn.created_at).toLocaleDateString()}
            </>
          }
          actions={
            <>
              <Button
                variant="outline"
                size="sm"
                onClick={onOpenPrint}
                leftIcon={<Printer size={16} aria-hidden="true" />}
              >
                Print Note
              </Button>

              {!isReadOnly && (
                <Button
                  variant="danger-soft"
                  size="sm"
                  onClick={() => {
                    setIsCancelModalOpen(true);
                  }}
                  leftIcon={<Ban size={16} aria-hidden="true" />}
                >
                  Cancel CN
                </Button>
              )}
            </>
          }
        />
      }
      notice={
        splitMsg ? (
          <Callout tone="info" role="status">
            {splitMsg}
          </Callout>
        ) : undefined
      }
      aside={
        <>
          {/* Party & GS Summary Card */}
          <Card>
            <CardHeader level={3} title="Party & Commercial Profile" />
            <CardSection>
              <KeyValueGrid
                cols={2}
                items={[
                  { label: 'Party Name', value: cn.party_name },
                  {
                    label: 'GSTIN',
                    value: cn.party_gstin || 'None / Unregistered',
                    mono: Boolean(cn.party_gstin),
                  },
                  { label: 'Party State', value: cn.party_state || 'Unknown' },
                  {
                    label: 'Tax Classification',
                    value: (
                      <span
                        className={cx(
                          'font-semibold',
                          cn.is_inter_state ? 'text-warning-fg' : 'text-info-fg',
                        )}
                      >
                        {cn.is_inter_state
                          ? 'Inter-State (IGST 18%)'
                          : 'Intra-State (CGST 9% + SGST 9%)'}
                      </span>
                    ),
                  },
                ]}
              />
            </CardSection>
          </Card>

          {/* Step-2 Unboxing Documents & Scans Card */}
          <Card>
            <CardHeader
              level={3}
              title={<>Step-2 GS Documents & Evidence ({cn.linked_step2_documents.length})</>}
              subtitle="For Side-by-Side Review"
            />
            <CardSection>
              {cn.linked_step2_documents.length === 0 ? (
                <p className="m-0 py-4 text-center text-sm text-foreground-muted">
                  No documents uploaded during Step-2 Unboxing.
                </p>
              ) : (
                <ul className="m-0 flex list-none flex-col gap-3 p-0">
                  {cn.linked_step2_documents.map((doc) => (
                    <li
                      key={doc.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-card border border-border bg-raised px-4 py-3"
                    >
                      <div className="min-w-0">
                        <div className="break-words text-sm font-semibold text-ink-950">
                          {doc.document_type_label} {doc.doc_no && `(${doc.doc_no})`}
                        </div>
                        <div className="mt-0.5 text-xs tabular-nums text-foreground-muted">
                          {doc.doc_date && `Date: ${doc.doc_date}`}
                          {doc.amount !== null &&
                            ` | Amount: ₹${toNum(doc.amount).toLocaleString('en-IN')}`}
                        </div>
                      </div>

                      {doc.storage_path && (
                        <a
                          href={`/api/v1/attachments/${doc.attachment_id}/preview`}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex min-h-[44px] shrink-0 items-center gap-1 text-sm font-medium text-brand-600 no-underline hover:text-brand-700"
                        >
                          <Eye size={14} aria-hidden="true" />
                          View Scan
                        </a>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </CardSection>
          </Card>

          {/* Quick Actions / Split Tool */}
          {!isReadOnly && (
            <Card>
              <CardHeader
                level={3}
                title="Split Credit Note Tool"
                subtitle="If this Credit Note contains a mix of Good (packed) and Repaired pieces, automatically segregate them into separate GST and General Credit Notes."
              />
              <CardSection>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void handleSplitCn()}
                  disabled={splitting}
                  leftIcon={<Split size={14} aria-hidden="true" />}
                >
                  {splitting ? 'Splitting...' : 'Split Good vs Repaired Lines'}
                </Button>
              </CardSection>
            </Card>
          )}
        </>
      }
    >
      {/* Verification & Issuance Stepper */}
      {/* Card 1: Party Document Verification */}
      <Card>
        <CardHeader
          level={3}
          icon={<span className="font-display text-sm font-bold">1</span>}
          title="Party Document Verification"
          actions={cn.party_doc_code && <Badge variant="success">Verified</Badge>}
        />
        <CardSection>
          <form onSubmit={(e) => void handleSavePartyDoc(e)}>
            <div className="mb-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field id="party-doc-type-select" label="Document Type">
                {(control) => (
                  <select
                    {...control}
                    className="select"
                    value={partyDocCode}
                    onChange={(e) => {
                      setPartyDocCode(e.target.value as PartyDocCode);
                    }}
                    disabled={isReadOnly}
                  >
                    <option value="PARTY_INVOICE">Dealer Sales / Tax Invoice</option>
                    <option value="PARTY_DEBIT_NOTE">Dealer Debit Note</option>
                    <option value="PARTY_NO_DOC">No Supporting Document</option>
                  </select>
                )}
              </Field>

              <Field id="party-doc-no-input" label="Party Document No">
                {(control) => (
                  <Input
                    {...control}
                    type="text"
                    value={partyDocNo}
                    onChange={(e) => {
                      setPartyDocNo(e.target.value);
                    }}
                    disabled={isReadOnly}
                    placeholder="e.g. INV-2026-88"
                  />
                )}
              </Field>

              <Field id="party-doc-date-input" label="Document Date">
                {(control) => (
                  <Input
                    {...control}
                    type="date"
                    value={partyDocDate}
                    onChange={(e) => {
                      setPartyDocDate(e.target.value);
                    }}
                    disabled={isReadOnly}
                  />
                )}
              </Field>

              <Field id="party-doc-amount-input" label="Document Amount (₹)">
                {(control) => (
                  <Input
                    {...control}
                    type="number"
                    step="0.01"
                    min="0"
                    className="tabular-nums"
                    value={partyDocAmount}
                    onChange={(e) => {
                      setPartyDocAmount(e.target.value ? parseFloat(e.target.value) : '');
                    }}
                    disabled={isReadOnly}
                    placeholder="e.g. 15000.00"
                  />
                )}
              </Field>
            </div>

            {!isReadOnly && (
              <div className="flex flex-wrap items-center justify-end gap-2">
                {partyDocSuccess && (
                  <span className="flex items-center gap-1 text-xs font-medium text-success-fg">
                    <CheckCircle2 size={14} aria-hidden="true" /> Saved
                  </span>
                )}
                <Button
                  type="submit"
                  variant="outline"
                  size="sm"
                  disabled={savingPartyDoc}
                  leftIcon={<Save size={14} aria-hidden="true" />}
                >
                  {savingPartyDoc ? 'Saving...' : 'Save Party Document'}
                </Button>
              </div>
            )}
          </form>
        </CardSection>
      </Card>

      {/* Card 2: GST Portal Verification */}
      <Card>
        <CardHeader
          level={3}
          icon={<span className="font-display text-sm font-bold">2</span>}
          title="GST Portal Verification"
          actions={
            cn.gst_portal_code && (
              <Badge variant={cn.gst_portal_code === 'GST_REFLECTED' ? 'success' : 'danger'}>
                {cn.gst_portal_label}
              </Badge>
            )
          }
        />
        <CardSection>
          <form onSubmit={(e) => void handleSaveGstCheck(e)}>
            <div className="mb-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field id="gst-portal-code-select" label="GST Portal Status">
                {(control) => (
                  <select
                    {...control}
                    className="select"
                    value={gstPortalCode}
                    onChange={(e) => {
                      setGstPortalCode(e.target.value as GstPortalCode);
                    }}
                    disabled={isReadOnly}
                  >
                    <option value="GST_REFLECTED">
                      GST_REFLECTED (Reflected in GSTR-1/GSTR-2B)
                    </option>
                    <option value="GST_NOT_REFLECTED">
                      GST_NOT_REFLECTED (Strict: JV_ONLY forced)
                    </option>
                  </select>
                )}
              </Field>

              <Field id="gst-return-type-select" label="Return Type">
                {(control) => (
                  <select
                    {...control}
                    className="select"
                    value={gstReturnType}
                    onChange={(e) => {
                      setGstReturnType(e.target.value as GstReturnType);
                    }}
                    disabled={isReadOnly}
                  >
                    <option value="GSTR-1">GSTR-1 (Outward Supplies)</option>
                    <option value="GSTR-2B">GSTR-2B (Auto-drafted ITC)</option>
                  </select>
                )}
              </Field>

              <Field id="gst-period-input" label="Return Period (MMYYYY)">
                {(control) => (
                  <Input
                    {...control}
                    type="text"
                    value={gstPeriod}
                    onChange={(e) => {
                      setGstPeriod(e.target.value);
                    }}
                    disabled={isReadOnly}
                    placeholder="e.g. 102026"
                  />
                )}
              </Field>

              <Field id="gst-checked-on-input" label="Verification Date">
                {(control) => (
                  <Input
                    {...control}
                    type="date"
                    value={gstCheckedOn}
                    onChange={(e) => {
                      setGstCheckedOn(e.target.value);
                    }}
                    disabled={isReadOnly}
                  />
                )}
              </Field>
            </div>

            {!isReadOnly && (
              <div className="flex flex-wrap items-center justify-end gap-2">
                {gstSuccess && (
                  <span className="flex items-center gap-1 text-xs font-medium text-success-fg">
                    <CheckCircle2 size={14} aria-hidden="true" /> Saved
                  </span>
                )}
                <Button
                  type="submit"
                  variant="outline"
                  size="sm"
                  disabled={savingGst}
                  leftIcon={<Save size={14} aria-hidden="true" />}
                >
                  {savingGst ? 'Saving...' : 'Save GST Check'}
                </Button>
              </div>
            )}
          </form>
        </CardSection>
      </Card>

      {/* Card 3: CN Type Selection */}
      <Card>
        <CardHeader
          level={3}
          icon={<span className="font-display text-sm font-bold">3</span>}
          title="Credit Note Type & Compliance"
        />
        <CardSection>
          {typeError && (
            <Callout tone="danger" role="alert" className="mb-3">
              {typeError}
            </Callout>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <button
              type="button"
              disabled={isReadOnly || savingType}
              onClick={() => void handleUpdateType('GST_CN')}
              aria-pressed={cn.cn_type_code === 'GST_CN'}
              className={cx(
                TYPE_OPTION,
                cn.cn_type_code === 'GST_CN'
                  ? 'border-info bg-info-soft text-info-fg ring-1 ring-info'
                  : TYPE_OPTION_IDLE,
              )}
            >
              <span className="block">GST Credit Note</span>
              <span className="mt-0.5 block text-xs font-normal text-foreground-muted">
                Requires GST_REFLECTED + Good stock
              </span>
            </button>

            <button
              type="button"
              disabled={isReadOnly || savingType}
              onClick={() => void handleUpdateType('GENERAL_CN')}
              aria-pressed={cn.cn_type_code === 'GENERAL_CN'}
              className={cx(
                TYPE_OPTION,
                cn.cn_type_code === 'GENERAL_CN'
                  ? 'border-warning bg-warning-soft text-warning-fg ring-1 ring-warning'
                  : TYPE_OPTION_IDLE,
              )}
            >
              <span className="block">General / Commercial CN</span>
              <span className="mt-0.5 block text-xs font-normal text-foreground-muted">
                For Repaired units (No GST refund)
              </span>
            </button>

            <button
              type="button"
              disabled={isReadOnly || savingType}
              onClick={() => void handleUpdateType('JV_ONLY')}
              aria-pressed={cn.cn_type_code === 'JV_ONLY'}
              className={cx(
                TYPE_OPTION,
                cn.cn_type_code === 'JV_ONLY'
                  ? 'border-pending bg-pending-soft text-pending-fg ring-1 ring-pending'
                  : TYPE_OPTION_IDLE,
              )}
            >
              <span className="block">Journal Voucher (JV Only)</span>
              <span className="mt-0.5 block text-xs font-normal text-foreground-muted">
                For returns NOT reflected on portal
              </span>
            </button>
          </div>
        </CardSection>
      </Card>

      {/* Card 4: Rate Verification per Line (G-14, DEC-24) */}
      <Card>
        <CardHeader
          level={3}
          icon={<span className="font-display text-sm font-bold">4</span>}
          title="Commercial Rate Verification & Valuation"
        />
        <CardSection>
          <div
            className="mb-4 overflow-x-auto rounded-card border border-border"
            tabIndex={0}
            role="region"
            aria-label="Credit note lines"
          >
            <table className="w-full min-w-[640px] border-collapse text-sm">
              <thead>
                <tr className="border-b border-border bg-raised text-left font-semibold text-ink-700">
                  <th className={TH}>#</th>
                  <th className={TH}>Product</th>
                  <th className={cx(TH, 'text-center')}>Qty</th>
                  <th className={cx(TH, 'text-right')}>Verified Rate</th>
                  <th className={cx(TH, 'text-right')}>Taxable Amt</th>
                  <th className={cx(TH, 'text-right')}>Total Amt</th>
                  <th className={cx(TH, 'text-center')}>Rate Status</th>
                  {!isReadOnly && <th className={cx(TH, 'text-right')}>Action</th>}
                </tr>
              </thead>
              <tbody>
                {cn.lines.map((line) => (
                  <tr key={line.id} className="border-b border-border last:border-b-0">
                    <td className={cx(TD, 'tabular-nums')}>{line.line_no}</td>
                    <td className={TD}>
                      <div className="font-semibold text-ink-950">{line.product_name}</div>
                      <div className="text-xs text-foreground-muted">
                        {line.product_code} {line.condition_class && `• ${line.condition_class}`}
                      </div>
                    </td>
                    <td className={cx(TD, 'text-center font-semibold tabular-nums')}>{line.qty}</td>
                    <td className={cx(TD, MONEY)}>
                      ₹{toNum(line.rate).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                    </td>
                    <td className={cx(TD, MONEY)}>
                      ₹
                      {toNum(line.taxable_amount).toLocaleString('en-IN', {
                        minimumFractionDigits: 2,
                      })}
                    </td>
                    <td className={cx(TD, MONEY, 'font-semibold text-ink-950')}>
                      ₹
                      {toNum(line.total_amount).toLocaleString('en-IN', {
                        minimumFractionDigits: 2,
                      })}
                    </td>
                    <td className={cx(TD, 'text-center')}>
                      {line.is_rate_verified ? (
                        <span className="text-xs font-semibold text-success-fg">✓ Verified</span>
                      ) : (
                        <span className="text-xs font-semibold text-danger-fg">⚠ Pending</span>
                      )}
                    </td>
                    {!isReadOnly && (
                      <td className={cx(TD, 'text-right')}>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            handleOpenRateModal(line.id);
                          }}
                        >
                          Verify Rate
                        </Button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Valuation Summary Box (GST breakdown) */}
          <div className="rounded-card border border-border bg-raised p-4">
            <KeyValueGrid
              cols={4}
              items={[
                {
                  label: 'Taxable Value',
                  value: (
                    <span className="font-display text-base font-bold tabular-nums text-ink-950">
                      ₹
                      {toNum(cn.taxable_value).toLocaleString('en-IN', {
                        minimumFractionDigits: 2,
                      })}
                    </span>
                  ),
                },
                {
                  label: 'CGST / SGST',
                  value: (
                    <span className="font-semibold tabular-nums text-ink-800">
                      ₹
                      {(toNum(cn.cgst_amount) + toNum(cn.sgst_amount)).toLocaleString('en-IN', {
                        minimumFractionDigits: 2,
                      })}
                    </span>
                  ),
                },
                {
                  label: 'IGST',
                  value: (
                    <span className="font-semibold tabular-nums text-ink-800">
                      ₹
                      {toNum(cn.igst_amount).toLocaleString('en-IN', {
                        minimumFractionDigits: 2,
                      })}
                    </span>
                  ),
                },
                {
                  label: 'Total Credit Note Value',
                  value: (
                    <span className="font-display text-lg font-bold tabular-nums text-success-fg">
                      ₹
                      {toNum(cn.total_value).toLocaleString('en-IN', {
                        minimumFractionDigits: 2,
                      })}
                    </span>
                  ),
                },
              ]}
            />
          </div>
        </CardSection>
      </Card>

      {/* Card 5: Issue Credit Note (DEC-22, G-14) */}
      <Card>
        <CardHeader
          level={3}
          icon={<span className="font-display text-sm font-bold">5</span>}
          title={isJv ? 'Journal Voucher Issue' : 'Credit Note Voucher Issue'}
        />
        <CardSection>
          {isIssued ? (
            <Callout tone="success" title="Voucher Officially Issued">
              <div>
                Number: <strong>{cn.cn_no || cn.jv_no}</strong> | Date:{' '}
                <strong>{cn.cn_date || cn.jv_date}</strong>
              </div>
              <div className="mt-1 text-xs">
                Issued by {cn.issued_by_name} on{' '}
                {cn.issued_at && new Date(cn.issued_at).toLocaleString()}
              </div>
            </Callout>
          ) : isCancelled ? (
            <Callout tone="danger" title="Credit Note Cancelled">
              Reason: {cn.cancel_reason}
            </Callout>
          ) : (
            <form onSubmit={(e) => void handleIssueVoucher(e)}>
              {issueError && (
                <Callout tone="danger" role="alert" className="mb-3">
                  {issueError}
                </Callout>
              )}

              <div className="mb-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Field
                  id="issue-voucher-no-input"
                  label={isJv ? 'Accounting JV Number' : 'Accounting CN Number'}
                  hint="Entered directly from external accounting software (e.g. Tally)."
                >
                  {(control) => (
                    <Input
                      {...control}
                      type="text"
                      required
                      value={voucherNo}
                      onChange={(e) => {
                        setVoucherNo(e.target.value);
                      }}
                      placeholder={isJv ? 'e.g. JV-2026-001' : 'e.g. CN-2026-001'}
                    />
                  )}
                </Field>

                <Field id="issue-voucher-date-input" label="Voucher Date">
                  {(control) => (
                    <Input
                      {...control}
                      type="date"
                      required
                      value={voucherDate}
                      onChange={(e) => {
                        setVoucherDate(e.target.value);
                      }}
                    />
                  )}
                </Field>
              </div>

              <div className="flex justify-end">
                <Button
                  type="submit"
                  variant="primary"
                  disabled={
                    issuing || !voucherNo.trim() || cn.lines.some((l) => !l.is_rate_verified)
                  }
                  leftIcon={<Send size={14} aria-hidden="true" />}
                  className="w-full sm:w-auto"
                >
                  {issuing ? 'Issuing...' : isJv ? 'Issue Journal Voucher' : 'Issue Credit Note'}
                </Button>
              </div>
            </form>
          )}
        </CardSection>
      </Card>

      {/* Modal: Rate Verification */}
      <Modal
        isOpen={rateModalLineId !== null}
        closeOnBackdrop={false}
        onClose={closeRateModal}
        title="Record Rate Verification"
        footer={
          <>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setRateModalLineId(null);
              }}
              disabled={savingRate}
            >
              Close
            </Button>
            <Button
              type="submit"
              form={RATE_FORM_ID}
              variant="primary"
              disabled={savingRate || typeof rateVal !== 'number' || rateVal <= 0}
            >
              {savingRate ? 'Saving...' : 'Record Rate'}
            </Button>
          </>
        }
      >
        <p className="m-0 mb-4 text-sm text-foreground-muted">
          Sales rate determines the Credit Note line valuation. Purchase rate provides baseline for
          variance check.
        </p>

        {rateModalError && (
          <Callout tone="danger" role="alert" className="mb-3">
            {rateModalError}
          </Callout>
        )}

        {rateWarning && (
          <Callout
            tone="warning"
            role="alert"
            title="Variance Warning"
            icon={<ShieldAlert size={18} aria-hidden="true" />}
            className="mb-4"
          >
            {rateWarning}
          </Callout>
        )}

        <form id={RATE_FORM_ID} onSubmit={(e) => void handleSaveRate(e)}>
          <div className="flex flex-col gap-3">
            <Field id="rate-ref-code-select" label="Rate Reference Code">
              {(control) => (
                <select
                  {...control}
                  className="select"
                  value={rateRefCode}
                  onChange={(e) => {
                    setRateRefCode(e.target.value as RateReferenceCode);
                  }}
                >
                  <option value="RATE_SALES">Verified Sales Invoice Rate</option>
                  <option value="RATE_PURCHASE">Purchase Invoice Rate (Variance Baseline)</option>
                </select>
              )}
            </Field>

            <Field id="rate-doc-no-input" label="Reference Document No">
              {(control) => (
                <Input
                  {...control}
                  type="text"
                  required
                  value={rateDocNo}
                  onChange={(e) => {
                    setRateDocNo(e.target.value);
                  }}
                  placeholder="e.g. INV-2025-992 or PO-441"
                />
              )}
            </Field>

            <Field id="rate-doc-date-input" label="Reference Document Date">
              {(control) => (
                <Input
                  {...control}
                  type="date"
                  required
                  value={rateDocDate}
                  onChange={(e) => {
                    setRateDocDate(e.target.value);
                  }}
                />
              )}
            </Field>

            <Field id="rate-val-input" label="Rate per Unit (₹)">
              {(control) => (
                <Input
                  {...control}
                  type="number"
                  step="0.01"
                  min="0.01"
                  required
                  className="tabular-nums"
                  value={rateVal}
                  onChange={(e) => {
                    setRateVal(e.target.value ? parseFloat(e.target.value) : '');
                  }}
                  placeholder="e.g. 1250.00"
                />
              )}
            </Field>

            <Field id="rate-notes-input" label="Notes / Remarks">
              {(control) => (
                <Input
                  {...control}
                  type="text"
                  value={rateNotes}
                  onChange={(e) => {
                    setRateNotes(e.target.value);
                  }}
                  placeholder="e.g. Verified against dealer tax invoice"
                />
              )}
            </Field>
          </div>
        </form>
      </Modal>

      {/* Modal: Cancel Credit Note */}
      <Modal
        isOpen={isCancelModalOpen}
        closeOnBackdrop={false}
        onClose={closeCancelModal}
        title="Cancel Credit Note"
        footer={
          <>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setIsCancelModalOpen(false);
              }}
              disabled={cancelling}
            >
              Close
            </Button>
            <Button
              type="submit"
              form={CANCEL_FORM_ID}
              variant="danger"
              disabled={cancelling || !cancelReason.trim()}
            >
              {cancelling ? 'Cancelling...' : 'Confirm Cancellation'}
            </Button>
          </>
        }
      >
        <p className="m-0 mb-4 text-sm text-foreground-muted">
          Cancelling will release the credited quantities back to the Goods Slip allowed balance.
          Reason is mandatory.
        </p>

        {cancelError && (
          <Callout tone="danger" role="alert" className="mb-3">
            {cancelError}
          </Callout>
        )}

        <form id={CANCEL_FORM_ID} onSubmit={(e) => void handleCancelCn(e)}>
          <Field id="cancel-reason-input" label="Reason for Cancellation">
            {(control) => (
              <Textarea
                {...control}
                required
                rows={3}
                value={cancelReason}
                onChange={(e) => {
                  setCancelReason(e.target.value);
                }}
                placeholder="Explain why this credit note is being cancelled..."
              />
            )}
          </Field>
        </form>
      </Modal>
    </WorkspaceLayout>
  );
}
