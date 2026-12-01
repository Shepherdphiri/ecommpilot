-- Restore the nullable marketplace data contract from
-- 202611300001_production_hardening.sql without inventing unknown values.
do $$
declare
  v_conname text;
begin
  for v_conname in
    select c.conname
    from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_namespace n on n.oid = t.relnamespace
    where n.nspname = 'public'
      and t.relname = 'product_channels'
      and c.contype = 'c'
      and (
        pg_get_constraintdef(c.oid) ~* '(selling_price|unit_cost|msrp|image_count|title_length|attribute_completion_pct|description_chars|review_rating|return_rate_pct|listing_status)'
      )
  loop
    execute format('alter table public.product_channels drop constraint if exists %I', v_conname);
  end loop;
end $$;
alter table public.product_channels
  alter column selling_price drop not null,
  alter column selling_price drop default,
  alter column unit_cost drop not null,
  alter column unit_cost drop default,
  alter column msrp drop not null,
  alter column msrp drop default,
  alter column buy_box_owned drop not null,
  alter column buy_box_owned drop default,
  alter column listing_status drop not null,
  alter column listing_status drop default,
  alter column image_count drop not null,
  alter column image_count drop default,
  alter column title_length drop not null,
  alter column title_length drop default,
  alter column has_brand_attribute drop not null,
  alter column has_brand_attribute drop default,
  alter column has_barcode_gtin drop not null,
  alter column has_barcode_gtin drop default,
  alter column attribute_completion_pct drop not null,
  alter column attribute_completion_pct drop default,
  alter column category_compliant drop not null,
  alter column category_compliant drop default,
  alter column description_chars drop not null,
  alter column description_chars drop default,
  alter column review_rating drop not null,
  alter column review_rating drop default,
  alter column return_rate_pct drop not null,
  alter column return_rate_pct drop default;
alter table public.product_channels
  add constraint product_channels_selling_price_null_check check (selling_price is null or selling_price > 0),
  add constraint product_channels_unit_cost_null_check check (unit_cost is null or unit_cost >= 0),
  add constraint product_channels_msrp_null_check check (msrp is null or msrp >= 0),
  add constraint product_channels_listing_status_null_check check (
    listing_status is null or listing_status in ('active', 'non_buyable', 'suppressed', 'draft', 'out_of_stock')
  ),
  add constraint product_channels_image_count_null_check check (image_count is null or image_count >= 0),
  add constraint product_channels_title_length_null_check check (title_length is null or title_length >= 0),
  add constraint product_channels_attr_pct_null_check check (
    attribute_completion_pct is null or (attribute_completion_pct between 0 and 100)
  ),
  add constraint product_channels_desc_chars_null_check check (description_chars is null or description_chars >= 0),
  add constraint product_channels_rating_null_check check (
    review_rating is null or (review_rating >= 1 and review_rating <= 5)
  ),
  add constraint product_channels_return_rate_null_check check (
    return_rate_pct is null or (return_rate_pct >= 0 and return_rate_pct <= 100)
  );
alter table public.inventory_snapshots
  drop column if exists available_inventory,
  drop column if exists days_cover;
do $$
declare
  v_conname text;
begin
  for v_conname in
    select c.conname
    from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_namespace n on n.oid = t.relnamespace
    where n.nspname = 'public'
      and t.relname = 'inventory_snapshots'
      and c.contype = 'c'
      and (
        pg_get_constraintdef(c.oid) ~* '(stock_on_hand|reserved_stock|inbound_stock|recommended_reorder_qty|lead_time_days|daily_velocity|units_sold_30d|po_fill_rate_pct|chargeback_risk_amount|dispatch_sla_breach_pct|sync_latency_minutes)'
      )
  loop
    execute format('alter table public.inventory_snapshots drop constraint if exists %I', v_conname);
  end loop;
end $$;
alter table public.inventory_snapshots
  alter column stock_on_hand drop not null,
  alter column stock_on_hand drop default,
  alter column reserved_stock drop not null,
  alter column reserved_stock drop default,
  alter column inbound_stock drop not null,
  alter column inbound_stock drop default,
  alter column recommended_reorder_qty drop not null,
  alter column recommended_reorder_qty drop default,
  alter column lead_time_days drop not null,
  alter column lead_time_days drop default,
  alter column daily_velocity drop not null,
  alter column daily_velocity drop default,
  alter column velocity_change_14d_pct drop not null,
  alter column velocity_change_14d_pct drop default,
  alter column units_sold_30d drop not null,
  alter column units_sold_30d drop default,
  alter column po_fill_rate_pct drop not null,
  alter column po_fill_rate_pct drop default,
  alter column asn_compliance_ok drop not null,
  alter column asn_compliance_ok drop default,
  alter column chargeback_risk_amount drop not null,
  alter column chargeback_risk_amount drop default,
  alter column dispatch_sla_breach_pct drop not null,
  alter column dispatch_sla_breach_pct drop default,
  alter column sync_latency_minutes drop not null,
  alter column sync_latency_minutes drop default;
alter table public.inventory_snapshots
  add constraint inventory_snapshots_stock_null_check check (stock_on_hand is null or stock_on_hand >= 0),
  add constraint inventory_snapshots_reserved_null_check check (reserved_stock is null or reserved_stock >= 0),
  add constraint inventory_snapshots_inbound_null_check check (inbound_stock is null or inbound_stock >= 0),
  add constraint inventory_snapshots_reorder_null_check check (recommended_reorder_qty is null or recommended_reorder_qty >= 0),
  add constraint inventory_snapshots_lead_time_null_check check (lead_time_days is null or lead_time_days > 0),
  add constraint inventory_snapshots_velocity_null_check check (daily_velocity is null or daily_velocity >= 0),
  add constraint inventory_snapshots_sold30_null_check check (units_sold_30d is null or units_sold_30d >= 0),
  add constraint inventory_snapshots_pofill_null_check check (po_fill_rate_pct is null or (po_fill_rate_pct between 0 and 100)),
  add constraint inventory_snapshots_chargeback_null_check check (chargeback_risk_amount is null or chargeback_risk_amount >= 0),
  add constraint inventory_snapshots_sla_null_check check (
    dispatch_sla_breach_pct is null or (dispatch_sla_breach_pct >= 0 and dispatch_sla_breach_pct <= 100)
  ),
  add constraint inventory_snapshots_latency_null_check check (sync_latency_minutes is null or sync_latency_minutes >= 0),
  add column available_inventory integer generated always as (
    case
      when stock_on_hand is null then null
      else greatest(0, stock_on_hand + coalesce(inbound_stock, 0) - coalesce(reserved_stock, 0))
    end
  ) stored,
  add column days_cover numeric(10,1) generated always as (
    case
      when stock_on_hand is null or daily_velocity is null then null
      when daily_velocity > 0 then round((greatest(0, stock_on_hand + coalesce(inbound_stock, 0) - coalesce(reserved_stock, 0)))::numeric / daily_velocity, 1)
      else 999.0
    end
  ) stored;
