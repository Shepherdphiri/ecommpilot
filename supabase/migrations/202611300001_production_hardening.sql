-- EcomPilot AI - Emergency Production Hardening Migration
-- Addresses:
--   1. Admin privilege escalation protection & Owner finality trigger
--   2. Audit log tampering prevention (server/RPC-only inserts)
--   3. Invitation hijacking prevention (email verification gate + explicit accept/decline RPCs)
--   4. Multi-slot strict field ownership & channel-scoped catalog isolation (no synthetic defaults)
--   5. Atomic task resolution, recommendation feedback, and outcome validation RPCs
--   6. Operations Director SQL aggregate RPC & high-scale (10k+ SKU) covering indexes

-- ============================================================================
-- 1. WORKSPACES ONBOARDING STATE & AUDIT LOG ACTION TYPES
-- ============================================================================
alter table public.workspaces
  add column if not exists onboarding_state jsonb not null default '{}'::jsonb;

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
      'workspace_created',
      'workspace_updated',
      'upload_processed',
      'security_violation'
    )
  );

-- ============================================================================
-- 2. PREVENT AUDIT LOG FORGERY & ADMIN PRIVILEGE ESCALATION
-- ============================================================================
drop policy if exists "workspace_audit_logs_insert_admin" on public.workspace_audit_logs;
revoke insert, update, delete on public.workspace_audit_logs from authenticated, anon;

-- Replace overly permissive workspace_members_manage_admin
drop policy if exists "workspace_members_manage_admin" on public.workspace_members;

create policy "workspace_members_insert_admin" on public.workspace_members
  for insert with check (
    public.has_workspace_role(workspace_id, array['Owner'])
    or (
      public.has_workspace_role(workspace_id, array['Admin'])
      and role <> 'Owner'
    )
  );

create policy "workspace_members_update_admin" on public.workspace_members
  for update
  using (
    public.has_workspace_role(workspace_id, array['Owner'])
    or (
      public.has_workspace_role(workspace_id, array['Admin'])
      and role <> 'Owner'
    )
  )
  with check (
    public.has_workspace_role(workspace_id, array['Owner'])
    or (
      public.has_workspace_role(workspace_id, array['Admin'])
      and role <> 'Owner'
    )
  );

create policy "workspace_members_delete_admin" on public.workspace_members
  for delete using (
    public.has_workspace_role(workspace_id, array['Owner'])
    or (
      public.has_workspace_role(workspace_id, array['Admin'])
      and role <> 'Owner'
    )
  );

-- Harden workspace_invites RLS so Admins cannot invite or escalate to Owner
drop policy if exists "workspace_invites_manage_admin" on public.workspace_invites;

