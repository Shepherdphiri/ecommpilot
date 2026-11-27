-- EcomPilot AI - Phase 2: Auth Profile Sync & Workspace Provisioning RPCs

-- Automatically create users_profiles row on Supabase Auth user signup
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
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
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row execute function public.handle_new_user();

-- Atomically create a merchant workspace, assign current user as Owner, and return workspace id
drop function if exists public.create_workspace_for_current_user(text, text);

create or replace function public.create_workspace_for_current_user(
  p_name text,
  p_currency text default 'ZAR'
)
returns uuid
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_user_id uuid := auth.uid();
  v_email text;
  v_full_name text;
  v_clean_name text := trim(coalesce(p_name, ''));
  v_currency text := coalesce(nullif(upper(trim(p_currency)), ''), 'ZAR');
  v_slug text;
  v_workspace_id uuid;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  if char_length(v_clean_name) < 2 then
    raise exception 'Workspace name must be at least 2 characters';
  end if;

  if v_currency not in ('ZAR', 'USD', 'EUR', 'GBP') then
    v_currency := 'ZAR';
  end if;

  v_slug := regexp_replace(lower(v_clean_name), '[^a-z0-9]+', '-', 'g');
  v_slug := trim(both '-' from v_slug);
  if v_slug = '' then
    v_slug := 'workspace';
  end if;
  v_slug := v_slug || '-' || substr(gen_random_uuid()::text, 1, 6);

  insert into public.workspaces (name, slug, default_currency, owner_user_id)
  values (v_clean_name, v_slug, v_currency, v_user_id)
  returning id into v_workspace_id;

  insert into public.workspace_members (workspace_id, user_id, role, status)
  values (v_workspace_id, v_user_id, 'Owner', 'active')
  on conflict (workspace_id, user_id) do update
    set role = 'Owner',
        status = 'active',
        updated_at = now();

  select u.email, coalesce(u.raw_user_meta_data ->> 'full_name', split_part(coalesce(u.email, 'merchant'), '@', 1))
  into v_email, v_full_name
  from auth.users u
  where u.id = v_user_id;

  insert into public.users_profiles (id, email, full_name, default_workspace_id)
  values (v_user_id, coalesce(v_email, ''), v_full_name, v_workspace_id)
  on conflict (id) do update
    set default_workspace_id = v_workspace_id,
        updated_at = now();

  return v_workspace_id;
end;
$$;

revoke all on function public.create_workspace_for_current_user(text, text) from public;
grant execute on function public.create_workspace_for_current_user(text, text) to authenticated;
