import { errorResponse, handleCorsPreflight, jsonResponse } from '../_shared/cors.ts';
import { requireWorkspaceAuth, ResponseError } from '../_shared/supabase.ts';

Deno.serve(async (req: Request) => {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;
  if (req.method !== 'POST') return errorResponse('Method not allowed.', 405);

  try {
    const body = await req.json();
    if (typeof body.workspaceId !== 'string') {
      throw new ResponseError('workspaceId is required.', 400);
    }
    const { workspaceId, adminClient } = await requireWorkspaceAuth(req, body.workspaceId, [
      'Owner',
      'Admin',
      'Marketplace Manager',
    ]);

    const { data: connection, error: connectionError } = await adminClient
      .from('marketplace_connections')
      .select('id')
      .eq('workspace_id', workspaceId)
      .eq('channel', 'shopify')
      .maybeSingle();
    if (connectionError) throw new Error(`Unable to load Shopify connection: ${connectionError.message}`);
    if (!connection) throw new ResponseError('No Shopify connection exists for this workspace.', 404);

    const { error: updateError } = await adminClient
      .from('marketplace_connections')
      .update({ status: 'disconnected' })
      .eq('id', connection.id);
    if (updateError) throw new Error(`Unable to disconnect Shopify: ${updateError.message}`);

    const { error: secretError } = await adminClient
      .from('marketplace_connection_secrets')
      .delete()
      .eq('connection_id', connection.id);
    if (secretError) throw new Error(`Unable to remove Shopify credentials: ${secretError.message}`);

    return jsonResponse({ disconnected: true });
  } catch (error) {
    const status = error instanceof ResponseError ? error.status : 500;
    return errorResponse(
      status === 500
        ? 'Unable to disconnect Shopify. Check the workspace connection and try again.'
        : error instanceof Error
          ? error.message
          : 'Invalid request.',
      status,
    );
  }
});
