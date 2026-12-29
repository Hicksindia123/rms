import React from 'react';
import { FileVideo, Image as ImageIcon, Trash2 } from 'lucide-react';

import { MediaAttachButton } from '@/components/erp';
import { Button } from '@/components/ui';

import { formatBytes } from './uploads';

interface Props {
  id: string;
  label: string;
  required?: boolean;
  kind: 'video' | 'image';
  /** Accepted MIME types + extensions (from the form config). */
  accept: string;
  multiple?: boolean;
  /** Largest single file: a camera recording stops before it. */
  maxBytes?: number | undefined;
  files: File[];
  onChange: (files: File[]) => void;
  error?: string | null | undefined;
  helper?: string | undefined;
  disabled?: boolean;
}

/**
 * File picker of the E-Commerce gate form (DEC-73). DEC-103 (user request 2026-12-29): Attach offers
 * the camera as well as the gallery; before, it was gallery only.
 */
export const MediaPicker: React.FC<Props> = ({
  id,
  label,
  required = false,
  kind,
  accept,
  multiple = false,
  maxBytes,
  files,
  onChange,
  error,
  helper,
  disabled = false,
}) => {
  const Icon = kind === 'video' ? FileVideo : ImageIcon;
  const total = files.reduce((n, f) => n + f.size, 0);
  return (
    <div
      className="space-y-2"
      role="group"
      aria-labelledby={`${id}-label`}
      data-testid={`picker-${id}`}
    >
      <span id={`${id}-label`} className="form-control__label">
        {label}
        {required ? <span className="text-danger-fg"> *</span> : null}
      </span>
      {files.length > 0 ? (
        <ul className="m-0 list-none space-y-2 p-0">
          {files.map((f, i) => (
            <li
              key={`${f.name}-${String(i)}`}
              className="flex min-h-[44px] items-center gap-2 rounded-lg border border-border bg-surface px-3 py-2"
            >
              <Icon className="h-4 w-4 shrink-0 text-foreground-muted" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate text-sm">{f.name}</span>
              <span className="shrink-0 text-xs text-foreground-muted">{formatBytes(f.size)}</span>
              <Button
                type="button"
                variant="ghost"
                className="min-h-[44px] min-w-[44px] shrink-0"
                aria-label={`Remove ${f.name}`}
                disabled={disabled}
                onClick={() => {
                  onChange(files.filter((_, j) => j !== i));
                }}
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {multiple || files.length === 0 ? (
        <MediaAttachButton
          kind={kind}
          label={
            kind === 'video'
              ? 'Attach video'
              : files.length === 0
                ? 'Attach images'
                : 'Add more images'
          }
          accept={accept}
          multiple={multiple}
          maxBytes={maxBytes}
          className="min-h-[44px] w-full sm:w-auto"
          disabled={disabled}
          fileInputId={id}
          cameraTestId={`${id}-camera-input`}
          onFiles={(picked) => {
            onChange(multiple ? [...files, ...picked] : picked.slice(0, 1));
          }}
        />
      ) : null}
      {multiple && files.length > 0 ? (
        <p className="form-control__helper">Total {formatBytes(total)}</p>
      ) : null}
      {error ? (
        <p className="form-control__error" role="alert">
          {error}
        </p>
      ) : helper ? (
        <p className="form-control__helper">{helper}</p>
      ) : null}
    </div>
  );
};
