-- =============================================================================================
-- DEC-121 (management request 2026-12-31): new Online Returns workflow. Replaces the Technician flow
-- of DEC-109 / DEC-111. Audit and design: docs/ONLINE_RETURNS_AUDIT_2026-12-31.md.
--
--   Online Gate User      records the return AND the quality of every piece (Good, Damaged, Other
--                         Brand, Wrong/Different Product)
--   E-Commerce Executive  carton slips of a date (one quality of one product per carton), then
--                         HANDOVER GOODS: Good -> Packaging, everything else -> Intermediate Store RI
--   Packaging             received = packaged + Packaging Not Available; packaged goods -> Main Store
--   Main Store            counts in; a shortage is a discrepancy that must be resolved
--   Intermediate Store RI ledger per return, product and quality; eligible damaged pieces -> vendor
--   Accounts              Credit Note qty compared with Main Store qty, posted by head at value 0
--
-- * A date is closed for gate entries when its slips exist. Printing never moves goods.
-- * Stock enters RMS when Packaging / RI count the goods in. Only pieces of OUR product are stock;
--   Other Brand and Wrong/Different pieces are counted in the ledger only.
-- * Damaged pieces are a NON_GOOD lot, so G-04 keeps them out of the Main Store.
-- * An adjustment is a posting for the accounts books and moves no stock: a Credit Note never moved
--   RMS stock (as in DEC-109).
-- * The DEC-109 tables stay as history; nothing can be written to them any more.
-- No guard G-01...G-23 changes.
-- =============================================================================================

-- 1. Configuration -----------------------------------------------------------------------------
insert into public.number_series (code, name, prefix, pattern, reset_policy, fy_start_month, fy_format) values
  ('ECOM_BATCH', 'Online Returns: Goods of a Date', 'OGD', '{PREFIX}/{FY}/{SEQ:4}', 'YEARLY_FY', 4, 'LONG'),
  ('ECOM_CARTON_SLIP', 'Online Returns: Carton Slip', 'CTN', '{PREFIX}/{FY}/{SEQ:5}', 'YEARLY_FY', 4, 'LONG'),
  ('ECOM_GOODS_HANDOVER', 'Online Returns: Goods Handover', 'OGH', '{PREFIX}/{FY}/{SEQ:4}', 'YEARLY_FY', 4, 'LONG'),
  ('ECOM_STORE_TRANSFER', 'Online Returns: Packaging to Main Store', 'OGS', '{PREFIX}/{FY}/{SEQ:4}', 'YEARLY_FY', 4, 'LONG'),
  ('ECOM_VENDOR_DISPATCH', 'Online Returns: Sent to Vendor', 'OGV', '{PREFIX}/{FY}/{SEQ:4}', 'YEARLY_FY', 4, 'LONG'),
  ('ECOM_ADJUSTMENT', 'Online Returns: Inventory Adjustment', 'OGA', '{PREFIX}/{FY}/{SEQ:4}', 'YEARLY_FY', 4, 'LONG')
on conflict (code) do nothing;

insert into public.option_sets (code, name, description, control_type, source_kind, master_ref_type, source_ref, is_system) values
  ('ECOM_ITEM_QUALITY', 'Item Quality', 'Online Returns - quality of the received pieces, recorded by the Online Gate User.', 'radio', 'STATIC', null, 'DEC-121', true),
  ('ECOM_ADJUSTMENT_HEAD', 'Online Returns Adjustment Head', 'Online Returns - why the Main Store quantity differs from the Credit Note quantity.', 'dropdown', 'STATIC', null, 'DEC-121', true)
on conflict (code) do nothing;
insert into public.option_items (option_set_id, code, label, allowed_status, rule_text, next_action_text,
                                 remarks, system_behavior, required_fields, sort_order, source_ref)
select os.id, v.code, v.label, 'YES', v.rule_text, null, null, null, '[]'::jsonb, v.sort_order, 'DEC-121'
  from (values
    ('ECOM_ITEM_QUALITY', 'GOOD', 'Good', 'Goes to Packaging, then to the Main Store', 10),
    ('ECOM_ITEM_QUALITY', 'DAMAGED', 'Damaged', 'Goes to Intermediate Store RI; eligible products are sent to the vendor', 20),
    ('ECOM_ITEM_QUALITY', 'OTHER_BRAND', 'Other Brand', 'Goes to Intermediate Store RI', 30),
    ('ECOM_ITEM_QUALITY', 'WRONG_PRODUCT', 'Wrong/Different Product', 'Goes to Intermediate Store RI', 40),
    ('ECOM_ADJUSTMENT_HEAD', 'RECEIVED_DAMAGED', 'Received Damaged', 'Credited, received damaged: removed', 10),
    ('ECOM_ADJUSTMENT_HEAD', 'RECEIVED_OTHER_BRAND', 'Received Other Brand', 'Credited, another brand came back: removed', 20),
    ('ECOM_ADJUSTMENT_HEAD', 'RECEIVED_WRONG_PRODUCT', 'Received Wrong Product', 'Credited, a different product came back: removed', 30),
    ('ECOM_ADJUSTMENT_HEAD', 'SHORT_RECEIVED', 'Short Received', 'Credited, but not received in the Main Store: removed', 40),
    ('ECOM_ADJUSTMENT_HEAD', 'EXCESS_RECEIVED', 'Received Without Credit Note', 'In the Main Store without a Credit Note: added at value 0', 50),
    ('ECOM_ADJUSTMENT_HEAD', 'VENDOR_REPAIRED', 'Repaired by Vendor', 'Came back from the vendor in working order after the posting: added at value 0', 60)
  ) v(set_code, code, label, rule_text, sort_order)
  join public.option_sets os on os.code = v.set_code
on conflict (option_set_id, code) do nothing;

insert into public.option_sets (code, name, description, control_type, source_kind, master_ref_type, source_ref, is_system) values
  ('ECOM_GOODS_STAGE', 'Online Returns Goods Stage', 'Online Returns - where the goods of a date stand (the codes are the lifecycle).', 'dropdown', 'STATIC', null, 'DEC-121', true)
on conflict (code) do nothing;
insert into public.option_items (option_set_id, code, label, allowed_status, rule_text, next_action_text,
                                 remarks, system_behavior, required_fields, sort_order, source_ref)
select os.id, v.code, v.label, 'YES', v.rule_text, null, null, null, '[]'::jsonb, v.sort_order, 'DEC-121'
  from (values
    ('OLD_FLOW', 'In the earlier Technician flow', 'Waiting for the change to the new workflow', 5),
    ('QUALITY', 'Quality to be recorded', 'Online Gate User records the quality of every piece', 10),
    ('SLIPS', 'Carton slips to be made', 'E-Commerce Executive', 20),
    ('HANDOVER', 'Goods to be handed over', 'E-Commerce Executive', 30),
    ('IN_PROGRESS', 'With Packaging, Main Store or RI', 'Packaging, Main Store, Intermediate Store RI', 40),
    ('CREDIT_NOTES', 'Credit Notes to be finished', 'E-Commerce Executive and Accounts', 50),
    ('ACCOUNTS', 'Adjustment to be posted', 'Accounts (E-Commerce)', 60),
    ('DONE', 'Completed', 'Reconciled by Accounts', 70)
  ) v(code, label, rule_text, sort_order)
  join public.option_sets os on os.code = 'ECOM_GOODS_STAGE'
on conflict (option_set_id, code) do nothing;

insert into public.inventory_locations (code, name, location_class) values
  ('ECOM_PACKAGING_PENDING', 'Online Returns: Packaging Not Available', 'PENDING_HOLD'),
  ('ECOM_RI_GOODS', 'Online Returns: Damaged goods at RI', 'REJECTED_HOLD')
on conflict (code) do nothing;
insert into public.system_settings (key, value, category, description, source_ref) values
  ('ecommerce_packaging_location_code', '"DEPT_REPACKAGING"'::jsonb, 'ecommerce', 'Inventory location of Good online returns while Packaging works on them.', 'DEC-121'),
  ('ecommerce_pna_location_code', '"ECOM_PACKAGING_PENDING"'::jsonb, 'ecommerce', 'Inventory location of Good online returns waiting for packaging material.', 'DEC-121'),
  ('ecommerce_ri_goods_location_code', '"ECOM_RI_GOODS"'::jsonb, 'ecommerce', 'Inventory location of damaged online returns at Intermediate Store RI (not saleable).', 'DEC-121')
on conflict (key) do nothing;

insert into public.permissions (module_code, action, description) values
  ('ecommerce_quality', 'edit', 'Online returns: record the quality of the received pieces (Online Gate User, DEC-121)'),
  ('ecommerce_packaging', 'create', 'Online returns: receive Good pieces, record packaging, hand over to the Main Store (Packaging, DEC-121)'),
  ('ecommerce_reconciliation', 'view', 'Online returns: date-wise Accounts reconciliation and export (DEC-121)'),
  ('ecommerce_adjustments', 'approve', 'Online returns: reverse a posted inventory adjustment (DEC-121)'),
  ('ecommerce_vendor_rules', 'edit', 'Online returns: which products may be sent to a vendor (DEC-121)')
on conflict (module_code, action) do nothing;

-- 2. Tables ------------------------------------------------------------------------------------
create table public.ecom_item_qualities (
  id           uuid primary key default gen_random_uuid(),
  return_id    uuid not null references public.ecommerce_returns (id) on delete restrict,
  item_id      uuid not null,
  quality_code text not null check (quality_code in ('GOOD', 'DAMAGED', 'OTHER_BRAND', 'WRONG_PRODUCT')),
  qty          integer not null check (qty > 0),
  found_desc   text check (found_desc is null or (btrim(found_desc) <> '' and length(found_desc) <= 300)),
  recorded_at  timestamptz not null default now(),
  recorded_by  uuid default rms_private.current_actor() references public.profiles (id) on delete restrict,
  unique (item_id, quality_code),
  foreign key (item_id, return_id) references public.ecommerce_return_items (id, return_id) on delete cascade
);
create index ecom_item_qualities_return_idx on public.ecom_item_qualities (return_id);
comment on table public.ecom_item_qualities is
  'DEC-121: quality per quantity of a returned product. All pieces of an item are classified, or none yet.';

