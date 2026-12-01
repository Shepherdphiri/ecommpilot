-- Restore the KPI rollup RPC if migration history is present but the function is absent.
create or replace function public.rebuild_workspace_kpis_from_db(p_workspace_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_today date := current_date;
  v_month_start timestamptz := date_trunc('month', now());
  v_rev_risk numeric(14,2) := 0;
  v_margin_risk numeric(14,2) := 0;
  v_rec_margin numeric(14,2) := 0;
  v_cap_trapped numeric(14,2) := 0;
  v_storage_exp numeric(14,2) := 0;
  v_return_exp numeric(14,2) := 0;
  v_crit_count integer := 0;
  v_high_count integer := 0;
  v_verified_month numeric(14,2) := 0;
  v_acc_rate numeric(5,2) := 0;
  v_rec_acc numeric(5,2) := 0;
  v_channels text[] := array['shopify', 'takealot', 'amazon_sp', 'amazon_vendor', 'makro', 'leroy_merlin'];
  v_ch text;
begin
  if auth.role() <> 'service_role' and not public.is_workspace_member(p_workspace_id) then
    raise exception 'Forbidden: not an active member of this workspace';
  end if;

  with active_recs as (
    select
      r.channel,
      r.sku,
      r.estimated_revenue_at_risk_14d,
      r.estimated_net_margin_risk_14d,
      r.estimated_recoverable_margin_14d,
      r.working_capital_trapped,
      r.storage_fee_exposure,
      r.return_cost_exposure_14d,
      i.severity
    from public.recommendations r
    join public.issues i on i.id = r.issue_id
    left join public.tasks t on t.recommendation_id = r.id and t.workspace_id = r.workspace_id
    where r.workspace_id = p_workspace_id
      and r.lifecycle_status not in ('rejected', 'implemented', 'verified')
      and i.status not in ('resolved', 'dismissed')
      and coalesce(t.status, 'Open') not in ('Resolved', 'Cancelled')
  ),
  sku_dedup as (
    select
      channel,
      sku,
      max(estimated_revenue_at_risk_14d) as rev_risk,
      max(estimated_net_margin_risk_14d) as margin_risk,
      max(estimated_recoverable_margin_14d) as rec_margin,
      max(working_capital_trapped) as cap_trapped,
      max(storage_fee_exposure) as storage_exp,
      max(return_cost_exposure_14d) as return_exp
    from active_recs
    group by channel, sku
  )
  select
    coalesce(sum(rev_risk), 0),
    coalesce(sum(margin_risk), 0),
    coalesce(sum(rec_margin), 0),
    coalesce(sum(cap_trapped), 0),
    coalesce(sum(storage_exp), 0),
    coalesce(sum(return_exp), 0)
  into v_rev_risk, v_margin_risk, v_rec_margin, v_cap_trapped, v_storage_exp, v_return_exp
  from sku_dedup;

  select
    count(*) filter (where i.severity = 'critical'),
    count(*) filter (where i.severity = 'high')
  into v_crit_count, v_high_count
  from public.recommendations r
  join public.issues i on i.id = r.issue_id
  left join public.tasks t on t.recommendation_id = r.id and t.workspace_id = r.workspace_id
  where r.workspace_id = p_workspace_id
    and r.lifecycle_status not in ('rejected', 'implemented', 'verified')
    and i.status not in ('resolved', 'dismissed')
    and coalesce(t.status, 'Open') not in ('Resolved', 'Cancelled');

  insert into public.revenue_risk_analysis (
    workspace_id, channel, analysis_date,
    revenue_at_risk_14d, net_margin_risk_14d,
    working_capital_trapped, storage_fee_exposure, return_cost_exposure_14d,
    open_critical_issues, open_high_issues
  )
  values (
    p_workspace_id, 'all', v_today,
    v_rev_risk, v_margin_risk,
    v_cap_trapped, v_storage_exp, v_return_exp,
    v_crit_count, v_high_count
  )
  on conflict (workspace_id, channel, analysis_date) do update
    set revenue_at_risk_14d = excluded.revenue_at_risk_14d,
        net_margin_risk_14d = excluded.net_margin_risk_14d,
        working_capital_trapped = excluded.working_capital_trapped,
        storage_fee_exposure = excluded.storage_fee_exposure,
        return_cost_exposure_14d = excluded.return_cost_exposure_14d,
        open_critical_issues = excluded.open_critical_issues,
        open_high_issues = excluded.open_high_issues;

  foreach v_ch in array v_channels loop
    with ch_recs as (
      select
        r.sku,
        r.estimated_revenue_at_risk_14d,
        r.estimated_net_margin_risk_14d,
        r.working_capital_trapped,
        r.storage_fee_exposure,
        r.return_cost_exposure_14d,
        i.severity
      from public.recommendations r
      join public.issues i on i.id = r.issue_id
      left join public.tasks t on t.recommendation_id = r.id and t.workspace_id = r.workspace_id
      where r.workspace_id = p_workspace_id
        and r.channel = v_ch
        and r.lifecycle_status not in ('rejected', 'implemented', 'verified')
        and i.status not in ('resolved', 'dismissed')
        and coalesce(t.status, 'Open') not in ('Resolved', 'Cancelled')
    ),
    ch_dedup as (
      select
        sku,
        max(estimated_revenue_at_risk_14d) as rev_risk,
        max(estimated_net_margin_risk_14d) as margin_risk,
        max(working_capital_trapped) as cap_trapped,
        max(storage_fee_exposure) as storage_exp,
        max(return_cost_exposure_14d) as return_exp
      from ch_recs
      group by sku
    )
    insert into public.revenue_risk_analysis (
      workspace_id, channel, analysis_date,
      revenue_at_risk_14d, net_margin_risk_14d,
      working_capital_trapped, storage_fee_exposure, return_cost_exposure_14d,
      open_critical_issues, open_high_issues
    )
    values (
      p_workspace_id,
      v_ch,
      v_today,
      coalesce((select sum(rev_risk) from ch_dedup), 0),
      coalesce((select sum(margin_risk) from ch_dedup), 0),
      coalesce((select sum(cap_trapped) from ch_dedup), 0),
      coalesce((select sum(storage_exp) from ch_dedup), 0),
      coalesce((select sum(return_exp) from ch_dedup), 0),
      coalesce((select count(*) from ch_recs where severity = 'critical'), 0),
      coalesce((select count(*) from ch_recs where severity = 'high'), 0)
    )
    on conflict (workspace_id, channel, analysis_date) do update
      set revenue_at_risk_14d = excluded.revenue_at_risk_14d,
          net_margin_risk_14d = excluded.net_margin_risk_14d,
          working_capital_trapped = excluded.working_capital_trapped,
          storage_fee_exposure = excluded.storage_fee_exposure,
          return_cost_exposure_14d = excluded.return_cost_exposure_14d,
          open_critical_issues = excluded.open_critical_issues,
          open_high_issues = excluded.open_high_issues;
  end loop;

  select coalesce(sum(recovered_revenue), 0)
  into v_verified_month
  from public.resolution_history
  where workspace_id = p_workspace_id
    and status = 'verified'
    and resolved_at >= v_month_start;

  with rec_counts as (
    select
      count(*) filter (where lifecycle_status in ('accepted', 'implemented', 'verified')) as acc_cnt,
      count(*) filter (where lifecycle_status = 'rejected') as rej_cnt,
      coalesce(sum(estimated_recoverable_margin_14d) filter (where lifecycle_status = 'verified'), 0) as pred_ver,
      coalesce(sum(verified_revenue_recovered) filter (where lifecycle_status = 'verified'), 0) as act_ver
    from public.recommendations
    where workspace_id = p_workspace_id
  )
  select
    case when (acc_cnt + rej_cnt) > 0 then round((acc_cnt::numeric / (acc_cnt + rej_cnt)) * 100, 2) else 0 end,
    case when pred_ver > 0 then round((act_ver / pred_ver) * 100, 2) else 0 end
  into v_acc_rate, v_rec_acc
  from rec_counts;

  insert into public.revenue_recovery_analysis (
    workspace_id, analysis_date,
    recoverable_margin_14d, verified_recovered_month,
    acceptance_rate_pct, recovery_accuracy_pct
  )
  values (
    p_workspace_id, v_today,
    v_rec_margin, v_verified_month,
    v_acc_rate, v_rec_acc
  )
  on conflict (workspace_id, analysis_date) do update
    set recoverable_margin_14d = excluded.recoverable_margin_14d,
        verified_recovered_month = excluded.verified_recovered_month,
        acceptance_rate_pct = excluded.acceptance_rate_pct,
        recovery_accuracy_pct = excluded.recovery_accuracy_pct;

  return jsonb_build_object(
    'ok', true,
    'revenueAtRisk14d', v_rev_risk,
    'netMarginRisk14d', v_margin_risk,
    'recoverableMargin14d', v_rec_margin,
    'verifiedRecoveredMonth', v_verified_month
  );
end;
$$;
revoke all on function public.rebuild_workspace_kpis_from_db(uuid) from public;
grant execute on function public.rebuild_workspace_kpis_from_db(uuid) to authenticated, service_role;
notify pgrst, 'reload schema';
