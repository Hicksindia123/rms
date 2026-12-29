import { useEffect, useState } from 'react';
import { AlertCircle, Building2, CheckCircle2, Palette, Settings2, Sliders } from 'lucide-react';

import { PageHeader, SettingCard, SettingsLayout } from '@/components/erp';
import { Badge, Button, Callout, Card, Input, Textarea } from '@/components/ui';
import { apiRequest, toApiError } from '@/lib/api/client';

import { GP_REFRESH_KEY, GpRefreshCard } from './GpRefreshCard';

export interface SettingItem {
  id: string;
  key: string;
  value: unknown;
  category: string;
  description: string | null;
  source_ref: string | null;
}

type Section = 'provisional' | 'branding' | 'general';

/** Text settings of the issuing company printed on documents (DEC-80); empty = not printed. */
const COMPANY_KEYS = ['company_name', 'company_address', 'company_gstin'] as const;
type CompanyKey = (typeof COMPANY_KEYS)[number];
const COMPANY_LABEL: Record<CompanyKey, string> = {
  company_name: 'Company name',
  company_address: 'Company address',
  company_gstin: 'Company GSTIN',
};

const asText = (v: unknown): string => (typeof v === 'string' ? v : '');

/**
 * System settings (P1-08), archetype G (DEC-79): provisional business rules (DEC toggles),
 * branding & company identity, general values. Every change goes through
 * PUT /config/settings/{key}; guards are not settings and never appear here (rule c).
 */
