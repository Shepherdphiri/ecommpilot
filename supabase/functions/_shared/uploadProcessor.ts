import { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';

export type MarketplaceChannel =
  | 'shopify'
  | 'takealot'
  | 'amazon_sp'
  | 'amazon_vendor'
  | 'makro'
  | 'leroy_merlin';

export const CHANNEL_STORAGE_BUCKET: Record<MarketplaceChannel, string> = {
  shopify: 'shopify-uploads',
  takealot: 'takealot-uploads',
  amazon_sp: 'amazon-uploads',
  amazon_vendor: 'amazon-uploads',
  makro: 'makro-uploads',
  leroy_merlin: 'leroy-uploads',
};

export const CHANNEL_DEFAULT_FEE: Record<MarketplaceChannel, number> = {
  shopify: 2.9,
  takealot: 14.5,
  amazon_sp: 15.0,
  amazon_vendor: 8.5,
  makro: 13.0,
  leroy_merlin: 12.0,
};

export const CHANNEL_SLOT_WEIGHTS: Record<MarketplaceChannel, Record<string, number>> = {
  shopify: { shopify_products: 34, shopify_inventory: 33, shopify_orders: 33 },
  takealot: { takealot_offers: 34, takealot_sales: 33, takealot_inventory: 33 },
  amazon_sp: { amazon_listings: 25, amazon_orders: 25, amazon_fba_inventory: 25, amazon_pricing: 25 },
  amazon_vendor: { amazon_vendor_edi: 100 },
  makro: { makro_products: 34, makro_inventory: 33, makro_orders: 33 },
  leroy_merlin: { leroy_products: 34, leroy_inventory: 33, leroy_orders: 33 },
};

function parseCsvText(csvText: string): Record<string, string>[] {
  const rows: string[][] = [];
  let currentField = '';
  let currentRow: string[] = [];
  let inQuotes = false;

  for (let i = 0; i < csvText.length; i++) {
    const ch = csvText[i];
    const next = csvText[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        currentField += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        currentField += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      currentRow.push(currentField.trim());
      currentField = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && next === '\n') i++;
      currentRow.push(currentField.trim());
      if (currentRow.some((cell) => cell.length > 0)) rows.push(currentRow);
      currentRow = [];
      currentField = '';
    } else {
      currentField += ch;
    }
  }
  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField.trim());
    if (currentRow.some((cell) => cell.length > 0)) rows.push(currentRow);
  }
  if (rows.length < 2) return [];
  const headers = rows[0].map((h) => h.trim());
  return rows.slice(1).map((row) => {
    const obj: Record<string, string> = {};
    headers.forEach((h, idx) => {
      if (h) obj[h] = row[idx] ?? '';
    });
    return obj;
  });
}

function toNum(v: unknown, fallback = 0): number {
  if (typeof v === 'number' && !Number.isNaN(v)) return v;
  if (typeof v === 'string') {
    const n = Number(v.replace(/[R$€£,\s%]/g, '').trim());
    if (!Number.isNaN(n) && v.trim() !== '') return n;
  }
  return fallback;
}

function toBool(v: unknown, fallback: boolean): boolean {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase();
    if (['true', '1', 'yes', 'y', 'active', 'buyable', 'ok'].includes(s)) return true;
    if (['false', '0', 'no', 'n', 'missing', 'fail'].includes(s)) return false;
  }
  return fallback;
}

function normalizeMatchKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\b(the|and|for|with|set|kit|pro|digital|stainless|black|white)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function pickField(row: Record<string, unknown>, ...keys: string[]): unknown {
  const map: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(row)) {
    map[k.trim().toLowerCase().replace(/[\s-]+/g, '_')] = val;
  }
  for (const k of keys) {
    const v = map[k];
    if (v !== undefined && v !== null && String(v).trim() !== '') return v;
  }
  return undefined;
}

export function calculateUnitEconomics(row: {
  selling_price: number;
  unit_cost: number;
  marketplace_fee_pct: number;
  fulfillment_cost: number;
  shipping_cost: number;
  vat_rate_pct: number;
  ad_cost_per_unit: number;
  min_margin_pct: number;
}, overridePrice?: number) {
  const evaluatedPrice = Math.max(0.01, overridePrice ?? row.selling_price);
  const commission = Number((evaluatedPrice * (row.marketplace_fee_pct / 100)).toFixed(2));
  const vatFrac = row.vat_rate_pct > 0 ? row.vat_rate_pct / (100 + row.vat_rate_pct) : 0;
  const vatAmount = Number((evaluatedPrice * vatFrac).toFixed(2));
  const fixed = row.unit_cost + row.fulfillment_cost + row.shipping_cost + row.ad_cost_per_unit;
  const netUnitProfit = Number((evaluatedPrice - fixed - commission - vatAmount).toFixed(2));
  const netMarginPct = Number(((netUnitProfit / evaluatedPrice) * 100).toFixed(1));
  const breakEvenPrice = Math.ceil(fixed / Math.max(0.05, 1 - row.marketplace_fee_pct / 100 - vatFrac));
  const safeMinimumPrice = Math.ceil(fixed / Math.max(0.05, 1 - row.marketplace_fee_pct / 100 - vatFrac - row.min_margin_pct / 100));
  return {
    evaluatedPrice,
    costPrice: row.unit_cost,
    marketplaceFeePct: row.marketplace_fee_pct,
    commission,
    shippingCost: row.shipping_cost,
    fulfillmentCost: row.fulfillment_cost,
    vatRatePct: row.vat_rate_pct,
    vatAmount,
    adCost: row.ad_cost_per_unit,
    netUnitProfit,
    netMarginPct,
    breakEvenPrice,
    safeMinimumPrice,
    isLossMaking: netUnitProfit <= 0,
    belowMinMargin: netMarginPct < row.min_margin_pct,
  };
}

