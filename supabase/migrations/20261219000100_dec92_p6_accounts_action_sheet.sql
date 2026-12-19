-- =============================================================================================
-- DEC-92 P6 (user spec 2026-12-18, step 10; decision F): Accounts Action Sheet, offline goods
-- slips only. Read-only: per goods slip, per item: Received Qty | Sending New Qty | Issuing CN Qty |
-- Sending Repaired Qty (challan), from the CURRENT decisions (rm_item_actions, DEC-69/70).
--
-- 1. Setting accounts.action_sheet_columns: which ACTION codes feed which column, and the column
--    headings (rule e: codes + labels are configuration, never code). Pieces of an item outside
--    every column (Not Allowed, Pending, CN request at Management, wastage, mercury, not yet
--    decided) are shown as "other_label" so the row always adds up to the received qty.
-- 2. View v_offline_ac_action_sheet_items: one row per received item of a goods slip (e-commerce
--    returns live in their own tables and never appear), with the current decisions per ACTION code.
-- 3. Permission ac_action_sheet.view / export + menu step ACCOUNTS_ACTION_SHEET.
-- Nothing here changes data or gates a goods slip.
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- 1. Setting
-- ---------------------------------------------------------------------------------------------
insert into public.system_settings (key, value, category, description, source_ref)
values ('accounts.action_sheet_columns',
        jsonb_build_object(
          'columns', jsonb_build_array(
            jsonb_build_object('key', 'SEND_NEW', 'label', 'Sending New Qty',
                               'action_codes', jsonb_build_array('SEND_NEW')),
            jsonb_build_object('key', 'ISSUE_CN', 'label', 'Issuing CN Qty',
                               'action_codes', jsonb_build_array('ISSUE_CN')),
            jsonb_build_object('key', 'SEND_REPAIRED', 'label', 'Sending Repaired Qty (Challan)',
                               'action_codes', jsonb_build_array('SEND_REPAIRED'))),
          'received_label', 'Received Qty',
          'other_label', 'Other / Not Decided'),
        'workflow',
        'DEC-92: columns of the Accounts Action Sheet (offline returns): heading + the ACTION codes whose current decisions are counted in it. Pieces outside every column are shown under other_label.',
        'DEC-92')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------------------------
-- 2. View
-- ---------------------------------------------------------------------------------------------
create or replace view public.v_offline_ac_action_sheet_items
with (security_barrier = true) as
select g.id as gs_id,
       g.gs_no,
       coalesce(g.gate_entry_date, (g.created_at at time zone 'Asia/Kolkata')::date) as gs_date,
       g.category_code,
       g.status as gs_status,
       pt.name as party_name,
       slip.slip_no as replacement_slip_no,
       (done.id is not null) as accounts_completed,
       gi.id as gs_item_id,
       gi.line_no,
       coalesce(gi.product_code_snapshot, p.code) as product_code,
       coalesce(gi.product_name_snapshot, p.name, 'Item') as product_name,
       s.name as store_name,
       gi.received_qty,
       coalesce(act.by_code, '{}'::jsonb) as action_qty
  from public.gs_items gi
  join public.goods_slips g on g.id = gi.gs_id
  left join public.products p on p.id = gi.product_id
  left join public.parties pt on pt.id = g.party_id
  left join public.intermediate_stores s on s.id = rms_private.gs_item_store(gi.id)
  left join lateral (
    select jsonb_object_agg(x.action_code, x.qty) as by_code
      from (select a.action_code, sum(a.qty)::int as qty
              from public.rm_item_actions a
             where a.gs_item_id = gi.id and a.is_current and a.qty > 0
             group by a.action_code) x
  ) act on true
  left join lateral (
    select sl.id, sl.slip_no from public.ac_action_slips sl
     where sl.gs_id = g.id and sl.status = 'CURRENT'
     order by sl.finalised_at desc nulls last
     limit 1
  ) slip on true
  left join public.ac_entry_completions done on done.ac_action_slip_id = slip.id
 where gi.removed_at is null
   and gi.received_qty > 0
   and g.status <> 'CANCELLED'
   and (g.categorisation_locked_at is not null or g.category_code = 'CSR');

comment on view public.v_offline_ac_action_sheet_items is
  'DEC-92 P6: Accounts Action Sheet rows - per received item of an offline goods slip, the received qty and the current decisions per ACTION code (columns: setting accounts.action_sheet_columns).';

revoke all on public.v_offline_ac_action_sheet_items from anon, authenticated;
grant select on public.v_offline_ac_action_sheet_items to rms_api;

-- ---------------------------------------------------------------------------------------------
-- 3. Permission + menu
-- ---------------------------------------------------------------------------------------------
insert into public.permissions (module_code, action, description)
values ('ac_action_sheet', 'view',
        'See the Accounts Action Sheet of the offline returns: received / send new / CN / send repaired per item (DEC-92)'),
       ('ac_action_sheet', 'export',
        'Download the Accounts Action Sheet as CSV (DEC-92)')
on conflict (module_code, action) do nothing;

alter table public.journey_steps drop constraint if exists journey_steps_screen_key_check;
alter table public.journey_steps add constraint journey_steps_screen_key_check check (screen_key in (
  'journey-queue', 'gs-new', 'gs-list', 'dashboard', 'pendencies',
  'container-audit', 'reports', 'audit', 'custody', 'inventory', 'store-issues',
  'servicing', 'batteries', 'dismantling', 'scrap', 'credit-notes', 'approvals',
  'dispatch-queue', 'department-routing', 'department-receiving', 'department-issue',
  'accounts-entry', 'accounts-docs', 'dispatch-slips', 'transfer-slips', 'transfer-slip-acks',
  'store-routing', 'store-receiving', 'store-analysis', 'management-approval', 'ecom-return-new',
  'ecom-returns', 'ecom-tickets', 'ecom-portal-check', 'ecom-unboxing', 'ecom-store-receipts',
  'ecom-action-sheets', 'qr-codes', 'qr-dispatch', 'product-registrations',
  'department-work', 'mercury-ledger', 'offline-ledgers', 'ac-action-sheet'));

insert into public.journey_steps
  (code, label, hint, kind, screen_key, item_screen_key, queue_code, feature_code,
   perm_module, perm_action, sort_order, source_ref)
values
  ('ACCOUNTS_ACTION_SHEET', 'Accounts Action Sheet',
   'Offline returns per goods slip and item: received, sending new, issuing CN, sending repaired',
   'TOOL', 'ac-action-sheet', null, null, null, 'ac_action_sheet', 'view', 74, 'DEC-92')
on conflict (code) do nothing;

create or replace function rms_private.apply_offline_workflow_dec92_p6()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.role_permissions (role_id, permission_id, scope)
  select r.id, p.id, 'all'
    from public.roles r
    join public.permissions p on p.module_code = 'ac_action_sheet'
   where r.code in ('SUPER_ADMIN', 'ACCOUNTS', 'MANAGEMENT', 'ISTORE_RI')
  on conflict (role_id, permission_id) do nothing;
  insert into public.role_journey_steps (role_id, journey_step_id, sort_order)
  select r.id, s.id, 74
    from public.roles r cross join public.journey_steps s
   where r.code in ('ACCOUNTS', 'ISTORE_RI') and s.code = 'ACCOUNTS_ACTION_SHEET'
  on conflict (role_id, journey_step_id) do nothing;
  return true;
end
$$;
revoke all on function rms_private.apply_offline_workflow_dec92_p6() from public, anon, authenticated;

select rms_private.apply_offline_workflow_dec92_p6();