create table public.ecom_quality_changes (
  id          uuid primary key default gen_random_uuid(),
  return_id   uuid not null references public.ecommerce_returns (id) on delete restrict,
  item_id     uuid not null,
  source      text not null check (source in ('GATE', 'REVIEW', 'CORRECTION', 'TECHNICIAN_MIGRATED')),
  before      jsonb not null,
  after       jsonb not null,
  reason      text check (reason is null or length(btrim(reason)) >= 3),
  created_at  timestamptz not null default now(),
  created_by  uuid default rms_private.current_actor() references public.profiles (id) on delete restrict,
  constraint ecom_quality_changes_reason check (source in ('GATE', 'REVIEW') or reason is not null)
);
create index ecom_quality_changes_item_idx on public.ecom_quality_changes (item_id);

create table public.ecom_batches (
  id          uuid primary key default gen_random_uuid(),
  batch_no    text not null unique check (btrim(batch_no) <> ''),
  entry_date  date not null,
  status      text not null default 'OPEN' check (status in ('OPEN', 'VOIDED')),
  created_at  timestamptz not null default now(),
  created_by  uuid not null default rms_private.current_actor() references public.profiles (id) on delete restrict,
  voided_at   timestamptz,
  voided_by   uuid references public.profiles (id) on delete restrict,
  void_reason text,
  updated_at  timestamptz not null default now(),
  constraint ecom_batches_void check ((status = 'VOIDED') = (voided_at is not null)
    and (status <> 'VOIDED' or (voided_by is not null and length(btrim(coalesce(void_reason, ''))) >= 3)))
);
create unique index ecom_batches_one_per_date on public.ecom_batches (entry_date) where status <> 'VOIDED';
comment on table public.ecom_batches is 'DEC-121: the goods of one gate date, from the carton slips on.';

create table public.ecom_goods_handovers (
  id          uuid primary key default gen_random_uuid(),
  handover_no text not null unique,
  batch_id    uuid not null references public.ecom_batches (id) on delete restrict,
  created_at  timestamptz not null default now(),
  created_by  uuid not null default rms_private.current_actor() references public.profiles (id) on delete restrict
);
create index ecom_goods_handovers_batch_idx on public.ecom_goods_handovers (batch_id);

create table public.ecom_carton_slips (
  id           uuid primary key default gen_random_uuid(),
  slip_no      text not null unique,
  batch_id     uuid not null references public.ecom_batches (id) on delete restrict,
  product_id   uuid references public.products (id) on delete restrict,   -- null = not in our catalogue
  product_code text,
  product_name text not null check (btrim(product_name) <> ''),
  quality_code text not null check (quality_code in ('GOOD', 'DAMAGED', 'OTHER_BRAND', 'WRONG_PRODUCT')),
  qty          integer not null check (qty > 0),
  carton_no    integer not null check (carton_no > 0),
  carton_count integer not null check (carton_count >= carton_no),
  status       text not null default 'OPEN' check (status in ('OPEN', 'HANDED_OVER', 'VOIDED')),
  handover_id  uuid references public.ecom_goods_handovers (id) on delete restrict,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  constraint ecom_carton_slips_handover check ((status = 'HANDED_OVER') = (handover_id is not null)),
  constraint ecom_carton_slips_ours check (product_id is not null or quality_code in ('OTHER_BRAND', 'WRONG_PRODUCT'))
);
create index ecom_carton_slips_batch_idx on public.ecom_carton_slips (batch_id);
create index ecom_carton_slips_product_idx on public.ecom_carton_slips (product_id);
create index ecom_carton_slips_handover_idx on public.ecom_carton_slips (handover_id);

create table public.ecom_carton_slip_items (
  slip_id    uuid not null references public.ecom_carton_slips (id) on delete restrict,
  item_id    uuid not null,
  return_id  uuid not null,
  qty        integer not null check (qty > 0),
  primary key (slip_id, item_id),
  foreign key (item_id, return_id) references public.ecommerce_return_items (id, return_id) on delete restrict
);
create index ecom_carton_slip_items_item_idx on public.ecom_carton_slip_items (item_id);

create table public.ecom_slip_prints (
  id         uuid primary key default gen_random_uuid(),
  slip_id    uuid not null references public.ecom_carton_slips (id) on delete restrict,
  copy_no    integer not null check (copy_no > 0),
  created_at timestamptz not null default now(),
  created_by uuid not null default rms_private.current_actor() references public.profiles (id) on delete restrict,
  unique (slip_id, copy_no)
);
comment on table public.ecom_slip_prints is 'DEC-121: every print of a carton slip. Printing never changes a status.';

create table public.ecom_ri_entries (
  id              uuid primary key default gen_random_uuid(),
  batch_id        uuid not null references public.ecom_batches (id) on delete restrict,
  handover_id     uuid references public.ecom_goods_handovers (id) on delete restrict,  -- null = from a correction
  return_id       uuid not null,
  item_id         uuid not null,
  quality_code    text not null check (quality_code in ('DAMAGED', 'OTHER_BRAND', 'WRONG_PRODUCT')),
  product_id      uuid references public.products (id) on delete restrict,
  product_code    text,
  product_name    text not null,
  found_desc      text,
  handed_qty      integer not null check (handed_qty > 0),
  received_qty    integer check (received_qty between 0 and handed_qty),
  receive_note    text check (receive_note is null or (btrim(receive_note) <> '' and length(receive_note) <= 300)),
  received_at     timestamptz,
  received_by     uuid references public.profiles (id) on delete restrict,
  vendor_eligible boolean not null,
  lot_id          uuid references public.stock_lots (id) on delete restrict,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  foreign key (item_id, return_id) references public.ecommerce_return_items (id, return_id) on delete restrict,
  constraint ecom_ri_entries_received check ((received_qty is null) = (received_at is null) and (received_at is null) = (received_by is null)),
  constraint ecom_ri_entries_short check (received_qty is null or received_qty = handed_qty or receive_note is not null),
  constraint ecom_ri_entries_vendor check (not vendor_eligible or (quality_code = 'DAMAGED' and product_id is not null)),
  constraint ecom_ri_entries_lot check (lot_id is null or (quality_code = 'DAMAGED' and product_id is not null))
);
create unique index ecom_ri_entries_once on public.ecom_ri_entries (handover_id, item_id, quality_code) where handover_id is not null;
create index ecom_ri_entries_batch_idx on public.ecom_ri_entries (batch_id);
create index ecom_ri_entries_item_idx on public.ecom_ri_entries (item_id);
create index ecom_ri_entries_product_idx on public.ecom_ri_entries (product_id);
create index ecom_ri_entries_lot_idx on public.ecom_ri_entries (lot_id);
comment on table public.ecom_ri_entries is
  'DEC-121: online returns under the supervision of Intermediate Store RI, one row per return, product and quality.';

create table public.ecom_vendor_dispatches (
  id          uuid primary key default gen_random_uuid(),
  dispatch_no text not null unique,
  vendor_name text not null check (length(btrim(vendor_name)) between 2 and 200),
  challan_no  text not null check (length(btrim(challan_no)) between 1 and 100),
  sent_on     date not null,
  remarks     text check (remarks is null or length(remarks) <= 500),
  created_at  timestamptz not null default now(),
  created_by  uuid not null default rms_private.current_actor() references public.profiles (id) on delete restrict
);
create table public.ecom_vendor_receipts (
  id          uuid primary key default gen_random_uuid(),
  dispatch_id uuid not null references public.ecom_vendor_dispatches (id) on delete restrict,
  received_on date not null,
  reference   text check (reference is null or length(reference) <= 100),
  remarks     text check (remarks is null or length(remarks) <= 500),
  created_at  timestamptz not null default now(),
  created_by  uuid not null default rms_private.current_actor() references public.profiles (id) on delete restrict
);
create index ecom_vendor_receipts_dispatch_idx on public.ecom_vendor_receipts (dispatch_id);

create table public.ecom_ri_ledger (
  id          uuid primary key default gen_random_uuid(),
  seq         bigint generated always as identity,
  entry_id    uuid not null references public.ecom_ri_entries (id) on delete restrict,
  kind        text not null check (kind in ('RECEIVED', 'CORRECTED_IN', 'CORRECTED_OUT', 'VENDOR_SENT', 'VENDOR_RECEIVED', 'VENDOR_OK', 'VENDOR_FAULTY')),
  qty         integer not null check (qty > 0),
  dispatch_id uuid references public.ecom_vendor_dispatches (id) on delete restrict,
  receipt_id  uuid references public.ecom_vendor_receipts (id) on delete restrict,
  remarks     text check (remarks is null or length(remarks) <= 500),
  created_at  timestamptz not null default now(),
  created_by  uuid not null default rms_private.current_actor() references public.profiles (id) on delete restrict,
  constraint ecom_ri_ledger_vendor check ((kind in ('VENDOR_SENT', 'VENDOR_RECEIVED')) = (dispatch_id is not null)
    and (kind = 'VENDOR_RECEIVED') = (receipt_id is not null))
);
create index ecom_ri_ledger_entry_idx on public.ecom_ri_ledger (entry_id);
create index ecom_ri_ledger_dispatch_idx on public.ecom_ri_ledger (dispatch_id);
create index ecom_ri_ledger_receipt_idx on public.ecom_ri_ledger (receipt_id);

create table public.ecom_packaging_lines (
  id            uuid primary key default gen_random_uuid(),
  batch_id      uuid not null references public.ecom_batches (id) on delete restrict,
  source        text not null check (source in ('GATE', 'VENDOR', 'CORRECTION')),
  handover_id   uuid references public.ecom_goods_handovers (id) on delete restrict,
  ri_entry_id   uuid references public.ecom_ri_entries (id) on delete restrict,
  product_id    uuid not null references public.products (id) on delete restrict,
  product_code  text not null,
  product_name  text not null,
  handed_qty    integer not null check (handed_qty > 0),
  received_qty  integer check (received_qty between 0 and handed_qty),
  receive_note  text check (receive_note is null or (btrim(receive_note) <> '' and length(receive_note) <= 300)),
  received_at   timestamptz,
  received_by   uuid references public.profiles (id) on delete restrict,
  corrected_out integer not null default 0 check (corrected_out >= 0),
  packaged_qty  integer check (packaged_qty >= 0),
  pna_qty       integer check (pna_qty >= 0),       -- Packaging Not Available
  sent_qty      integer not null default 0,         -- on the way to, or in, the Main Store
  stored_qty    integer not null default 0 check (stored_qty >= 0),
  missing_qty   integer not null default 0 check (missing_qty >= 0),
  lot_id        uuid references public.stock_lots (id) on delete restrict,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint ecom_packaging_lines_source check ((source = 'GATE') = (handover_id is not null) and (source <> 'GATE') = (ri_entry_id is not null)),
  constraint ecom_packaging_lines_received check ((received_qty is null) = (received_at is null) and (received_at is null) = (received_by is null)),
  constraint ecom_packaging_lines_short check (received_qty is null or received_qty = handed_qty or receive_note is not null),
  -- packaged + Packaging Not Available = received for packaging
  constraint ecom_packaging_lines_split check ((packaged_qty is null) = (pna_qty is null)
    and (packaged_qty is null or (received_qty is not null and packaged_qty + pna_qty = received_qty - corrected_out))),
  constraint ecom_packaging_lines_corrected check (corrected_out = 0 or (received_qty is not null and corrected_out <= received_qty)),
  constraint ecom_packaging_lines_sent check (sent_qty between 0 and coalesce(packaged_qty, 0) and stored_qty + missing_qty <= sent_qty)
);
create unique index ecom_packaging_lines_once on public.ecom_packaging_lines (handover_id, product_id) where handover_id is not null;
create index ecom_packaging_lines_batch_idx on public.ecom_packaging_lines (batch_id);
create index ecom_packaging_lines_product_idx on public.ecom_packaging_lines (product_id);
create index ecom_packaging_lines_entry_idx on public.ecom_packaging_lines (ri_entry_id);
create index ecom_packaging_lines_lot_idx on public.ecom_packaging_lines (lot_id);

