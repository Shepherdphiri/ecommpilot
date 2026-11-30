import { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import { corsHeaders, handleCorsPreflight } from '../_shared/cors.ts';
import { chunkArray, fetchAllPaged, requireWorkspaceAuth, ResponseError } from '../_shared/supabase.ts';
import { getSlotOwnershipKind, MarketplaceChannel, rebuildWorkspaceWarRoom } from '../_shared/uploadProcessor.ts';
import { buildWarRoomSnapshotFromDb } from '../_shared/warRoomBuilder.ts';

function inferChannelFromSlot(slotId: string): MarketplaceChannel | undefined {
  if (slotId.startsWith('shopify_')) return 'shopify';
  if (slotId.startsWith('takealot_')) return 'takealot';
  if (slotId === 'amazon_vendor_edi') return 'amazon_vendor';
  if (slotId.startsWith('amazon_')) return 'amazon_sp';
  if (slotId.startsWith('makro_')) return 'makro';
  if (slotId.startsWith('leroy_')) return 'leroy_merlin';
  return undefined;
}

async function removeUploadBlobs(
  adminClient: SupabaseClient,
  rows: Array<{ storage_bucket?: string | null; storage_path?: string | null }>,
) {
  const byBucket = new Map<string, string[]>();
  for (const r of rows) {
    if (!r.storage_bucket || !r.storage_path) continue;
    const list = byBucket.get(r.storage_bucket) ?? [];
    list.push(r.storage_path);
    byBucket.set(r.storage_bucket, list);
  }
  for (const [bucket, paths] of byBucket.entries()) {
    for (const chunk of chunkArray(paths, 100)) {
      try {
        await adminClient.storage.from(bucket).remove(chunk);
      } catch {
        // Best-effort storage cleanup; never block DB consistency
      }
    }
  }
}

async function clearFullChannelData(
  adminClient: SupabaseClient,
  workspaceId: string,
  channel: string,
) {
  const { error: delOrdErr } = await adminClient
    .from('orders')
    .delete()
    .eq('workspace_id', workspaceId)
    .eq('channel', channel);
  if (delOrdErr) throw delOrdErr;

  const { error: delPcErr } = await adminClient
    .from('product_channels')
    .delete()
    .eq('workspace_id', workspaceId)
    .eq('channel', channel);
  if (delPcErr) throw delPcErr;

  // Delete open/dismissed issues (and cascading non-resolved tasks) while keeping resolved historical outcomes
  const { error: delIssErr } = await adminClient
    .from('issues')
    .delete()
    .eq('workspace_id', workspaceId)
    .eq('channel', channel)
    .neq('status', 'resolved');
  if (delIssErr) throw delIssErr;
}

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
          .select('id, channel, storage_bucket, storage_path')
          .eq('workspace_id', auth.workspaceId)
          .eq('slot_id', clearSlotId);
        if (lookupErr) throw lookupErr;

        await removeUploadBlobs(auth.adminClient, slotUploads ?? []);

        const targetChannel =
          (slotUploads?.[0]?.channel ? String(slotUploads[0].channel) : undefined) ??
          inferChannelFromSlot(clearSlotId);

        const { error: delSlotErr } = await auth.adminClient
          .from('marketplace_uploads')
          .delete()
          .eq('workspace_id', auth.workspaceId)
          .eq('slot_id', clearSlotId);
        if (delSlotErr) throw delSlotErr;

        if (targetChannel) {
          const { count: remainingCount, error: remErr } = await auth.adminClient
            .from('marketplace_uploads')
            .select('id', { count: 'exact', head: true })
            .eq('workspace_id', auth.workspaceId)
            .eq('channel', targetChannel)
            .eq('processing_status', 'processed');
          if (remErr) throw remErr;

          if ((remainingCount ?? 0) === 0) {
            await clearFullChannelData(auth.adminClient, auth.workspaceId, targetChannel);
          } else {
            // Clear ONLY fields owned by the cleared slot
            const channelPcs = await fetchAllPaged<{ id: string }>((from, to) =>
              auth.adminClient
                .from('product_channels')
                .select('id')
                .eq('workspace_id', auth.workspaceId)
                .eq('channel', targetChannel)
                .range(from, to),
            );
            const pcIds = channelPcs.map((p) => p.id);
            const kind = getSlotOwnershipKind(clearSlotId);

            if (kind === 'orders') {
              const { error: delOrdErr } = await auth.adminClient
                .from('orders')
                .delete()
                .eq('workspace_id', auth.workspaceId)
                .eq('channel', targetChannel);
              if (delOrdErr) throw delOrdErr;

              for (const chunk of chunkArray(pcIds, 250)) {
                const { error: delSalesErr } = await auth.adminClient
                  .from('sales_history')
                  .delete()
                  .eq('workspace_id', auth.workspaceId)
                  .in('product_channel_id', chunk);
                if (delSalesErr) throw delSalesErr;

                const { error: snapClrErr } = await auth.adminClient
                  .from('inventory_snapshots')
                  .update({
                    daily_velocity: null,
                    units_sold_30d: null,
                    velocity_change_14d_pct: null,
                    dispatch_sla_breach_pct: null,
                  })
                  .eq('workspace_id', auth.workspaceId)
                  .eq('is_current', true)
                  .in('product_channel_id', chunk);
                if (snapClrErr) throw snapClrErr;

                const { error: pcClrErr } = await auth.adminClient
                  .from('product_channels')
                  .update({ return_rate_pct: null, review_rating: null })
                  .eq('workspace_id', auth.workspaceId)
                  .in('id', chunk);
                if (pcClrErr) throw pcClrErr;
              }
            } else if (kind === 'inventory') {
              for (const chunk of chunkArray(pcIds, 250)) {
                const { error: snapClrErr } = await auth.adminClient
                  .from('inventory_snapshots')
                  .update({
                    stock_on_hand: null,
                    reserved_stock: null,
                    inbound_stock: null,
                    lead_time_days: null,
                    recommended_reorder_qty: null,
                  })
                  .eq('workspace_id', auth.workspaceId)
                  .eq('is_current', true)
                  .in('product_channel_id', chunk);
                if (snapClrErr) throw snapClrErr;

                const { error: pcClrErr } = await auth.adminClient
                  .from('product_channels')
                  .update({ unit_cost: null })
                  .eq('workspace_id', auth.workspaceId)
                  .in('id', chunk);
                if (pcClrErr) throw pcClrErr;
              }
            } else if (kind === 'products') {
              for (const chunk of chunkArray(pcIds, 250)) {
                const { error: pcClrErr } = await auth.adminClient
                  .from('product_channels')
                  .update({
                    channel_title: null,
                    category: null,
                    collection: null,
                    brand: null,
                    gtin_barcode: null,
                    listing_status: null,
                    image_count: null,
                    title_length: null,
                    has_brand_attribute: null,
                    has_barcode_gtin: null,
                    attribute_completion_pct: null,
                    category_compliant: null,
                    description_chars: null,
                  })
                  .eq('workspace_id', auth.workspaceId)
                  .in('id', chunk);
                if (pcClrErr) throw pcClrErr;
              }
            } else if (kind === 'pricing') {
              for (const chunk of chunkArray(pcIds, 250)) {
                const { error: pcClrErr } = await auth.adminClient
                  .from('product_channels')
                  .update({
                    selling_price: null,
                    msrp: null,
                    buy_box_price: null,
                    buy_box_owned: null,
                  })
                  .eq('workspace_id', auth.workspaceId)
                  .in('id', chunk);
                if (pcClrErr) throw pcClrErr;
              }
            }
          }
        }
      } else if (clearChannel) {
        const { data: chUploads, error: chLookupErr } = await auth.adminClient
          .from('marketplace_uploads')
          .select('id, storage_bucket, storage_path')
          .eq('workspace_id', auth.workspaceId)
          .eq('channel', clearChannel);
        if (chLookupErr) throw chLookupErr;

        await removeUploadBlobs(auth.adminClient, chUploads ?? []);

        const { error: delUploadsErr } = await auth.adminClient
          .from('marketplace_uploads')
          .delete()
          .eq('workspace_id', auth.workspaceId)
          .eq('channel', clearChannel);
        if (delUploadsErr) throw delUploadsErr;

        await clearFullChannelData(auth.adminClient, auth.workspaceId, clearChannel);
      }

      await rebuildWorkspaceWarRoom(auth.adminClient, auth.workspaceId, { userId: auth.userId });
    } else if (rebuild) {
      await rebuildWorkspaceWarRoom(auth.adminClient, auth.workspaceId, { userId: auth.userId });
    }

    const snapshot = await buildWarRoomSnapshotFromDb(auth.adminClient, auth.workspaceId);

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