create policy "workspace_invites_select_owner_admin_or_target" on public.workspace_invites
  for select using (
    public.is_workspace_member(workspace_id)
    or lower(email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  );

create policy "workspace_invites_insert_admin" on public.workspace_invites
  for insert with check (
    public.has_workspace_role(workspace_id, array['Owner'])
    or (
      public.has_workspace_role(workspace_id, array['Admin'])
      and role <> 'Owner'
    )
  );

create policy "workspace_invites_update_admin" on public.workspace_invites
  for update
  using (
    public.has_workspace_role(workspace_id, array['Owner'])
    or (
      public.has_workspace_role(workspace_id, array['Admin'])
      and role <> 'Owner'
    )
  )
  with check (
    public.has_workspace_role(workspace_id, array['Owner'])
    or (
      public.has_workspace_role(workspace_id, array['Admin'])
      and role <> 'Owner'
    )
  );

create policy "workspace_invites_delete_admin" on public.workspace_invites
  for delete using (
    public.has_workspace_role(workspace_id, array['Owner'])
    or (
      public.has_workspace_role(workspace_id, array['Admin'])
      and role <> 'Owner'
    )
  );

-- Database trigger enforcing Owner immutability and final Owner protection
create or replace function public.protect_workspace_ownership()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor_id uuid := auth.uid();
  v_actor_role text;
  v_other_owners integer;
  v_ws_exists boolean;
begin
  -- Enforce role-based Owner protection when executed in an authenticated user context
  if v_actor_id is not null and coalesce(current_setting('app.trusted_rpc', true), '') <> 'true' then
    select wm.role into v_actor_role
    from public.workspace_members wm
    where wm.workspace_id = coalesce(new.workspace_id, old.workspace_id)
      and wm.user_id = v_actor_id
      and wm.status = 'active';

    if v_actor_role is distinct from 'Owner' then
      if TG_OP = 'INSERT' and new.role = 'Owner' then
        raise exception 'Forbidden: only a Workspace Owner can assign Owner role';
      end if;
      if TG_OP = 'UPDATE' and (old.role = 'Owner' or new.role = 'Owner') then
        raise exception 'Forbidden: only a Workspace Owner can modify or promote an Owner';
      end if;
      if TG_OP = 'DELETE' and old.role = 'Owner' then
        raise exception 'Forbidden: only a Workspace Owner can remove an Owner';
      end if;
    end if;
  end if;

  -- Unconditionally protect the final active Owner of an existing workspace
  if TG_OP = 'UPDATE' then
    if old.role = 'Owner' and old.status = 'active' and (new.role <> 'Owner' or new.status <> 'active') then
      select count(*) into v_other_owners
      from public.workspace_members wm
      where wm.workspace_id = old.workspace_id
        and wm.id <> old.id
        and wm.role = 'Owner'
        and wm.status = 'active';
      if v_other_owners = 0 then
        raise exception 'Cannot demote or suspend the final active Owner of this workspace';
      end if;
    end if;
    return new;
  elsif TG_OP = 'DELETE' then
    if old.role = 'Owner' and old.status = 'active' then
      -- Allow cascading delete when the parent workspace itself has already been removed
      select exists (select 1 from public.workspaces w where w.id = old.workspace_id) into v_ws_exists;
      if v_ws_exists then
        select count(*) into v_other_owners
        from public.workspace_members wm
        where wm.workspace_id = old.workspace_id
          and wm.id <> old.id
          and wm.role = 'Owner'
          and wm.status = 'active';
        if v_other_owners = 0 then
          raise exception 'Cannot remove the final active Owner of this workspace';
        end if;
      end if;
    end if;
    return old;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_protect_workspace_ownership on public.workspace_members;
create trigger trg_protect_workspace_ownership
before insert or update or delete on public.workspace_members
for each row execute function public.protect_workspace_ownership();

-- ============================================================================
-- 3. INVITATION HIJACKING FIX (VERIFIED EMAIL GATE & EXPLICIT ACCEPT/DECLINE)
-- ============================================================================
create or replace function public.link_verified_invites_for_user(
  p_user_id uuid,
  p_email text
)
returns integer
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_email text := lower(trim(coalesce(p_email, '')));
  v_confirmed timestamptz;
  v_accepted integer := 0;
  v_first_ws uuid;
  rec record;
begin
  if p_user_id is null or v_email = '' then
    return 0;
  end if;

  select u.email_confirmed_at into v_confirmed
  from auth.users u
  where u.id = p_user_id and lower(coalesce(u.email, '')) = v_email;

  if v_confirmed is null then
    return 0;
  end if;

  perform set_config('app.trusted_rpc', 'true', true);

  for rec in
    select id, workspace_id, role
    from public.workspace_invites
    where lower(email) = v_email
      and status = 'pending'
      and expires_at > now()
    order by created_at asc
  loop
    insert into public.workspace_members (workspace_id, user_id, role, status, last_active_at)
    values (rec.workspace_id, p_user_id, rec.role, 'active', now())
    on conflict (workspace_id, user_id) do update
      set role = case
            when public.workspace_members.role = 'Owner' then 'Owner'
            else excluded.role
          end,
          status = 'active',
          last_active_at = now(),
          updated_at = now();

    update public.workspace_invites
      set status = 'accepted',
          updated_at = now()
      where id = rec.id;

    insert into public.workspace_audit_logs (
      workspace_id, actor_user_id, actor_email, action_type, target_email, details
    )
    values (
      rec.workspace_id,
      p_user_id,
      v_email,
      'invite_accepted',
      v_email,
      format('%s verified email and accepted invitation as %s', v_email, rec.role)
    );

    if v_first_ws is null then
      v_first_ws := rec.workspace_id;
    end if;
    v_accepted := v_accepted + 1;
  end loop;

  if v_first_ws is not null then
    update public.users_profiles
      set default_workspace_id = coalesce(default_workspace_id, v_first_ws),
          updated_at = now()
      where id = p_user_id;
  end if;

  return v_accepted;
end;
$$;

-- Signup trigger only links pending invites when email is already confirmed
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public, auth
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

  if new.email_confirmed_at is not null and coalesce(new.email, '') <> '' then
    perform public.link_verified_invites_for_user(new.id, new.email);
  end if;

  return new;
end;
$$;

create or replace function public.handle_user_email_confirmed()
returns trigger
language plpgsql
security definer
set search_path = public, auth
as $$
begin
  if new.email_confirmed_at is not null
     and coalesce(new.email, '') <> ''
     and (old.email_confirmed_at is null or lower(coalesce(old.email, '')) <> lower(new.email)) then
    insert into public.users_profiles (id, email, full_name)
    values (
      new.id,
      new.email,
      coalesce(new.raw_user_meta_data ->> 'full_name', split_part(new.email, '@', 1))
    )
    on conflict (id) do update
      set email = excluded.email,
          updated_at = now();

    perform public.link_verified_invites_for_user(new.id, new.email);
  end if;
  return new;
end;
$$;

drop trigger if exists on_auth_user_email_confirmed on auth.users;
create trigger on_auth_user_email_confirmed
after update of email_confirmed_at, email on auth.users
for each row execute function public.handle_user_email_confirmed();

create or replace function public.accept_pending_workspace_invites()
returns integer
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_user_id uuid := auth.uid();
  v_email text;
  v_confirmed timestamptz;
begin
  if v_user_id is null then
    return 0;
  end if;

  select lower(email), email_confirmed_at
  into v_email, v_confirmed
  from auth.users
  where id = v_user_id;

  if v_email is null or v_email = '' or v_confirmed is null then
    return 0;
  end if;

  return public.link_verified_invites_for_user(v_user_id, v_email);
end;
$$;

revoke all on function public.accept_pending_workspace_invites() from public;
grant execute on function public.accept_pending_workspace_invites() to authenticated;

create or replace function public.get_my_pending_invites()
returns table (
  id uuid,
  workspace_id uuid,
  workspace_name text,
  workspace_currency text,
  email text,
  role text,
  invited_by_email text,
  created_at timestamptz,
  expires_at timestamptz
)
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_user_id uuid := auth.uid();
  v_email text;
  v_confirmed timestamptz;
begin
  if v_user_id is null then
    return;
  end if;

  select lower(u.email), u.email_confirmed_at
  into v_email, v_confirmed
  from auth.users u
  where u.id = v_user_id;

  if v_email is null or v_email = '' or v_confirmed is null then
    return;
  end if;

  return query
  select
    wi.id,
    wi.workspace_id,
    w.name as workspace_name,
    w.default_currency as workspace_currency,
    wi.email,
    wi.role,
    wi.invited_by_email,
    wi.created_at,
    wi.expires_at
  from public.workspace_invites wi
  join public.workspaces w on w.id = wi.workspace_id
  where lower(wi.email) = v_email
    and wi.status = 'pending'
    and wi.expires_at > now()
  order by wi.created_at desc;
end;
$$;

revoke all on function public.get_my_pending_invites() from public;
grant execute on function public.get_my_pending_invites() to authenticated;

create or replace function public.accept_workspace_invite(p_invite_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_user_id uuid := auth.uid();
  v_email text;
  v_confirmed timestamptz;
  v_inv record;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  select lower(email), email_confirmed_at
  into v_email, v_confirmed
  from auth.users
  where id = v_user_id;

  if v_confirmed is null then
    raise exception 'Email verification is required before accepting a workspace invitation';
  end if;

  select wi.* into v_inv
  from public.workspace_invites wi
  where wi.id = p_invite_id
    and lower(wi.email) = v_email
    and wi.status = 'pending'
    and wi.expires_at > now();

  if not found then
    raise exception 'Pending invitation not found or expired';
  end if;

  perform set_config('app.trusted_rpc', 'true', true);

  insert into public.workspace_members (workspace_id, user_id, role, status, last_active_at)
  values (v_inv.workspace_id, v_user_id, v_inv.role, 'active', now())
  on conflict (workspace_id, user_id) do update
    set role = case
          when public.workspace_members.role = 'Owner' then 'Owner'
          else excluded.role
        end,
        status = 'active',
        last_active_at = now(),
        updated_at = now();

  update public.workspace_invites
    set status = 'accepted',
        updated_at = now()
    where id = v_inv.id;

  update public.users_profiles
    set default_workspace_id = coalesce(default_workspace_id, v_inv.workspace_id),
        updated_at = now()
    where id = v_user_id;

  insert into public.workspace_audit_logs (
    workspace_id, actor_user_id, actor_email, action_type, target_email, details
  )
  values (
    v_inv.workspace_id,
    v_user_id,
    v_email,
    'invite_accepted',
    v_email,
    format('%s accepted invitation as %s', v_email, v_inv.role)
  );

  return v_inv.workspace_id;
end;
$$;

revoke all on function public.accept_workspace_invite(uuid) from public;
grant execute on function public.accept_workspace_invite(uuid) to authenticated;

create or replace function public.decline_workspace_invite(p_invite_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_user_id uuid := auth.uid();
  v_email text;
  v_confirmed timestamptz;
  v_inv record;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  select lower(email), email_confirmed_at
  into v_email, v_confirmed
  from auth.users
  where id = v_user_id;

  if v_confirmed is null then
    raise exception 'Email verification required';
  end if;

  select wi.* into v_inv
  from public.workspace_invites wi
  where wi.id = p_invite_id
    and lower(wi.email) = v_email
    and wi.status = 'pending';

  if not found then
    return false;
  end if;

  update public.workspace_invites
    set status = 'cancelled',
        updated_at = now()
    where id = v_inv.id;

  insert into public.workspace_audit_logs (
    workspace_id, actor_user_id, actor_email, action_type, target_email, details
  )
  values (
    v_inv.workspace_id,
    v_user_id,
    v_email,
    'invite_declined',
    v_email,
    format('%s declined invitation as %s', v_email, v_inv.role)
  );

  return true;
end;
$$;

revoke all on function public.decline_workspace_invite(uuid) from public;
grant execute on function public.decline_workspace_invite(uuid) to authenticated;

-- Harden create_workspace_for_current_user: preserve existing default workspace & log audit event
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

  perform set_config('app.trusted_rpc', 'true', true);

  insert into public.workspaces (name, slug, default_currency, owner_user_id)
  values (v_clean_name, v_slug, v_currency, v_user_id)
  returning id into v_workspace_id;

  insert into public.workspace_members (workspace_id, user_id, role, status, last_active_at)
  values (v_workspace_id, v_user_id, 'Owner', 'active', now())
  on conflict (workspace_id, user_id) do update
    set role = 'Owner',
        status = 'active',
        last_active_at = now(),
        updated_at = now();

  select u.email, coalesce(u.raw_user_meta_data ->> 'full_name', split_part(coalesce(u.email, 'merchant'), '@', 1))
  into v_email, v_full_name
  from auth.users u
  where u.id = v_user_id;

  insert into public.users_profiles (id, email, full_name, default_workspace_id)
  values (v_user_id, coalesce(v_email, ''), v_full_name, v_workspace_id)
  on conflict (id) do update
    set default_workspace_id = coalesce(public.users_profiles.default_workspace_id, v_workspace_id),
        updated_at = now();

  insert into public.workspace_audit_logs (
    workspace_id, actor_user_id, actor_email, action_type, target_email, details
  )
  values (
    v_workspace_id,
    v_user_id,
    coalesce(v_email, 'owner'),
    'workspace_created',
    coalesce(v_email, ''),
    format('Created workspace "%s" (%s)', v_clean_name, v_currency)
  );

  return v_workspace_id;
end;
$$;

-- ============================================================================
-- 4. CHANNEL-SCOPED CATALOG COLUMNS & NULLABLE DATA INTEGRITY (NO SYNTHETIC DEFAULTS)
-- ============================================================================
alter table public.products
  alter column category drop not null,
  alter column category drop default,
  alter column collection drop not null,
  alter column collection drop default,
  alter column base_unit_cost drop not null,
  alter column base_unit_cost drop default;

alter table public.product_channels
  add column if not exists channel_title text,
  add column if not exists category text,
  add column if not exists collection text,
  add column if not exists brand text,
  add column if not exists gtin_barcode text;

-- Backfill channel-scoped metadata from products only if missing
update public.product_channels pc
set channel_title = coalesce(pc.channel_title, p.title),
    category = coalesce(pc.category, p.category),
    collection = coalesce(pc.collection, p.collection),
    brand = coalesce(pc.brand, p.brand),
    gtin_barcode = coalesce(pc.gtin_barcode, p.gtin_barcode)
from public.products p
where p.id = pc.product_id
  and (pc.channel_title is null or pc.category is null or pc.collection is null);

-- Drop restrictive non-null checks on product_channels and replace with null-safe checks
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
      and t.relname = 'product_channels'
      and c.contype = 'c'
      and (
        pg_get_constraintdef(c.oid) ~* '(selling_price|unit_cost|msrp|image_count|title_length|attribute_completion_pct|description_chars|review_rating|return_rate_pct|listing_status)'
      )
  loop
    execute format('alter table public.product_channels drop constraint if exists %I', v_conname);
  end loop;
end $$;

alter table public.product_channels
  alter column selling_price drop not null,
  alter column selling_price drop default,
  alter column unit_cost drop not null,
  alter column unit_cost drop default,
  alter column msrp drop not null,
  alter column msrp drop default,
  alter column buy_box_owned drop not null,
  alter column buy_box_owned drop default,
  alter column listing_status drop not null,
  alter column listing_status drop default,
  alter column image_count drop not null,
  alter column image_count drop default,
  alter column title_length drop not null,
  alter column title_length drop default,
  alter column has_brand_attribute drop not null,
  alter column has_brand_attribute drop default,
  alter column has_barcode_gtin drop not null,
  alter column has_barcode_gtin drop default,
  alter column attribute_completion_pct drop not null,
  alter column attribute_completion_pct drop default,
  alter column category_compliant drop not null,
  alter column category_compliant drop default,
  alter column description_chars drop not null,
  alter column description_chars drop default,
  alter column review_rating drop not null,
  alter column review_rating drop default,
  alter column return_rate_pct drop not null,
  alter column return_rate_pct drop default;

alter table public.product_channels
  add constraint product_channels_selling_price_null_check check (selling_price is null or selling_price > 0),
  add constraint product_channels_unit_cost_null_check check (unit_cost is null or unit_cost >= 0),
  add constraint product_channels_msrp_null_check check (msrp is null or msrp >= 0),
  add constraint product_channels_listing_status_null_check check (
    listing_status is null or listing_status in ('active', 'non_buyable', 'suppressed', 'draft', 'out_of_stock')
  ),
  add constraint product_channels_image_count_null_check check (image_count is null or image_count >= 0),
  add constraint product_channels_title_length_null_check check (title_length is null or title_length >= 0),
  add constraint product_channels_attr_pct_null_check check (
    attribute_completion_pct is null or (attribute_completion_pct between 0 and 100)
  ),
  add constraint product_channels_desc_chars_null_check check (description_chars is null or description_chars >= 0),
  add constraint product_channels_rating_null_check check (
    review_rating is null or (review_rating >= 1 and review_rating <= 5)
  ),
  add constraint product_channels_return_rate_null_check check (
    return_rate_pct is null or (return_rate_pct >= 0 and return_rate_pct <= 100)
  );

-- Drop generated columns on inventory_snapshots, make owned metrics nullable, and recreate generated columns null-safely
alter table public.inventory_snapshots
  drop column if exists available_inventory,
  drop column if exists days_cover;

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
      and t.relname = 'inventory_snapshots'
      and c.contype = 'c'
      and (
        pg_get_constraintdef(c.oid) ~* '(stock_on_hand|reserved_stock|inbound_stock|recommended_reorder_qty|lead_time_days|daily_velocity|units_sold_30d|po_fill_rate_pct|chargeback_risk_amount|dispatch_sla_breach_pct|sync_latency_minutes)'
      )
  loop
    execute format('alter table public.inventory_snapshots drop constraint if exists %I', v_conname);
  end loop;
end $$;

alter table public.inventory_snapshots
  alter column stock_on_hand drop not null,
  alter column stock_on_hand drop default,
  alter column reserved_stock drop not null,
  alter column reserved_stock drop default,
  alter column inbound_stock drop not null,
  alter column inbound_stock drop default,
  alter column recommended_reorder_qty drop not null,
  alter column recommended_reorder_qty drop default,
  alter column lead_time_days drop not null,
  alter column lead_time_days drop default,
  alter column daily_velocity drop not null,
  alter column daily_velocity drop default,
  alter column velocity_change_14d_pct drop not null,
  alter column velocity_change_14d_pct drop default,
  alter column units_sold_30d drop not null,
  alter column units_sold_30d drop default,
  alter column po_fill_rate_pct drop not null,
  alter column po_fill_rate_pct drop default,
  alter column asn_compliance_ok drop not null,
  alter column asn_compliance_ok drop default,
  alter column chargeback_risk_amount drop not null,
  alter column chargeback_risk_amount drop default,
  alter column dispatch_sla_breach_pct drop not null,
  alter column dispatch_sla_breach_pct drop default,
  alter column sync_latency_minutes drop not null,
  alter column sync_latency_minutes drop default;

alter table public.inventory_snapshots
  add constraint inventory_snapshots_stock_null_check check (stock_on_hand is null or stock_on_hand >= 0),
  add constraint inventory_snapshots_reserved_null_check check (reserved_stock is null or reserved_stock >= 0),
  add constraint inventory_snapshots_inbound_null_check check (inbound_stock is null or inbound_stock >= 0),
  add constraint inventory_snapshots_reorder_null_check check (recommended_reorder_qty is null or recommended_reorder_qty >= 0),
  add constraint inventory_snapshots_lead_time_null_check check (lead_time_days is null or lead_time_days > 0),
  add constraint inventory_snapshots_velocity_null_check check (daily_velocity is null or daily_velocity >= 0),
  add constraint inventory_snapshots_sold30_null_check check (units_sold_30d is null or units_sold_30d >= 0),
  add constraint inventory_snapshots_pofill_null_check check (po_fill_rate_pct is null or (po_fill_rate_pct between 0 and 100)),
  add constraint inventory_snapshots_chargeback_null_check check (chargeback_risk_amount is null or chargeback_risk_amount >= 0),
  add constraint inventory_snapshots_sla_null_check check (dispatch_sla_breach_pct is null or (dispatch_sla_breach_pct >= 0 and dispatch_sla_breach_pct <= 100)),
  add constraint inventory_snapshots_latency_null_check check (sync_latency_minutes is null or sync_latency_minutes >= 0),
  add column available_inventory integer generated always as (
    case
      when stock_on_hand is null then null
      else greatest(0, stock_on_hand + coalesce(inbound_stock, 0) - coalesce(reserved_stock, 0))
    end
  ) stored,
  add column days_cover numeric(10,1) generated always as (
    case
      when stock_on_hand is null or daily_velocity is null then null
      when daily_velocity > 0 then round((greatest(0, stock_on_hand + coalesce(inbound_stock, 0) - coalesce(reserved_stock, 0)))::numeric / daily_velocity, 1)
      else 999.0
    end
  ) stored;

-- ============================================================================
-- 5. ATOMIC TASK RESOLUTION, FEEDBACK & VALIDATION RPCS
-- ============================================================================
-- Deduplicate any legacy resolution_history rows per (workspace_id, task_id) before adding unique index
delete from public.resolution_history a
using public.resolution_history b
where a.workspace_id = b.workspace_id
  and a.task_id = b.task_id
  and (
    a.resolved_at < b.resolved_at
    or (a.resolved_at = b.resolved_at and a.id < b.id)
  );

create unique index if not exists idx_resolution_history_ws_task_unique
  on public.resolution_history(workspace_id, task_id);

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
        resolved_at = excluded.resolved_at;

  return jsonb_build_object(
    'ok', true,
    'taskId', p_task_code,
    'recoveredRevenue', v_recovered,
    'resolvedAt', v_now
  );
end;
$$;

revoke all on function public.resolve_task_and_record_history(uuid, text, numeric, numeric, text, text, text, text) from public;
grant execute on function public.resolve_task_and_record_history(uuid, text, numeric, numeric, text, text, text, text) to authenticated;

create or replace function public.submit_recommendation_feedback_atomic(
  p_workspace_id uuid,
  p_decision_key text,
  p_outcome text,
  p_rejection_reason text default null,
  p_rejection_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_rec record;
  v_now timestamptz := now();
  v_fb_outcome text;
  v_new_lifecycle text;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  if not public.has_workspace_role(
    p_workspace_id,
    array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager']
  ) then
    raise exception 'Forbidden: insufficient permissions to update recommendation lifecycle';
  end if;

  if p_outcome not in ('accept', 'reject', 'implement', 'restore') then
    raise exception 'Unsupported feedback outcome: %', p_outcome;
  end if;

  select * into v_rec
  from public.recommendations
  where workspace_id = p_workspace_id
    and decision_key = p_decision_key
  for update;

  if not found then
    raise exception 'Recommendation % not found in workspace', p_decision_key;
  end if;

  if p_outcome = 'accept' then
    v_fb_outcome := 'accepted';
    v_new_lifecycle := 'accepted';
    update public.recommendations
      set lifecycle_status = 'accepted',
          accepted_at = coalesce(accepted_at, v_now),
          rejected_at = null,
          updated_at = v_now
      where id = v_rec.id;
    update public.tasks
      set status = 'In Progress',
          updated_at = v_now
      where recommendation_id = v_rec.id
        and workspace_id = p_workspace_id
        and status = 'Open';
    update public.issues
      set status = 'in_progress',
          updated_at = v_now
      where id = v_rec.issue_id
        and workspace_id = p_workspace_id
        and status = 'open';
  elsif p_outcome = 'reject' then
    v_fb_outcome := 'rejected';
    v_new_lifecycle := 'rejected';
    update public.recommendations
      set lifecycle_status = 'rejected',
          rejected_at = v_now,
          updated_at = v_now
      where id = v_rec.id;
    update public.tasks
      set status = 'Cancelled',
          updated_at = v_now
      where recommendation_id = v_rec.id
        and workspace_id = p_workspace_id;
    update public.issues
      set status = 'dismissed',
          updated_at = v_now
      where id = v_rec.issue_id
        and workspace_id = p_workspace_id;
  elsif p_outcome = 'implement' then
    v_fb_outcome := 'implemented';
    v_new_lifecycle := 'implemented';
    update public.recommendations
      set lifecycle_status = 'implemented',
          accepted_at = coalesce(accepted_at, v_now),
          implemented_at = v_now,
          updated_at = v_now
      where id = v_rec.id;
    update public.tasks
      set status = 'Waiting',
          notes = case
            when coalesce(notes, '') = '' then 'Marked implemented in War Room; awaiting next marketplace export verification.'
            else notes
          end,
          updated_at = v_now
      where recommendation_id = v_rec.id
        and workspace_id = p_workspace_id
        and status <> 'Resolved';
    update public.issues
      set status = 'in_progress',
          updated_at = v_now
      where id = v_rec.issue_id
        and workspace_id = p_workspace_id
        and status <> 'resolved';
  else
    v_fb_outcome := 'restored';
    v_new_lifecycle := 'presented';
    update public.recommendations
      set lifecycle_status = 'presented',
          rejected_at = null,
          updated_at = v_now
      where id = v_rec.id;
    update public.tasks
      set status = 'Open',
          updated_at = v_now
      where recommendation_id = v_rec.id
        and workspace_id = p_workspace_id
        and status = 'Cancelled';
    update public.issues
      set status = 'open',
          updated_at = v_now
      where id = v_rec.issue_id
        and workspace_id = p_workspace_id
        and status = 'dismissed';
  end if;

  insert into public.recommendation_feedback (
    workspace_id,
    recommendation_id,
    actor_user_id,
    outcome,
    rejection_reason,
    rejection_note
  )
  values (
    p_workspace_id,
    v_rec.id,
    v_user_id,
    v_fb_outcome,
    case when p_outcome = 'reject' then p_rejection_reason else null end,
    p_rejection_note
  );

  return jsonb_build_object(
    'ok', true,
    'decisionId', p_decision_key,
    'lifecycleStatus', v_new_lifecycle
  );
end;
$$;

revoke all on function public.submit_recommendation_feedback_atomic(uuid, text, text, text, text) from public;
grant execute on function public.submit_recommendation_feedback_atomic(uuid, text, text, text, text) to authenticated;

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
  v_val_status text := case when coalesce(p_issue_resolved_confirmed, true) then 'verified_fixed' else 'partial_fix' end;
  v_val_detail text := coalesce(nullif(trim(p_validation_notes), ''), 'Validated by merchant operational sign-off');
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
      v_now
    )
    on conflict (workspace_id, task_id) do update
      set recommendation_id = excluded.recommendation_id,
          resolved_by = excluded.resolved_by,
          recovered_revenue = excluded.recovered_revenue,
          issue_validation_status = excluded.issue_validation_status,
          issue_validation_detail = excluded.issue_validation_detail,
          notes = case when excluded.notes <> '' then excluded.notes else public.resolution_history.notes end,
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

revoke all on function public.validate_recommendation_atomic(uuid, text, numeric, text, boolean) from public;
grant execute on function public.validate_recommendation_atomic(uuid, text, numeric, text, boolean) to authenticated;

-- ============================================================================
-- 6. OPERATIONS DIRECTOR WORKSPACE-WIDE SQL AGGREGATE RPC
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
    order by priority_score desc, estimated_net_margin_risk_14d desc
    limit 15
  ),
  top_tasks as (
    select task_code, channel, sku, product_title, priority, assigned_role, due_date, status
    from public.tasks
    where workspace_id = p_workspace_id
      and status not in ('Resolved', 'Cancelled')
    order by
      case priority when 'critical' then 1 when 'high' then 2 else 3 end,
      due_date asc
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

revoke all on function public.get_workspace_director_summary(uuid) from public;
grant execute on function public.get_workspace_director_summary(uuid) to authenticated;

-- ============================================================================
-- 7. HIGH-SCALE INDEXES FOR 1,000 - 10,000+ SKU WORKLOADS
-- ============================================================================
create index if not exists idx_product_channels_ws_ch_sku
  on public.product_channels(workspace_id, channel, channel_sku);

create index if not exists idx_inventory_snapshots_ws_curr
  on public.inventory_snapshots(workspace_id, product_channel_id)
  where is_current = true;

create index if not exists idx_tasks_ws_updated
  on public.tasks(workspace_id, updated_at desc);

create index if not exists idx_marketplace_uploads_ws_ch_status
  on public.marketplace_uploads(workspace_id, channel, processing_status, uploaded_at desc);

create index if not exists idx_issues_ws_channel_status
  on public.issues(workspace_id, channel, status);
