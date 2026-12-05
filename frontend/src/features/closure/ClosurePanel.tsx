import { useCallback, useState } from 'react';
import { CheckCircle2, CircleSlash, Lock, Printer, RotateCcw, XCircle } from 'lucide-react';

import {
  Badge,
  Button,
  Callout,
  Card,
  ErrorState,
  LoadingState,
  Modal,
  Textarea,
} from '@/components/ui';
import { formatDateTime, humanize } from '@/features/goods-slips/format';
import { useApiQuery } from '@/hooks/useApiQuery';
import { toApiError, type ApiError } from '@/lib/api/client';
import { cn } from '@/lib/utils';

import {
  closureApi,
  failedItemsOf,
  formatDuration,
  type ChecklistItem,
  type ClosureState,
} from './api';

interface Props {
  gsId: string;
  /** Navigate to the screen that fixes a failing item (hash route). */
  onNavigate: (path: string) => void;
  onOpenCertificate: () => void;
  /** The GS changed status (closed / reopened): the detail page reloads. */
  onChanged: () => void;
}

/** P3-07: live closure checklist (G-15, BR-38, BR-39); the backend is authoritative. */
export function ClosurePanel({ gsId, onNavigate, onOpenCertificate, onChanged }: Props) {
  const fetcher = useCallback(() => closureApi.state(gsId), [gsId]);
  const query = useApiQuery<ClosureState>(fetcher);
  const [closeOpen, setCloseOpen] = useState(false);
  const [reopenOpen, setReopenOpen] = useState(false);

  if (query.error) return <ErrorState error={query.error} onRetry={query.reload} />;
  if (!query.data || query.data.gs_id !== gsId) return <LoadingState label="Evaluating closure…" />;
  const s = query.data;
  const closed = s.status === 'CLOSED';
  const applicable = s.items.filter((i) => i.applicable);
  const failing = applicable.filter((i) => !i.passed).length;

  return (
    <div className="grid gap-5">
      <Card className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="m-0 font-display text-h3 font-semibold text-ink-950">
              {closed ? 'Closed' : 'Closure checklist'}
            </h2>
            <p className="m-0 mt-1 break-words text-sm text-foreground-muted">
              {closed && s.closure
                ? `${s.closure.closure_label ?? humanize(s.closure.closure_type)} · ${formatDateTime(s.closure.closed_at)}${s.closure.closed_by_name ? ` · ${s.closure.closed_by_name}` : ''}`
                : `Closes as ${s.expected_closure_label ?? humanize(s.expected_closure_type)} · ${failing === 0 ? 'all checks pass' : `${String(failing)} check(s) failing`}`}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {closed ? (
              <Button
                type="button"
                variant="outline"
                onClick={onOpenCertificate}
                leftIcon={<Printer size={16} aria-hidden="true" />}
              >
                Closure certificate
              </Button>
            ) : null}
            {s.can_reopen ? (
              <Button
                type="button"
                variant="danger"
                onClick={() => {
                  setReopenOpen(true);
                }}
                leftIcon={<RotateCcw size={16} aria-hidden="true" />}
              >
                Reopen
              </Button>
            ) : null}
            {!closed && s.can_close ? (
              <Button
                type="button"
                variant="primary"
                disabled={!s.all_passed}
                title={s.all_passed ? undefined : 'Every applicable check must pass'}
                onClick={() => {
                  setCloseOpen(true);
                }}
                leftIcon={<Lock size={16} aria-hidden="true" />}
              >
                Close GS
              </Button>
            ) : null}
          </div>
        </div>
        {s.closure?.reopen_reason ? (
          <Callout tone="warning" role="status" className="mt-3">
            Reopened {formatDateTime(s.closure.reopened_at)}
            {s.closure.reopened_by_name ? ` by ${s.closure.reopened_by_name}` : ''}:{' '}
            {s.closure.reopen_reason}
          </Callout>
        ) : null}
      </Card>

      {!closed ? (
        <ul className="m-0 grid list-none gap-2 p-0">
          {s.items.map((item) => (
            <ChecklistRow key={item.code} item={item} onNavigate={onNavigate} />
          ))}
        </ul>
      ) : null}

      <section>
        <h2 className="m-0 mb-2 font-display text-h3 font-semibold text-ink-950">
          Lifecycle · {formatDuration(s.total_duration_seconds)}
        </h2>
        <ol className="m-0 grid list-none gap-1.5 p-0">
          {s.lifecycle.map((st, i) => (
            <li
              key={`${st.status}-${String(i)}`}
              className="flex flex-wrap justify-between gap-2 rounded-card border border-border bg-surface px-3 py-2 shadow-xs"
            >
              <span className="font-semibold text-ink-900">{humanize(st.status)}</span>
              <span className="text-sm tabular-nums text-foreground-muted">
                {formatDateTime(st.entered_at)} ·{' '}
                {st.left_at || st.status === 'CLOSED'
                  ? formatDuration(st.duration_seconds)
                  : `${formatDuration(st.duration_seconds)} so far`}
              </span>
            </li>
          ))}
        </ol>
      </section>

      {closeOpen ? (
        <CloseDialog
          state={s}
          onClose={() => {
            setCloseOpen(false);
          }}
          onDone={(next) => {
            query.setData(next);
            setCloseOpen(false);
            onChanged();
          }}
          onRefresh={query.reload}
        />
      ) : null}
      {reopenOpen ? (
        <ReopenDialog
          gsId={gsId}
          gsNo={s.gs_no}
          onClose={() => {
            setReopenOpen(false);
          }}
          onDone={(next) => {
            query.setData(next);
            setReopenOpen(false);
            onChanged();
          }}
        />
      ) : null}
    </div>
  );
}