create table public.ecom_packaging_records (
  id         uuid primary key default gen_random_uuid(),
  line_id    uuid not null references public.ecom_packaging_lines (id) on delete restrict,
  kind       text not null check (kind in ('RECEIVED', 'OUTCOME', 'PNA_PACKED', 'CORRECTED_OUT')),
  packaged   integer not null default 0 check (packaged >= 0),
  pna        integer not null default 0,
  qty        integer not null check (qty >= 0),
  remarks    text check (remarks is null or length(remarks) <= 500),
  created_at timestamptz not null default now(),
  created_by uuid not null default rms_private.current_actor() references public.profiles (id) on delete restrict
);
create index ecom_packaging_records_line_idx on public.ecom_packaging_records (line_id);

create table public.ecom_store_transfers (
  id          uuid primary key default gen_random_uuid(),
  transfer_no text not null unique,
  batch_id    uuid not null references public.ecom_batches (id) on delete restrict,
  created_at  timestamptz not null default now(),
  created_by  uuid not null default rms_private.current_actor() references public.profiles (id) on delete restrict,
  received_at timestamptz,
  received_by uuid references public.profiles (id) on delete restrict,
  updated_at  timestamptz not null default now(),
  constraint ecom_store_transfers_received check ((received_at is null) = (received_by is null))
);
create index ecom_store_transfers_batch_idx on public.ecom_store_transfers (batch_id);
create table public.ecom_store_transfer_lines (
  id           uuid primary key default gen_random_uuid(),
  transfer_id  uuid not null references public.ecom_store_transfers (id) on delete restrict,
  line_id      uuid not null references public.ecom_packaging_lines (id) on delete restrict,
  qty          integer not null check (qty > 0),
  received_qty integer check (received_qty between 0 and qty),
  note         text check (note is null or (btrim(note) <> '' and length(note) <= 300)),
  resolution   text check (resolution in ('RETURNED', 'MISSING')),   -- of the pieces that were short
  resolve_note text,
  resolved_at  timestamptz,
  resolved_by  uuid references public.profiles (id) on delete restrict,
  updated_at   timestamptz not null default now(),
  unique (transfer_id, line_id),
  constraint ecom_store_transfer_lines_short check (received_qty is null or received_qty = qty or note is not null),
  constraint ecom_store_transfer_lines_resolution check (
    (resolution is null) = (resolved_at is null) and (resolved_at is null) = (resolved_by is null)
    and (resolution is null or (received_qty < qty and length(btrim(coalesce(resolve_note, ''))) >= 3)))
);
create index ecom_store_transfer_lines_line_idx on public.ecom_store_transfer_lines (line_id);

create table public.ecom_vendor_rules (
  id             uuid primary key default gen_random_uuid(),
  subcategory_id uuid unique references public.product_subcategories (id) on delete restrict,
  product_id     uuid unique references public.products (id) on delete restrict,
  eligible       boolean not null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint ecom_vendor_rules_target check (num_nonnulls(subcategory_id, product_id) = 1)
);
comment on table public.ecom_vendor_rules is
  'DEC-121: the ONE place that says which products may be sent to a vendor. A product rule beats its sub-category; no rule = not eligible.';

create table public.ecom_adjustments (
  id            uuid primary key default gen_random_uuid(),
  adjustment_no text not null unique,
  batch_id      uuid not null references public.ecom_batches (id) on delete restrict,
  kind          text not null check (kind in ('POST', 'REVERSAL')),
  reverses_id   uuid unique references public.ecom_adjustments (id) on delete restrict,
  note          text check (note is null or length(note) <= 300),
  created_at    timestamptz not null default now(),
  created_by    uuid not null default rms_private.current_actor() references public.profiles (id) on delete restrict,
  constraint ecom_adjustments_kind check ((kind = 'REVERSAL') = (reverses_id is not null)
    and (kind <> 'REVERSAL' or length(btrim(coalesce(note, ''))) >= 3))
);
create index ecom_adjustments_batch_idx on public.ecom_adjustments (batch_id);
create table public.ecom_adjustment_lines (
  id            uuid primary key default gen_random_uuid(),
  adjustment_id uuid not null references public.ecom_adjustments (id) on delete restrict,
  product_id    uuid references public.products (id) on delete restrict,
  other_key     text,
  product_code  text,
  product_name  text not null,
  cn_qty        integer not null check (cn_qty >= 0),       -- as compared
  store_qty     integer not null check (store_qty >= 0),
  head_code     text check (head_code in ('RECEIVED_DAMAGED', 'RECEIVED_OTHER_BRAND', 'RECEIVED_WRONG_PRODUCT',
                                          'SHORT_RECEIVED', 'EXCESS_RECEIVED', 'VENDOR_REPAIRED')),
  qty           integer not null,                            -- < 0 out of, > 0 into the inventory
  value         numeric(14, 2) not null default 0 check (value = 0),
  constraint ecom_adjustment_lines_head check ((qty = 0) = (head_code is null)),
  constraint ecom_adjustment_lines_key check (num_nonnulls(product_id, other_key) = 1)
);
create index ecom_adjustment_lines_adjustment_idx on public.ecom_adjustment_lines (adjustment_id);
create index ecom_adjustment_lines_product_idx on public.ecom_adjustment_lines (product_id);
comment on table public.ecom_adjustment_lines is
  'DEC-121: Main Store qty minus Credit Note qty per product, by head. For the accounts books; moves no RMS stock.';

alter table public.ecommerce_returns add column batch_id uuid references public.ecom_batches (id) on delete restrict;
create index ecommerce_returns_batch_idx on public.ecommerce_returns (batch_id);
alter table public.ecommerce_returns drop constraint ecommerce_returns_closed_route;
alter table public.ecommerce_returns add constraint ecommerce_returns_closed_route check (
  status <> 'CLOSED' or unboxed_at is not null or handover_id is not null or batch_id is not null
  or (qc_routing_code = 'TICKET_RAISE' and resolved_at is null));
alter table public.stock_lots add column ecom_batch_id uuid references public.ecom_batches (id) on delete restrict;
create index stock_lots_ecom_batch_idx on public.stock_lots (ecom_batch_id) where ecom_batch_id is not null;
alter table public.stock_lots add constraint stock_lots_ecom_batch_only check (
  ecom_batch_id is null or (gs_id is null and gs_item_id is null and ecommerce_return_id is null and ecommerce_handover_id is null));
alter table public.ecommerce_handovers
  add column superseded_at timestamptz, add column superseded_reason text,
  add constraint ecommerce_handovers_superseded check ((superseded_at is null) = (superseded_reason is null));

-- 3. Read helpers ------------------------------------------------------------------------------
create function rms_private.ecom_flow_may(p_user uuid, p_step text) returns boolean
language sql stable set search_path = '' as $$
  select coalesce(case p_step
    when 'GATE'      then rms_private.user_holds_permission(p_user, 'ecommerce_returns', 'create')
    when 'QUALITY'   then rms_private.user_holds_permission(p_user, 'ecommerce_quality', 'edit')
    when 'EXECUTIVE' then rms_private.user_holds_permission(p_user, 'ecommerce_handover', 'create')
    when 'PACKAGING' then rms_private.user_holds_permission(p_user, 'ecommerce_packaging', 'create')
    when 'RI'        then rms_private.user_holds_permission(p_user, 'ecommerce_ri', 'create')
                          and rms_private.user_acts_for_store(p_user, rms_private.ecom_ri_store())
    when 'STORE'     then rms_private.user_holds_permission(p_user, 'ecommerce_goods_store', 'create')
    when 'ACCOUNTS'  then rms_private.user_holds_permission(p_user, 'ecommerce_accounts', 'edit')
    when 'CORRECT'   then rms_private.user_holds_permission(p_user, 'ecommerce_entry_correct', 'edit')
    when 'REVERSE'   then rms_private.user_holds_permission(p_user, 'ecommerce_adjustments', 'approve')
    when 'VENDOR_RULES' then rms_private.user_holds_permission(p_user, 'ecommerce_vendor_rules', 'edit')
  end, false)
$$;

create function rms_private.ecom_vendor_eligible(p_product uuid) returns boolean
language sql stable set search_path = '' as $$
  select coalesce((select v.eligible from public.ecom_vendor_rules v where v.product_id = p_product),
                  (select v.eligible from public.ecom_vendor_rules v join public.products p on p.subcategory_id = v.subcategory_id
                    where p.id = p_product), false)
$$;

-- No gate entry can join (or leave) this date any more.
create function rms_private.ecom_date_closed(p_date date) returns boolean
language sql stable set search_path = '' as $$
  select exists (select 1 from public.ecom_batches b where b.entry_date = p_date and b.status <> 'VOIDED')
      or exists (select 1 from public.ecommerce_handovers h where h.entry_date = p_date and h.superseded_at is null)
$$;
create function rms_private.ecom_return_locked(p_return uuid) returns boolean
language sql stable set search_path = '' as $$
  select exists (select 1 from public.ecommerce_returns r
                   left join public.ecommerce_handovers h on h.id = r.handover_id and h.superseded_at is null
                  where r.id = p_return and (r.batch_id is not null or h.id is not null))
