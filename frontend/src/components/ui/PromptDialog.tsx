import React, { useEffect, useId, useRef, useState } from 'react';

import { ConfirmDialog } from './ConfirmDialog';

export interface PromptDialogProps {
  isOpen: boolean;
  onClose: () => void;
  /** Called with the trimmed text. */
  onSubmit: (value: string) => void | Promise<void>;
  title: string;
  description?: React.ReactNode;
  /** Visible label of the text field. */
  fieldLabel: string;
  placeholder?: string;
  submitLabel?: string;
  cancelLabel?: string;
  /** The text is required (Submit stays disabled while it is empty). Default true. */
  required?: boolean;
  submitVariant?: 'primary' | 'danger';
  maxLength?: number;
  isLoading?: boolean;
}

/** Text prompt (DEC-79 kit; replaces window.prompt): a ConfirmDialog with a labelled textarea. */
export const PromptDialog: React.FC<PromptDialogProps> = (props) =>
  // Mounted only while open, so the text starts empty every time it opens.
  props.isOpen ? <OpenPrompt {...props} /> : null;

const OpenPrompt: React.FC<PromptDialogProps> = ({
  isOpen,
  onClose,
  onSubmit,
  title,
  description,
  fieldLabel,
  placeholder,
  submitLabel = 'Submit',
  cancelLabel = 'Cancel',
  required = true,
  submitVariant = 'primary',
  maxLength = 500,
  isLoading = false,
}) => {
  const [value, setValue] = useState('');
  const id = useId();
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    // focus after the portal mounted
    const t = setTimeout(() => ref.current?.focus(), 0);
    return () => {
      clearTimeout(t);
    };
  }, []);
  const empty = value.trim().length === 0;
  return (
    <ConfirmDialog
      isOpen={isOpen}
      onClose={onClose}
      onConfirm={() => onSubmit(value.trim())}
      title={title}
      {...(description !== undefined ? { description } : {})}
      confirmLabel={submitLabel}
      cancelLabel={cancelLabel}
      confirmVariant={submitVariant}
      isLoading={isLoading}
      confirmDisabled={required && empty}
    >
      <label htmlFor={id} className="mb-1.5 block text-sm font-medium text-ink-800">
        {fieldLabel}
        {required ? (
          <span className="ml-0.5 text-danger" aria-label="required">
            *
          </span>
        ) : null}
      </label>
      <textarea
        ref={ref}
        id={id}
        className="textarea"
        rows={3}
        value={value}
        maxLength={maxLength}
        placeholder={placeholder}
        required={required}
        aria-required={required}
        onChange={(e) => {
          setValue(e.target.value);
        }}
      />
      <p
        className="m-0 mt-1 text-right text-xs tabular-nums text-foreground-muted"
        aria-live="polite"
      >
        {value.length}/{maxLength}
      </p>
    </ConfirmDialog>
  );
};
