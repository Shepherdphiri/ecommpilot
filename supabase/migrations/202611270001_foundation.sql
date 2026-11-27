-- EcomPilot AI - Phase 1: Production PostgreSQL Foundation Schema, Indexes, Constraints & RLS
-- Run in order via `supabase db push` or Supabase SQL Editor.

create extension if not exists "pgcrypto";

-- ============================================================================
-- UPDATED_AT TRIGGER HELPER
-- ============================================================================
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ============================================================================
-- 1. WORKSPACES, PROFILES & MEMBERSHIPS
-- ============================================================================
create table if not exists public.workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(trim(name)) >= 2),
  slug text not null unique,
  default_currency text not null default 'ZAR' check (default_currency in ('ZAR', 'USD', 'EUR', 'GBP')),
  owner_user_id uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger trg_workspaces_updated_at
before update on public.workspaces
for each row execute function public.set_updated_at();

create table if not exists public.users_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null unique,
  full_name text,
  default_workspace_id uuid references public.workspaces(id) on delete set null,
  avatar_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger trg_users_profiles_updated_at
before update on public.users_profiles
for each row execute function public.set_updated_at();

create table if not exists public.workspace_members (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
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
  status text not null default 'active' check (status in ('active', 'invited', 'suspended')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, user_id)
);

create index if not exists idx_workspace_members_user on public.workspace_members(user_id, workspace_id);
create index if not exists idx_workspace_members_ws_role on public.workspace_members(workspace_id, role);

create trigger trg_workspace_members_updated_at
before update on public.workspace_members
for each row execute function public.set_updated_at();

-- ============================================================================
-- RLS HELPER FUNCTIONS (SECURITY DEFINER)
-- ============================================================================
create or replace function public.is_workspace_member(p_workspace_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.workspace_members wm
    where wm.workspace_id = p_workspace_id
      and wm.user_id = auth.uid()
      and wm.status = 'active'
  );
$$;

create or replace function public.has_workspace_role(p_workspace_id uuid, p_roles text[])
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.workspace_members wm
    where wm.workspace_id = p_workspace_id
      and wm.user_id = auth.uid()
      and wm.status = 'active'
      and wm.role = any(p_roles)
  );
$$;

-- ============================================================================
-- 2. MARKETPLACE CONNECTIONS & UPLOADS (DATA CENTERS)
-- ============================================================================
create table if not exists public.marketplace_connections (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  channel text not null check (
    channel in ('shopify', 'takealot', 'amazon_sp', 'amazon_vendor', 'makro', 'leroy_merlin')
  ),
  account_label text not null,
  status text not null default 'disconnected' check (status in ('connected', 'disconnected', 'error')),
  external_store_id text,
  sync_frequency_minutes integer not null default 60 check (sync_frequency_minutes > 0),
  last_synced_at timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, channel)
);

create index if not exists idx_marketplace_connections_ws on public.marketplace_connections(workspace_id, channel);

create trigger trg_marketplace_connections_updated_at
before update on public.marketplace_connections
for each row execute function public.set_updated_at();

create table if not exists public.marketplace_uploads (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  uploaded_by uuid references auth.users(id) on delete set null,
  channel text not null check (
    channel in ('shopify', 'takealot', 'amazon_sp', 'amazon_vendor', 'makro', 'leroy_merlin')
  ),
  slot_id text not null check (
    slot_id in (
      'shopify_products', 'shopify_inventory', 'shopify_orders',
      'takealot_offers', 'takealot_sales', 'takealot_inventory',
      'amazon_listings', 'amazon_orders', 'amazon_fba_inventory', 'amazon_pricing',
      'makro_products', 'makro_inventory', 'makro_orders',
      'leroy_products', 'leroy_inventory', 'leroy_orders',
      'amazon_vendor_edi'
    )
  ),
  file_name text not null,
  storage_bucket text not null check (
    storage_bucket in (
      'shopify-uploads', 'takealot-uploads', 'amazon-uploads', 'makro-uploads', 'leroy-uploads'
    )
  ),
  storage_path text not null,
  file_format text not null check (file_format in ('csv', 'json', 'xlsx')),
  file_size_bytes bigint not null default 0 check (file_size_bytes >= 0),
  records_imported integer not null default 0 check (records_imported >= 0),
  readiness_score integer not null default 0 check (readiness_score between 0 and 100),
  processing_status text not null default 'queued' check (
    processing_status in ('queued', 'processing', 'processed', 'failed')
  ),
  error_message text,
  uploaded_at timestamptz not null default now(),
  processed_at timestamptz
);

