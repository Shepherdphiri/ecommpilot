-- Restore missing-cost semantics from 202611300001; null means cost is unknown, not zero.
alter table public.products
  alter column base_unit_cost drop not null,
  alter column base_unit_cost drop default;
alter table public.product_channels
  alter column unit_cost drop not null,
  alter column unit_cost drop default;
