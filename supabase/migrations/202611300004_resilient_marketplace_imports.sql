-- Preserve row-level ingestion diagnostics without blocking usable marketplace data.
alter table public.marketplace_uploads
  add column if not exists processed_rows integer not null default 0
    check (processed_rows >= 0),
  add column if not exists skipped_rows integer not null default 0
    check (skipped_rows >= 0),
  add column if not exists warning_rows integer not null default 0
    check (warning_rows >= 0),
  add column if not exists issues jsonb not null default '[]'::jsonb;
