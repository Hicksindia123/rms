import React from 'react';
import { AlertTriangle } from 'lucide-react';
import { Button, Modal } from '@/components/ui';
import { cn } from '@/lib/utils';
import type { ConditionOption } from './types';

interface NotAllowedModalProps {
  isOpen: boolean;
  option: ConditionOption | null;
  onConfirm: () => void;
  onCancel: () => void;
}

export const NotAllowedModal: React.FC<NotAllowedModalProps> = ({
  isOpen,
  option,
  onConfirm,
  onCancel,
}) => {
  if (!option) return null;

  const isNo = option.allowed_status === 'NO';

  const getRoutingDescription = () => {
    if (option.system_behavior === 'HAZARD') {
      return 'This item contains hazardous mercury material and will be transferred to HAZARD_QUARANTINE. Safety alerts will be dispatched, and downstream flow is strictly blocked.';
    }
    if (option.system_behavior === 'REJECT_HOLD') {
      return `${option.label} (${option.code}) will be moved to REJECTED_HOLD for return to the sending party (HOLD_PARTY_RETURN).`;
    }
    if (option.system_behavior === 'TO_SPARE_PARTS') {
      return `${option.label} (${option.code}) will be moved to NON_FUNCTIONAL_STORE for spare parts harvesting (TO_SPARE_PARTS).`;
    }
    if (option.system_behavior === 'RECORDED_REJECT') {
      return `${option.label} (${option.code}) will be segregated to REJECTED_HOLD and documented as scrap (RECORDED_REJECT).`;
    }
    if (option.code === 'EO_INNER_CAPILLARY_BROKEN') {
      return `${option.label} requires technical evaluation by a technician (routing hint: EVALUATE).`;
    }
    return (
      option.rule_text ||
      option.next_action_text ||
      'This item will follow non-standard segregated routing.'
    );
  };

  // Kit Modal: portalled, viewport-centred, Escape / backdrop / Close all cancel (useOverlay).
  return (
    <Modal
      isOpen={isOpen}
      onClose={onCancel}
      size="sm"
      title={isNo ? 'Not Allowed Condition Selected' : 'Conditional Condition Selected'}
      footer={
        <>
          <Button type="button" variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="button" variant={isNo ? 'danger' : 'primary'} onClick={onConfirm}>
            Confirm Allocation
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex items-center gap-3">
          <span
            className={cn(
              'grid h-10 w-10 shrink-0 place-items-center rounded-full',
              isNo ? 'bg-danger-soft text-danger' : 'bg-warning-soft text-warning',
            )}
          >
            <AlertTriangle size={22} aria-hidden="true" />
          </span>
          <span className="min-w-0 break-words text-sm text-foreground-muted">
            {option.label} ({option.code})
          </span>
        </div>

        <div className="rounded-card border border-border bg-raised p-4 text-sm leading-relaxed text-ink-800">
          <div className="mb-1 font-semibold">Downstream Routing & Policy:</div>
          <div>{getRoutingDescription()}</div>
          {option.next_action_text && (
            <div className="mt-2 text-xs text-foreground-muted">
              <strong>Next Action:</strong> {option.next_action_text}
            </div>
          )}
        </div>

        <p className="m-0 text-sm text-ink-700">
          Are you sure you want to grade pieces into this condition?
        </p>
      </div>
    </Modal>
  );
};