create index if not exists idx_marketplace_uploads_ws_slot
  on public.marketplace_uploads(workspace_id, channel, slot_id, uploaded_at desc);

-- ============================================================================
-- 3. PRODUCTS, CHANNEL OFFERS, INVENTORY, SALES & ORDERS
-- ============================================================================
create table if not exists public.products (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  master_sku text not null,
  normalized_match_key text not null,
  title text not null,
  category text not null default 'Home & Appliances',
  collection text not null default 'Core Bestsellers',
  brand text,
  gtin_barcode text,
  base_unit_cost numeric(12,2) not null default 0 check (base_unit_cost >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, master_sku)
);

create index if not exists idx_products_ws_match_key on public.products(workspace_id, normalized_match_key);

create trigger trg_products_updated_at
before update on public.products
for each row execute function public.set_updated_at();

create table if not exists public.product_channels (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete cascade,
  channel text not null check (
    channel in ('shopify', 'takealot', 'amazon_sp', 'amazon_vendor', 'makro', 'leroy_merlin')
  ),
  channel_sku text not null,
  source_origin text not null default 'csv_upload' check (source_origin in ('csv_upload', 'json_upload', 'api_connector')),
  selling_price numeric(12,2) not null check (selling_price > 0),
  unit_cost numeric(12,2) not null default 0 check (unit_cost >= 0),
  marketplace_fee_pct numeric(5,2) not null default 14.5 check (marketplace_fee_pct >= 0 and marketplace_fee_pct <= 100),
  fulfillment_cost numeric(12,2) not null default 0 check (fulfillment_cost >= 0),
  shipping_cost numeric(12,2) not null default 0 check (shipping_cost >= 0),
  vat_rate_pct numeric(5,2) not null default 15.0 check (vat_rate_pct >= 0 and vat_rate_pct <= 50),
  ad_cost_per_unit numeric(12,2) not null default 0 check (ad_cost_per_unit >= 0),
  min_margin_pct numeric(5,2) not null default 10.0 check (min_margin_pct >= 0 and min_margin_pct <= 90),
  msrp numeric(12,2) not null default 0 check (msrp >= 0),
  buy_box_price numeric(12,2),
  buy_box_owned boolean not null default true,
  listing_status text not null default 'active' check (
    listing_status in ('active', 'non_buyable', 'suppressed', 'draft', 'out_of_stock')
  ),
  image_count integer not null default 5 check (image_count >= 0),
  title_length integer not null default 0 check (title_length >= 0),
  has_brand_attribute boolean not null default true,
  has_barcode_gtin boolean not null default true,
  attribute_completion_pct integer not null default 100 check (attribute_completion_pct between 0 and 100),
  category_compliant boolean not null default true,
  description_chars integer not null default 400 check (description_chars >= 0),
  review_rating numeric(3,2) not null default 4.5 check (review_rating >= 1 and review_rating <= 5),
  return_rate_pct numeric(5,2) not null default 2.0 check (return_rate_pct >= 0 and return_rate_pct <= 100),
  last_upload_id uuid references public.marketplace_uploads(id) on delete set null,
  last_synced_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, channel, channel_sku)
);

create index if not exists idx_product_channels_ws_channel on public.product_channels(workspace_id, channel);
create index if not exists idx_product_channels_product on public.product_channels(product_id);

create trigger trg_product_channels_updated_at
before update on public.product_channels
for each row execute function public.set_updated_at();

