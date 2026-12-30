-- =============================================================================================
-- DEC-111 (user request 2026-12-30): only OUR products (picked from the product list at the gate)
-- are issued to the Technician. A different product stays with the E-Commerce Executive, who raises
-- the platform ticket for it. Changes the DEC-109 rule "every return of the date is handed over".
--
-- * The unit is the item: an order with our product and a different one joins the handover with our
--   pieces only.
-- * An order with nothing of ours never joins a handover and never holds the adjustment of its date.
-- * Drafts still block the whole date.
-- =============================================================================================

-- Pieces of ours on a return.
create or replace function rms_private.ecom_our_qty(p_return_id uuid)
returns integer language sql stable set search_path = ''
as $$
  select coalesce(sum(i.qty), 0)::integer from public.ecommerce_return_items i
   where i.return_id = p_return_id and i.product_id is not null
$$;
revoke all on function rms_private.ecom_our_qty(uuid) from public, anon, authenticated;
grant execute on function rms_private.ecom_our_qty(uuid) to rms_api;

create or replace function rms_private.ecom_date_items(p_date date)
returns table (product_id uuid, product_code text, product_name text, platform_qty jsonb, qty integer)
language sql stable set search_path = ''
as $$
  with per_platform as (
    select i.product_id, r.platform_label, max(i.product_code_snapshot) as code,
           max(i.product_name_snapshot) as name, sum(i.qty)::integer as qty
      from public.ecommerce_returns r
      join public.ecommerce_return_items i on i.return_id = r.id
     where r.entry_date = p_date and r.unboxed_at is null and r.status not in ('DRAFT', 'VOIDED')
       and (r.status <> 'CLOSED' or r.handover_id is not null)
       and i.product_id is not null
     group by i.product_id, r.platform_label)
  select p.product_id, max(p.code), max(p.name), jsonb_object_agg(p.platform_label, p.qty), sum(p.qty)::integer
    from per_platform p group by p.product_id
$$;

create or replace function rms_private.ecom_date_open(p_date date)
returns table (drafts integer, unanswered integer, cn_open integer)
language sql stable set search_path = ''
as $$
  select (count(*) filter (where r.status = 'DRAFT'))::integer,
         (count(*) filter (where r.status in ('IN_CHECKING', 'PENDING_TICKET', 'TICKET_RAISED')
            and rms_private.ecom_our_qty(r.id) > 0))::integer,
         (count(*) filter (where r.status = 'PENDING_UNBOXING' and rms_private.ecom_our_qty(r.id) > 0
            and rms_private.ecom_refund_qty(r.id) > 0
            and not exists (select 1 from public.ecommerce_refund_credit_notes c where c.return_id = r.id)))::integer
    from public.ecommerce_returns r where r.entry_date = p_date and r.unboxed_at is null
$$;

-- Guards: a different product is never an item of a handover, a return without ours never joins one.
alter table public.ecommerce_handover_lines alter column product_id set not null;

create or replace function rms_private.ecommerce_returns_ours_only()
returns trigger language plpgsql set search_path = ''
as $$
begin
  if rms_private.ecom_our_qty(new.id) = 0 then
    raise exception 'ECOM_NOT_OUR_PRODUCT: return % has no product of ours; it stays with the E-Commerce Executive', new.return_no
      using errcode = '23514';
  end if;
  return new;
end $$;
revoke all on function rms_private.ecommerce_returns_ours_only() from public, anon, authenticated;
create trigger ecommerce_returns_ours_only before update of handover_id on public.ecommerce_returns
  for each row when (new.handover_id is not null and new.handover_id is distinct from old.handover_id)
  execute function rms_private.ecommerce_returns_ours_only();

create or replace function rms_private.ecommerce_handovers_whole_date()
returns trigger language plpgsql set search_path = ''
as $$
begin
  if exists (select 1 from public.ecommerce_returns r
              where r.entry_date = new.entry_date and r.unboxed_at is null
                and (r.status = 'DRAFT'
                     or (r.status not in ('VOIDED', 'CLOSED') and r.handover_id is distinct from new.id
                         and rms_private.ecom_our_qty(r.id) > 0)))
     or new.orders is distinct from (select count(*)::integer from public.ecommerce_returns r where r.handover_id = new.id)
     or new.qty is distinct from (select sum(rms_private.ecom_our_qty(r.id))::integer from public.ecommerce_returns r where r.handover_id = new.id)
     or exists (
       (select i.product_id, i.platform_qty, i.qty from rms_private.ecom_date_items(new.entry_date) i
        except all
        select l.product_id, l.platform_qty, l.qty from public.ecommerce_handover_lines l where l.handover_id = new.id)
       union all
       (select l.product_id, l.platform_qty, l.qty from public.ecommerce_handover_lines l where l.handover_id = new.id
        except all
        select i.product_id, i.platform_qty, i.qty from rms_private.ecom_date_items(new.entry_date) i)) then
    raise exception 'ECOM_HANDOVER_INCOMPLETE: a handover holds all our products of its date' using errcode = '23514';
  end if;
  return null;
end $$;
