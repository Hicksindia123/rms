import React, { useId } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useOverlay } from './useOverlay';

export interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  /** Data-entry dialogs pass false so a stray click outside does not discard typed input
   * (Escape and the close button still close). Default true. */
  closeOnBackdrop?: boolean;
}

export const Modal: React.FC<ModalProps> = ({
  isOpen,
  onClose,
  title,
  children,
  footer,
  size = 'md',
  closeOnBackdrop = true,
}) => {
  const titleId = useId();

  useOverlay(isOpen, onClose);

  if (!isOpen) return null;

  const sizeClasses = {
    sm: 'max-w-sm',
    md: 'max-w-lg',
    lg: 'max-w-2xl',
    xl: 'max-w-4xl',
  };

  // Portalled to <body> + fixed/flex-centred: always centred in the viewport regardless of page
  // scroll or a transformed ancestor. 90dvh keeps it on-screen under mobile browser chrome.
  // DEC-79: centred on phones too (not a bottom sheet) — the 2026-12-03 fix for off-screen
  // confirmations is pinned by tests/e2e/modal_centering.spec.ts.
  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      data-rms-overlay=""
      className="fixed inset-0 z-[1000] flex items-center justify-center p-3 sm:p-5 bg-ink-950/55 backdrop-blur-[3px] overscroll-contain animate-fade-in motion-reduce:animate-none"
      onClick={(e) => {
        if (closeOnBackdrop && e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={cn(
          'w-full bg-surface rounded-dialog shadow-elev-xl border border-border max-h-[90dvh] max-w-[calc(100vw-1.5rem)] flex flex-col overflow-hidden animate-scale-in motion-reduce:animate-none',
          sizeClasses[size],
        )}
      >
        <div className="pl-4 pr-3 py-2.5 sm:pl-6 sm:pr-4 sm:py-3.5 border-b border-border flex items-center justify-between gap-3 flex-shrink-0">
          <h2
            id={titleId}
            className="m-0 font-display text-base sm:text-h2 font-bold tracking-tight text-ink-950 leading-snug"
          >
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="text-ink-400 hover:text-ink-800 hover:bg-raised p-2 rounded-control transition-colors -mr-1.5 min-w-[44px] min-h-[44px] flex items-center justify-center focus-visible:shadow-focus focus-visible:outline-none"
          >
            <X size={18} />
          </button>
        </div>

        <div className="p-4 sm:p-6 overflow-y-auto overscroll-contain flex-1 min-h-0 custom-scrollbar text-sm text-ink-700 leading-relaxed">
          {children}
        </div>

        {/* Footer never scrolls: actions stay visible; stacked full-width (primary on top) on phones. */}
        {footer ? (
          <div className="px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6 sm:py-3.5 border-t border-border bg-raised/70 flex flex-col-reverse sm:flex-row sm:items-center justify-end gap-2 sm:gap-2.5 flex-shrink-0 [&>*]:w-full sm:[&>*]:w-auto [&>*]:min-h-[44px]">
            {footer}
          </div>
        ) : null}
      </div>
    </div>,
    document.body,
  );
};
