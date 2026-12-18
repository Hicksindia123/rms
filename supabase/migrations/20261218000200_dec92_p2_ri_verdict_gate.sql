-- =============================================================================================
-- DEC-92 P2 (user spec + answers 2026-12-18): Allowed / Not Allowed by the Intermediate Store RI
-- right after the categorisation lock - a HARD GATE before the transfer slips.
--
-- 1. goods_slips.verdict_required: stamped true when a Replacement (RO) goods slip is locked
--    (categorisation_locked_at set) from now on. Goods slips locked before this migration finish
--    on the old rules (false); a Complete Sales Return needs no verdict (all Issue CN, DEC-88).
--    goods_slips.verdict_finalised_at / _by: RI finalised the verdict.
-- 2. public.gs_item_verdicts: per live item line and condition split (G-19 bucket; NULL = a line
--    without a split): qty, allowed_qty + not_allowed_qty = qty, label snapshots (G-18). Written
--    only by the finalise command (permission item_verdicts.create: RI / Super Admin), only while
--    the goods slip is PENDING_TRANSFER_SLIP and needs a verdict.
-- 3. rms_private.gs_verdict_lines(gs) = what must be decided (live lines, physical qty > 0, split
--    per condition); rms_private.gs_verdict_complete(gs) = finalised AND every line has a row with
--    the current qty (a Management post-lock edit that changes a split makes it stale: RI decides
--    again).
-- 4. Gate: a goods slip needing a verdict cannot be put on a transfer slip (insert into
--    transfer_slip_gs) until gs_verdict_complete (DB) - the service checks the same (409).
-- 5. Store analysis (DEC-69/75 kept, Not Allowed fixed by RI): when a store submits its part of a
--    verdict goods slip, per item its current Not Allowed decisions must cover RI's Not Allowed
--    pieces as far as pieces are left to decide (NA >= least(verdict NA, decided)); RI's Not
--    Allowed never becomes Allowed at the store. Later changes (party objections) go through
--    Management (DEC-70/75), which this check does not touch.
-- 6. Permission module item_verdicts (view / create): RI view + create, Management view, Super
--    Admin all (rms_private.apply_offline_workflow_dec92_p2, also called at the end of seed.sql).
-- No guard G-01...G-23 is weakened.
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- 1. goods_slips stamps
-- ---------------------------------------------------------------------------------------------
alter table public.goods_slips
  add column if not exists verdict_required boolean not null default false,
  add column if not exists verdict_finalised_at timestamptz,
  add column if not exists verdict_finalised_by uuid references public.profiles (id) on delete restrict;
alter table public.goods_slips
  add constraint goods_slips_verdict_stamp_pair
    check ((verdict_finalised_at is null) = (verdict_finalised_by is null)),
  add constraint goods_slips_verdict_stamp_needs_required
    check (verdict_finalised_at is null or verdict_required);
create index if not exists goods_slips_verdict_finalised_by_idx
  on public.goods_slips (verdict_finalised_by) where verdict_finalised_by is not null;
comment on column public.goods_slips.verdict_required is
  'DEC-92: a Replacement goods slip locked after 2026-12-18 needs RI''s Allowed / Not Allowed before its transfer slips.';
comment on column public.goods_slips.verdict_finalised_at is
  'DEC-92: when RI finalised the Allowed / Not Allowed verdict (gs_item_verdicts).';

create or replace function rms_private.goods_slips_verdict_stamp()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    -- Set once, at the categorisation lock of a Replacement goods slip; never cleared.
    if new.verdict_required is distinct from old.verdict_required then
      raise exception 'DEC-92: verdict_required is set by the categorisation lock only' using errcode = '42501';
    end if;
    if old.categorisation_locked_at is null and new.categorisation_locked_at is not null
       and new.category_code = 'RO' then
      new.verdict_required := true;
    end if;
  end if;
  return new;
end
$$;
revoke all on function rms_private.goods_slips_verdict_stamp() from public, anon, authenticated;

drop trigger if exists goods_slips_verdict_stamp on public.goods_slips;
create trigger goods_slips_verdict_stamp
  before update on public.goods_slips
  for each row execute function rms_private.goods_slips_verdict_stamp();

