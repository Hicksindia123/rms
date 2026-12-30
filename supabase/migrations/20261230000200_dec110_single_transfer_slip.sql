-- =============================================================================================
-- DEC-110 (user request 2026-12-30): ONE Transfer Slip per generation for both Intermediate Stores
-- (RI, and User 2 for Oval / Prismatic / Digital). Each store still receives only its own goods.
--
-- A row of transfer_slips stays the part of ONE store (its own custody transfer G-09, its own
-- acknowledgement DEC-66). The parts of one generation share sheet_no, the number on the paper:
--   sheet TS/2026-27/0001 -> parts TS/2026-27/0001/RI and TS/2026-27/0001/DT.
-- Slips generated before this change keep their number (sheet_no = slip_no). No guard changes.
-- =============================================================================================
alter table public.transfer_slips add column sheet_no text;
update public.transfer_slips set sheet_no = slip_no where sheet_no is null;
alter table public.transfer_slips alter column sheet_no set not null;
alter table public.transfer_slips add constraint transfer_slips_sheet_store unique (sheet_no, store_id);
comment on column public.transfer_slips.sheet_no is
  'DEC-110: number of the one printed Transfer Slip; the parts (one per Intermediate Store) share it.';

create or replace function rms_private.transfer_slips_sheet_guard()
returns trigger language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.sheet_no := coalesce(nullif(btrim(new.sheet_no), ''), new.slip_no);
  elsif new.sheet_no is distinct from old.sheet_no then
    raise exception 'DEC-110: the number of a transfer slip is immutable' using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function rms_private.transfer_slips_sheet_guard() from public, anon, authenticated;
create trigger transfer_slips_sheet_guard before insert or update on public.transfer_slips
  for each row execute function rms_private.transfer_slips_sheet_guard();

-- One counter for the slip instead of one per store (an admin's own pattern is kept).
update public.number_series
   set prefix = 'TS', pattern = '{PREFIX}/{FY}/{SEQ:4}', name = 'Transfer Slip (both Intermediate Stores)'
 where code = 'TRANSFER_SLIP' and prefix = 'TRF' and pattern = '{PREFIX}/{STORE}/{FY}/{SEQ:4}';

-- Footer of the paper: a published template is immutable (G-18), so a new version replaces it.
do $$
declare
  v_tpl record;
  v_layout jsonb;
begin
  select id, name, coalesce(snapshot, layout) as layout into v_tpl
    from public.print_templates where code = 'TRANSFER_SLIP' and status = 'PUBLISHED';
  if found then
    v_layout := v_tpl.layout || jsonb_build_object('footer_text',
      'One slip for both Intermediate Stores. Each store receives and signs only for its own items.');
    update public.print_templates set status = 'RETIRED' where id = v_tpl.id;
    insert into public.print_templates (code, name, version_no, layout, status, snapshot, published_at)
    values ('TRANSFER_SLIP', v_tpl.name, (select max(version_no) + 1 from public.print_templates where code = 'TRANSFER_SLIP'),
            v_layout, 'PUBLISHED', v_layout, now());
  end if;
end $$;
