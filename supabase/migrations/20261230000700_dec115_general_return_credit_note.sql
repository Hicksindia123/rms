-- DEC-115 (user decision 2026-12-30, confirmed by the accountant): a General Return needs a credit note,
-- prepaid or postpaid, because the sale was invoiced (replaces the first point of DEC-114). The number
-- is ours, entered by E-Commerce Accounts. The setting is on, also as the default when it is missing.

update public.system_settings
   set value = 'true'::jsonb,
       description = 'true = Accounts issues a credit note for a General Return like for a Refund, because the sale '
                     'was invoiced (user decision 2026-12-30, DEC-115); false = none. A credit note already issued stays.',
       source_ref = 'DEC-115'
 where key = 'ecommerce_general_return_cn';

create or replace function rms_private.ecom_item_needs_cn(p_code text, p_return_id uuid)
returns boolean language sql stable set search_path = ''
as $$
  select coalesce(p_code = 'REFUND'
      or (p_code = 'GENERAL_RETURN'
          and (coalesce((select s.value = 'true'::jsonb from public.system_settings s
                          where s.key = 'ecommerce_general_return_cn'), true)
               or exists (select 1 from public.ecommerce_refund_credit_notes c where c.return_id = p_return_id))), false)
$$;
