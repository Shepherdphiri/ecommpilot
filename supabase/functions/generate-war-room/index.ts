import { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import { corsHeaders, handleCorsPreflight } from '../_shared/cors.ts';
import {
  assertValidUuid,
  chunkArray,
  fetchAllPaged,
  requireWorkspaceAuth,
  ResponseError,
  runInBatches,
} from '../_shared/supabase.ts';
import {
  getSlotOwnershipKind,
  MarketplaceChannel,
  rebuildWorkspaceWarRoom,
  reconcileClearedSlotData,
  triggerAsyncWarRoomAnalysis,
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
    const analysisJobId = body.analysisJobId ? assertValidUuid(String(body.analysisJobId), 'analysisJobId') : undefined;
    const batchSize = body.batchSize !== undefined ? Math.min(500, Math.max(50, Number(body.batchSize))) : 400;
    const runAsyncChain = Boolean(body.runAsyncChain ?? false);
    const returnSnapshot = body.returnSnapshot !== false;
    const clearSlotId = body.clearSlotId ? String(body.clearSlotId) : undefined;
    const clearChannel = body.clearChannel ? String(body.clearChannel) : undefined;

    const page = body.page !== undefined ? Math.max(1, Number(body.page)) : undefined;
    const pageSize = body.pageSize !== undefined ? Math.min(250, Math.max(1, Number(body.pageSize))) : undefined;
    const filterChannel = body.channel ? String(body.channel) : undefined;
    const filterSeverity = body.severity ? String(body.severity) : undefined;
    const filterCategory = body.category ? String(body.category) : undefined;
    const filterSearch = body.search ? String(body.search) : undefined;

    const auth = await requireWorkspaceAuth(req, workspaceId);
    let queuedClearJobId: string | undefined;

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

              await runInBatches(chunkArray(pcIds, 500), 5, async (chunk) => {
                const [{ error: delSalesErr }, { error: snapClrErr }, { error: pcClrErr }] = await Promise.all([
                  auth.adminClient
                    .from('sales_history')
                    .delete()
                    .eq('workspace_id', auth.workspaceId)
                    .in('product_channel_id', chunk),
                  auth.adminClient
                    .from('inventory_snapshots')
                    .update({
                      daily_velocity: null,
                      units_sold_30d: null,
                      velocity_change_14d_pct: null,
                      dispatch_sla_breach_pct: null,
                    })
                    .eq('workspace_id', auth.workspaceId)
                    .eq('is_current', true)
                    .in('product_channel_id', chunk),
                  auth.adminClient
                    .from('product_channels')
                    .update({ return_rate_pct: null, review_rating: null })
                    .eq('workspace_id', auth.workspaceId)
                    .in('id', chunk),
                ]);
                if (delSalesErr) throw delSalesErr;
                if (snapClrErr) throw snapClrErr;
                if (pcClrErr) throw pcClrErr;
              });
            } else if (kind === 'inventory') {
              const clearLeroyPricing =
                clearSlotId === 'leroy_inventory' && !remainingSlotIds.has('leroy_products');
              const pcPatch: Record<string, unknown> = { unit_cost: null };
              if (clearLeroyPricing) {
                pcPatch.selling_price = null;
                pcPatch.msrp = null;
                pcPatch.buy_box_price = null;
                pcPatch.buy_box_owned = null;
              }
              await runInBatches(chunkArray(pcIds, 500), 5, async (chunk) => {
                const [{ error: snapClrErr }, { error: pcClrErr }] = await Promise.all([
                  auth.adminClient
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
                    .in('product_channel_id', chunk),
                  auth.adminClient
                    .from('product_channels')
                    .update(pcPatch)
                    .eq('workspace_id', auth.workspaceId)
                    .in('id', chunk),
                ]);
                if (snapClrErr) throw snapClrErr;
                if (pcClrErr) throw pcClrErr;
              });
            } else if (kind === 'products') {
              const keepPricingFromOtherSlot =
                (targetChannel === 'amazon_sp' && remainingSlotIds.has('amazon_pricing')) ||
                (targetChannel === 'leroy_merlin' && remainingSlotIds.has('leroy_inventory'));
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
              await runInBatches(chunkArray(pcIds, 500), 5, async (chunk) => {
                const { error: pcClrErr } = await auth.adminClient
                  .from('product_channels')
                  .update(pcPatch)
                  .eq('workspace_id', auth.workspaceId)
                  .in('id', chunk);
                if (pcClrErr) throw pcClrErr;
              });
            } else if (kind === 'pricing') {
              await runInBatches(chunkArray(pcIds, 500), 5, async (chunk) => {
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
              });
            }
          }

          const cleared = await reconcileClearedSlotData(auth.adminClient, auth.workspaceId, {
            channel: targetChannel,
            slotId: clearSlotId,
            userId: auth.userId,
            remainingSlotsExist: remainingExists,
            details: `Cleared marketplace upload slot ${clearSlotId} (${targetChannel}) without marking issues resolved.`,
          });
          if (cleared.analysisJobId) {
            queuedClearJobId = cleared.analysisJobId;
            triggerAsyncWarRoomAnalysis(req, auth.workspaceId, cleared.analysisJobId);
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
        await reconcileClearedSlotData(auth.adminClient, auth.workspaceId, {
          channel: clearChannel,
          userId: auth.userId,
          remainingSlotsExist: false,
          details: `Cleared all marketplace uploads for channel ${clearChannel} without marking issues resolved.`,
        });
      }
    } else if (analysisJobId) {
      if (!['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'].includes(auth.role)) {
        throw new ResponseError('Forbidden: insufficient role to execute War Room analysis jobs.', 403);
      }

      const { data: claimData, error: claimErr } = await auth.adminClient.rpc('claim_analysis_job_batch', {
        p_workspace_id: auth.workspaceId,
        p_job_id: analysisJobId,
        p_batch_size: batchSize,
      });
      if (claimErr) throw claimErr;

      const batch = (claimData ?? {}) as {
        done: boolean;
        jobId: string;
        channel: MarketplaceChannel;
        status: string;
        errorMessage?: string | null;
        totalSkus: number;
        processedSkus: number;
        isFinalBatch: boolean;
        batchSkus: string[];
      };

      if (!batch.done) {
        try {
          if (batch.batchSkus.length > 0) {
            await rebuildWorkspaceWarRoom(auth.adminClient, auth.workspaceId, {
              uploadedChannel: batch.channel,
              userId: auth.userId,
              affectedSkus: batch.batchSkus,
              skipKpiRebuild: !batch.isFinalBatch,
            });
          } else if (batch.isFinalBatch) {
            const { error: kpiErr } = await auth.adminClient.rpc('rebuild_workspace_kpis_from_db', {
              p_workspace_id: auth.workspaceId,
            });
            if (kpiErr) throw kpiErr;
          }

          if (batch.isFinalBatch) {
            const { error: compErr } = await auth.adminClient.rpc('complete_analysis_job', {
              p_workspace_id: auth.workspaceId,
              p_job_id: analysisJobId,
              p_status: 'completed',
              p_error: null,
            });
            if (compErr) throw compErr;
            batch.done = true;
            batch.status = 'completed';
          } else if (runAsyncChain) {
            triggerAsyncWarRoomAnalysis(req, auth.workspaceId, analysisJobId);
          }
        } catch (batchErr) {
          const msg = batchErr instanceof Error ? batchErr.message : 'Analysis batch failed.';
          await auth.adminClient.rpc('complete_analysis_job', {
            p_workspace_id: auth.workspaceId,
            p_job_id: analysisJobId,
            p_status: 'failed',
            p_error: msg,
          });
          throw batchErr;
        }
      }

      if (!returnSnapshot) {
        return new Response(JSON.stringify({ ok: true, analysis: batch }), {
          status: 200,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      const snapshot = await buildWarRoomSnapshotFromDb(auth.adminClient, auth.workspaceId, {
        page: page ?? 1,
        pageSize: pageSize ?? 250,
        channel: filterChannel,
        severity: filterSeverity,
        category: filterCategory,
        search: filterSearch,
      });

      return new Response(JSON.stringify({ ok: true, analysis: batch, snapshot }), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    } else if (rebuild) {
      if (!['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager'].includes(auth.role)) {
        throw new ResponseError('Forbidden: insufficient role to rebuild War Room analysis.', 403);
      }

      const { count: pcTotal } = await auth.adminClient
        .from('product_channels')
        .select('id', { count: 'exact', head: true })
        .eq('workspace_id', auth.workspaceId);

      if ((pcTotal ?? 0) <= 500) {
        await rebuildWorkspaceWarRoom(auth.adminClient, auth.workspaceId, { userId: auth.userId });
      } else {
        const allChannelSkus = await fetchAllPaged<{ channel: MarketplaceChannel; channel_sku: string }>((from, to) =>
          auth.adminClient
            .from('product_channels')
            .select('channel, channel_sku')
            .eq('workspace_id', auth.workspaceId)
            .range(from, to),
        );
        const byChannel = new Map<MarketplaceChannel, string[]>();
        for (const r of allChannelSkus) {
          const list = byChannel.get(r.channel) ?? [];
          list.push(r.channel_sku);
          byChannel.set(r.channel, list);
        }
        const jobIds: string[] = [];
        for (const [ch, skus] of byChannel.entries()) {
          const { data: jobRow, error: jobErr } = await auth.adminClient
            .from('workspace_analysis_jobs')
            .insert({
              workspace_id: auth.workspaceId,
              requested_by: auth.userId,
              channel: ch,
              slot_id: 'manual_rebuild',
              affected_skus: skus,
              total_skus: skus.length,
              processed_skus: 0,
              status: 'pending',
            })
            .select('id')
            .single();
          if (jobErr) throw jobErr;
          if (jobRow?.id) {
            const jid = String(jobRow.id);
            jobIds.push(jid);
            triggerAsyncWarRoomAnalysis(req, auth.workspaceId, jid);
          }
        }
        if (!returnSnapshot) {
          return new Response(JSON.stringify({ ok: true, rebuildPending: true, analysisJobIds: jobIds }), {
            status: 200,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
      }
    }

    const snapshot = await buildWarRoomSnapshotFromDb(auth.adminClient, auth.workspaceId, {
      page,
      pageSize,
      channel: filterChannel,
      severity: filterSeverity,
      category: filterCategory,
      search: filterSearch,
    });

    return new Response(
      JSON.stringify({
        ok: true,
        ...(queuedClearJobId ? { analysisJobId: queuedClearJobId, rebuildPending: true } : {}),
        snapshot,
      }),
      {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      },
    );
  } catch (err) {
    const status = err instanceof ResponseError ? err.status : 500;
    return new Response(
      JSON.stringify({ error: err instanceof Error ? err.message : 'Failed to generate War Room snapshot.' }),
      { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  }
});