export async function processMarketplaceUpload(params: {
  adminClient: SupabaseClient;
  workspaceId: string;
  userId: string;
  channel: MarketplaceChannel;
  slotId: string;
  uploadId: string;
  storageBucket: string;
  storagePath: string;
  fileFormat: 'csv' | 'json';
}) {
  const { adminClient, workspaceId, channel, slotId, uploadId, storageBucket, storagePath, fileFormat } = params;

  await adminClient
    .from('marketplace_uploads')
    .update({ processing_status: 'processing' })
    .eq('id', uploadId)
    .eq('workspace_id', workspaceId);

  try {
    const { data: blob, error: dlErr } = await adminClient.storage.from(storageBucket).download(storagePath);
    if (dlErr || !blob) {
      throw new Error(`Unable to read upload from storage: ${dlErr?.message ?? 'missing file'}`);
    }

    const rawText = await blob.text();
    const rawRows: Record<string, unknown>[] =
      fileFormat === 'json'
        ? (() => {
            const parsed = JSON.parse(rawText);
            return Array.isArray(parsed) ? parsed : [parsed];
          })()
        : parseCsvText(rawText);

    if (rawRows.length === 0) {
      throw new Error('Uploaded file contains zero parsable SKU rows.');
    }

    const nowIso = new Date().toISOString();

    for (let idx = 0; idx < rawRows.length; idx++) {
      const r = rawRows[idx];
      const sku = String(pickField(r, 'sku', 'seller_sku', 'tsin', 'asin', 'variant_sku', 'product_id') ?? `SKU-${channel.toUpperCase()}-${idx + 100}`).trim();
      const title = String(pickField(r, 'title', 'product_title', 'name', 'product_name', 'item_name') ?? `Product ${sku}`).trim();
      const category = String(pickField(r, 'category', 'department', 'product_type') ?? 'Home & Appliances').trim();
      const collection = String(pickField(r, 'collection', 'storefront_collection') ?? 'Core Bestsellers').trim();
      const sellingPrice = Math.max(1, toNum(pickField(r, 'selling_price', 'price', 'offer_price', 'retail_price'), 899));
      const unitCost = Math.max(0, toNum(pickField(r, 'unit_cost', 'cost', 'cost_price', 'cogs'), sellingPrice * 0.54));
      const feePct = Math.max(0, toNum(pickField(r, 'marketplace_fee_pct', 'fee_pct', 'commission_pct'), CHANNEL_DEFAULT_FEE[channel]));
      const fulfillmentCost = Math.max(0, toNum(pickField(r, 'fulfillment_cost', 'pick_pack_cost'), 65));
      const shippingCost = Math.max(0, toNum(pickField(r, 'shipping_cost', 'courier_cost'), 0));
      const vatRatePct = Math.max(0, toNum(pickField(r, 'vat_rate_pct', 'vat_pct'), 15));
      const adCost = Math.max(0, toNum(pickField(r, 'ad_cost_per_unit', 'ad_cost'), 0));
      const minMarginPct = Math.max(0, toNum(pickField(r, 'min_margin_pct', 'margin_floor_pct'), 10));
      const stockOnHand = Math.max(0, Math.round(toNum(pickField(r, 'stock_on_hand', 'stock', 'current_stock', 'qty', 'available'), 0)));
      const inboundStock = Math.max(0, Math.round(toNum(pickField(r, 'inbound_stock', 'inbound', 'on_order'), 0)));
      const reservedStock = Math.max(0, Math.round(toNum(pickField(r, 'reserved_stock', 'reserved'), 0)));
      const leadTimeDays = Math.max(1, Math.round(toNum(pickField(r, 'lead_time_days', 'lead_time'), 14)));
      const dailyVelocity = Math.max(0, toNum(pickField(r, 'daily_velocity', 'velocity', 'avg_daily_sales'), toNum(pickField(r, 'units_sold_30d', 'orders_30d'), 0) / 30));
      const buyBoxRaw = pickField(r, 'buy_box_price', 'buybox_price', 'lowest_offer');
      const buyBoxPrice = buyBoxRaw !== undefined ? Math.max(1, toNum(buyBoxRaw)) : null;
      const buyBoxOwned = toBool(pickField(r, 'buy_box_owned', 'owns_buy_box'), buyBoxPrice === null ? true : sellingPrice <= buyBoxPrice * 1.01);
      const listingStatusRaw = String(pickField(r, 'listing_status', 'offer_status', 'status') ?? (stockOnHand === 0 ? 'out_of_stock' : 'active')).toLowerCase();
      const listingStatus = ['active', 'non_buyable', 'suppressed', 'draft', 'out_of_stock'].includes(listingStatusRaw) ? listingStatusRaw : 'active';
      const returnRatePct = Math.max(0, toNum(pickField(r, 'return_rate_pct', 'return_rate'), 2.2));
      const reviewRating = Math.min(5, Math.max(1, toNum(pickField(r, 'review_rating', 'rating'), 4.5)));
      const dispatchSlaBreachPct = Math.max(0, toNum(pickField(r, 'dispatch_sla_breach_pct', 'late_dispatch_pct'), 1.2));

      const { data: product, error: prodErr } = await adminClient
        .from('products')
        .upsert(
          {
            workspace_id: workspaceId,
            master_sku: sku,
            normalized_match_key: normalizeMatchKey(title),
            title,
            category,
            collection,
            base_unit_cost: unitCost,
          },
          { onConflict: 'workspace_id,master_sku' },
        )
        .select('id')
        .single();
      if (prodErr || !product) throw prodErr ?? new Error('Failed to upsert product');

      const { data: prodChannel, error: pcErr } = await adminClient
        .from('product_channels')
        .upsert(
          {
            workspace_id: workspaceId,
            product_id: product.id,
            channel,
            channel_sku: sku,
            source_origin: fileFormat === 'json' ? 'json_upload' : 'csv_upload',
            selling_price: sellingPrice,
            unit_cost: unitCost,
            marketplace_fee_pct: feePct,
            fulfillment_cost: fulfillmentCost,
            shipping_cost: shippingCost,
            vat_rate_pct: vatRatePct,
            ad_cost_per_unit: adCost,
            min_margin_pct: minMarginPct,
            msrp: Math.max(sellingPrice, toNum(pickField(r, 'msrp', 'rrp'), sellingPrice * 1.1)),
            buy_box_price: buyBoxPrice,
            buy_box_owned: buyBoxOwned,
            listing_status: listingStatus,
            image_count: Math.max(0, Math.round(toNum(pickField(r, 'image_count', 'images'), 5))),
            title_length: title.length,
            has_brand_attribute: toBool(pickField(r, 'has_brand_attribute', 'has_brand'), true),
            has_barcode_gtin: toBool(pickField(r, 'has_barcode_gtin', 'has_gtin'), true),
            attribute_completion_pct: Math.min(100, Math.max(0, Math.round(toNum(pickField(r, 'attribute_completion_pct', 'completeness_pct'), 95)))),
            category_compliant: toBool(pickField(r, 'category_compliant'), true),
            review_rating: reviewRating,
            return_rate_pct: returnRatePct,
            last_upload_id: uploadId,
            last_synced_at: nowIso,
          },
          { onConflict: 'workspace_id,channel,channel_sku' },
        )
        .select('id')
        .single();
      if (pcErr || !prodChannel) throw pcErr ?? new Error('Failed to upsert product_channel');

      await adminClient
        .from('inventory_snapshots')
        .update({ is_current: false })
        .eq('workspace_id', workspaceId)
        .eq('product_channel_id', prodChannel.id)
        .eq('is_current', true);

      const poFillRatePct = Math.min(100, Math.max(0, toNum(pickField(r, 'po_fill_rate_pct', 'fill_rate_pct'), 96)));
      const asnComplianceOk = toBool(pickField(r, 'asn_compliance_ok', 'asn_ok'), true);
      const chargebackRiskAmount = Math.max(0, toNum(pickField(r, 'chargeback_risk_amount', 'chargeback_risk'), 0));

      await adminClient.from('inventory_snapshots').insert({
        workspace_id: workspaceId,
        product_channel_id: prodChannel.id,
        upload_id: uploadId,
        stock_on_hand: stockOnHand,
        reserved_stock: reservedStock,
        inbound_stock: inboundStock,
        recommended_reorder_qty: Math.max(25, Math.ceil(dailyVelocity * (leadTimeDays + 21) - (stockOnHand + inboundStock - reservedStock))),
        lead_time_days: leadTimeDays,
        daily_velocity: dailyVelocity,
        velocity_change_14d_pct: toNum(pickField(r, 'velocity_change_14d_pct', 'velocity_change'), 0),
        units_sold_30d: Math.round(dailyVelocity * 30),
        po_fill_rate_pct: poFillRatePct,
        asn_compliance_ok: asnComplianceOk,
        chargeback_risk_amount: chargebackRiskAmount,
        dispatch_sla_breach_pct: dispatchSlaBreachPct,
        is_current: true,
        snapshot_at: nowIso,
      });

      const orderIdRaw = pickField(r, 'order_id', 'external_order_id');
      if (orderIdRaw) {
        const { data: ord } = await adminClient
          .from('orders')
          .upsert(
            {
              workspace_id: workspaceId,
              channel,
              external_order_id: String(orderIdRaw),
              order_status: 'fulfilled',
              gross_amount: sellingPrice,
              ordered_at: nowIso,
              sla_breached: dispatchSlaBreachPct > 4,
              upload_id: uploadId,
            },
            { onConflict: 'workspace_id,channel,external_order_id' },
          )
          .select('id')
          .single();

        if (ord) {
          await adminClient.from('order_items').insert({
            workspace_id: workspaceId,
            order_id: ord.id,
            product_channel_id: prodChannel.id,
            channel_sku: sku,
            quantity: Math.max(1, Math.round(toNum(pickField(r, 'order_qty', 'quantity'), 1))),
            unit_price: sellingPrice,
          });
        }
      }
    }

    // Recompute channel readiness from uploaded slots
    const { data: uploadedSlots } = await adminClient
      .from('marketplace_uploads')
      .select('slot_id')
      .eq('workspace_id', workspaceId)
      .eq('channel', channel)
      .eq('processing_status', 'processed');

    const slotSet = new Set((uploadedSlots ?? []).map((u) => u.slot_id));
    slotSet.add(slotId);
    const weights = CHANNEL_SLOT_WEIGHTS[channel] ?? {};
    const readiness = Math.min(
      100,
      Array.from(slotSet).reduce((s, sid) => s + (weights[sid] ?? 0), 0),
    );

    await adminClient
      .from('marketplace_uploads')
      .update({
        processing_status: 'processed',
        records_imported: rawRows.length,
        readiness_score: readiness,
        processed_at: nowIso,
      })
      .eq('id', uploadId);

    const warRoomResult = await rebuildWorkspaceWarRoom(adminClient, workspaceId);

    return {
      uploadId,
      channel,
      slotId,
      recordsImported: rawRows.length,
      readinessScore: readiness,
      warRoom: warRoomResult,
    };
  } catch (err) {
    await adminClient
      .from('marketplace_uploads')
      .update({
        processing_status: 'failed',
        error_message: err instanceof Error ? err.message : 'Processing failed',
      })
      .eq('id', uploadId);
    throw err;
  }
}

