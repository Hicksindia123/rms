import { useRef, useState } from 'react';

import { Button, Callout, ErrorState, Field, Input, Modal, Textarea } from '@/components/ui';
import { newIdempotencyKey, toApiError, type ApiError } from '@/lib/api/client';

import { rupees } from './format';

interface Props {
  title: string;
  /** What is credited, e.g. "Order 123 · 2 pcs". */
  subject: string;
  total: string;
  today: string;
  withRemarks?: boolean;
  onClose: () => void;
  onIssue: (
    values: { cnNo: string; cnDate: string; remarks: string | null },
    idempotencyKey: string,
  ) => Promise<void>;
}

/** The one confirmation before a Credit Note is issued (offline and E-Commerce, DEC-104). The
 * value is not typed: it is the total of the sheet the user checked. */
export function IssueCnDialog({
  title,
  subject,
  total,
  today,
  withRemarks = false,
  onClose,
  onIssue,
}: Props) {
  const [cnNo, setCnNo] = useState('');
  const [cnDate, setCnDate] = useState(today);
  const [remarks, setRemarks] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  // One key per dialog: a repeated click or a retry after a lost answer cannot issue twice.
  const key = useRef(newIdempotencyKey());
  const valid = cnNo.trim() !== '' && cnDate !== '' && cnDate <= today;

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await onIssue({ cnNo: cnNo.trim(), cnDate, remarks: remarks.trim() || null }, key.current);
    } catch (err) {
      console.error('Issuing the credit note failed', { err });
      const apiError = toApiError(err);
      setError(apiError);
      if (apiError.status !== 0) key.current = newIdempotencyKey();
      setBusy(false);
    }
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      closeOnBackdrop={false}
      title={title}
      footer={
        <>
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="primary"
            isLoading={busy}
            disabled={!valid}
            onClick={() => {
              void submit();
            }}
          >
            Issue CN for {rupees(total)}
          </Button>
        </>
      }
    >
      <div className="space-y-4" data-testid="issue-cn-dialog">
        <p className="m-0 break-words">
          {subject}
          <strong className="mt-1 block font-mono text-lg text-ink-950">{rupees(total)}</strong>
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="CN Number" required>
            {(control) => (
              <Input
                {...control}
                maxLength={60}
                autoComplete="off"
                value={cnNo}
                onChange={(e) => {
                  setCnNo(e.target.value);
                }}
              />
            )}
          </Field>
          <Field
            label="CN Date"
            required
            error={cnDate > today ? 'The CN Date cannot be in the future.' : undefined}
          >
            {(control) => (
              <Input
                {...control}
                type="date"
                max={today}
                value={cnDate}
                onChange={(e) => {
                  setCnDate(e.target.value);
                }}
              />
            )}
          </Field>
        </div>
        {withRemarks ? (
          <Field label="Remarks (optional)">
            {(control) => (
              <Textarea
                {...control}
                rows={2}
                maxLength={500}
                value={remarks}
                onChange={(e) => {
                  setRemarks(e.target.value);
                }}
              />
            )}
          </Field>
        ) : null}
        <Callout tone="warning">
          An issued Credit Note cannot be changed or issued again. Its calculation is stored with
          it.
        </Callout>
        {error ? <ErrorState error={error} title="Credit note not issued" /> : null}
      </div>
    </Modal>
  );
}