$$;

create function rms_private.ecom_ri_balances(p_entry uuid)
returns table (available integer, at_vendor integer, to_check integer, vendor_sent integer, vendor_back integer, vendor_pending integer)
language sql stable set search_path = '' as $$
  with s as (
    select coalesce(sum(l.qty) filter (where l.kind in ('RECEIVED', 'CORRECTED_IN')), 0)::integer as came,
           coalesce(sum(l.qty) filter (where l.kind = 'CORRECTED_OUT'), 0)::integer as gone,
           coalesce(sum(l.qty) filter (where l.kind = 'VENDOR_SENT'), 0)::integer as sent,
           coalesce(sum(l.qty) filter (where l.kind = 'VENDOR_RECEIVED'), 0)::integer as back,
           coalesce(sum(l.qty) filter (where l.kind = 'VENDOR_OK'), 0)::integer as ok,
           coalesce(sum(l.qty) filter (where l.kind = 'VENDOR_FAULTY'), 0)::integer as faulty
      from public.ecom_ri_ledger l where l.entry_id = p_entry)
  select came - gone - sent + faulty, sent - back, back - ok - faulty, sent, back,
         -- never sent yet; a piece the vendor returned faulty stays with RI
         case when (select e.vendor_eligible from public.ecom_ri_entries e where e.id = p_entry)
              then greatest(least(came - gone - sent, came - gone - sent + faulty), 0) else 0 end
    from s
$$;

-- Everything Accounts compares, per date and product. Different products are named by their text.
create function rms_private.ecom_date_products(p_from date, p_to date)
returns table (entry_date date, batch_id uuid, product_id uuid, other_key text, product_code text, product_name text,
               received integer, good integer, damaged integer, other_brand integer, wrong_product integer, unclassified integer,
               cn integer, store integer, adjusted integer, cn_damaged integer, cn_other integer, cn_wrong integer)
language sql stable set search_path = '' as $$
  with items as (
    select r.entry_date, r.batch_id, i.product_id,
           case when i.product_id is null then lower(btrim(i.different_product_desc)) end as other_key,
           i.product_code_snapshot as code, coalesce(i.product_name_snapshot, i.different_product_desc) as name, i.qty,
           q.good, q.damaged, q.other_brand, q.wrong,
           case when c.id is not null and rms_private.ecom_item_needs_cn(i.resolution_code, i.return_id) then i.resolution_qty else 0 end as cn
      from public.ecommerce_returns r
      join public.ecommerce_return_items i on i.return_id = r.id
      left join public.ecommerce_refund_credit_notes c on c.return_id = r.id
      cross join lateral (
        select coalesce(sum(x.qty) filter (where x.quality_code = 'GOOD'), 0)::integer as good,
               coalesce(sum(x.qty) filter (where x.quality_code = 'DAMAGED'), 0)::integer as damaged,
               coalesce(sum(x.qty) filter (where x.quality_code = 'OTHER_BRAND'), 0)::integer as other_brand,
               coalesce(sum(x.qty) filter (where x.quality_code = 'WRONG_PRODUCT'), 0)::integer as wrong
          from public.ecom_item_qualities x where x.item_id = i.id) q
     where r.entry_date between p_from and p_to and r.unboxed_at is null and r.status not in ('DRAFT', 'VOIDED')),
  goods as (
    select i.entry_date, (array_agg(i.batch_id) filter (where i.batch_id is not null))[1] as batch_id, i.product_id, i.other_key,
           max(i.code) as code, max(i.name) as name, sum(i.qty)::integer as received, sum(i.good)::integer as good,
           sum(i.damaged)::integer as damaged, sum(i.other_brand)::integer as other_brand, sum(i.wrong)::integer as wrong,
           sum(i.cn)::integer as cn,
           sum(least(i.cn, i.damaged))::integer as cn_damaged,
           sum(least(greatest(i.cn - i.damaged, 0), i.other_brand))::integer as cn_other,
           sum(least(greatest(i.cn - i.damaged - i.other_brand, 0), i.wrong))::integer as cn_wrong
      from items i group by i.entry_date, i.product_id, i.other_key)
  select g.entry_date, g.batch_id, g.product_id, g.other_key, g.code, g.name, g.received, g.good, g.damaged, g.other_brand, g.wrong,
         g.received - g.good - g.damaged - g.other_brand - g.wrong, g.cn,
         coalesce((select sum(p.stored_qty) from public.ecom_packaging_lines p
                    where p.batch_id = g.batch_id and p.product_id = g.product_id), 0)::integer,
         coalesce((select sum(l.qty) from public.ecom_adjustment_lines l join public.ecom_adjustments a on a.id = l.adjustment_id
                    where a.batch_id = g.batch_id and l.product_id is not distinct from g.product_id
                      and l.other_key is not distinct from g.other_key), 0)::integer,
         g.cn_damaged, g.cn_other, g.cn_wrong
    from goods g
$$;

-- What still keeps Accounts from posting a date. Pieces at a vendor do not wait (user, 2026-12-31).
create function rms_private.ecom_batch_waiting(p_batch uuid)
returns table (slips integer, pack_receive integer, pack_outcome integer, packaging_not_available integer, to_store integer,
               in_transit integer, discrepancy integer, ri_receive integer, unanswered integer, cn_open integer)
language sql stable set search_path = '' as $$
  select (select count(*) from public.ecom_carton_slips s where s.batch_id = p_batch and s.status = 'OPEN')::integer,
         coalesce(sum(l.handed_qty) filter (where l.received_qty is null), 0)::integer,
         coalesce(sum(l.received_qty - l.corrected_out) filter (where l.received_qty is not null and l.packaged_qty is null), 0)::integer,
         coalesce(sum(l.pna_qty), 0)::integer,
         coalesce(sum(l.packaged_qty - l.sent_qty), 0)::integer,
         (select coalesce(sum(t.qty), 0) from public.ecom_store_transfer_lines t join public.ecom_packaging_lines p on p.id = t.line_id
           where p.batch_id = p_batch and p.source <> 'VENDOR' and t.received_qty is null)::integer,
         (select coalesce(sum(t.qty - t.received_qty), 0) from public.ecom_store_transfer_lines t join public.ecom_packaging_lines p on p.id = t.line_id
           where p.batch_id = p_batch and p.source <> 'VENDOR' and t.received_qty < t.qty and t.resolution is null)::integer,
         (select coalesce(sum(e.handed_qty), 0) from public.ecom_ri_entries e where e.batch_id = p_batch and e.received_qty is null)::integer,
         (select o.unanswered from public.ecom_batches b cross join lateral rms_private.ecom_date_open(b.entry_date) o where b.id = p_batch),
         (select o.cn_open from public.ecom_batches b cross join lateral rms_private.ecom_date_open(b.entry_date) o where b.id = p_batch)
    from public.ecom_packaging_lines l where l.batch_id = p_batch and l.source <> 'VENDOR'
$$;

-- The open difference (Main Store - Credit Note - already posted) of a date, split over the heads.
create function rms_private.ecom_adjustment_proposal(p_batch uuid)
returns table (product_id uuid, other_key text, product_code text, product_name text, cn integer, store integer, head_code text, qty integer)
language sql stable set search_path = '' as $$
  with p as (
    select d.*, d.store - d.cn - d.adjusted as open_qty,
           (select coalesce(sum(x.stored_qty), 0) from public.ecom_packaging_lines x
             where x.batch_id = p_batch and x.product_id = d.product_id and x.source = 'VENDOR')::integer as vendor_stored,
           (select coalesce(jsonb_object_agg(y.head_code, y.qty), '{}') from (
              select l.head_code, sum(l.qty) as qty from public.ecom_adjustment_lines l join public.ecom_adjustments a on a.id = l.adjustment_id
               where a.batch_id = p_batch and l.head_code is not null and l.product_id is not distinct from d.product_id
                 and l.other_key is not distinct from d.other_key group by l.head_code) y) as posted
      from public.ecom_batches b
      cross join lateral rms_private.ecom_date_products(b.entry_date, b.entry_date) d
     where b.id = p_batch),
  s1 as (select p.*, greatest(-p.open_qty, 0) as short,
                least(greatest(-p.open_qty, 0), greatest(p.cn_damaged + coalesce((p.posted ->> 'RECEIVED_DAMAGED')::integer, 0), 0)) as h_damaged from p),
  s2 as (select s1.*, least(s1.short - s1.h_damaged, greatest(s1.cn_other + coalesce((s1.posted ->> 'RECEIVED_OTHER_BRAND')::integer, 0), 0)) as h_other from s1),
  s3 as (select s2.*, least(s2.short - s2.h_damaged - s2.h_other, greatest(s2.cn_wrong + coalesce((s2.posted ->> 'RECEIVED_WRONG_PRODUCT')::integer, 0), 0)) as h_wrong,
                case when coalesce((s2.posted ->> 'RECEIVED_DAMAGED')::integer, 0) < 0
                     then least(greatest(s2.open_qty, 0), greatest(s2.vendor_stored - coalesce((s2.posted ->> 'VENDOR_REPAIRED')::integer, 0), 0)) else 0 end as h_vendor from s2)
  select s3.product_id, s3.other_key, s3.product_code, s3.product_name, s3.cn, s3.store, h.code, h.qty
    from s3 cross join lateral (values
      ('RECEIVED_DAMAGED', -s3.h_damaged), ('RECEIVED_OTHER_BRAND', -s3.h_other), ('RECEIVED_WRONG_PRODUCT', -s3.h_wrong),
      ('SHORT_RECEIVED', -(s3.short - s3.h_damaged - s3.h_other - s3.h_wrong)),
      ('VENDOR_REPAIRED', s3.h_vendor), ('EXCESS_RECEIVED', greatest(s3.open_qty, 0) - s3.h_vendor)) h(code, qty)
   where h.qty <> 0
  union all
  select p.product_id, p.other_key, p.product_code, p.product_name, p.cn, p.store, null, 0 from p where p.open_qty = 0
$$;

-- Where every date stands and what waits for whom (lists, menus and queues use this one function).
create function rms_private.ecom_date_board(p_from date, p_to date)
returns table (entry_date date, batch_id uuid, batch_no text, stage text, since timestamptz, orders integer, drafts integer,
               received integer, good integer, damaged integer, other_brand integer, wrong_product integer, unclassified integer,
               cn integer, store integer, adjusted integer, wait_quality integer, wait_executive integer, wait_packaging integer,
               wait_ri integer, wait_store integer, not_available integer, discrepancy integer, unanswered integer, cn_open integer, posted boolean)