create table if not exists public.inventory_snapshots (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  product_channel_id uuid not null references public.product_channels(id) on delete cascade,
  upload_id uuid references public.marketplace_uploads(id) on delete set null,
  stock_on_hand integer not null default 0 check (stock_on_hand >= 0),
  reserved_stock integer not null default 0 check (reserved_stock >= 0),
  inbound_stock integer not null default 0 check (inbound_stock >= 0),
  available_inventory integer generated always as (greatest(0, stock_on_hand + inbound_stock - reserved_stock)) stored,
  recommended_reorder_qty integer not null default 0 check (recommended_reorder_qty >= 0),
  lead_time_days integer not null default 14 check (lead_time_days > 0),
  daily_velocity numeric(10,2) not null default 0 check (daily_velocity >= 0),
  velocity_change_14d_pct numeric(7,2) not null default 0,
  units_sold_30d integer not null default 0 check (units_sold_30d >= 0),
  days_cover numeric(10,1) generated always as (
    case
      when daily_velocity > 0 then round((greatest(0, stock_on_hand + inbound_stock - reserved_stock))::numeric / daily_velocity, 1)
      else 999.0
    end
  ) stored,
  po_fill_rate_pct numeric(5,2) not null default 96.0 check (po_fill_rate_pct between 0 and 100),
  asn_compliance_ok boolean not null default true,
  chargeback_risk_amount numeric(12,2) not null default 0 check (chargeback_risk_amount >= 0),
  dispatch_sla_breach_pct numeric(5,2) not null default 1.2 check (dispatch_sla_breach_pct >= 0 and dispatch_sla_breach_pct <= 100),
  sync_latency_minutes integer not null default 10 check (sync_latency_minutes >= 0),
  is_current boolean not null default true,
  snapshot_at timestamptz not null default now()
);

create index if not exists idx_inventory_snapshots_current
  on public.inventory_snapshots(workspace_id, product_channel_id, is_current, snapshot_at desc);

