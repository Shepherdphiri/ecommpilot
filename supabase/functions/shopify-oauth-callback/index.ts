import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import {
  encryptShopifyToken,
  getShopifyCredentials,
  shopifyScopes,
} from '../_shared/shopify.ts';

function isValidShopDomain(shop: string): boolean {
  return /^(?=.{1,253}$)[a-z0-9][a-z0-9-]*\.myshopify\.com$/i.test(shop);
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function verifyCallbackHmac(url: URL, secret: string): Promise<boolean> {
  const entries = Array.from(url.searchParams.entries());
  const keys = entries.map(([key]) => key);
  if (new Set(keys).size !== keys.length) return false;
  const providedHmac = url.searchParams.get('hmac');
  if (!providedHmac || !/^[a-f0-9]{64}$/i.test(providedHmac)) return false;

  const message = entries
    .filter(([key]) => key !== 'hmac')
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join('&');
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = new Uint8Array(
    await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message)),
  );
  const expectedHmac = toHex(signature);
  let mismatch = providedHmac.length ^ expectedHmac.length;
  for (let index = 0; index < Math.min(providedHmac.length, expectedHmac.length); index++) {
    mismatch |= providedHmac.charCodeAt(index) ^ expectedHmac.charCodeAt(index);
  }
  return mismatch === 0;
}

function redirectToApp(appBaseUrl: string, result: 'connected' | 'error' | 'denied'): Response {
  const destination = new URL(appBaseUrl);
  destination.searchParams.set('view', 'integrations');
  destination.searchParams.set('shopify', result);
  return Response.redirect(destination.toString(), 302);
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'GET') return new Response('Method not allowed.', { status: 405 });

  let appBaseUrl: string | undefined;
  try {
    const credentials = getShopifyCredentials();
    appBaseUrl = credentials.appBaseUrl;
    const url = new URL(req.url);
    const shop = (url.searchParams.get('shop') ?? '').toLowerCase();
    const state = url.searchParams.get('state') ?? '';
    const timestamp = Number(url.searchParams.get('timestamp'));

    if (
      !isValidShopDomain(shop) ||
      !state ||
      !Number.isFinite(timestamp) ||
      Math.abs(Date.now() / 1000 - timestamp) > 300 ||
      !(await verifyCallbackHmac(url, credentials.clientSecret))
    ) {
      return redirectToApp(credentials.appBaseUrl, 'error');
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!supabaseUrl || !serviceKey) throw new Error('Supabase service credentials are missing.');
    const adminClient = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false },
    });

    const stateHash = toHex(
      new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(state))),
    );
    const { data: oauthState, error: stateError } = await adminClient
      .from('marketplace_oauth_states')
      .delete()
      .eq('state_hash', stateHash)
      .gt('expires_at', new Date().toISOString())
      .select('workspace_id, user_id, shop_domain')
      .maybeSingle();
    if (stateError || !oauthState || oauthState.shop_domain !== shop.toLowerCase()) {
      return redirectToApp(credentials.appBaseUrl, 'error');
    }

    const { data: membership, error: membershipError } = await adminClient
      .from('workspace_members')
      .select('role, status')
      .eq('workspace_id', oauthState.workspace_id)
      .eq('user_id', oauthState.user_id)
      .maybeSingle();
    if (
      membershipError ||
      !membership ||
      membership.status !== 'active' ||
      !['Owner', 'Admin', 'Marketplace Manager'].includes(membership.role)
    ) {
      return redirectToApp(credentials.appBaseUrl, 'error');
    }

    if (url.searchParams.has('error')) {
      return redirectToApp(credentials.appBaseUrl, 'denied');
    }

    const code = url.searchParams.get('code');
    if (!code) return redirectToApp(credentials.appBaseUrl, 'error');

    const tokenResponse = await fetch(`https://${shop}/admin/oauth/access_token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: credentials.clientId,
        client_secret: credentials.clientSecret,
        code,
        expiring: '1',
      }),
    });
    if (!tokenResponse.ok) {
      throw new Error(`Shopify authorization code exchange failed with HTTP ${tokenResponse.status}.`);
    }

    const tokenData = await tokenResponse.json();
    if (
      typeof tokenData.access_token !== 'string' ||
      typeof tokenData.refresh_token !== 'string' ||
      typeof tokenData.expires_in !== 'number' ||
      typeof tokenData.refresh_token_expires_in !== 'number' ||
      typeof tokenData.scope !== 'string'
    ) {
      throw new Error('Shopify returned an invalid authorization token response.');
    }
    const grantedScopes = tokenData.scope.split(',').map((scope: string) => scope.trim());
    if (shopifyScopes().some((scope) => !grantedScopes.includes(scope))) {
      throw new Error('Shopify did not grant the required product and inventory permissions.');
    }

    const { data: connection, error: connectionError } = await adminClient
      .from('marketplace_connections')
      .upsert(
        {
          workspace_id: oauthState.workspace_id,
          channel: 'shopify',
          account_label: shop,
          status: 'connected',
          external_store_id: shop,
          last_synced_at: null,
        },
        { onConflict: 'workspace_id,channel' },
      )
      .select('id')
      .single();
    if (connectionError || !connection) {
      throw new Error(`Unable to save Shopify connection: ${connectionError?.message ?? 'unknown error'}`);
    }

    const { error: secretError } = await adminClient
      .from('marketplace_connection_secrets')
      .upsert({
        connection_id: connection.id,
        access_token_ciphertext: await encryptShopifyToken(tokenData.access_token),
        refresh_token_ciphertext: await encryptShopifyToken(tokenData.refresh_token),
        access_token_expires_at: new Date(Date.now() + tokenData.expires_in * 1000).toISOString(),
        refresh_token_expires_at: new Date(
          Date.now() + tokenData.refresh_token_expires_in * 1000,
        ).toISOString(),
        granted_scopes: grantedScopes,
        updated_at: new Date().toISOString(),
      });
    if (secretError) {
      await adminClient
        .from('marketplace_connections')
        .update({ status: 'error' })
        .eq('id', connection.id);
      throw new Error(`Unable to save Shopify credentials: ${secretError.message}`);
    }

    return redirectToApp(credentials.appBaseUrl, 'connected');
  } catch (error) {
    console.error('Shopify OAuth callback failed:', error);
    if (appBaseUrl) return redirectToApp(appBaseUrl, 'error');
    return new Response('Shopify connection failed. Check the Edge Function configuration and logs.', {
      status: 500,
    });
  }
});