language sql stable set search_path = '' as $$
  with d as (
    select r.entry_date, (count(*) filter (where r.status <> 'DRAFT'))::integer as orders,
           (count(*) filter (where r.status = 'DRAFT'))::integer as drafts, min(r.created_at) as first_at
      from public.ecommerce_returns r
     where r.entry_date between p_from and p_to and r.unboxed_at is null and r.status <> 'VOIDED' group by r.entry_date),
  g as (
    select p.entry_date, sum(p.received)::integer as received, sum(p.good)::integer as good, sum(p.damaged)::integer as damaged,
           sum(p.other_brand)::integer as other_brand, sum(p.wrong_product)::integer as wrong_product, sum(p.unclassified)::integer as unclassified,
           sum(p.cn)::integer as cn, sum(p.store)::integer as store, sum(p.adjusted)::integer as adjusted,
           sum(abs(p.store - p.cn - p.adjusted))::integer as open_diff
      from rms_private.ecom_date_products(p_from, p_to) p group by p.entry_date),
  x as (
    select d.*, b.id as batch_id, b.batch_no, b.created_at as batch_at,
           coalesce(g.received, 0) as received, coalesce(g.good, 0) as good, coalesce(g.damaged, 0) as damaged, coalesce(g.other_brand, 0) as other_brand,
           coalesce(g.wrong_product, 0) as wrong_product, coalesce(g.unclassified, 0) as unclassified, coalesce(g.cn, 0) as cn,
           coalesce(g.store, 0) as store, coalesce(g.adjusted, 0) as adjusted, coalesce(g.open_diff, 0) as open_diff,
           w.*, o.unanswered as o_unanswered, o.cn_open as o_cn_open,
           coalesce((select sum(s.qty) from public.ecom_carton_slips s where s.batch_id = b.id and s.status = 'OPEN'), 0)::integer as slip_qty,
           coalesce((select sum(case when l.received_qty is null then l.handed_qty when l.packaged_qty is null then l.received_qty - l.corrected_out
                                     else l.packaged_qty - l.sent_qty end) from public.ecom_packaging_lines l where l.batch_id = b.id), 0)::integer as pack,
           coalesce((select sum(t.qty) from public.ecom_store_transfer_lines t join public.ecom_store_transfers h on h.id = t.transfer_id
                      where h.batch_id = b.id and t.received_qty is null), 0)::integer as transit,
           exists (select 1 from public.ecom_adjustments a where a.batch_id = b.id and a.kind = 'POST'
                      and not exists (select 1 from public.ecom_adjustments v where v.reverses_id = a.id)) as posted,
           exists (select 1 from public.ecommerce_handovers h where h.entry_date = d.entry_date and h.superseded_at is null) as old_flow
      from d left join g on g.entry_date = d.entry_date
      left join public.ecom_batches b on b.entry_date = d.entry_date and b.status <> 'VOIDED'
      left join lateral rms_private.ecom_batch_waiting(b.id) w on b.id is not null
      cross join lateral rms_private.ecom_date_open(d.entry_date) o)
  select x.entry_date, x.batch_id, x.batch_no,
         case when x.old_flow then 'OLD_FLOW'
              when x.batch_id is null and (x.unclassified > 0 or x.drafts > 0) then 'QUALITY'
              when x.batch_id is null then 'SLIPS'
              when x.slips > 0 then 'HANDOVER'
              when x.pack_receive + x.pack_outcome + x.packaging_not_available + x.to_store + x.in_transit + x.discrepancy + x.ri_receive > 0 then 'IN_PROGRESS'
              when x.posted and x.open_diff = 0 then 'DONE'
              when x.o_unanswered + x.o_cn_open > 0 then 'CREDIT_NOTES'
              else 'ACCOUNTS' end,
         coalesce(x.batch_at, x.first_at), x.orders, x.drafts, x.received, x.good, x.damaged, x.other_brand, x.wrong_product, x.unclassified,
         x.cn, x.store, x.adjusted,
         case when x.batch_id is null and not x.old_flow then x.unclassified else 0 end,
         case when x.old_flow then 0 when x.batch_id is null then case when x.unclassified = 0 and x.drafts = 0 then x.received else 0 end else x.slip_qty end,
         x.pack, coalesce(x.ri_receive, 0), x.transit, coalesce(x.packaging_not_available, 0), coalesce(x.discrepancy, 0),
         x.o_unanswered, x.o_cn_open, x.posted
    from x
$$;

-- 4. Guards ------------------------------------------------------------------------------------
-- Rows are never deleted. Argument 1: who may insert, argument 2: who may update ('' = nobody).
create function rms_private.ecom_flow_guard() returns trigger
language plpgsql set search_path = '' as $$
declare v_steps text;
begin
  if tg_op = 'DELETE' then
    raise exception 'ECOM_IMMUTABLE: rows of % are never deleted', tg_table_name using errcode = '42501';
  end if;
  v_steps := case tg_op when 'INSERT' then tg_argv[0] else tg_argv[1] end;
  if v_steps = '' then
    raise exception 'ECOM_IMMUTABLE: rows of % are never changed', tg_table_name using errcode = '42501';
  end if;
  if not exists (select 1 from unnest(string_to_array(v_steps, ',')) s where rms_private.ecom_flow_may(rms_private.current_actor(), s)) then
    raise exception 'ECOM_FORBIDDEN: this step of the online returns belongs to another role (%)', v_steps using errcode = '42501';
  end if;
  return new;
end $$;

create function rms_private.ecom_item_qualities_guard() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_actor uuid := rms_private.current_actor();
  v_item  uuid := case tg_op when 'DELETE' then old.item_id else new.item_id end;
  v_ret   record;
begin
  select r.status, r.batch_id, i.product_id into v_ret
    from public.ecommerce_return_items i join public.ecommerce_returns r on r.id = i.return_id where i.id = v_item;
  if not found then return old; end if;       -- the item itself is being corrected away (DEC-116)
  if v_ret.status in ('VOIDED', 'CLOSED') then
    raise exception 'ECOM_INVALID_STATE: the quality of a % return cannot be changed', v_ret.status using errcode = '23514';
  end if;
  if v_ret.batch_id is not null and not rms_private.ecom_flow_may(v_actor, 'CORRECT') then
    raise exception 'ECOM_FORBIDDEN: the goods are on carton slips; only an authorised correction changes their quality' using errcode = '42501';
  end if;
  if not (rms_private.ecom_flow_may(v_actor, 'QUALITY') or rms_private.ecom_flow_may(v_actor, 'CORRECT')
          or (v_ret.status = 'DRAFT' and rms_private.ecom_flow_may(v_actor, 'GATE'))) then
    raise exception 'ECOM_FORBIDDEN: the quality is recorded by the Online Gate User (ecommerce_quality.edit)' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  if v_ret.product_id is null and new.quality_code in ('GOOD', 'DAMAGED') then
    raise exception 'ECOM_QUALITY_NOT_OURS: a different product is Other Brand or Wrong/Different Product' using errcode = '23514';
  end if;
  if v_ret.product_id is not null and new.quality_code in ('OTHER_BRAND', 'WRONG_PRODUCT') and length(btrim(coalesce(new.found_desc, ''))) < 3 then
    raise exception 'ECOM_QUALITY_FOUND: say what was found in the packet instead of our product' using errcode = '23514';
  end if;
  return new;
end $$;

-- At commit: all pieces of an item are classified, or none.
create function rms_private.ecom_item_qualities_complete() returns trigger
language plpgsql set search_path = '' as $$
declare v_item uuid := case when tg_table_name = 'ecommerce_return_items' then (to_jsonb(new) ->> 'id')::uuid
                            when tg_op = 'DELETE' then (to_jsonb(old) ->> 'item_id')::uuid else (to_jsonb(new) ->> 'item_id')::uuid end;
        v_sum integer; v_qty integer;
begin
  select i.qty, (select sum(q.qty)::integer from public.ecom_item_qualities q where q.item_id = i.id) into v_qty, v_sum
    from public.ecommerce_return_items i where i.id = v_item;
  if v_sum is not null and v_sum <> v_qty then
    raise exception 'ECOM_QUALITY_SUM: % piece(s) classified, % received; every received piece has one quality', v_sum, v_qty using errcode = '23514';
  end if;
  return null;
end $$;

create function rms_private.ecommerce_returns_quality_required() returns trigger
language plpgsql set search_path = '' as $$
begin
  if exists (select 1 from public.ecommerce_return_items i where i.return_id = new.id
                and not exists (select 1 from public.ecom_item_qualities q where q.item_id = i.id)) then
    raise exception 'ECOM_QUALITY_REQUIRED: record the quality of every product of the return' using errcode = '23514';
  end if;
  return new;
end $$;

-- A return joins the batch of its own date and leaves it only when that batch is voided.
create function rms_private.ecommerce_returns_batch_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if not rms_private.ecom_flow_may(rms_private.current_actor(), 'EXECUTIVE') then
    raise exception 'ECOM_FORBIDDEN: carton slips are made by the E-Commerce Executive' using errcode = '42501';
  end if;
  if new.batch_id is null then
    if not exists (select 1 from public.ecom_batches b where b.id = old.batch_id and b.status = 'VOIDED') then
      raise exception 'ECOM_RETURN_IMMUTABLE: the goods of this return are on carton slips' using errcode = '42501';
    end if;
  elsif old.batch_id is not null or new.status in ('DRAFT', 'VOIDED', 'CLOSED')
     or not exists (select 1 from public.ecom_batches b where b.id = new.batch_id and b.status = 'OPEN' and b.entry_date = new.entry_date) then
    raise exception 'ECOM_INVALID_STATE: this return cannot join these carton slips' using errcode = '23514';
  end if;
  return new;
end $$;

create function rms_private.ecom_batches_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if new.status <> 'OPEN' or new.entry_date > rms_private.business_today() then
      raise exception 'ECOM_INVALID_STATE: carton slips are made for a date up to today' using errcode = '23514';
    end if;
    if exists (select 1 from public.ecommerce_handovers h where h.entry_date = new.entry_date and h.superseded_at is null) then
      raise exception 'ECOM_DATE_OLD_FLOW: the goods of this date are still in the earlier Technician flow' using errcode = '23514';
    end if;
    return new;
  end if;
  if (new.id, new.batch_no, new.entry_date, new.created_at, new.created_by) is distinct from (old.id, old.batch_no, old.entry_date, old.created_at, old.created_by)
     or old.status = 'VOIDED' or new.status <> 'VOIDED' then
    raise exception 'ECOM_IMMUTABLE: carton slips of a date can only be voided' using errcode = '42501';
  end if;
  if exists (select 1 from public.ecom_carton_slips s where s.batch_id = new.id and s.status <> 'VOIDED') then
    raise exception 'ECOM_INVALID_STATE: goods of this date are handed over; the slips cannot be voided' using errcode = '23514';
  end if;
  return new;