create table if not exists public.sales_history (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  product_channel_id uuid not null references public.product_channels(id) on delete cascade,
  sale_date date not null,
  units_sold integer not null default 0 check (units_sold >= 0),
  gross_revenue numeric(12,2) not null default 0 check (gross_revenue >= 0),
  net_margin numeric(12,2) not null default 0,
  returned_units integer not null default 0 check (returned_units >= 0),
  upload_id uuid references public.marketplace_uploads(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (workspace_id, product_channel_id, sale_date)
);

create index if not exists idx_sales_history_ws_date on public.sales_history(workspace_id, sale_date desc);

create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  channel text not null check (
    channel in ('shopify', 'takealot', 'amazon_sp', 'amazon_vendor', 'makro', 'leroy_merlin')
  ),
  external_order_id text not null,
  order_status text not null default 'fulfilled' check (
    order_status in ('pending', 'processing', 'shipped', 'fulfilled', 'cancelled', 'returned')
  ),
  currency text not null default 'ZAR',
  gross_amount numeric(12,2) not null default 0 check (gross_amount >= 0),
  shipping_amount numeric(12,2) not null default 0 check (shipping_amount >= 0),
  ordered_at timestamptz not null,
  dispatched_at timestamptz,
  sla_breached boolean not null default false,
  upload_id uuid references public.marketplace_uploads(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (workspace_id, channel, external_order_id)
);

create index if not exists idx_orders_ws_ordered on public.orders(workspace_id, channel, ordered_at desc);

create table if not exists public.order_items (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  order_id uuid not null references public.orders(id) on delete cascade,
  product_channel_id uuid references public.product_channels(id) on delete set null,
  channel_sku text not null,
  quantity integer not null check (quantity > 0),
  unit_price numeric(12,2) not null check (unit_price >= 0),
  line_total numeric(12,2) generated always as (quantity * unit_price) stored,
  returned_qty integer not null default 0 check (returned_qty >= 0)
);

create index if not exists idx_order_items_order on public.order_items(order_id);
create index if not exists idx_order_items_ws_sku on public.order_items(workspace_id, channel_sku);

-- ============================================================================
-- 4. ISSUES, RECOMMENDATIONS, TRUST AUDITS, TASKS & FEEDBACK LOOP
-- ============================================================================
create table if not exists public.issues (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  decision_key text not null,
  product_channel_id uuid references public.product_channels(id) on delete cascade,
  channel text not null check (
    channel in ('shopify', 'takealot', 'amazon_sp', 'amazon_vendor', 'makro', 'leroy_merlin')
  ),
  sku text not null,
  product_title text not null,
  category text not null check (
    category in (
      'stockout', 'dead_stock', 'aged_storage', 'buyability', 'buy_box', 'pricing',
      'listing_quality', 'vendor_asn', 'category_compliance', 'returns',
      'review_health', 'sla_breach', 'inter_channel_transfer'
    )
  ),
  severity text not null check (severity in ('critical', 'high', 'medium')),
  title text not null,
  root_cause text not null,
  root_cause_metrics jsonb not null default '[]'::jsonb,
  status text not null default 'open' check (status in ('open', 'in_progress', 'resolved', 'dismissed')),
  detected_at timestamptz not null default now(),
  resolved_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (workspace_id, decision_key)
);

create index if not exists idx_issues_ws_status on public.issues(workspace_id, status, severity);

create trigger trg_issues_updated_at
before update on public.issues
for each row execute function public.set_updated_at();

create table if not exists public.recommendations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  issue_id uuid not null references public.issues(id) on delete cascade,
  decision_key text not null,
  channel text not null check (
    channel in ('shopify', 'takealot', 'amazon_sp', 'amazon_vendor', 'makro', 'leroy_merlin')
  ),
  sku text not null,
  category text not null,
  action_type text not null check (
    action_type in (
      'replenish_stock', 'transfer_stock', 'liquidate_dead_stock', 'restore_buyability',
      'reprice_buybox', 'bundle_or_pause_ads', 'fix_margin', 'enrich_listing',
      'resolve_asn_po', 'complete_attributes', 'audit_returns', 'resolve_sla'
    )
  ),
  recommended_action text not null,
  expected_result text not null,
  owner_role text not null,
  due_date date not null,
  safety_blocked_price_cut boolean not null default false,
  suggested_target_price numeric(12,2),
  suggested_reorder_units integer,
  transfer_qty integer,
  transfer_from_channel text,
  transfer_from_sku text,
  unit_economics jsonb not null default '{}'::jsonb,
  estimated_revenue_at_risk_14d numeric(12,2) not null default 0,
  estimated_net_margin_risk_14d numeric(12,2) not null default 0,
  estimated_recoverable_margin_14d numeric(12,2) not null default 0,
  working_capital_trapped numeric(12,2) not null default 0,
  storage_fee_exposure numeric(12,2) not null default 0,
  return_cost_exposure_14d numeric(12,2) not null default 0,
  confidence_score integer not null check (confidence_score between 0 and 100),
  priority_score integer not null default 0,
  priority_rank integer not null default 0,
  calibration_adjustment_pct integer not null default 0,
  lifecycle_status text not null default 'presented' check (
    lifecycle_status in ('presented', 'accepted', 'rejected', 'implemented', 'verified')
  ),
  presented_at timestamptz not null default now(),
  accepted_at timestamptz,
  rejected_at timestamptz,
  implemented_at timestamptz,
  verified_at timestamptz,
  verified_revenue_recovered numeric(12,2) not null default 0,
  updated_at timestamptz not null default now(),
  unique (workspace_id, decision_key)
);

create index if not exists idx_recommendations_ws_lifecycle
  on public.recommendations(workspace_id, lifecycle_status, priority_score desc);

create trigger trg_recommendations_updated_at
before update on public.recommendations
for each row execute function public.set_updated_at();

