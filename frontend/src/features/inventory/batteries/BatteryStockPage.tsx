import { useCallback, useState } from 'react';
import { Battery, Plus, RefreshCw, CheckCircle, AlertTriangle } from 'lucide-react';
import { PageFrame, PageHeader } from '@/components/erp';
import {
  Badge,
  Button,
  Card,
  ErrorState,
  Input,
  LoadingState,
  Modal,
  Select,
  StatTile,
  usePrompt,
  type ErrorLike,
} from '@/components/ui';
import { toApiError } from '@/lib/api/client';
import { cn } from '@/lib/utils';
import { useApiQuery } from '@/hooks/useApiQuery';
import { batteryApi } from './api';
import { servicingApi } from '@/features/servicing/api';
import type { BatteryAdjustment, BatteryBalance, BatteryMovement, BatteryType } from './types';
import type { BatteryReconciliation } from '@/features/servicing/types';

function makeApproveKey(id: string): string {
  return `adj-app-${id}-${Date.now().toString()}`;
}

function makeReceiptKey(): string {
  return `rcpt-${Date.now().toString()}-${Math.random().toString(36).slice(2, 7)}`;
}

interface Props {
  canManage: boolean;
  canApprove: boolean;
}

export function BatteryStockPage({ canManage, canApprove }: Props) {
  const prompt = usePrompt();
  const [activeTab, setActiveTab] = useState<
    'balances' | 'receipts' | 'adjustments' | 'movements' | 'reconciliation'
  >('balances');

  const [actionError, setActionError] = useState<ErrorLike | null>(null);

  // Date filters for reconciliation
  const [fromDate, setFromDate] = useState<string>('');
  const [toDate, setToDate] = useState<string>('');

  // Modals state
  const [showReceiptModal, setShowReceiptModal] = useState(false);
  const [receiptType, setReceiptType] = useState('');
  const [receiptQty, setReceiptQty] = useState(10);
  const [receiptRef, setReceiptRef] = useState('');
  const [receiptNotes, setReceiptNotes] = useState('');

  const [showAdjustmentModal, setShowAdjustmentModal] = useState(false);
  const [adjType, setAdjType] = useState('');
  const [adjQty, setAdjQty] = useState(1);
  const [adjReason, setAdjReason] = useState('');

  const [modalSubmitting, setModalSubmitting] = useState(false);
  const [modalError, setModalError] = useState<ErrorLike | null>(null);

  const fetcher = useCallback(async () => {
    const [bals, btypes, movs, adjs, recon] = await Promise.all([
      batteryApi.getBalances(),
      batteryApi.getTypes(),
      batteryApi.getMovements(),
      batteryApi.listAdjustments(),
      servicingApi.getBatteryReconciliation(
        fromDate || toDate ? { from: fromDate || undefined, to: toDate || undefined } : undefined,
      ),
    ]);
    return { bals, btypes, movs, adjs, recon };
  }, [fromDate, toDate]);

  const { data, loading, error: queryError, reload } = useApiQuery(fetcher);

  const balances: BatteryBalance[] = data?.bals ?? [];
  const types: BatteryType[] = data?.btypes ?? [];
  const movements: BatteryMovement[] = data?.movs ?? [];
  const adjustments: BatteryAdjustment[] = data?.adjs ?? [];
  const reconciliation: BatteryReconciliation | null = data?.recon ?? null;

  const handleCreateReceipt = async (e: React.FormEvent) => {
    e.preventDefault();
    const effectiveType = receiptType || types[0]?.code;
    if (!effectiveType || receiptQty <= 0 || !receiptRef.trim()) {
      setModalError({ message: 'Please fill in battery type, quantity (>0), and reference' });
      return;
    }
    try {
      setModalSubmitting(true);
      setModalError(null);
      const key = makeReceiptKey();
      await batteryApi.receiveBatteries(
        {
          battery_type: effectiveType,
          qty: receiptQty,
          ref: receiptRef.trim(),
          notes: receiptNotes.trim() || undefined,
        },
        key,
      );
      setShowReceiptModal(false);
      setReceiptRef('');
      setReceiptNotes('');
      reload();
    } catch (err: unknown) {
      console.error('Battery receipt failed', err);
      setModalError(
        err instanceof Error ? toApiError(err) : { message: 'Failed to receive batteries' },
      );
    } finally {
      setModalSubmitting(false);
    }
  };

  const handleCreateAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    const effectiveType = adjType || types[0]?.code;
    if (!effectiveType || adjQty === 0 || !adjReason.trim()) {
      setModalError({
        message: 'Please fill in battery type, non-zero quantity, and mandatory reason',
      });
      return;
    }
    try {
      setModalSubmitting(true);
      setModalError(null);
      await batteryApi.requestAdjustment({
        battery_type: effectiveType,
        qty: adjQty,
        reason: adjReason.trim(),
      });
      setShowAdjustmentModal(false);
      setAdjReason('');
      reload();
    } catch (err: unknown) {
      console.error('Battery adjustment request failed', err);
      setModalError(
        err instanceof Error ? toApiError(err) : { message: 'Failed to request adjustment' },
      );
    } finally {
      setModalSubmitting(false);
    }
  };

  const handleApproveAdjustment = async (id: string) => {
    try {
      const key = makeApproveKey(id);
      await batteryApi.approveAdjustment(id, 'Approved via Battery Stock portal', key);
      reload();
    } catch (err: unknown) {
      console.error('Battery adjustment approval failed', { id, err });
      setActionError(
        err instanceof Error ? toApiError(err) : { message: 'Failed to approve adjustment' },
      );
    }
  };

  const handleRejectAdjustment = async (id: string) => {
    const reason = await prompt({
      title: 'Reject this adjustment?',
      fieldLabel: 'Rejection reason',
      submitLabel: 'Reject adjustment',
      danger: true,
    });
    if (!reason) return;
    try {
      await batteryApi.rejectAdjustment(id, reason);
      reload();
    } catch (err: unknown) {
      console.error('Battery adjustment rejection failed', { id, err });
      setActionError(
        err instanceof Error ? toApiError(err) : { message: 'Failed to reject adjustment' },
      );
    }
  };

  const tabs = [
    { id: 'balances', label: 'Balances' },
    { id: 'reconciliation', label: 'Reconciliation Report' },
    { id: 'movements', label: 'Consumption Ledger' },
    { id: 'adjustments', label: 'Adjustments' },
  ] as const;

  const th = 'border-b-2 border-border p-3 font-semibold';
  const td = 'p-3';
  const tableCls = 'w-full border-collapse text-left text-sm';
  const rowCls = 'border-b border-border last:border-b-0';

  return (
    <PageFrame>
      <PageHeader
        title="Battery Stock & Ledger"
        subtitle="Battery stock in BATTERY_STORE location, consumption tracking, and reconciliation."
        actions={
          <>
            <Button
              type="button"
              variant="secondary"
              onClick={reload}
              leftIcon={<RefreshCw size={16} aria-hidden="true" />}
            >
              Refresh
            </Button>

            {canManage && (
              <>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    setShowAdjustmentModal(true);
                  }}
                >
                  Request Adjustment
                </Button>

                <Button
                  type="button"
                  variant="primary"
                  onClick={() => {
                    setShowReceiptModal(true);
                  }}
                  leftIcon={<Plus size={18} aria-hidden="true" />}
                >
                  Receive Batteries
                </Button>
              </>
            )}
          </>
        }
      />

      {queryError ? (
        <ErrorState error={queryError} onRetry={reload} />
      ) : actionError ? (
        <ErrorState error={actionError} />
      ) : null}

      {/* View switcher: plain buttons with aria-pressed (unit + e2e tests drive them as buttons). */}
      <div
        role="group"
        aria-label="Battery stock views"
        className="flex gap-2 overflow-x-auto border-b border-border pb-2"
      >
        {tabs.map((tab) => (
          <Button
            key={tab.id}
            type="button"
            variant={activeTab === tab.id ? 'primary' : 'ghost'}
            aria-pressed={activeTab === tab.id}
            className="shrink-0 whitespace-nowrap"
            onClick={() => {
              setActiveTab(tab.id);
            }}
          >
            {tab.label}
          </Button>
        ))}
      </div>

      {loading ? (
        <LoadingState />
      ) : (
        <>
          {/* TAB 1: BALANCES */}
          {activeTab === 'balances' && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {balances.map((b) => (
                <Card key={b.battery_type_id} as="article" className="flex flex-col gap-3 p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <Battery size={22} aria-hidden="true" className="shrink-0 text-brand-600" />
                      <span className="font-display text-h3 font-bold text-ink-950">{b.code}</span>
                    </div>
                    <Badge variant={b.balance > 0 ? 'success' : 'danger'}>
                      {b.balance > 0 ? 'In Stock' : 'Out of Stock'}
                    </Badge>
                  </div>

                  <div className="text-sm text-foreground-muted">{b.name}</div>

                  <div className="border-t border-border pt-3">
                    <div className="text-overline uppercase text-foreground-muted">
                      CURRENT BALANCE
                    </div>
                    <div
                      className={cn(
                        'font-display text-h1 font-extrabold tabular-nums',
                        b.balance > 0 ? 'text-ink-950' : 'text-danger-fg',
                      )}
                    >
                      {b.balance} pcs
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-2 rounded-control bg-raised p-2 text-xs text-foreground-muted">
                    <div>
                      <div>Received</div>
                      <strong className="tabular-nums text-ink-950">{b.total_received}</strong>
                    </div>
                    <div>
                      <div>Consumed</div>
                      <strong className="tabular-nums text-ink-950">{b.total_consumed}</strong>
                    </div>
                    <div>
                      <div>Adjusted</div>
                      <strong className="tabular-nums text-ink-950">{b.total_adjusted}</strong>
                    </div>
                  </div>
                </Card>
              ))}
            </div>
          )}

          {/* TAB 2: RECONCILIATION REPORT (WF r8) */}
          {activeTab === 'reconciliation' && reconciliation && (
            <div className="flex flex-col gap-5">
              {/* Date Filters & Tie-Out Banner */}
              <Card className="flex flex-wrap items-center justify-between gap-4 p-5">
                <div className="flex flex-wrap items-end gap-3">
                  <div>
                    <label htmlFor="battery-recon-from" className="form-label">
                      From Date:
                    </label>
                    <Input
                      id="battery-recon-from"
                      type="date"
                      value={fromDate}
                      onChange={(e) => {
                        setFromDate(e.target.value);
                      }}
                    />
                  </div>

                  <div>
                    <label htmlFor="battery-recon-to" className="form-label">
                      To Date:
                    </label>
                    <Input
                      id="battery-recon-to"
                      type="date"
                      value={toDate}
                      onChange={(e) => {
                        setToDate(e.target.value);
                      }}
                    />
                  </div>
                </div>

                <div
                  className={cn(
                    'flex items-center gap-2 rounded-full border px-4 py-2 text-sm font-bold',
                    reconciliation.ties_out
                      ? 'border-success-border bg-success-soft text-success-fg'
                      : 'border-danger-border bg-danger-soft text-danger-fg',
                  )}
                >
                  {reconciliation.ties_out ? (
                    <>
                      <CheckCircle size={18} aria-hidden="true" className="shrink-0" />
                      Report Ties Out Perfectly (Discrepancy: 0)
                    </>
                  ) : (
                    <>
                      <AlertTriangle size={18} aria-hidden="true" className="shrink-0" />
                      Discrepancy Detected: {reconciliation.discrepancy} pcs
                    </>
                  )}
                </div>
              </Card>

              {/* Summary KPIs */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <StatTile
                  label="Pieces checked"
                  value={`${String(reconciliation.pieces_checked)} pcs`}
                  tone="neutral"
                />
                <StatTile
                  label="Pieces battery replaced"
                  value={`${String(reconciliation.pieces_with_battery_replaced)} pcs`}
                  tone="brand"
                />
                <StatTile
                  label="Batteries installed"
                  value={`${String(reconciliation.batteries_installed)} pcs`}
                  tone="neutral"
                />
                <StatTile
                  label="Ledger deductions"
                  value={`${String(reconciliation.battery_stock_movements)} pcs`}
                  tone="success"
                />
              </div>

              {/* By Type Breakdown Table */}
              <Card className="p-5">
                <h3 className="m-0 mb-4 text-body font-bold text-ink-950">
                  Reconciliation By Battery Type
                </h3>

                <div className="overflow-x-auto">
                  <table className={tableCls}>
                    <thead>
                      <tr className="text-foreground-muted">
                        <th className={th}>Battery Type</th>
                        <th className={th}>Installed (Receiving Records)</th>
                        <th className={th}>Consumed (Ledger Movements)</th>
                        <th className={th}>Discrepancy</th>
                        <th className={th}>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {reconciliation.by_battery_type.map((row) => (
                        <tr key={row.battery_type_id} className={rowCls}>
                          <td className={cn(td, 'font-semibold text-ink-950')}>
                            {row.battery_type_code} ({row.battery_type_name})
                          </td>
                          <td className={cn(td, 'tabular-nums')}>{row.batteries_installed}</td>
                          <td className={cn(td, 'tabular-nums')}>{row.battery_stock_movements}</td>
                          <td
                            className={cn(
                              td,
                              'font-semibold tabular-nums',
                              row.discrepancy === 0 ? 'text-success-fg' : 'text-danger-fg',
                            )}
                          >
                            {row.discrepancy}
                          </td>
                          <td className={td}>
                            <Badge variant={row.ties_out ? 'success' : 'danger'}>
                              {row.ties_out ? 'Ties Out' : 'Mismatch'}
                            </Badge>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>
            </div>
          )}

          {/* TAB 3: CONSUMPTION LEDGER */}
          {activeTab === 'movements' && (
            <Card className="p-5">
              <h3 className="m-0 mb-4 text-body font-bold text-ink-950">
                Battery Stock Movements Ledger
              </h3>
              {movements.length === 0 ? (
                <div className="p-8 text-center text-foreground-muted">
                  No battery movements recorded yet.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className={tableCls}>
                    <thead>
                      <tr className="text-foreground-muted">
                        <th className={th}>Date & Time</th>
                        <th className={th}>Type</th>
                        <th className={th}>Movement</th>
                        <th className={th}>Qty</th>
                        <th className={th}>From Location</th>
                        <th className={th}>Reference</th>
                      </tr>
                    </thead>
                    <tbody>
                      {movements.map((m) => (
                        <tr key={m.id} className={rowCls}>
                          <td className={cn(td, 'text-foreground-muted')}>
                            {new Date(m.created_at).toLocaleString()}
                          </td>
                          <td className={cn(td, 'font-semibold')}>{m.battery_type_code}</td>
                          <td className={td}>
                            <Badge variant={m.movement_type === 'CONSUME' ? 'warning' : 'info'}>
                              {m.movement_type}
                            </Badge>
                          </td>
                          <td className={cn(td, 'font-bold tabular-nums')}>{m.qty} pcs</td>
                          <td className={td}>{m.from_location || '-'}</td>
                          <td className={cn(td, 'text-foreground-muted')}>
                            {m.reference_type || '-'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          )}

          {/* TAB 4: ADJUSTMENTS */}
          {activeTab === 'adjustments' && (
            <Card className="p-5">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <h3 className="m-0 text-body font-bold text-ink-950">
                  Battery Adjustments & Approvals
                </h3>
                {canManage && (
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => {
                      setShowAdjustmentModal(true);
                    }}
                  >
                    + Request Adjustment
                  </Button>
                )}
              </div>

              {adjustments.length === 0 ? (
                <div className="p-8 text-center text-foreground-muted">
                  No adjustments requested yet.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className={tableCls}>
                    <thead>
                      <tr className="text-foreground-muted">
                        <th className={th}>Requested At</th>
                        <th className={th}>Type</th>
                        <th className={th}>Qty</th>
                        <th className={th}>Reason</th>
                        <th className={th}>Requested By</th>
                        <th className={th}>Status</th>
                        {canApprove && <th className={th}>Action</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {adjustments.map((adj) => (
                        <tr key={adj.id} className={rowCls}>
                          <td className={cn(td, 'text-foreground-muted')}>
                            {new Date(adj.requested_at).toLocaleDateString()}
                          </td>
                          <td className={cn(td, 'font-semibold')}>{adj.battery_type_code}</td>
                          <td
                            className={cn(
                              td,
                              'font-bold tabular-nums',
                              adj.qty > 0 ? 'text-success-fg' : 'text-danger-fg',
                            )}
                          >
                            {adj.qty > 0 ? `+${String(adj.qty)}` : adj.qty}
                          </td>
                          <td className={td}>{adj.reason}</td>
                          <td className={td}>{adj.requested_by_name}</td>
                          <td className={td}>
                            <Badge
                              variant={
                                adj.status === 'APPROVED'
                                  ? 'success'
                                  : adj.status === 'REJECTED'
                                    ? 'danger'
                                    : 'warning'
                              }
                            >
                              {adj.status}
                            </Badge>
                          </td>
                          {canApprove && (
                            <td className={td}>
                              {adj.status === 'PENDING' && (
                                <div className="flex gap-2">
                                  <Button
                                    type="button"
                                    variant="primary"
                                    size="sm"
                                    onClick={() => {
                                      void handleApproveAdjustment(adj.id);
                                    }}
                                  >
                                    Approve
                                  </Button>
                                  <Button
                                    type="button"
                                    variant="secondary"
                                    size="sm"
                                    onClick={() => {
                                      void handleRejectAdjustment(adj.id);
                                    }}
                                  >
                                    Reject
                                  </Button>
                                </div>
                              )}
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          )}
        </>
      )}

      {/* Modal: Receive Batteries */}
      {showReceiptModal && (
        <Modal
          title="Receive Batteries into Store"
          isOpen={showReceiptModal}
          onClose={() => {
            setShowReceiptModal(false);
          }}
        >
          <form
            onSubmit={(e) => {
              void handleCreateReceipt(e);
            }}
            className="flex flex-col gap-4"
          >
            {modalError && <ErrorState error={modalError} />}

            <div>
              <label htmlFor="battery-receipt-type" className="form-label">
                Battery Type
              </label>
              <Select
                id="battery-receipt-type"
                value={receiptType}
                onChange={(e) => {
                  setReceiptType(e.target.value);
                }}
                placeholder=""
                options={types.map((t) => ({ value: t.code, label: `${t.code} - ${t.name}` }))}
                required
              />
            </div>

            <div>
              <label htmlFor="battery-receipt-qty" className="form-label">
                Quantity Received
              </label>
              <Input
                id="battery-receipt-qty"
                type="number"
                min={1}
                value={receiptQty}
                onChange={(e) => {
                  setReceiptQty(parseInt(e.target.value) || 0);
                }}
                required
              />
            </div>

            <div>
              <label htmlFor="battery-receipt-ref" className="form-label">
                Supplier / PO Reference
              </label>
              <Input
                id="battery-receipt-ref"
                type="text"
                value={receiptRef}
                onChange={(e) => {
                  setReceiptRef(e.target.value);
                }}
                placeholder="e.g. PO-88219 / Supplier Ref"
                required
              />
            </div>

            <div>
              <label htmlFor="battery-receipt-notes" className="form-label">
                Notes (Optional)
              </label>
              <Input
                id="battery-receipt-notes"
                type="text"
                value={receiptNotes}
                onChange={(e) => {
                  setReceiptNotes(e.target.value);
                }}
              />
            </div>

            <div className="mt-4 flex flex-wrap justify-end gap-3">
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setShowReceiptModal(false);
                }}
                disabled={modalSubmitting}
              >
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={modalSubmitting}>
                {modalSubmitting ? 'Receiving...' : 'Confirm Receipt'}
              </Button>
            </div>
          </form>
        </Modal>
      )}

      {/* Modal: Request Adjustment */}
      {showAdjustmentModal && (
        <Modal
          title="Request Battery Adjustment"
          isOpen={showAdjustmentModal}
          onClose={() => {
            setShowAdjustmentModal(false);
          }}
        >
          <form
            onSubmit={(e) => {
              void handleCreateAdjustment(e);
            }}
            className="flex flex-col gap-4"
          >
            {modalError && <ErrorState error={modalError} />}

            <div>
              <label htmlFor="battery-adj-type" className="form-label">
                Battery Type
              </label>
              <Select
                id="battery-adj-type"
                value={adjType}
                onChange={(e) => {
                  setAdjType(e.target.value);
                }}
                placeholder=""
                options={types.map((t) => ({ value: t.code, label: `${t.code} - ${t.name}` }))}
                required
              />
            </div>

            <div>
              <label htmlFor="battery-adj-qty" className="form-label">
                Adjustment Quantity (+ for found stock, - for write-off/damage)
              </label>
              <Input
                id="battery-adj-qty"
                type="number"
                value={adjQty}
                onChange={(e) => {
                  setAdjQty(parseInt(e.target.value) || 0);
                }}
                required
              />
            </div>

            <div>
              <label htmlFor="battery-adj-reason" className="form-label">
                Mandatory Reason (Audited)
              </label>
              <Input
                id="battery-adj-reason"
                type="text"
                value={adjReason}
                onChange={(e) => {
                  setAdjReason(e.target.value);
                }}
                placeholder="e.g. Physical inventory count correction, expired cells discarded"
                required
              />
            </div>

            <div className="mt-4 flex flex-wrap justify-end gap-3">
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setShowAdjustmentModal(false);
                }}
                disabled={modalSubmitting}
              >
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={modalSubmitting}>
                {modalSubmitting ? 'Requesting...' : 'Submit Request'}
              </Button>
            </div>
          </form>
        </Modal>
      )}
    </PageFrame>
  );
}
