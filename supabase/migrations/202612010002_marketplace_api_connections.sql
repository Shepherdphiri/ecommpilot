-- Private OAuth state and encrypted credentials for live marketplace connections.

create table if not exists public.marketplace_oauth_states (
  state_hash text primary key,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  shop_domain text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

alter table public.marketplace_oauth_states enable row level security;
revoke all on public.marketplace_oauth_states from public, anon, authenticated;
grant all on public.marketplace_oauth_states to service_role;

create table if not exists public.marketplace_connection_secrets (
  connection_id uuid primary key references public.marketplace_connections(id) on delete cascade,
  access_token_ciphertext text not null,
  refresh_token_ciphertext text not null,
  access_token_expires_at timestamptz not null,
  refresh_token_expires_at timestamptz not null,
  granted_scopes text[] not null default '{}',
  updated_at timestamptz not null default now()
);

alter table public.marketplace_connection_secrets enable row level security;
revoke all on public.marketplace_connection_secrets from public, anon, authenticated;
grant all on public.marketplace_connection_secrets to service_role;

create table if not exists public.marketplace_sync_runs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  connection_id uuid not null references public.marketplace_connections(id) on delete cascade,
  actor_user_id uuid references auth.users(id) on delete set null,
  status text not null check (status in ('running', 'completed', 'failed')),
  products_synced integer not null default 0 check (products_synced >= 0),
  inventory_synced integer not null default 0 check (inventory_synced >= 0),
  error_message text,
  started_at timestamptz not null default now(),
  completed_at timestamptz
);

create index if not exists idx_marketplace_sync_runs_ws_started
  on public.marketplace_sync_runs(workspace_id, started_at desc);

create unique index if not exists idx_marketplace_sync_runs_one_active_connection
  on public.marketplace_sync_runs(connection_id)
  where status = 'running';

alter table public.marketplace_sync_runs enable row level security;
grant all on public.marketplace_sync_runs to service_role;

create policy "marketplace_sync_runs_select_member"
  on public.marketplace_sync_runs for select
  using (public.is_workspace_member(workspace_id));

grant select on public.marketplace_sync_runs to authenticated;
