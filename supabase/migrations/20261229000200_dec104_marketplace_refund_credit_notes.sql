-- =============================================================================
-- DEC-104 (user request 2026-12-29): Amazon / Flipkart reports imported by the E-Commerce
-- Executive, matched to the refunded returns, and the refund Credit Note prepared from them.
--
--   1. import batches, normalised transactions (+ history of changed rows), exception rows
--   2. listing (FSN / ASIN + SKU) -> RMS product + pieces, confirmed once by a person
--   3. refund Credit Note lines: snapshot per item; written only by rms_private.issue_ecom_refund_cn
--   4. permissions + menus (marketplace import, CN review, CN / Challan overview)
-- No customer name, address, phone, pincode or GSTIN of a marketplace file is stored.
-- =============================================================================

create table public.marketplace_import_batches (
  id              uuid primary key default gen_random_uuid(),
  marketplace     text not null check (marketplace in ('AMAZON', 'FLIPKART')),
  report_kind     text not null check (report_kind in ('AMAZON_MTR_B2C', 'AMAZON_MTR_B2B', 'FLIPKART_SALES')),
  file_name       text not null check (length(file_name) between 1 and 300),
  file_sha256     text not null check (file_sha256 ~ '^[0-9a-f]{64}$'),
  rows_total      integer not null check (rows_total >= 0),
  rows_new        integer not null check (rows_new >= 0),
  rows_duplicate  integer not null check (rows_duplicate >= 0),
  rows_updated    integer not null check (rows_updated >= 0),
  rows_locked     integer not null check (rows_locked >= 0),
  rows_failed     integer not null check (rows_failed >= 0),
  first_event     date,
  last_event      date,
  uploaded_by     uuid not null default rms_private.current_actor() references public.profiles (id) on delete restrict,
  uploaded_at     timestamptz not null default now(),
  constraint marketplace_import_batches_sum check (
    rows_total = rows_new + rows_duplicate + rows_updated + rows_locked + rows_failed)
);
create index marketplace_import_batches_at_idx on public.marketplace_import_batches (uploaded_at desc);
create index marketplace_import_batches_by_idx on public.marketplace_import_batches (uploaded_by);
comment on table public.marketplace_import_batches is
  'DEC-104: one uploaded marketplace report with its row statistics. Kept for good.';

create table public.marketplace_transactions (
  id                 uuid primary key default gen_random_uuid(),
  marketplace        text not null check (marketplace in ('AMAZON', 'FLIPKART')),
  row_key            text not null,
  version            integer not null default 1,
  content_hash       text not null,
  event_type         text not null check (event_type in
                       ('SALE', 'REFUND', 'CANCELLATION', 'REFUND_CANCELLED', 'FREE_REPLACEMENT')),
  order_id           text not null check (order_id = btrim(order_id) and length(order_id) between 3 and 60),
  item_ref           text not null,
  listing_id         text not null default '',
  sku                text not null default '',
  product_title      text not null default '',
  hsn                text,
  qty                integer not null check (qty >= 0),
  order_date         date,
  event_date         date not null,
  invoice_no         text,
  invoice_date       date,
  marketplace_cn_no  text,
  marketplace_cn_date date,
  ship_state         text,
  -- Money as positive amounts for the whole row (the sign is the event type).
  gross_amount       numeric(14,2) not null default 0,
  seller_discount    numeric(14,2) not null default 0,
  platform_discount  numeric(14,2) not null default 0,
  shipping_amount    numeric(14,2) not null default 0,
  taxable_value      numeric(14,2) not null check (taxable_value >= 0),
  gst_pct            numeric(5,2) not null check (gst_pct between 0 and 100),
  cgst_amount        numeric(14,2) not null check (cgst_amount >= 0),
  sgst_amount        numeric(14,2) not null check (sgst_amount >= 0),
  igst_amount        numeric(14,2) not null check (igst_amount >= 0),
  total_value        numeric(14,2) not null check (total_value = taxable_value + cgst_amount + sgst_amount + igst_amount),
  flags              text[] not null default '{}',
  source             jsonb not null check (jsonb_typeof(source) = 'object'),
  first_batch_id     uuid not null references public.marketplace_import_batches (id) on delete restrict,
  last_batch_id      uuid not null references public.marketplace_import_batches (id) on delete restrict,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (marketplace, row_key)
);
create index marketplace_transactions_order_idx on public.marketplace_transactions (marketplace, order_id);
create index marketplace_transactions_listing_idx on public.marketplace_transactions (marketplace, listing_id, sku);
create index marketplace_transactions_batch_idx on public.marketplace_transactions (first_batch_id);
create index marketplace_transactions_last_batch_idx on public.marketplace_transactions (last_batch_id);
comment on table public.marketplace_transactions is
  'DEC-104: one row of an Amazon / Flipkart report in the common structure; `source` keeps the original cells that were used.';

