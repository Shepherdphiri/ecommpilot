create or replace function public.get_operations_director_gemini_api_key()
returns text
language sql
stable
security definer
set search_path = public, vault
as $$
  select nullif(secret.decrypted_secret, '')
  from vault.decrypted_secrets as secret
  where secret.name = 'ecommpilot_operations_director_gemini_api_key'
  limit 1;
$$;

revoke all on function public.get_operations_director_gemini_api_key() from public, anon, authenticated;
grant execute on function public.get_operations_director_gemini_api_key() to service_role;

create or replace function public.set_operations_director_gemini_api_key(p_api_key text)
returns void
language plpgsql
security definer
set search_path = public, vault
as $$
declare
  v_secret_id uuid;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Forbidden: Operations Director API settings must be updated by a trusted server function.';
  end if;

  if p_api_key is null or length(trim(p_api_key)) < 20 or length(p_api_key) > 512 then
    raise exception 'Invalid Gemini API key.';
  end if;

  select secret.id into v_secret_id
  from vault.secrets as secret
  where secret.name = 'ecommpilot_operations_director_gemini_api_key'
  limit 1;

  if found then
    perform vault.update_secret(
      v_secret_id,
      trim(p_api_key),
      'ecommpilot_operations_director_gemini_api_key',
      'Operations Director Gemini API key',
      null
    );
  else
    perform vault.create_secret(
      trim(p_api_key),
      'ecommpilot_operations_director_gemini_api_key',
      'Operations Director Gemini API key',
      null
    );
  end if;
end;
$$;

revoke all on function public.set_operations_director_gemini_api_key(text) from public, anon, authenticated;
grant execute on function public.set_operations_director_gemini_api_key(text) to service_role;
