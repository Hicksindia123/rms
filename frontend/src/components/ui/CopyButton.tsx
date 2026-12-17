import React, { useEffect, useState } from 'react';
import { Check, Copy } from 'lucide-react';

import { cn } from '@/lib/utils';

import { Button } from './Button';

/**
 * Copies `value` to the clipboard. Shows a check for 1.5 s; when the clipboard is unavailable the
 * error is reported in the button's label (never swallowed, CLAUDE.md j) and logged.
 * `showLabel` renders a normal outline button with the label next to the icon.
 */
export const CopyButton: React.FC<{
  value: string;
  label?: string;
  className?: string;
  showLabel?: boolean;
}> = ({ value, label = 'Copy', className, showLabel = false }) => {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    if (state === 'idle') return undefined;
    const t = setTimeout(() => {
      setState('idle');
    }, 1500);
    return () => {
      clearTimeout(t);
    };
  }, [state]);

  const name = state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : label;
  const copy = () => {
    // Undefined on plain http (only https and localhost expose the clipboard).
    const clipboard = navigator.clipboard as Clipboard | undefined;
    if (!clipboard) {
      console.error('Copy to clipboard failed: the clipboard is not available on this page');
      setState('failed');
      return;
    }
    clipboard.writeText(value).then(
      () => {
        setState('copied');
      },
      (err: unknown) => {
        console.error('Copy to clipboard failed', err);
        setState('failed');
      },
    );
  };
  const size = showLabel ? 16 : 14;
  const icon =
    state === 'copied' ? (
      <Check size={size} className="text-success" aria-hidden="true" />
    ) : (
      <Copy size={size} aria-hidden="true" />
    );

  if (showLabel) {
    return (
      <Button
        type="button"
        variant="outline"
        className={cn('min-h-[44px]', className)}
        aria-live="polite"
        leftIcon={icon}
        onClick={copy}
      >
        {name}
      </Button>
    );
  }
  return (
    <button
      type="button"
      aria-label={name}
      title={name}
      className={cn(
        // 44 px hit area (rule h) without growing the line: negative margins
        'kit-copy -my-2.5 inline-grid h-11 w-11 shrink-0 place-items-center rounded-control text-ink-400 transition-colors hover:bg-ink-50 hover:text-ink-700 focus-visible:shadow-focus focus-visible:outline-none',
        className,
      )}
      onClick={copy}
    >
      {icon}
    </button>
  );
};
