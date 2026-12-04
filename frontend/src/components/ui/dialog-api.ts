import { createContext, useContext, type ReactNode } from 'react';

/**
 * Promise API for confirmations and prompts (DEC-79 kit; replaces window.confirm / prompt).
 * `const confirm = useConfirm(); if (!(await confirm({ title: '…' }))) return;`
 * Kept apart from DialogProvider.tsx so that file only exports components (react-refresh).
 */
export interface ConfirmOptions {
  title: string;
  description?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Destructive action: danger tone. */
  danger?: boolean;
}

export interface PromptOptions {
  title: string;
  description?: ReactNode;
  fieldLabel: string;
  placeholder?: string;
  submitLabel?: string;
  cancelLabel?: string;
  required?: boolean;
  danger?: boolean;
  maxLength?: number;
}

export interface DialogApi {
  confirm: (opts: ConfirmOptions) => Promise<boolean>;
  /** Resolves the trimmed text, or null when cancelled. */
  prompt: (opts: PromptOptions) => Promise<string | null>;
}

export const DialogContext = createContext<DialogApi | null>(null);

function useDialogApi(): DialogApi {
  const api = useContext(DialogContext);
  if (!api) throw new Error('useConfirm / usePrompt need <DialogProvider> (src/app/App.tsx)');
  return api;
}

export function useConfirm(): DialogApi['confirm'] {
  return useDialogApi().confirm;
}

export function usePrompt(): DialogApi['prompt'] {
  return useDialogApi().prompt;
}
