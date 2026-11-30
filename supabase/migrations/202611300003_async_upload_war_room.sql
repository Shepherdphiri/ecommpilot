-- ============================================================================
-- EcomPilot AI - Async Upload & Incremental War Room Optimization (2026-11-30)
-- ============================================================================
-- Solves Edge Function CPU Time Exceeded (546) on 500 - 5,000+ SKU uploads by:
--   1. Decoupling upload ingestion from War Room regeneration via workspace_analysis_jobs.
--   2. Adding affected-SKU composite indexes for products, issues, recommendations, tasks, orders.
--   3. Adding set-based batch SQL RPCs for snapshot deactivation, order_items cleanup,
--      recommendation verification, atomic analysis-job batch claiming, and SQL War Room rollups.
-- ============================================================================

-- 1. Track async analysis status on marketplace_uploads
alter table public.marketplace_uploads
  add column if not exists analysis_status text not null default 'completed'
    check (analysis_status in ('pending', 'processing', 'completed', 'failed')),
  add column if not exists affected_skus_count integer not null default 0
    check (affected_skus_count >= 0),
  add column if not exists analysis_started_at timestamptz,
  add column if not exists analysis_completed_at timestamptz,
  add column if not exists analysis_error text;

-- 2. Asynchronous incremental War Room analysis job queue
create table if not exists public.workspace_analysis_jobs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  upload_id uuid references public.marketplace_uploads(id) on delete cascade,
  requested_by uuid references auth.users(id) on delete set null,
  channel text not null check (
    channel in ('shopify', 'takealot', 'amazon_sp', 'amazon_vendor', 'makro', 'leroy_merlin')
  ),
  slot_id text not null,
  affected_skus text[] not null default '{}',
  total_skus integer not null default 0 check (total_skus >= 0),
  processed_skus integer not null default 0 check (processed_skus >= 0),
  status text not null default 'pending' check (
    status in ('pending', 'processing', 'completed', 'failed')
  ),
  error_message text,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  completed_at timestamptz,
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_workspace_analysis_jobs_updated_at on public.workspace_analysis_jobs;
create trigger trg_workspace_analysis_jobs_updated_at
before update on public.workspace_analysis_jobs
for each row execute function public.set_updated_at();

alter table public.workspace_analysis_jobs enable row level security;

drop policy if exists "workspace_analysis_jobs_select" on public.workspace_analysis_jobs;
create policy "workspace_analysis_jobs_select" on public.workspace_analysis_jobs
  for select using (public.is_workspace_member(workspace_id));

drop policy if exists "workspace_analysis_jobs_insert" on public.workspace_analysis_jobs;
create policy "workspace_analysis_jobs_insert" on public.workspace_analysis_jobs
  for insert with check (public.can_write_workspace_ops(workspace_id));

drop policy if exists "workspace_analysis_jobs_update" on public.workspace_analysis_jobs;
create policy "workspace_analysis_jobs_update" on public.workspace_analysis_jobs
  for update
  using (public.can_write_workspace_ops(workspace_id))
  with check (public.can_write_workspace_ops(workspace_id));

drop policy if exists "workspace_analysis_jobs_delete" on public.workspace_analysis_jobs;
create policy "workspace_analysis_jobs_delete" on public.workspace_analysis_jobs
  for delete using (public.is_workspace_admin(workspace_id));

-- 3. Affected-SKU & Batch Lookup Indexes for 500 - 10,000+ SKU Scale
create index if not exists idx_products_ws_master_sku
  on public.products(workspace_id, master_sku);

create index if not exists idx_issues_ws_ch_sku
  on public.issues(workspace_id, channel, sku);

create index if not exists idx_recommendations_ws_ch_sku
  on public.recommendations(workspace_id, channel, sku);

create index if not exists idx_tasks_ws_ch_sku
  on public.tasks(workspace_id, channel, sku);

create index if not exists idx_orders_ws_ch_ext
  on public.orders(workspace_id, channel, external_order_id);

create index if not exists idx_analysis_jobs_ws_status
  on public.workspace_analysis_jobs(workspace_id, status, created_at desc);

create index if not exists idx_marketplace_uploads_ws_analysis
  on public.marketplace_uploads(workspace_id, analysis_status, uploaded_at desc);

