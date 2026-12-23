/**
 * DEC-92 (user spec 2026-12-18): the Intermediate Store RI decides Allowed / Not Allowed for every
 * item line and condition split right after the categorisation lock. Finalising opens the
 * transfer slips (hard gate: service + DB). Labels come from the setting store_analysis.verdicts
 * (rule e). Loading / empty / error (retry + request id) / success states; 360 px friendly.
 * DEC-95: a line with a system verdict rule (Admin -> Verdict Rules) is decided and locked; RI
 * decides only the other lines (service 422 VERDICT_RULE_LOCKED + DB trigger).
 */
import React, { useCallback, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Lock, ShieldCheck } from 'lucide-react';

import {
  Badge,
  Button,
  Callout,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  LoadingState,
  QtyStepper,
  StickyActionBar,
} from '@/components/ui';
import { PageHeader } from '@/components/erp';
import { useApiQuery } from '@/hooks/useApiQuery';
import { newIdempotencyKey } from '@/lib/api/client';
import { formatDateTime } from '@/features/goods-slips/format';

import {
  type GsVerdict,
  type VerdictLine,
  itemVerdictsApi,
  lineKey,
  ruleNotAllowed,
  verdictErrorMessage,
} from './api';

interface Props {
  gsId: string;
  onBack: () => void;
}

export function ItemVerdictPage({ gsId, onBack }: Props): React.ReactElement {
  const fetcher = useCallback(() => itemVerdictsApi.get(gsId), [gsId]);
  const query = useApiQuery<GsVerdict>(fetcher);
  // RI's edits on top of the stored verdict (stored value, else 0 = all Allowed).
  const [edits, setEdits] = useState<Record<string, number>>({});
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const idem = useRef<string>(newIdempotencyKey());

  const valueOf = useCallback(
    (l: VerdictLine): number => ruleNotAllowed(l) ?? edits[lineKey(l)] ?? l.not_allowed_qty ?? 0,
    [edits],
  );
  const d = query.data;
  const notAllowedTotal = useMemo(
    () => (d ? d.lines.reduce((s, l) => s + valueOf(l), 0) : 0),
    [d, valueOf],
  );

  if (query.error) {
    return (
      <ErrorState
        title="Allowed / Not Allowed could not be loaded"
        error={query.error}
        onRetry={query.reload}
      />
    );
  }
  if (query.loading || !d) return <LoadingState label="Loading the goods slip…" />;
  const totals = { total: d.total_qty, notAllowed: notAllowedTotal };
  const { allowed: allowedLabel, not_allowed: notAllowedLabel } = d.labels;
  const title = `${allowedLabel} / ${notAllowedLabel}`;
  const editable = d.can_edit && !saved;
  // DEC-95: lines without a system rule are RI's to decide.
  const open = d.lines.filter((l) => ruleNotAllowed(l) === null);
  const ruled = d.lines.length - open.length;

  const setAll = (toNotAllowed: boolean) => {
    setEdits(Object.fromEntries(open.map((l) => [lineKey(l), toNotAllowed ? l.qty : 0])));
  };

  const finalise = async () => {
    setBusy(true);
    setSaveError(null);
    try {
      const out = await itemVerdictsApi.finalise(
        d.gs_id,
        open.map((l) => ({
          gs_item_id: l.gs_item_id,
          condition_field_id: l.condition_field_id,
          not_allowed_qty: valueOf(l),
        })),
        idem.current,
      );
      idem.current = newIdempotencyKey();
      setSaved(true);
      setConfirm(false);
      setEdits({});
      query.setData(out);
    } catch (err) {
      setSaveError(verdictErrorMessage(err));
      setConfirm(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-4 pb-28" data-testid="item-verdict-page">
      <PageHeader
        title={title}
        subtitle={`${d.gs_no}${d.party_name ? ` · ${d.party_name}` : ''}`}
        icon={<ShieldCheck size={20} aria-hidden="true" />}
        back={{ label: 'Transfer Slips', onClick: onBack }}
        meta={
          d.finalised ? (
            <Badge variant="success" data-testid="verdict-finalised">
              Finalised
            </Badge>
          ) : (
            <Badge variant="warning">Not finalised</Badge>
          )
        }
      />

      {!d.verdict_required ? (
        <Callout tone="info" role="status">
          {d.gs_no} needs no {title} decision (a goods slip locked before this step, or a Complete
          Sales Return).
        </Callout>
      ) : null}

      {saved ? (
        <Callout tone="success" role="status" data-testid="verdict-saved">
          <span className="inline-flex items-center gap-2">
            <CheckCircle2 size={16} aria-hidden="true" />
            {title} finalised: {d.allowed_qty} pc {allowedLabel}, {d.not_allowed_qty} pc{' '}
            {notAllowedLabel}. The goods slip can now go on its transfer slip.
          </span>
        </Callout>
      ) : d.finalised ? (
        <Callout tone="neutral" role="status">
          Finalised by {d.finalised_by_name ?? '—'} on {formatDateTime(d.finalised_at)}.
          {d.can_edit ? ' You can still change it until the transfer slip is generated.' : ''}
        </Callout>
      ) : d.verdict_required ? (
        <Callout tone="info" role="status">
          {open.length > 0
            ? `Decide for every item how many pieces are ${allowedLabel} and how many ${notAllowedLabel}.`
            : 'Every item is decided by a system rule.'}{' '}
          The transfer slip can be generated only after you finalise.
        </Callout>
      ) : null}
      {d.verdict_required && ruled > 0 && !saved ? (
        <Callout tone="neutral" role="status" data-testid="verdict-rule-note">
          <span className="inline-flex items-start gap-2">
            <Lock size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
            <span>
              {ruled} line{ruled === 1 ? ' is' : 's are'} decided by a system rule and locked. Only
              the Admin changes the rules (Admin Panel, Verdict Rules).
            </span>
          </span>
        </Callout>
      ) : null}

      {saveError ? (
        <Callout tone="danger" role="alert" data-testid="verdict-error">
          {saveError}
        </Callout>
      ) : null}

      {d.lines.length === 0 ? (
        <EmptyState title="No items to decide" hint="This goods slip has no pieces left." />
      ) : (
        <>
          {editable && open.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setAll(false);
                }}
              >
                All {allowedLabel}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setAll(true);
                }}
              >
                All {notAllowedLabel}
              </Button>
            </div>
          ) : null}
          <ul className="m-0 flex list-none flex-col gap-3 p-0" data-testid="verdict-lines">
            {d.lines.map((l) => (
              <VerdictRow
                key={lineKey(l)}
                line={l}
                notAllowed={editable ? valueOf(l) : (l.not_allowed_qty ?? ruleNotAllowed(l) ?? 0)}
                editable={editable && ruleNotAllowed(l) === null}
                allowedLabel={allowedLabel}
                notAllowedLabel={notAllowedLabel}
                onChange={(v) => {
                  setEdits((prev) => ({ ...prev, [lineKey(l)]: v }));
                }}
              />
            ))}
          </ul>
        </>
      )}

      {editable && d.lines.length > 0 ? (
        <StickyActionBar
          label={`${title} actions`}
          summary={
            <span data-testid="verdict-totals">
              {totals.total - totals.notAllowed} {allowedLabel} · {totals.notAllowed}{' '}
              {notAllowedLabel}
            </span>
          }
        >
          <Button
            type="button"
            onClick={() => {
              setConfirm(true);
            }}
            disabled={busy}
          >
            Finalise
          </Button>
        </StickyActionBar>
      ) : saved ? (
        <div>
          <Button type="button" onClick={onBack}>
            Back to Transfer Slips
          </Button>
        </div>
      ) : null}

      <ConfirmDialog
        isOpen={confirm}
        onClose={() => {
          setConfirm(false);
        }}
        onConfirm={finalise}
        isLoading={busy}
        title={`Finalise ${title}?`}
        confirmLabel="Finalise"
        description={
          <span>
            {d.gs_no}: {totals.total - totals.notAllowed} pc {allowedLabel}, {totals.notAllowed} pc{' '}
            {notAllowedLabel}. After the transfer slip is generated it cannot change here; a party
            objection then goes to Management.
          </span>
        }
      />
    </div>
  );
}