export function SystemSettingsManager() {
  const [activeCategory, setActiveCategory] = useState<Section>('provisional');
  const [settings, setSettings] = useState<SettingItem[]>([]);
  const [success, setSuccess] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Branding state
  // Hex below = default of the editable branding colour (a setting value, not styling).
  const [primaryColor, setPrimaryColor] = useState('#0f172a'); // design-tokens: data-colour
  const [logoUrl, setLogoUrl] = useState('/assets/logo.png');
  const [contrastRatio, setContrastRatio] = useState<number | null>(null);
  const [contrastAA, setContrastAA] = useState<boolean>(true);
  // Company identity drafts (DEC-80)
  const [company, setCompany] = useState<Record<CompanyKey, string>>({
    company_name: '',
    company_address: '',
    company_gstin: '',
  });

  const loadSettings = () => {
    apiRequest<SettingItem[]>('/config/settings')
      .then((data) => {
        setSettings(data);
        const col = data.find((s) => s.key === 'branding_primary_color');
        if (col && typeof col.value === 'string') {
          setPrimaryColor(col.value);
        }
        const logo = data.find((s) => s.key === 'branding_logo_url');
        if (logo && typeof logo.value === 'string') {
          setLogoUrl(logo.value);
        }
        setCompany({
          company_name: asText(data.find((s) => s.key === 'company_name')?.value),
          company_address: asText(data.find((s) => s.key === 'company_address')?.value),
          company_gstin: asText(data.find((s) => s.key === 'company_gstin')?.value),
        });
      })
      .catch((err: unknown) => {
        const e = toApiError(err);
        setError(
          `Could not load the settings: ${e.message}${e.requestId ? ` (Request ID: ${e.requestId})` : ''}`,
        );
      });
  };

  useEffect(() => {
    loadSettings();
  }, []);

  // Check contrast whenever primary color changes
  useEffect(() => {
    if (!primaryColor.startsWith('#') || (primaryColor.length !== 4 && primaryColor.length !== 7)) {
      return;
    }
    let ignore = false;
    apiRequest<{ contrast_ratio: number; normal_text_aa: boolean }>(
      '/config/settings/branding/contrast-check',
      {
        method: 'POST',
        body: { foreground_color: '#ffffff', background_color: primaryColor }, // design-tokens: data-colour
      },
    )
      .then((data) => {
        if (!ignore) {
          setContrastRatio(data.contrast_ratio);
          setContrastAA(data.normal_text_aa);
        }
      })
      .catch((err: unknown) => {
        // The contrast hint is advisory; the colour itself is still saved by the user.
        if (!ignore) setContrastRatio(null);
        console.warn('contrast check failed', toApiError(err).message);
      });
    return () => {
      ignore = true;
    };
  }, [primaryColor]);

  async function updateSettingValue(key: string, newValue: unknown) {
    setError(null);
    setSuccess(null);
    try {
      await apiRequest(`/config/settings/${encodeURIComponent(key)}`, {
        method: 'PUT',
        body: { value: newValue, reason: `Admin updated setting ${key}` },
      });
      setSuccess(`Setting '${key}' updated successfully.`);
      loadSettings();
    } catch (err: unknown) {
      const e = toApiError(err);
      setError(`${e.message}${e.requestId ? ` (Request ID: ${e.requestId})` : ''}`);
    }
  }

  const provisionalSettings = settings.filter((s) => s.category === 'provisional');
  const generalSettings = settings.filter(
    (s) => s.category === 'general' || s.category === 'uploads',
  );
  const gpRefresh = settings.find((s) => s.key === GP_REFRESH_KEY);
  const companyKeysPresent = COMPANY_KEYS.filter((k) => settings.some((s) => s.key === k));
  const savedCompany = (k: CompanyKey) => asText(settings.find((s) => s.key === k)?.value);

  return (
    <SettingsLayout
      header={
        <PageHeader
          icon={<Sliders size={20} />}
          title="System Settings & Provisional Business Rules"
          subtitle="Provisional business rules and application shell branding settings."
        />
      }
      navLabel="Settings sections"
      sections={[
        {
          id: 'provisional',
          label: 'Business Rules (Provisional)',
          icon: <Settings2 size={16} />,
          count: provisionalSettings.length,
        },
        { id: 'branding', label: 'Branding & Shell', icon: <Palette size={16} /> },
        {
          id: 'general',
          label: 'General Settings',
          icon: <Building2 size={16} />,
          count: generalSettings.length,
        },
      ]}
      active={activeCategory}
      onSelect={(id) => {
        setActiveCategory(id as Section);
      }}
      notice={
        success || error ? (
          <div className="flex flex-col gap-2">
            {success ? (
              <Callout tone="success" role="status">
                {success}
              </Callout>
            ) : null}
            {error ? (
              <Callout tone="danger" role="alert">
                {error}
              </Callout>
            ) : null}
          </div>
        ) : undefined
      }
    >
      {activeCategory === 'provisional' ? (
        provisionalSettings.length === 0 ? (
          <p className="m-0 text-sm text-foreground-muted">No provisional rules are configured.</p>
        ) : (
          provisionalSettings.map((s) => {
            const isBool = typeof s.value === 'boolean';
            return (
              <SettingCard
                key={s.key}
                tag={<Badge variant="warning">{s.source_ref || 'DEC'}</Badge>}
                title={<span className="font-mono text-sm">{s.key}</span>}
                description={s.description}
              >
                {isBool ? (
                  <Button
                    type="button"
                    variant={s.value ? 'secondary' : 'outline'}
                    aria-pressed={Boolean(s.value)}
                    aria-label={`${s.key}: ${s.value ? 'enabled' : 'disabled'}`}
                    onClick={() => {
                      void updateSettingValue(s.key, !s.value);
                    }}
                    leftIcon={
                      <span
                        aria-hidden="true"
                        className={
                          s.value
                            ? 'h-2.5 w-2.5 rounded-full bg-success'
                            : 'h-2.5 w-2.5 rounded-full bg-ink-300'
                        }
                      />
                    }
                  >
                    {s.value ? 'Enabled (True)' : 'Disabled (False)'}
                  </Button>
                ) : (
                  <code className="break-all rounded-control bg-raised px-2 py-1 font-mono text-sm text-ink-900">
                    {JSON.stringify(s.value)}
                  </code>
                )}
              </SettingCard>
            );
          })
        )
      ) : null}

      {activeCategory === 'branding' ? (
        <>
          <SettingCard
            title="Shell Branding & Primary Color"
            description="Primary header colour (hex). White text on it should pass WCAG AA."
            footer={
              contrastRatio !== null ? (
                <p
                  className={
                    contrastAA
                      ? 'm-0 flex items-center gap-2 text-sm text-success-fg'
                      : 'm-0 flex items-center gap-2 text-sm text-danger-fg'
                  }
                >
                  {contrastAA ? (
                    <CheckCircle2 size={16} aria-hidden="true" />
                  ) : (
                    <AlertCircle size={16} aria-hidden="true" />
                  )}
                  <span>
                    WCAG Contrast Ratio with white text: <strong>{contrastRatio}:1</strong> (
                    {contrastAA ? 'Passes AA' : 'Fails AA'})
                  </span>
                </p>
              ) : undefined
            }
          >
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="color"
                aria-label="Primary Header Color picker"
                value={primaryColor}
                onChange={(e) => {
                  setPrimaryColor(e.target.value);
                }}
                className="h-11 w-12 cursor-pointer rounded-control border border-border bg-surface p-1"
              />
              <label htmlFor="branding-color" className="sr-only">
                Primary Header Color (Hex)
              </label>
              <Input
                id="branding-color"
                type="text"
                value={primaryColor}
                onChange={(e) => {
                  setPrimaryColor(e.target.value);
                }}
                className="w-32 font-mono"
              />
              <Button
                type="button"
                variant="primary"
                onClick={() => {
                  void updateSettingValue('branding_primary_color', primaryColor);
                }}
              >
                Save Color
              </Button>
            </div>
          </SettingCard>

          <SettingCard title="Logo URL / Path" description="Shown in the shell and print headers.">
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor="branding-logo" className="sr-only">
                Logo URL / Path
              </label>
              <Input
                id="branding-logo"
                type="text"
                value={logoUrl}
                onChange={(e) => {
                  setLogoUrl(e.target.value);
                }}
                placeholder="/assets/logo.png"
                className="min-w-0 flex-1"
              />
              <Button
                type="button"
                variant="primary"
                onClick={() => {
                  void updateSettingValue('branding_logo_url', logoUrl);
                }}
              >
                Save Logo
              </Button>
            </div>
          </SettingCard>

          {companyKeysPresent.length > 0 ? (
            <Card className="flex flex-col gap-4 p-4 sm:p-5" data-testid="company-identity">
              <div>
                <h3 className="m-0 text-body font-semibold text-ink-950">
                  Company identity on documents
                </h3>
                <p className="m-0 mt-1 text-sm text-foreground-muted">
                  Printed in the header of Credit Note documents. An empty value is not printed.
                </p>
              </div>
              {companyKeysPresent.map((k) => {
                const dirty = company[k] !== savedCompany(k);
                const id = `setting-${k}`;
                return (
                  <div key={k} className="flex flex-col gap-1.5">
                    <label htmlFor={id} className="form-label">
                      {COMPANY_LABEL[k]}
                    </label>
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
                      {k === 'company_address' ? (
                        <Textarea
                          id={id}
                          rows={2}
                          maxLength={300}
                          value={company[k]}
                          onChange={(e) => {
                            setCompany((c) => ({ ...c, [k]: e.target.value }));
                          }}
                          className="min-w-0 flex-1"
                        />
                      ) : (
                        <Input
                          id={id}
                          type="text"
                          maxLength={k === 'company_gstin' ? 15 : 200}
                          value={company[k]}
                          onChange={(e) => {
                            setCompany((c) => ({
                              ...c,
                              [k]:
                                k === 'company_gstin'
                                  ? e.target.value.toUpperCase()
                                  : e.target.value,
                            }));
                          }}
                          className={
                            k === 'company_gstin' ? 'min-w-0 flex-1 font-mono' : 'min-w-0 flex-1'
                          }
                        />
                      )}
                      <Button
                        type="button"
                        variant={dirty ? 'primary' : 'outline'}
                        disabled={!dirty}
                        onClick={() => {
                          void updateSettingValue(k, company[k].trim());
                        }}
                        aria-label={`Save ${COMPANY_LABEL[k]}`}
                      >
                        Save
                      </Button>
                    </div>
                  </div>
                );
              })}
            </Card>
          ) : null}

          <Card className="flex flex-col gap-3 p-4 sm:p-5">
            <h3 className="m-0 text-body font-semibold text-ink-950">Live Shell Header Preview</h3>
            {/* The preview colour is the admin's draft value: a dynamic inline style by design. */}
            <div
              className="flex items-center justify-between gap-3 rounded-control px-5 py-3 text-white shadow-elev-sm"
              style={{ backgroundColor: primaryColor }}
            >
              <div className="flex min-w-0 items-center gap-3">
                {logoUrl ? (
                  <span className="inline-flex items-center rounded-control bg-white px-1.5 py-0.5">
                    <img
                      src={logoUrl}
                      alt="Logo"
                      loading="lazy"
                      className="h-[26px] object-contain"
                      onError={(e) => {
                        (e.target as HTMLElement).style.display = 'none';
                      }}
                    />
                  </span>
                ) : null}
                <span className="truncate text-body font-bold">Replacement Management System</span>
              </div>
              <span className="shrink-0 text-xs opacity-80">Live Shell Preview</span>
            </div>
            <p className="m-0 text-xs text-foreground-muted">
              The header bar reflects the brand color immediately without requiring an application
              rebuild.
            </p>
          </Card>
        </>
      ) : null}

      {activeCategory === 'general' && gpRefresh ? (
        <GpRefreshCard
          key={JSON.stringify(gpRefresh.value)}
          value={gpRefresh.value}
          onSave={(value) => updateSettingValue(GP_REFRESH_KEY, value)}
        />
      ) : null}

      {activeCategory === 'general' ? (
        generalSettings.length === 0 ? (
          <p className="m-0 text-sm text-foreground-muted">No general settings.</p>
        ) : (
          generalSettings.map((s) => (
            <SettingCard
              key={s.key}
              title={<span className="font-mono text-sm">{s.key}</span>}
              description={s.description || '—'}
            >
              <code className="break-all rounded-control bg-raised px-2 py-1 font-mono text-sm text-ink-900">
                {JSON.stringify(s.value)}
              </code>
            </SettingCard>
          ))
        )
      ) : null}
    </SettingsLayout>
  );
}
