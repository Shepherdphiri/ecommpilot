create or replace function public.get_sales_history_trend(
  p_workspace_id uuid,
  p_days integer default 180
)
returns table (
  sale_date date,
  gross_revenue numeric,
  units_sold bigint,
  sku_count bigint
)
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select
    sh.sale_date,
    sum(sh.gross_revenue)::numeric as gross_revenue,
    sum(sh.units_sold)::bigint as units_sold,
    count(distinct sh.product_channel_id)::bigint as sku_count
  from public.sales_history as sh
  where sh.workspace_id = p_workspace_id
    and sh.sale_date >= current_date - least(365, greatest(coalesce(p_days, 180), 1))
    and sh.sale_date <= current_date
  group by sh.sale_date
  order by sh.sale_date asc;
$$;

revoke all on function public.get_sales_history_trend(uuid, integer) from public;
grant execute on function public.get_sales_history_trend(uuid, integer) to authenticated;
