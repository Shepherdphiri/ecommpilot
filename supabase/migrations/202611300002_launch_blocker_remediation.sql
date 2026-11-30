-- EcomPilot AI - Final Launch-Blocker Remediation Migration
-- Addresses:
--   1. Security #1: Replace broad FOR ALL / member-wide write RLS policies with explicit SELECT/INSERT/UPDATE/DELETE policies; enforce read-only Executive role
--   2. Security #2: Prevent direct Admin hijacking of workspaces.owner_user_id via trigger + RLS WITH CHECK + explicit Owner-only transfer_workspace_ownership RPC
--   3. Data Integrity #7: Track resolution_history status ('verified' | 'superseded') so regressions do not contaminate verified history or KPIs
--   4. Data Integrity #9: Require confirmed resolution or attached task evidence in validate_recommendation_atomic
--   5. Scalability #11 & #12: SQL KPI aggregation RPC (rebuild_workspace_kpis_from_db) & paginated War Room query RPC (get_war_room_page)
--   6. Operations Director #14: Scope director summary verified recovery to status='verified' with deterministic tie-breakers

-- ============================================================================
-- 1. SECURITY #2: WORKSPACE OWNER COLUMN IMMUTABILITY & EXPLICIT TRANSFER RPC
-- ============================================================================
drop policy if exists "workspaces_update_admin" on public.workspaces;

create policy "workspaces_update_admin" on public.workspaces
  for update
  using (public.has_workspace_role(id, array['Owner', 'Admin']))
  with check (public.has_workspace_role(id, array['Owner', 'Admin']));

create or replace function public.protect_workspace_owner_column()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.owner_user_id is distinct from old.owner_user_id
     and coalesce(current_setting('app.trusted_owner_transfer', true), '') <> 'true' then
    raise exception 'Forbidden: direct modification of workspaces.owner_user_id is prohibited; use transfer_workspace_ownership';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_protect_workspace_owner_column on public.workspaces;
create trigger trg_protect_workspace_owner_column
before update on public.workspaces
for each row execute function public.protect_workspace_owner_column();

-- Expand workspace_audit_logs check constraint for ownership transfer & slot clearing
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
      and t.relname = 'workspace_audit_logs'
      and c.contype = 'c'
      and pg_get_constraintdef(c.oid) ilike '%action_type%'
  loop
    execute format('alter table public.workspace_audit_logs drop constraint if exists %I', v_conname);
  end loop;
end $$;

alter table public.workspace_audit_logs
  add constraint workspace_audit_logs_action_type_check
  check (
    action_type in (
      'user_invited',
      'invite_resent',
      'invite_cancelled',
      'invite_accepted',
      'invite_declined',
      'role_changed',
      'access_suspended',
      'access_reactivated',
      'access_removed',
      'ownership_transferred',
      'workspace_created',
      'workspace_updated',
      'upload_processed',
      'slot_cleared',
      'security_violation'
    )
  );