end $$;

-- At commit: the slips hold every classified piece of the date exactly once.
create function rms_private.ecom_batches_complete() returns trigger
language plpgsql set search_path = '' as $$
begin
  if exists (select 1 from public.ecommerce_returns r where r.entry_date = new.entry_date and r.unboxed_at is null
                and (r.status = 'DRAFT' or (r.status not in ('VOIDED', 'CLOSED') and r.batch_id is distinct from new.id)))
     or exists (select 1 from public.ecommerce_returns r join public.ecommerce_return_items i on i.return_id = r.id
                 where r.batch_id = new.id and not exists (select 1 from public.ecom_item_qualities q where q.item_id = i.id))
     or exists (select 1 from public.ecom_carton_slips s where s.batch_id = new.id
                 and s.qty <> (select coalesce(sum(x.qty), 0) from public.ecom_carton_slip_items x where x.slip_id = s.id))
     or exists (
       (select q.item_id, q.quality_code, q.qty::bigint from public.ecom_item_qualities q join public.ecommerce_returns r on r.id = q.return_id where r.batch_id = new.id
        except select x.item_id, s.quality_code, sum(x.qty) from public.ecom_carton_slip_items x join public.ecom_carton_slips s on s.id = x.slip_id
                where s.batch_id = new.id group by 1, 2)
       union all
       (select x.item_id, s.quality_code, sum(x.qty) from public.ecom_carton_slip_items x join public.ecom_carton_slips s on s.id = x.slip_id
         where s.batch_id = new.id group by 1, 2
        except select q.item_id, q.quality_code, q.qty::bigint from public.ecom_item_qualities q join public.ecommerce_returns r on r.id = q.return_id where r.batch_id = new.id)) then
    raise exception 'ECOM_SLIPS_INCOMPLETE: the carton slips must hold every classified piece of the date once' using errcode = '23514';
  end if;
  return null;
end $$;

create function rms_private.ecom_carton_slips_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if (to_jsonb(new) - array['status', 'handover_id', 'updated_at']) is distinct from (to_jsonb(old) - array['status', 'handover_id', 'updated_at'])
     or old.status <> 'OPEN' or new.status = 'OPEN' then
    raise exception 'ECOM_SLIP_DONE: carton slip % is already handed over or voided', old.slip_no using errcode = '23514';
  end if;
  if new.handover_id is not null and not exists (select 1 from public.ecom_goods_handovers h where h.id = new.handover_id and h.batch_id = new.batch_id) then
    raise exception 'ECOM_INVALID_STATE: the handover belongs to another date' using errcode = '23514';
  end if;
  return new;
end $$;

-- At commit: Packaging gets exactly the Good pieces of the slips, RI exactly the others.
create function rms_private.ecom_goods_handovers_complete() returns trigger
language plpgsql set search_path = '' as $$
begin
  if not exists (select 1 from public.ecom_carton_slips s where s.handover_id = new.id)
     or exists (
       select 1 from (select s.product_id, sum(s.qty) as qty from public.ecom_carton_slips s where s.handover_id = new.id and s.quality_code = 'GOOD' group by 1) a
         full join (select l.product_id, l.handed_qty as qty from public.ecom_packaging_lines l where l.handover_id = new.id) b on b.product_id = a.product_id
        where a.qty is distinct from b.qty)
     or exists (
       select 1 from (select x.item_id, s.quality_code, sum(x.qty) as qty from public.ecom_carton_slips s join public.ecom_carton_slip_items x on x.slip_id = s.id
                       where s.handover_id = new.id and s.quality_code <> 'GOOD' group by 1, 2) a
         full join (select e.item_id, e.quality_code, e.handed_qty as qty from public.ecom_ri_entries e where e.handover_id = new.id) b
           on b.item_id = a.item_id and b.quality_code = a.quality_code
        where a.qty is distinct from b.qty) then
    raise exception 'ECOM_HANDOVER_INCOMPLETE: Good pieces go to Packaging, all others to Intermediate Store RI' using errcode = '23514';
  end if;
  return null;
end $$;

-- What was handed over, counted in and decided does not change afterwards.
create function rms_private.ecom_received_rows_guard() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_free text[] := case tg_table_name
    when 'ecom_packaging_lines' then array['received_qty', 'receive_note', 'received_at', 'received_by', 'lot_id', 'corrected_out',
                                           'packaged_qty', 'pna_qty', 'sent_qty', 'stored_qty', 'missing_qty', 'updated_at']
    when 'ecom_ri_entries' then array['received_qty', 'receive_note', 'received_at', 'received_by', 'lot_id', 'updated_at']
    when 'ecom_store_transfers' then array['received_at', 'received_by', 'updated_at']
    else array['received_qty', 'note', 'resolution', 'resolve_note', 'resolved_at', 'resolved_by', 'updated_at'] end;
  o jsonb := to_jsonb(old); n jsonb := to_jsonb(new);
begin
  if (n - v_free) is distinct from (o - v_free)
     or exists (select 1 from unnest(array['received_qty', 'receive_note', 'received_at', 'received_by', 'note', 'resolution', 'resolved_at']) k
                 where n ? k and o ->> (case when o ? 'received_qty' and k in ('received_qty', 'receive_note', 'received_at', 'received_by', 'note') then 'received_qty'
                                             when k in ('resolution', 'resolved_at') then 'resolution' else 'received_at' end) is not null
                   and n -> k is distinct from o -> k) then
    raise exception 'ECOM_IMMUTABLE: a finished step cannot be changed' using errcode = '42501';
  end if;
  if tg_table_name = 'ecom_packaging_lines' then
    if (o ->> 'packaged_qty') is not null and ((n ->> 'packaged_qty') is null or (n ->> 'packaged_qty')::integer < (o ->> 'packaged_qty')::integer
         or (n ->> 'corrected_out') is distinct from (o ->> 'corrected_out'))
       or (n ->> 'stored_qty')::integer < (o ->> 'stored_qty')::integer or (n ->> 'missing_qty')::integer < (o ->> 'missing_qty')::integer
       or (n ->> 'corrected_out')::integer < (o ->> 'corrected_out')::integer then
      raise exception 'ECOM_IMMUTABLE: packaged and stored pieces cannot be taken back' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;

-- At commit: the stock of a packaging line is exactly where the line says.
create function rms_private.ecom_packaging_stock_check() returns trigger
language plpgsql set search_path = '' as $$
declare
  l public.ecom_packaging_lines%rowtype;
  v_pack uuid := rms_private.ecom_setting_location('ecommerce_packaging_location_code', 'DEPT_REPACKAGING');
  v_pna uuid := rms_private.ecom_setting_location('ecommerce_pna_location_code', 'ECOM_PACKAGING_PENDING');
  v_store uuid := rms_private.ecom_setting_location('ecommerce_issue_location_code', 'MAIN_STORE');
begin
  select * into l from public.ecom_packaging_lines where id = new.id;
  if coalesce(l.received_qty, 0) = 0 then return null; end if;
  if l.lot_id is null
     or not exists (select 1 from public.stock_lots s join public.stock_items i on i.id = s.stock_item_id
                     where s.id = l.lot_id and s.ecom_batch_id = l.batch_id and i.product_id = l.product_id)
     or coalesce((select b.qty from public.stock_balances b where b.lot_id = l.lot_id and b.location_id = v_pack), 0)
        <> l.received_qty - l.corrected_out - coalesce(l.pna_qty, 0) - l.stored_qty - l.missing_qty
     or coalesce((select b.qty from public.stock_balances b where b.lot_id = l.lot_id and b.location_id = v_pna), 0) <> coalesce(l.pna_qty, 0)
     or rms_private.ecom_lot_moved(l.lot_id, v_pack, v_store) <> l.stored_qty then
    raise exception 'ECOM_STOCK_MISMATCH: the stock of % does not match its packaging record', l.product_name using errcode = '23514';
  end if;
  return null;
end $$;

create function rms_private.ecom_ri_ledger_guard() returns trigger
language plpgsql set search_path = '' as $$
declare e public.ecom_ri_entries%rowtype; b record; v_open integer;
begin
  select * into e from public.ecom_ri_entries where id = new.entry_id for update;
  select * into b from rms_private.ecom_ri_balances(new.entry_id);
  if new.kind in ('RECEIVED', 'CORRECTED_IN') then
    if exists (select 1 from public.ecom_ri_ledger l where l.entry_id = new.entry_id) or e.received_qty is distinct from new.qty then
      raise exception 'ECOM_RI_RECEIPT: an entry is received once, with its counted quantity' using errcode = '23514';
    end if;
  elsif new.kind in ('VENDOR_SENT', 'CORRECTED_OUT') then
    if new.kind = 'VENDOR_SENT' and not e.vendor_eligible then
      raise exception 'ECOM_VENDOR_NOT_ELIGIBLE: % may not be sent to a vendor', e.product_name using errcode = '23514';
    end if;
    if new.qty > b.available then
      raise exception 'ECOM_RI_BALANCE: only % piece(s) of % are available', b.available, e.product_name using errcode = '23514';
    end if;
  elsif new.kind = 'VENDOR_RECEIVED' then
    select coalesce(sum(case l.kind when 'VENDOR_SENT' then l.qty else -l.qty end), 0) into v_open
      from public.ecom_ri_ledger l where l.entry_id = new.entry_id and l.dispatch_id = new.dispatch_id;
    if new.qty > v_open then
      raise exception 'ECOM_RI_BALANCE: only % piece(s) of % are still with this vendor', v_open, e.product_name using errcode = '23514';
    end if;
    if not exists (select 1 from public.ecom_vendor_receipts r where r.id = new.receipt_id and r.dispatch_id = new.dispatch_id) then
      raise exception 'ECOM_INVALID_STATE: the receipt belongs to another dispatch' using errcode = '23514';
    end if;
  elsif new.qty > b.to_check then
    raise exception 'ECOM_RI_BALANCE: only % piece(s) of % wait for the check', b.to_check, e.product_name using errcode = '23514';
  end if;
  return new;
end $$;