-- Earlier versions of a row the marketplace corrected in a later report (append-only).
create table public.marketplace_transaction_history (
  transaction_id  uuid not null references public.marketplace_transactions (id) on delete restrict,
  version         integer not null,
  snapshot        jsonb not null,
  replaced_by_batch_id uuid not null references public.marketplace_import_batches (id) on delete restrict,
  replaced_at     timestamptz not null default now(),
  primary key (transaction_id, version)
);
create index marketplace_transaction_history_batch_idx on public.marketplace_transaction_history (replaced_by_batch_id);

create table public.marketplace_import_issues (
  id          bigint generated always as identity primary key,
  batch_id    uuid not null references public.marketplace_import_batches (id) on delete restrict,
  source_row  integer not null,
  kind        text not null check (kind in ('FAILED', 'LOCKED', 'UPDATED')),
  order_id    text,
  reason      text not null
);
create index marketplace_import_issues_batch_idx on public.marketplace_import_issues (batch_id, source_row);

create table public.marketplace_listing_map (
  marketplace     text not null check (marketplace in ('AMAZON', 'FLIPKART')),
  listing_id      text not null,
  sku             text not null,
  product_id      uuid not null references public.products (id) on delete restrict,
  pieces_per_unit integer not null default 1 check (pieces_per_unit between 1 and 1000),
  created_by      uuid default rms_private.current_actor() references public.profiles (id) on delete restrict,
  created_at      timestamptz not null default now(),
  primary key (marketplace, listing_id, sku)
);
create index marketplace_listing_map_product_idx on public.marketplace_listing_map (product_id);
create index marketplace_listing_map_by_idx on public.marketplace_listing_map (created_by);
comment on table public.marketplace_listing_map is
  'DEC-104: a marketplace listing confirmed by a person as one RMS product, with the pieces one sold unit holds.';

-- Accounts' audited manual verification of one refunded item (never automatic).
create table public.ecommerce_refund_cn_choices (
  item_id         uuid primary key references public.ecommerce_return_items (id) on delete restrict,
  transaction_ids uuid[],
  manual_taxable  numeric(14,2) check (manual_taxable > 0),
  manual_gst_pct  numeric(5,2) check (manual_gst_pct between 0 and 100),
  is_inter_state  boolean,
  reason          text not null check (length(btrim(reason)) between 5 and 500),
  chosen_by       uuid default rms_private.current_actor() references public.profiles (id) on delete restrict,
  updated_at      timestamptz not null default now(),
  constraint ecommerce_refund_cn_choices_one check (
    (cardinality(transaction_ids) > 0 and manual_taxable is null and manual_gst_pct is null and is_inter_state is null)
    or (transaction_ids is null and manual_taxable is not null and manual_gst_pct is not null and is_inter_state is not null))
);
create index ecommerce_refund_cn_choices_by_idx on public.ecommerce_refund_cn_choices (chosen_by);

