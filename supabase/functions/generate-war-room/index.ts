import { corsHeaders, handleCorsPreflight } from '../_shared/cors.ts';
import { requireWorkspaceAuth, ResponseError } from '../_shared/supabase.ts';
import { rebuildWorkspaceWarRoom } from '../_shared/uploadProcessor.ts';
import { buildWarRoomSnapshotFromDb } from '../_shared/warRoomBuilder.ts';

Deno.serve(async (req: Request) => {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;

  try {
    const body = await req.json();
    const workspaceId = String(body.workspaceId ?? '');
    const rebuild = Boolean(body.rebuild ?? false);
    const clearSlotId = body.clearSlotId ? String(body.clearSlotId) : undefined;
    const clearChannel = body.clearChannel ? String(body.clearChannel) : undefined;

    const auth = await requireWorkspaceAuth(req, workspaceId);

    if (clearSlotId || clearChannel) {
      if (!['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'].includes(auth.role)) {
        throw new ResponseError('Forbidden: insufficient role to clear marketplace uploads.', 403);
      }

      if (clearSlotId) {
        await auth.adminClient
          .from('marketplace_uploads')
          .delete()
          .eq('workspace_id', workspaceId)
          .eq('slot_id', clearSlotId);
      } else if (clearChannel) {
        await auth.adminClient
          .from('marketplace_uploads')
          .delete()
          .eq('workspace_id', workspaceId)
          .eq('channel', clearChannel);

        await auth.adminClient
          .from('product_channels')
          .delete()
          .eq('workspace_id', workspaceId)
          .eq('channel', clearChannel);
      }

      await rebuildWorkspaceWarRoom(auth.adminClient, workspaceId);
    } else if (rebuild) {
      await rebuildWorkspaceWarRoom(auth.adminClient, workspaceId);
    }

    const snapshot = await buildWarRoomSnapshotFromDb(auth.adminClient, workspaceId);

    return new Response(JSON.stringify({ ok: true, snapshot }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (err) {
    const status = err instanceof ResponseError ? err.status : 500;
    return new Response(
      JSON.stringify({ error: err instanceof Error ? err.message : 'Failed to generate War Room snapshot.' }),
      { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  }
});
