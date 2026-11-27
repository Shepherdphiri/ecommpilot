-- EcomPilot AI - SaaS Usability & Team Collaboration Schema Extension
-- Adds team invitation workflow, last_active tracking, notification preferences, and workspace audit trail.

-- 1. Extend workspace_members with last_active_at tracking
alter table public.workspace_members
  add column if not exists last_active_at timestamptz not null default now();

-- 2. Extend users_profiles with notification preferences
alter table public.users_profiles
  add column if not exists notification_preferences jsonb not null default '{
    "dailyBrief": true,
    "criticalAlerts": true,
    "stockoutAlerts": true,
    "weeklyDigest": true,
    "briefTime": "06:30"
  }'::jsonb;

-- 3. Workspace Invitations
create table if not exists public.workspace_invites (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  email text not null,
  role text not null check (
    role in (
      'Owner',
      'Admin',
      'Inventory Manager',
      'Content Manager',
      'Marketplace Manager',
      'Executive'
    )
  ),
  invited_by uuid references auth.users(id) on delete set null,
  invited_by_email text,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'cancelled', 'expired')),
  invite_token uuid not null default gen_random_uuid(),
  last_sent_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '14 days'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists idx_workspace_invites_pending_unique
  on public.workspace_invites(workspace_id, lower(email))
  where status = 'pending';

create index if not exists idx_workspace_invites_ws_status
  on public.workspace_invites(workspace_id, status, created_at desc);

create trigger trg_workspace_invites_updated_at
before update on public.workspace_invites
for each row execute function public.set_updated_at();

-- 4. Workspace Audit Trail (User Invited, Role Changed, Access Removed/Suspended, Workspace Updated)
create table if not exists public.workspace_audit_logs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  actor_user_id uuid references auth.users(id) on delete set null,
  actor_email text not null,
  action_type text not null check (
    action_type in (
      'user_invited',
      'invite_resent',
      'invite_cancelled',
      'invite_accepted',
      'role_changed',
      'access_suspended',
      'access_reactivated',
      'access_removed',
      'workspace_created',
      'workspace_updated'
    )
  ),
  target_email text,
  details text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_workspace_audit_logs_ws_created
  on public.workspace_audit_logs(workspace_id, created_at desc);

-- 5. Enable RLS & define strict workspace policies
alter table public.workspace_invites enable row level security;
alter table public.workspace_audit_logs enable row level security;

-- Allow teammates in the same active workspace to view each other's basic profile (name/email)
drop policy if exists "users_profiles_select_teammates" on public.users_profiles;
create policy "users_profiles_select_teammates" on public.users_profiles
  for select using (
    id = auth.uid()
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

-- Workspace invites: active members can view pending roster; Owner/Admin manage invites
drop policy if exists "workspace_invites_select" on public.workspace_invites;
create policy "workspace_invites_select" on public.workspace_invites
  for select using (
    public.is_workspace_member(workspace_id)
    or lower(email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  );

drop policy if exists "workspace_invites_manage_admin" on public.workspace_invites;
create policy "workspace_invites_manage_admin" on public.workspace_invites
  for all using (public.has_workspace_role(workspace_id, array['Owner', 'Admin']))
  with check (public.has_workspace_role(workspace_id, array['Owner', 'Admin']));

-- Workspace audit logs: active members can read audit trail; Owner/Admin write
drop policy if exists "workspace_audit_logs_select" on public.workspace_audit_logs;
create policy "workspace_audit_logs_select" on public.workspace_audit_logs
  for select using (public.is_workspace_member(workspace_id));

drop policy if exists "workspace_audit_logs_insert_admin" on public.workspace_audit_logs;
create policy "workspace_audit_logs_insert_admin" on public.workspace_audit_logs
  for insert with check (public.has_workspace_role(workspace_id, array['Owner', 'Admin']));

-- 6. RPC to accept any pending invites matching the authenticated user's email
create or replace function public.accept_pending_workspace_invites()
returns integer
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_user_id uuid := auth.uid();
  v_email text;
  v_accepted integer := 0;
  rec record;
begin
  if v_user_id is null then
    return 0;
  end if;

  select lower(email) into v_email from auth.users where id = v_user_id;
  if v_email is null or v_email = '' then
    return 0;
  end if;

  for rec in
    select id, workspace_id, role
    from public.workspace_invites
    where lower(email) = v_email
      and status = 'pending'
      and expires_at > now()
  loop
    insert into public.workspace_members (workspace_id, user_id, role, status, last_active_at)
    values (rec.workspace_id, v_user_id, rec.role, 'active', now())
    on conflict (workspace_id, user_id) do update
      set role = excluded.role,
          status = 'active',
          last_active_at = now(),
          updated_at = now();

    update public.workspace_invites
      set status = 'accepted',
          updated_at = now()
      where id = rec.id;

    insert into public.workspace_audit_logs (workspace_id, actor_user_id, actor_email, action_type, target_email, details)
    values (
      rec.workspace_id,
      v_user_id,
      v_email,
      'invite_accepted',
      v_email,
      format('%s accepted invitation as %s', v_email, rec.role)
    );

    v_accepted := v_accepted + 1;
  end loop;

  return v_accepted;
end;
$$;

revoke all on function public.accept_pending_workspace_invites() from public;
grant execute on function public.accept_pending_workspace_invites() to authenticated;

-- 7. Update handle_new_user so invited users are automatically linked upon signup
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  rec record;
  v_first_ws uuid;
begin
  insert into public.users_profiles (id, email, full_name)
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data ->> 'full_name', split_part(coalesce(new.email, 'merchant'), '@', 1))
  )
  on conflict (id) do update
    set email = excluded.email,
        full_name = coalesce(excluded.full_name, public.users_profiles.full_name),
        updated_at = now();

  if coalesce(new.email, '') <> '' then
    for rec in
      select id, workspace_id, role
      from public.workspace_invites
      where lower(email) = lower(new.email)
        and status = 'pending'
        and expires_at > now()
    loop
      insert into public.workspace_members (workspace_id, user_id, role, status, last_active_at)
      values (rec.workspace_id, new.id, rec.role, 'active', now())
      on conflict (workspace_id, user_id) do update
        set role = excluded.role,
            status = 'active',
            last_active_at = now(),
            updated_at = now();

      update public.workspace_invites
        set status = 'accepted',
            updated_at = now()
        where id = rec.id;

      insert into public.workspace_audit_logs (workspace_id, actor_user_id, actor_email, action_type, target_email, details)
      values (
        rec.workspace_id,
        new.id,
        lower(new.email),
        'invite_accepted',
        lower(new.email),
        format('%s accepted invitation as %s', lower(new.email), rec.role)
      );

      if v_first_ws is null then
        v_first_ws := rec.workspace_id;
      end if;
    end loop;

    if v_first_ws is not null then
      update public.users_profiles
        set default_workspace_id = coalesce(default_workspace_id, v_first_ws),
            updated_at = now()
        where id = new.id;
    end if;
  end if;

  return new;
end;
$$;

-- 8. Grants for authenticated clients
grant select, insert, update, delete on public.workspace_invites to authenticated;
grant select, insert on public.workspace_audit_logs to authenticated;
