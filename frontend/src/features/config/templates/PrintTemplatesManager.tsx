import { useEffect, useState } from 'react';
import { Printer, Eye } from 'lucide-react';
import { apiRequest, toApiError } from '@/lib/api/client';
import { PageFrame, PageHeader } from '@/components/erp';
import { Badge, Callout, Card } from '@/components/ui';
import { cn } from '@/lib/utils';

export interface PrintTemplateItem {
  id: string;
  code: string;
  name: string;
  version_no: number;
  status: string;
  layout: {
    paper_size?: string;
    orientation?: string;
    show_logo?: boolean;
    header_title?: string;
    header_subtitle?: string;
    footer_text?: string;
    sections?: Array<{ id: string; title: string; fields: string[] }>;
    signature_blocks?: Array<{ label: string; role: string }>;
  };
}

export interface SampleDataResponse {
  code: string;
  sample_data: Record<string, unknown>;
  data_dictionary: Array<{ field: string; description: string }>;
}

export function PrintTemplatesManager() {
  const [templates, setTemplates] = useState<PrintTemplateItem[]>([]);
  const [selectedCode, setSelectedCode] = useState<string>('REPLACEMENT_SLIP');
  const [sampleData, setSampleData] = useState<SampleDataResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let ignore = false;
    apiRequest<PrintTemplateItem[]>('/config/templates')
      .then((data) => {
        if (!ignore) {
          setTemplates(data);
        }
      })
      .catch((err: unknown) => {
        if (!ignore) {
          const e = toApiError(err);
          console.error('[PrintTemplatesManager] failed to load /config/templates', e);
          setError(
            `Could not load the print templates: ${e.message}${e.requestId ? ` (Request ID: ${e.requestId})` : ''}`,
          );
        }
      });
    return () => {
      ignore = true;
    };
  }, []);

  useEffect(() => {
    if (!selectedCode) return;
    let ignore = false;
    apiRequest<SampleDataResponse>(`/config/templates/${selectedCode}/sample-data`)
      .then((data) => {
        if (!ignore) {
          setSampleData(data);
        }
      })
      .catch((err: unknown) => {
        if (!ignore) {
          const e = toApiError(err);
          console.error('[PrintTemplatesManager] failed to load sample data', selectedCode, e);
          setError(
            `Could not load the sample data for ${selectedCode}: ${e.message}${e.requestId ? ` (Request ID: ${e.requestId})` : ''}`,
          );
        }
      });
    return () => {
      ignore = true;
    };
  }, [selectedCode]);

  const selectedTemplate = templates.find((t) => t.code === selectedCode);

  return (
    <PageFrame width="default">
      <PageHeader
        icon={<Printer size={22} aria-hidden="true" />}
        title="Print Templates & Document Layout Designer"
        subtitle="Master Plan §8.3 printable layouts with versioning, data dictionaries, signature blocks, and live sample preview."
      />

      {error && (
        <Callout tone="danger" role="alert">
          {error}
        </Callout>
      )}

      {/* Template Selection Tabs */}
      <div className="flex flex-wrap gap-2">
        {templates.map((t) => (
          <button
            key={t.code}
            type="button"
            aria-pressed={selectedCode === t.code}
            onClick={() => {
              setSelectedCode(t.code);
            }}
            className={cn(
              'min-h-[44px] rounded-control border px-4 py-2 text-sm font-semibold transition-colors focus-visible:shadow-focus focus-visible:outline-none',
              selectedCode === t.code
                ? 'border-brand-600 bg-brand-50 text-brand-700 ring-1 ring-inset ring-brand-600'
                : 'border-border bg-surface text-ink-800 hover:bg-raised',
            )}
          >
            {t.name} (v{t.version_no})
          </button>
        ))}
      </div>

      {/* Main Grid: Layout Config & Live Print Preview */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_1.2fr]">
        {/* Layout Inspector */}
        <Card className="flex min-w-0 flex-col gap-5 p-4 sm:p-6">
          <h3 className="m-0 break-words text-body font-semibold text-ink-950">
            Template Structure: {selectedTemplate?.name}
          </h3>

          <div className="grid grid-cols-1 gap-3 text-[0.8125rem] sm:grid-cols-2">
            <div className="rounded-xs bg-raised p-2">
              <strong>Paper Size:</strong> {selectedTemplate?.layout.paper_size || 'A4'}
            </div>
            <div className="rounded-xs bg-raised p-2">
              <strong>Orientation:</strong> {selectedTemplate?.layout.orientation || 'portrait'}
            </div>
            <div className="rounded-xs bg-raised p-2">
              <strong>Show Logo:</strong> {selectedTemplate?.layout.show_logo ? 'Yes' : 'No'}
            </div>
            <div className="rounded-xs bg-raised p-2">
              <strong>Status:</strong> {selectedTemplate?.status}
            </div>
          </div>

          <div>
            <h4 className="m-0 mb-2 text-sm font-semibold text-ink-800">
              Whitelisted Data Dictionary Fields
            </h4>
            <div
              className="max-h-[180px] overflow-auto rounded-control border border-border"
              tabIndex={0}
              role="region"
              aria-label="Whitelisted Data Dictionary Fields"
            >
              <table className="w-full border-collapse text-xs">
                <thead className="border-b border-border bg-raised">
                  <tr>
                    <th className="px-2.5 py-1.5 text-left">Field</th>
                    <th className="px-2.5 py-1.5 text-left">Description</th>
                  </tr>
                </thead>
                <tbody>
                  {sampleData?.data_dictionary.map((d) => (
                    <tr key={d.field} className="border-b border-border">
                      <td className="break-all px-2.5 py-1.5 font-mono font-semibold">
                        {d.field}
                      </td>
                      <td className="px-2.5 py-1.5 text-foreground-muted">{d.description}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div>
            <h4 className="m-0 mb-2 text-sm font-semibold text-ink-800">Layout JSON</h4>
            <pre
              className="m-0 max-h-[180px] overflow-auto rounded-control border border-border bg-raised p-3 text-xs"
              tabIndex={0}
              aria-label="Layout JSON"
            >
              {JSON.stringify(selectedTemplate?.layout, null, 2)}
            </pre>
          </div>
        </Card>

        {/* Live Print Preview Sheet */}
        <Card className="flex min-w-0 flex-col gap-4 p-4 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="m-0 text-body font-semibold text-ink-950">Live Print Preview</h3>
            <Badge variant="warning" className="inline-flex items-center gap-1.5">
              <Eye size={12} aria-hidden="true" /> SAMPLE PREVIEW (NO DATA PERSISTED)
            </Badge>
          </div>

          {/* Printable Document Box */}
          <div className="flex min-w-0 flex-col gap-5 rounded-control border-2 border-dashed border-border-strong bg-surface p-4 shadow-elev-sm sm:p-6">
            {/* Header */}
            <div className="border-b-2 border-ink-950 pb-3 text-center">
              <h2 className="m-0 break-words text-lg font-extrabold tracking-wide text-ink-950">
                {selectedTemplate?.layout.header_title}
              </h2>
              {selectedTemplate && selectedTemplate.layout.header_subtitle && (
                <div className="mt-1 text-[0.8125rem] font-medium text-ink-700">
                  {selectedTemplate.layout.header_subtitle}
                </div>
              )}
            </div>

            {/* Document Body from Sample Data */}
            {sampleData && (
              <div className="flex flex-col gap-4 text-[0.8125rem]">
                <div className="grid grid-cols-[repeat(auto-fit,minmax(140px,1fr))] gap-2 rounded-xs bg-raised p-3">
                  {Object.entries(sampleData.sample_data)
                    .filter(
                      ([k]) =>
                        typeof sampleData.sample_data[k] !== 'object' && k !== 'is_sample_preview',
                    )
                    .map(([k, v]) => (
                      <div key={k} className="min-w-0 break-words">
                        <span className="text-xs capitalize text-foreground-muted">
                          {k.replace(/_/g, ' ')}:
                        </span>{' '}
                        <strong>{String(v)}</strong>
                      </div>
                    ))}
                </div>

                {/* Items list if available */}
                {Array.isArray(sampleData.sample_data.items) && (
                  <div>
                    <h4 className="m-0 mb-1.5 text-[0.8125rem] font-bold text-ink-900">
                      Item-Wise Actions Summary
                    </h4>
                    <div
                      className="overflow-x-auto"
                      tabIndex={0}
                      role="region"
                      aria-label="Item-Wise Actions Summary"
                    >
                      <table className="w-full border-collapse text-xs">
                        <thead className="bg-sunken">
                          <tr>
                            <th className="px-2 py-1.5 text-left">#</th>
                            <th className="px-2 py-1.5 text-left">Product</th>
                            <th className="px-2 py-1.5 text-right">Qty</th>
                            <th className="px-2 py-1.5 text-left">Action</th>
                          </tr>
                        </thead>
                        <tbody>
                          {(sampleData.sample_data.items as Array<Record<string, unknown>>).map(
                            (item, i) => (
                              <tr key={i} className="border-b border-border">
                                <td className="px-2 py-1.5">
                                  {typeof item.line_no === 'number' ||
                                  typeof item.line_no === 'string'
                                    ? String(item.line_no)
                                    : String(i + 1)}
                                </td>
                                <td className="px-2 py-1.5">
                                  {typeof item.product_name === 'string' ? item.product_name : ''}
                                </td>
                                <td className="px-2 py-1.5 text-right tabular-nums">
                                  {typeof item.received_qty === 'number' ? item.received_qty : 0}
                                </td>
                                <td className="px-2 py-1.5 font-semibold">
                                  {typeof item.action_code === 'string' ? item.action_code : ''}
                                </td>
                              </tr>
                            ),
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {/* Signature Blocks */}
                {(selectedTemplate?.layout.signature_blocks?.length ?? 0) > 0 && (
                  <div className="mt-6 flex flex-wrap justify-around gap-4 border-t border-border pt-4">
                    {selectedTemplate?.layout.signature_blocks?.map((sig, idx) => (
                      <div key={idx} className="w-[180px] max-w-full text-center">
                        <div className="mb-1.5 h-[30px] border-b border-ink-700" />
                        <div className="text-xs font-semibold">{sig.label}</div>
                        <div className="text-[0.7rem] text-foreground-muted">({sig.role})</div>
                      </div>
                    ))}
                  </div>
                )}

                {/* Footer text */}
                {selectedTemplate?.layout.footer_text && (
                  <div className="mt-2 text-center text-[0.7rem] italic text-foreground-muted">
                    {selectedTemplate.layout.footer_text}
                  </div>
                )}
              </div>
            )}
          </div>
        </Card>
      </div>
    </PageFrame>
  );
}