create table if not exists public.trust_audits (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  recommendation_id uuid not null unique references public.recommendations(id) on delete cascade,
  data_used text not null,
  rule_triggered text not null,
  calculation text not null,
  confidence_basis text not null,
  if_do_nothing text not null,
  if_act text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger trg_trust_audits_updated_at
before update on public.trust_audits
for each row execute function public.set_updated_at();

create table if not exists public.tasks (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  issue_id uuid not null references public.issues(id) on delete cascade,
  recommendation_id uuid not null references public.recommendations(id) on delete cascade,
  task_code text not null,
  channel text not null,
  sku text not null,
  product_title text not null,
  category text not null,
  priority text not null check (priority in ('critical', 'high', 'medium')),
  assigned_role text not null check (
    assigned_role in (
      'Inventory Manager', 'Content Manager', 'Ecommerce Manager',
      'Marketplace Manager', 'Vendor Operations Manager', 'Operations Director'
    )
  ),
  assigned_user_id uuid references auth.users(id) on delete set null,
  status text not null default 'Open' check (
    status in ('Open', 'In Progress', 'Blocked', 'Waiting', 'Resolved', 'Cancelled')
  ),
  due_date date not null,
  playbook jsonb not null default '{}'::jsonb,
  completed_step_numbers integer[] not null default '{}',
  notes text not null default '',
  evidence_bucket text,
  evidence_path text,
  evidence_file_name text,
  resolution_time_hours numeric(8,2),
  recovered_revenue_actual numeric(12,2),
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, task_code)
);

create index if not exists idx_tasks_ws_status_due on public.tasks(workspace_id, status, due_date);
create index if not exists idx_tasks_ws_role on public.tasks(workspace_id, assigned_role);

create trigger trg_tasks_updated_at
before update on public.tasks
for each row execute function public.set_updated_at();

create table if not exists public.task_comments (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  task_id uuid not null references public.tasks(id) on delete cascade,
  author_user_id uuid references auth.users(id) on delete set null,
  body text not null check (char_length(trim(body)) > 0),
  created_at timestamptz not null default now()
);

create index if not exists idx_task_comments_task on public.task_comments(task_id, created_at asc);

create table if not exists public.recommendation_feedback (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  recommendation_id uuid not null references public.recommendations(id) on delete cascade,
  actor_user_id uuid references auth.users(id) on delete set null,
  outcome text not null check (outcome in ('accepted', 'rejected', 'implemented', 'verified', 'restored')),
  rejection_reason text check (
    rejection_reason is null or rejection_reason in (
      'inaccurate_data', 'margin_too_thin', 'supplier_constraint',
      'channel_policy_conflict', 'already_handled', 'not_priority'
    )
  ),
  rejection_note text,
  verified_revenue_recovered numeric(12,2),
  issue_validation_status text check (
    issue_validation_status is null or issue_validation_status in ('verified_fixed', 'pending_reupload', 'partial_fix')
  ),
  issue_validation_detail text,
  created_at timestamptz not null default now()
);

create index if not exists idx_rec_feedback_ws_rec on public.recommendation_feedback(workspace_id, recommendation_id, created_at desc);

create table if not exists public.resolution_history (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  task_id uuid not null references public.tasks(id) on delete cascade,
  recommendation_id uuid references public.recommendations(id) on delete set null,
  resolved_by uuid references auth.users(id) on delete set null,
  channel text not null,
  category text not null,
  sku text not null,
  product_title text not null,
  issue_type text not null,
  root_cause text not null,
  action_taken text not null,
  assigned_team text not null,
  time_to_resolve_hours numeric(8,2) not null check (time_to_resolve_hours >= 0),
  revenue_at_risk numeric(12,2) not null default 0,
  recovered_revenue numeric(12,2) not null default 0 check (recovered_revenue >= 0),
  issue_validation_status text not null default 'verified_fixed' check (
    issue_validation_status in ('verified_fixed', 'pending_reupload', 'partial_fix')
  ),
  issue_validation_detail text,
  notes text not null default '',
  evidence_file_name text,
  evidence_storage_path text,
  resolved_at timestamptz not null default now()
);

create index if not exists idx_resolution_history_ws_resolved on public.resolution_history(workspace_id, resolved_at desc);

-- ============================================================================
-- 5. REVENUE ANALYSIS, DAILY BRIEFS & GENERATED REPORTS
-- ============================================================================
create table if not exists public.revenue_risk_analysis (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  channel text not null,
  analysis_date date not null default current_date,
  revenue_at_risk_14d numeric(14,2) not null default 0,
  net_margin_risk_14d numeric(14,2) not null default 0,
  working_capital_trapped numeric(14,2) not null default 0,
  storage_fee_exposure numeric(14,2) not null default 0,
  return_cost_exposure_14d numeric(14,2) not null default 0,
  open_critical_issues integer not null default 0,
  open_high_issues integer not null default 0,
  created_at timestamptz not null default now(),
  unique (workspace_id, channel, analysis_date)
);

