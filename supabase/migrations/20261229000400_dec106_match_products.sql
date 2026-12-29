-- DEC-106: match marketplace listings to RMS products in one step.
-- The system matches a listing only on clear evidence (backend listing_match.py); a person matches
-- the rest. Every match records which of the two it was, and why.

alter table public.marketplace_listing_map
  add column matched_by_system boolean not null default false,
  add column match_reason text check (length(match_reason) <= 300),
  add constraint marketplace_listing_map_reason check (not matched_by_system or match_reason is not null);
comment on column public.marketplace_listing_map.matched_by_system is
  'DEC-106: true = matched by the Match Products button on clear evidence (match_reason); false = by a person.';

-- G: only E-Commerce Accounts decides matches, and the system never replaces a person's match.
create or replace function rms_private.marketplace_listing_map_guard()
returns trigger language plpgsql set search_path = ''
as $$ begin
  if not coalesce(rms_private.user_holds_permission(rms_private.current_actor(), 'ecommerce_accounts', 'edit'), false) then
    raise exception 'ECOM_FORBIDDEN: listings are matched by E-Commerce Accounts (ecommerce_accounts.edit)' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' and new.matched_by_system
     and (new.product_id, new.pieces_per_unit, new.matched_by_system)
         is distinct from (old.product_id, old.pieces_per_unit, old.matched_by_system) then
    raise exception 'ECOM_LISTING_MATCHED: the system never replaces an existing match' using errcode = '23514';
  end if;
  new.created_by := rms_private.current_actor();
  return new;
end $$;
revoke all on function rms_private.marketplace_listing_map_guard() from public, anon, authenticated;
create trigger marketplace_listing_map_guard before insert or update on public.marketplace_listing_map
  for each row execute function rms_private.marketplace_listing_map_guard();

insert into public.system_settings (key, value, category, description, source_ref) values
  ('marketplace.listing_match',
   '{"aliases": {"DT": "DMT", "MT": "DMT", "NEBULIZER": "NEB"}, "min_returns": 3}'::jsonb, 'accounts',
   'Match Products: other spellings of a model family on the marketplaces, and how many returns must agree when the model number alone does not decide.',
   'DEC-106')
on conflict (key) do nothing;
