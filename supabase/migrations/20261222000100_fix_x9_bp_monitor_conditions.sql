-- Fix: X-9 BLOOD PRESSURE MONITOR categorisation list (user request 2026-12-22).
--
-- The DEC-87 catalogue load (20261212000100, from items.xlsx) gave this one BP monitor a
-- PRODUCT-scope CATEGORISATION override with the mercury-thermometer set (Good, Inner Broken,
-- Body Broken, Wastage, Old Model). Every other Digital BP Monitor uses the sub-category list
-- (Dirty/Scratched, Visually Ok, New Pcs Packed, Damaged, Old Model).
--
-- Removing the product-scope CATEGORISATION rows lets the resolver (narrowest scope wins) fall
-- back to the Digital BP Monitors sub-category list. Only this product's CATEGORISATION rows are
-- touched; the item-field profile version is bumped by the existing deferred trigger, so goods
-- slips recorded under the older version keep their snapshot (G-18). Idempotent: a database
-- without the product or without the override is left unchanged.

delete from public.item_field_assignments a
 using public.products p, public.product_subcategories s
 where a.scope_type = 'PRODUCT'
   and a.field_group = 'CATEGORISATION'
   and a.product_id = p.id
   and p.subcategory_id = s.id
   and s.code = 'DIGITAL_BP_MONITORS'
   and p.name = 'X-9 BLOOD PRESSURE MONITOR';