create table public.ecommerce_refund_cn_lines (
  id               uuid primary key default gen_random_uuid(),
  credit_note_id   uuid not null references public.ecommerce_refund_credit_notes (id) on delete restrict,
  item_id          uuid not null references public.ecommerce_return_items (id) on delete restrict,
  basis            text not null check (basis in ('REFUND_ROW', 'SALE_ROW', 'MANUAL')),
  pieces           integer not null check (pieces > 0),
  transaction_id   uuid references public.marketplace_transactions (id) on delete restrict,
  row_pieces       integer,
  reason           text,
  taxable_value    numeric(14,2) not null check (taxable_value >= 0),
  gst_pct          numeric(5,2) not null,
  cgst_amount      numeric(14,2) not null,
  sgst_amount      numeric(14,2) not null,
  igst_amount      numeric(14,2) not null,
  total_value      numeric(14,2) not null check (total_value = taxable_value + cgst_amount + sgst_amount + igst_amount),
  source           jsonb,
  created_at       timestamptz not null default now(),
  constraint ecommerce_refund_cn_lines_basis check (
    (basis = 'MANUAL') = (transaction_id is null) and (basis = 'REFUND_ROW' or reason is not null))
);
create index ecommerce_refund_cn_lines_cn_idx on public.ecommerce_refund_cn_lines (credit_note_id);
create index ecommerce_refund_cn_lines_item_idx on public.ecommerce_refund_cn_lines (item_id);
create index ecommerce_refund_cn_lines_tx_idx on public.ecommerce_refund_cn_lines (transaction_id);
comment on table public.ecommerce_refund_cn_lines is
  'DEC-104: how the refund Credit Note value was made up, frozen with the marketplace row it came from.';

-- ---------------------------------------------------------------------------------------------
-- Guards
-- ---------------------------------------------------------------------------------------------
create or replace function rms_private.marketplace_append_only()
returns trigger language plpgsql set search_path = ''
as $$ begin
  raise exception 'ECOM_IMPORT_IMMUTABLE: imported marketplace records are kept as they are' using errcode = '42501';
end $$;
create trigger marketplace_batches_immutable before update or delete on public.marketplace_import_batches
  for each row execute function rms_private.marketplace_append_only();
create trigger marketplace_history_immutable before update or delete on public.marketplace_transaction_history
  for each row execute function rms_private.marketplace_append_only();
create trigger marketplace_issues_immutable before update or delete on public.marketplace_import_issues
  for each row execute function rms_private.marketplace_append_only();
create trigger ecommerce_refund_cn_lines_immutable before update or delete on public.ecommerce_refund_cn_lines
  for each row execute function rms_private.marketplace_append_only();

create or replace function rms_private.marketplace_batches_guard()
returns trigger language plpgsql set search_path = ''
as $$ begin
  if not coalesce(rms_private.user_holds_permission(rms_private.current_actor(), 'marketplace_import', 'create'), false) then
    raise exception 'ECOM_FORBIDDEN: marketplace files are imported by the E-Commerce Executive (marketplace_import.create)'
      using errcode = '42501';
  end if;
  new.uploaded_by := rms_private.current_actor();
  return new;
end $$;
create trigger marketplace_batches_guard before insert on public.marketplace_import_batches
  for each row execute function rms_private.marketplace_batches_guard();

-- A row a Credit Note was made from never changes; every other change keeps the earlier version.
create or replace function rms_private.marketplace_transactions_guard()
returns trigger language plpgsql security definer set search_path = ''
as $$ begin
  if tg_op = 'DELETE' then
    raise exception 'ECOM_IMPORT_IMMUTABLE: imported marketplace records are never deleted' using errcode = '42501';
  end if;
  if (new.marketplace, new.row_key, new.first_batch_id) is distinct from (old.marketplace, old.row_key, old.first_batch_id) then
    raise exception 'ECOM_IMPORT_IMMUTABLE: the identity of a marketplace record cannot change' using errcode = '42501';
  end if;
  if exists (select 1 from public.ecommerce_refund_cn_lines l where l.transaction_id = old.id) then
    raise exception 'ECOM_IMPORT_LOCKED: a Credit Note was issued from this marketplace record' using errcode = '23514';
  end if;
  insert into public.marketplace_transaction_history (transaction_id, version, snapshot, replaced_by_batch_id)
  values (old.id, old.version, to_jsonb(old), new.last_batch_id);
  new.version := old.version + 1;
  return new;