-- ---------------------------------------------------------------------------------------------
-- 2. gs_item_verdicts
-- ---------------------------------------------------------------------------------------------
create table public.gs_item_verdicts (
  id                        uuid primary key default gen_random_uuid(),
  gs_id                     uuid not null references public.goods_slips (id) on delete restrict,
  gs_item_id                uuid not null references public.gs_items (id) on delete restrict,
  condition_field_id        uuid references public.item_field_library (id) on delete restrict,
  condition_code_snapshot   text,
  condition_label_snapshot  text,
  qty                       integer not null check (qty > 0),
  allowed_qty               integer not null check (allowed_qty >= 0),
  not_allowed_qty           integer not null check (not_allowed_qty >= 0),
  decided_by                uuid not null default rms_private.current_actor()
                              references public.profiles (id) on delete restrict,
  decided_at                timestamptz not null default now(),
  constraint gs_item_verdicts_split check (allowed_qty + not_allowed_qty = qty),
  constraint gs_item_verdicts_condition_snapshot
    check (condition_field_id is null or condition_code_snapshot is not null)
);
create unique index gs_item_verdicts_line_key
  on public.gs_item_verdicts (gs_item_id, coalesce(condition_field_id, '00000000-0000-0000-0000-000000000000'::uuid));
create index gs_item_verdicts_gs_idx on public.gs_item_verdicts (gs_id);
create index gs_item_verdicts_decided_by_idx on public.gs_item_verdicts (decided_by);
comment on table public.gs_item_verdicts is
  'DEC-92: RI''s Allowed / Not Allowed per goods-slip item and condition split, decided after the categorisation lock and before the transfer slips.';

alter table public.gs_item_verdicts enable row level security;
revoke all on public.gs_item_verdicts from anon, authenticated;
grant select, insert, delete on public.gs_item_verdicts to rms_api;
select rms_private.attach_standard_triggers('public.gs_item_verdicts');

-- What RI must decide: live lines (not removed) with a physical qty, per condition split.
create or replace function rms_private.gs_verdict_lines(p_gs_id uuid)
returns table (gs_item_id uuid, condition_field_id uuid, condition_code text,
               condition_label text, qty integer)
language sql
stable
set search_path = ''
as $$
  select gi.id, b.field_id, b.field_code, b.label_snapshot, b.qty
    from public.gs_items gi
    join public.gs_item_buckets b on b.gs_item_id = gi.id and b.qty > 0
   where gi.gs_id = p_gs_id and gi.removed_at is null and gi.received_qty > 0
  union all
  select gi.id, null::uuid, null::text, null::text, gi.received_qty
    from public.gs_items gi
   where gi.gs_id = p_gs_id and gi.removed_at is null and gi.received_qty > 0
     and not exists (select 1 from public.gs_item_buckets b where b.gs_item_id = gi.id and b.qty > 0)
$$;
revoke all on function rms_private.gs_verdict_lines(uuid) from public, anon, authenticated;
grant execute on function rms_private.gs_verdict_lines(uuid) to rms_api;