function buildEdgePlaybook(category: string, channel: string, sku: string, avail: number, reorderQty?: number, safeMin?: number) {
  const step = (n: number, instruction: string) => ({ stepNumber: n, instruction, completed: false });
  if (category === 'pricing') {
    return {
      title: 'Commercial Margin Floor & Bundle Recovery Playbook',
      steps: [
        step(1, `Audit cost breakdown and fee schedule for ${sku}`),
        step(2, `Raise selling price to safe minimum ${safeMin ?? 'floor'} or build 2-pack multipack`),
        step(3, 'Pause paid ad spend on loss-making SKU'),
        step(4, 'Re-verify unit economics after channel sync'),
      ],
      expectedOutcome: 'Restores net margin above commercial safety floor',
      estimatedTimeLabel: '20 mins',
    };
  }
  if (category === 'stockout') {
    return {
      title: 'Available-Cover Stockout Prevention Playbook',
      steps: [
        step(1, `Verify physical + inbound - reserved (${avail} available units)`),
        step(2, `Issue supplier PO for ${reorderQty ?? 50} units`),
        step(3, 'Throttle paid ads if cover drops below 5 days'),
        step(4, 'Confirm inbound shipment tracking'),
      ],
      expectedOutcome: 'Prevents out-of-stock revenue loss across supplier lead time',
      estimatedTimeLabel: '35 mins',
    };
  }
  if (category === 'buyability' || category === 'listing_quality' || category === 'category_compliance') {
    return {
      title: `${channel} Buyability & Catalog Recovery Playbook`,
      steps: [
        step(1, `Review catalog hold or missing attribute report on ${sku}`),
        step(2, 'Populate GTIN/barcode, brand attribute, and 5+ compliant images'),
        step(3, 'Verify category schema compliance'),
        step(4, 'Re-upload feed and confirm Active/Buyable status'),
      ],
      expectedOutcome: 'Restores offer visibility within 24 hours',
      estimatedTimeLabel: '25 mins',
    };
  }
  if (category === 'buy_box') {
    return {
      title: `${channel} Margin-Safe Buy Box Playbook`,
      steps: [
        step(1, `Verify competitor Buy Box against safe minimum price ${safeMin ?? ''}`),
        step(2, 'Update automated repricer floor'),
        step(3, 'Create multipack bundle if Buy Box sits below cost floor'),
        step(4, 'Confirm Buy Box ownership & net profit'),
      ],
      expectedOutcome: 'Reclaims Buy Box without sacrificing unit margin',
      estimatedTimeLabel: '20 mins',
    };
  }
  return {
    title: `${channel} Operational Execution Playbook`,
    steps: [
      step(1, `Inspect live feed metrics for ${sku}`),
      step(2, 'Execute corrective catalog, SLA, or inventory action'),
      step(3, 'Attach resolution evidence in Resolution Center'),
      step(4, 'Re-upload updated marketplace export to verify fix'),
    ],
    expectedOutcome: 'Eliminates recurring margin leakage and verifies outcome',
    estimatedTimeLabel: '30 mins',
  };
}