function VerdictRow({
  line,
  notAllowed,
  editable,
  allowedLabel,
  notAllowedLabel,
  onChange,
}: {
  line: VerdictLine;
  notAllowed: number;
  editable: boolean;
  allowedLabel: string;
  notAllowedLabel: string;
  onChange: (value: number) => void;
}): React.ReactElement {
  const name = `${line.product_name}${line.condition_label ? `, ${line.condition_label}` : ''}`;
  return (
    <li data-testid="verdict-line">
      <Card as="div" className="p-3 sm:p-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 space-y-1">
            <p className="m-0 break-words text-sm font-semibold text-ink-900">
              #{line.line_no} {line.product_name}
            </p>
            <div className="flex flex-wrap items-center gap-1.5">
              {line.condition_label ? (
                <Badge variant="neutral">{line.condition_label}</Badge>
              ) : null}
              {line.store_name ? <Badge variant="info">{line.store_name}</Badge> : null}
              {line.rule_verdict ? (
                <Badge variant="warning" data-testid="verdict-rule-badge">
                  <span className="inline-flex items-center gap-1">
                    <Lock size={12} aria-hidden="true" />
                    System rule
                  </span>
                </Badge>
              ) : null}
              <span className="text-xs text-foreground-muted">{line.qty} pc</span>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-sm text-ink-700" data-testid="verdict-allowed">
              {allowedLabel}: <b>{line.qty - notAllowed}</b>
            </span>
            {editable ? (
              <span className="flex items-center gap-2 text-sm text-ink-700">
                <span aria-hidden="true">{notAllowedLabel}</span>
                <QtyStepper
                  value={notAllowed}
                  max={line.qty}
                  onChange={onChange}
                  label={`${notAllowedLabel} pieces, ${name}`}
                  tone="danger"
                />
              </span>
            ) : (
              <span className="text-sm text-ink-700">
                {notAllowedLabel}: <b>{notAllowed}</b>
              </span>
            )}
          </div>
        </div>
      </Card>
    </li>
  );
}
