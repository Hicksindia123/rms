-- DEC-108: the portal check (Refund / Free Replacement) is answered from the imported reports.
-- Adds the payment type of a marketplace record and the settings of the automatic check. The guards of
-- the portal resolution are unchanged: it is still recorded once, by a user with ecommerce_tickets.edit.

alter table public.marketplace_transactions add column payment_type text
  constraint marketplace_transactions_payment_type check (payment_type in ('PREPAID', 'POSTPAID', 'PART_PAID'));
comment on column public.marketplace_transactions.payment_type is
  'DEC-108: from Flipkart "Order Type" / Amazon "Payment Method Code"; null = the report does not say. Information only.';

-- As before (20261229000200), plus: filling an empty payment type is not a new version of the record
-- and is allowed on a record a Credit Note was issued from (no amount changes).
create or replace function rms_private.marketplace_transactions_guard()
returns trigger language plpgsql security definer set search_path = ''
as $$ begin
  if tg_op = 'DELETE' then
    raise exception 'ECOM_IMPORT_IMMUTABLE: imported marketplace records are never deleted' using errcode = '42501';
  end if;
  if (new.marketplace, new.row_key, new.first_batch_id) is distinct from (old.marketplace, old.row_key, old.first_batch_id) then
    raise exception 'ECOM_IMPORT_IMMUTABLE: the identity of a marketplace record cannot change' using errcode = '42501';
  end if;
  if old.payment_type is null and new.payment_type is not null
     and to_jsonb(new) - 'payment_type' = to_jsonb(old) - 'payment_type' then
    return new;
  end if;
  if exists (select 1 from public.ecommerce_refund_cn_lines l where l.transaction_id = old.id) then
    raise exception 'ECOM_IMPORT_LOCKED: a Credit Note was issued from this marketplace record' using errcode = '23514';
  end if;
  insert into public.marketplace_transaction_history (transaction_id, version, snapshot, replaced_by_batch_id)
  values (old.id, old.version, to_jsonb(old), new.last_batch_id);
  new.version := old.version + 1;
  return new;
end $$;

insert into public.system_settings (key, value, category, description, source_ref) values
  ('marketplace.portal_check', '{"after_import": true, "wait_days": 10}'::jsonb, 'accounts',
   'Portal check from the reports. after_import: record the proven answers after every import. wait_days: days the '
   'reports must cover after a Flipkart return before "no replacement" counts as a refund.', 'DEC-108')
on conflict (key) do nothing;