function ChecklistRow({
  item,
  onNavigate,
}: {
  item: ChecklistItem;
  onNavigate: (path: string) => void;
}) {
  const icon = !item.applicable ? (
    <CircleSlash size={20} aria-hidden="true" className="text-foreground-muted" />
  ) : item.passed ? (
    <CheckCircle2 size={20} aria-hidden="true" className="text-success" />
  ) : (
    <XCircle size={20} aria-hidden="true" className="text-danger" />
  );
  return (
    <li
      data-testid={`check-${item.code}`}
      data-passed={item.applicable ? String(item.passed) : 'na'}
      className={cn(
        'flex items-start gap-2.5 rounded-card border bg-surface p-3 shadow-xs',
        item.applicable && !item.passed ? 'border-danger-border' : 'border-border',
        !item.applicable && 'opacity-70',
      )}
    >
      <span className="mt-0.5 shrink-0">{icon}</span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <strong className="break-words text-ink-950">{humanize(item.code)}</strong>
          <Badge variant="neutral">{item.rule_ref}</Badge>
          {!item.applicable ? <Badge variant="neutral">Not applicable</Badge> : null}
        </div>
        <div className="mt-0.5 break-words text-sm text-ink-800">{item.explanation}</div>
      </div>
      {item.fix && item.applicable && !item.passed ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="shrink-0"
          onClick={() => {
            if (item.fix) onNavigate(item.fix.path);
          }}
        >
          {item.fix.label}
        </Button>
      ) : null}
    </li>
  );
}

function CloseDialog({
  state,
  onClose,
  onDone,
  onRefresh,
}: {
  state: ClosureState;
  onClose: () => void;
  onDone: (next: ClosureState) => void;
  onRefresh: () => void;
}) {
  const [remarks, setRemarks] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const failed = error ? failedItemsOf(error.details) : [];
  return (
    <Modal isOpen onClose={onClose} title={`Close ${state.gs_no}`}>
      <p className="mt-0 text-ink-800">
        Closes as{' '}
        <strong>{state.expected_closure_label ?? humanize(state.expected_closure_type)}</strong>.
        The checklist is re-evaluated by the server and frozen with the closure.
      </p>
      <label htmlFor="close-remarks" className="mb-1.5 block font-medium text-ink-800">
        Closure remarks (optional)
      </label>
      <Textarea
        id="close-remarks"
        value={remarks}
        onChange={(e) => {
          setRemarks(e.target.value);
        }}
      />
      {error ? (
        <div className="mt-3">
          <ErrorState error={error} title="The goods slip was not closed" />
          {failed.length > 0 ? (
            <ul
              className="m-0 mt-2 list-disc pl-5 text-sm text-ink-800"
              data-testid="close-failures"
            >
              {failed.map((f) => (
                <li key={f.code}>
                  <strong>{humanize(f.code)}</strong> ({f.rule_ref}): {f.explanation}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          variant="secondary"
          onClick={() => {
            if (failed.length > 0) onRefresh();
            onClose();
          }}
          disabled={busy}
        >
          Cancel
        </Button>
        <Button
          type="button"
          variant="primary"
          isLoading={busy}
          onClick={() => {
            setBusy(true);
            setError(null);
            closureApi
              .close(state.gs_id, remarks.trim() || null)
              .then(onDone)
              .catch((err: unknown) => {
                setError(toApiError(err));
              })
              .finally(() => {
                setBusy(false);
              });
          }}
        >
          Close GS
        </Button>
      </div>
    </Modal>
  );
}

function ReopenDialog({
  gsId,
  gsNo,
  onClose,
  onDone,
}: {
  gsId: string;
  gsNo: string;
  onClose: () => void;
  onDone: (next: ClosureState) => void;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  return (
    <Modal isOpen onClose={onClose} title={`Reopen ${gsNo}`}>
      <p className="mt-0 text-ink-800">
        The goods slip returns to commercial resolution. The reason is kept on the closure record
        and in the audit trail.
      </p>
      <label htmlFor="reopen-reason" className="mb-1.5 block font-medium text-ink-800">
        Reason (mandatory)
      </label>
      <Textarea
        id="reopen-reason"
        value={reason}
        onChange={(e) => {
          setReason(e.target.value);
        }}
      />
      {error ? (
        <div className="mt-3">
          <ErrorState error={error} title="The goods slip was not reopened" />
        </div>
      ) : null}
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>
          Keep closed
        </Button>
        <Button
          type="button"
          variant="danger"
          isLoading={busy}
          disabled={reason.trim().length < 5}
          onClick={() => {
            setBusy(true);
            setError(null);
            closureApi
              .reopen(gsId, reason.trim())
              .then(onDone)
              .catch((err: unknown) => {
                setError(toApiError(err));
              })
              .finally(() => {
                setBusy(false);
              });
          }}
        >
          Reopen
        </Button>
      </div>
    </Modal>
  );
}
