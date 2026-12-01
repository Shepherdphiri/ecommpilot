-- Restore the War Room RPC if migration history is present but the function is absent.
create or replace function public.get_war_room_page(
  p_workspace_id uuid,
  p_page integer default 1,
  p_page_size integer default 100,
  p_channel text default null,
  p_severity text default null,
  p_category text default null,
  p_search text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_page integer := greatest(1, coalesce(p_page, 1));
  v_page_size integer := least(250, greatest(1, coalesce(p_page_size, 100)));
  v_offset integer := (v_page - 1) * v_page_size;
  v_search text := nullif(lower(trim(coalesce(p_search, ''))), '');
  v_channel text := nullif(trim(coalesce(p_channel, '')), '');
  v_severity text := nullif(trim(coalesce(p_severity, '')), '');
  v_category text := nullif(trim(coalesce(p_category, '')), '');
  v_total_decisions integer := 0;
  v_total_tasks integer := 0;
  v_decisions jsonb := '[]'::jsonb;
  v_tasks jsonb := '[]'::jsonb;
  v_kpis jsonb;
begin
  if auth.role() <> 'service_role' and not public.is_workspace_member(p_workspace_id) then
    raise exception 'Forbidden: not an active member of this workspace';
  end if;

  with filtered_decisions as (
    select
      r.decision_key,
      r.sku,
      i.product_title,
      r.channel,
      r.category,
      i.severity,
      r.priority_rank,
      r.priority_score,
      i.title as issue_title,
      i.root_cause,
      r.recommended_action,
      r.owner_role,
      r.due_date,
      r.expected_result,
      r.estimated_revenue_at_risk_14d,
      r.estimated_net_margin_risk_14d,
      r.estimated_recoverable_margin_14d,
      r.working_capital_trapped,
      r.storage_fee_exposure,
      r.return_cost_exposure_14d,
      r.confidence_score,
      r.unit_economics,
      r.safety_blocked_price_cut,
      r.suggested_target_price,
      r.suggested_reorder_units,
      r.transfer_qty,
      r.transfer_from_channel,
      r.transfer_from_sku,
      i.root_cause_metrics,
      r.action_type,
      i.detected_at,
      r.lifecycle_status,
      r.calibration_adjustment_pct,
      ta.data_used,
      ta.rule_triggered,
      ta.calculation,
      ta.confidence_basis,
      ta.if_do_nothing,
      ta.if_act,
      t.playbook
    from public.recommendations r
    join public.issues i on i.id = r.issue_id
    left join public.trust_audits ta on ta.recommendation_id = r.id
    left join public.tasks t on t.recommendation_id = r.id and t.workspace_id = r.workspace_id
    where r.workspace_id = p_workspace_id
      and r.lifecycle_status not in ('rejected', 'implemented', 'verified')
      and i.status not in ('resolved', 'dismissed')
      and coalesce(t.status, 'Open') not in ('Resolved', 'Cancelled')
      and (v_channel is null or v_channel = 'all' or r.channel = v_channel)
      and (v_severity is null or v_severity = 'all' or i.severity = v_severity)
      and (v_category is null or v_category = 'all' or r.category = v_category)
      and (
        v_search is null
        or lower(r.sku) like '%' || v_search || '%'
        or lower(i.product_title) like '%' || v_search || '%'
        or lower(i.title) like '%' || v_search || '%'
      )
  )
  select
    count(*)::integer,
    coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', fd.decision_key,
        'sku', fd.sku,
        'productTitle', fd.product_title,
        'channel', fd.channel,
        'category', fd.category,
        'severity', fd.severity,
        'priorityRank', fd.priority_rank,
        'priorityScore', fd.priority_score,
        'issue', fd.issue_title,
        'whyItHappened', fd.root_cause,
        'whatMustBeDone', fd.recommended_action,
        'whoShouldDoIt', fd.owner_role,
        'whenItShouldBeDone', fd.due_date,
        'expectedResult', fd.expected_result,
        'estimatedRevenueAtRisk', fd.estimated_revenue_at_risk_14d,
        'estimatedNetMarginRisk14d', fd.estimated_net_margin_risk_14d,
        'estimatedRecoverableRevenue', fd.estimated_recoverable_margin_14d,
        'estimatedRecoverableMargin', fd.estimated_recoverable_margin_14d,
        'workingCapitalTrapped', fd.working_capital_trapped,
        'storageFeeExposure', fd.storage_fee_exposure,
        'returnCostExposure', fd.return_cost_exposure_14d,
        'confidenceScore', fd.confidence_score,
        'unitEconomics', coalesce(fd.unit_economics, '{}'::jsonb),
        'safetyBlockedPriceCut', fd.safety_blocked_price_cut,
        'suggestedTargetPrice', fd.suggested_target_price,
        'suggestedReorderUnits', fd.suggested_reorder_units,
        'transferQty', fd.transfer_qty,
        'transferFromChannel', fd.transfer_from_channel,
        'transferFromSku', fd.transfer_from_sku,
        'rootCauseMetrics', coalesce(fd.root_cause_metrics, '[]'::jsonb),
        'actionType', fd.action_type,
        'detectedAt', fd.detected_at,
        'lifecycleStatus', fd.lifecycle_status,
        'calibrationAdjustmentPct', fd.calibration_adjustment_pct,
        'trustAudit', jsonb_build_object(
          'dataUsed', coalesce(fd.data_used, ''),
          'ruleTriggered', coalesce(fd.rule_triggered, ''),
          'calculation', coalesce(fd.calculation, ''),
          'confidence', coalesce(fd.confidence_basis, ''),
          'ifDoNothing', coalesce(fd.if_do_nothing, ''),
          'ifAct', coalesce(fd.if_act, '')
        ),
        'playbook', coalesce(fd.playbook, '{}'::jsonb)
      ))
      from (
        select *
        from filtered_decisions
        order by priority_score desc, estimated_net_margin_risk_14d desc, decision_key asc
        limit v_page_size offset v_offset
      ) fd
    ), '[]'::jsonb)
  into v_total_decisions, v_decisions
  from filtered_decisions;

  with filtered_tasks as (
    select
      t.task_code,
      r.decision_key,
      t.sku,
      t.product_title,
      i.title as issue_title,
      i.root_cause,
      t.channel,
      t.category,
      r.action_type,
      t.priority,
      r.estimated_revenue_at_risk_14d,
      r.estimated_net_margin_risk_14d,
      r.estimated_recoverable_margin_14d,
      r.confidence_score,
      t.assigned_role,
      t.due_date,
      t.status,
      r.recommended_action,
      r.expected_result,
      t.playbook,
      t.notes,
      t.evidence_file_name,
      t.created_at,
      t.resolved_at,
      t.resolution_time_hours,
      t.recovered_revenue_actual
    from public.tasks t
    join public.issues i on i.id = t.issue_id
    join public.recommendations r on r.id = t.recommendation_id
    where t.workspace_id = p_workspace_id
      and (v_channel is null or v_channel = 'all' or t.channel = v_channel)
      and (v_severity is null or v_severity = 'all' or t.priority = v_severity)
      and (v_category is null or v_category = 'all' or t.category = v_category)
      and (
        v_search is null
        or lower(t.sku) like '%' || v_search || '%'
        or lower(t.product_title) like '%' || v_search || '%'
        or lower(i.title) like '%' || v_search || '%'
      )
  )
  select
    count(*)::integer,
    coalesce((
      select jsonb_agg(jsonb_build_object(
        'taskId', ft.task_code,
        'decisionId', ft.decision_key,
        'sku', ft.sku,
        'productTitle', ft.product_title,
        'issue', ft.issue_title,
        'whyItHappened', ft.root_cause,
        'platform', ft.channel,
        'category', ft.category,
        'actionType', ft.action_type,
        'priority', ft.priority,
        'revenueImpact', ft.estimated_revenue_at_risk_14d,
        'netMarginRisk14d', ft.estimated_net_margin_risk_14d,
        'recoverableRevenue', ft.estimated_recoverable_margin_14d,
        'confidenceScore', ft.confidence_score,
        'assignedTo', ft.assigned_role,
        'dueDate', ft.due_date,
        'status', ft.status,
        'whatMustBeDone', ft.recommended_action,
        'expectedResult', ft.expected_result,
        'playbook', ft.playbook,
        'notes', ft.notes,
        'evidenceFileName', ft.evidence_file_name,
        'createdAt', ft.created_at,
        'resolvedAt', ft.resolved_at,
        'resolutionTimeHours', ft.resolution_time_hours,
        'recoveredRevenueActual', ft.recovered_revenue_actual
      ))
      from (
        select *
        from filtered_tasks
        order by
          case when status in ('Resolved', 'Cancelled') then 1 else 0 end asc,
          estimated_recoverable_margin_14d desc,
          task_code asc
        limit v_page_size offset v_offset
      ) ft
    ), '[]'::jsonb)
  into v_total_tasks, v_tasks
  from filtered_tasks;

  select jsonb_build_object(
    'revenueAtRisk', coalesce(rra.revenue_at_risk_14d, 0),
    'netMarginRisk14d', coalesce(rra.net_margin_risk_14d, 0),
    'workingCapitalTrapped', coalesce(rra.working_capital_trapped, 0),
    'storageFeeExposure', coalesce(rra.storage_fee_exposure, 0),
    'returnCostExposure', coalesce(rra.return_cost_exposure_14d, 0),
    'criticalIssuesCount', coalesce(rra.open_critical_issues, 0),
    'highIssuesCount', coalesce(rra.open_high_issues, 0),
    'revenueRecoverable', coalesce(rec.recoverable_margin_14d, 0),
    'revenueRecoveredThisMonth', coalesce(rec.verified_recovered_month, 0)
  )
  into v_kpis
  from public.revenue_risk_analysis rra
  left join public.revenue_recovery_analysis rec
    on rec.workspace_id = rra.workspace_id and rec.analysis_date = rra.analysis_date
  where rra.workspace_id = p_workspace_id
    and rra.channel = coalesce(nullif(v_channel, ''), 'all')
  order by rra.analysis_date desc
  limit 1;

  return jsonb_build_object(
    'page', v_page,
    'pageSize', v_page_size,
    'totalDecisions', v_total_decisions,
    'totalTasks', v_total_tasks,
    'decisions', v_decisions,
    'tasks', v_tasks,
    'kpis', coalesce(v_kpis, '{}'::jsonb)
  );
end;
$$;
revoke all on function public.get_war_room_page(uuid, integer, integer, text, text, text, text) from public;
grant execute on function public.get_war_room_page(uuid, integer, integer, text, text, text, text) to authenticated, service_role;
notify pgrst, 'reload schema';