-- At commit: the stock of a damaged entry equals its ledger.
create function rms_private.ecom_ri_stock_check() returns trigger
language plpgsql set search_path = '' as $$
declare e public.ecom_ri_entries%rowtype; b record;
  v_ri uuid := rms_private.ecom_setting_location('ecommerce_ri_goods_location_code', 'ECOM_RI_GOODS');
  v_vendor uuid := rms_private.ecom_setting_location('ecommerce_vendor_location_code', 'DEPT_SEND_TO_VENDOR');
begin
  select * into e from public.ecom_ri_entries where id = new.entry_id;
  if e.quality_code <> 'DAMAGED' then return null; end if;
  select * into b from rms_private.ecom_ri_balances(e.id);
  if e.lot_id is null
     or not exists (select 1 from public.stock_lots s join public.stock_items i on i.id = s.stock_item_id
                     where s.id = e.lot_id and s.ecom_batch_id = e.batch_id and i.product_id = e.product_id and s.condition_class = 'NON_GOOD')
     or coalesce((select x.qty from public.stock_balances x where x.lot_id = e.lot_id and x.location_id = v_ri), 0) <> b.available + b.to_check
     or coalesce((select x.qty from public.stock_balances x where x.lot_id = e.lot_id and x.location_id = v_vendor), 0) <> b.at_vendor then
    raise exception 'ECOM_STOCK_MISMATCH: the stock of % does not match the RI ledger', e.product_name using errcode = '23514';
  end if;
  return null;
end $$;

-- At commit: a posting closes the difference exactly; a reversal cancels exactly one posting.
create function rms_private.ecom_adjustments_check() returns trigger
language plpgsql set search_path = '' as $$
declare w record; v_of public.ecom_adjustments%rowtype;
begin
  if new.kind = 'POST' then
    if not rms_private.ecom_flow_may(new.created_by, 'ACCOUNTS') then
      raise exception 'ECOM_FORBIDDEN: adjustments are posted by E-Commerce Accounts' using errcode = '42501';
    end if;
    select * into w from rms_private.ecom_batch_waiting(new.batch_id);
    if w.slips + w.pack_receive + w.pack_outcome + w.packaging_not_available + w.to_store + w.in_transit + w.discrepancy
       + w.ri_receive + w.unanswered + w.cn_open > 0 then
      raise exception 'ECOM_DATE_OPEN: the goods or the Credit Notes of this date are not finished yet' using errcode = '23514';
    end if;
    if exists (select 1 from public.ecom_batches b cross join lateral rms_private.ecom_date_products(b.entry_date, b.entry_date) d
                where b.id = new.batch_id and d.store - d.cn <> d.adjusted) then
      raise exception 'ECOM_ADJUSTMENT_MISMATCH: the posting must equal Main Store minus Credit Note for every product' using errcode = '23514';
    end if;
    return null;
  end if;
  if not rms_private.ecom_flow_may(new.created_by, 'REVERSE') then
    raise exception 'ECOM_FORBIDDEN: reversing an adjustment needs ecommerce_adjustments.approve' using errcode = '42501';
  end if;
  select * into v_of from public.ecom_adjustments where id = new.reverses_id;
  if v_of.kind <> 'POST' or v_of.batch_id <> new.batch_id or exists (
       select 1 from public.ecom_adjustment_lines l where l.adjustment_id in (new.id, new.reverses_id)
        group by l.product_id, l.other_key, l.head_code having sum(l.qty) <> 0 or count(distinct l.adjustment_id) <> 2) then
    raise exception 'ECOM_ADJUSTMENT_MISMATCH: a reversal cancels one posting completely' using errcode = '23514';
  end if;
  return null;
end $$;

create trigger ecom_item_qualities_guard before insert or update or delete on public.ecom_item_qualities
  for each row execute function rms_private.ecom_item_qualities_guard();
create constraint trigger ecom_item_qualities_complete after insert or update or delete on public.ecom_item_qualities
  deferrable initially deferred for each row execute function rms_private.ecom_item_qualities_complete();
create constraint trigger ecommerce_return_items_quality after update of qty on public.ecommerce_return_items
  deferrable initially deferred for each row execute function rms_private.ecom_item_qualities_complete();
create trigger ecommerce_returns_quality_required before update of status on public.ecommerce_returns
  for each row when (old.status = 'DRAFT' and new.status not in ('DRAFT', 'VOIDED'))
  execute function rms_private.ecommerce_returns_quality_required();
create trigger ecommerce_returns_batch_guard before update of batch_id on public.ecommerce_returns
  for each row when (new.batch_id is distinct from old.batch_id) execute function rms_private.ecommerce_returns_batch_guard();
create trigger ecom_batches_guard before insert or update on public.ecom_batches
  for each row execute function rms_private.ecom_batches_guard();
create constraint trigger ecom_batches_complete after insert on public.ecom_batches
  deferrable initially deferred for each row execute function rms_private.ecom_batches_complete();
create trigger ecom_carton_slips_guard before update on public.ecom_carton_slips
  for each row execute function rms_private.ecom_carton_slips_guard();
create constraint trigger ecom_goods_handovers_complete after insert on public.ecom_goods_handovers
  deferrable initially deferred for each row execute function rms_private.ecom_goods_handovers_complete();
create constraint trigger ecom_packaging_stock_check after insert or update on public.ecom_packaging_lines
  deferrable initially deferred for each row execute function rms_private.ecom_packaging_stock_check();
create trigger ecom_ri_ledger_guard before insert on public.ecom_ri_ledger
  for each row execute function rms_private.ecom_ri_ledger_guard();
create constraint trigger ecom_ri_stock_check after insert on public.ecom_ri_ledger
  deferrable initially deferred for each row execute function rms_private.ecom_ri_stock_check();
create constraint trigger ecom_adjustments_check after insert on public.ecom_adjustments
  deferrable initially deferred for each row execute function rms_private.ecom_adjustments_check();

do $$
declare t text; v record;
begin
  foreach t in array array['ecom_packaging_lines', 'ecom_ri_entries', 'ecom_store_transfers', 'ecom_store_transfer_lines'] loop
    execute format('create trigger %I before update on public.%I for each row execute function rms_private.ecom_received_rows_guard()', t || '_rows_guard', t);
  end loop;
  -- table, who inserts, who updates ('' = append-only)
  for v in select * from (values
      ('ecom_quality_changes', 'GATE,QUALITY,CORRECT', ''),
      ('ecom_batches', 'EXECUTIVE', 'EXECUTIVE'),
      ('ecom_goods_handovers', 'EXECUTIVE', ''),
      ('ecom_carton_slips', 'EXECUTIVE', 'EXECUTIVE'),
      ('ecom_carton_slip_items', 'EXECUTIVE', ''),
      ('ecom_slip_prints', 'EXECUTIVE', ''),
      ('ecom_ri_entries', 'EXECUTIVE,CORRECT', 'RI'),
      ('ecom_vendor_dispatches', 'RI', ''),
      ('ecom_vendor_receipts', 'RI', ''),
      ('ecom_ri_ledger', 'RI,CORRECT', ''),
      ('ecom_packaging_lines', 'EXECUTIVE,RI,CORRECT', 'PACKAGING,STORE,CORRECT'),
      ('ecom_packaging_records', 'PACKAGING,CORRECT', ''),
      ('ecom_store_transfers', 'PACKAGING', 'STORE'),
      ('ecom_store_transfer_lines', 'PACKAGING', 'STORE,CORRECT'),
      ('ecom_adjustments', 'ACCOUNTS,REVERSE', ''),
      ('ecom_adjustment_lines', 'ACCOUNTS,REVERSE', '')) x(tbl, ins, upd) loop
    execute format('create trigger aa_flow_guard before insert or update or delete on public.%I for each row execute function rms_private.ecom_flow_guard(%L, %L)', v.tbl, v.ins, v.upd);
  end loop;
  foreach t in array array['ecom_item_qualities', 'ecom_quality_changes', 'ecom_batches', 'ecom_goods_handovers', 'ecom_carton_slips',
      'ecom_carton_slip_items', 'ecom_slip_prints', 'ecom_ri_entries', 'ecom_vendor_dispatches', 'ecom_vendor_receipts', 'ecom_ri_ledger',
      'ecom_packaging_lines', 'ecom_packaging_records', 'ecom_store_transfers', 'ecom_store_transfer_lines', 'ecom_vendor_rules',
      'ecom_adjustments', 'ecom_adjustment_lines'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select, insert, update%s on public.%I to rms_api',
                   case when t in ('ecom_item_qualities', 'ecom_vendor_rules') then ', delete' else '' end, t);
    perform rms_private.attach_standard_triggers(format('public.%I', t)::regclass);
  end loop;
end $$;

create function rms_private.ecom_vendor_rules_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if rms_private.current_actor() is not null and not rms_private.ecom_flow_may(rms_private.current_actor(), 'VENDOR_RULES') then
    raise exception 'ECOM_FORBIDDEN: vendor eligibility needs ecommerce_vendor_rules.edit' using errcode = '42501';
  end if;
  return case tg_op when 'DELETE' then old else new end;
end $$;
create trigger ecom_vendor_rules_guard before insert or update or delete on public.ecom_vendor_rules
  for each row execute function rms_private.ecom_vendor_rules_guard();

-- 5. Retire the DEC-109 Technician flow, keep its records ---------------------------------------
create or replace function rms_private.ecommerce_handovers_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and old.superseded_at is null and new.superseded_at is not null
     and (to_jsonb(new) - array['superseded_at', 'superseded_reason', 'updated_at']) = (to_jsonb(old) - array['superseded_at', 'superseded_reason', 'updated_at'])
     and rms_private.ecom_flow_may(rms_private.current_actor(), 'CORRECT') then
    return new;
  end if;
  raise exception 'ECOM_STEP_RETIRED: the Technician flow of online returns is replaced (DEC-121)' using errcode = '42501';
end $$;
create or replace function rms_private.ecommerce_handover_lines_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'ECOM_STEP_RETIRED: the Technician flow of online returns is replaced (DEC-121)' using errcode = '42501';
end $$;

