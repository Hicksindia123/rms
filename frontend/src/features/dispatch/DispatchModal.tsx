import { useEffect, useState } from 'react';
import { AlertCircle, Truck } from 'lucide-react';

import { Button, Callout, Field, Input, Modal, Textarea } from '@/components/ui';
import { toApiError } from '@/lib/api/client';

import { dispatchApi } from './api';
import type { DispatchCandidateLot, DispatchQueueItem, ReplacementDispatch } from './types';

interface Props {
  item: DispatchQueueItem;
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (dispatch: ReplacementDispatch) => void;
}

export function DispatchModal({ item, isOpen, onClose, onSuccess }: Props) {
  const [dispatchQty, setDispatchQty] = useState(item.pending_qty);
  const [transporter, setTransporter] = useState('DTDC Express');
  const [docketNo, setDocketNo] = useState('');
  const [vehicleNo, setVehicleNo] = useState('');
  const [refDocNo, setRefDocNo] = useState('');
  const [refDocDate, setRefDocDate] = useState(new Date().toISOString().split('T')[0]);
  const [overrideReason, setOverrideReason] = useState('');
  const [notes, setNotes] = useState('');

  // Lots for SEND_REPAIRED
  const [candidateLots, setCandidateLots] = useState<DispatchCandidateLot[]>([]);
  const [selectedLotId, setSelectedLotId] = useState<string>('');
  const [loadingLots, setLoadingLots] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isSendRepaired = item.action_code === 'SEND_REPAIRED';
  const isOverdispatch = dispatchQty > item.pending_qty;

  // Enter the loading state when a new lot lookup is due (adjusted during render, not
  // synchronously inside the effect).
  const lotsRequestKey = isOpen && isSendRepaired ? `${item.product_id}|${item.gs_item_id}` : null;
  const [prevLotsRequestKey, setPrevLotsRequestKey] = useState<string | null>(null);
  if (prevLotsRequestKey !== lotsRequestKey) {
    setPrevLotsRequestKey(lotsRequestKey);
    if (lotsRequestKey !== null) setLoadingLots(true);
  }

  useEffect(() => {
    if (isOpen && isSendRepaired) {
      dispatchApi
        .getCandidateLots(item.product_id, item.gs_item_id)
        .then((lots) => {
          setCandidateLots(lots);
          if (lots.length > 0 && lots[0]) {
            setSelectedLotId(lots[0].lot_id);
          }
        })
        .catch((err: unknown) => {
          setError(toApiError(err).message);
        })
        .finally(() => {
          setLoadingLots(false);
        });
    }
  }, [isOpen, isSendRepaired, item.product_id, item.gs_item_id]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!transporter.trim()) {
      setError('Transporter name is required');
      return;
    }
    if (isSendRepaired && !selectedLotId) {
      setError('A FUNCTIONAL_REPAIRED lot must be selected for dispatch');
      return;
    }
    if (isOverdispatch && !overrideReason.trim()) {
      setError('RM override_reason is required when dispatching more than planned quantity');
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const res = await dispatchApi.createDispatch({
        gs_id: item.gs_id,
        dispatch_type: item.action_code,
        transporter: transporter.trim(),
        docket_no: docketNo.trim() || undefined,
        vehicle_no: vehicleNo.trim() || undefined,
        ref_doc_no: refDocNo.trim() || undefined,
        ref_doc_date: refDocDate || undefined,
        override_reason: overrideReason.trim() || undefined,
        notes: notes.trim() || undefined,
        lines: [
          {
            gs_item_id: item.gs_item_id,
            qty: dispatchQty,
            lot_id: isSendRepaired ? selectedLotId : null,
          },
        ],
      });

      onSuccess(res);
      onClose();
    } catch (err) {
      setError(toApiError(err).message);
    } finally {
      setSubmitting(false);
    }
  };

  // Escape and the X button share this handler; like the old Escape guard, closing is ignored
  // while the dispatch request is in flight.
  const requestClose = () => {
    if (!submitting) onClose();
  };

  const formId = `dispatch-form-${item.gs_item_id}`;

  // Kit Modal: portalled, role=dialog, viewport-centred (useOverlay). Data-entry dialog, so a
  // backdrop click does not discard typed input.
  return (
    <Modal
      isOpen={isOpen}
      onClose={requestClose}
      title={`Dispatch Replacement (${item.action_code})`}
      size="md"
      closeOnBackdrop={false}
      footer={
        <>
          <Button type="button" variant="outline" size="sm" onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button
            type="submit"
            form={formId}
            size="sm"
            leftIcon={<Truck className="h-4 w-4" aria-hidden="true" />}
            disabled={submitting || (isSendRepaired && !selectedLotId)}
          >
            {submitting ? 'Dispatching...' : `Confirm Dispatch (${String(dispatchQty)} Pcs)`}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        <p className="m-0 text-xs text-foreground-muted break-words">
          Goods Slip: <strong className="text-ink-900">{item.gs_no}</strong> • Party:{' '}
          <strong className="text-ink-900">{item.party_name}</strong>
        </p>

        {error && (
          <Callout
            tone="danger"
            icon={<AlertCircle className="h-4 w-4" aria-hidden="true" />}
            className="text-xs"
          >
            <span>{error}</span>
          </Callout>
        )}

        {/* Item Info Box */}
        <div className="space-y-1 rounded-card border border-border bg-raised p-3 text-xs sm:text-sm">
          <div className="font-semibold text-ink-900 break-words">{item.product_name}</div>
          <div className="font-mono text-xs text-foreground-muted">{item.product_code}</div>
          <div className="flex flex-wrap items-center gap-3 pt-1 text-xs">
            <div>
              Planned:{' '}
              <strong className="font-mono tabular-nums text-ink-900">{item.planned_qty}</strong>{' '}
              pcs
            </div>
            <div>
              Dispatched:{' '}
              <strong className="font-mono tabular-nums text-ink-900">{item.dispatched_qty}</strong>{' '}
              pcs
            </div>
            <div>
              Pending:{' '}
              <strong className="font-mono tabular-nums text-brand-700">{item.pending_qty}</strong>{' '}
              pcs
            </div>
          </div>
        </div>

        {/* Dispatch Info Notice */}
        {isSendRepaired ? (
          <Callout tone="success" icon={null} className="text-xs">
            <strong>SEND_REPAIRED:</strong> Consumes FUNCTIONAL_REPAIRED stock from Intermediate or
            Main Store into DISPATCHED location.
          </Callout>
        ) : (
          <Callout tone="info" icon={null} className="text-xs">
            <strong>SEND_NEW:</strong> Dispatched from fresh Main Store stock outside the RMS
            returned-goods ledger. No lot is consumed.
          </Callout>
        )}

        {/* Quantity */}
        <Field label="Dispatch Quantity (Pcs)" required>
          {(control) => (
            <Input
              {...control}
              type="number"
              min={1}
              value={dispatchQty}
              onChange={(e) => {
                setDispatchQty(parseInt(e.target.value) || 1);
              }}
              className="font-mono font-bold tabular-nums"
            />
          )}
        </Field>

        {/* Over-dispatch warning */}
        {isOverdispatch && (
          <Callout tone="warning" title="Over-Dispatch Warning" className="text-xs">
            <p className="m-0">
              Quantity exceeds pending RM allocation ({item.pending_qty} pcs). An RM override reason
              is mandatory.
            </p>
            <Textarea
              placeholder="Reason for overriding planned RM allocation..."
              aria-label="Over-dispatch override reason"
              value={overrideReason}
              onChange={(e) => {
                setOverrideReason(e.target.value);
              }}
              className="mt-1.5"
              rows={2}
              required
            />
          </Callout>
        )}

        {/* Repaired Lot Selector (for SEND_REPAIRED only) */}
        {isSendRepaired && (
          <Field label="Source Repaired Lot" required>
            {(control) =>
              loadingLots ? (
                <div className="text-xs text-foreground-muted">
                  Loading available repaired lots...
                </div>
              ) : candidateLots.length === 0 ? (
                <Callout tone="danger" icon={null} className="text-xs">
                  No FUNCTIONAL_REPAIRED lots with stock found for this product. Technical servicing
                  must complete first.
                </Callout>
              ) : (
                <select
                  {...control}
                  value={selectedLotId}
                  onChange={(e) => {
                    setSelectedLotId(e.target.value);
                  }}
                  className="select"
                >
                  {candidateLots.map((lot) => (
                    <option key={lot.lot_id} value={lot.lot_id}>
                      Lot in {lot.location_code} • Avail: {lot.available_qty} pcs{' '}
                      {lot.gs_no ? `(from ${lot.gs_no})` : ''}
                    </option>
                  ))}
                </select>
              )
            }
          </Field>
        )}

        {/* Transporter Details */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Transporter / Courier" required>
            {(control) => (
              <Input
                {...control}
                type="text"
                value={transporter}
                onChange={(e) => {
                  setTransporter(e.target.value);
                }}
              />
            )}
          </Field>
          <Field label="Docket / Tracking No">
            {(control) => (
              <Input
                {...control}
                type="text"
                placeholder="e.g. DKT-77889"
                value={docketNo}
                onChange={(e) => {
                  setDocketNo(e.target.value);
                }}
              />
            )}
          </Field>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Vehicle / Reg No">
            {(control) => (
              <Input
                {...control}
                type="text"
                placeholder="e.g. DL-01-AB-1234"
                value={vehicleNo}
                onChange={(e) => {
                  setVehicleNo(e.target.value);
                }}
              />
            )}
          </Field>
          <Field label="Invoice / Delivery Challan No">
            {(control) => (
              <Input
                {...control}
                type="text"
                placeholder="e.g. DC/2026/099"
                value={refDocNo}
                onChange={(e) => {
                  setRefDocNo(e.target.value);
                }}
              />
            )}
          </Field>
        </div>

        <Field label="Document Date">
          {(control) => (
            <Input
              {...control}
              type="date"
              value={refDocDate}
              onChange={(e) => {
                setRefDocDate(e.target.value);
              }}
            />
          )}
        </Field>

        <Field label="Notes / Remarks">
          {(control) => (
            <Input
              {...control}
              type="text"
              placeholder="Dispatch remarks..."
              value={notes}
              onChange={(e) => {
                setNotes(e.target.value);
              }}
            />
          )}
        </Field>
      </form>
    </Modal>
  );
}
