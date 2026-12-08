-- =============================================================================================
-- DEC-82 (user request 2026-12-08): Admin screen for the received-back heads
-- (department_outcome_heads, AMD-14 / DEC-43 / DEC-77 / DEC-78 / DEC-81).
--
-- The admin edits label, description, sort order, active and the flags (wastage, back to
-- routing, forces Not Allowed, requires weight) and limits a head to categories / sub-categories
-- (department_outcome_head_categories). Receipt lines keep their own snapshots of code, label and
-- flags (G-18), so a change only affects future receipts. Heads are never deleted (receipts
-- reference them; deactivate instead).
--
-- G-18: the CODE of a head is immutable once created (logic and reports key off codes, rule e).
-- Enforced here and in the service (the API has no code field on update).
-- =============================================================================================

create or replace function rms_private.department_outcome_heads_code_immutable()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.code is distinct from old.code then
    raise exception 'G-18: received-back head code % is immutable', old.code using errcode = '42501';
  end if;
  return new;
end
$$;
revoke all on function rms_private.department_outcome_heads_code_immutable() from public, anon, authenticated;

create trigger department_outcome_heads_code_immutable
  before update of code on public.department_outcome_heads
  for each row execute function rms_private.department_outcome_heads_code_immutable();
