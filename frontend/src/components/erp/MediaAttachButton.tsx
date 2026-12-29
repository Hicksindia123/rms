import { useRef, useState } from 'react';
import type { ChangeEvent, ReactNode } from 'react';
import { Camera, Images, Paperclip, Video } from 'lucide-react';

import { Button, Modal, type ButtonProps } from '@/components/ui';
import { hasNativeCamera } from '@/lib/media/camera';

import { CameraDialog } from './CameraDialog';

export interface MediaAttachButtonProps {
  kind: 'video' | 'image';
  /** Button text, also the title of the choice (e.g. "Attach video for carton 2"). */
  label: string;
  /** Accepted types of the gallery / file choice. */
  accept: string;
  /** Several files at once from the gallery (the camera gives one at a time). */
  multiple?: boolean;
  maxBytes?: number | undefined;
  onFiles: (files: File[]) => void;
  disabled?: boolean;
  isLoading?: boolean;
  variant?: ButtonProps['variant'];
  className?: string;
  buttonTestId?: string;
  cameraTestId?: string;
  fileInputId?: string;
  fileTestId?: string;
}

/**
 * DEC-103: one Attach button → **Camera** (record / take it now) or **Gallery / Files**.
 * Phones open their own camera app; computers record in CameraDialog. Checking the files (type,
 * size) stays with the caller, the same for both ways.
 */
export function MediaAttachButton({
  kind,
  label,
  accept,
  multiple = false,
  maxBytes,
  onFiles,
  disabled = false,
  isLoading = false,
  variant = 'outline',
  className,
  buttonTestId,
  cameraTestId,
  fileInputId,
  fileTestId,
}: MediaAttachButtonProps) {
  const [open, setOpen] = useState<'choice' | 'camera' | null>(null);
  const nativeRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const isVideo = kind === 'video';

  const onPicked = (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    // Cleared so the same file can be picked again.
    e.target.value = '';
    if (files.length > 0) onFiles(files);
  };

  return (
    <>
      <Button
        type="button"
        variant={variant}
        className={className}
        disabled={disabled}
        isLoading={isLoading}
        data-testid={buttonTestId}
        leftIcon={<Paperclip size={16} aria-hidden="true" />}
        onClick={() => {
          setOpen('choice');
        }}
      >
        {label}
      </Button>

      {/* Outside the dialog on purpose: the inputs must stay mounted while the phone's camera or
          gallery is open, or the chosen file is lost. */}
      <input
        ref={nativeRef}
        type="file"
        accept={isVideo ? 'video/*' : 'image/*'}
        capture="environment"
        hidden
        disabled={disabled}
        data-testid={cameraTestId}
        aria-label={`${label}: camera`}
        onChange={onPicked}
      />
      <input
        ref={fileRef}
        id={fileInputId}
        type="file"
        accept={accept}
        multiple={multiple}
        hidden
        disabled={disabled}
        data-testid={fileTestId}
        aria-label={`${label}: gallery or files`}
        onChange={onPicked}
      />

      <Modal
        isOpen={open === 'choice'}
        onClose={() => {
          setOpen(null);
        }}
        title={label}
        size="sm"
      >
        <div className="grid grid-cols-2 gap-3">
          <Choice
            testId="attach-camera"
            icon={isVideo ? <Video size={28} /> : <Camera size={28} />}
            title="Camera"
            hint={isVideo ? 'Record a video now' : 'Take a photo now'}
            onClick={() => {
              if (hasNativeCamera()) {
                setOpen(null);
                nativeRef.current?.click();
              } else {
                setOpen('camera');
              }
            }}
          />
          <Choice
            testId="attach-gallery"
            icon={<Images size={28} />}
            title="Gallery / Files"
            hint={isVideo ? 'Choose a saved video' : 'Choose saved files'}
            onClick={() => {
              setOpen(null);
              fileRef.current?.click();
            }}
          />
        </div>
      </Modal>

      {open === 'camera' ? (
        <CameraDialog
          kind={kind}
          title={label}
          maxBytes={maxBytes}
          onClose={() => {
            setOpen(null);
          }}
          onCapture={(file) => {
            setOpen(null);
            onFiles([file]);
          }}
        />
      ) : null}
    </>
  );
}

function Choice({
  testId,
  icon,
  title,
  hint,
  onClick,
}: {
  testId: string;
  icon: ReactNode;
  title: string;
  hint: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      className="flex min-h-[7.5rem] cursor-pointer flex-col items-center justify-center gap-1.5 rounded-card border border-border-strong bg-surface p-3 text-center transition-colors hover:border-brand-600 hover:bg-brand-50 focus-visible:shadow-focus focus-visible:outline-none"
    >
      <span className="text-brand-600" aria-hidden="true">
        {icon}
      </span>
      <span className="text-sm font-semibold text-ink-950">{title}</span>
      <span className="text-xs text-foreground-muted">{hint}</span>
    </button>
  );
}
