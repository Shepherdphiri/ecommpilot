import { corsHeaders, handleCorsPreflight } from '../_shared/cors.ts';
import { requireWorkspaceAuth, ResponseError } from '../_shared/supabase.ts';
import { CHANNEL_STORAGE_BUCKET, MarketplaceChannel, processMarketplaceUpload } from '../_shared/uploadProcessor.ts';
import { buildWarRoomSnapshotFromDb } from '../_shared/warRoomBuilder.ts';

const ALLOWED_SLOTS = [
  'amazon_listings',
  'amazon_orders',
  'amazon_fba_inventory',
  'amazon_pricing',
  'amazon_vendor_edi',
] as const;

Deno.serve(async (req: Request) => {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;

  try {
    const body = await req.json();
    const workspaceId = String(body.workspaceId ?? '');
    const slotId = String(body.slotId ?? '');
    const storagePath = String(body.storagePath ?? '');
    const fileFormat = (body.fileFormat === 'json' ? 'json' : 'csv') as 'csv' | 'json';
    const fileName = String(body.fileName ?? `${slotId}.${fileFormat}`);
    const fileSizeBytes = Number(body.fileSizeBytes ?? 0);

    if (!ALLOWED_SLOTS.includes(slotId as (typeof ALLOWED_SLOTS)[number])) {
      throw new ResponseError(`Invalid Amazon slotId "${slotId}". Allowed: ${ALLOWED_SLOTS.join(', ')}`, 400);
    }
    if (!storagePath) {
      throw new ResponseError('storagePath is required.', 400);
    }

    const channel: MarketplaceChannel = slotId === 'amazon_vendor_edi' ? 'amazon_vendor' : 'amazon_sp';
    const auth = await requireWorkspaceAuth(req, workspaceId, [
      'Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager',
    ]);

    const storageBucket = CHANNEL_STORAGE_BUCKET[channel];
    let uploadId = body.uploadId ? String(body.uploadId) : '';

    if (!uploadId) {
      const { data: ins, error: insErr } = await auth.adminClient
        .from('marketplace_uploads')
        .insert({
          workspace_id: workspaceId,
          uploaded_by: auth.userId,
          channel,
          slot_id: slotId,
          file_name: fileName,
          storage_bucket: storageBucket,
          storage_path: storagePath,
          file_format: fileFormat,
          file_size_bytes: fileSizeBytes,
          processing_status: 'queued',
        })
        .select('id')
        .single();
      if (insErr || !ins) throw insErr ?? new Error('Failed to log Amazon upload.');
      uploadId = ins.id;
    }

    const result = await processMarketplaceUpload({
      adminClient: auth.adminClient,
      workspaceId,
      userId: auth.userId,
      channel,
      slotId,
      uploadId,
      storageBucket,
      storagePath,
      fileFormat,
    });

    const snapshot = await buildWarRoomSnapshotFromDb(auth.adminClient, workspaceId);

    return new Response(JSON.stringify({ ok: true, result, snapshot }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (err) {
    const status = err instanceof ResponseError ? err.status : 500;
    return new Response(
      JSON.stringify({ error: err instanceof Error ? err.message : 'Amazon upload processing failed.' }),
      { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  }
});
