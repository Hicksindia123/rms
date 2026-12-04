import React, { useEffect, useState } from 'react';
import { Check, Copy } from 'lucide-react';

import { cn } from '@/lib/utils';

/**
 * Copies `value` to the clipboard. Shows a check for 1.5 s; when the clipboard is unavailable the
 * error is reported in the button's label (never swallowed, CLAUDE.md j) and logged.
 */
export const CopyButton: React.FC<{ value: string; label?: string; className?: string }> = ({
  value,
  label = 'Copy',
  className,
}) => {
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
      onClick={() => {
        navigator.clipboard.writeText(value).then(
          () => {
            setState('copied');
          },
          (err: unknown) => {
            console.error('Copy to clipboard failed', err);
            setState('failed');
          },
        );
      }}
    >
      {state === 'copied' ? (
        <Check size={14} className="text-success" aria-hidden="true" />
      ) : (
        <Copy size={14} aria-hidden="true" />
      )}
    </button>
  );
};