create table if not exists public.revenue_recovery_analysis (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  analysis_date date not null default current_date,
  recoverable_margin_14d numeric(14,2) not null default 0,
  verified_recovered_month numeric(14,2) not null default 0,
  acceptance_rate_pct numeric(5,2) not null default 0,
  recovery_accuracy_pct numeric(5,2) not null default 0,
  benchmarks jsonb not null default '[]'::jsonb,
  category_performance jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  unique (workspace_id, analysis_date)
);

create table if not exists public.daily_briefs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  brief_date date not null default current_date,
  role_pack text not null default 'all' check (
    role_pack in ('all', 'Inventory Manager', 'Content Manager', 'Marketplace Manager', 'Executive')
  ),
  subject text not null,
  summary_payload jsonb not null default '{}'::jsonb,
  html_body text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists idx_daily_briefs_ws_date on public.daily_briefs(workspace_id, brief_date desc, role_pack);

create table if not exists public.reports (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  report_type text not null check (report_type in ('executive_pdf', 'operations_brief', 'marketplace_audit', 'director_advisory')),
  role_pack text not null default 'all',
  title text not null,
  storage_bucket text not null default 'generated-reports' check (storage_bucket = 'generated-reports'),
  storage_path text not null,
  summary_metrics jsonb not null default '{}'::jsonb,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists idx_reports_ws_created on public.reports(workspace_id, created_at desc);

-- ============================================================================
-- 6. ROW LEVEL SECURITY (RLS) POLICIES - STRICT WORKSPACE ISOLATION
-- ============================================================================
alter table public.workspaces enable row level security;
alter table public.users_profiles enable row level security;
alter table public.workspace_members enable row level security;
alter table public.marketplace_connections enable row level security;
alter table public.marketplace_uploads enable row level security;
alter table public.products enable row level security;
alter table public.product_channels enable row level security;
alter table public.inventory_snapshots enable row level security;
alter table public.sales_history enable row level security;
alter table public.orders enable row level security;
alter table public.order_items enable row level security;
alter table public.issues enable row level security;
alter table public.recommendations enable row level security;
alter table public.trust_audits enable row level security;
alter table public.tasks enable row level security;
alter table public.task_comments enable row level security;
alter table public.recommendation_feedback enable row level security;
alter table public.resolution_history enable row level security;
alter table public.revenue_risk_analysis enable row level security;
alter table public.revenue_recovery_analysis enable row level security;
alter table public.daily_briefs enable row level security;
alter table public.reports enable row level security;

-- Users Profiles: users read/update only their own profile
create policy "users_profiles_select_own" on public.users_profiles
  for select using (id = auth.uid());
create policy "users_profiles_update_own" on public.users_profiles
  for update using (id = auth.uid()) with check (id = auth.uid());

-- Workspaces: members can select; Owner/Admin can update
create policy "workspaces_select_member" on public.workspaces
  for select using (public.is_workspace_member(id) or owner_user_id = auth.uid());
create policy "workspaces_insert_auth" on public.workspaces
  for insert with check (owner_user_id = auth.uid());
create policy "workspaces_update_admin" on public.workspaces
  for update using (public.has_workspace_role(id, array['Owner', 'Admin']));

-- Workspace Members: members view roster; Owner/Admin manage members
create policy "workspace_members_select" on public.workspace_members
  for select using (public.is_workspace_member(workspace_id) or user_id = auth.uid());
create policy "workspace_members_manage_admin" on public.workspace_members
  for all using (public.has_workspace_role(workspace_id, array['Owner', 'Admin']))
  with check (public.has_workspace_role(workspace_id, array['Owner', 'Admin']));

-- Marketplace Connections: members view; Owner/Admin/Marketplace Manager manage
create policy "marketplace_connections_select" on public.marketplace_connections
  for select using (public.is_workspace_member(workspace_id));
create policy "marketplace_connections_write" on public.marketplace_connections
  for all using (public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Marketplace Manager']))
  with check (public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Marketplace Manager']));

-- Marketplace Uploads: members view; non-Executive operational roles upload
create policy "marketplace_uploads_select" on public.marketplace_uploads
  for select using (public.is_workspace_member(workspace_id));
create policy "marketplace_uploads_insert" on public.marketplace_uploads
  for insert with check (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  );
create policy "marketplace_uploads_update" on public.marketplace_uploads
  for update using (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  );

-- Catalog & Orders tables: scoped to workspace members
create policy "products_ws_isolation" on public.products
  for all using (public.is_workspace_member(workspace_id))
  with check (public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager']));

create policy "product_channels_ws_isolation" on public.product_channels
  for all using (public.is_workspace_member(workspace_id))
  with check (public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager']));

create policy "inventory_snapshots_ws_isolation" on public.inventory_snapshots
  for all using (public.is_workspace_member(workspace_id))
  with check (public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Marketplace Manager']));

create policy "sales_history_ws_isolation" on public.sales_history
  for all using (public.is_workspace_member(workspace_id))
  with check (public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Marketplace Manager']));

create policy "orders_ws_isolation" on public.orders
  for all using (public.is_workspace_member(workspace_id))
  with check (public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Marketplace Manager']));

create policy "order_items_ws_isolation" on public.order_items
  for all using (public.is_workspace_member(workspace_id))
  with check (public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Marketplace Manager']));

-- Issues, Recommendations, Trust Audits, Tasks, Feedback, Resolution History
create policy "issues_ws_select" on public.issues
  for select using (public.is_workspace_member(workspace_id));
create policy "issues_ws_write" on public.issues
  for all using (public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager']))
  with check (public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager']));

create policy "recommendations_ws_select" on public.recommendations
  for select using (public.is_workspace_member(workspace_id));
create policy "recommendations_ws_write" on public.recommendations
  for all using (public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager']))
  with check (public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager']));

create policy "trust_audits_ws_select" on public.trust_audits
  for select using (public.is_workspace_member(workspace_id));
create policy "trust_audits_ws_write" on public.trust_audits
  for all using (public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager']))
  with check (public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager']));

create policy "tasks_ws_select" on public.tasks
  for select using (public.is_workspace_member(workspace_id));
create policy "tasks_ws_write" on public.tasks
  for all using (public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager']))
  with check (public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager']));

create policy "task_comments_ws_isolation" on public.task_comments
  for all using (public.is_workspace_member(workspace_id))
  with check (public.is_workspace_member(workspace_id));

create policy "recommendation_feedback_ws_select" on public.recommendation_feedback
  for select using (public.is_workspace_member(workspace_id));
create policy "recommendation_feedback_ws_insert" on public.recommendation_feedback
  for insert with check (
    public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'])
  );

create policy "resolution_history_ws_select" on public.resolution_history
  for select using (public.is_workspace_member(workspace_id));
create policy "resolution_history_ws_write" on public.resolution_history
  for all using (public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager']))
  with check (public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager']));

-- Revenue Analysis, Daily Briefs & Reports: all members can view; operators & admins generate
create policy "revenue_risk_ws_isolation" on public.revenue_risk_analysis
  for all using (public.is_workspace_member(workspace_id))
  with check (public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager']));

create policy "revenue_recovery_ws_isolation" on public.revenue_recovery_analysis
  for all using (public.is_workspace_member(workspace_id))
  with check (public.has_workspace_role(workspace_id, array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager']));

create policy "daily_briefs_ws_select" on public.daily_briefs
  for select using (public.is_workspace_member(workspace_id));
create policy "daily_briefs_ws_insert" on public.daily_briefs
  for insert with check (public.is_workspace_member(workspace_id));

create policy "reports_ws_select" on public.reports
  for select using (public.is_workspace_member(workspace_id));
create policy "reports_ws_insert" on public.reports
  for insert with check (public.is_workspace_member(workspace_id));
