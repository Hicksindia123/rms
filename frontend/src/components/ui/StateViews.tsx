import React, { useState } from 'react';
import { AlertTriangle, Inbox, Loader2, RotateCcw, Copy, Check } from 'lucide-react';
import { Button } from './Button';
import { cn } from '@/lib/utils';

/** CLAUDE.md rule h: every screen has loading, empty, error (retry + request id) and success. */

export const LoadingState: React.FC<{ label?: string; className?: string }> = ({
  label = 'Loading…',
  className,
}) => (
  <div
    role="status"
    aria-live="polite"
    className={cn(
      'flex items-center justify-center gap-2.5 py-10 px-4 text-ink-500 font-medium text-sm',
      className,
    )}
  >
    <Loader2 size={18} className="animate-spin text-brand-600 flex-shrink-0" aria-hidden="true" />
    <span>{label}</span>
  </div>
);

export const EmptyState: React.FC<{
  title: string;
  hint?: string;
  action?: React.ReactNode;
  icon?: React.ReactNode;
  className?: string;
}> = ({ title, hint, action, icon, className }) => (
  <div
    className={cn(
      'flex flex-col items-center justify-center text-center py-12 px-6 border border-dashed border-border-strong rounded-2xl bg-surface/70 shadow-xs',
      className,
    )}
  >
    <div className="w-12 h-12 rounded-2xl bg-raised flex items-center justify-center text-ink-400 mb-3.5 shadow-subtle">
      {icon || <Inbox size={24} aria-hidden="true" />}
    </div>
    <p className="text-base font-semibold text-ink-800 m-0">{title}</p>
    {hint ? (
      <p className="text-xs sm:text-sm text-ink-500 mt-1 max-w-sm leading-normal">{hint}</p>
    ) : null}
    {action ? <div className="mt-4">{action}</div> : null}
  </div>
);

export interface ErrorLike {
  message: string;
  code?: string;
  requestId?: string | null;
}

export const ErrorState: React.FC<{
  error: ErrorLike;
  onRetry?: () => void;
  title?: string;
  className?: string;
}> = ({ error, onRetry, title = 'Something went wrong', className }) => {
  const [copied, setCopied] = useState(false);

  const handleCopyRequestId = () => {
    if (error.requestId) {
      void navigator.clipboard.writeText(error.requestId);
      setCopied(true);
      setTimeout(() => {
        setCopied(false);
      }, 2000);
    }
  };

  return (
    <div
      role="alert"
      className={cn(
        'p-4 sm:p-5 rounded-2xl border border-danger-border bg-danger-soft/60 shadow-xs transition-all',
        className,
      )}
    >
      <div className="flex items-start gap-3.5">
        <div className="w-9 h-9 rounded-xl bg-danger-border/50 text-danger flex items-center justify-center flex-shrink-0 mt-0.5">
          <AlertTriangle size={18} aria-hidden="true" />
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold text-danger-fg m-0">{title}</p>
          <p className="text-xs sm:text-sm text-danger-fg mt-1 break-words leading-relaxed">
            {error.message}
          </p>
          {error.code || error.requestId ? (
            <div className="mt-2.5 flex flex-wrap items-center gap-2 text-xs text-danger/90 font-mono">
              {error.requestId ? (
                <button
                  type="button"
                  onClick={handleCopyRequestId}
                  title="Click to copy request ID"
                  className="inline-flex items-center gap-1.5 bg-danger-soft hover:bg-danger-border/60 px-2 py-0.5 rounded-md border border-danger-border text-danger-fg transition-colors cursor-pointer"
                >
                  <span>Request ID: {error.requestId}</span>
                  {copied ? <Check size={11} className="text-success" /> : <Copy size={11} />}
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
      {onRetry ? (
        <div className="mt-3.5 pl-[3.125rem] flex items-center">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onRetry}
            className="border-danger-border text-danger-fg hover:bg-danger-soft"
          >
            <RotateCcw size={14} aria-hidden="true" />
            <span>Retry</span>
          </Button>
        </div>
      ) : null}
    </div>
  );
};
