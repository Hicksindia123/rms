-- =============================================================================
-- Company identity printed on documents (DEC-80): replaces a fictitious company address and GSTIN
-- that were hard-coded in the GST Credit Note print view (rules b / e / j).
--
-- Empty by default: nothing is invented. An admin fills them in System Settings -> Branding; the
-- Credit Note print shows each line only when it is set. Pure configuration: no guard, workflow
-- or business rule reads these keys.
-- =============================================================================

insert into public.system_settings (key, value, category, description, source_ref) values
  ('company_address', '""', 'branding',
   'Company address printed in the header of Credit Note documents. Empty = not printed.', 'DEC-80'),
  ('company_gstin',   '""', 'branding',
   'Company GSTIN printed in the header of Credit Note documents. Empty = not printed.', 'DEC-80')
on conflict (key) do nothing;