create or replace function rms_private.gs_verdict_complete(p_gs_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select g.verdict_finalised_at is not null
     and not exists (
       select 1 from rms_private.gs_verdict_lines(p_gs_id) l
        where not exists (
          select 1 from public.gs_item_verdicts v
           where v.gs_item_id = l.gs_item_id
             and v.condition_field_id is not distinct from l.condition_field_id
             and v.qty = l.qty))
     and not exists (
       select 1 from public.gs_item_verdicts v
        where v.gs_id = p_gs_id
          and not exists (
            select 1 from rms_private.gs_verdict_lines(p_gs_id) l
             where l.gs_item_id = v.gs_item_id
               and l.condition_field_id is not distinct from v.condition_field_id
               and l.qty = v.qty))
    from public.goods_slips g
   where g.id = p_gs_id
$$;
revoke all on function rms_private.gs_verdict_complete(uuid) from public, anon, authenticated;
grant execute on function rms_private.gs_verdict_complete(uuid) to rms_api;

-- Write guard: RI (item_verdicts.create) or Super Admin; the goods slip needs a verdict and waits
-- for its transfer slip; the line is a current line of the goods slip with its current qty.
create or replace function rms_private.gs_item_verdicts_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_actor  uuid := rms_private.current_actor();
  v_gs     record;
  v_row    public.gs_item_verdicts%rowtype;
begin
  v_row := case when tg_op = 'DELETE' then old else new end;
  if tg_op = 'UPDATE' then
    raise exception 'DEC-92: a verdict line is replaced (delete + insert) by the finalise command, never edited'
      using errcode = '42501';
  end if;
  if v_actor is null
     or not (rms_private.user_holds_permission(v_actor, 'item_verdicts', 'create')
             or exists (select 1 from public.profiles p where p.id = v_actor and p.is_super_admin)) then
    raise exception 'DEC-92: only the Intermediate Store RI decides Allowed / Not Allowed' using errcode = '42501';
  end if;
  select g.id, g.gs_no, g.status, g.verdict_required into v_gs
    from public.goods_slips g where g.id = v_row.gs_id;
  if not coalesce(v_gs.verdict_required, false) then
    raise exception 'DEC-92: goods slip % needs no Allowed / Not Allowed verdict', v_gs.gs_no
      using errcode = '23514';
  end if;
  if v_gs.status <> 'PENDING_TRANSFER_SLIP' then
    raise exception 'DEC-92: the verdict of goods slip % is decided while it waits for its transfer slip (status %)',
      v_gs.gs_no, v_gs.status using errcode = '23514';
  end if;
  if exists (select 1 from public.transfer_slip_lines tl
               join public.transfer_slips t on t.id = tl.slip_id
              where tl.gs_item_id = v_row.gs_item_id and tl.is_relevant and t.status <> 'VOIDED') then
    raise exception 'DEC-92: item % is already on a live transfer slip', v_row.gs_item_id using errcode = '23514';
  end if;
  if tg_op = 'INSERT' and not exists (
       select 1 from rms_private.gs_verdict_lines(new.gs_id) l
        where l.gs_item_id = new.gs_item_id
          and l.condition_field_id is not distinct from new.condition_field_id
          and l.qty = new.qty) then
    raise exception 'DEC-92 / G-19: the verdict line must match a current item line and condition split of the goods slip'
      using errcode = '23514';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end
$$;
revoke all on function rms_private.gs_item_verdicts_guard() from public, anon, authenticated;

create trigger gs_item_verdicts_guard
  before insert or update or delete on public.gs_item_verdicts
  for each row execute function rms_private.gs_item_verdicts_guard();

-- The finalise stamp: by RI / Super Admin, only with a complete verdict (checked at commit, after
-- the command wrote its lines in the same transaction); cleared only while waiting for the slip.
create or replace function rms_private.goods_slips_verdict_finalise_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_actor uuid := rms_private.current_actor();
begin
  if new.verdict_finalised_at is not distinct from old.verdict_finalised_at
     and new.verdict_finalised_by is not distinct from old.verdict_finalised_by then
    return new;
  end if;
  if old.status <> 'PENDING_TRANSFER_SLIP' or new.status <> 'PENDING_TRANSFER_SLIP' then
    raise exception 'DEC-92: the verdict of goods slip % is finalised while it waits for its transfer slip', old.gs_no
      using errcode = '23514';
  end if;
  if v_actor is null
     or not (rms_private.user_holds_permission(v_actor, 'item_verdicts', 'create')
             or exists (select 1 from public.profiles p where p.id = v_actor and p.is_super_admin)) then
    raise exception 'DEC-92: only the Intermediate Store RI finalises Allowed / Not Allowed' using errcode = '42501';
  end if;
  return new;
end
$$;
revoke all on function rms_private.goods_slips_verdict_finalise_guard() from public, anon, authenticated;

create trigger goods_slips_verdict_finalise_guard
  before update of verdict_finalised_at, verdict_finalised_by on public.goods_slips
  for each row execute function rms_private.goods_slips_verdict_finalise_guard();

create or replace function rms_private.goods_slips_verdict_finalised_check()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.verdict_finalised_at is not null
     and new.verdict_finalised_at is distinct from old.verdict_finalised_at
     and not rms_private.gs_verdict_complete(new.id) then
    raise exception 'DEC-92: goods slip % has item lines without an Allowed / Not Allowed verdict', new.gs_no
      using errcode = '23514';
  end if;
  return null;
end
$$;
revoke all on function rms_private.goods_slips_verdict_finalised_check() from public, anon, authenticated;

create constraint trigger goods_slips_verdict_finalised_check
  after update of verdict_finalised_at on public.goods_slips
  deferrable initially deferred
  for each row execute function rms_private.goods_slips_verdict_finalised_check();

-- ---------------------------------------------------------------------------------------------
-- 4. Gate: no transfer slip without RI's verdict
-- ---------------------------------------------------------------------------------------------
create or replace function rms_private.transfer_slip_gs_verdict_gate()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_gs record;
begin
  select g.gs_no, g.verdict_required into v_gs from public.goods_slips g where g.id = new.gs_id;
  if coalesce(v_gs.verdict_required, false) and not rms_private.gs_verdict_complete(new.gs_id) then
    raise exception 'VERDICT_NOT_FINALISED: DEC-92: goods slip % has no finalised Allowed / Not Allowed verdict from the Intermediate Store RI; no transfer slip before it',
      v_gs.gs_no using errcode = '23514';
  end if;
  return new;
end
$$;
revoke all on function rms_private.transfer_slip_gs_verdict_gate() from public, anon, authenticated;

create trigger transfer_slip_gs_verdict_gate
  before insert on public.transfer_slip_gs
  for each row execute function rms_private.transfer_slip_gs_verdict_gate();

-- ---------------------------------------------------------------------------------------------
-- 5. Store analysis keeps RI's Not Allowed
-- ---------------------------------------------------------------------------------------------
create or replace function rms_private.gs_store_analysis_verdict_check()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_required boolean;
  v_na_codes text[] := coalesce(
    array(select jsonb_array_elements_text(s.value -> 'not_allowed' -> 'actions')
            from public.system_settings s where s.key = 'store_analysis.verdicts'),
    array['NOT_ALLOWED']);
  r record;
begin
  select verdict_required into v_required from public.goods_slips where id = new.gs_id;
  if not coalesce(v_required, false) then
    return null;
  end if;
  for r in
    select gi.line_no,
           coalesce(sum(a.qty), 0)::int as decided,
           coalesce(sum(a.qty) filter (where a.action_code = any (v_na_codes)), 0)::int as na,
           (select coalesce(sum(v.not_allowed_qty), 0)::int from public.gs_item_verdicts v
             where v.gs_item_id = gi.id) as verdict_na
      from public.gs_items gi
      left join public.rm_item_actions a
             on a.gs_item_id = gi.id and a.is_current and a.round_no = 1
     where gi.gs_id = new.gs_id
       and exists (select 1 from public.transfer_slip_lines tl
                     join public.transfer_slips t on t.id = tl.slip_id
                    where tl.gs_item_id = gi.id and tl.is_relevant and t.status <> 'VOIDED'
                      and tl.belongs_store_id = new.store_id)
     group by gi.id, gi.line_no
  loop
    if r.na < least(r.verdict_na, r.decided) then
      raise exception 'VERDICT_NOT_KEPT: DEC-92: item #% - the Intermediate Store RI decided % pc(s) Not Allowed; the store analysis keeps them Not Allowed (party objections go to Management)',
        r.line_no, r.verdict_na using errcode = '23514';
    end if;
  end loop;
  return null;
end
$$;
revoke all on function rms_private.gs_store_analysis_verdict_check() from public, anon, authenticated;

create constraint trigger gs_store_analysis_verdict_check
  after insert on public.gs_store_analyses
  deferrable initially deferred
  for each row execute function rms_private.gs_store_analysis_verdict_check();

-- ---------------------------------------------------------------------------------------------
-- 6. Permission item_verdicts
-- ---------------------------------------------------------------------------------------------
insert into public.permissions (module_code, action, description)
values
  ('item_verdicts', 'view', 'See the Allowed / Not Allowed verdict of goods slips (DEC-92)'),
  ('item_verdicts', 'create',
   'Decide and finalise Allowed / Not Allowed after the categorisation lock (Intermediate Store RI, DEC-92)')
on conflict (module_code, action) do nothing;

create or replace function rms_private.apply_offline_workflow_dec92_p2()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.role_permissions (role_id, permission_id, scope)
  select r.id, p.id, 'all'
    from public.roles r
    join public.permissions p on p.module_code = 'item_verdicts'
   where (r.code in ('SUPER_ADMIN', 'ISTORE_RI'))
      or (r.code = 'MANAGEMENT' and p.action = 'view')
  on conflict (role_id, permission_id) do nothing;
  return exists (select 1 from public.roles where code = 'ISTORE_RI');
end
$$;
revoke all on function rms_private.apply_offline_workflow_dec92_p2() from public, anon, authenticated;

select rms_private.apply_offline_workflow_dec92_p2();
