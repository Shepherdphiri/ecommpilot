-- Restore lifecycle columns recorded as applied in 202611300002 but absent in production.
alter table public.resolution_history
  add column if not exists status text not null default 'verified'
    check (status in ('verified', 'superseded')),
  add column if not exists superseded_at timestamptz,
  add column if not exists superseded_reason text;
create index if not exists idx_resolution_history_ws_status_resolved
  on public.resolution_history(workspace_id, status, resolved_at desc);
