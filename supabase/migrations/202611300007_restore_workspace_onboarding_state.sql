-- Restore the onboarding state column defined in 202611300001 but absent in production.
alter table public.workspaces
  add column if not exists onboarding_state jsonb not null default '{}'::jsonb;
