import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import { corsHeaders, handleCorsPreflight } from '../_shared/cors.ts';

class ResponseError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

Deno.serve(async (req: Request) => {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;

  try {
    if (req.method !== 'POST') {
      throw new ResponseError('Method not allowed.', 405);
    }

    const authorization = req.headers.get('Authorization') ?? '';
    const accessToken = authorization.replace(/^Bearer\s+/i, '').trim();
    if (!accessToken) {
      throw new ResponseError('Sign in as the platform owner to manage AI settings.', 401);
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!supabaseUrl || !serviceRoleKey) {
      throw new Error('Supabase server credentials are not configured.');
    }

    const adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: userData, error: userError } = await adminClient.auth.getUser(accessToken);
    if (userError || !userData.user) {
      throw new ResponseError('Your session is invalid or expired. Please sign in again.', 401);
    }

    const { data: profile, error: profileError } = await adminClient
      .from('users_profiles')
      .select('platform_role')
      .eq('id', userData.user.id)
      .maybeSingle();
    if (profileError) {
      console.error('Platform AI settings role lookup failed', profileError.message);
      throw new Error('Unable to verify platform permissions.');
    }
    if (profile?.platform_role !== 'platform_owner') {
      throw new ResponseError('Only the platform owner can manage Operations Director AI settings.', 403);
    }

    const body = await req.json();
    const action = body?.action;

    if (action === 'status') {
      const { data: apiKey, error } = await adminClient.rpc(
        'get_operations_director_gemini_api_key',
      );
      if (error) {
        console.error('Platform AI settings status lookup failed', error.message);
        throw new Error('Unable to read Operations Director AI settings.');
      }
      return new Response(JSON.stringify({ ok: true, configured: typeof apiKey === 'string' && apiKey.length > 0 }), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    if (action === 'save') {
      const apiKey = typeof body?.apiKey === 'string' ? body.apiKey.trim() : '';
      if (apiKey.length < 20 || apiKey.length > 512) {
        throw new ResponseError('Enter a valid Gemini API key (20–512 characters).', 400);
      }

      const { error } = await adminClient.rpc('set_operations_director_gemini_api_key', {
        p_api_key: apiKey,
      });
      if (error) {
        console.error('Platform AI settings save failed', error.message);
        throw new Error('Unable to save the Gemini API key securely.');
      }
      return new Response(JSON.stringify({ ok: true, configured: true }), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    throw new ResponseError('Unsupported AI settings action.', 400);
  } catch (error) {
    const status = error instanceof ResponseError ? error.status : 500;
    if (!(error instanceof ResponseError)) {
      console.error('Platform AI settings request failed', error);
    }
    return new Response(JSON.stringify({
      error: error instanceof Error ? error.message : 'Unable to manage platform AI settings.',
    }), {
      status,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