-- Existing lifecycle functions: only the parts that ask "are the goods already on their way?".
do $$
declare v text; r record;
begin
  for r in select * from (values
    ('ecommerce_returns_guard',
     'if exists (select 1 from public.ecommerce_handovers h where h.entry_date = new.entry_date) then', 'if rms_private.ecom_date_closed(new.entry_date) then'),
    ('ecommerce_returns_guard', 'are already issued to the Technician; record this parcel on another date', 'are already on carton slips; record this parcel on another date'),
    ('ecommerce_returns_guard', 'if exists (select 1 from public.ecommerce_handovers h
                  where h.entry_date in (old.entry_date, new.entry_date)) then',
     'if rms_private.ecom_date_closed(old.entry_date) or rms_private.ecom_date_closed(new.entry_date) then'),
    ('ecommerce_returns_guard', 'the goods of % or % are already issued to the Technician', 'the goods of % or % are already on carton slips'),
    ('ecommerce_returns_guard', 'if new.handover_id is not null then
      raise exception ''ECOM_INVALID_STATE: the goods of this return are handed over; it cannot be voided''',
     'if rms_private.ecom_return_locked(new.id) then
      raise exception ''ECOM_INVALID_STATE: the goods of this return are on carton slips; it cannot be voided'''),
    ('ecommerce_returns_guard', 'not (old.status = ''PENDING_UNBOXING'' and new.handover_id is not null)',
     'not (old.status = ''PENDING_UNBOXING'' and (new.handover_id is not null or new.batch_id is not null))'),
    ('ecom_assert_correctable', 'p_goods and v_ret.handover_id is not null', 'p_goods and rms_private.ecom_return_locked(p_return)'),
    ('ecom_assert_correctable', 'the goods of this return are issued;', 'the goods of this return are on carton slips;'),
    ('ecom_return_settled', 'select case when r.handover_id is not null then',
     'select case when r.batch_id is not null then
       exists (select 1 from public.ecom_adjustments a where a.batch_id = r.batch_id and a.kind = ''POST'')
       and (rms_private.ecom_refund_qty(r.id) = 0
            or exists (select 1 from public.ecommerce_refund_credit_notes c where c.return_id = r.id))
     when r.handover_id is not null then')
  ) x(fn, old_text, new_text) loop
    select replace(pg_get_functiondef(p.oid), chr(13), '') into v
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'rms_private' and p.proname = r.fn;
    if position(replace(r.old_text, chr(13), '') in v) = 0 then raise exception 'DEC-121: anchor not found in %: %', r.fn, r.old_text; end if;
    execute replace(v, replace(r.old_text, chr(13), ''), r.new_text);
  end loop;
end $$;

-- 6. Carton slip template, menu, roles ----------------------------------------------------------
do $$
declare v_def text; r record;
begin
  for r in select * from (values
    ('print_templates', 'print_templates_code_check', '''ECOM_ADJUSTMENT_SLIP''::text', '''ECOM_ADJUSTMENT_SLIP''::text, ''ECOM_CARTON_SLIP''::text'),
    ('journey_steps', 'journey_steps_screen_key_check', '''ecom-handover''::text', '''ecom-handover''::text, ''ecom-ledger''::text, ''ecom-reconciliation''::text')
  ) x(tbl, con, old_text, new_text) loop
    select pg_get_constraintdef(oid) into v_def from pg_constraint where conrelid = ('public.' || r.tbl)::regclass and conname = r.con;
    if position(r.old_text in v_def) = 0 then raise exception '%: anchor not found', r.con; end if;
    execute format('alter table public.%I drop constraint %I', r.tbl, r.con);
    execute format('alter table public.%I add constraint %I %s', r.tbl, r.con, replace(v_def, r.old_text, r.new_text));
  end loop;
end $$;
insert into public.print_templates (code, name, version_no, layout, status, snapshot, published_at)
select 'ECOM_CARTON_SLIP', 'Carton Slip', 1, l.layout, 'PUBLISHED', l.layout, now()
  from (select jsonb_build_object(
    'paper_size', 'A5', 'orientation', 'portrait', 'show_logo', false,
    'header_title', 'HICKS THERMOMETERS (INDIA) LIMITED', 'header_subtitle', 'Carton Slip',
    'footer_text', 'Paste on the carton. One quality of one product per carton.',
    'sections', '[{"id": "header", "title": "Details", "fields": []}, {"id": "items", "title": "Items", "fields": []}]'::jsonb,
    'signature_blocks', '[]'::jsonb) as layout) l
 where not exists (select 1 from public.print_templates t where t.code = 'ECOM_CARTON_SLIP');

update public.journey_steps set label = 'Online Returns Goods', hint = 'Goods of the online returns date by date: quality, carton slips, packaging, Main Store'
 where code = 'ECOM_HANDOVER';
insert into public.journey_steps
  (code, label, hint, kind, screen_key, item_screen_key, queue_code, feature_code, perm_module, perm_action, sort_order, source_ref) values
  ('ECOM_LEDGER', 'E-Commerce Goods Ledger', 'Damaged, Other Brand and Wrong/Different goods at Intermediate Store RI, and goods at vendors',
   'TOOL', 'ecom-ledger', null, null, null, 'ecommerce_ri', 'view', 14, 'DEC-121'),
  ('ECOM_RECONCILIATION', 'Online Returns Reconciliation', 'Received, Credit Note and Main Store quantities date by date, with the adjustments',
   'TOOL', 'ecom-reconciliation', null, null, null, 'ecommerce_reconciliation', 'view', 15, 'DEC-121')
on conflict (code) do nothing;

create function rms_private.apply_online_returns_dec121() returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.role_permissions (role_id, permission_id, scope)
  select r.id, p.id, 'all'
    from (values ('SUPER_ADMIN', 'ecommerce_quality', 'edit'), ('SUPER_ADMIN', 'ecommerce_packaging', 'create'),
                 ('SUPER_ADMIN', 'ecommerce_reconciliation', 'view'), ('SUPER_ADMIN', 'ecommerce_adjustments', 'approve'),
                 ('SUPER_ADMIN', 'ecommerce_vendor_rules', 'edit'),
                 ('ECOM_GATE', 'ecommerce_quality', 'edit'), ('ECOM_GATE', 'ecommerce_handover', 'view'),
                 ('PRODUCTION_USER', 'ecommerce_packaging', 'create'), ('PRODUCTION_USER', 'ecommerce_handover', 'view'),
                 ('ECOM_ACCOUNTS', 'ecommerce_reconciliation', 'view'),
                 ('MANAGEMENT', 'ecommerce_reconciliation', 'view'), ('MANAGEMENT_VIEWER', 'ecommerce_reconciliation', 'view')) v(role_code, module_code, action)
    join public.roles r on r.code = v.role_code
    join public.permissions p on p.module_code = v.module_code and p.action = v.action
  on conflict (role_id, permission_id) do nothing;
  -- No Technician in the online returns any more.
  delete from public.role_permissions rp using public.roles r, public.permissions p
   where r.id = rp.role_id and p.id = rp.permission_id
     and ((r.code = 'TECHNICIAN' and p.module_code in ('ecommerce_handover', 'ecommerce_goods_check'))
          or (p.module_code = 'ecommerce_goods_check' and r.code <> 'SUPER_ADMIN')); -- it holds every permission
  delete from public.role_journey_steps rj using public.roles r, public.journey_steps s
   where r.id = rj.role_id and s.id = rj.journey_step_id and r.code = 'TECHNICIAN' and s.code = 'ECOM_HANDOVER';
  insert into public.role_journey_steps (role_id, journey_step_id, sort_order)
  select r.id, s.id, v.sort_order
    from (values ('ECOM_GATE', 'ECOM_HANDOVER', 15), ('PRODUCTION_USER', 'ECOM_HANDOVER', 5),
                 ('ISTORE_RI', 'ECOM_LEDGER', 46), ('MANAGEMENT', 'ECOM_LEDGER', 17), ('MANAGEMENT_VIEWER', 'ECOM_LEDGER', 17),
                 ('ECOM_ACCOUNTS', 'ECOM_RECONCILIATION', 18), ('MANAGEMENT', 'ECOM_RECONCILIATION', 18),
                 ('MANAGEMENT_VIEWER', 'ECOM_RECONCILIATION', 18)) v(role_code, step_code, sort_order)
    join public.roles r on r.code = v.role_code join public.journey_steps s on s.code = v.step_code
  on conflict (role_id, journey_step_id) do nothing;
  return true;
end $$;

-- Nebulizers, BP Monitors, Anti Mattress, Vaporizers (management request). Safe to run again.
create function rms_private.apply_vendor_rules_dec121() returns integer
language plpgsql security definer set search_path = '' as $$
declare v_n integer;
begin
  insert into public.ecom_vendor_rules (subcategory_id, eligible)
  select s.id, true from public.product_subcategories s
   where s.code in ('COMPRESSOR_NEBULIZERS', 'MESH_NEBULIZERS', 'DIGITAL_BP_MONITORS', 'PRESSURE_RELIEF_MATTRESSES')
  on conflict (subcategory_id) do nothing;
  insert into public.ecom_vendor_rules (product_id, eligible)
  select p.id, p.name !~* 'other brand' from public.products p join public.product_subcategories s on s.id = p.subcategory_id
   where (s.code = 'STEAM_INHALERS_VAPORISERS' and p.name ~* 'vapori[sz]er')
      or (s.code in ('COMPRESSOR_NEBULIZERS', 'MESH_NEBULIZERS') and p.name ~* 'other brand')
  on conflict (product_id) do nothing;
  select count(*) into v_n from public.ecom_vendor_rules;
  return v_n;
end $$;

do $$
declare f text;
begin
  for f in select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'rms_private' and p.proname in ('ecom_flow_may', 'ecom_vendor_eligible', 'ecom_date_closed', 'ecom_return_locked',
              'ecom_ri_balances', 'ecom_date_products', 'ecom_batch_waiting', 'ecom_date_board', 'ecom_adjustment_proposal', 'ecom_flow_guard', 'ecom_item_qualities_guard',
              'ecom_item_qualities_complete', 'ecommerce_returns_quality_required', 'ecommerce_returns_batch_guard', 'ecom_batches_guard', 'ecom_batches_complete',
              'ecom_carton_slips_guard', 'ecom_goods_handovers_complete', 'ecom_received_rows_guard', 'ecom_packaging_stock_check', 'ecom_ri_ledger_guard',
              'ecom_ri_stock_check', 'ecom_adjustments_check', 'ecom_vendor_rules_guard', 'apply_online_returns_dec121', 'apply_vendor_rules_dec121') loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    if f !~ 'guard|complete|check|required|apply_' then execute format('grant execute on function %s to rms_api', f); end if;
  end loop;
end $$;
select rms_private.apply_online_returns_dec121();
select rms_private.apply_vendor_rules_dec121();