-- 4. Set-based batch SQL RPCs to eliminate sequential Edge loops
create or replace function public.deactivate_inventory_snapshots_batch(
  p_workspace_id uuid,
  p_snapshot_ids uuid[]
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_updated integer := 0;
begin
  if auth.role() <> 'service_role' and not public.can_write_workspace_ops(p_workspace_id) then
    raise exception 'Forbidden: insufficient workspace permissions';
  end if;

  if p_snapshot_ids is null or cardinality(p_snapshot_ids) = 0 then
    return 0;
  end if;

  update public.inventory_snapshots
  set is_current = false
  where workspace_id = p_workspace_id
    and is_current = true
    and id = any(p_snapshot_ids);

  get diagnostics v_updated = row_count;
  return v_updated;
end;
$$;

revoke all on function public.deactivate_inventory_snapshots_batch(uuid, uuid[]) from public;
grant execute on function public.deactivate_inventory_snapshots_batch(uuid, uuid[]) to authenticated, service_role;

create or replace function public.delete_order_items_by_orders_batch(
  p_workspace_id uuid,
  p_order_ids uuid[]
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_deleted integer := 0;
begin
  if auth.role() <> 'service_role' and not public.can_write_workspace_ops(p_workspace_id) then
    raise exception 'Forbidden: insufficient workspace permissions';
  end if;

  if p_order_ids is null or cardinality(p_order_ids) = 0 then
    return 0;
  end if;

  delete from public.order_items
  where workspace_id = p_workspace_id
    and order_id = any(p_order_ids);

  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

revoke all on function public.delete_order_items_by_orders_batch(uuid, uuid[]) from public;
grant execute on function public.delete_order_items_by_orders_batch(uuid, uuid[]) to authenticated, service_role;

create or replace function public.verify_recommendations_batch(
  p_workspace_id uuid,
  p_rec_ids uuid[],
  p_recovered numeric[],
  p_verified_at timestamptz default now()
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_updated integer := 0;
begin
  if auth.role() <> 'service_role' and not public.can_write_workspace_ops(p_workspace_id) then
    raise exception 'Forbidden: insufficient workspace permissions';
  end if;

  if p_rec_ids is null or cardinality(p_rec_ids) = 0 then
    return 0;
  end if;

  update public.recommendations r
  set lifecycle_status = 'verified',
      verified_at = coalesce(p_verified_at, now()),
      verified_revenue_recovered = v.recovered_amt
  from unnest(p_rec_ids, p_recovered) as v(rec_id, recovered_amt)
  where r.workspace_id = p_workspace_id
    and r.id = v.rec_id;

  get diagnostics v_updated = row_count;
  return v_updated;
end;
$$;

revoke all on function public.verify_recommendations_batch(uuid, uuid[], numeric[], timestamptz) from public;
grant execute on function public.verify_recommendations_batch(uuid, uuid[], numeric[], timestamptz) to authenticated, service_role;

-- 5. Atomic cursor claim & completion RPCs for incremental async analysis
create or replace function public.claim_analysis_job_batch(
  p_workspace_id uuid,
  p_job_id uuid,
  p_batch_size integer default 400
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_job public.workspace_analysis_jobs%rowtype;
  v_size integer := greatest(50, least(500, coalesce(p_batch_size, 400)));
  v_start integer;
  v_end integer;
  v_batch text[];
  v_is_final boolean;
begin
  if auth.role() <> 'service_role' and not public.is_workspace_member(p_workspace_id) then
    raise exception 'Forbidden: not an active member of this workspace';
  end if;

  select *
  into v_job
  from public.workspace_analysis_jobs
  where id = p_job_id
    and workspace_id = p_workspace_id
  for update;

  if not found then
    raise exception 'Analysis job not found';
  end if;

  if v_job.status in ('completed', 'failed') then
    return jsonb_build_object(
      'done', true,
      'jobId', v_job.id,
      'uploadId', v_job.upload_id,
      'channel', v_job.channel,
      'slotId', v_job.slot_id,
      'status', v_job.status,
      'errorMessage', v_job.error_message,
      'totalSkus', v_job.total_skus,
      'processedSkus', v_job.processed_skus,
      'isFinalBatch', true,
      'batchSkus', '[]'::jsonb
    );
  end if;

  if v_job.total_skus = 0 then
    update public.workspace_analysis_jobs
    set status = 'completed',
        completed_at = coalesce(completed_at, now())
    where id = v_job.id;

    if v_job.upload_id is not null then
      update public.marketplace_uploads
      set analysis_status = 'completed',
          analysis_completed_at = coalesce(analysis_completed_at, now())
      where id = v_job.upload_id
        and workspace_id = p_workspace_id;
    end if;

    return jsonb_build_object(
      'done', true,
      'jobId', v_job.id,
      'uploadId', v_job.upload_id,
      'channel', v_job.channel,
      'slotId', v_job.slot_id,
      'status', 'completed',
      'totalSkus', v_job.total_skus,
      'processedSkus', v_job.processed_skus,
      'isFinalBatch', true,
      'batchSkus', '[]'::jsonb
    );
  end if;

  if v_job.processed_skus >= v_job.total_skus then
    return jsonb_build_object(
      'done', false,
      'jobId', v_job.id,
      'uploadId', v_job.upload_id,
      'channel', v_job.channel,
      'slotId', v_job.slot_id,
      'status', v_job.status,
      'totalSkus', v_job.total_skus,
      'processedSkus', v_job.processed_skus,
      'isFinalBatch', false,
      'batchSkus', '[]'::jsonb
    );
  end if;

  v_start := v_job.processed_skus + 1;
  v_end := least(v_job.total_skus, v_job.processed_skus + v_size);
  v_batch := coalesce(v_job.affected_skus[v_start:v_end], array[]::text[]);
  v_is_final := v_end >= v_job.total_skus;

  update public.workspace_analysis_jobs
  set processed_skus = v_end,
      status = 'processing',
      started_at = coalesce(started_at, now())
  where id = v_job.id;

  if v_job.upload_id is not null then
    update public.marketplace_uploads
    set analysis_status = 'processing',
        analysis_started_at = coalesce(analysis_started_at, now())
    where id = v_job.upload_id
      and workspace_id = p_workspace_id;
  end if;

  return jsonb_build_object(
    'done', false,
    'jobId', v_job.id,
    'uploadId', v_job.upload_id,
    'channel', v_job.channel,
    'slotId', v_job.slot_id,
    'status', 'processing',
    'totalSkus', v_job.total_skus,
    'prevProcessedSkus', v_job.processed_skus,
    'processedSkus', v_end,
    'isFinalBatch', v_is_final,
    'batchSkus', to_jsonb(v_batch)
  );
end;
$$;

revoke all on function public.claim_analysis_job_batch(uuid, uuid, integer) from public;
grant execute on function public.claim_analysis_job_batch(uuid, uuid, integer) to authenticated, service_role;

create or replace function public.complete_analysis_job(
  p_workspace_id uuid,
  p_job_id uuid,
  p_status text default 'completed',
  p_error text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_upload_id uuid;
  v_safe_status text := case when p_status = 'failed' then 'failed' else 'completed' end;
begin
  if auth.role() <> 'service_role' and not public.is_workspace_member(p_workspace_id) then
    raise exception 'Forbidden: not an active member of this workspace';
  end if;

  update public.workspace_analysis_jobs
  set status = v_safe_status,
      error_message = p_error,
      completed_at = now()
  where id = p_job_id
    and workspace_id = p_workspace_id
  returning upload_id into v_upload_id;

  if v_upload_id is not null then
    update public.marketplace_uploads
    set analysis_status = v_safe_status,
        analysis_error = p_error,
        analysis_completed_at = now()
    where id = v_upload_id
      and workspace_id = p_workspace_id;
  end if;
end;
$$;

revoke all on function public.complete_analysis_job(uuid, uuid, text, text) from public;
grant execute on function public.complete_analysis_job(uuid, uuid, text, text) to authenticated, service_role;

-- 6. Fast SQL rollup RPC for War Room snapshots (avoids loading all issues/recs/tasks in Edge JS)
create or replace function public.get_war_room_rollups(p_workspace_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_today date := current_date;
  v_month_start timestamptz := date_trunc('month', now());
  v_result jsonb;
begin
  if auth.role() <> 'service_role' and not public.is_workspace_member(p_workspace_id) then
    raise exception 'Forbidden: not an active member of this workspace';
  end if;

  with active_recs as (
    select
      r.id,
      r.decision_key,
      r.channel,
      r.sku,
      r.category,
      r.estimated_revenue_at_risk_14d,
      r.estimated_net_margin_risk_14d,
      r.estimated_recoverable_margin_14d,
      r.working_capital_trapped,
      r.storage_fee_exposure,
      r.return_cost_exposure_14d,
      r.priority_score,
      i.severity,
      i.title as issue_title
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
      max(estimated_recoverable_margin_14d) as rec_margin
    from active_recs
    group by channel, sku
  ),
  ch_stats as (
    select
      ch.channel,
      coalesce((select count(*) from active_recs a where a.channel = ch.channel), 0) as open_issues,
      coalesce((select count(*) from active_recs a where a.channel = ch.channel and a.severity = 'critical'), 0) as critical_issues,
      coalesce((select sum(rev_risk) from sku_dedup s where s.channel = ch.channel), 0) as revenue_at_risk,
      coalesce((select sum(rec_margin) from sku_dedup s where s.channel = ch.channel), 0) as recoverable_revenue,
      coalesce((select count(*) from public.resolution_history h where h.workspace_id = p_workspace_id and h.status = 'verified' and h.channel = ch.channel), 0) as resolved_count,
      coalesce((select sum(recovered_revenue) from public.resolution_history h where h.workspace_id = p_workspace_id and h.status = 'verified' and h.channel = ch.channel), 0) as recovered_revenue,
      (select a.issue_title from active_recs a where a.channel = ch.channel order by a.priority_score desc, a.estimated_net_margin_risk_14d desc limit 1) as top_focus
    from unnest(array['shopify', 'takealot', 'amazon_sp', 'makro', 'leroy_merlin', 'amazon_vendor']) as ch(channel)
  ),
  task_agg as (
    select
      count(*) filter (where status not in ('Resolved', 'Cancelled')) as open_tasks,
      count(*) filter (where status = 'Resolved') as completed_tasks,
      count(*) filter (where status not in ('Resolved', 'Cancelled') and due_date = v_today) as due_today_tasks,
      count(*) filter (where status not in ('Resolved', 'Cancelled') and due_date < v_today) as overdue_tasks
    from public.tasks
    where workspace_id = p_workspace_id
  ),
  team_perf as (
    select
      assigned_role as team,
      count(*) filter (where status not in ('Resolved', 'Cancelled')) as open_tasks,
      count(*) filter (where status = 'Resolved') as resolved_tasks,
      coalesce(round(avg(resolution_time_hours) filter (where status = 'Resolved' and resolution_time_hours > 0), 1), 0) as avg_resolution_hours,
      coalesce(sum(recovered_revenue_actual) filter (where status = 'Resolved'), 0) as recovered_revenue
    from public.tasks
    where workspace_id = p_workspace_id
    group by assigned_role
  ),
  risk_cats as (
    select
      category,
      count(*) as cnt,
      coalesce(sum(estimated_net_margin_risk_14d), 0) as margin_sum
    from active_recs
    group by category
    order by margin_sum desc
    limit 5
  ),
  rec_funnel as (
    select
      count(*) as total_presented,
      count(*) filter (where lifecycle_status in ('accepted', 'implemented', 'verified')) as accepted_count,
      count(*) filter (where lifecycle_status = 'rejected') as rejected_count,
      count(*) filter (where lifecycle_status in ('implemented', 'verified')) as implemented_count,
      count(*) filter (where lifecycle_status = 'verified') as verified_count,
      coalesce(sum(estimated_recoverable_margin_14d) filter (where lifecycle_status = 'verified'), 0) as predicted_recovery_verified,
      coalesce(sum(verified_revenue_recovered) filter (where lifecycle_status = 'verified'), 0) as verified_revenue_total
    from public.recommendations
    where workspace_id = p_workspace_id
  ),
  cat_perf as (
    select
      channel || '::' || category as key,
      channel,
      category,
      count(*) as presented,
      count(*) filter (where lifecycle_status in ('accepted', 'implemented', 'verified')) as accepted,
      count(*) filter (where lifecycle_status = 'rejected') as rejected,
      count(*) filter (where lifecycle_status in ('implemented', 'verified')) as implemented,
      count(*) filter (where lifecycle_status = 'verified') as verified,
      coalesce(sum(estimated_recoverable_margin_14d) filter (where lifecycle_status = 'verified'), 0) as predicted_recovery_total,
      coalesce(sum(verified_revenue_recovered) filter (where lifecycle_status = 'verified'), 0) as verified_recovery_total
    from public.recommendations
    where workspace_id = p_workspace_id
    group by channel, category
  ),
  latest_fb as (
    select distinct on (recommendation_id)
      recommendation_id,
      rejection_reason,
      issue_validation_status
    from public.recommendation_feedback
    where workspace_id = p_workspace_id
    order by recommendation_id, created_at desc
  ),
  rej_reasons as (
    select
      fb.rejection_reason as reason,
      count(*) as cnt
    from public.recommendations r
    join latest_fb fb on fb.recommendation_id = r.id
    where r.workspace_id = p_workspace_id
      and r.lifecycle_status = 'rejected'
      and fb.rejection_reason is not null
    group by fb.rejection_reason
  ),
  verified_fix_cnt as (
    select count(*) as cnt
    from latest_fb
    where issue_validation_status = 'verified_fixed'
  ),
  hist_agg as (
    select
      coalesce(sum(recovered_revenue) filter (where resolved_at >= v_month_start), 0) as recovered_this_month,
      count(*) as active_history_count,
      coalesce(round(avg(time_to_resolve_hours), 1), 0) as avg_res_hours
    from public.resolution_history
    where workspace_id = p_workspace_id
      and status = 'verified'
  )
  select jsonb_build_object(
    'kpis', jsonb_build_object(
      'revenueAtRisk', coalesce((select sum(rev_risk) from sku_dedup), 0),
      'netMarginRisk14d', coalesce((select sum(margin_risk) from sku_dedup), 0),
      'revenueRecoverable', coalesce((select sum(rec_margin) from sku_dedup), 0),
      'workingCapitalTrapped', coalesce((select sum(working_capital_trapped) from active_recs), 0),
      'storageFeeExposure', coalesce((select sum(storage_fee_exposure) from active_recs), 0),
      'returnCostExposure', coalesce((select sum(return_cost_exposure_14d) from active_recs), 0),
      'criticalIssuesCount', coalesce((select count(*) from active_recs where severity = 'critical'), 0),
      'highIssuesCount', coalesce((select count(*) from active_recs where severity = 'high'), 0),
      'openDecisionsCount', coalesce((select count(*) from active_recs), 0)
    ),
    'taskCounts', jsonb_build_object(
      'openTasksCount', (select open_tasks from task_agg),
      'completedTasksCount', (select completed_tasks from task_agg),
      'tasksDueTodayCount', (select due_today_tasks from task_agg),
      'overdueTasksCount', (select overdue_tasks from task_agg)
    ),
    'historyAgg', jsonb_build_object(
      'revenueRecoveredThisMonth', (select recovered_this_month from hist_agg),
      'activeHistoryCount', (select active_history_count from hist_agg),
      'avgResHours', (select avg_res_hours from hist_agg)
    ),
    'marketplaceStats', coalesce((
      select jsonb_agg(jsonb_build_object(
        'channel', channel,
        'openIssues', open_issues,
        'criticalIssues', critical_issues,
        'revenueAtRisk', revenue_at_risk,
        'recoverableRevenue', recoverable_revenue,
        'resolvedCount', resolved_count,
        'recoveredRevenue', recovered_revenue,
        'topFocus', coalesce(top_focus, 'Channel healthy — monitoring active')
      ))
      from ch_stats
    ), '[]'::jsonb),
    'topTeamPerformance', coalesce((
      select jsonb_agg(jsonb_build_object(
        'team', team,
        'openTasks', open_tasks,
        'resolvedTasks', resolved_tasks,
        'avgResolutionHours', avg_resolution_hours,
        'recoveredRevenue', recovered_revenue
      ))
      from team_perf
    ), '[]'::jsonb),
    'topOperationalRisks', coalesce((
      select jsonb_agg(jsonb_build_object(
        'category', category,
        'count', cnt,
        'revenueAtRisk', margin_sum
      ))
      from risk_cats
    ), '[]'::jsonb),
    'accuracy', jsonb_build_object(
      'totalPresented', (select total_presented from rec_funnel),
      'acceptedCount', (select accepted_count from rec_funnel),
      'rejectedCount', (select rejected_count from rec_funnel),
      'implementedCount', (select implemented_count from rec_funnel),
      'verifiedCount', (select verified_count from rec_funnel),
      'predictedRecoveryOnVerified', (select predicted_recovery_verified from rec_funnel),
      'verifiedRevenueRecoveredTotal', (select verified_revenue_total from rec_funnel),
      'issueResolutionVerifiedCount', (select cnt from verified_fix_cnt),
      'rejectionReasons', coalesce((
        select jsonb_agg(jsonb_build_object('reason', reason, 'count', cnt))
        from rej_reasons
      ), '[]'::jsonb),
      'categoryPerformance', coalesce((
        select jsonb_agg(jsonb_build_object(
          'key', key,
          'channel', channel,
          'category', category,
          'presented', presented,
          'accepted', accepted,
          'rejected', rejected,
          'implemented', implemented,
          'verified', verified,
          'predictedRecoveryTotal', predicted_recovery_total,
          'verifiedRecoveryTotal', verified_recovery_total
        ))
        from cat_perf
      ), '[]'::jsonb)
    )
  ) into v_result;

  return v_result;
end;
$$;

revoke all on function public.get_war_room_rollups(uuid) from public;
grant execute on function public.get_war_room_rollups(uuid) to authenticated, service_role;