create or replace function public.transfer_workspace_ownership(
  p_workspace_id uuid,
  p_new_owner_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_user_id uuid := auth.uid();
  v_ws record;
  v_caller_mem record;
  v_target_mem record;
  v_caller_email text;
  v_target_email text;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  if p_new_owner_user_id is null then
    raise exception 'Target new owner user ID is required';
  end if;

  if p_new_owner_user_id = v_user_id then
    raise exception 'Selected member is already the active Owner';
  end if;

  select * into v_ws
  from public.workspaces
  where id = p_workspace_id
  for update;

  if not found then
    raise exception 'Workspace not found';
  end if;

  if v_ws.owner_user_id <> v_user_id then
    raise exception 'Forbidden: only the primary Workspace Owner can transfer ownership';
  end if;

  select * into v_caller_mem
  from public.workspace_members
  where workspace_id = p_workspace_id
    and user_id = v_user_id
    and status = 'active'
  for update;

  if not found or v_caller_mem.role <> 'Owner' then
    raise exception 'Forbidden: caller must be an active Workspace Owner';
  end if;

  select * into v_target_mem
  from public.workspace_members
  where workspace_id = p_workspace_id
    and user_id = p_new_owner_user_id
    and status = 'active'
  for update;

  if not found then
    raise exception 'Target user must be an active member of this workspace before ownership transfer';
  end if;

  select coalesce(up.email, u.email, '') into v_caller_email
  from auth.users u
  left join public.users_profiles up on up.id = u.id
  where u.id = v_user_id;

  select coalesce(up.email, u.email, '') into v_target_email
  from auth.users u
  left join public.users_profiles up on up.id = u.id
  where u.id = p_new_owner_user_id;

  perform set_config('app.trusted_rpc', 'true', true);
  perform set_config('app.trusted_owner_transfer', 'true', true);

  -- Promote target first so workspace always retains >= 1 active Owner during transition
  update public.workspace_members
    set role = 'Owner',
        updated_at = now()
    where id = v_target_mem.id;

  update public.workspaces
    set owner_user_id = p_new_owner_user_id,
        updated_at = now()
    where id = p_workspace_id;

  update public.workspace_members
    set role = 'Admin',
        updated_at = now()
    where id = v_caller_mem.id;

  insert into public.workspace_audit_logs (
    workspace_id, actor_user_id, actor_email, action_type, target_email, details
  )
  values (
    p_workspace_id,
    v_user_id,
    coalesce(nullif(v_caller_email, ''), 'owner'),
    'ownership_transferred',
    coalesce(nullif(v_target_email, ''), p_new_owner_user_id::text),
    format('Transferred primary workspace ownership from %s to %s', coalesce(v_caller_email, v_user_id::text), coalesce(v_target_email, p_new_owner_user_id::text))
  );

  return jsonb_build_object(
    'ok', true,
    'workspaceId', p_workspace_id,
    'previousOwnerUserId', v_user_id,
    'newOwnerUserId', p_new_owner_user_id,
    'newOwnerEmail', coalesce(v_target_email, '')
  );
end;
$$;

revoke all on function public.transfer_workspace_ownership(uuid, uuid) from public;
grant execute on function public.transfer_workspace_ownership(uuid, uuid) to authenticated;

-- ============================================================================
-- 2. SECURITY #1: REPLACE ALL BROAD FOR ALL / MEMBER-WIDE WRITE POLICIES
--    Executive role is strictly read-only (SELECT only) across every table.
-- ============================================================================

-- marketplace_connections
drop policy if exists "marketplace_connections_write" on public.marketplace_connections;
create policy "marketplace_connections_insert" on public.marketplace_connections
  for insert with check (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Marketplace Manager'])
  );
create policy "marketplace_connections_update" on public.marketplace_connections
  for update
  using (public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Marketplace Manager']))
  with check (public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Marketplace Manager']));
create policy "marketplace_connections_delete" on public.marketplace_connections
  for delete using (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Marketplace Manager'])
  );

-- marketplace_uploads
drop policy if exists "marketplace_uploads_update" on public.marketplace_uploads;
create policy "marketplace_uploads_update" on public.marketplace_uploads
  for update
  using (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  )
  with check (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  );
create policy "marketplace_uploads_delete" on public.marketplace_uploads
  for delete using (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin'])
  );

-- products
drop policy if exists "products_ws_isolation" on public.products;
create policy "products_ws_select" on public.products
  for select using (public.is_workspace_member(workspace_id));
create policy "products_ws_insert" on public.products
  for insert with check (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  );
create policy "products_ws_update" on public.products
  for update
  using (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  )
  with check (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  );
create policy "products_ws_delete" on public.products
  for delete using (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  );

-- product_channels
drop policy if exists "product_channels_ws_isolation" on public.product_channels;
create policy "product_channels_ws_select" on public.product_channels
  for select using (public.is_workspace_member(workspace_id));
create policy "product_channels_ws_insert" on public.product_channels
  for insert with check (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  );
create policy "product_channels_ws_update" on public.product_channels
  for update
  using (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  )
  with check (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  );
create policy "product_channels_ws_delete" on public.product_channels
  for delete using (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  );

-- inventory_snapshots
drop policy if exists "inventory_snapshots_ws_isolation" on public.inventory_snapshots;
create policy "inventory_snapshots_ws_select" on public.inventory_snapshots
  for select using (public.is_workspace_member(workspace_id));
create policy "inventory_snapshots_ws_insert" on public.inventory_snapshots
  for insert with check (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Marketplace Manager'])
  );
create policy "inventory_snapshots_ws_update" on public.inventory_snapshots
  for update
  using (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Marketplace Manager'])
  )
  with check (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Marketplace Manager'])
  );
create policy "inventory_snapshots_ws_delete" on public.inventory_snapshots
  for delete using (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Marketplace Manager'])
  );

-- sales_history
drop policy if exists "sales_history_ws_isolation" on public.sales_history;
create policy "sales_history_ws_select" on public.sales_history
  for select using (public.is_workspace_member(workspace_id));
create policy "sales_history_ws_insert" on public.sales_history
  for insert with check (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Marketplace Manager'])
  );
create policy "sales_history_ws_update" on public.sales_history
  for update
  using (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Marketplace Manager'])
  )
  with check (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Marketplace Manager'])
  );
create policy "sales_history_ws_delete" on public.sales_history
  for delete using (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Marketplace Manager'])
  );

-- orders
drop policy if exists "orders_ws_isolation" on public.orders;
create policy "orders_ws_select" on public.orders
  for select using (public.is_workspace_member(workspace_id));
create policy "orders_ws_insert" on public.orders
  for insert with check (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Marketplace Manager'])
  );
create policy "orders_ws_update" on public.orders
  for update
  using (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Marketplace Manager'])
  )
  with check (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Marketplace Manager'])
  );
create policy "orders_ws_delete" on public.orders
  for delete using (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Marketplace Manager'])
  );

-- order_items
drop policy if exists "order_items_ws_isolation" on public.order_items;
create policy "order_items_ws_select" on public.order_items
  for select using (public.is_workspace_member(workspace_id));
create policy "order_items_ws_insert" on public.order_items
  for insert with check (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Marketplace Manager'])
  );
create policy "order_items_ws_update" on public.order_items
  for update
  using (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Marketplace Manager'])
  )
  with check (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Marketplace Manager'])
  );
create policy "order_items_ws_delete" on public.order_items
  for delete using (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Marketplace Manager'])
  );

-- issues
drop policy if exists "issues_ws_write" on public.issues;
create policy "issues_ws_insert" on public.issues
  for insert with check (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  );
create policy "issues_ws_update" on public.issues
  for update
  using (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  )
  with check (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  );
create policy "issues_ws_delete" on public.issues
  for delete using (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  );

-- recommendations
drop policy if exists "recommendations_ws_write" on public.recommendations;
create policy "recommendations_ws_insert" on public.recommendations
  for insert with check (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  );
create policy "recommendations_ws_update" on public.recommendations
  for update
  using (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  )
  with check (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  );
create policy "recommendations_ws_delete" on public.recommendations
  for delete using (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  );

-- trust_audits
drop policy if exists "trust_audits_ws_write" on public.trust_audits;
create policy "trust_audits_ws_insert" on public.trust_audits
  for insert with check (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  );
create policy "trust_audits_ws_update" on public.trust_audits
  for update
  using (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  )
  with check (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  );
create policy "trust_audits_ws_delete" on public.trust_audits
  for delete using (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  );

-- tasks
drop policy if exists "tasks_ws_write" on public.tasks;
create policy "tasks_ws_insert" on public.tasks
  for insert with check (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  );
create policy "tasks_ws_update" on public.tasks
  for update
  using (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  )
  with check (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  );
create policy "tasks_ws_delete" on public.tasks
  for delete using (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  );

-- task_comments (Executive cannot write/edit/delete; non-Executive authors/admins own edits)
drop policy if exists "task_comments_ws_isolation" on public.task_comments;
create policy "task_comments_ws_select" on public.task_comments
  for select using (public.is_workspace_member(workspace_id));
create policy "task_comments_ws_insert" on public.task_comments
  for insert with check (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
    and author_user_id = auth.uid()
  );
create policy "task_comments_ws_update" on public.task_comments
  for update
  using (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
    and (
      author_user_id = auth.uid()
      or public.has_workspace_role(workspace_id, array['Owner', 'Admin'])
    )
  )
  with check (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
    and (
      author_user_id = auth.uid()
      or public.has_workspace_role(workspace_id, array['Owner', 'Admin'])
    )
  );
create policy "task_comments_ws_delete" on public.task_comments
  for delete using (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
    and (
      author_user_id = auth.uid()
      or public.has_workspace_role(workspace_id, array['Owner', 'Admin'])
    )
  );

-- resolution_history
drop policy if exists "resolution_history_ws_write" on public.resolution_history;
create policy "resolution_history_ws_insert" on public.resolution_history
  for insert with check (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  );
create policy "resolution_history_ws_update" on public.resolution_history
  for update
  using (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  )
  with check (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  );
create policy "resolution_history_ws_delete" on public.resolution_history
  for delete using (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin'])
  );

-- revenue_risk_analysis
drop policy if exists "revenue_risk_ws_isolation" on public.revenue_risk_analysis;
create policy "revenue_risk_ws_select" on public.revenue_risk_analysis
  for select using (public.is_workspace_member(workspace_id));
create policy "revenue_risk_ws_insert" on public.revenue_risk_analysis
  for insert with check (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  );
create policy "revenue_risk_ws_update" on public.revenue_risk_analysis
  for update
  using (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  )
  with check (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  );
create policy "revenue_risk_ws_delete" on public.revenue_risk_analysis
  for delete using (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin'])
  );

-- revenue_recovery_analysis
drop policy if exists "revenue_recovery_ws_isolation" on public.revenue_recovery_analysis;
create policy "revenue_recovery_ws_select" on public.revenue_recovery_analysis
  for select using (public.is_workspace_member(workspace_id));
create policy "revenue_recovery_ws_insert" on public.revenue_recovery_analysis
  for insert with check (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  );
create policy "revenue_recovery_ws_update" on public.revenue_recovery_analysis
  for update
  using (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  )
  with check (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  );
create policy "revenue_recovery_ws_delete" on public.revenue_recovery_analysis
  for delete using (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin'])
  );

-- daily_briefs (Executive is read-only)
drop policy if exists "daily_briefs_ws_insert" on public.daily_briefs;
create policy "daily_briefs_ws_insert" on public.daily_briefs
  for insert with check (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  );
create policy "daily_briefs_ws_update" on public.daily_briefs
  for update
  using (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  )
  with check (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  );
create policy "daily_briefs_ws_delete" on public.daily_briefs
  for delete using (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin'])
  );

-- reports (Executive is read-only)
drop policy if exists "reports_ws_insert" on public.reports;
create policy "reports_ws_insert" on public.reports
  for insert with check (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  );
create policy "reports_ws_update" on public.reports
  for update
  using (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  )
  with check (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  );
create policy "reports_ws_delete" on public.reports
  for delete using (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin'])
  );

-- ============================================================================
-- 3. DATA INTEGRITY #7 & #9: REGRESSION HISTORY LIFECYCLE & VALIDATION GATES
-- ============================================================================
alter table public.resolution_history
  add column if not exists status text not null default 'verified'
    check (status in ('verified', 'superseded')),
  add column if not exists superseded_at timestamptz,
  add column if not exists superseded_reason text;

create index if not exists idx_resolution_history_ws_status_resolved
  on public.resolution_history(workspace_id, status, resolved_at desc);

create or replace function public.resolve_task_and_record_history(
  p_workspace_id uuid,
  p_task_code text,
  p_recovered_revenue numeric,
  p_resolution_time_hours numeric,
  p_notes text default '',
  p_evidence_file_name text default null,
  p_evidence_path text default null,
  p_evidence_bucket text default 'task-evidence'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_task record;
  v_issue record;
  v_rec record;
  v_now timestamptz := now();
  v_recovered numeric(12,2) := round(greatest(0, coalesce(p_recovered_revenue, 0))::numeric, 2);
  v_hours numeric(8,2) := round(greatest(0.1, coalesce(p_resolution_time_hours, 1))::numeric, 2);
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  if not public.has_workspace_role(
    p_workspace_id,
    array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager']
  ) then
    raise exception 'Forbidden: insufficient permissions to resolve operational tasks';
  end if;

  select * into v_task
  from public.tasks
  where workspace_id = p_workspace_id
    and task_code = p_task_code
  for update;

  if not found then
    raise exception 'Task % not found in workspace', p_task_code;
  end if;

  select * into v_issue from public.issues where id = v_task.issue_id;
  select * into v_rec from public.recommendations where id = v_task.recommendation_id;

  update public.tasks
  set status = 'Resolved',
      notes = coalesce(p_notes, v_task.notes),
      recovered_revenue_actual = v_recovered,
      resolution_time_hours = v_hours,
      evidence_file_name = coalesce(p_evidence_file_name, v_task.evidence_file_name),
      evidence_path = coalesce(p_evidence_path, v_task.evidence_path),
      evidence_bucket = coalesce(p_evidence_bucket, v_task.evidence_bucket),
      resolved_at = v_now,
      updated_at = v_now
  where id = v_task.id;

  if v_task.issue_id is not null then
    update public.issues
    set status = 'resolved',
        resolved_at = v_now,
        updated_at = v_now
    where id = v_task.issue_id
      and workspace_id = p_workspace_id;
  end if;

  if v_task.recommendation_id is not null then
    update public.recommendations
    set lifecycle_status = 'verified',
        accepted_at = coalesce(accepted_at, v_now),
        implemented_at = coalesce(implemented_at, v_now),
        verified_at = v_now,
        verified_revenue_recovered = v_recovered,
        updated_at = v_now
    where id = v_task.recommendation_id
      and workspace_id = p_workspace_id;

    insert into public.recommendation_feedback (
      workspace_id,
      recommendation_id,
      actor_user_id,
      outcome,
      verified_revenue_recovered,
      issue_validation_status,
      issue_validation_detail
    )
    values (
      p_workspace_id,
      v_task.recommendation_id,
      v_user_id,
      'verified',
      v_recovered,
      'verified_fixed',
      'Confirmed via task execution resolution'
    );
  end if;

  insert into public.resolution_history (
    workspace_id,
    task_id,
    recommendation_id,
    resolved_by,
    channel,
    category,
    sku,
    product_title,
    issue_type,
    root_cause,
    action_taken,
    assigned_team,
    time_to_resolve_hours,
    revenue_at_risk,
    recovered_revenue,
    issue_validation_status,
    issue_validation_detail,
    notes,
    evidence_file_name,
    evidence_storage_path,
    status,
    superseded_at,
    superseded_reason,
    resolved_at
  )
  values (
    p_workspace_id,
    v_task.id,
    v_task.recommendation_id,
    v_user_id,
    v_task.channel,
    v_task.category,
    v_task.sku,
    v_task.product_title,
    coalesce(v_issue.title, v_task.category),
    coalesce(v_issue.root_cause, ''),
    coalesce(v_rec.recommended_action, ''),
    v_task.assigned_role,
    v_hours,
    coalesce(v_rec.estimated_net_margin_risk_14d, 0),
    v_recovered,
    'verified_fixed',
    'Confirmed via task execution resolution',
    coalesce(p_notes, ''),
    coalesce(p_evidence_file_name, v_task.evidence_file_name),
    coalesce(p_evidence_path, v_task.evidence_path),
    'verified',
    null,
    null,
    v_now
  )
  on conflict (workspace_id, task_id) do update
    set recommendation_id = excluded.recommendation_id,
        resolved_by = excluded.resolved_by,
        time_to_resolve_hours = excluded.time_to_resolve_hours,
        recovered_revenue = excluded.recovered_revenue,
        issue_validation_status = excluded.issue_validation_status,
        issue_validation_detail = excluded.issue_validation_detail,
        notes = excluded.notes,
        evidence_file_name = coalesce(excluded.evidence_file_name, public.resolution_history.evidence_file_name),
        evidence_storage_path = coalesce(excluded.evidence_storage_path, public.resolution_history.evidence_storage_path),
        status = 'verified',
        superseded_at = null,
        superseded_reason = null,
        resolved_at = excluded.resolved_at;

  return jsonb_build_object(
    'ok', true,
    'taskId', p_task_code,
    'recoveredRevenue', v_recovered,
    'resolvedAt', v_now
  );
end;
$$;

create or replace function public.validate_recommendation_atomic(
  p_workspace_id uuid,
  p_decision_key text,
  p_verified_revenue_recovered numeric,
  p_validation_notes text default '',
  p_issue_resolved_confirmed boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_rec record;
  v_issue record;
  v_task record;
  v_now timestamptz := now();
  v_recovered numeric(12,2) := round(greatest(0, coalesce(p_verified_revenue_recovered, 0))::numeric, 2);
  v_has_evidence boolean := false;
  v_can_verify boolean := false;
  v_val_status text;
  v_val_detail text;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  if not public.has_workspace_role(
    p_workspace_id,
    array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager']
  ) then
    raise exception 'Forbidden: insufficient permissions to validate outcomes';
  end if;

  select * into v_rec
  from public.recommendations
  where workspace_id = p_workspace_id
    and decision_key = p_decision_key
  for update;

  if not found then
    raise exception 'Recommendation % not found in workspace', p_decision_key;
  end if;

  select * into v_issue from public.issues where id = v_rec.issue_id;
  select * into v_task
  from public.tasks
  where recommendation_id = v_rec.id
    and workspace_id = p_workspace_id
  limit 1;

  v_has_evidence := (
    v_task.id is not null and (
      coalesce(trim(v_task.evidence_path), '') <> ''
      or coalesce(trim(v_task.evidence_file_name), '') <> ''
    )
  );
  v_can_verify := coalesce(p_issue_resolved_confirmed, false) = true or v_has_evidence;

  if not v_can_verify then
    raise exception 'Verification requires confirming issue resolution or attaching task proof/evidence';
  end if;

  v_val_status := case when coalesce(p_issue_resolved_confirmed, true) then 'verified_fixed' else 'partial_fix' end;
  v_val_detail := coalesce(nullif(trim(p_validation_notes), ''), 'Validated by merchant operational sign-off');

  update public.recommendations
  set lifecycle_status = 'verified',
      accepted_at = coalesce(accepted_at, v_now),
      implemented_at = coalesce(implemented_at, v_now),
      verified_at = v_now,
      verified_revenue_recovered = v_recovered,
      updated_at = v_now
  where id = v_rec.id;

  if v_rec.issue_id is not null then
    update public.issues
    set status = case when coalesce(p_issue_resolved_confirmed, true) then 'resolved' else status end,
        resolved_at = case when coalesce(p_issue_resolved_confirmed, true) then v_now else resolved_at end,
        updated_at = v_now
    where id = v_rec.issue_id
      and workspace_id = p_workspace_id;
  end if;

  if v_task.id is not null then
    update public.tasks
    set status = 'Resolved',
        recovered_revenue_actual = v_recovered,
        resolution_time_hours = coalesce(resolution_time_hours, 4),
        resolved_at = coalesce(resolved_at, v_now),
        notes = case
          when coalesce(trim(p_validation_notes), '') <> '' then trim(p_validation_notes)
          else notes
        end,
        updated_at = v_now
    where id = v_task.id;

    insert into public.resolution_history (
      workspace_id,
      task_id,
      recommendation_id,
      resolved_by,
      channel,
      category,
      sku,
      product_title,
      issue_type,
      root_cause,
      action_taken,
      assigned_team,
      time_to_resolve_hours,
      revenue_at_risk,
      recovered_revenue,
      issue_validation_status,
      issue_validation_detail,
      notes,
      evidence_file_name,
      evidence_storage_path,
      status,
      superseded_at,
      superseded_reason,
      resolved_at
    )
    values (
      p_workspace_id,
      v_task.id,
      v_rec.id,
      v_user_id,
      v_rec.channel,
      v_rec.category,
      v_rec.sku,
      coalesce(v_issue.product_title, v_task.product_title, v_rec.sku),
      coalesce(v_issue.title, v_rec.category),
      coalesce(v_issue.root_cause, ''),
      v_rec.recommended_action,
      v_rec.owner_role,
      coalesce(v_task.resolution_time_hours, 4),
      coalesce(v_rec.estimated_net_margin_risk_14d, 0),
      v_recovered,
      v_val_status,
      v_val_detail,
      coalesce(p_validation_notes, ''),
      v_task.evidence_file_name,
      v_task.evidence_path,
      'verified',
      null,
      null,
      v_now
    )
    on conflict (workspace_id, task_id) do update
      set recommendation_id = excluded.recommendation_id,
          resolved_by = excluded.resolved_by,
          recovered_revenue = excluded.recovered_revenue,
          issue_validation_status = excluded.issue_validation_status,
          issue_validation_detail = excluded.issue_validation_detail,
          notes = case when excluded.notes <> '' then excluded.notes else public.resolution_history.notes end,
          status = 'verified',
          superseded_at = null,
          superseded_reason = null,
          resolved_at = excluded.resolved_at;
  end if;

  insert into public.recommendation_feedback (
    workspace_id,
    recommendation_id,
    actor_user_id,
    outcome,
    rejection_note,
    verified_revenue_recovered,
    issue_validation_status,
    issue_validation_detail
  )
  values (
    p_workspace_id,
    v_rec.id,
    v_user_id,
    'verified',
    nullif(trim(p_validation_notes), ''),
    v_recovered,
    v_val_status,
    v_val_detail
  );

  return jsonb_build_object(
    'ok', true,
    'decisionId', p_decision_key,
    'verifiedRevenueRecovered', v_recovered
  );
end;
$$;

-- ============================================================================
-- 4. SCALABILITY #11: SQL-SIDE INCREMENTAL KPI RECOMPUTATION RPC
-- ============================================================================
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

-- ============================================================================
-- 5. SCALABILITY #12: SERVER-PAGINATED WAR ROOM QUERY RPC
-- ============================================================================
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

-- ============================================================================
-- 6. OPERATIONS DIRECTOR #14: EXCLUDE SUPERSEDED HISTORY & TIE-BREAK TOP DECISIONS
-- ============================================================================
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
  if auth.role() <> 'service_role' and not public.is_workspace_member(p_workspace_id) then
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
