import { useCallback, useState } from 'react';
import QRCode from 'qrcode';
import { ArrowLeft, Printer } from 'lucide-react';

import { PageFrame } from '@/components/erp';
import { Button, Card, ErrorState, LoadingState, RadioGroup } from '@/components/ui';
import { useApiQuery } from '@/hooks/useApiQuery';

import { gsApi, type GsTag } from './api';

type Layout = 'a4' | 'label';

interface Props {
  gsId: string;
  onBack: () => void;
}

/** BR-02: one GS_TAG label per carton ("Carton 1 of 3", AMD-03) with a QR (gs_no|id); A4 sheet or label size. */
export function GsTagPrintPage({ gsId, onBack }: Props) {
  const fetcher = useCallback(async () => {
    const t = await gsApi.tag(gsId);
    const qr = await QRCode.toDataURL(t.qr_payload, {
      margin: 1,
      width: 192,
      errorCorrectionLevel: 'M',
    });
    return { tag: t, qr };
  }, [gsId]);
  const query = useApiQuery<{ tag: GsTag; qr: string }>(fetcher);
  const loaded = query.data?.tag.gs_id === gsId ? query.data : null;
  const tag = loaded?.tag ?? null;
  const qr = loaded?.qr ?? null;
  const error = query.error;
  const load = query.reload;
  const [layout, setLayout] = useState<Layout>('a4');

  const toolbar = (
    <div className="no-print flex flex-col gap-2">
      <Button
        type="button"
        variant="ghost"
        onClick={onBack}
        className="-ml-2 self-start"
        leftIcon={<ArrowLeft size={16} aria-hidden="true" />}
      >
        Back to goods slip
      </Button>
      <h1 className="m-0 font-display text-h3 font-bold text-ink-950">Print GS tag</h1>
    </div>
  );

  if (error) {
    return (
      <PageFrame>
        {toolbar}
        <ErrorState error={error} onRetry={load} title="Could not load the tag" />
      </PageFrame>
    );
  }
  if (!tag || !qr) {
    return (
      <PageFrame>
        {toolbar}
        <LoadingState label="Preparing tag…" />
      </PageFrame>
    );
  }

  const fields = tag.sections
    .flatMap((s) => s.fields)
    .filter((f) => f.key !== 'gs_no' && f.key !== 'qr_code');

  return (
    <PageFrame className="print:max-w-none print:gap-0">
      {toolbar}
      <Card className="no-print flex flex-col gap-3 p-4">
        <RadioGroup
          id="tag-layout"
          name="tag-layout"
          value={layout}
          onChange={(v) => {
            setLayout(v === 'label' ? 'label' : 'a4');
          }}
          options={[
            { value: 'a4', label: 'A4 sheet (2 per row)' },
            { value: 'label', label: 'Label printer (100 × 50 mm, one per label)' },
          ]}
        />
        <Button
          type="button"
          variant="primary"
          size="lg"
          className="self-start"
          onClick={() => {
            window.print();
          }}
          leftIcon={<Printer size={18} aria-hidden="true" />}
        >
          Print {String(tag.labels.length)} label{tag.labels.length === 1 ? '' : 's'}
        </Button>
        <p className="m-0 text-xs text-foreground-muted">
          Template {tag.template_code} v{String(tag.template_version)}
        </p>
      </Card>

      <div className={`tag-sheet tag-sheet--${layout}`} data-testid="tag-sheet">
        {tag.labels.map((l) => (
          <article key={l.box_no} className="tag-label" aria-label={`${tag.gs_no} ${l.caption}`}>
            <img className="tag-label__qr" src={qr} alt={`QR code for ${tag.gs_no}`} />
            <div className="min-w-0">
              {tag.layout.header_title ? (
                <p className="tag-label__title">{tag.layout.header_title}</p>
              ) : null}
              <p className="tag-label__gs">{tag.gs_no}</p>
              {fields.map((f) =>
                f.value ? (
                  <p key={f.key} className="tag-label__field">
                    <strong>{f.label}:</strong> {f.value}
                  </p>
                ) : null,
              )}
              <p className="tag-label__box">{l.caption}</p>
            </div>
            {tag.layout.footer_text ? (
              <p className="tag-label__footer">{tag.layout.footer_text}</p>
            ) : null}
          </article>
        ))}
      </div>
    </PageFrame>
  );
}
