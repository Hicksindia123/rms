import React, { useId } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, AlertCircle, X } from 'lucide-react';
import { Button } from './Button';
import { cn } from '@/lib/utils';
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
}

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
}) => {
  const titleId = useId();
  const descId = useId();

  useOverlay(isOpen, onClose, { closeOnEscape: !isLoading });

  if (!isOpen) return null;

  // Portalled to <body> so it is always centred in the viewport (see useOverlay).
  return createPortal(
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={description ? descId : undefined}
      data-rms-overlay=""
      className="fixed inset-0 z-[1000] flex items-center justify-center p-3 sm:p-4 bg-slate-900/50 backdrop-blur-sm overscroll-contain"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isLoading) onClose();
      }}
    >
      <div className="w-full max-w-md max-h-[90dvh] bg-white rounded-2xl shadow-dialog border border-slate-200/80 overflow-hidden flex flex-col">
        <div className="p-5 flex items-start gap-4 overflow-y-auto min-h-0">
          <div
            className={cn(
              'w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0',
              confirmVariant === 'danger'
                ? 'bg-rose-50 text-rose-600 border border-rose-100'
                : 'bg-blue-50 text-blue-600 border border-blue-100',
            )}
          >
            {confirmVariant === 'danger' ? (
              <AlertTriangle className="w-5 h-5" aria-hidden="true" />
            ) : (
              <AlertCircle className="w-5 h-5" aria-hidden="true" />
            )}
          </div>
          <div className="flex-1 min-w-0 pt-0.5">
            <h2 id={titleId} className="text-base font-semibold text-slate-900 leading-tight">
              {title}
            </h2>
            {description && (
              <div id={descId} className="text-sm text-slate-500 mt-2 leading-relaxed">
                {description}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isLoading}
            aria-label="Close"
            className="text-slate-400 hover:text-slate-600 rounded-lg transition-colors -mr-2 -mt-2 min-w-[44px] min-h-[44px] flex items-center justify-center flex-shrink-0 disabled:opacity-50"
          >
            <X size={16} />
          </button>
        </div>

        <div className="bg-slate-50/80 px-5 py-3.5 border-t border-slate-100 flex flex-col-reverse sm:flex-row sm:items-center justify-end gap-2.5 flex-shrink-0">
          <Button
            type="button"
            variant="outline"
            size="md"
            onClick={onClose}
            disabled={isLoading}
            className="min-h-[44px] px-4 font-medium w-full sm:w-auto"
          >
            {cancelLabel}
          </Button>
          <Button
            type="button"
            variant={confirmVariant}
            size="md"
            onClick={() => {
              void onConfirm();
            }}
            isLoading={isLoading}
            className="min-h-[44px] px-4 font-medium shadow-sm w-full sm:w-auto"
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
};
