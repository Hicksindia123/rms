import React, { useEffect, useRef } from 'react';
import { clsx } from 'clsx';
import { Camera, Trash2 } from 'lucide-react';
import { Button } from './Button';

export interface FileUploadProps {
  id?: string | undefined;
  name: string;
  accept?: string | undefined;
  maxSizeBytes?: number | undefined;
  value?: File | string | null | undefined;
  onChange?: ((file: File | string | null) => void) | undefined;
  error?: string | undefined;
  helperText?: string | undefined;
  disabled?: boolean | undefined;
}

export const FileUpload: React.FC<FileUploadProps> = ({
  id,
  name,
  accept = 'image/*,application/pdf',
  maxSizeBytes,
  value,
  onChange,
  error,
  helperText,
  disabled = false,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const previewImgRef = useRef<HTMLImageElement>(null);

  const isImageDataUrl =
    typeof value === 'string' &&
    (value.startsWith('data:image/') || value.startsWith('blob:') || value.startsWith('http'));
  const isImageFile = value instanceof File && value.type.startsWith('image/');

  // An image File is previewed through an object URL assigned straight to the <img> (no state),
  // and revoked when the value changes or the component unmounts.
  useEffect(() => {
    const img = previewImgRef.current;
    if (!(value instanceof File) || !value.type.startsWith('image/') || !img) return;
    const url = URL.createObjectURL(value);
    img.src = url;
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [value]);

  const showPreview = isImageDataUrl || isImageFile;
  const fileName =
    value instanceof File
      ? value.name
      : typeof value === 'string' && !isImageDataUrl
        ? value
        : null;

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] ?? null;
    if (!file) {
      onChange?.(null);
      return;
    }
    if (file.type.startsWith('image/')) {
      const reader = new FileReader();
      reader.onload = () => {
        onChange?.(reader.result as string);
      };
      reader.readAsDataURL(file);
    } else {
      onChange?.(file);
    }
  };

  const handleClear = () => {
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
    onChange?.(null);
  };

  return (
    <div className="form-control-wrapper" id={id}>
      <input
        ref={fileInputRef}
        type="file"
        name={name}
        accept={accept}
        onChange={handleFileChange}
        disabled={disabled}
        className="hidden"
        id={`${id ?? name}-file-input`}
      />

      {showPreview ? (
        <div className="flex items-center gap-[0.85rem] rounded-md border border-border-strong bg-surface px-3 py-2 shadow-xs">
          <img
            ref={previewImgRef}
            {...(isImageDataUrl ? { src: value } : {})}
            alt="Document Preview"
            className="h-[54px] w-[54px] shrink-0 rounded-[6px] border border-border object-cover"
          />
          <div className="min-w-0 flex-1">
            <span className="block text-[0.8125rem] font-semibold text-ink-950">
              Document Image Attached
            </span>
            <span className="block text-xs text-foreground-muted">
              {fileName ?? 'Image captured and ready'}
            </span>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={() => fileInputRef.current?.click()}
          >
            Change
          </Button>
          {!disabled ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={handleClear}
              // `!`: the .btn--ghost hook rule (unlayered, loads after utilities) sets the colour.
              className="!text-danger-fg"
              aria-label="Remove photo"
            >
              <Trash2 size={15} aria-hidden="true" />
            </Button>
          ) : null}
        </div>
      ) : (
        <div className="flex items-center gap-3 rounded-md border border-dashed border-border-strong bg-raised px-3 py-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={() => fileInputRef.current?.click()}
            leftIcon={<Camera size={15} aria-hidden="true" />}
          >
            <span>{fileName ? 'Change File' : 'Take Photo / Choose File'}</span>
          </Button>

          <span
            className={clsx(
              'flex-1 truncate text-[0.8125rem]',
              fileName ? 'text-foreground' : 'text-foreground-muted',
            )}
          >
            {fileName || 'No picture selected (optional)'}
          </span>

          {fileName && !disabled ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={handleClear}
              className="!text-danger-fg"
            >
              Remove
            </Button>
          ) : null}
        </div>
      )}

      {maxSizeBytes ? (
        <p className="mt-1 text-xs text-foreground-muted">
          Max size: {Math.round(maxSizeBytes / (1024 * 1024))} MB
        </p>
      ) : null}

      {error ? (
        <p className="form-control__error" role="alert">
          {error}
        </p>
      ) : helperText ? (
        <p className="form-control__helper">{helperText}</p>
      ) : null}
    </div>
  );
};
