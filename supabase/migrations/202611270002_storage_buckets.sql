-- EcomPilot AI - Phase 3: Supabase Storage Buckets & Workspace-Isolated RLS Policies
-- Object path convention across all buckets: <workspace_id>/<channel_or_type>/<timestamp>_<filename>

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('shopify-uploads', 'shopify-uploads', false, 52428800, array['text/csv', 'application/json', 'text/plain', 'application/vnd.ms-excel']),
  ('takealot-uploads', 'takealot-uploads', false, 52428800, array['text/csv', 'application/json', 'text/plain', 'application/vnd.ms-excel']),
  ('amazon-uploads', 'amazon-uploads', false, 52428800, array['text/csv', 'application/json', 'text/plain', 'text/tab-separated-values', 'application/vnd.ms-excel']),
  ('makro-uploads', 'makro-uploads', false, 52428800, array['text/csv', 'application/json', 'text/plain', 'application/vnd.ms-excel']),
  ('leroy-uploads', 'leroy-uploads', false, 52428800, array['text/csv', 'application/json', 'text/plain', 'application/vnd.ms-excel']),
  ('generated-reports', 'generated-reports', false, 20971520, array['application/pdf', 'text/html', 'application/json']),
  ('evidence-files', 'evidence-files', false, 20971520, array['application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'text/csv', 'text/plain'])
on conflict (id) do nothing;

-- Helper to extract workspace_id UUID from first folder segment of storage object name
create or replace function public.storage_workspace_id(object_name text)
returns uuid
language plpgsql
immutable
as $$
declare
  first_part text;
begin
  first_part := split_part(object_name, '/', 1);
  return first_part::uuid;
exception when others then
  return null;
end;
$$;

-- Storage RLS: Workspace members can read objects in their workspace folder
create policy "workspace_storage_read"
on storage.objects for select
to authenticated
using (
  bucket_id in (
    'shopify-uploads', 'takealot-uploads', 'amazon-uploads',
    'makro-uploads', 'leroy-uploads', 'generated-reports', 'evidence-files'
  )
  and public.is_workspace_member(public.storage_workspace_id(name))
);

-- Storage RLS: Operational members can upload to their workspace folder
create policy "workspace_storage_insert"
on storage.objects for insert
to authenticated
with check (
  bucket_id in (
    'shopify-uploads', 'takealot-uploads', 'amazon-uploads',
    'makro-uploads', 'leroy-uploads', 'generated-reports', 'evidence-files'
  )
  and public.has_workspace_role(
    public.storage_workspace_id(name),
    array['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager']
  )
);

-- Storage RLS: Owners & Admins can delete workspace files
create policy "workspace_storage_delete"
on storage.objects for delete
to authenticated
using (
  bucket_id in (
    'shopify-uploads', 'takealot-uploads', 'amazon-uploads',
    'makro-uploads', 'leroy-uploads', 'generated-reports', 'evidence-files'
  )
  and public.has_workspace_role(
    public.storage_workspace_id(name),
    array['Owner', 'Admin']
  )
);
