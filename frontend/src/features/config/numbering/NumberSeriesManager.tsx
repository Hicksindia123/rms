import { useEffect, useState } from 'react';
import { Hash, AlertCircle, CheckCircle2 } from 'lucide-react';
import { apiRequest, toApiError } from '@/lib/api/client';
import { PageFrame, PageHeader } from '@/components/erp';
import { Badge, Button, Callout, Card } from '@/components/ui';
import { cn } from '@/lib/utils';

const LABEL = 'mb-1.5 block text-[0.8125rem] font-semibold text-ink-700';

export interface NumberSeriesItem {
  id: string;
  code: string;
  name: string;
  prefix: string | null;
  pattern: string;
  reset_policy: string;
  fy_start_month: number;
  fy_format: string;
  start_value: number;
  is_active: boolean;
  is_provisional_gs: boolean;
  max_used_counter: number;
}

export interface NumberPreviewData {
  code: string;
  pattern: string;
  on_date: string;
  fy_string: string;
  period_key: string;
  next_numbers: string[];
}

export function NumberSeriesManager() {
  const [seriesList, setSeriesList] = useState<NumberSeriesItem[]>([]);
  const [selectedCode, setSelectedCode] = useState<string>('GS');
  const [previewDate, setPreviewDate] = useState<string>(
    new Date().toISOString().split('T')[0] ?? '',
  );
  const [previewData, setPreviewData] = useState<NumberPreviewData | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Edit form state
  const [name, setName] = useState('');
  const [prefix, setPrefix] = useState('');
  const [pattern, setPattern] = useState('');
  const [resetPolicy, setResetPolicy] = useState('YEARLY_FY');
  const [fyStartMonth, setFyStartMonth] = useState(4);
  const [fyFormat, setFyFormat] = useState('LONG');
  const [startValue, setStartValue] = useState(1);

  function selectSeries(code: string) {
    setSelectedCode(code);
    const found = seriesList.find((s) => s.code === code);
    if (found) {
      setName(found.name);
      setPrefix(found.prefix ?? '');
      setPattern(found.pattern);
      setResetPolicy(found.reset_policy);
      setFyStartMonth(found.fy_start_month);
      setFyFormat(found.fy_format);
      setStartValue(found.start_value);
      setError(null);
      setSuccess(null);
    }
  }

  useEffect(() => {
    let ignore = false;
    apiRequest<NumberSeriesItem[]>('/config/numbering')
      .then((data) => {
        if (!ignore) {
          setSeriesList(data);
          const initial = data[0];
          if (initial) {
            setSelectedCode(initial.code);
            setName(initial.name);
            setPrefix(initial.prefix ?? '');
            setPattern(initial.pattern);
            setResetPolicy(initial.reset_policy);
            setFyStartMonth(initial.fy_start_month);
            setFyFormat(initial.fy_format);
            setStartValue(initial.start_value);
          }
        }
      })
      .catch((err: unknown) => {
        if (!ignore) {
          const e = toApiError(err);
          console.error('[NumberSeriesManager] failed to load /config/numbering', e);
          setError(
            `Could not load the number series: ${e.message}${e.requestId ? ` (Request ID: ${e.requestId})` : ''}`,
          );
        }
      });
    return () => {
      ignore = true;
    };
  }, []);

  // Load preview
  useEffect(() => {
    if (!selectedCode) return;
    let ignore = false;
    apiRequest<NumberPreviewData>(`/config/numbering/${selectedCode}/preview`, {
      query: { count: 3, on_date: previewDate },
    })
      .then((data) => {
        if (!ignore) {
          setPreviewData(data);
        }
      })
      .catch((err: unknown) => {
        // Advisory live preview only: the editor and save path keep working without it.
        console.warn('number series preview failed', selectedCode, toApiError(err).message);
      });
    return () => {
      ignore = true;
    };
  }, [selectedCode, previewDate, pattern, prefix, resetPolicy, fyStartMonth, fyFormat, startValue]);

  async function handleSave() {
    setError(null);
    setSuccess(null);
    setSaving(true);

    try {
      await apiRequest(`/config/numbering/${selectedCode}`, {
        method: 'PUT',
        body: {
          name,
          prefix: prefix || null,
          pattern,
          reset_policy: resetPolicy,
          fy_start_month: fyStartMonth,
          fy_format: fyFormat,
          start_value: startValue,
          is_active: true,
          reason: `Admin updated pattern for ${selectedCode}`,
        },
      });

      setSuccess(`Number series ${selectedCode} updated successfully.`);
      const updatedData = await apiRequest<NumberSeriesItem[]>('/config/numbering');
      setSeriesList(updatedData);
    } catch (err: unknown) {
      const e = toApiError(err);
      console.error('[NumberSeriesManager] save failed', selectedCode, e);
      setError(`${e.message}${e.requestId ? ` (Request ID: ${e.requestId})` : ''}`);
    } finally {
      setSaving(false);
    }
  }

  const selectedSeries = seriesList.find((s) => s.code === selectedCode);

  return (
    <PageFrame width="default">
      <PageHeader
        icon={<Hash size={22} aria-hidden="true" />}
        title="Number Series Configuration & Next Number Preview"
        subtitle="Manage prefix, financial-year tokens, sequence padding, and rollover periods for all operational documents."
      />

      {/* Series selection tabs */}
      <div className="flex flex-wrap gap-2">
        {seriesList.map((s) => (
          <button
            key={s.code}
            type="button"
            aria-pressed={selectedCode === s.code}
            onClick={() => {
              selectSeries(s.code);
            }}
            className={cn(
              'flex min-h-[44px] items-center gap-2 rounded-control border px-4 py-2 text-sm font-semibold transition-colors focus-visible:shadow-focus focus-visible:outline-none',
              selectedCode === s.code
                ? 'border-brand-600 bg-brand-50 text-brand-700 ring-1 ring-inset ring-brand-600'
                : 'border-border bg-surface text-ink-800 hover:bg-raised',
            )}
          >
            {s.name} ({s.code})
            {s.is_provisional_gs && (
              <span className="rounded-xs bg-warning-soft px-1.5 py-px text-[0.7rem] text-warning-fg">
                Provisional
              </span>
            )}
          </button>
        ))}
      </div>

      {/* DEC-01 Banner for Goods Slip */}
      {selectedSeries?.is_provisional_gs && (
        <Callout tone="warning" icon={<AlertCircle size={20} aria-hidden="true" />}>
          <strong>Provisional Goods Slip Format:</strong> The workbook specifies that Goods Slips
          are auto-generated with "existing formatting". The placeholder format below is fully
          configurable without code changes. Set your desired prefix, FY token, sequence length,
          and starting value.
        </Callout>
      )}

      {/* Main Grid: Editor & Live Preview */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Editor Form */}
        <Card className="min-w-0 p-4 sm:p-6">
          <h3 className="m-0 mb-5 text-body font-semibold text-ink-950">
            Edit Series: {selectedCode}
          </h3>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSave();
            }}
            className="flex flex-col gap-4"
          >
            <div>
              <label htmlFor="ns-name" className={LABEL}>
                Series Name
              </label>
              <input
                id="ns-name"
                type="text"
                className="input"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                }}
                required
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_2fr]">
              <div className="min-w-0">
                <label htmlFor="ns-prefix" className={LABEL}>
                  Prefix
                </label>
                <input
                  id="ns-prefix"
                  type="text"
                  className="input"
                  value={prefix}
                  onChange={(e) => {
                    setPrefix(e.target.value);
                  }}
                />
              </div>

              <div className="min-w-0">
                <label htmlFor="ns-pattern" className={LABEL}>
                  Pattern Template
                </label>
                <input
                  id="ns-pattern"
                  type="text"
                  className="input font-mono"
                  value={pattern}
                  onChange={(e) => {
                    setPattern(e.target.value);
                  }}
                  required
                  placeholder="{PREFIX}/{FY}/{SEQ:5}"
                />
              </div>
            </div>

            <div className="break-words text-xs text-foreground-muted">
              Available tokens: <code>{'{PREFIX}'}</code>, <code>{'{FY}'}</code>,{' '}
              <code>{'{YYYY}'}</code>, <code>{'{YY}'}</code>, <code>{'{MM}'}</code>,{' '}
              <code>{'{SEQ}'}</code>, <code>{'{SEQ:5}'}</code>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="min-w-0">
                <label htmlFor="ns-reset" className={LABEL}>
                  Reset Policy
                </label>
                <select
                  id="ns-reset"
                  className="select"
                  value={resetPolicy}
                  onChange={(e) => {
                    setResetPolicy(e.target.value);
                  }}
                >
                  <option value="YEARLY_FY">Yearly by Financial Year (YEARLY_FY)</option>
                  <option value="MONTHLY">Monthly (MONTHLY)</option>
                  <option value="NEVER">Never (Continuous NEVER)</option>
                </select>
              </div>

              <div className="min-w-0">
                <label htmlFor="ns-fy-start" className={LABEL}>
                  FY Start Month
                </label>
                <select
                  id="ns-fy-start"
                  className="select"
                  value={fyStartMonth}
                  onChange={(e) => {
                    setFyStartMonth(Number(e.target.value));
                  }}
                >
                  <option value={4}>April (India standard)</option>
                  <option value={1}>January (Calendar year)</option>
                  <option value={7}>July</option>
                  <option value={10}>October</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="min-w-0">
                <label htmlFor="ns-fy-format" className={LABEL}>
                  FY Token Format
                </label>
                <select
                  id="ns-fy-format"
                  className="select"
                  value={fyFormat}
                  onChange={(e) => {
                    setFyFormat(e.target.value);
                  }}
                >
                  <option value="LONG">Long (2026-27)</option>
                  <option value="COMPACT">Compact (2627)</option>
                  <option value="SHORT">Short (26-27)</option>
                </select>
              </div>

              <div className="min-w-0">
                <label htmlFor="ns-start" className={LABEL}>
                  Starting Value (≥ Max Used)
                </label>
                <input
                  id="ns-start"
                  type="number"
                  className="input"
                  min={selectedSeries?.max_used_counter || 1}
                  value={startValue}
                  onChange={(e) => {
                    setStartValue(Number(e.target.value));
                  }}
                  required
                />
              </div>
            </div>

            {error && (
              <Callout tone="danger" role="alert">
                {error}
              </Callout>
            )}
            {success && (
              <Callout
                tone="success"
                role="status"
                icon={<CheckCircle2 size={16} aria-hidden="true" />}
              >
                {success}
              </Callout>
            )}

            <Button type="submit" variant="primary" disabled={saving} className="mt-2">
              {saving ? 'Saving...' : 'Save Configuration Changes'}
            </Button>
          </form>
        </Card>

        {/* Live Preview Panel */}
        <Card className="flex min-w-0 flex-col gap-5 p-4 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="m-0 text-body font-semibold text-ink-950">
              Next 3 Numbers Live Preview
            </h3>
            <Badge variant="neutral">SAMPLE PREVIEW</Badge>
          </div>

          <div>
            <label htmlFor="ns-preview-date" className={LABEL}>
              Preview Date (Test FY Rollover e.g. 31-Mar vs 01-Apr)
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <input
                id="ns-preview-date"
                type="date"
                className="input w-full sm:w-auto"
                value={previewDate}
                onChange={(e) => {
                  setPreviewDate(e.target.value);
                }}
              />
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setPreviewDate('2026-03-31');
                }}
              >
                Set 31-Mar
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setPreviewDate('2026-04-01');
                }}
              >
                Set 01-Apr
              </Button>
            </div>
          </div>

          {previewData && (
            <div className="flex flex-col gap-3">
              <div className="break-words rounded-control border border-border bg-raised p-3 text-[0.8125rem] text-ink-800">
                <div>
                  <strong>Period Key:</strong> {previewData.period_key}
                </div>
                <div>
                  <strong>FY Rendering:</strong> {previewData.fy_string}
                </div>
              </div>

              <div className="flex flex-col gap-2">
                {previewData.next_numbers.map((num, idx) => (
                  <div
                    key={idx}
                    className="flex items-center justify-between gap-2 rounded-control border border-success-border bg-success-soft px-4 py-3.5 font-mono text-body font-bold text-success-fg"
                  >
                    <span className="min-w-0 break-all">{num}</span>
                    <span className="text-xs font-medium text-success-fg">#{String(idx + 1)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </Card>
      </div>
    </PageFrame>
  );
}