export async function rebuildWorkspaceWarRoom(adminClient: SupabaseClient, workspaceId: string) {
  const { data: rows, error } = await adminClient
    .from('product_channels')
    .select(`
      id, channel, channel_sku, selling_price, unit_cost, marketplace_fee_pct,
      fulfillment_cost, shipping_cost, vat_rate_pct, ad_cost_per_unit, min_margin_pct,
      buy_box_price, buy_box_owned, listing_status, image_count, has_brand_attribute,
      has_barcode_gtin, attribute_completion_pct, category_compliant, review_rating, return_rate_pct,
      products!inner ( title, normalized_match_key ),
      inventory_snapshots!inner ( stock_on_hand, reserved_stock, inbound_stock, available_inventory, lead_time_days, daily_velocity, days_cover, po_fill_rate_pct, asn_compliance_ok, chargeback_risk_amount, dispatch_sla_breach_pct, is_current )
    `)
    .eq('workspace_id', workspaceId)
    .eq('inventory_snapshots.is_current', true);

  if (error) throw error;

  const nowIso = new Date().toISOString();
  const todayDate = nowIso.slice(0, 10);
  const activeDecisionKeys = new Set<string>();
  let total14dRevRisk = 0;
  let total14dMarginRisk = 0;
  let totalRecoverableMargin = 0;
  let totalWorkingCapital = 0;
  let totalStorageExposure = 0;
  let totalReturnExposure = 0;
  let generatedCount = 0;

  for (const row of rows ?? []) {
    const snap = Array.isArray(row.inventory_snapshots) ? row.inventory_snapshots[0] : row.inventory_snapshots;
    const prod = Array.isArray(row.products) ? row.products[0] : row.products;
    if (!snap || !prod) continue;

    const econ = calculateUnitEconomics(row);
    const positiveMargin = Math.max(0, econ.netUnitProfit);
    const vel14d = Number(snap.daily_velocity) * 14;
    const revRisk14d = Math.round(vel14d * Number(row.selling_price));
    const marginRisk14d = Math.round(vel14d * positiveMargin);

    const candidates: Array<{
      decisionKey: string;
      category: string;
      severity: 'critical' | 'high' | 'medium';
      title: string;
      rootCause: string;
      actionType: string;
      recommendedAction: string;
      expectedResult: string;
      ownerRole: string;
      safetyBlockedPriceCut: boolean;
      suggestedTargetPrice?: number;
      suggestedReorderUnits?: number;
      revRisk14d: number;
      marginRisk14d: number;
      recMargin14d: number;
      workingCapital?: number;
      storageExposure?: number;
      returnExposure?: number;
      confidence: number;
      ruleTriggered: string;
      calculation: string;
      rootCauseMetrics: Array<{ label: string; value: string; tone?: 'critical' | 'warning' | 'neutral' }>;
    }> = [];

    if ((econ.isLossMaking || econ.belowMinMargin) && snap.daily_velocity > 0) {
      const loss14d = econ.isLossMaking
        ? Math.round(Math.abs(econ.netUnitProfit) * vel14d)
        : Math.round((econ.safeMinimumPrice - Number(row.selling_price)) * vel14d * 0.75);
      const impact = Math.max(150, loss14d);
      candidates.push({
        decisionKey: `DEC-${row.channel}-${row.channel_sku}-MARGIN`,
        category: 'pricing',
        severity: econ.isLossMaking ? 'critical' : 'high',
        title: econ.isLossMaking ? 'Negative Unit Profit (Loss-Making SKU)' : 'Margin Below Commercial Safety Floor',
        rootCause: `Net profit is R${econ.netUnitProfit}/unit (${econ.netMarginPct}% vs ${row.min_margin_pct}% floor).`,
        actionType: 'fix_margin',
        recommendedAction: `Raise price to Safe Minimum R${econ.safeMinimumPrice} (Break-Even R${econ.breakEvenPrice}), bundle into 2-pack, or pause paid ads.`,
        expectedResult: `Stops R${impact} in 14-day margin erosion.`,
        ownerRole: 'Marketplace Manager',
        safetyBlockedPriceCut: true,
        suggestedTargetPrice: econ.safeMinimumPrice,
        revRisk14d,
        marginRisk14d: impact,
        recMargin14d: Math.round(impact * 0.85),
        confidence: 93,
        ruleTriggered: econ.isLossMaking ? 'Net Unit Profit <= 0' : `Net Margin < ${row.min_margin_pct}%`,
        calculation: `Break-Even R${econ.breakEvenPrice} | Safe Min R${econ.safeMinimumPrice}`,
        rootCauseMetrics: [
          { label: 'Net Profit / Unit', value: `R${econ.netUnitProfit}`, tone: 'critical' },
          { label: 'Break-Even Price', value: `R${econ.breakEvenPrice}`, tone: 'warning' },
          { label: 'Safe Minimum Price', value: `R${econ.safeMinimumPrice}`, tone: 'neutral' },
        ],
      });
    }

    if (row.listing_status === 'non_buyable') {
      const missingParts: string[] = [];
      if (!row.has_barcode_gtin) missingParts.push('missing GTIN/barcode');
      if (!row.has_brand_attribute) missingParts.push('missing brand tag');
      if (row.image_count < 4) missingParts.push(`only ${row.image_count} images`);
      if (!row.category_compliant) missingParts.push('category compliance failed');
      const rec = Math.round(marginRisk14d * 0.88);
      candidates.push({
        decisionKey: `DEC-${row.channel}-${row.channel_sku}-NONBUYABLE`,
        category: row.channel === 'leroy_merlin' && !row.category_compliant ? 'category_compliance' : 'buyability',
        severity: 'critical',
        title: row.channel === 'leroy_merlin' ? 'Category Compliance & Non-Buyable Offer' : 'Non-Buyable Offer Hold',
        rootCause: `Offer flagged non-buyable (${missingParts.join(', ') || 'listing compliance hold'}) with ${snap.available_inventory} units stranded.`,
        actionType: row.channel === 'leroy_merlin' ? 'complete_attributes' : 'restore_buyability',
        recommendedAction: `Populate missing catalog fields (${missingParts.join(', ') || 'feed attributes'}) and re-submit marketplace feed.`,
        expectedResult: `Restores buyable status and recovers R${rec} in 14d net margin.`,
        ownerRole: row.channel === 'takealot' ? 'Marketplace Manager' : 'Content Manager',
        safetyBlockedPriceCut: false,
        revRisk14d,
        marginRisk14d,
        recMargin14d: rec,
        confidence: 92,
        ruleTriggered: `Listing Status == "non_buyable"`,
        calculation: `${snap.daily_velocity}/d × 14d × R${positiveMargin} net unit margin = R${marginRisk14d}`,
        rootCauseMetrics: [
          { label: 'Status', value: 'Non-Buyable', tone: 'critical' },
          { label: 'Available Stock', value: `${snap.available_inventory} units`, tone: 'neutral' },
          { label: 'Attributes', value: `${row.attribute_completion_pct}%`, tone: row.attribute_completion_pct < 80 ? 'critical' : 'warning' },
        ],
      });
    }

    if (row.listing_status === 'suppressed' || (row.listing_status === 'draft' && snap.available_inventory > 0)) {
      const rec = Math.round(marginRisk14d * 0.78);
      candidates.push({
        decisionKey: `DEC-${row.channel}-${row.channel_sku}-LISTING`,
        category: 'listing_quality',
        severity: 'critical',
        title: row.listing_status === 'draft' ? 'Draft SKU Holding Live Inventory' : 'Suppressed Marketplace Listing',
        rootCause: `Listing is "${row.listing_status}" (${row.attribute_completion_pct}% attributes, ${row.image_count} images) while ${snap.available_inventory} units sit in stock.`,
        actionType: 'enrich_listing',
        recommendedAction: `Raise attribute completion to 100%, upload 5+ images, and publish/appeal listing status.`,
        expectedResult: `Unlocks R${rec} in 14d net margin.`,
        ownerRole: 'Content Manager',
        safetyBlockedPriceCut: false,
        revRisk14d,
        marginRisk14d,
        recMargin14d: rec,
        confidence: 86,
        ruleTriggered: `Listing Status == "${row.listing_status}" with Stock > 0`,
        calculation: `${snap.daily_velocity}/d × 14d × R${positiveMargin} = R${marginRisk14d}`,
        rootCauseMetrics: [
          { label: 'Status', value: row.listing_status, tone: 'critical' },
          { label: 'Attributes', value: `${row.attribute_completion_pct}%`, tone: 'warning' },
          { label: 'Images', value: `${row.image_count}`, tone: 'warning' },
        ],
      });
    }

    if (row.buy_box_price !== null && !row.buy_box_owned && row.listing_status === 'active') {
      const targetEcon = calculateUnitEconomics(row, Number(row.buy_box_price));
      const safeToMatch = !targetEcon.isLossMaking && !targetEcon.belowMinMargin;
      const bbMarginRisk = Math.round(marginRisk14d * 0.65);
      const bbRec = Math.round(bbMarginRisk * 0.72);
      candidates.push({
        decisionKey: `DEC-${row.channel}-${row.channel_sku}-BUYBOX`,
        category: 'buy_box',
        severity: 'high',
        title: safeToMatch ? 'Lost Buy Box (Margin-Safe Reprice Available)' : 'Lost Buy Box (Price Cut Blocked by Margin Floor)',
        rootCause: `Your price R${row.selling_price} trails Buy Box R${row.buy_box_price}; Safe Min Floor is R${econ.safeMinimumPrice}.`,
        actionType: safeToMatch ? 'reprice_buybox' : 'bundle_or_pause_ads',
        recommendedAction: safeToMatch
          ? `Match Buy Box at R${row.buy_box_price} (preserves ${targetEcon.netMarginPct}% net margin above ${row.min_margin_pct}% floor).`
          : `Do NOT cut below Safe Min R${econ.safeMinimumPrice}. Launch a 2-pack multipack or pause paid ads.`,
        expectedResult: `Recovers R${bbRec} 14d net margin without eroding unit profitability.`,
        ownerRole: 'Marketplace Manager',
        safetyBlockedPriceCut: !safeToMatch,
        suggestedTargetPrice: safeToMatch ? Number(row.buy_box_price) : econ.safeMinimumPrice,
        revRisk14d: Math.round(revRisk14d * 0.65),
        marginRisk14d: bbMarginRisk,
        recMargin14d: bbRec,
        confidence: 88,
        ruleTriggered: safeToMatch ? 'Buy Box Lost & Target >= Safe Min' : 'Buy Box Below Commercial Safety Floor',
        calculation: `Current R${row.selling_price} vs Buy Box R${row.buy_box_price} (Safe Min R${econ.safeMinimumPrice})`,
        rootCauseMetrics: [
          { label: 'Your Price', value: `R${row.selling_price}`, tone: 'warning' },
          { label: 'Buy Box Price', value: `R${row.buy_box_price}`, tone: 'critical' },
          { label: 'Safe Minimum', value: `R${econ.safeMinimumPrice}`, tone: 'neutral' },
        ],
      });
    }

    if (snap.daily_velocity > 0 && Number(snap.days_cover) < snap.lead_time_days) {
      const uncovered = Math.min(14, Math.max(1, Math.round(snap.lead_time_days - Number(snap.days_cover))));
      const sRev = Math.round(snap.daily_velocity * Number(row.selling_price) * uncovered);
      const sMargin = Math.round(snap.daily_velocity * positiveMargin * uncovered);
      const reorder = Math.max(25, Math.ceil(snap.daily_velocity * (snap.lead_time_days + 21) - snap.available_inventory));
      candidates.push({
        decisionKey: `DEC-${row.channel}-${row.channel_sku}-STOCKOUT`,
        category: 'stockout',
        severity: Number(snap.days_cover) <= 7 ? 'critical' : 'high',
        title: 'Stockout Risk',
        rootCause: `Available Inventory ${snap.available_inventory} (${snap.stock_on_hand} + ${snap.inbound_stock} inbound - ${snap.reserved_stock} reserved) = ${snap.days_cover}d cover vs ${snap.lead_time_days}d lead time.`,
        actionType: 'replenish_stock',
        recommendedAction: `Issue supplier PO for ${reorder} units immediately and throttle paid ads if cover < 5d.`,
        expectedResult: `Protects R${Math.round(sMargin * 0.78)} net margin across ${uncovered}d uncovered window.`,
        ownerRole: 'Inventory Manager',
        safetyBlockedPriceCut: false,
        suggestedReorderUnits: reorder,
        revRisk14d: sRev,
        marginRisk14d: sMargin,
        recMargin14d: Math.round(sMargin * 0.78),
        confidence: 89,
        ruleTriggered: `Days Cover (${snap.days_cover}d) < Lead Time (${snap.lead_time_days}d)`,
        calculation: `${uncovered}d × ${snap.daily_velocity}/day × R${positiveMargin} net profit`,
        rootCauseMetrics: [
          { label: 'Available Cover', value: `${snap.days_cover}d`, tone: 'critical' },
          { label: 'Lead Time', value: `${snap.lead_time_days}d`, tone: 'warning' },
          { label: 'Reorder Qty', value: `${reorder} units`, tone: 'neutral' },
        ],
      });
    }

    if (row.return_rate_pct > 6) {
      const retCost = Math.round(vel14d * (row.return_rate_pct / 100) * (Number(row.fulfillment_cost) + Number(row.shipping_cost) + positiveMargin));
      candidates.push({
        decisionKey: `DEC-${row.channel}-${row.channel_sku}-RETURNS`,
        category: 'returns',
        severity: row.return_rate_pct >= 10 ? 'critical' : 'high',
        title: 'Return Rate Spike (>6%)',
        rootCause: `Return rate ${row.return_rate_pct}% exceeds 6% commercial threshold.`,
        actionType: 'audit_returns',
        recommendedAction: 'Audit return codes, tighten spec sheet/packaging QA, and resolve top defect driver.',
        expectedResult: `Cuts 14d reverse-logistics exposure by R${Math.round(retCost * 0.65)}.`,
        ownerRole: 'Content Manager',
        safetyBlockedPriceCut: false,
        revRisk14d: Math.round(revRisk14d * (row.return_rate_pct / 100)),
        marginRisk14d: retCost,
        recMargin14d: Math.round(retCost * 0.65),
        returnExposure: retCost,
        confidence: 87,
        ruleTriggered: `Return Rate (${row.return_rate_pct}%) > 6%`,
        calculation: `14d expected returns × (fulfillment + shipping + unit margin) = R${retCost}`,
        rootCauseMetrics: [
          { label: 'Return Rate', value: `${row.return_rate_pct}%`, tone: 'critical' },
          { label: '14d Exposure', value: `R${retCost}`, tone: 'warning' },
          { label: 'Rating', value: `${row.review_rating}★`, tone: row.review_rating < 3.8 ? 'critical' : 'neutral' },
        ],
      });
    }

    if (snap.dispatch_sla_breach_pct > 4) {
      const slaMargin = Math.round(marginRisk14d * 0.4);
      const slaRec = Math.round(slaMargin * 0.8);
      candidates.push({
        decisionKey: `DEC-${row.channel}-${row.channel_sku}-SLA`,
        category: 'sla_breach',
        severity: 'high',
        title: 'Dispatch SLA Breach (>4%)',
        rootCause: `Late dispatch rate reached ${snap.dispatch_sla_breach_pct}% vs 4% marketplace threshold.`,
        actionType: 'resolve_sla',
        recommendedAction: 'Pre-pack top movers prior to courier cutoff and update handling lead time.',
        expectedResult: `Protects seller standing and R${slaRec} 14d net margin.`,
        ownerRole: 'Marketplace Manager',
        safetyBlockedPriceCut: false,
        revRisk14d: Math.round(revRisk14d * 0.4),
        marginRisk14d: slaMargin,
        recMargin14d: slaRec,
        confidence: 84,
        ruleTriggered: `Dispatch SLA Breach (${snap.dispatch_sla_breach_pct}%) > 4%`,
        calculation: `40% of 14d SKU margin exposed to order throttling = R${slaMargin}`,
        rootCauseMetrics: [
          { label: 'Late Dispatch', value: `${snap.dispatch_sla_breach_pct}%`, tone: 'critical' },
          { label: 'Max Allowed', value: '4.0%', tone: 'neutral' },
        ],
      });
    }

    if (row.channel === 'amazon_vendor' && (!snap.asn_compliance_ok || snap.chargeback_risk_amount > 0 || snap.po_fill_rate_pct < 90)) {
      const cb = Math.round(Number(snap.chargeback_risk_amount) || marginRisk14d * 0.5);
      candidates.push({
        decisionKey: `DEC-${row.channel}-${row.channel_sku}-VENDOR-ASN`,
        category: 'vendor_asn',
        severity: 'critical',
        title: 'Vendor ASN Non-Compliance & Chargeback Risk',
        rootCause: `PO fill rate ${snap.po_fill_rate_pct}% with EDI 856 ASN discrepancy creating R${cb} chargeback exposure.`,
        actionType: 'resolve_asn_po',
        recommendedAction: `Attach carrier POD, dispute chargeback in Vendor Central, and align EDI 856 ASN mapping.`,
        expectedResult: `Recovers R${Math.round(cb * 0.78)} in disputable vendor deductions.`,
        ownerRole: 'Vendor Operations Manager',
        safetyBlockedPriceCut: false,
        revRisk14d: cb,
        marginRisk14d: cb,
        recMargin14d: Math.round(cb * 0.78),
        confidence: 90,
        ruleTriggered: 'ASN Compliance Failed or PO Fill Rate < 90%',
        calculation: `Disputable Vendor Chargebacks = R${cb}`,
        rootCauseMetrics: [
          { label: 'PO Fill Rate', value: `${snap.po_fill_rate_pct}%`, tone: 'critical' },
          { label: 'Chargeback Risk', value: `R${cb}`, tone: 'critical' },
        ],
      });
    }

    if (Number(snap.days_cover) > 150 && snap.available_inventory > 0) {
      const excessUnits = Math.max(1, Math.round(snap.available_inventory - snap.daily_velocity * 90));
      const trapped = Math.round(excessUnits * Number(row.unit_cost));
      const storageFee = Math.round(excessUnits * 18);
      candidates.push({
        decisionKey: `DEC-${row.channel}-${row.channel_sku}-AGED`,
        category: 'aged_storage',
        severity: Number(snap.days_cover) > 240 ? 'critical' : 'high',
        title: 'Aged Inventory & Storage Fee Exposure (>150d Cover)',
        rootCause: `${snap.days_cover}d cover holds ${excessUnits} excess units above 90d threshold.`,
        actionType: 'liquidate_dead_stock',
        recommendedAction: `Bundle excess stock or rebalance to high-velocity channel while staying above Break-Even R${econ.breakEvenPrice}.`,
        expectedResult: `Unlocks R${trapped} trapped working capital and cuts R${storageFee}/mo storage fees.`,
        ownerRole: 'Inventory Manager',
        safetyBlockedPriceCut: false,
        revRisk14d: Math.round(storageFee * 0.5),
        marginRisk14d: storageFee,
        recMargin14d: Math.round(storageFee * 0.72),
        workingCapital: trapped,
        storageExposure: storageFee,
        confidence: 86,
        ruleTriggered: `Days Cover (${snap.days_cover}d) > 150d`,
        calculation: `${excessUnits} excess units × R${row.unit_cost} COGS = R${trapped} capital`,
        rootCauseMetrics: [
          { label: 'Days Cover', value: `${snap.days_cover}d`, tone: 'warning' },
          { label: 'Capital Trapped', value: `R${trapped}`, tone: 'warning' },
          { label: 'Storage Penalty', value: `R${storageFee}/mo`, tone: 'critical' },
        ],
      });
    }

    let skuMaxRev = 0;
    let skuMaxMargin = 0;
    let skuMaxRec = 0;

    for (const c of candidates) {
      activeDecisionKeys.add(c.decisionKey);
      skuMaxRev = Math.max(skuMaxRev, c.revRisk14d);
      skuMaxMargin = Math.max(skuMaxMargin, c.marginRisk14d);
      skuMaxRec = Math.max(skuMaxRec, c.recMargin14d);
      totalWorkingCapital += c.workingCapital ?? 0;
      totalStorageExposure += c.storageExposure ?? 0;
      totalReturnExposure += c.returnExposure ?? 0;
      generatedCount++;

      const { data: issue } = await adminClient
        .from('issues')
        .upsert(
          {
            workspace_id: workspaceId,
            decision_key: c.decisionKey,
            product_channel_id: row.id,
            channel: row.channel,
            sku: row.channel_sku,
            product_title: prod.title,
            category: c.category,
            severity: c.severity,
            title: c.title,
            root_cause: c.rootCause,
            root_cause_metrics: c.rootCauseMetrics,
            status: 'open',
          },
          { onConflict: 'workspace_id,decision_key' },
        )
        .select('id')
        .single();

      if (!issue) continue;

      const { data: rec } = await adminClient
        .from('recommendations')
        .upsert(
          {
            workspace_id: workspaceId,
            issue_id: issue.id,
            decision_key: c.decisionKey,
            channel: row.channel,
            sku: row.channel_sku,
            category: c.category,
            action_type: c.actionType,
            recommended_action: c.recommendedAction,
            expected_result: c.expectedResult,
            owner_role: c.ownerRole,
            due_date: todayDate,
            safety_blocked_price_cut: c.safetyBlockedPriceCut,
            suggested_target_price: c.suggestedTargetPrice ?? null,
            suggested_reorder_units: c.suggestedReorderUnits ?? null,
            unit_economics: econ,
            estimated_revenue_at_risk_14d: c.revRisk14d,
            estimated_net_margin_risk_14d: c.marginRisk14d,
            estimated_recoverable_margin_14d: c.recMargin14d,
            working_capital_trapped: c.workingCapital ?? 0,
            storage_fee_exposure: c.storageExposure ?? 0,
            return_cost_exposure_14d: c.returnExposure ?? 0,
            confidence_score: c.confidence,
            priority_score: c.recMargin14d,
          },
          { onConflict: 'workspace_id,decision_key' },
        )
        .select('id')
        .single();

      if (!rec) continue;

      await adminClient.from('trust_audits').upsert(
        {
          workspace_id: workspaceId,
          recommendation_id: rec.id,
          data_used: `Price R${row.selling_price}, Cost R${row.unit_cost}, Stock ${snap.available_inventory} avail, Velocity ${snap.daily_velocity}/d`,
          rule_triggered: c.ruleTriggered,
          calculation: c.calculation,
          confidence_basis: `${c.confidence}% — Calculated from live Supabase catalog & inventory snapshot`,
          if_do_nothing: `14d margin exposure of R${c.marginRisk14d}`,
          if_act: c.expectedResult,
        },
        { onConflict: 'recommendation_id' },
      );

      const playbook = buildEdgePlaybook(
        c.category,
        row.channel,
        row.channel_sku,
        snap.available_inventory,
        c.suggestedReorderUnits,
        c.suggestedTargetPrice,
      );

      const taskCode = `TSK-${c.decisionKey.replace(/^DEC-/, '')}`;
      await adminClient.from('tasks').upsert(
        {
          workspace_id: workspaceId,
          issue_id: issue.id,
          recommendation_id: rec.id,
          task_code: taskCode,
          channel: row.channel,
          sku: row.channel_sku,
          product_title: prod.title,
          category: c.category,
          priority: c.severity,
          assigned_role: c.ownerRole,
          due_date: todayDate,
          playbook,
        },
        { onConflict: 'workspace_id,task_code' },
      );
    }

    total14dRevRisk += skuMaxRev;
    total14dMarginRisk += skuMaxMargin;
    totalRecoverableMargin += skuMaxRec;
  }

  // Auto-verify implemented recommendations that are no longer broken
  const { data: implementedRecs } = await adminClient
    .from('recommendations')
    .select('id, decision_key, estimated_recoverable_margin_14d, verified_revenue_recovered')
    .eq('workspace_id', workspaceId)
    .eq('lifecycle_status', 'implemented');

  for (const imp of implementedRecs ?? []) {
    if (!activeDecisionKeys.has(imp.decision_key)) {
      const recovered = Number(imp.verified_revenue_recovered) > 0
        ? Number(imp.verified_revenue_recovered)
        : Number(imp.estimated_recoverable_margin_14d);

      await adminClient
        .from('recommendations')
        .update({
          lifecycle_status: 'verified',
          verified_at: nowIso,
          verified_revenue_recovered: recovered,
        })
        .eq('id', imp.id);

      await adminClient.from('recommendation_feedback').insert({
        workspace_id: workspaceId,
        recommendation_id: imp.id,
        outcome: 'verified',
        verified_revenue_recovered: recovered,
        issue_validation_status: 'verified_fixed',
        issue_validation_detail: 'Auto-verified: updated marketplace upload resolved condition.',
      });
    }
  }

  await adminClient.from('revenue_risk_analysis').upsert(
    {
      workspace_id: workspaceId,
      channel: 'all',
      analysis_date: todayDate,
      revenue_at_risk_14d: total14dRevRisk,
      net_margin_risk_14d: total14dMarginRisk,
      working_capital_trapped: totalWorkingCapital,
      storage_fee_exposure: totalStorageExposure,
      return_cost_exposure_14d: totalReturnExposure,
    },
    { onConflict: 'workspace_id,channel,analysis_date' },
  );

  await adminClient.from('revenue_recovery_analysis').upsert(
    {
      workspace_id: workspaceId,
      analysis_date: todayDate,
      recoverable_margin_14d: totalRecoverableMargin,
    },
    { onConflict: 'workspace_id,analysis_date' },
  );

  return {
    generatedCount,
    total14dRevRisk,
    total14dMarginRisk,
    totalRecoverableMargin,
    totalWorkingCapital,
    totalStorageExposure,
    totalReturnExposure,
  };
}
