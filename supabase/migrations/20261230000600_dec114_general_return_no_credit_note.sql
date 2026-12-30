-- DEC-114 (user decision 2026-12-30): a General Return needs no credit note, because no refund stands
-- against it. The setting of DEC-113 is switched off, also as the default when it is missing.
-- (The second decision, an exchange is a Free Replacement, is in marketplace/report_answer.py.)

update public.system_settings
   set value = 'false'::jsonb,
       description = 'false = a General Return needs no credit note (user decision 2026-12-30, DEC-114); '
                     'true = Accounts issues one like for a Refund. A credit note already issued stays.',
       source_ref = 'DEC-114'
 where key = 'ecommerce_general_return_cn';

create or replace function rms_private.ecom_item_needs_cn(p_code text, p_return_id uuid)
returns boolean language sql stable set search_path = ''
as $$
  select coalesce(p_code = 'REFUND'
      or (p_code = 'GENERAL_RETURN'
          and (coalesce((select s.value = 'true'::jsonb from public.system_settings s
                          where s.key = 'ecommerce_general_return_cn'), false)
               or exists (select 1 from public.ecommerce_refund_credit_notes c where c.return_id = p_return_id))), false)
$$;
