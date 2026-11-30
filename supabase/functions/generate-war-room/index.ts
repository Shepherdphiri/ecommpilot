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
        const { data: slotUploads, error: lookupErr } = await auth.adminClient
          .from('marketplace_uploads')
          .select('channel')
          .eq('workspace_id', workspaceId)
          .eq('slot_id', clearSlotId)
          .limit(1);
        if (lookupErr) throw lookupErr;

        const targetChannel = slotUploads?.[0]?.channel ? String(slotUploads[0].channel) : undefined;

        const { error: delSlotErr } = await auth.adminClient
          .from('marketplace_uploads')
          .delete()
          .eq('workspace_id', workspaceId)
          .eq('slot_id', clearSlotId);
        if (delSlotErr) throw delSlotErr;

        if (targetChannel) {
          const { count: remainingCount, error: remErr } = await auth.adminClient
            .from('marketplace_uploads')
            .select('id', { count: 'exact', head: true })
            .eq('workspace_id', workspaceId)
            .eq('channel', targetChannel)
            .eq('processing_status', 'processed');
          if (remErr) throw remErr;

          if ((remainingCount ?? 0) === 0) {
            const { error: delPcErr } = await auth.adminClient
              .from('product_channels')
              .delete()
              .eq('workspace_id', workspaceId)
              .eq('channel', targetChannel);
            if (delPcErr) throw delPcErr;
          }
        }
      } else if (clearChannel) {
        const { error: delUploadsErr } = await auth.adminClient
          .from('marketplace_uploads')
          .delete()
          .eq('workspace_id', workspaceId)
          .eq('channel', clearChannel);
        if (delUploadsErr) throw delUploadsErr;

        const { error: delChannelsErr } = await auth.adminClient
          .from('product_channels')
          .delete()
          .eq('workspace_id', workspaceId)
          .eq('channel', clearChannel);
        if (delChannelsErr) throw delChannelsErr;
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
