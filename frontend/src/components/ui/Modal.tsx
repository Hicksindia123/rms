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
}

export const Modal: React.FC<ModalProps> = ({
  isOpen,
  onClose,
  title,
  children,
  footer,
  size = 'md',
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
  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      data-rms-overlay=""
      className="fixed inset-0 z-[1000] flex items-center justify-center p-3 sm:p-5 bg-[#0b1230]/55 backdrop-blur-sm overscroll-contain"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={cn(
          'w-full bg-white rounded-3xl shadow-[0_32px_80px_-24px_rgba(11,18,48,0.5)] border border-white/60 max-h-[90dvh] max-w-[calc(100vw-1.5rem)] flex flex-col overflow-hidden animate-fade-up',
          sizeClasses[size],
        )}
      >
        <div className="pl-4 pr-3 py-2.5 sm:px-6 sm:py-4 border-b border-slate-100 flex items-center justify-between gap-3 flex-shrink-0 bg-gradient-to-r from-brand-50/80 to-white">
          <h2
            id={titleId}
            className="m-0 text-base sm:text-lg font-bold tracking-tight text-slate-900 leading-snug"
          >
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="text-slate-400 hover:text-slate-700 hover:bg-slate-100 p-2 rounded-lg transition-colors -mr-1.5 min-w-[44px] min-h-[44px] flex items-center justify-center"
          >
            <X size={18} />
          </button>
        </div>

        <div className="p-4 sm:p-6 overflow-y-auto overscroll-contain flex-1 min-h-0 custom-scrollbar text-sm text-slate-700 leading-relaxed">
          {children}
        </div>

        {/* Footer never scrolls: actions stay visible; stacked full-width (primary on top) on phones. */}
        {footer ? (
          <div className="px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6 sm:py-3.5 border-t border-slate-100 bg-slate-50/80 flex flex-col-reverse sm:flex-row sm:items-center justify-end gap-2 sm:gap-2.5 flex-shrink-0 [&>*]:w-full sm:[&>*]:w-auto [&>*]:min-h-[44px]">
            {footer}
          </div>
        ) : null}
      </div>
    </div>,
    document.body,
  );
};
