create table if not exists public.workspace_point_balances (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  points_balance integer not null default 0 check (points_balance >= 0),
  updated_at timestamptz not null default now()
);

create table if not exists public.workspace_point_transactions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  actor_user_id uuid references auth.users(id) on delete set null,
  transaction_type text not null check (transaction_type in ('allocation', 'usage')),
  status text not null check (status in ('allocated', 'reserved', 'completed', 'refunded')),
  amount integer not null check (amount > 0),
  action_type text,
  request_id uuid unique,
  reason text,
  balance_after integer not null check (balance_after >= 0),
  created_at timestamptz not null default now(),
  completed_at timestamptz
);

alter table public.marketplace_connections
  add column if not exists credentials_configured_at timestamptz;

create table if not exists public.marketplace_api_credentials (
  connection_id uuid primary key references public.marketplace_connections(id) on delete cascade,
  credentials_ciphertext text not null,
  updated_at timestamptz not null default now()
);

create index if not exists idx_workspace_point_transactions_ws_created
  on public.workspace_point_transactions(workspace_id, created_at desc);

alter table public.workspace_point_balances enable row level security;
alter table public.workspace_point_transactions enable row level security;
alter table public.marketplace_api_credentials enable row level security;

revoke all on public.workspace_point_balances from public, anon;
revoke all on public.workspace_point_transactions from public, anon;
revoke all on public.marketplace_api_credentials from public, anon, authenticated;
grant select on public.workspace_point_balances to authenticated;
grant select on public.workspace_point_transactions to authenticated;
grant all on public.workspace_point_balances to service_role;
grant all on public.workspace_point_transactions to service_role;
grant all on public.marketplace_api_credentials to service_role;

create policy "workspace_point_balances_select_member"
  on public.workspace_point_balances for select
  using (public.is_platform_owner() or public.is_workspace_member(workspace_id));

create policy "workspace_point_transactions_select_member"
  on public.workspace_point_transactions for select
  using (public.is_platform_owner() or public.is_workspace_member(workspace_id));

insert into public.workspace_point_balances (workspace_id)
select id from public.workspaces
on conflict (workspace_id) do nothing;

create or replace function public.ensure_workspace_point_balance()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.workspace_point_balances (workspace_id)
  values (new.id)
  on conflict (workspace_id) do nothing;
  return new;
end;
$$;

drop trigger if exists trg_create_workspace_point_balance on public.workspaces;
create trigger trg_create_workspace_point_balance
after insert on public.workspaces
for each row execute function public.ensure_workspace_point_balance();

create or replace function public.platform_allocate_workspace_points(
  p_workspace_id uuid,
  p_points integer,
  p_reason text default null
)
returns integer
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_balance integer;
  v_workspace_name text;
  v_reason text := nullif(trim(coalesce(p_reason, '')), '');
begin
  if not public.is_platform_owner() then
    raise exception 'Forbidden: platform owner access is required.';
  end if;
  if p_points is null or p_points < 1 or p_points > 1000000 then
    raise exception 'Points must be between 1 and 1,000,000.';
  end if;

  select name into v_workspace_name
  from public.workspaces
  where id = p_workspace_id
  for update;
  if not found then
    raise exception 'Workspace not found.';
  end if;

  insert into public.workspace_point_balances (workspace_id, points_balance)
  values (p_workspace_id, p_points)
  on conflict (workspace_id) do update
    set points_balance = public.workspace_point_balances.points_balance + excluded.points_balance,
        updated_at = now()
  returning points_balance into v_balance;

  insert into public.workspace_point_transactions (
    workspace_id, actor_user_id, transaction_type, status, amount, reason, balance_after
  )
  values (
    p_workspace_id, auth.uid(), 'allocation', 'allocated', p_points,
    v_reason, v_balance
  );

  perform public.write_platform_audit_event(
    'workspace_points_allocated',
    'workspace',
    p_workspace_id,
    v_workspace_name,
    jsonb_build_object('points', p_points, 'balance_after', v_balance, 'reason', v_reason)
  );
  return v_balance;
end;
$$;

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
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Forbidden: point usage must be reserved by a trusted server function.';
  end if;
  if p_action_type is null or length(trim(p_action_type)) = 0 or length(p_action_type) > 80 then
    raise exception 'Invalid point usage action.';
  end if;
  if p_request_id is null then
    raise exception 'A request ID is required for point usage.';
  end if;

  select id into v_transaction_id
  from public.workspace_point_transactions
  where request_id = p_request_id;
  if found then
    return v_transaction_id;
  end if;

  update public.workspace_point_balances
  set points_balance = points_balance - 1, updated_at = now()
  where workspace_id = p_workspace_id
    and points_balance > 0
  returning points_balance into v_balance;

  if not found then
    raise exception 'INSUFFICIENT_WORKSPACE_POINTS';
  end if;

  insert into public.workspace_point_transactions (
    workspace_id, actor_user_id, transaction_type, status, amount,
    action_type, request_id, balance_after
  )
  values (
    p_workspace_id, p_actor_user_id, 'usage', 'reserved', 1,
    trim(p_action_type), p_request_id, v_balance
  )
  returning id into v_transaction_id;

  return v_transaction_id;
end;
$$;

create or replace function public.complete_workspace_point_usage(p_transaction_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Forbidden: point usage must be completed by a trusted server function.';
  end if;
  update public.workspace_point_transactions
  set status = 'completed', completed_at = now()
  where id = p_transaction_id
    and transaction_type = 'usage'
    and status = 'reserved';
  if not found then
    raise exception 'Point usage reservation was not found or is no longer active.';
  end if;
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
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Forbidden: point usage must be refunded by a trusted server function.';
  end if;

  select workspace_id, amount into v_workspace_id, v_amount
  from public.workspace_point_transactions
  where id = p_transaction_id
    and transaction_type = 'usage'
    and status = 'reserved'
  for update;

  if not found then
    return;
  end if;

  update public.workspace_point_balances
  set points_balance = points_balance + v_amount, updated_at = now()
  where workspace_id = v_workspace_id;

  update public.workspace_point_transactions
  set status = 'refunded',
      reason = nullif(trim(coalesce(p_reason, '')), ''),
      completed_at = now(),
      balance_after = (select points_balance from public.workspace_point_balances where workspace_id = v_workspace_id)
  where id = p_transaction_id;
end;
$$;

revoke all on function public.ensure_workspace_point_balance() from public, anon, authenticated;
revoke all on function public.platform_allocate_workspace_points(uuid, integer, text) from public, anon;
revoke all on function public.reserve_workspace_point_usage(uuid, uuid, text, uuid) from public, anon, authenticated;
revoke all on function public.complete_workspace_point_usage(uuid) from public, anon, authenticated;
revoke all on function public.refund_workspace_point_usage(uuid, text) from public, anon, authenticated;

grant execute on function public.platform_allocate_workspace_points(uuid, integer, text) to authenticated;
grant execute on function public.reserve_workspace_point_usage(uuid, uuid, text, uuid) to service_role;
grant execute on function public.complete_workspace_point_usage(uuid) to service_role;
grant execute on function public.refund_workspace_point_usage(uuid, text) to service_role;
