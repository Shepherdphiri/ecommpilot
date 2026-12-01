-- Platform administration roles, cross-workspace read access, and audited controls.

alter table public.users_profiles
  add column if not exists platform_role text
  check (platform_role in ('platform_admin', 'platform_owner'));

alter table public.workspaces
  add column if not exists status text not null default 'active'
  check (status in ('active', 'suspended'));

create or replace function public.is_platform_owner()
returns boolean
language sql
stable
security definer
set search_path = public, auth
set row_security = off
as $$
  select exists (
    select 1
    from public.users_profiles up
    where up.id = auth.uid()
      and up.platform_role = 'platform_owner'
  );
$$;

revoke all on function public.is_platform_owner() from public, anon;
grant execute on function public.is_platform_owner() to authenticated;

create or replace function public.is_workspace_member(p_workspace_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
set row_security = off
as $$
  select exists (
    select 1
    from public.workspace_members wm
    join public.workspaces w on w.id = wm.workspace_id
    where wm.workspace_id = p_workspace_id
      and wm.user_id = auth.uid()
      and wm.status = 'active'
      and w.status = 'active'
  );
$$;

create or replace function public.has_workspace_role(p_workspace_id uuid, p_roles text[])
returns boolean
language sql
stable
security definer
set search_path = public
set row_security = off
as $$
  select exists (
    select 1
    from public.workspace_members wm
    join public.workspaces w on w.id = wm.workspace_id
    where wm.workspace_id = p_workspace_id
      and wm.user_id = auth.uid()
      and wm.status = 'active'
      and w.status = 'active'
      and wm.role = any(p_roles)
  );
$$;

drop policy if exists "users_profiles_select_own" on public.users_profiles;
create policy "users_profiles_select_own" on public.users_profiles
  for select using (id = auth.uid() or public.is_platform_owner());

drop policy if exists "users_profiles_select_teammates" on public.users_profiles;
create policy "users_profiles_select_teammates" on public.users_profiles
  for select using (
    id = auth.uid()
    or public.is_platform_owner()
    or exists (
      select 1
      from public.workspace_members wm_self
      join public.workspace_members wm_peer
        on wm_self.workspace_id = wm_peer.workspace_id
      where wm_self.user_id = auth.uid()
        and wm_self.status = 'active'
        and wm_peer.user_id = public.users_profiles.id
    )
  );

drop policy if exists "workspaces_select_member" on public.workspaces;
create policy "workspaces_select_member" on public.workspaces
  for select using (
    public.is_platform_owner()
    or (status = 'active' and (public.is_workspace_member(id) or owner_user_id = auth.uid()))
  );

drop policy if exists "workspace_members_select" on public.workspace_members;
create policy "workspace_members_select" on public.workspace_members
  for select using (
    public.is_platform_owner()
    or public.is_workspace_member(workspace_id)
    or user_id = auth.uid()
  );

drop policy if exists "marketplace_connections_select" on public.marketplace_connections;
create policy "marketplace_connections_select" on public.marketplace_connections
  for select using (public.is_platform_owner() or public.is_workspace_member(workspace_id));

drop policy if exists "marketplace_uploads_select" on public.marketplace_uploads;
create policy "marketplace_uploads_select" on public.marketplace_uploads
  for select using (public.is_platform_owner() or public.is_workspace_member(workspace_id));

create table if not exists public.platform_audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor_user_id uuid references auth.users(id) on delete set null,
  actor_email text not null,
  action_type text not null,
  target_type text not null,
  target_id uuid,
  target_label text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_platform_audit_logs_created
  on public.platform_audit_logs(created_at desc);

alter table public.platform_audit_logs enable row level security;

create policy "platform_audit_logs_select_owner" on public.platform_audit_logs
  for select using (public.is_platform_owner());

grant select on public.platform_audit_logs to authenticated;
revoke insert, update, delete on public.platform_audit_logs from authenticated, anon;

create policy "platform_owner_storage_read"
on storage.objects for select
to authenticated
using (
  bucket_id in (
    'shopify-uploads', 'takealot-uploads', 'amazon-uploads', 'makro-uploads', 'leroy-uploads'
  )
  and public.is_platform_owner()
);

drop policy if exists "workspace_audit_logs_select" on public.workspace_audit_logs;
drop policy if exists "workspace_audit_logs_select_owner" on public.workspace_audit_logs;
create policy "workspace_audit_logs_select_owner" on public.workspace_audit_logs
  for select using (public.is_platform_owner() or public.is_workspace_member(workspace_id));

create or replace function public.protect_platform_role()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.platform_role is distinct from old.platform_role
     and coalesce(current_setting('app.platform_role_change', true), '') <> 'true' then
    raise exception 'Forbidden: platform roles can only be changed by platform administration.';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_protect_platform_role on public.users_profiles;
create trigger trg_protect_platform_role
before update on public.users_profiles
for each row execute function public.protect_platform_role();

create or replace function public.protect_workspace_status()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status is distinct from old.status
     and coalesce(current_setting('app.platform_workspace_status_change', true), '') <> 'true' then
    raise exception 'Forbidden: workspace status can only be changed by platform administration.';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_protect_workspace_status on public.workspaces;
create trigger trg_protect_workspace_status
before update on public.workspaces
for each row execute function public.protect_workspace_status();

create or replace function public.write_platform_audit_event(
  p_action_type text,
  p_target_type text,
  p_target_id uuid,
  p_target_label text,
  p_metadata jsonb default '{}'::jsonb
)
returns void
language plpgsql
security definer
set search_path = public, auth
as $$
begin
  if not public.is_platform_owner() then
    raise exception 'Forbidden: platform owner access is required.';
  end if;

  insert into public.platform_audit_logs (
    actor_user_id, actor_email, action_type, target_type, target_id, target_label, metadata
  )
  values (
    auth.uid(),
    coalesce(auth.jwt() ->> 'email', 'unknown'),
    p_action_type,
    p_target_type,
    p_target_id,
    p_target_label,
    coalesce(p_metadata, '{}'::jsonb)
  );
end;
$$;

revoke all on function public.write_platform_audit_event(text, text, uuid, text, jsonb)
  from public, anon, authenticated;

create or replace function public.platform_set_workspace_status(
  p_workspace_id uuid,
  p_status text
)
returns void
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_name text;
begin
  if not public.is_platform_owner() then
    raise exception 'Forbidden: platform owner access is required.';
  end if;
  if p_status is null or p_status not in ('active', 'suspended') then
    raise exception 'Invalid workspace status.';
  end if;

  perform set_config('app.platform_workspace_status_change', 'true', true);
  update public.workspaces
  set status = p_status
  where id = p_workspace_id
  returning name into v_name;

  if not found then
    raise exception 'Workspace not found.';
  end if;

  perform public.write_platform_audit_event(
    case when p_status = 'suspended' then 'workspace_suspended' else 'workspace_activated' end,
    'workspace',
    p_workspace_id,
    v_name,
    jsonb_build_object('status', p_status)
  );
end;
$$;

create or replace function public.platform_delete_workspace(p_workspace_id uuid)
returns void
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_name text;
begin
  if not public.is_platform_owner() then
    raise exception 'Forbidden: platform owner access is required.';
  end if;

  select name into v_name from public.workspaces where id = p_workspace_id;
  if not found then
    raise exception 'Workspace not found.';
  end if;

  perform public.write_platform_audit_event(
    'workspace_deleted', 'workspace', p_workspace_id, v_name, '{}'::jsonb
  );
  delete from public.workspaces where id = p_workspace_id;
end;
$$;

create or replace function public.platform_transfer_workspace_owner(
  p_workspace_id uuid,
  p_new_owner_id uuid
)
returns void
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_name text;
begin
  if not public.is_platform_owner() then
    raise exception 'Forbidden: platform owner access is required.';
  end if;

  select name into v_name from public.workspaces where id = p_workspace_id;
  if not found then
    raise exception 'Workspace not found.';
  end if;
  if not exists (select 1 from auth.users where id = p_new_owner_id) then
    raise exception 'New workspace owner was not found.';
  end if;

  update public.workspace_members
  set role = 'Admin'
  where workspace_id = p_workspace_id
    and role = 'Owner'
    and user_id <> p_new_owner_id;

  insert into public.workspace_members (workspace_id, user_id, role, status)
  values (p_workspace_id, p_new_owner_id, 'Owner', 'active')
  on conflict (workspace_id, user_id)
  do update set role = 'Owner', status = 'active';

  perform set_config('app.trusted_owner_transfer', 'true', true);
  update public.workspaces
  set owner_user_id = p_new_owner_id
  where id = p_workspace_id;

  perform public.write_platform_audit_event(
    'workspace_owner_changed',
    'workspace',
    p_workspace_id,
    v_name,
    jsonb_build_object('new_owner_id', p_new_owner_id)
  );
end;
$$;

create or replace function public.platform_set_user_role(
  p_user_id uuid,
  p_platform_role text
)
returns void
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_email text;
begin
  if not public.is_platform_owner() then
    raise exception 'Forbidden: platform owner access is required.';
  end if;
  if p_platform_role is null or p_platform_role not in ('platform_admin', 'platform_owner') then
    raise exception 'Invalid platform role.';
  end if;
  if p_user_id = auth.uid() and p_platform_role <> 'platform_owner' then
    raise exception 'Platform owners cannot remove their own owner role.';
  end if;

  select email into v_email from public.users_profiles where id = p_user_id;
  if not found then
    raise exception 'User profile not found.';
  end if;

  perform set_config('app.platform_role_change', 'true', true);
  update public.users_profiles
  set platform_role = p_platform_role
  where id = p_user_id;

  perform public.write_platform_audit_event(
    'user_platform_role_changed',
    'user',
    p_user_id,
    v_email,
    jsonb_build_object('platform_role', p_platform_role)
  );
end;
$$;

revoke all on function public.platform_set_workspace_status(uuid, text) from public, anon;
revoke all on function public.platform_delete_workspace(uuid) from public, anon;
revoke all on function public.platform_transfer_workspace_owner(uuid, uuid) from public, anon;
revoke all on function public.platform_set_user_role(uuid, text) from public, anon;

grant execute on function public.platform_set_workspace_status(uuid, text) to authenticated;
grant execute on function public.platform_delete_workspace(uuid) to authenticated;
grant execute on function public.platform_transfer_workspace_owner(uuid, uuid) to authenticated;
grant execute on function public.platform_set_user_role(uuid, text) to authenticated;
