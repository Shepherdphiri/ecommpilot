alter table public.workspace_point_transactions
  add column if not exists charge_exempt boolean not null default false;

create or replace function public.reserve_workspace_point_usage(
  p_workspace_id uuid,
  p_actor_user_id uuid,
  p_action_type text,
  p_request_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_transaction_id uuid;
  v_balance integer;
  v_platform_owner boolean;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Forbidden: point usage must be reserved by a trusted server function.';
  end if;
  if p_action_type is null or length(trim(p_action_type)) = 0 or length(p_action_type) > 80 then
    raise exception 'Invalid point usage action.';
  end if;
  if p_request_id is null or p_actor_user_id is null then
    raise exception 'A request ID and actor user ID are required for point usage.';
  end if;

  select id into v_transaction_id
  from public.workspace_point_transactions
  where request_id = p_request_id;
  if found then
    return v_transaction_id;
  end if;

  select exists (
    select 1
    from public.users_profiles
    where id = p_actor_user_id
      and platform_role = 'platform_owner'
  ) into v_platform_owner;

  if v_platform_owner then
    insert into public.workspace_point_balances (workspace_id)
    values (p_workspace_id)
    on conflict (workspace_id) do nothing;

    select points_balance into v_balance
    from public.workspace_point_balances
    where workspace_id = p_workspace_id
    for update;
  else
    update public.workspace_point_balances
    set points_balance = points_balance - 1, updated_at = now()
    where workspace_id = p_workspace_id
      and points_balance > 0
    returning points_balance into v_balance;

    if not found then
      raise exception 'INSUFFICIENT_WORKSPACE_POINTS';
    end if;
  end if;

  insert into public.workspace_point_transactions (
    workspace_id, actor_user_id, transaction_type, status, amount,
    action_type, request_id, reason, balance_after, charge_exempt
  )
  values (
    p_workspace_id, p_actor_user_id, 'usage', 'reserved', 1,
    trim(p_action_type), p_request_id,
    case when v_platform_owner then 'Platform owner usage is exempt from workspace points.' else null end,
    v_balance, v_platform_owner
  )
  returning id into v_transaction_id;

  return v_transaction_id;
end;
$$;

create or replace function public.refund_workspace_point_usage(
  p_transaction_id uuid,
  p_reason text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_workspace_id uuid;
  v_amount integer;
  v_charge_exempt boolean;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Forbidden: point usage must be refunded by a trusted server function.';
  end if;

  select workspace_id, amount, charge_exempt
  into v_workspace_id, v_amount, v_charge_exempt
  from public.workspace_point_transactions
  where id = p_transaction_id
    and transaction_type = 'usage'
    and status = 'reserved'
  for update;

  if not found then
    return;
  end if;

  if not v_charge_exempt then
    update public.workspace_point_balances
    set points_balance = points_balance + v_amount, updated_at = now()
    where workspace_id = v_workspace_id;
  end if;

  update public.workspace_point_transactions
  set status = 'refunded',
      reason = nullif(trim(coalesce(p_reason, '')), ''),
      completed_at = now(),
      balance_after = (
        select points_balance
        from public.workspace_point_balances
        where workspace_id = v_workspace_id
      )
  where id = p_transaction_id;
end;
$$;

create table public.support_conversations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  created_by uuid not null references auth.users(id) on delete cascade,
  subject text not null default 'Support request'
    check (char_length(btrim(subject)) between 1 and 160),
  status text not null default 'open' check (status in ('open', 'closed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index idx_support_conversations_one_open_per_user
  on public.support_conversations(workspace_id, created_by)
  where status = 'open';
create index idx_support_conversations_updated
  on public.support_conversations(updated_at desc);

create table public.support_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.support_conversations(id) on delete cascade,
  sender_user_id uuid not null references auth.users(id) on delete cascade,
  body text not null check (char_length(btrim(body)) between 1 and 4000),
  created_at timestamptz not null default now()
);

create index idx_support_messages_conversation_created
  on public.support_messages(conversation_id, created_at);

alter table public.support_conversations enable row level security;
alter table public.support_messages enable row level security;

revoke all on public.support_conversations from public, anon, authenticated;
revoke all on public.support_messages from public, anon, authenticated;
grant select, insert, update on public.support_conversations to authenticated;
grant select, insert on public.support_messages to authenticated;

create policy "support_conversations_select_participant"
  on public.support_conversations for select
  using (
    public.is_platform_owner()
    or (created_by = auth.uid() and public.is_workspace_member(workspace_id))
  );

create policy "support_conversations_insert_member"
  on public.support_conversations for insert
  with check (
    created_by = auth.uid()
    and public.is_workspace_member(workspace_id)
    and status = 'open'
  );

create policy "support_conversations_update_platform_owner"
  on public.support_conversations for update
  using (public.is_platform_owner())
  with check (public.is_platform_owner());

create policy "support_messages_select_participant"
  on public.support_messages for select
  using (
    exists (
      select 1
      from public.support_conversations conversation
      where conversation.id = conversation_id
        and (
          public.is_platform_owner()
          or (
            conversation.created_by = auth.uid()
            and public.is_workspace_member(conversation.workspace_id)
          )
        )
    )
  );

create policy "support_messages_insert_participant"
  on public.support_messages for insert
  with check (
    sender_user_id = auth.uid()
    and exists (
      select 1
      from public.support_conversations conversation
      where conversation.id = conversation_id
        and conversation.status = 'open'
        and (
          public.is_platform_owner()
          or (
            conversation.created_by = auth.uid()
            and public.is_workspace_member(conversation.workspace_id)
          )
        )
    )
  );

create or replace function public.touch_support_conversation_updated_at()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.support_conversations
  set updated_at = now()
  where id = new.conversation_id;
  return new;
end;
$$;

revoke all on function public.touch_support_conversation_updated_at() from public, anon, authenticated;

create trigger trg_support_conversations_updated_at
before update on public.support_conversations
for each row execute function public.set_updated_at();

create trigger trg_support_messages_touch_conversation
after insert on public.support_messages
for each row execute function public.touch_support_conversation_updated_at();

create or replace function public.get_workspace_director_summary(p_workspace_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ws record;
  v_month_start timestamptz := date_trunc('month', now());
  v_today date := current_date;
  v_summary jsonb;
begin
  if auth.role() is distinct from 'service_role'
    and not public.is_platform_owner()
    and not public.is_workspace_member(p_workspace_id) then
    raise exception 'Forbidden: not an active member of this workspace';
  end if;

  select id, name, default_currency into v_ws
  from public.workspaces
  where id = p_workspace_id;

  if not found then
    raise exception 'Workspace not found';
  end if;

  with active_recs as (
    select
      r.id,
      r.decision_key,
      r.channel,
      r.sku,
      r.category,
      r.owner_role,
      r.recommended_action,
      r.estimated_revenue_at_risk_14d,
      r.estimated_net_margin_risk_14d,
      r.estimated_recoverable_margin_14d,
      r.working_capital_trapped,
      r.storage_fee_exposure,
      r.return_cost_exposure_14d,
      r.priority_score,
      r.lifecycle_status,
      i.severity,
      i.title as issue_title,
      i.product_title,
      i.status as issue_status,
      t.task_code,
      t.status as task_status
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
  channel_rollup as (
    select
      channel,
      count(*) as open_issues,
      count(*) filter (where severity = 'critical') as critical_issues
    from active_recs
    group by channel
  ),
  channel_money as (
    select
      channel,
      coalesce(sum(rev_risk), 0) as revenue_at_risk,
      coalesce(sum(margin_risk), 0) as margin_risk,
      coalesce(sum(rec_margin), 0) as recoverable_margin
    from sku_dedup
    group by channel
  ),
  task_counts as (
    select
      count(*) filter (where status not in ('Resolved', 'Cancelled')) as open_tasks,
      count(*) filter (where status = 'Resolved') as resolved_tasks,
      count(*) filter (where status not in ('Resolved', 'Cancelled') and due_date < v_today) as overdue_tasks,
      count(*) filter (where status not in ('Resolved', 'Cancelled') and due_date = v_today) as due_today_tasks
    from public.tasks
    where workspace_id = p_workspace_id
  ),
  history_agg as (
    select
      coalesce(sum(recovered_revenue) filter (where resolved_at >= v_month_start), 0) as recovered_this_month,
      coalesce(sum(recovered_revenue), 0) as recovered_all_time,
      count(*) as resolved_outcomes_count
    from public.resolution_history
    where workspace_id = p_workspace_id
      and status = 'verified'
  ),
  catalog_agg as (
    select count(*) as total_channel_skus
    from public.product_channels
    where workspace_id = p_workspace_id
  ),
  upload_slots as (
    select
      channel,
      count(distinct slot_id) filter (where processing_status = 'processed') as processed_slots
    from public.marketplace_uploads
    where workspace_id = p_workspace_id
    group by channel
  ),
  top_decisions as (
    select *
    from active_recs
    order by priority_score desc, estimated_net_margin_risk_14d desc, decision_key asc
    limit 15
  ),
  top_tasks as (
    select task_code, channel, sku, product_title, priority, assigned_role, due_date, status
    from public.tasks
    where workspace_id = p_workspace_id
      and status not in ('Resolved', 'Cancelled')
    order by
      case priority when 'critical' then 1 when 'high' then 2 else 3 end,
      due_date asc,
      task_code asc
    limit 15
  )
  select jsonb_build_object(
    'workspaceName', v_ws.name,
    'currency', coalesce(v_ws.default_currency, 'ZAR'),
    'totalChannelSkus', (select total_channel_skus from catalog_agg),
    'revenueAtRisk14d', coalesce((select sum(rev_risk) from sku_dedup), 0),
    'netMarginRisk14d', coalesce((select sum(margin_risk) from sku_dedup), 0),
    'recoverableMargin14d', coalesce((select sum(rec_margin) from sku_dedup), 0),
    'workingCapitalTrapped', coalesce((select sum(working_capital_trapped) from active_recs), 0),
    'storageFeeExposure', coalesce((select sum(storage_fee_exposure) from active_recs), 0),
    'returnCostExposure14d', coalesce((select sum(return_cost_exposure_14d) from active_recs), 0),
    'openIssuesCount', coalesce((select count(*) from active_recs), 0),
    'criticalIssuesCount', coalesce((select count(*) from active_recs where severity = 'critical'), 0),
    'highIssuesCount', coalesce((select count(*) from active_recs where severity = 'high'), 0),
    'openTasksCount', (select open_tasks from task_counts),
    'resolvedTasksCount', (select resolved_tasks from task_counts),
    'overdueTasksCount', (select overdue_tasks from task_counts),
    'dueTodayTasksCount', (select due_today_tasks from task_counts),
    'verifiedRecoveredThisMonth', (select recovered_this_month from history_agg),
    'verifiedRecoveredAllTime', (select recovered_all_time from history_agg),
    'resolvedOutcomesCount', (select resolved_outcomes_count from history_agg),
    'channelBreakdown', coalesce((
      select jsonb_agg(jsonb_build_object(
        'channel', cr.channel,
        'openIssues', cr.open_issues,
        'criticalIssues', cr.critical_issues,
        'revenueAtRisk14d', coalesce(cm.revenue_at_risk, 0),
        'netMarginRisk14d', coalesce(cm.margin_risk, 0),
        'recoverableMargin14d', coalesce(cm.recoverable_margin, 0),
        'processedSlots', coalesce(us.processed_slots, 0)
      ))
      from channel_rollup cr
      left join channel_money cm on cm.channel = cr.channel
      left join upload_slots us on us.channel = cr.channel
    ), '[]'::jsonb),
    'topDecisions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'decisionId', decision_key,
        'taskId', task_code,
        'channel', channel,
        'sku', sku,
        'productTitle', product_title,
        'issue', issue_title,
        'severity', severity,
        'category', category,
        'ownerRole', owner_role,
        'recommendedAction', recommended_action,
        'revenueAtRisk14d', estimated_revenue_at_risk_14d,
        'netMarginRisk14d', estimated_net_margin_risk_14d,
        'recoverableMargin14d', estimated_recoverable_margin_14d,
        'priorityScore', priority_score
      ))
      from top_decisions
    ), '[]'::jsonb),
    'topTasks', coalesce((
      select jsonb_agg(jsonb_build_object(
        'taskId', task_code,
        'channel', channel,
        'sku', sku,
        'productTitle', product_title,
        'priority', priority,
        'assignedTo', assigned_role,
        'dueDate', due_date,
        'status', status
      ))
      from top_tasks
    ), '[]'::jsonb)
  ) into v_summary;

  return v_summary;
end;
$$;

grant execute on function public.get_workspace_director_summary(uuid) to authenticated, service_role;
notify pgrst, 'reload schema';
