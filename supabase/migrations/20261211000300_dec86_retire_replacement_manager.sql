-- DEC-86 (2026-12-11, user decision): the Replacement Executive (role code INWARD_VERIFIER) always
-- generates the transfer slips; the Replacement Manager role (REPLACEMENT_MANAGER) is retired.
--   * The Executive does Unboxing, Item Addition, Counting, Categorisation AND the transfer slips
--     (generate, void -> regenerate, "Send Edit Request" to Management on a locked goods slip).
--   * Every alert the Replacement Manager received goes to the Admin (SUPER_ADMIN) and the
--     Replacement Executive; Management keeps the alerts it already had.
--   * The role is deactivated (roles.is_active = false), not deleted: past goods slips, audit rows
--     and legacy configuration still name it. Users holding only that role are deactivated (and
--     signed out); a user with other roles just loses it.
-- The changes are configuration rows (grants, menus, notification rules, print template), applied
-- by rms_private.retire_replacement_manager_dec86(): this migration runs it for an existing
-- database (Supabase Cloud); supabase/seed.sql runs it again at its end, after the seed rows that
-- still name the role. Idempotent.

alter table public.roles
  add column if not exists is_active boolean not null default true;
comment on column public.roles.is_active is
  'DEC-86: false = retired role. It cannot be given to a user (users service) and has no menu; its rows stay for history.';

create or replace function rms_private.retire_replacement_manager_dec86()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rm   uuid;
  v_re   uuid;
  v_tpl  record;
  v_sigs jsonb;
  v_layout jsonb;
begin
  select id into v_rm from public.roles where code = 'REPLACEMENT_MANAGER';
  select id into v_re from public.roles where code = 'INWARD_VERIFIER';
  if v_rm is null or v_re is null then
    return;  -- roles are seed data: a bare migration run (before the seed) has nothing to move
  end if;

  -- 1. Transfer slips belong to the Replacement Executive (DEC-86; was DEC-65 RM).
  insert into public.role_permissions (role_id, permission_id, scope)
  select v_re, p.id, 'all'
    from public.permissions p
   where p.module_code = 'transfer_slips' and p.action in ('view', 'create')
  on conflict (role_id, permission_id) do nothing;
  delete from public.role_permissions rp
   using public.permissions p
   where rp.role_id = v_rm and rp.permission_id = p.id and p.module_code = 'transfer_slips';
  update public.permissions
     set description = 'Generate transfer slips and send edit requests (Replacement Executive, DEC-86)'
   where module_code = 'transfer_slips' and action = 'create';
  -- The Executive now gets the store alerts (analysis submitted / completed, DEC-86 Q2): it may
  -- open them read-only, as the RM could (store_routing.view DEC-67, store_analysis.view DEC-69).
  insert into public.role_permissions (role_id, permission_id, scope)
  select v_re, p.id, 'all'
    from public.permissions p
   where (p.module_code, p.action) in (('store_routing', 'view'), ('store_analysis', 'view'))
  on conflict (role_id, permission_id) do nothing;

  -- 2. Menu: the Executive's journey goes Carton Opening -> Counting & Categorisation -> Transfer Slips.
  insert into public.role_journey_steps (role_id, journey_step_id, sort_order)
  select v_re, s.id, 30
    from public.journey_steps s
   where s.code = 'TRANSFER_SLIPS'
  on conflict (role_id, journey_step_id) do nothing;
  delete from public.role_journey_steps where role_id = v_rm;
  delete from public.role_dashboard_layouts where role_id = v_rm;

  -- 3. Alerts: REPLACEMENT_MANAGER -> INWARD_VERIFIER + SUPER_ADMIN (others kept). The default
  --    rule names are reworded; an admin's own wording (not starting with "RM") is kept.
  update public.notification_rules r
     set recipient_role_codes = (
           select array_agg(distinct c order by c)
             from unnest(array_remove(r.recipient_role_codes, 'REPLACEMENT_MANAGER')
                         || array['INWARD_VERIFIER', 'SUPER_ADMIN']) as c),
         name = case
                  when r.name like 'RM & %' then 'Executive, Admin & ' || substr(r.name, 6)
                  when r.name like 'RM: %' then 'Executive & Admin: ' || substr(r.name, 5)
                  else r.name
                end,
         updated_at = now()
   where 'REPLACEMENT_MANAGER' = any (r.recipient_role_codes);
  update public.escalation_rules set notify_role_id = v_re, updated_at = now()
   where notify_role_id = v_rm;

  -- 4. Transfer Slip PDF: "Handed over by" = Replacement Executive. A published template is
  --    immutable (G-18): a new published version replaces it (only while it still says RM).
  for v_tpl in
    select id, code, name, coalesce(snapshot, layout) as layout
      from public.print_templates
     where code = 'TRANSFER_SLIP' and status = 'PUBLISHED'
       and coalesce(snapshot, layout) -> 'signature_blocks' @> '[{"role": "Replacement Manager"}]'
  loop
    select jsonb_agg(case when b ->> 'role' = 'Replacement Manager'
                          then b || jsonb_build_object('role', 'Replacement Executive')
                          else b end order by ord)
      into v_sigs
      from jsonb_array_elements(v_tpl.layout -> 'signature_blocks') with ordinality as e(b, ord);
    v_layout := jsonb_set(v_tpl.layout, '{signature_blocks}', v_sigs);
    update public.print_templates set status = 'RETIRED' where id = v_tpl.id;
    insert into public.print_templates (code, name, version_no, layout, status, snapshot, published_at)
    values (v_tpl.code, v_tpl.name,
            (select max(version_no) + 1 from public.print_templates where code = v_tpl.code),
            v_layout, 'PUBLISHED', v_layout, now());
  end loop;

  -- 5. Retire the role.
  update public.roles
     set is_active = false,
         description = 'Retired by DEC-86 (2026-12-11): the Replacement Executive generates the transfer slips.',
         updated_at = now()
   where id = v_rm and is_active;

  -- 6. Users: only-RM accounts are deactivated and signed out (same effect as Admin -> Deactivate);
  --    a user with other roles (or a Super Admin) keeps the account and loses the RM role.
  update auth.users u
     set banned_until = 'infinity'
    from public.profiles p
   where p.id = u.id and p.is_active and not p.is_super_admin
     and exists (select 1 from public.user_roles ur where ur.user_id = p.id and ur.role_id = v_rm)
     and not exists (select 1 from public.user_roles ur
                      where ur.user_id = p.id and ur.role_id <> v_rm);
  update public.profiles p
     set is_active = false, updated_at = now()
   where p.is_active and not p.is_super_admin
     and exists (select 1 from public.user_roles ur where ur.user_id = p.id and ur.role_id = v_rm)
     and not exists (select 1 from public.user_roles ur
                      where ur.user_id = p.id and ur.role_id <> v_rm);
  delete from public.user_roles ur
   using public.profiles p
   where ur.role_id = v_rm and p.id = ur.user_id
     and (p.is_super_admin
          or exists (select 1 from public.user_roles o where o.user_id = p.id and o.role_id <> v_rm));
end
$$;
revoke all on function rms_private.retire_replacement_manager_dec86() from public, anon, authenticated;

select rms_private.retire_replacement_manager_dec86();
