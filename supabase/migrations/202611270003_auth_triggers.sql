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

-- Atomically create a merchant workspace and assign current user as Owner
create or replace function public.create_workspace_for_current_user(
  p_name text,
  p_currency text default 'ZAR'
)
returns public.workspaces
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_slug text;
  v_ws public.workspaces;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  v_slug := lower(regexp_replace(trim(p_name), '[^a-zA-Z0-9]+', '-', 'g')) || '-' || substr(gen_random_uuid()::text, 1, 6);

  insert into public.workspaces (name, slug, default_currency, owner_user_id)
  values (trim(p_name), v_slug, coalesce(nullif(p_currency, ''), 'ZAR'), v_user_id)
  returning * into v_ws;

  insert into public.workspace_members (workspace_id, user_id, role, status)
  values (v_ws.id, v_user_id, 'Owner', 'active')
  on conflict (workspace_id, user_id) do nothing;

  update public.users_profiles
  set default_workspace_id = v_ws.id,
      updated_at = now()
  where id = v_user_id;

  return v_ws;
end;
$$;

grant execute on function public.create_workspace_for_current_user(text, text) to authenticated;
