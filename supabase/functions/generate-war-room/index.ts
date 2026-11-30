import { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import { corsHeaders, handleCorsPreflight } from '../_shared/cors.ts';
import { chunkArray, fetchAllPaged, requireWorkspaceAuth, ResponseError } from '../_shared/supabase.ts';
import {
  getSlotOwnershipKind,
  MarketplaceChannel,
  rebuildWorkspaceWarRoom,
  reconcileClearedSlotData,
} from '../_shared/uploadProcessor.ts';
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
  // Preserve genuinely resolved issues/tasks/history by detaching product_channel_id before deleting product_channels
  const { error: detachErr } = await adminClient
    .from('issues')
    .update({ product_channel_id: null })
    .eq('workspace_id', workspaceId)
    .eq('channel', channel)
    .eq('status', 'resolved');
  if (detachErr) throw detachErr;

  // Delete non-resolved issues (and cascading non-verified recs/tasks) while keeping resolved historical outcomes
  const { error: delIssErr } = await adminClient
    .from('issues')
    .delete()
    .eq('workspace_id', workspaceId)
    .eq('channel', channel)
    .neq('status', 'resolved');
  if (delIssErr) throw delIssErr;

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

    const page = body.page !== undefined ? Math.max(1, Number(body.page)) : undefined;
    const pageSize = body.pageSize !== undefined ? Math.min(250, Math.max(1, Number(body.pageSize))) : undefined;
    const filterChannel = body.channel ? String(body.channel) : undefined;
    const filterSeverity = body.severity ? String(body.severity) : undefined;
    const filterCategory = body.category ? String(body.category) : undefined;
    const filterSearch = body.search ? String(body.search) : undefined;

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
          const { data: remainingSlots, error: remErr } = await auth.adminClient
            .from('marketplace_uploads')
            .select('slot_id')
            .eq('workspace_id', auth.workspaceId)
            .eq('channel', targetChannel)
            .eq('processing_status', 'processed');
          if (remErr) throw remErr;

          const remainingSlotIds = new Set((remainingSlots ?? []).map((r) => String(r.slot_id)));
          const remainingExists = remainingSlotIds.size > 0;

          if (!remainingExists) {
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
              const clearLeroyPricing =
                clearSlotId === 'leroy_inventory' && !remainingSlotIds.has('leroy_products');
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

                const pcPatch: Record<string, unknown> = { unit_cost: null };
                if (clearLeroyPricing) {
                  pcPatch.selling_price = null;
                  pcPatch.msrp = null;
                  pcPatch.buy_box_price = null;
                  pcPatch.buy_box_owned = null;
                }
                const { error: pcClrErr } = await auth.adminClient
                  .from('product_channels')
                  .update(pcPatch)
                  .eq('workspace_id', auth.workspaceId)
                  .in('id', chunk);
                if (pcClrErr) throw pcClrErr;
              }
            } else if (kind === 'products') {
              const keepPricingFromOtherSlot =
                (targetChannel === 'amazon_sp' && remainingSlotIds.has('amazon_pricing')) ||
                (targetChannel === 'leroy_merlin' && remainingSlotIds.has('leroy_inventory'));
              for (const chunk of chunkArray(pcIds, 250)) {
                const pcPatch: Record<string, unknown> = {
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
                };
                if (!keepPricingFromOtherSlot) {
                  pcPatch.selling_price = null;
                  pcPatch.msrp = null;
                  pcPatch.buy_box_price = null;
                  pcPatch.buy_box_owned = null;
                }
                const { error: pcClrErr } = await auth.adminClient
                  .from('product_channels')
                  .update(pcPatch)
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

          await reconcileClearedSlotData(auth.adminClient, auth.workspaceId, {
            channel: targetChannel,
            slotId: clearSlotId,
            userId: auth.userId,
            remainingSlotsExist: remainingExists,
            details: `Cleared marketplace upload slot ${clearSlotId} (${targetChannel}) without marking issues resolved.`,
          });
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
        await reconcileClearedSlotData(auth.adminClient, auth.workspaceId, {
          channel: clearChannel,
          userId: auth.userId,
          remainingSlotsExist: false,
          details: `Cleared all marketplace uploads for channel ${clearChannel} without marking issues resolved.`,
        });
      }
    } else if (rebuild) {
      await rebuildWorkspaceWarRoom(auth.adminClient, auth.workspaceId, { userId: auth.userId });
    }

    const snapshot = await buildWarRoomSnapshotFromDb(auth.adminClient, auth.workspaceId, {
      page,
      pageSize,
      channel: filterChannel,
      severity: filterSeverity,
      category: filterCategory,
      search: filterSearch,
    });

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
