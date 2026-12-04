import React, { useId, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, AlertCircle, X } from 'lucide-react';

import { cn } from '@/lib/utils';

import { Button } from './Button';
import { useOverlay } from './useOverlay';

export interface ConfirmDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void | Promise<void>;
  title: string;
  description?: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  confirmVariant?: 'primary' | 'danger';
  isLoading?: boolean;
  /** Body content between the description and the buttons (e.g. PromptDialog's field). */
  children?: React.ReactNode;
  /** Disable the confirm button (e.g. a required field is empty). */
  confirmDisabled?: boolean;
}

/**
 * Confirmation (DEC-79 kit; replaces window.confirm / alert): role=alertdialog, focus starts on
 * Cancel (the safe choice) unless the dialog has a field, danger tone for destructive actions.
 * Centred at every width (tests/e2e/modal_centering.spec.ts).
 */
export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  isOpen,
  onClose,
  onConfirm,
  title,
  description,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  confirmVariant = 'primary',
  isLoading = false,
  children,
  confirmDisabled = false,
}) => {
  const titleId = useId();
  const descId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);

  useOverlay(isOpen, onClose, { closeOnEscape: !isLoading });
  useEffect(() => {
    if (isOpen && children === undefined) cancelRef.current?.focus();
  }, [isOpen, children]);

  if (!isOpen) return null;

  return createPortal(
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={description ? descId : undefined}
      data-rms-overlay=""
      className="fixed inset-0 z-[1000] flex items-center justify-center p-3 sm:p-4 bg-ink-950/55 backdrop-blur-[3px] overscroll-contain animate-fade-in motion-reduce:animate-none"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isLoading) onClose();
      }}
    >
      <div className="w-full max-w-md max-h-[90dvh] bg-surface rounded-dialog shadow-elev-xl border border-border overflow-hidden flex flex-col animate-scale-in motion-reduce:animate-none">
        <div className="p-5 flex items-start gap-4 overflow-y-auto min-h-0">
          <div
            className={cn(
              'w-10 h-10 rounded-control flex items-center justify-center flex-shrink-0 border',
              confirmVariant === 'danger'
                ? 'bg-danger-soft text-danger border-danger-border'
                : 'bg-brand-50 text-brand-600 border-brand-100',
            )}
          >
            {confirmVariant === 'danger' ? (
              <AlertTriangle className="w-5 h-5" aria-hidden="true" />
            ) : (
              <AlertCircle className="w-5 h-5" aria-hidden="true" />
            )}
          </div>
          <div className="flex-1 min-w-0 pt-0.5">
            <h2
              id={titleId}
              className="m-0 font-display text-base font-semibold text-ink-950 leading-tight"
            >
              {title}
            </h2>
            {description ? (
              <div id={descId} className="text-sm text-foreground-muted mt-2 leading-relaxed">
                {description}
              </div>
            ) : null}
            {children ? <div className="mt-3">{children}</div> : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isLoading}
            aria-label="Close"
            className="text-ink-400 hover:text-ink-700 hover:bg-raised rounded-control transition-colors -mr-2 -mt-2 min-w-[44px] min-h-[44px] flex items-center justify-center flex-shrink-0 disabled:opacity-50 focus-visible:shadow-focus focus-visible:outline-none"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="bg-raised/70 px-5 py-3.5 border-t border-border flex flex-col-reverse sm:flex-row sm:items-center justify-end gap-2.5 flex-shrink-0">
          <Button
            ref={cancelRef}
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={isLoading}
            className="w-full sm:w-auto"
          >
            {cancelLabel}
          </Button>
          <Button
            type="button"
            variant={confirmVariant}
            onClick={() => {
              void onConfirm();
            }}
            isLoading={isLoading}
            disabled={confirmDisabled}
            className="w-full sm:w-auto"
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
};