end $$;
create trigger marketplace_transactions_guard before update or delete on public.marketplace_transactions
  for each row execute function rms_private.marketplace_transactions_guard();
create trigger set_updated_at before update on public.marketplace_transactions
  for each row execute function rms_private.set_updated_at();

create or replace function rms_private.ecommerce_refund_cn_choices_guard()
returns trigger language plpgsql set search_path = ''
as $$
declare v_item uuid := coalesce(new.item_id, old.item_id);
begin
  if not coalesce(rms_private.user_holds_permission(rms_private.current_actor(), 'ecommerce_accounts', 'edit'), false) then
    raise exception 'ECOM_FORBIDDEN: only E-Commerce Accounts verifies a refund (ecommerce_accounts.edit)' using errcode = '42501';
  end if;
  if exists (select 1 from public.ecommerce_refund_credit_notes c
              join public.ecommerce_return_items i on i.return_id = c.return_id where i.id = v_item) then
    raise exception 'ECOM_CN_ISSUED: the credit note is issued; its calculation is frozen' using errcode = '23514';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  new.chosen_by := rms_private.current_actor();
  return new;
end $$;
create trigger ecommerce_refund_cn_choices_guard before insert or update or delete on public.ecommerce_refund_cn_choices
  for each row execute function rms_private.ecommerce_refund_cn_choices_guard();
revoke all on function rms_private.marketplace_append_only(), rms_private.marketplace_batches_guard(),
  rms_private.marketplace_transactions_guard(), rms_private.ecommerce_refund_cn_choices_guard()
  from public, anon, authenticated;

