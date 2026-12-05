import { useState, useRef, useEffect } from 'react';
import { Camera, QrCode, ArrowRight } from 'lucide-react';

import { Button, Callout, Input, Modal } from '@/components/ui';
import { toApiError } from '@/lib/api/client';

import { searchApi } from './api';

interface QrScanModalProps {
  isOpen: boolean;
  onClose: () => void;
  onNavigate: (route: string) => void;
}

export function QrScanModal({ isOpen, onClose, onNavigate }: QrScanModalProps) {
  // Modal renders nothing while closed, so the body remounts (fresh code/error state)
  // every time the modal opens.
  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Scan QR Code / Barcode">
      <QrScanBody onClose={onClose} onNavigate={onNavigate} />
    </Modal>
  );
}

function QrScanBody({ onClose, onNavigate }: Omit<QrScanModalProps, 'isOpen'>) {
  const [scannedCode, setScannedCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const timer = setTimeout(() => inputRef.current?.focus(), 150);
    return () => {
      clearTimeout(timer);
    };
  }, []);

  const handleResolve = async (codeToResolve: string) => {
    const raw = codeToResolve.trim();
    if (!raw) return;
    setBusy(true);
    setError(null);
    try {
      const resp = await searchApi.globalSearch(raw, 5);
      if (resp.direct_match) {
        onClose();
        onNavigate(resp.direct_match.route);
        return;
      }
      if (resp.total > 0 && resp.groups.length > 0) {
        // Navigate to search results with query
        onClose();
        onNavigate(`/search?q=${encodeURIComponent(raw)}`);
        return;
      }
      setError(`No record found for barcode / QR: "${raw}"`);
    } catch (err: unknown) {
      // Was swallowed with a generic text (rule j): log it and show the request id.
      const e = toApiError(err);
      console.error('QR / barcode lookup failed', e);
      setError(
        `Search lookup failed. Please try again.${e.requestId ? ` (Request ID: ${e.requestId})` : ''}`,
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <p className="m-0 text-sm text-foreground-muted">
        Scan a Goods Slip QR tag, Container Barcode, or enter docket/batch code:
      </p>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void handleResolve(scannedCode);
        }}
        className="flex gap-2"
      >
        <div className="relative min-w-0 flex-1 [&_.input]:pl-10">
          <QrCode
            size={18}
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-foreground-muted"
          />
          <Input
            ref={inputRef}
            type="text"
            aria-label="Barcode or QR code"
            placeholder="e.g. GS/2026/00001, CONT-A-01..."
            value={scannedCode}
            onChange={(e) => {
              setScannedCode(e.target.value);
            }}
            disabled={busy}
            autoFocus
          />
        </div>
        <Button
          type="submit"
          variant="primary"
          isLoading={busy}
          disabled={!scannedCode.trim()}
          rightIcon={<ArrowRight size={16} aria-hidden="true" />}
        >
          Go
        </Button>
      </form>

      <div className="flex flex-col items-center gap-2 rounded-card border-2 border-dashed border-border-strong bg-raised p-6 text-center">
        <Camera size={32} aria-hidden="true" className="text-foreground-muted" />
        <div className="text-sm font-semibold text-ink-800">Hardware Scanners Supported</div>
        <div className="max-w-[300px] text-xs text-foreground-muted">
          Handheld USB or Bluetooth barcode/QR scanners type directly into the field and press Enter
          automatically.
        </div>
      </div>

      {error ? (
        <Callout tone="danger" role="alert">
          {error}
        </Callout>
      ) : null}

      <div className="mt-2 flex justify-end">
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
