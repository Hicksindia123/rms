-- =============================================================================================
-- DEC-84 (user request 2026-12-10): OTP test mode for the public Product Registration page
-- until the DLT registration / SMS gateway is ready.
--
-- registration_otp_test_mode = true:  no SMS is sent; the 6-digit OTP is generated, stored
--   (hashed) and verified exactly as before, but it is also returned to the page and shown on
--   screen. OTP rows are stored with channel SCREEN_TEST, so registrations made in test mode
--   can be told apart later (their mobile numbers were not proved by SMS).
-- registration_otp_test_mode = false: the SMS gateway (SMS_PROVIDER on the API) sends the OTP.
--
-- Category 'provisional': an admin switches it off in Settings → Business Rules (Provisional)
-- once DLT is done. All other OTP limits (expiry, attempts, resend wait, hourly cap) still apply.
-- =============================================================================================

insert into public.system_settings (key, value, category, description, source_ref) values
  ('registration_otp_test_mode', 'true'::jsonb, 'provisional',
   'Product Registration OTP test mode (until DLT / SMS gateway is live): when enabled, no SMS is sent and the OTP is shown on the registration page itself. Disable it once SMS OTP works.',
   'DEC-84')
on conflict (key) do nothing;

-- Wording of the on-screen OTP notice (other languages fall back to English).
insert into public.registration_texts (lang, key, text) values
  ('en', 'otp.test_mode', 'Test mode: SMS is not active yet. Your OTP is {code}'),
  ('hi', 'otp.test_mode', 'टेस्ट मोड: SMS अभी चालू नहीं है। आपका OTP {code} है')
on conflict (lang, key) do nothing;