do $$
declare t text;
begin
  foreach t in array array['marketplace_import_batches', 'marketplace_transactions', 'marketplace_transaction_history',
      'marketplace_import_issues', 'marketplace_listing_map', 'ecommerce_refund_cn_choices', 'ecommerce_refund_cn_lines'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for all to rms_api using (true) with check (true)', t || '_api_all', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('revoke all on public.%I from rms_api', t);
    execute format('grant select on public.%I to rms_api', t);
    -- The bulk tables keep their own version history instead of an audit row per imported line.
    if t not in ('marketplace_transactions', 'marketplace_transaction_history', 'marketplace_import_issues') then
      perform rms_private.attach_standard_triggers(format('public.%I', t)::regclass);
    end if;
  end loop;
end $$;
grant insert on public.marketplace_import_batches, public.marketplace_import_issues to rms_api;
grant insert, update on public.marketplace_transactions, public.marketplace_listing_map to rms_api;
grant insert, update, delete on public.ecommerce_refund_cn_choices to rms_api;

-- Pieces of a marketplace row already credited.
create or replace function rms_private.marketplace_pieces_used(p_transaction_id uuid)
returns integer language sql stable security definer set search_path = ''
as $$ select coalesce(sum(l.pieces), 0)::integer from public.ecommerce_refund_cn_lines l where l.transaction_id = p_transaction_id $$;
revoke all on function rms_private.marketplace_pieces_used(uuid) from public, anon, authenticated;
grant execute on function rms_private.marketplace_pieces_used(uuid) to rms_api;

-- ---------------------------------------------------------------------------------------------
-- The only writer of a refund Credit Note. p_lines: [{item_id, transaction_id, pieces}] or
-- [{item_id, pieces, taxable, gst_pct, inter_state}], each with its reason when it needs one.
-- Amounts are recalculated here from the stored marketplace row; p_expected_total = what was shown.
-- ---------------------------------------------------------------------------------------------
create or replace function rms_private.issue_ecom_refund_cn(
  p_return_id uuid, p_cn_no text, p_cn_date date, p_remarks text, p_expected_total numeric, p_lines jsonb)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  v_ret record; v_id uuid := gen_random_uuid(); v_total numeric := 0; r record; t public.marketplace_transactions;
  v_pieces integer; v_item record; v_map record; v_basis text;
  v_taxable numeric; v_cgst numeric; v_sgst numeric; v_igst numeric; v_pct numeric;
begin
  if not coalesce(rms_private.user_holds_permission(rms_private.current_actor(), 'ecommerce_accounts', 'edit'), false) then
    raise exception 'ECOM_FORBIDDEN: refund credit notes are issued by E-Commerce Accounts (ecommerce_accounts.edit)' using errcode = '42501';
  end if;
  select id, order_id, platform_code into v_ret from public.ecommerce_returns where id = p_return_id for update;
  if not found then raise exception 'ECOM_INVALID_STATE: no such return' using errcode = 'P0001'; end if;
  -- Every refunded item is covered by exactly its refunded pieces.
  if exists (
      select 1 from (select i.id, i.resolution_qty from public.ecommerce_return_items i
                      where i.return_id = p_return_id and i.resolution_code = 'REFUND' and i.resolution_qty > 0) n
        full join (select (x->>'item_id')::uuid as id, sum((x->>'pieces')::integer) as pieces
                     from jsonb_array_elements(p_lines) x group by 1) l on l.id = n.id
       where n.resolution_qty is distinct from l.pieces) then
    raise exception 'ECOM_CN_INCOMPLETE: the credit note must cover exactly the refunded pieces of every item' using errcode = '23514';
  end if;

  create temporary table if not exists pg_temp.ecom_cn_lines (like public.ecommerce_refund_cn_lines including defaults) on commit drop;
  truncate pg_temp.ecom_cn_lines;
  for r in select (x->>'item_id')::uuid as item_id, (x->>'transaction_id')::uuid as transaction_id,
                  (x->>'pieces')::integer as pieces, (x->>'taxable')::numeric as taxable,
                  (x->>'gst_pct')::numeric as gst_pct, (x->>'inter_state')::boolean as inter_state,
                  nullif(btrim(x->>'reason'), '') as reason
             from jsonb_array_elements(p_lines) x
            order by 2 nulls last, 1 loop      -- fixed lock order
    if coalesce(r.pieces, 0) <= 0 then
      raise exception 'ECOM_CN_INCOMPLETE: every line needs its pieces' using errcode = '23514';
    end if;
    select product_id into v_item from public.ecommerce_return_items where id = r.item_id;
    if r.transaction_id is null then
      if r.taxable is null or r.taxable <= 0 or r.gst_pct is null or r.inter_state is null or r.reason is null then
        raise exception 'ECOM_CN_INCOMPLETE: a manual value needs its taxable value, GST and reason' using errcode = '23514';
      end if;
      v_taxable := round(r.taxable, 2); v_pct := r.gst_pct;
      v_igst := case when r.inter_state then round(v_taxable * v_pct / 100, 2) else 0 end;
      v_cgst := case when r.inter_state then 0 else round(v_taxable * v_pct / 200, 2) end;
      v_sgst := v_cgst;
      insert into pg_temp.ecom_cn_lines (credit_note_id, item_id, basis, pieces, reason, taxable_value, gst_pct,
                                         cgst_amount, sgst_amount, igst_amount, total_value)
      values (v_id, r.item_id, 'MANUAL', r.pieces, r.reason, v_taxable, v_pct, v_cgst, v_sgst, v_igst,
              v_taxable + v_cgst + v_sgst + v_igst);
      v_total := v_total + v_taxable + v_cgst + v_sgst + v_igst;
      continue;
    end if;

    select * into t from public.marketplace_transactions where id = r.transaction_id for update;
    if not found or t.marketplace <> v_ret.platform_code or t.order_id <> v_ret.order_id then
      raise exception 'ECOM_CN_WRONG_ORDER: the marketplace record is not of this order' using errcode = '23514';
    end if;
    if t.event_type not in ('REFUND', 'SALE') then
      raise exception 'ECOM_CN_WRONG_ORDER: only a refund (or the sale) of the order gives a credit value' using errcode = '23514';
    end if;
    select product_id, pieces_per_unit into v_map from public.marketplace_listing_map m
     where m.marketplace = t.marketplace and m.listing_id = t.listing_id and m.sku = t.sku;
    -- The buyer may send back another article than the one refunded: only with a written reason.
    if not found or (v_map.product_id is distinct from v_item.product_id and r.reason is null) then
      raise exception 'ECOM_CN_WRONG_ITEM: the listing of the marketplace record is not confirmed as this product' using errcode = '23514';
    end if;
    v_pieces := t.qty * v_map.pieces_per_unit;
    if r.pieces + rms_private.marketplace_pieces_used(t.id)
       + coalesce((select sum(l.pieces) from pg_temp.ecom_cn_lines l where l.transaction_id = t.id), 0) > v_pieces then
      raise exception 'ECOM_CN_ALREADY_CREDITED: the marketplace record has only % piece(s), some already credited', v_pieces using errcode = '23514';
    end if;
    v_basis := case t.event_type when 'REFUND' then 'REFUND_ROW' else 'SALE_ROW' end;
    if v_basis = 'SALE_ROW' and r.reason is null then
      raise exception 'ECOM_CN_INCOMPLETE: a value taken from the sale needs a reason' using errcode = '23514';
    end if;
    v_taxable := round(t.taxable_value * r.pieces / v_pieces, 2);
    v_cgst := round(t.cgst_amount * r.pieces / v_pieces, 2);
    v_sgst := round(t.sgst_amount * r.pieces / v_pieces, 2);
    v_igst := round(t.igst_amount * r.pieces / v_pieces, 2);
    insert into pg_temp.ecom_cn_lines (credit_note_id, item_id, basis, pieces, transaction_id, row_pieces, reason,
                                       taxable_value, gst_pct, cgst_amount, sgst_amount, igst_amount, total_value, source)
    values (v_id, r.item_id, v_basis, r.pieces, t.id, v_pieces, r.reason, v_taxable, t.gst_pct, v_cgst, v_sgst, v_igst,
            v_taxable + v_cgst + v_sgst + v_igst, to_jsonb(t) - array['content_hash', 'created_at', 'updated_at']);
    v_total := v_total + v_taxable + v_cgst + v_sgst + v_igst;
  end loop;

  if v_total is distinct from p_expected_total then
    raise exception 'ECOM_CN_VALUE_CHANGED: the calculated value is now % (the sheet showed %); reload and check it again',
      v_total, p_expected_total using errcode = '23514';
  end if;
  insert into public.ecommerce_refund_credit_notes (id, return_id, cn_qty, cn_no, cn_date, cn_value, remarks)
  values (v_id, p_return_id, rms_private.ecom_refund_qty(p_return_id), btrim(p_cn_no), p_cn_date, v_total, p_remarks);
  insert into public.ecommerce_refund_cn_lines select * from pg_temp.ecom_cn_lines;
  return v_id;
end $$;
revoke all on function rms_private.issue_ecom_refund_cn(uuid, text, date, text, numeric, jsonb) from public, anon, authenticated;
grant execute on function rms_private.issue_ecom_refund_cn(uuid, text, date, text, numeric, jsonb) to rms_api;
revoke insert, update, delete on public.ecommerce_refund_credit_notes from rms_api;

-- ---------------------------------------------------------------------------------------------
-- Permissions + menus
-- ---------------------------------------------------------------------------------------------
insert into public.permissions (module_code, action, description) values
  ('marketplace_import', 'view', 'See the imported Amazon / Flipkart reports, their history and exceptions (DEC-104)'),
  ('marketplace_import', 'create', 'Import Amazon / Flipkart reports (DEC-104)'),
  ('cn_overview', 'view', 'See the Credit Note and Challan status of every return, offline and E-Commerce (DEC-104)')
on conflict (module_code, action) do nothing;

do $$      -- extend the allowed screens (keeps whatever is allowed today)
declare v_def text;
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint
   where conrelid = 'public.journey_steps'::regclass and conname = 'journey_steps_screen_key_check';
  v_def := replace(v_def, '''ecom-refund-cns''::text',
                   '''ecom-refund-cns''::text, ''marketplace-import''::text, ''cn-review''::text, ''cn-overview''::text');
  if position('cn-overview' in v_def) = 0 then raise exception 'journey_steps_screen_key_check: anchor not found'; end if;
  alter table public.journey_steps drop constraint journey_steps_screen_key_check;
  execute 'alter table public.journey_steps add constraint journey_steps_screen_key_check ' || v_def;
end $$;

insert into public.journey_steps
  (code, label, hint, kind, screen_key, item_screen_key, queue_code, feature_code, perm_module, perm_action, sort_order, source_ref)
values
  ('MARKETPLACE_IMPORT', 'Marketplace Import', 'Upload the Amazon / Flipkart sales reports and check the exceptions',
   'TOOL', 'marketplace-import', null, null, null, 'marketplace_import', 'view', 14, 'DEC-104'),
  ('CN_REVIEW', 'CN Review Sheet', 'Goods slips with a quantity approved for a Credit Note: check the GP price and issue the CN',
   'TOOL', 'cn-review', null, null, null, 'ac_entry', 'edit', 109, 'DEC-104'),
  ('CN_OVERVIEW', 'CN & Challan Overview', 'Credit Note and Challan status of all offline and E-Commerce returns',
   'TOOL', 'cn-overview', null, null, null, 'cn_overview', 'view', 76, 'DEC-104')
on conflict (code) do nothing;

create or replace function rms_private.apply_credit_notes_dec104()
returns boolean language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.role_permissions (role_id, permission_id, scope)
  select r.id, p.id, 'all'
    from (values ('SUPER_ADMIN', 'marketplace_import', 'view'), ('SUPER_ADMIN', 'marketplace_import', 'create'),
                 ('TICKET_HANDLER', 'marketplace_import', 'view'), ('TICKET_HANDLER', 'marketplace_import', 'create'),
                 ('ECOM_ACCOUNTS', 'marketplace_import', 'view'),
                 ('SUPER_ADMIN', 'cn_overview', 'view'), ('MANAGEMENT', 'cn_overview', 'view'),
                 ('MANAGEMENT_VIEWER', 'cn_overview', 'view')) v(role_code, module_code, action)
    join public.roles r on r.code = v.role_code
    join public.permissions p on p.module_code = v.module_code and p.action = v.action
  on conflict (role_id, permission_id) do nothing;
  insert into public.role_journey_steps (role_id, journey_step_id, sort_order)
  select r.id, s.id, v.sort_order
    from (values ('TICKET_HANDLER', 'MARKETPLACE_IMPORT', 14), ('ECOM_ACCOUNTS', 'MARKETPLACE_IMPORT', 18),
                 ('ACCOUNTS', 'CN_REVIEW', 109),
                 ('MANAGEMENT', 'CN_OVERVIEW', 76), ('MANAGEMENT_VIEWER', 'CN_OVERVIEW', 76)) v(role_code, step_code, sort_order)
    join public.roles r on r.code = v.role_code
    join public.journey_steps s on s.code = v.step_code
  on conflict (role_id, journey_step_id) do nothing;
  update public.journey_steps
     set hint = 'Goods slips at Accounts: enter the Challan of the goods to ship'
   where code = 'ACCOUNTS_ENTRY';
  return true;
end $$;
revoke all on function rms_private.apply_credit_notes_dec104() from public, anon, authenticated;
select rms_private.apply_credit_notes_dec104();
