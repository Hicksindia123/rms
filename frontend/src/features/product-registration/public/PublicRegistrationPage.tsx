/**
 * DEC-83: the public Product Registration page, opened by scanning a unit's QR code
 * (`/r/<code>`). No RMS login. Mobile-first (360 px), labels in the customer's language
 * (texts come from the DB: registration_texts), answers in English letters only.
 *
 * Steps: product → details (name, state, district, mobile, consent) → OTP → registered.
 * After an OTP is verified, the page keeps the short-lived verification in sessionStorage so the
 * customer can scan the next unit and register it without a new OTP.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';

import { ApiError } from '@/lib/api/client';

import type { PublicDistrict, PublicQr, PublicState, PublicTexts, Registered } from '../types';
import { publicApi } from './publicApi';

const LANG_KEY = 'rms-registration-lang';
const SESSION_KEY = 'rms-registration-session';
const NAME_RE = /^[A-Za-z][A-Za-z .]{0,78}[A-Za-z.]$/;
const MOBILE_RE = /^[6-9][0-9]{9}$/;

interface Verified {
  token: string;
  masked: string;
  expiresAt: number;
  fullName: string;
  stateCode: string;
  districtId: string;
}

// Error code (stable, from the API) → text key on the page.
const ERROR_TEXT: Record<string, string> = {
  OTP_WRONG: 'error.otp_wrong',
  OTP_EXPIRED: 'error.otp_expired',
  OTP_BLOCKED: 'error.otp_blocked',
  OTP_USED: 'error.otp_expired',
  OTP_INVALID: 'error.otp_expired',
  OTP_RESEND_WAIT: 'error.too_many',
  OTP_HOURLY_LIMIT: 'error.too_many',
  RATE_LIMITED: 'error.too_many',
  OTP_SMS_NOT_CONFIGURED: 'error.sms_unavailable',
  REG_NAME_INVALID: 'error.name',
  REG_STATE_INVALID: 'error.state',
  REG_DISTRICT_INVALID: 'error.district',
  QR_CODE_NOT_FOUND: 'status.invalid',
};

function readVerified(): Verified | null {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Verified;
    return v.expiresAt > Date.now() + 15_000 ? v : null;
  } catch {
    return null;
  }
}

function initialLang(): string {
  const saved = localStorage.getItem(LANG_KEY);
  if (saved) return saved;
  const nav = (navigator.language || 'en').slice(0, 2).toLowerCase();
  return nav || 'en';
}

function cleanName(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

function fill(text: string, vars: Record<string, string>): string {
  return text.replace(/\{(\w+)\}/g, (m, k: string) => vars[k] ?? m);
}

const card = 'rounded-2xl border border-border bg-surface p-4 shadow-sm sm:p-5';
const inputCls =
  'min-h-[48px] w-full rounded-xl border border-border bg-surface px-3 text-base text-foreground outline-none focus:border-brand-600 focus:ring-2 focus:ring-brand-600/30';
const primaryBtn =
  'flex min-h-[48px] w-full items-center justify-center rounded-xl bg-primary px-4 text-base font-semibold text-primary-foreground disabled:opacity-60';
const linkBtn =
  'min-h-[44px] px-2 text-sm font-medium text-brand-700 underline-offset-2 hover:underline disabled:opacity-50';

export const PublicRegistrationPage: React.FC<{ token: string }> = ({ token }) => {
  const [lang, setLang] = useState(initialLang);
  const [texts, setTexts] = useState<PublicTexts | null>(null);
  const [qr, setQr] = useState<PublicQr | null>(null);
  const [qrMissing, setQrMissing] = useState(false);
  const [loadError, setLoadError] = useState<ApiError | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const [states, setStates] = useState<PublicState[]>([]);
  const [districts, setDistricts] = useState<PublicDistrict[]>([]);
  const [verified, setVerified] = useState<Verified | null>(readVerified);
  const [fullName, setFullName] = useState(verified?.fullName ?? '');
  const [stateCode, setStateCode] = useState(verified?.stateCode ?? '');
  const [districtId, setDistrictId] = useState(verified?.districtId ?? '');
  const [mobile, setMobile] = useState('');
  const [consent, setConsent] = useState(false);
  const [touched, setTouched] = useState(false);

  const [otpId, setOtpId] = useState<string | null>(null);
  // DEC-84: OTP test mode (until DLT) — no SMS; the API returns the code and the page shows it.
  const [testCode, setTestCode] = useState<string | null>(null);
  const [otp, setOtp] = useState('');
  const [resendAt, setResendAt] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<ApiError | null>(null);
  const [done, setDone] = useState<Registered | null>(null);
  const [minutesLeft, setMinutesLeft] = useState(0);

  const t = useCallback(
    (key: string, vars: Record<string, string> = {}) =>
      fill(texts?.texts[key] ?? key, { company: texts?.company_name ?? '', ...vars }),
    [texts],
  );

  // Texts (per language) and the scanned code.
  useEffect(() => {
    let active = true;
    publicApi.texts(lang).then(
      (data) => {
        if (!active) return;
        setTexts(data);
        document.documentElement.lang = data.lang;
        document.title = data.texts['page.title'] ?? document.title;
      },
      (err: unknown) => {
        if (active)
          setLoadError(
            err instanceof ApiError
              ? err
              : new ApiError(0, 'CLIENT_ERROR', String(err), null, null),
          );
      },
    );
    return () => {
      active = false;
    };
  }, [lang, reloadKey]);

  useEffect(() => {
    let active = true;
    publicApi.qr(token).then(
      (data) => {
        if (active) setQr(data);
      },
      (err: unknown) => {
        if (!active) return;
        if (err instanceof ApiError && err.status === 404) setQrMissing(true);
        else
          setLoadError(
            err instanceof ApiError
              ? err
              : new ApiError(0, 'CLIENT_ERROR', String(err), null, null),
          );
      },
    );
    publicApi.states().then(
      (data) => {
        if (active) setStates(data);
      },
      (err: unknown) => {
        if (active)
          setLoadError(
            err instanceof ApiError
              ? err
              : new ApiError(0, 'CLIENT_ERROR', String(err), null, null),
          );
      },
    );
    return () => {
      active = false;
    };
  }, [token, reloadKey]);

  useEffect(() => {
    if (!stateCode) return undefined;
    let active = true;
    publicApi.districts(stateCode).then(
      (data) => {
        if (active) setDistricts(data);
      },
      (err: unknown) => {
        if (active) setActionError(err instanceof ApiError ? err : null);
      },
    );
    return () => {
      active = false;
    };
  }, [stateCode]);

  useEffect(() => {
    if (resendAt <= Date.now()) return undefined;
    const id = window.setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      window.clearInterval(id);
    };
  }, [resendAt]);

  const name = cleanName(fullName);
  const problems = useMemo(
    () => ({
      name: NAME_RE.test(name) ? null : 'error.name',
      state: stateCode ? null : 'error.state',
      district: districtId ? null : 'error.district',
      mobile: verified || MOBILE_RE.test(mobile) ? null : 'error.mobile',
      consent: consent ? null : 'error.consent',
    }),
    [name, stateCode, districtId, mobile, verified, consent],
  );
  const formOk = Object.values(problems).every((p) => p === null);
  const resendIn = Math.max(0, Math.ceil((resendAt - now) / 1000));

  const changeLang = (code: string) => {
    localStorage.setItem(LANG_KEY, code);
    setLang(code);
  };

  const errorText = (err: ApiError): string => {
    const key = ERROR_TEXT[err.code];
    return key ? t(key) : t('error.generic');
  };

  const doRegister = async (session: Verified) => {
    const result = await publicApi.register({
      qr_token: token,
      session_token: session.token,
      full_name: name,
      state_code: stateCode,
      district_id: districtId,
      consent: true,
      language: texts?.lang ?? 'en',
    });
    const kept: Verified = { ...session, fullName: name, stateCode, districtId };
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(kept));
    setVerified(kept);
    setMinutesLeft(Math.max(1, Math.round((kept.expiresAt - Date.now()) / 60000)));
    setDone(result);
  };

  const onSendOtp = async () => {
    setTouched(true);
    if (!formOk) return;
    setBusy(true);
    setActionError(null);
    try {
      const sent = await publicApi.sendOtp(mobile);
      setOtpId(sent.otp_id);
      setTestCode(sent.test_code ?? null);
      setOtp('');
      setResendAt(Date.now() + sent.resend_in * 1000);
      setNow(Date.now());
    } catch (err) {
      setActionError(err instanceof ApiError ? err : null);
    } finally {
      setBusy(false);
    }
  };

  const onVerifyAndRegister = async () => {
    if (!otpId || !/^[0-9]{6}$/.test(otp)) return;
    setBusy(true);
    setActionError(null);
    try {
      const v = await publicApi.verifyOtp(otpId, mobile, otp);
      await doRegister({
        token: v.session_token,
        masked: v.mobile,
        expiresAt: Date.now() + v.expires_in * 1000,
        fullName: name,
        stateCode,
        districtId,
      });
    } catch (err) {
      setActionError(err instanceof ApiError ? err : null);
      if (
        err instanceof ApiError &&
        ['OTP_BLOCKED', 'OTP_EXPIRED', 'OTP_USED', 'OTP_INVALID'].includes(err.code)
      ) {
        setOtpId(null);
      }
    } finally {
      setBusy(false);
    }
  };

  const onRegisterVerified = async () => {
    setTouched(true);
    if (!formOk || !verified) return;
    setBusy(true);
    setActionError(null);
    try {
      await doRegister(verified);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'REG_SESSION_EXPIRED') {
        sessionStorage.removeItem(SESSION_KEY);
        setVerified(null);
      }
      setActionError(err instanceof ApiError ? err : null);
    } finally {
      setBusy(false);
    }
  };

  // --- render -------------------------------------------------------------------------------
  const shell = (body: React.ReactNode) => (
    <div className="min-h-dvh bg-background text-foreground" data-testid="public-registration">
      <header className="border-b border-border bg-surface">
        <div className="mx-auto flex max-w-md flex-col gap-2 px-4 py-3">
          <div className="text-xs font-medium uppercase tracking-wide text-foreground-muted">
            {texts?.company_name}
          </div>
          <h1 className="m-0 text-xl font-bold">{texts ? t('page.title') : ''}</h1>
          {texts && texts.languages.length > 1 ? (
            <nav aria-label={t('lang.label')} className="-mx-1 flex flex-wrap gap-1">
              {texts.languages.map((l) => (
                <button
                  key={l.code}
                  type="button"
                  lang={l.code}
                  aria-pressed={texts.lang === l.code}
                  className={`min-h-[40px] rounded-full border px-3 text-sm ${
                    texts.lang === l.code
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-border bg-surface text-foreground'
                  }`}
                  onClick={() => {
                    changeLang(l.code);
                  }}
                >
                  {l.name}
                </button>
              ))}
            </nav>
          ) : null}
        </div>
      </header>
      <main className="mx-auto max-w-md space-y-4 px-4 py-5">{body}</main>
      {texts ? (
        <footer className="mx-auto max-w-md px-4 pb-8 text-xs text-foreground-muted">
          {t('privacy.note')}
        </footer>
      ) : null}
    </div>
  );

  if (loadError) {
    return shell(
      <div className={card} role="alert">
        <p className="m-0 text-base">
          {texts ? t('error.generic') : 'Something went wrong. Please try again.'}
        </p>
        {loadError.requestId ? (
          <p className="mt-2 text-xs text-foreground-muted">Ref: {loadError.requestId}</p>
        ) : null}
        <button
          type="button"
          className={`${primaryBtn} mt-4`}
          onClick={() => {
            setLoadError(null);
            setReloadKey((k) => k + 1);
          }}
        >
          {texts ? t('error.retry') : 'Try again'}
        </button>
      </div>,
    );
  }
  if (!texts || (!qr && !qrMissing)) {
    return shell(
      <div className={card} aria-busy="true">
        <p className="m-0 text-base text-foreground-muted">
          {texts ? t('status.loading') : 'Loading…'}
        </p>
      </div>,
    );
  }
  if (qrMissing || !qr) {
    return shell(
      <div className={card} role="alert" data-testid="qr-invalid">
        <p className="m-0 text-base">{t('status.invalid')}</p>
      </div>,
    );
  }
  if (qr.kind === 'CARTON') {
    return shell(
      <div className={card} data-testid="qr-carton">
        <p className="m-0 text-base font-semibold">{qr.product_name}</p>
        <p className="mt-2 text-base">{t('status.carton')}</p>
      </div>,
    );
  }

  const product = (
    <section className={card} aria-label={t('product.heading')}>
      <div className="text-xs font-medium uppercase tracking-wide text-foreground-muted">
        {t('product.heading')}
      </div>
      <div className="mt-1 text-lg font-semibold">{qr.product_name}</div>
      {qr.serial_no ? (
        <div className="mt-1 text-sm text-foreground-muted">
          {t('product.serial')}: <span className="font-mono">{qr.serial_no}</span>
        </div>
      ) : null}
    </section>
  );

  if (done) {
    return shell(
      <>
        <section className={`${card} border-success`} role="status" data-testid="registration-done">
          <h2 className="m-0 text-lg font-bold text-success">{t('success.title')}</h2>
          <div className="mt-3 text-sm text-foreground-muted">{t('success.ref')}</div>
          <div className="font-mono text-xl font-bold" data-testid="registration-no">
            {done.registration_no}
          </div>
          <div className="mt-3 text-base">{done.product_name}</div>
          <div className="text-sm text-foreground-muted">
            {t('product.serial')}: <span className="font-mono">{done.unit_serial}</span>
          </div>
          <p className="mt-3 text-base">{t('success.thanks')}</p>
          {verified ? (
            <p className="mt-2 text-sm text-foreground-muted">
              {t('success.another', {
                minutes: String(minutesLeft),
              })}
            </p>
          ) : null}
        </section>
      </>,
    );
  }

  if (qr.registered) {
    return shell(
      <>
        {product}
        <section className={card} role="status" data-testid="already-registered">
          <p className="m-0 text-base font-semibold">{t('status.already_registered')}</p>
          {qr.registered_on ? (
            <p className="mt-2 text-sm text-foreground-muted">
              {t('status.already_registered_detail', {
                date: new Date(qr.registered_on).toLocaleDateString(
                  texts.lang === 'en' ? 'en-IN' : `${texts.lang}-IN`,
                ),
                mobile: qr.registered_mobile ?? '',
              })}
            </p>
          ) : null}
        </section>
      </>,
    );
  }

  const fieldError = (key: keyof typeof problems) =>
    touched && problems[key] ? (
      <p className="mt-1 text-sm text-danger" role="alert">
        {t(problems[key] ?? '')}
      </p>
    ) : null;

  return shell(
    <>
      {product}
      <section className={`${card} space-y-4`}>
        <div>
          <label htmlFor="reg-name" className="mb-1 block text-sm font-medium">
            {t('form.full_name')}
          </label>
          <input
            id="reg-name"
            className={inputCls}
            value={fullName}
            maxLength={80}
            autoComplete="name"
            autoCapitalize="words"
            inputMode="text"
            lang="en"
            disabled={otpId !== null}
            onChange={(e) => {
              setFullName(e.target.value);
            }}
          />
          <p className="mt-1 text-xs text-foreground-muted">{t('form.full_name_hint')}</p>
          {fieldError('name')}
        </div>
        <div>
          <label htmlFor="reg-state" className="mb-1 block text-sm font-medium">
            {t('form.state')}
          </label>
          <select
            id="reg-state"
            className={inputCls}
            value={stateCode}
            disabled={otpId !== null}
            onChange={(e) => {
              setStateCode(e.target.value);
              setDistrictId('');
              setDistricts([]);
            }}
          >
            <option value="">{t('form.select')}</option>
            {states.map((s) => (
              <option key={s.code} value={s.code}>
                {s.name}
              </option>
            ))}
          </select>
          {fieldError('state')}
        </div>
        <div>
          <label htmlFor="reg-district" className="mb-1 block text-sm font-medium">
            {t('form.district')}
          </label>
          <select
            id="reg-district"
            className={inputCls}
            value={districtId}
            disabled={!stateCode || otpId !== null}
            onChange={(e) => {
              setDistrictId(e.target.value);
            }}
          >
            <option value="">{t('form.select')}</option>
            {districts.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
          {fieldError('district')}
        </div>

        {verified ? (
          <p className="m-0 rounded-xl bg-success/10 p-3 text-sm" data-testid="verified-mobile">
            {t('verified.as', { mobile: verified.masked })}
          </p>
        ) : (
          <div>
            <label htmlFor="reg-mobile" className="mb-1 block text-sm font-medium">
              {t('form.mobile')}
            </label>
            <div className="flex items-stretch gap-2">
              <span className="flex min-h-[48px] items-center rounded-xl border border-border bg-sunken px-3 text-base">
                +91
              </span>
              <input
                id="reg-mobile"
                className={inputCls}
                value={mobile}
                inputMode="numeric"
                autoComplete="tel-national"
                maxLength={10}
                disabled={otpId !== null}
                onChange={(e) => {
                  setMobile(e.target.value.replace(/\D/g, '').slice(0, 10));
                }}
              />
            </div>
            <p className="mt-1 text-xs text-foreground-muted">{t('form.mobile_hint')}</p>
            {fieldError('mobile')}
          </div>
        )}

        <label className="flex min-h-[44px] items-start gap-3 text-sm">
          <input
            type="checkbox"
            className="mt-1 h-5 w-5 shrink-0"
            checked={consent}
            disabled={otpId !== null}
            onChange={(e) => {
              setConsent(e.target.checked);
            }}
          />
          <span>{t('form.consent')}</span>
        </label>
        {fieldError('consent')}

        {actionError ? (
          <div
            className="rounded-xl border border-danger/40 bg-danger/5 p-3 text-sm"
            role="alert"
            data-testid="action-error"
          >
            {errorText(actionError)}
            {actionError.requestId && !ERROR_TEXT[actionError.code] ? (
              <span className="mt-1 block text-xs text-foreground-muted">
                Ref: {actionError.requestId}
              </span>
            ) : null}
          </div>
        ) : null}

        {verified ? (
          <button
            type="button"
            className={primaryBtn}
            disabled={busy}
            onClick={() => void onRegisterVerified()}
          >
            {t('submit.register')}
          </button>
        ) : otpId === null ? (
          <button
            type="button"
            className={primaryBtn}
            disabled={busy}
            onClick={() => void onSendOtp()}
          >
            {t('otp.send')}
          </button>
        ) : (
          <div className="space-y-3">
            {testCode ? (
              <p
                role="status"
                data-testid="otp-test-mode"
                className="m-0 rounded-xl border border-warning-border bg-warning-soft px-3 py-2 text-sm text-warning-fg"
              >
                {t('otp.test_mode', { code: testCode })}
              </p>
            ) : (
              <p className="m-0 text-sm">{t('otp.sent_to', { mobile: `+91 ${mobile}` })}</p>
            )}
            <label htmlFor="reg-otp" className="block text-sm font-medium">
              {t('otp.enter')}
            </label>
            <input
              id="reg-otp"
              className={`${inputCls} text-center font-mono text-2xl tracking-[0.5em]`}
              value={otp}
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              onChange={(e) => {
                setOtp(e.target.value.replace(/\D/g, '').slice(0, 6));
              }}
            />
            <button
              type="button"
              className={primaryBtn}
              disabled={busy || otp.length !== 6}
              onClick={() => void onVerifyAndRegister()}
            >
              {t('otp.verify')}
            </button>
            <div className="flex flex-wrap items-center justify-between">
              <button
                type="button"
                className={linkBtn}
                disabled={busy || resendIn > 0}
                onClick={() => void onSendOtp()}
              >
                {resendIn > 0 ? t('otp.resend_in', { seconds: String(resendIn) }) : t('otp.resend')}
              </button>
              <button
                type="button"
                className={linkBtn}
                disabled={busy}
                onClick={() => {
                  setOtpId(null);
                  setOtp('');
                  setActionError(null);
                }}
              >
                {t('otp.change_mobile')}
              </button>
            </div>
          </div>
        )}
      </section>
    </>,
  );
};
