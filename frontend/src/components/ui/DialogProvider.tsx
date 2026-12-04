import React, { useCallback, useMemo, useRef, useState } from 'react';

import { ConfirmDialog } from './ConfirmDialog';
import { PromptDialog } from './PromptDialog';
import {
  DialogContext,
  type ConfirmOptions,
  type DialogApi,
  type PromptOptions,
} from './dialog-api';

type Pending =
  | { kind: 'confirm'; opts: ConfirmOptions; resolve: (v: boolean) => void }
  | { kind: 'prompt'; opts: PromptOptions; resolve: (v: string | null) => void };

/**
 * Hosts the app's confirm / prompt dialogs (one at a time; a new request while one is open
 * cancels the previous one so no promise is left hanging).
 */
export const DialogProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [pending, setPending] = useState<Pending | null>(null);
  const current = useRef<Pending | null>(null);

  const open = useCallback((p: Pending) => {
    const prev = current.current;
    if (prev) {
      if (prev.kind === 'confirm') prev.resolve(false);
      else prev.resolve(null);
    }
    current.current = p;
    setPending(p);
  }, []);

  const settle = useCallback((value: boolean | string | null) => {
    const p = current.current;
    current.current = null;
    setPending(null);
    if (!p) return;
    if (p.kind === 'confirm') p.resolve(value === true);
    else p.resolve(typeof value === 'string' ? value : null);
  }, []);

  const api = useMemo<DialogApi>(
    () => ({
      confirm: (opts) =>
        new Promise<boolean>((resolve) => {
          open({ kind: 'confirm', opts, resolve });
        }),
      prompt: (opts) =>
        new Promise<string | null>((resolve) => {
          open({ kind: 'prompt', opts, resolve });
        }),
    }),
    [open],
  );

  return (
    <DialogContext.Provider value={api}>
      {children}
      {pending?.kind === 'confirm' ? (
        <ConfirmDialog
          isOpen
          title={pending.opts.title}
          {...(pending.opts.description !== undefined
            ? { description: pending.opts.description }
            : {})}
          confirmLabel={pending.opts.confirmLabel ?? 'Confirm'}
          cancelLabel={pending.opts.cancelLabel ?? 'Cancel'}
          confirmVariant={pending.opts.danger ? 'danger' : 'primary'}
          onClose={() => {
            settle(false);
          }}
          onConfirm={() => {
            settle(true);
          }}
        />
      ) : null}
      {pending?.kind === 'prompt' ? (
        <PromptDialog
          isOpen
          title={pending.opts.title}
          {...(pending.opts.description !== undefined
            ? { description: pending.opts.description }
            : {})}
          fieldLabel={pending.opts.fieldLabel}
          {...(pending.opts.placeholder !== undefined
            ? { placeholder: pending.opts.placeholder }
            : {})}
          submitLabel={pending.opts.submitLabel ?? 'Submit'}
          cancelLabel={pending.opts.cancelLabel ?? 'Cancel'}
          required={pending.opts.required ?? true}
          submitVariant={pending.opts.danger ? 'danger' : 'primary'}
          {...(pending.opts.maxLength !== undefined ? { maxLength: pending.opts.maxLength } : {})}
          onClose={() => {
            settle(null);
          }}
          onSubmit={(v) => {
            settle(v);
          }}
        />
      ) : null}
    </DialogContext.Provider>
  );
};
