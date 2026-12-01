import { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import {
  decryptMarketplaceCredentials,
  encryptMarketplaceCredentials,
} from './marketplaceCredentials.ts';

const SHOPIFY_API_VERSION = '2026-10';
const SHOPIFY_SCOPES = ['read_products', 'read_inventory'];

export function getShopifyCredentials() {
  const clientId = Deno.env.get('SHOPIFY_CLIENT_ID');
  const clientSecret = Deno.env.get('SHOPIFY_CLIENT_SECRET');
  const encryptionKey = Deno.env.get('MARKETPLACE_CREDENTIALS_ENCRYPTION_KEY');
  const redirectUri = Deno.env.get('SHOPIFY_REDIRECT_URI');
  const appBaseUrl = Deno.env.get('APP_BASE_URL');

  if (!clientId || !clientSecret || !encryptionKey || !redirectUri || !appBaseUrl) {
    throw new Error(
      'Shopify integration is not configured. Set SHOPIFY_CLIENT_ID, SHOPIFY_CLIENT_SECRET, MARKETPLACE_CREDENTIALS_ENCRYPTION_KEY, SHOPIFY_REDIRECT_URI, and APP_BASE_URL.',
    );
  }

  return { clientId, clientSecret, redirectUri, appBaseUrl };
}

export async function encryptShopifyToken(token: string): Promise<string> {
  return encryptMarketplaceCredentials(token);
}

export async function decryptShopifyToken(ciphertext: string): Promise<string> {
  return decryptMarketplaceCredentials(ciphertext);
}

export async function getShopifyAccessToken(
  adminClient: SupabaseClient,
  connectionId: string,
  shopDomain: string,
): Promise<string> {
  const { data: stored, error } = await adminClient
    .from('marketplace_connection_secrets')
    .select(
      'access_token_ciphertext, refresh_token_ciphertext, access_token_expires_at, refresh_token_expires_at, granted_scopes',
    )
    .eq('connection_id', connectionId)
    .single();

  if (error || !stored) throw new Error('Shopify credentials are unavailable. Reconnect the store.');

  if (new Date(stored.access_token_expires_at).getTime() > Date.now() + 60_000) {
    return decryptShopifyToken(stored.access_token_ciphertext);
  }

  if (new Date(stored.refresh_token_expires_at).getTime() <= Date.now()) {
    throw new Error('Shopify refresh token expired. Reconnect the store.');
  }

  const { clientId, clientSecret } = getShopifyCredentials();
  const refreshToken = await decryptShopifyToken(stored.refresh_token_ciphertext);
  const response = await fetch(`https://${shopDomain}/admin/oauth/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    }),
  });

  if (!response.ok) {
    throw new Error(`Shopify token refresh failed with HTTP ${response.status}. Reconnect the store.`);
  }

  const tokenData = await response.json();
  if (
    typeof tokenData.access_token !== 'string' ||
    typeof tokenData.refresh_token !== 'string' ||
    typeof tokenData.expires_in !== 'number' ||
    typeof tokenData.refresh_token_expires_in !== 'number'
  ) {
    throw new Error('Shopify returned an invalid token refresh response.');
  }

  const nextScopes =
    typeof tokenData.scope === 'string'
      ? tokenData.scope.split(',').map((scope: string) => scope.trim()).filter(Boolean)
      : stored.granted_scopes;
  const { error: updateError } = await adminClient
    .from('marketplace_connection_secrets')
    .update({
      access_token_ciphertext: await encryptShopifyToken(tokenData.access_token),
      refresh_token_ciphertext: await encryptShopifyToken(tokenData.refresh_token),
      access_token_expires_at: new Date(Date.now() + tokenData.expires_in * 1000).toISOString(),
      refresh_token_expires_at: new Date(
        Date.now() + tokenData.refresh_token_expires_in * 1000,
      ).toISOString(),
      granted_scopes: nextScopes,
      updated_at: new Date().toISOString(),
    })
    .eq('connection_id', connectionId);

  if (updateError) throw new Error(`Unable to save refreshed Shopify credentials: ${updateError.message}`);
  return tokenData.access_token;
}

export function shopifyScopes(): string[] {
  return [...SHOPIFY_SCOPES];
}

export function shopifyApiVersion(): string {
  return SHOPIFY_API_VERSION;
}
