import { errorResponse, handleCorsPreflight, jsonResponse } from '../_shared/cors.ts';
import { encryptMarketplaceCredentials } from '../_shared/marketplaceCredentials.ts';
import {
  requireWorkspaceAuth,
  requireWorkspacePoints,
  ResponseError,
} from '../_shared/supabase.ts';

const CHANNEL_LABELS = {
  takealot: 'Takealot Seller API',
  amazon_sp: 'Amazon Seller API',
  amazon_vendor: 'Amazon Vendor API',
  makro: 'Makro Seller API',
  leroy_merlin: 'Leroy Merlin Seller API',
} as const;

type ConfigurableChannel = keyof typeof CHANNEL_LABELS;

function isConfigurableChannel(value: unknown): value is ConfigurableChannel {
  return typeof value === 'string' && Object.hasOwn(CHANNEL_LABELS, value);
}

Deno.serve(async (req: Request) => {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;
  if (req.method !== 'POST') return errorResponse('Method not allowed.', 405);

  try {
    const body = await req.json();
    if (typeof body.workspaceId !== 'string') {
      throw new ResponseError('workspaceId is required.', 400);
    }
    if (!isConfigurableChannel(body.channel)) {
      throw new ResponseError('Choose a supported marketplace API.', 400);
    }
    if (body.action !== 'save' && body.action !== 'disconnect') {
      throw new ResponseError('Choose save or disconnect.', 400);
    }

    const auth = await requireWorkspaceAuth(req, body.workspaceId, [
      'Owner',
      'Admin',
      'Marketplace Manager',
    ]);

    if (body.action === 'disconnect') {
      const { data: connection, error: lookupError } = await auth.adminClient
        .from('marketplace_connections')
        .select('id')
        .eq('workspace_id', auth.workspaceId)
        .eq('channel', body.channel)
        .maybeSingle();
      if (lookupError) throw lookupError;
      if (!connection) return jsonResponse({ disconnected: true });

      const { error: deleteError } = await auth.adminClient
        .from('marketplace_api_credentials')
        .delete()
        .eq('connection_id', connection.id);
      if (deleteError) throw deleteError;

      const { error: updateError } = await auth.adminClient
        .from('marketplace_connections')
        .update({ status: 'disconnected', credentials_configured_at: null })
        .eq('id', connection.id);
      if (updateError) throw updateError;
      return jsonResponse({ disconnected: true });
    }

    await requireWorkspacePoints(auth.adminClient, auth.workspaceId, auth.userId);
    if (typeof body.credentials !== 'string' || !body.credentials.trim()) {
      throw new ResponseError('Enter the API credential issued by the marketplace.', 400);
    }
    if (body.credentials.length > 4096) {
      throw new ResponseError('API credentials must be 4,096 characters or fewer.', 413);
    }
    const accountLabel =
      typeof body.accountLabel === 'string' && body.accountLabel.trim()
        ? body.accountLabel.trim().slice(0, 120)
        : CHANNEL_LABELS[body.channel];
    const credentialsCiphertext = await encryptMarketplaceCredentials(body.credentials);

    const { data: connection, error: connectionError } = await auth.adminClient
      .from('marketplace_connections')
      .upsert(
        {
          workspace_id: auth.workspaceId,
          channel: body.channel,
          account_label: accountLabel,
          status: 'disconnected',
        },
        { onConflict: 'workspace_id,channel' },
      )
      .select('id')
      .single();
    if (connectionError || !connection) {
      throw new Error(`Unable to save marketplace connection: ${connectionError?.message ?? 'unknown error'}`);
    }

    const { error: credentialsError } = await auth.adminClient
      .from('marketplace_api_credentials')
      .upsert(
        {
          connection_id: connection.id,
          credentials_ciphertext: credentialsCiphertext,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'connection_id' },
      );
    if (credentialsError) throw new Error(`Unable to securely save API credentials: ${credentialsError.message}`);

    const configuredAt = new Date().toISOString();
    const { error: configuredAtError } = await auth.adminClient
      .from('marketplace_connections')
      .update({ credentials_configured_at: configuredAt })
      .eq('id', connection.id);
    if (configuredAtError) {
      throw new Error(`Credentials were saved but connection status could not be updated: ${configuredAtError.message}`);
    }

    return jsonResponse({
      configured: true,
      channel: body.channel,
      accountLabel,
      configuredAt,
      syncAvailable: false,
    });
  } catch (error) {
    const status = error instanceof ResponseError ? error.status : 500;
    return errorResponse(
      status === 500
        ? error instanceof Error ? error.message : 'Unable to save marketplace API settings.'
        : error instanceof Error ? error.message : 'Invalid request.',
      status,
    );
  }
});
