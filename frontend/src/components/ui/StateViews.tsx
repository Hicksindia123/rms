import React, { useState } from 'react';
import { AlertTriangle, Loader2, RotateCcw, Copy, Check } from 'lucide-react';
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
    className={cn('flex flex-col items-center gap-4 px-4 py-10', className)}
  >
    <div className="flex items-center justify-center gap-2.5 text-sm font-medium text-ink-500">
      <Loader2 size={18} className="flex-shrink-0 animate-spin text-brand-600" aria-hidden="true" />
      <span>{label}</span>
    </div>
    {/* DEC-79 P7: skeleton rows hint at the content that is coming (decorative). */}
    <div className="flex w-full max-w-md flex-col gap-2.5" aria-hidden="true">
      <span className="block h-3 w-3/4 animate-pulse rounded-full bg-sunken motion-reduce:animate-none" />
      <span className="block h-3 w-full animate-pulse rounded-full bg-sunken motion-reduce:animate-none" />
      <span className="block h-3 w-5/6 animate-pulse rounded-full bg-sunken motion-reduce:animate-none" />
    </div>
  </div>
);

/** Empty-state illustration (inline SVG, no external asset), tinted with the module accent. */
const EmptyIllustration: React.FC = () => (
  <svg
    viewBox="0 0 96 72"
    className="mb-3.5 h-[72px] w-24 text-module"
    aria-hidden="true"
    focusable="false"
  >
    <rect x="18" y="10" width="60" height="44" rx="8" className="fill-module-soft" />
    <rect
      x="10"
      y="20"
      width="60"
      height="44"
      rx="8"
      fill="hsl(var(--surface))"
      stroke="currentColor"
      strokeOpacity="0.35"
      strokeWidth="1.5"
    />
    <rect x="20" y="31" width="28" height="4" rx="2" fill="currentColor" fillOpacity="0.55" />
    <rect x="20" y="40" width="40" height="4" rx="2" fill="currentColor" fillOpacity="0.25" />
    <rect x="20" y="49" width="20" height="4" rx="2" fill="currentColor" fillOpacity="0.25" />
    <circle
      cx="74"
      cy="54"
      r="10"
      fill="hsl(var(--surface))"
      stroke="currentColor"
      strokeWidth="1.5"
    />
    <path d="M70 54h8" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
  </svg>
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
    {icon ? (
      <div className="w-12 h-12 rounded-2xl bg-raised flex items-center justify-center text-ink-400 mb-3.5 shadow-subtle">
        {icon}
      </div>
    ) : (
      <EmptyIllustration />
    )}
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
