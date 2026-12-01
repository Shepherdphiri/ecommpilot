import { errorResponse, handleCorsPreflight, jsonResponse } from '../_shared/cors.ts';
import {
  getShopifyCredentials,
  shopifyScopes,
} from '../_shared/shopify.ts';
import {
  requireWorkspaceAuth,
  requireWorkspacePoints,
  ResponseError,
} from '../_shared/supabase.ts';

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

Deno.serve(async (req: Request) => {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;
  if (req.method !== 'POST') return errorResponse('Method not allowed.', 405);

  try {
    const body = await req.json();
    const { workspaceId, shopDomain } = body;
    if (typeof workspaceId !== 'string') throw new ResponseError('workspaceId is required.', 400);
    if (
      typeof shopDomain !== 'string' ||
      !/^(?=.{1,253}$)[a-z0-9][a-z0-9-]*\.myshopify\.com$/i.test(shopDomain.trim())
    ) {
      throw new ResponseError('Enter your Shopify myshopify.com store domain.', 400);
    }

    const shop = shopDomain.trim().toLowerCase();
    const auth = await requireWorkspaceAuth(req, workspaceId, [
      'Owner',
      'Admin',
      'Marketplace Manager',
    ]);
    const { adminClient } = auth;
    await requireWorkspacePoints(adminClient, auth.workspaceId, auth.userId);
    const { clientId, redirectUri } = getShopifyCredentials();

    const stateBytes = crypto.getRandomValues(new Uint8Array(32));
    const state = btoa(String.fromCharCode(...stateBytes))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/g, '');
    const stateHash = toHex(
      new Uint8Array(
        await crypto.subtle.digest('SHA-256', new TextEncoder().encode(state)),
      ),
    );
    const { error: stateError } = await adminClient.from('marketplace_oauth_states').insert({
      state_hash: stateHash,
      workspace_id: auth.workspaceId,
      user_id: auth.userId,
      shop_domain: shop,
      expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
    });

    if (stateError) {
      throw new Error(`Unable to create Shopify authorization state: ${stateError.message}`);
    }

    const authorizationUrl = new URL(`https://${shop}/admin/oauth/authorize`);
    authorizationUrl.searchParams.set('client_id', clientId);
    authorizationUrl.searchParams.set('scope', shopifyScopes().join(','));
    authorizationUrl.searchParams.set('redirect_uri', redirectUri);
    authorizationUrl.searchParams.set('state', state);

    return jsonResponse({ authorizationUrl: authorizationUrl.toString() });
  } catch (error) {
    const status = error instanceof ResponseError ? error.status : 500;
    return errorResponse(
      status === 500
        ? 'Unable to start Shopify authorization.'
        : error instanceof Error
          ? error.message
          : 'Invalid request.',
      status,
    );
  }
});
