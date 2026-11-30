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

type SlotOwnershipKind = 'products' | 'inventory' | 'orders' | 'pricing' | 'vendor_edi';

function getSlotOwnershipKind(slotId: string): SlotOwnershipKind {
  if (
    slotId.endsWith('_products') ||
    slotId === 'takealot_offers' ||
    slotId === 'amazon_listings'
  ) {
    return 'products';
  }
  if (slotId.endsWith('_inventory') || slotId === 'amazon_fba_inventory') {
    return 'inventory';
  }
  if (slotId.endsWith('_orders') || slotId === 'takealot_sales') {
    return 'orders';
  }
  if (slotId === 'amazon_pricing') {
    return 'pricing';
  }
  return 'vendor_edi';
}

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

function parseOptionalNum(v: unknown): number | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (typeof v === 'string') {
    const cleaned = v.replace(/[R$€£,\s%]/g, '').trim();
    if (!cleaned) return undefined;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

function parseOptionalBool(v: unknown): boolean | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase();
    if (!s) return undefined;
    if (['true', '1', 'yes', 'y', 'active', 'buyable', 'ok', 'compliant', 'passed'].includes(s)) return true;
    if (['false', '0', 'no', 'n', 'missing', 'fail', 'failed', 'non_buyable', 'non-buyable'].includes(s)) return false;
  }
  return undefined;
}

function parseListingStatus(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  const raw = String(v).trim().toLowerCase();
  if (!raw) return undefined;
  if (raw === 'buyable' || raw === 'published' || raw === 'enabled') return 'active';
  if (raw === 'non-buyable' || raw === 'not_buyable' || raw === 'not buyable' || raw === 'inactive') return 'non_buyable';
  if (raw === 'oos' || raw === 'out of stock') return 'out_of_stock';
  if (['active', 'non_buyable', 'suppressed', 'draft', 'out_of_stock'].includes(raw)) {
    return raw;
  }
  return undefined;
}

function parseImageCount(v: unknown): number | undefined {
  const num = parseOptionalNum(v);
  if (num !== undefined) return Math.max(0, Math.round(num));
  if (typeof v === 'string') {
    const parts = v.split(/[|,;]/).map((s) => s.trim()).filter(Boolean);
    if (parts.length > 0) return parts.length;
  }
  return undefined;
}

function normalizeMatchKey(title: string): string {
  const key = title
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\b(the|and|for|with|set|kit|pro|digital|stainless|black|white)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return key || title.toLowerCase().trim() || 'sku';
}

function buildNormalizedRow(row: Record<string, unknown>): Record<string, unknown> {
  const map: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(row)) {
    const normKey = k.trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (normKey) map[normKey] = val;
  }
  return map;
}

function pickFromNorm(normRow: Record<string, unknown>, ...keys: string[]): unknown {
  for (const k of keys) {
    const v = normRow[k];
    if (v !== undefined && v !== null && String(v).trim() !== '') return v;
  }
  return undefined;
}

export function calculateUnitEconomics(
  row: {
    selling_price: number;
    unit_cost: number;
    marketplace_fee_pct: number;
    fulfillment_cost: number;
    shipping_cost: number;
    vat_rate_pct: number;
    ad_cost_per_unit: number;
    min_margin_pct: number;
  },
  overridePrice?: number,
) {
  const evaluatedPrice = Math.max(0.01, overridePrice ?? row.selling_price);
  const commission = Number((evaluatedPrice * (row.marketplace_fee_pct / 100)).toFixed(2));
  const vatFrac = row.vat_rate_pct > 0 ? row.vat_rate_pct / (100 + row.vat_rate_pct) : 0;
  const vatAmount = Number((evaluatedPrice * vatFrac).toFixed(2));
  const fixed = row.unit_cost + row.fulfillment_cost + row.shipping_cost + row.ad_cost_per_unit;
  const netUnitProfit = Number((evaluatedPrice - fixed - commission - vatAmount).toFixed(2));
  const netMarginPct = Number(((netUnitProfit / evaluatedPrice) * 100).toFixed(1));
  const breakEvenPrice = Math.ceil(fixed / Math.max(0.05, 1 - row.marketplace_fee_pct / 100 - vatFrac));
  const safeMinimumPrice = Math.ceil(
    fixed / Math.max(0.05, 1 - row.marketplace_fee_pct / 100 - vatFrac - row.min_margin_pct / 100),
  );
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

interface ExistingProductRow {
  id: string;
  master_sku: string;
  normalized_match_key: string;
  title: string;
  category: string;
  collection: string;
  brand: string | null;
  gtin_barcode: string | null;
  base_unit_cost: number;
}

interface ExistingProductChannelRow {
  id: string;
  product_id: string;
  channel: MarketplaceChannel;
  channel_sku: string;
  selling_price: number;
  unit_cost: number;
  marketplace_fee_pct: number;
  fulfillment_cost: number;
  shipping_cost: number;
  vat_rate_pct: number;
  ad_cost_per_unit: number;
  min_margin_pct: number;
  msrp: number;
  buy_box_price: number | null;
  buy_box_owned: boolean;
  listing_status: string;
  image_count: number;
  title_length: number;
  has_brand_attribute: boolean;
  has_barcode_gtin: boolean;
  attribute_completion_pct: number;
  category_compliant: boolean;
  description_chars: number;
  review_rating: number;
  return_rate_pct: number;
}

interface ExistingSnapshotRow {
  id: string;
  product_channel_id: string;
  stock_on_hand: number;
  reserved_stock: number;
  inbound_stock: number;
  recommended_reorder_qty: number;
  lead_time_days: number;
  daily_velocity: number;
  velocity_change_14d_pct: number;
  units_sold_30d: number;
  po_fill_rate_pct: number;
  asn_compliance_ok: boolean;
  chargeback_risk_amount: number;
  dispatch_sla_breach_pct: number;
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

  const { error: procStartErr } = await adminClient
    .from('marketplace_uploads')
    .update({ processing_status: 'processing' })
    .eq('id', uploadId)
    .eq('workspace_id', workspaceId);
  if (procStartErr) throw procStartErr;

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
    const todayDate = nowIso.slice(0, 10);
    const slotKind = getSlotOwnershipKind(slotId);

    // Preload existing workspace catalog and snapshots so unowned/absent fields are preserved cleanly
    const [existingProdsRes, existingChannelsRes, existingSnapsRes] = await Promise.all([
      adminClient
        .from('products')
        .select('id, master_sku, normalized_match_key, title, category, collection, brand, gtin_barcode, base_unit_cost')
        .eq('workspace_id', workspaceId),
      adminClient
        .from('product_channels')
        .select(
          'id, product_id, channel, channel_sku, selling_price, unit_cost, marketplace_fee_pct, fulfillment_cost, shipping_cost, vat_rate_pct, ad_cost_per_unit, min_margin_pct, msrp, buy_box_price, buy_box_owned, listing_status, image_count, title_length, has_brand_attribute, has_barcode_gtin, attribute_completion_pct, category_compliant, description_chars, review_rating, return_rate_pct',
        )
        .eq('workspace_id', workspaceId)
        .eq('channel', channel),
      adminClient
        .from('inventory_snapshots')
        .select(
          'id, product_channel_id, stock_on_hand, reserved_stock, inbound_stock, recommended_reorder_qty, lead_time_days, daily_velocity, velocity_change_14d_pct, units_sold_30d, po_fill_rate_pct, asn_compliance_ok, chargeback_risk_amount, dispatch_sla_breach_pct',
        )
        .eq('workspace_id', workspaceId)
        .eq('is_current', true),
    ]);

    if (existingProdsRes.error) throw existingProdsRes.error;
    if (existingChannelsRes.error) throw existingChannelsRes.error;
    if (existingSnapsRes.error) throw existingSnapsRes.error;

    const productBySku = new Map<string, ExistingProductRow>();
    for (const p of existingProdsRes.data ?? []) {
      productBySku.set(String(p.master_sku), p as ExistingProductRow);
    }

    const channelBySku = new Map<string, ExistingProductChannelRow>();
    for (const pc of existingChannelsRes.data ?? []) {
      channelBySku.set(String(pc.channel_sku), pc as ExistingProductChannelRow);
    }

    const snapByChannelId = new Map<string, ExistingSnapshotRow>();
    for (const s of existingSnapsRes.data ?? []) {
      snapByChannelId.set(String(s.product_channel_id), s as ExistingSnapshotRow);
    }

    // Track aggregated daily sales per (product_channel_id, sale_date) for Orders/Sales slots
    const salesAggMap = new Map<
      string,
      { product_channel_id: string; sale_date: string; units_sold: number; gross_revenue: number; returned_units: number }
    >();
    const orderVelocityAgg = new Map<
      string,
      { unitsFromLines: number; hasLineQty: boolean }
    >();

    // First pass for line-level order aggregation if order_id + quantity rows appear multiple times
    if (slotKind === 'orders') {
      for (const raw of rawRows) {
        const norm = buildNormalizedRow(raw);
        const skuVal = pickFromNorm(norm, 'sku', 'seller_sku', 'tsin', 'asin', 'variant_sku', 'product_id');
        if (!skuVal) continue;
        const sku = String(skuVal).trim();
        const orderIdRaw = pickFromNorm(norm, 'order_id', 'external_order_id');
        const lineQty = parseOptionalNum(pickFromNorm(norm, 'order_qty', 'quantity', 'units'));
        if (orderIdRaw && lineQty !== undefined) {
          const prev = orderVelocityAgg.get(sku) ?? { unitsFromLines: 0, hasLineQty: false };
          prev.unitsFromLines += Math.max(0, Math.round(lineQty));
          prev.hasLineQty = true;
          orderVelocityAgg.set(sku, prev);
        }
      }
    }

    let importedCount = 0;

    for (let idx = 0; idx < rawRows.length; idx++) {
      const norm = buildNormalizedRow(rawRows[idx]);
      const skuRaw = pickFromNorm(norm, 'sku', 'seller_sku', 'tsin', 'asin', 'variant_sku', 'product_id');
      if (!skuRaw) {
        throw new Error(`Row ${idx + 2} is missing a required SKU column (sku, seller_sku, tsin, asin, variant_sku, or product_id).`);
      }
      const sku = String(skuRaw).trim();
      if (!sku) {
        throw new Error(`Row ${idx + 2} contains an empty SKU value.`);
      }
      importedCount++;

      // Extract strictly optional parsed values (undefined when absent in CSV)
      const rawTitle = pickFromNorm(norm, 'title', 'product_title', 'name', 'product_name', 'item_name');
      const rawCategory = pickFromNorm(norm, 'category', 'department', 'product_type', 'vertical');
      const rawCollection = pickFromNorm(norm, 'collection', 'merch_collection', 'storefront_collection');
      const rawBrand = pickFromNorm(norm, 'brand', 'brand_name');
      const rawGtin = pickFromNorm(norm, 'gtin_barcode', 'gtin', 'barcode', 'ean', 'upc');
      const rawDescChars = parseOptionalNum(pickFromNorm(norm, 'description_chars'));
      const rawDescText = pickFromNorm(norm, 'description', 'body_html', 'description_html', 'product_description');
      const descriptionChars =
        rawDescChars !== undefined
          ? Math.max(0, Math.round(rawDescChars))
          : rawDescText !== undefined
            ? String(rawDescText).trim().length
            : undefined;

      const sellingPriceRaw = parseOptionalNum(pickFromNorm(norm, 'selling_price', 'price', 'offer_price', 'retail_price'));
      const sellingPrice = sellingPriceRaw !== undefined && sellingPriceRaw > 0 ? sellingPriceRaw : undefined;
      const msrpRaw = parseOptionalNum(pickFromNorm(norm, 'msrp', 'rrp', 'list_price'));
      const unitCostRaw = parseOptionalNum(pickFromNorm(norm, 'unit_cost', 'cost', 'cost_price', 'cogs', 'landed_cost'));
      const feePctRaw = parseOptionalNum(pickFromNorm(norm, 'marketplace_fee_pct', 'fee_pct', 'commission_pct'));
      const fulfillmentCostRaw = parseOptionalNum(pickFromNorm(norm, 'fulfillment_cost', 'pick_pack_cost'));
      const shippingCostRaw = parseOptionalNum(pickFromNorm(norm, 'shipping_cost', 'courier_cost'));
      const vatRatePctRaw = parseOptionalNum(pickFromNorm(norm, 'vat_rate_pct', 'vat_pct'));
      const adCostRaw = parseOptionalNum(pickFromNorm(norm, 'ad_cost_per_unit', 'ad_cost'));
      const minMarginPctRaw = parseOptionalNum(pickFromNorm(norm, 'min_margin_pct', 'margin_floor_pct'));

      const buyBoxRaw = parseOptionalNum(pickFromNorm(norm, 'buy_box_price', 'buybox_price', 'competitor_price', 'lowest_offer'));
      const buyBoxOwnedRaw = parseOptionalBool(pickFromNorm(norm, 'buy_box_owned', 'owns_buy_box', 'buybox_won'));
      const listingStatus = parseListingStatus(pickFromNorm(norm, 'listing_status', 'offer_status', 'status', 'state'));
      const imageCount = parseImageCount(pickFromNorm(norm, 'image_count', 'images', 'num_images'));
      const hasBrandRaw = parseOptionalBool(pickFromNorm(norm, 'has_brand_attribute', 'has_brand', 'brand_ok'));
      const hasBarcodeRaw = parseOptionalBool(pickFromNorm(norm, 'has_barcode_gtin', 'has_gtin', 'has_ean', 'barcode_ok'));
      const attrPctRaw = parseOptionalNum(pickFromNorm(norm, 'attribute_completion_pct', 'completeness_pct'));
      const categoryCompliantRaw = parseOptionalBool(pickFromNorm(norm, 'category_compliant', 'compliance_ok'));

      const stockOnHandRaw = parseOptionalNum(pickFromNorm(norm, 'stock_on_hand', 'stock', 'current_stock', 'inventory', 'qty', 'available'));
      const reservedStockRaw = parseOptionalNum(pickFromNorm(norm, 'reserved_stock', 'reserved'));
      const inboundStockRaw = parseOptionalNum(pickFromNorm(norm, 'inbound_stock', 'inbound', 'on_order', 'po_qty'));
      const leadTimeDaysRaw = parseOptionalNum(pickFromNorm(norm, 'lead_time_days', 'lead_time', 'replenishment_days'));
      const reorderQtyRaw = parseOptionalNum(pickFromNorm(norm, 'recommended_reorder_qty', 'reorder_qty'));

      const dailyVelocityRaw = parseOptionalNum(pickFromNorm(norm, 'daily_velocity', 'velocity', 'avg_daily_sales', 'units_per_day'));
      const unitsSold30dRaw = parseOptionalNum(pickFromNorm(norm, 'units_sold_30d', 'sales_30d', 'monthly_units', 'orders_30d'));
      const velocityChangeRaw = parseOptionalNum(pickFromNorm(norm, 'velocity_change_14d_pct', 'velocity_change'));
      const returnRateRaw = parseOptionalNum(pickFromNorm(norm, 'return_rate_pct', 'returns_pct', 'return_rate'));
      const reviewRatingRaw = parseOptionalNum(pickFromNorm(norm, 'review_rating', 'rating'));
      const dispatchSlaRaw = parseOptionalNum(pickFromNorm(norm, 'dispatch_sla_breach_pct', 'late_dispatch_pct'));

      const poFillRateRaw = parseOptionalNum(pickFromNorm(norm, 'po_fill_rate_pct', 'fill_rate_pct'));
      const asnCompliantRaw = parseOptionalBool(pickFromNorm(norm, 'asn_compliance_ok', 'asn_ok'));
      const chargebackRiskRaw = parseOptionalNum(pickFromNorm(norm, 'chargeback_risk_amount', 'chargeback_risk'));

      // Ownership flags per slot type
      const ownsCatalogMetadata = slotKind === 'products' || slotKind === 'vendor_edi';
      const ownsPricing = slotKind === 'products' || slotKind === 'pricing' || slotKind === 'vendor_edi';
      const ownsInventory = slotKind === 'inventory' || slotKind === 'vendor_edi';
      const ownsOrders = slotKind === 'orders' || slotKind === 'vendor_edi';

      // 1. Upsert or selectively update `products`
      let existingProd = productBySku.get(sku);
      if (!existingProd) {
        const initTitle = ownsCatalogMetadata && rawTitle ? String(rawTitle).trim() : sku;
        const initCategory = ownsCatalogMetadata && rawCategory ? String(rawCategory).trim() : 'General';
        const initCollection = ownsCatalogMetadata && rawCollection ? String(rawCollection).trim() : 'Catalog';
        const initBrand = ownsCatalogMetadata && rawBrand ? String(rawBrand).trim() : null;
        const initGtin = ownsCatalogMetadata && rawGtin ? String(rawGtin).trim() : null;
        const initCost = (ownsInventory || ownsPricing) && unitCostRaw !== undefined ? Math.max(0, unitCostRaw) : 0;

        const { data: insertedProd, error: prodInsErr } = await adminClient
          .from('products')
          .insert({
            workspace_id: workspaceId,
            master_sku: sku,
            normalized_match_key: normalizeMatchKey(initTitle),
            title: initTitle,
            category: initCategory,
            collection: initCollection,
            brand: initBrand,
            gtin_barcode: initGtin,
            base_unit_cost: initCost,
          })
          .select('id, master_sku, normalized_match_key, title, category, collection, brand, gtin_barcode, base_unit_cost')
          .single();
        if (prodInsErr || !insertedProd) throw prodInsErr ?? new Error(`Failed to insert product ${sku}`);
        existingProd = insertedProd as ExistingProductRow;
        productBySku.set(sku, existingProd);
      } else {
        const prodPatch: Record<string, unknown> = {};
        if (ownsCatalogMetadata) {
          if (rawTitle !== undefined) {
            const nextTitle = String(rawTitle).trim();
            if (nextTitle) {
              prodPatch.title = nextTitle;
              prodPatch.normalized_match_key = normalizeMatchKey(nextTitle);
            }
          }
          if (rawCategory !== undefined) prodPatch.category = String(rawCategory).trim();
          if (rawCollection !== undefined) prodPatch.collection = String(rawCollection).trim();
          if (rawBrand !== undefined) prodPatch.brand = String(rawBrand).trim();
          if (rawGtin !== undefined) prodPatch.gtin_barcode = String(rawGtin).trim();
        }
        if ((ownsInventory || ownsPricing) && unitCostRaw !== undefined) {
          prodPatch.base_unit_cost = Math.max(0, unitCostRaw);
        }
        if (Object.keys(prodPatch).length > 0) {
          const { data: updatedProd, error: prodUpdErr } = await adminClient
            .from('products')
            .update(prodPatch)
            .eq('id', existingProd.id)
            .eq('workspace_id', workspaceId)
            .select('id, master_sku, normalized_match_key, title, category, collection, brand, gtin_barcode, base_unit_cost')
            .single();
          if (prodUpdErr || !updatedProd) throw prodUpdErr ?? new Error(`Failed to update product ${sku}`);
          existingProd = updatedProd as ExistingProductRow;
          productBySku.set(sku, existingProd);
        }
      }

      // 2. Insert or selectively update `product_channels`
      let existingPc = channelBySku.get(sku);
      if (!existingPc) {
        // DB requires selling_price > 0. Use 1 with msrp = 0 only as unpriced placeholder when price was absent.
        const hasExplicitPrice =
          (ownsPricing || (slotKind === 'inventory' && sellingPrice !== undefined)) && sellingPrice !== undefined;
        const initPrice = hasExplicitPrice ? sellingPrice! : 1;
        const initMsrp =
          hasExplicitPrice
            ? Math.max(initPrice, msrpRaw ?? initPrice)
            : msrpRaw !== undefined && ownsPricing
              ? Math.max(0, msrpRaw)
              : 0;
        const initUnitCost =
          (ownsInventory || ownsPricing) && unitCostRaw !== undefined ? Math.max(0, unitCostRaw) : 0;
        const initTitleLen = ownsCatalogMetadata && rawTitle ? String(rawTitle).trim().length : sku.length;
        const initBuyBoxPrice = ownsPricing && buyBoxRaw !== undefined ? Math.max(0.01, buyBoxRaw) : null;
        const initBuyBoxOwned =
          ownsPricing && buyBoxOwnedRaw !== undefined
            ? buyBoxOwnedRaw
            : initBuyBoxPrice !== null && hasExplicitPrice
              ? initPrice <= initBuyBoxPrice * 1.01
              : true;

        const { data: insertedPc, error: pcInsErr } = await adminClient
          .from('product_channels')
          .insert({
            workspace_id: workspaceId,
            product_id: existingProd.id,
            channel,
            channel_sku: sku,
            source_origin: fileFormat === 'json' ? 'json_upload' : 'csv_upload',
            selling_price: initPrice,
            unit_cost: initUnitCost,
            marketplace_fee_pct:
              ownsPricing && feePctRaw !== undefined ? Math.min(100, Math.max(0, feePctRaw)) : CHANNEL_DEFAULT_FEE[channel],
            fulfillment_cost: ownsPricing && fulfillmentCostRaw !== undefined ? Math.max(0, fulfillmentCostRaw) : 0,
            shipping_cost: ownsPricing && shippingCostRaw !== undefined ? Math.max(0, shippingCostRaw) : 0,
            vat_rate_pct: ownsPricing && vatRatePctRaw !== undefined ? Math.min(50, Math.max(0, vatRatePctRaw)) : 15,
            ad_cost_per_unit: ownsPricing && adCostRaw !== undefined ? Math.max(0, adCostRaw) : 0,
            min_margin_pct: ownsPricing && minMarginPctRaw !== undefined ? Math.min(90, Math.max(0, minMarginPctRaw)) : 10,
            msrp: initMsrp,
            buy_box_price: initBuyBoxPrice,
            buy_box_owned: initBuyBoxOwned,
            listing_status: ownsCatalogMetadata && listingStatus ? listingStatus : 'active',
            image_count: ownsCatalogMetadata && imageCount !== undefined ? imageCount : 5,
            title_length: initTitleLen,
            has_brand_attribute:
              ownsCatalogMetadata && hasBrandRaw !== undefined
                ? hasBrandRaw
                : ownsCatalogMetadata && rawBrand !== undefined
                  ? true
                  : true,
            has_barcode_gtin:
              ownsCatalogMetadata && hasBarcodeRaw !== undefined
                ? hasBarcodeRaw
                : ownsCatalogMetadata && rawGtin !== undefined
                  ? true
                  : true,
            attribute_completion_pct:
              ownsCatalogMetadata && attrPctRaw !== undefined ? Math.min(100, Math.max(0, Math.round(attrPctRaw))) : 100,
            category_compliant:
              ownsCatalogMetadata && categoryCompliantRaw !== undefined ? categoryCompliantRaw : true,
            description_chars: ownsCatalogMetadata && descriptionChars !== undefined ? descriptionChars : 400,
            review_rating:
              ownsOrders && reviewRatingRaw !== undefined ? Math.min(5, Math.max(1, reviewRatingRaw)) : 4.5,
            return_rate_pct:
              ownsOrders && returnRateRaw !== undefined ? Math.min(100, Math.max(0, returnRateRaw)) : 0,
            last_upload_id: uploadId,
            last_synced_at: nowIso,
          })
          .select(
            'id, product_id, channel, channel_sku, selling_price, unit_cost, marketplace_fee_pct, fulfillment_cost, shipping_cost, vat_rate_pct, ad_cost_per_unit, min_margin_pct, msrp, buy_box_price, buy_box_owned, listing_status, image_count, title_length, has_brand_attribute, has_barcode_gtin, attribute_completion_pct, category_compliant, description_chars, review_rating, return_rate_pct',
          )
          .single();
        if (pcInsErr || !insertedPc) throw pcInsErr ?? new Error(`Failed to insert product_channel ${sku}`);
        existingPc = insertedPc as ExistingProductChannelRow;
        channelBySku.set(sku, existingPc);
      } else {
        const pcPatch: Record<string, unknown> = {
          source_origin: fileFormat === 'json' ? 'json_upload' : 'csv_upload',
          last_upload_id: uploadId,
          last_synced_at: nowIso,
        };

        if (ownsCatalogMetadata) {
          if (rawTitle !== undefined) pcPatch.title_length = String(rawTitle).trim().length;
          if (listingStatus !== undefined) pcPatch.listing_status = listingStatus;
          if (imageCount !== undefined) pcPatch.image_count = imageCount;
          if (descriptionChars !== undefined) pcPatch.description_chars = descriptionChars;
          if (hasBrandRaw !== undefined) pcPatch.has_brand_attribute = hasBrandRaw;
          else if (rawBrand !== undefined) pcPatch.has_brand_attribute = true;
          if (hasBarcodeRaw !== undefined) pcPatch.has_barcode_gtin = hasBarcodeRaw;
          else if (rawGtin !== undefined) pcPatch.has_barcode_gtin = true;
          if (attrPctRaw !== undefined) {
            pcPatch.attribute_completion_pct = Math.min(100, Math.max(0, Math.round(attrPctRaw)));
          }
          if (categoryCompliantRaw !== undefined) pcPatch.category_compliant = categoryCompliantRaw;
        }

        if (ownsPricing || (slotKind === 'inventory' && sellingPrice !== undefined)) {
          if (sellingPrice !== undefined) {
            pcPatch.selling_price = sellingPrice;
            if (msrpRaw === undefined && Number(existingPc.msrp) === 0) {
              pcPatch.msrp = sellingPrice;
            }
          }
        }

        if (ownsPricing) {
          if (msrpRaw !== undefined) {
            const effPrice = sellingPrice ?? Number(existingPc.selling_price);
            pcPatch.msrp = Math.max(effPrice, msrpRaw);
          }
          if (buyBoxRaw !== undefined) pcPatch.buy_box_price = Math.max(0.01, buyBoxRaw);
          if (buyBoxOwnedRaw !== undefined) {
            pcPatch.buy_box_owned = buyBoxOwnedRaw;
          } else if (buyBoxRaw !== undefined) {
            const effPrice = sellingPrice ?? Number(existingPc.selling_price);
            if (effPrice > 1 || Number(existingPc.msrp) > 0) {
              pcPatch.buy_box_owned = effPrice <= buyBoxRaw * 1.01;
            }
          }
          if (feePctRaw !== undefined) pcPatch.marketplace_fee_pct = Math.min(100, Math.max(0, feePctRaw));
          if (fulfillmentCostRaw !== undefined) pcPatch.fulfillment_cost = Math.max(0, fulfillmentCostRaw);
          if (shippingCostRaw !== undefined) pcPatch.shipping_cost = Math.max(0, shippingCostRaw);
          if (vatRatePctRaw !== undefined) pcPatch.vat_rate_pct = Math.min(50, Math.max(0, vatRatePctRaw));
          if (adCostRaw !== undefined) pcPatch.ad_cost_per_unit = Math.max(0, adCostRaw);
          if (minMarginPctRaw !== undefined) pcPatch.min_margin_pct = Math.min(90, Math.max(0, minMarginPctRaw));
        }

        if ((ownsInventory || ownsPricing) && unitCostRaw !== undefined) {
          pcPatch.unit_cost = Math.max(0, unitCostRaw);
        }

        if (ownsOrders) {
          if (returnRateRaw !== undefined) pcPatch.return_rate_pct = Math.min(100, Math.max(0, returnRateRaw));
          if (reviewRatingRaw !== undefined) pcPatch.review_rating = Math.min(5, Math.max(1, reviewRatingRaw));
        }

        const { data: updatedPc, error: pcUpdErr } = await adminClient
          .from('product_channels')
          .update(pcPatch)
          .eq('id', existingPc.id)
          .eq('workspace_id', workspaceId)
          .select(
            'id, product_id, channel, channel_sku, selling_price, unit_cost, marketplace_fee_pct, fulfillment_cost, shipping_cost, vat_rate_pct, ad_cost_per_unit, min_margin_pct, msrp, buy_box_price, buy_box_owned, listing_status, image_count, title_length, has_brand_attribute, has_barcode_gtin, attribute_completion_pct, category_compliant, description_chars, review_rating, return_rate_pct',
          )
          .single();
        if (pcUpdErr || !updatedPc) throw pcUpdErr ?? new Error(`Failed to update product_channel ${sku}`);
        existingPc = updatedPc as ExistingProductChannelRow;
        channelBySku.set(sku, existingPc);
      }

      // 3. Preserve or selectively update `inventory_snapshots`
      const existingSnap = snapByChannelId.get(existingPc.id);
      const shouldWriteSnapshot = !existingSnap || ownsInventory || ownsOrders;

      if (shouldWriteSnapshot) {
        const nextSnap = {
          stock_on_hand: existingSnap ? Number(existingSnap.stock_on_hand) : 0,
          reserved_stock: existingSnap ? Number(existingSnap.reserved_stock) : 0,
          inbound_stock: existingSnap ? Number(existingSnap.inbound_stock) : 0,
          recommended_reorder_qty: existingSnap ? Number(existingSnap.recommended_reorder_qty) : 0,
          lead_time_days: existingSnap ? Math.max(1, Number(existingSnap.lead_time_days)) : 14,
          daily_velocity: existingSnap ? Number(existingSnap.daily_velocity) : 0,
          velocity_change_14d_pct: existingSnap ? Number(existingSnap.velocity_change_14d_pct) : 0,
          units_sold_30d: existingSnap ? Number(existingSnap.units_sold_30d) : 0,
          po_fill_rate_pct: existingSnap ? Number(existingSnap.po_fill_rate_pct) : 96,
          asn_compliance_ok: existingSnap ? Boolean(existingSnap.asn_compliance_ok) : true,
          chargeback_risk_amount: existingSnap ? Number(existingSnap.chargeback_risk_amount) : 0,
          dispatch_sla_breach_pct: existingSnap ? Number(existingSnap.dispatch_sla_breach_pct) : 0,
        };

        if (ownsInventory) {
          if (stockOnHandRaw !== undefined) nextSnap.stock_on_hand = Math.max(0, Math.round(stockOnHandRaw));
          if (reservedStockRaw !== undefined) nextSnap.reserved_stock = Math.max(0, Math.round(reservedStockRaw));
          if (inboundStockRaw !== undefined) nextSnap.inbound_stock = Math.max(0, Math.round(inboundStockRaw));
          if (leadTimeDaysRaw !== undefined) nextSnap.lead_time_days = Math.max(1, Math.round(leadTimeDaysRaw));
          if (reorderQtyRaw !== undefined) {
            nextSnap.recommended_reorder_qty = Math.max(0, Math.round(reorderQtyRaw));
          }
        }

        if (ownsOrders) {
          const lineAgg = orderVelocityAgg.get(sku);
          if (dailyVelocityRaw !== undefined) {
            nextSnap.daily_velocity = Math.max(0, Number(dailyVelocityRaw.toFixed(2)));
            nextSnap.units_sold_30d =
              unitsSold30dRaw !== undefined
                ? Math.max(0, Math.round(unitsSold30dRaw))
                : Math.round(nextSnap.daily_velocity * 30);
          } else if (unitsSold30dRaw !== undefined) {
            nextSnap.units_sold_30d = Math.max(0, Math.round(unitsSold30dRaw));
            nextSnap.daily_velocity = Number((nextSnap.units_sold_30d / 30).toFixed(2));
          } else if (lineAgg?.hasLineQty && lineAgg.unitsFromLines > 0) {
            nextSnap.units_sold_30d = lineAgg.unitsFromLines;
            nextSnap.daily_velocity = Number((lineAgg.unitsFromLines / 30).toFixed(2));
          }
          if (velocityChangeRaw !== undefined) {
            nextSnap.velocity_change_14d_pct = Number(velocityChangeRaw.toFixed(2));
          }
          if (dispatchSlaRaw !== undefined) {
            nextSnap.dispatch_sla_breach_pct = Math.min(100, Math.max(0, Number(dispatchSlaRaw.toFixed(2))));
          }
        }

        if (slotKind === 'vendor_edi') {
          if (poFillRateRaw !== undefined) nextSnap.po_fill_rate_pct = Math.min(100, Math.max(0, poFillRateRaw));
          if (asnCompliantRaw !== undefined) nextSnap.asn_compliance_ok = asnCompliantRaw;
          if (chargebackRiskRaw !== undefined) nextSnap.chargeback_risk_amount = Math.max(0, chargebackRiskRaw);
        }

        // Only replace snapshot row if we didn't have one yet or owned values actually changed
        const changed =
          !existingSnap ||
          nextSnap.stock_on_hand !== Number(existingSnap.stock_on_hand) ||
          nextSnap.reserved_stock !== Number(existingSnap.reserved_stock) ||
          nextSnap.inbound_stock !== Number(existingSnap.inbound_stock) ||
          nextSnap.recommended_reorder_qty !== Number(existingSnap.recommended_reorder_qty) ||
          nextSnap.lead_time_days !== Number(existingSnap.lead_time_days) ||
          nextSnap.daily_velocity !== Number(existingSnap.daily_velocity) ||
          nextSnap.velocity_change_14d_pct !== Number(existingSnap.velocity_change_14d_pct) ||
          nextSnap.units_sold_30d !== Number(existingSnap.units_sold_30d) ||
          nextSnap.po_fill_rate_pct !== Number(existingSnap.po_fill_rate_pct) ||
          nextSnap.asn_compliance_ok !== Boolean(existingSnap.asn_compliance_ok) ||
          nextSnap.chargeback_risk_amount !== Number(existingSnap.chargeback_risk_amount) ||
          nextSnap.dispatch_sla_breach_pct !== Number(existingSnap.dispatch_sla_breach_pct);

        if (changed) {
          if (existingSnap) {
            const { error: deactErr } = await adminClient
              .from('inventory_snapshots')
              .update({ is_current: false })
              .eq('workspace_id', workspaceId)
              .eq('product_channel_id', existingPc.id)
              .eq('is_current', true);
            if (deactErr) throw deactErr;
          }

          const { data: insertedSnap, error: snapInsErr } = await adminClient
            .from('inventory_snapshots')
            .insert({
              workspace_id: workspaceId,
              product_channel_id: existingPc.id,
              upload_id: uploadId,
              ...nextSnap,
              is_current: true,
              snapshot_at: nowIso,
            })
            .select(
              'id, product_channel_id, stock_on_hand, reserved_stock, inbound_stock, recommended_reorder_qty, lead_time_days, daily_velocity, velocity_change_14d_pct, units_sold_30d, po_fill_rate_pct, asn_compliance_ok, chargeback_risk_amount, dispatch_sla_breach_pct',
            )
            .single();
          if (snapInsErr || !insertedSnap) throw snapInsErr ?? new Error(`Failed to insert snapshot for ${sku}`);
          snapByChannelId.set(existingPc.id, insertedSnap as ExistingSnapshotRow);
        }
      }

      // 4. Orders & sales_history (ONLY owned by Orders/Sales or Vendor EDI slots)
      if (ownsOrders) {
        const saleDateRaw = pickFromNorm(norm, 'sale_date', 'order_date', 'ordered_at', 'date');
        let saleDate = todayDate;
        if (saleDateRaw) {
          const parsedDate = new Date(String(saleDateRaw));
          if (!Number.isNaN(parsedDate.getTime())) {
            saleDate = parsedDate.toISOString().slice(0, 10);
          }
        }

        const orderIdRaw = pickFromNorm(norm, 'order_id', 'external_order_id');
        const orderQty = Math.max(1, Math.round(parseOptionalNum(pickFromNorm(norm, 'order_qty', 'quantity', 'units')) ?? 1));
        const effectiveSellingPrice =
          Number(existingPc.selling_price) > 1 || Number(existingPc.msrp) > 0
            ? Number(existingPc.selling_price)
            : 0;
        const unitPriceForOrder =
          parseOptionalNum(pickFromNorm(norm, 'unit_price', 'item_price')) ?? effectiveSellingPrice;

        if (orderIdRaw) {
          const grossAmt =
            parseOptionalNum(pickFromNorm(norm, 'gross_amount', 'order_total', 'total_amount', 'revenue')) ??
            Number((orderQty * unitPriceForOrder).toFixed(2));
          const orderedAtIso =
            saleDateRaw && !Number.isNaN(new Date(String(saleDateRaw)).getTime())
              ? new Date(String(saleDateRaw)).toISOString()
              : nowIso;
          const slaBreached =
            parseOptionalBool(pickFromNorm(norm, 'sla_breached', 'late_dispatch')) ??
            (dispatchSlaRaw !== undefined ? dispatchSlaRaw > 4 : false);

          const { data: ord, error: ordErr } = await adminClient
            .from('orders')
            .upsert(
              {
                workspace_id: workspaceId,
                channel,
                external_order_id: String(orderIdRaw).trim(),
                order_status: 'fulfilled',
                gross_amount: Math.max(0, grossAmt),
                ordered_at: orderedAtIso,
                sla_breached: slaBreached,
                upload_id: uploadId,
              },
              { onConflict: 'workspace_id,channel,external_order_id' },
            )
            .select('id')
            .single();
          if (ordErr || !ord) throw ordErr ?? new Error(`Failed to upsert order ${orderIdRaw}`);

          // Prevent duplicate order_items when re-uploading the same order export
          const { error: delItemErr } = await adminClient
            .from('order_items')
            .delete()
            .eq('workspace_id', workspaceId)
            .eq('order_id', ord.id)
            .eq('channel_sku', sku);
          if (delItemErr) throw delItemErr;

          const { error: itemInsErr } = await adminClient.from('order_items').insert({
            workspace_id: workspaceId,
            order_id: ord.id,
            product_channel_id: existingPc.id,
            channel_sku: sku,
            quantity: orderQty,
            unit_price: Math.max(0, unitPriceForOrder),
          });
          if (itemInsErr) throw itemInsErr;
        }

        const unitsForHistory = orderIdRaw
          ? orderQty
          : unitsSold30dRaw !== undefined
            ? Math.max(0, Math.round(unitsSold30dRaw))
            : dailyVelocityRaw !== undefined
              ? Math.max(0, Math.round(dailyVelocityRaw))
              : 0;

        if (unitsForHistory > 0 || parseOptionalNum(pickFromNorm(norm, 'gross_revenue', 'revenue')) !== undefined) {
          const histKey = `${existingPc.id}::${saleDate}`;
          const prevHist = salesAggMap.get(histKey) ?? {
            product_channel_id: existingPc.id,
            sale_date: saleDate,
            units_sold: 0,
            gross_revenue: 0,
            returned_units: 0,
          };
          const rowRev =
            parseOptionalNum(pickFromNorm(norm, 'gross_revenue', 'revenue', 'gross_amount')) ??
            Number((unitsForHistory * effectiveSellingPrice).toFixed(2));
          const rowRetUnits =
            parseOptionalNum(pickFromNorm(norm, 'returned_units', 'returns')) ??
            (returnRateRaw !== undefined ? Math.round(unitsForHistory * (returnRateRaw / 100)) : 0);

          prevHist.units_sold += unitsForHistory;
          prevHist.gross_revenue = Number((prevHist.gross_revenue + Math.max(0, rowRev)).toFixed(2));
          prevHist.returned_units += Math.max(0, Math.round(rowRetUnits));
          salesAggMap.set(histKey, prevHist);
        }
      }
    }

    // Persist aggregated sales_history rows
    if (salesAggMap.size > 0) {
      const salesRows = Array.from(salesAggMap.values()).map((s) => ({
        workspace_id: workspaceId,
        product_channel_id: s.product_channel_id,
        sale_date: s.sale_date,
        units_sold: s.units_sold,
        gross_revenue: s.gross_revenue,
        returned_units: s.returned_units,
        upload_id: uploadId,
      }));
      const { error: salesErr } = await adminClient
        .from('sales_history')
        .upsert(salesRows, { onConflict: 'workspace_id,product_channel_id,sale_date' });
      if (salesErr) throw salesErr;
    }

    // Recompute channel readiness from uploaded slots
    const { data: uploadedSlots, error: slotsErr } = await adminClient
      .from('marketplace_uploads')
      .select('slot_id')
      .eq('workspace_id', workspaceId)
      .eq('channel', channel)
      .eq('processing_status', 'processed');
    if (slotsErr) throw slotsErr;

    const slotSet = new Set((uploadedSlots ?? []).map((u) => u.slot_id));
    slotSet.add(slotId);
    const weights = CHANNEL_SLOT_WEIGHTS[channel] ?? {};
    const readiness = Math.min(
      100,
      Array.from(slotSet).reduce((s, sid) => s + (weights[sid] ?? 0), 0),
    );

    const { error: doneErr } = await adminClient
      .from('marketplace_uploads')
      .update({
        processing_status: 'processed',
        records_imported: importedCount,
        readiness_score: readiness,
        processed_at: nowIso,
      })
      .eq('id', uploadId);
    if (doneErr) throw doneErr;

    const warRoomResult = await rebuildWorkspaceWarRoom(adminClient, workspaceId, {
      uploadedChannel: channel,
    });

    return {
      uploadId,
      channel,
      slotId,
      recordsImported: importedCount,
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

function buildEdgePlaybook(
  category: string,
  channel: string,
  sku: string,
  avail: number,
  reorderQty?: number,
  safeMin?: number,
) {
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

export async function rebuildWorkspaceWarRoom(
  adminClient: SupabaseClient,
  workspaceId: string,
  options?: { uploadedChannel?: MarketplaceChannel },
) {
  const [catalogRes, existingIssuesRes, existingRecsRes, existingTasksRes] = await Promise.all([
    adminClient
      .from('product_channels')
      .select(`
        id, channel, channel_sku, selling_price, unit_cost, marketplace_fee_pct,
        fulfillment_cost, shipping_cost, vat_rate_pct, ad_cost_per_unit, min_margin_pct, msrp,
        buy_box_price, buy_box_owned, listing_status, image_count, has_brand_attribute,
        has_barcode_gtin, attribute_completion_pct, category_compliant, review_rating, return_rate_pct,
        products ( title, normalized_match_key ),
        inventory_snapshots ( stock_on_hand, reserved_stock, inbound_stock, available_inventory, lead_time_days, daily_velocity, days_cover, po_fill_rate_pct, asn_compliance_ok, chargeback_risk_amount, dispatch_sla_breach_pct, is_current )
      `)
      .eq('workspace_id', workspaceId),
    adminClient
      .from('issues')
      .select('id, decision_key, status, channel')
      .eq('workspace_id', workspaceId),
    adminClient
      .from('recommendations')
      .select('id, decision_key, lifecycle_status, estimated_recoverable_margin_14d, verified_revenue_recovered')
      .eq('workspace_id', workspaceId),
    adminClient
      .from('tasks')
      .select('id, task_code, issue_id, recommendation_id, status')
      .eq('workspace_id', workspaceId),
  ]);

  if (catalogRes.error) throw catalogRes.error;
  if (existingIssuesRes.error) throw existingIssuesRes.error;
  if (existingRecsRes.error) throw existingRecsRes.error;
  if (existingTasksRes.error) throw existingTasksRes.error;

  const existingIssueByKey = new Map<string, { id: string; decision_key: string; status: string; channel: string }>();
  for (const iss of existingIssuesRes.data ?? []) {
    existingIssueByKey.set(String(iss.decision_key), iss);
  }

  const existingRecByKey = new Map<
    string,
    {
      id: string;
      decision_key: string;
      lifecycle_status: string;
      estimated_recoverable_margin_14d: number;
      verified_revenue_recovered: number;
    }
  >();
  for (const rec of existingRecsRes.data ?? []) {
    existingRecByKey.set(String(rec.decision_key), rec);
  }

  const existingTaskByCode = new Map<string, { id: string; task_code: string; status: string }>();
  for (const t of existingTasksRes.data ?? []) {
    existingTaskByCode.set(String(t.task_code), t);
  }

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

  for (const row of catalogRes.data ?? []) {
    const snaps = Array.isArray(row.inventory_snapshots) ? row.inventory_snapshots : row.inventory_snapshots ? [row.inventory_snapshots] : [];
    const snap = snaps.find((s: { is_current?: boolean }) => s.is_current) ?? snaps[0];
    const prod = Array.isArray(row.products) ? row.products[0] : row.products;
    if (!snap || !prod) continue;

    const isUnpriced = Number(row.selling_price) <= 1 && Number(row.msrp ?? 0) === 0;
    const econ = calculateUnitEconomics(row);
    const positiveMargin = isUnpriced ? 0 : Math.max(0, econ.netUnitProfit);
    const vel14d = Number(snap.daily_velocity) * 14;
    const revRisk14d = isUnpriced ? 0 : Math.round(vel14d * Number(row.selling_price));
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

    if (!isUnpriced && Number(row.unit_cost) > 0 && (econ.isLossMaking || econ.belowMinMargin) && snap.daily_velocity > 0) {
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
          {
            label: 'Attributes',
            value: `${row.attribute_completion_pct}%`,
            tone: row.attribute_completion_pct < 80 ? 'critical' : 'warning',
          },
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

    if (!isUnpriced && row.buy_box_price !== null && !row.buy_box_owned && row.listing_status === 'active') {
      const targetEcon = calculateUnitEconomics(row, Number(row.buy_box_price));
      const safeToMatch = !targetEcon.isLossMaking && !targetEcon.belowMinMargin;
      const bbMarginRisk = Math.round(marginRisk14d * 0.65);
      const bbRec = Math.round(bbMarginRisk * 0.72);
      candidates.push({
        decisionKey: `DEC-${row.channel}-${row.channel_sku}-BUYBOX`,
        category: 'buy_box',
        severity: 'high',
        title: safeToMatch
          ? 'Lost Buy Box (Margin-Safe Reprice Available)'
          : 'Lost Buy Box (Price Cut Blocked by Margin Floor)',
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
      const sRev = isUnpriced ? 0 : Math.round(snap.daily_velocity * Number(row.selling_price) * uncovered);
      const sMargin = Math.round(snap.daily_velocity * positiveMargin * uncovered);
      const reorder = Math.max(
        25,
        Math.ceil(snap.daily_velocity * (snap.lead_time_days + 21) - snap.available_inventory),
      );
      candidates.push({
        decisionKey: `DEC-${row.channel}-${row.channel_sku}-STOCKOUT`,
        category: 'stockout',
        severity: Number(snap.days_cover) <= 7 ? 'critical' : 'high',
        title: 'Stockout Risk',
        rootCause: `Available Inventory ${snap.available_inventory} (${snap.stock_on_hand} + ${snap.inbound_stock} inbound - ${snap.reserved_stock} reserved) = ${snap.days_cover}d cover vs ${snap.lead_time_days}d lead time.`,
        actionType: 'replenish_stock',
        recommendedAction: `Issue supplier PO for ${reorder} units immediately and throttle paid ads if cover drops < 5d.`,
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

    if (row.return_rate_pct > 6 && snap.daily_velocity > 0) {
      const retCost = Math.round(
        vel14d *
          (row.return_rate_pct / 100) *
          (Number(row.fulfillment_cost) + Number(row.shipping_cost) + positiveMargin),
      );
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

    if (
      row.channel === 'amazon_vendor' &&
      (!snap.asn_compliance_ok || snap.chargeback_risk_amount > 0 || snap.po_fill_rate_pct < 90)
    ) {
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

    if (Number(snap.days_cover) > 150 && snap.available_inventory > 0 && snap.daily_velocity > 0) {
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

      const prevIssue = existingIssueByKey.get(c.decisionKey);
      const prevRec = existingRecByKey.get(c.decisionKey);
      const taskCode = `TSK-${c.decisionKey.replace(/^DEC-/, '')}`;
      const prevTask = existingTaskByCode.get(taskCode);

      const isRejectedOrDismissed =
        prevRec?.lifecycle_status === 'rejected' ||
        prevIssue?.status === 'dismissed' ||
        prevTask?.status === 'Cancelled';

      // Regression check: if previously verified-fixed and a fresh upload for THAT channel fails again, reopen cleanly.
      const isVerifiedRegression =
        prevRec?.lifecycle_status === 'verified' && options?.uploadedChannel === row.channel;

      const isClosedLocally =
        !isVerifiedRegression &&
        (prevIssue?.status === 'resolved' ||
          prevRec?.lifecycle_status === 'implemented' ||
          prevRec?.lifecycle_status === 'verified' ||
          prevTask?.status === 'Resolved');

      const isActiveExposure = !isRejectedOrDismissed && !isClosedLocally;

      if (isActiveExposure) {
        skuMaxRev = Math.max(skuMaxRev, c.revRisk14d);
        skuMaxMargin = Math.max(skuMaxMargin, c.marginRisk14d);
        skuMaxRec = Math.max(skuMaxRec, c.recMargin14d);
        totalWorkingCapital += c.workingCapital ?? 0;
        totalStorageExposure += c.storageExposure ?? 0;
        totalReturnExposure += c.returnExposure ?? 0;
        generatedCount++;
      }

      // Preserve resolved/dismissed issue statuses instead of blindly reopening them
      const preservedIssueStatus = isRejectedOrDismissed
        ? 'dismissed'
        : isClosedLocally
          ? prevIssue?.status ?? 'resolved'
          : isVerifiedRegression
            ? 'open'
            : prevIssue?.status ?? 'open';

      const { data: issue, error: issErr } = await adminClient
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
            status: preservedIssueStatus,
            resolved_at: preservedIssueStatus === 'open' || preservedIssueStatus === 'in_progress' ? null : undefined,
          },
          { onConflict: 'workspace_id,decision_key' },
        )
        .select('id')
        .single();
      if (issErr || !issue) throw issErr ?? new Error(`Failed to upsert issue ${c.decisionKey}`);

      const recUpsertPayload: Record<string, unknown> = {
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
      };
      if (isVerifiedRegression) {
        recUpsertPayload.lifecycle_status = 'presented';
        recUpsertPayload.verified_at = null;
      }

      const { data: rec, error: recErr } = await adminClient
        .from('recommendations')
        .upsert(recUpsertPayload, { onConflict: 'workspace_id,decision_key' })
        .select('id')
        .single();
      if (recErr || !rec) throw recErr ?? new Error(`Failed to upsert recommendation ${c.decisionKey}`);

      const { error: auditErr } = await adminClient.from('trust_audits').upsert(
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
      if (auditErr) throw auditErr;

      const playbook = buildEdgePlaybook(
        c.category,
        row.channel,
        row.channel_sku,
        snap.available_inventory,
        c.suggestedReorderUnits,
        c.suggestedTargetPrice,
      );

      const taskUpsertPayload: Record<string, unknown> = {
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
      };
      if (isVerifiedRegression) {
        taskUpsertPayload.status = 'Open';
        taskUpsertPayload.resolved_at = null;
      }

      const { error: taskErr } = await adminClient
        .from('tasks')
        .upsert(taskUpsertPayload, { onConflict: 'workspace_id,task_code' });
      if (taskErr) throw taskErr;
    }

    total14dRevRisk += skuMaxRev;
    total14dMarginRisk += skuMaxMargin;
    totalRecoverableMargin += skuMaxRec;
  }

  // Lifecycle Reconciliation: close fixed open/in_progress issues & tasks, and verify implemented/accepted recommendations
  for (const [decisionKey, iss] of existingIssueByKey.entries()) {
    if (!activeDecisionKeys.has(decisionKey) && (iss.status === 'open' || iss.status === 'in_progress')) {
      const { error: closeIssErr } = await adminClient
        .from('issues')
        .update({ status: 'resolved', resolved_at: nowIso })
        .eq('id', iss.id)
        .eq('workspace_id', workspaceId);
      if (closeIssErr) throw closeIssErr;

      const { error: closeTaskErr } = await adminClient
        .from('tasks')
        .update({ status: 'Resolved', resolved_at: nowIso })
        .eq('issue_id', iss.id)
        .eq('workspace_id', workspaceId)
        .in('status', ['Open', 'In Progress', 'Blocked', 'Waiting']);
      if (closeTaskErr) throw closeTaskErr;
    }
  }

  for (const [decisionKey, rec] of existingRecByKey.entries()) {
    if (
      !activeDecisionKeys.has(decisionKey) &&
      (rec.lifecycle_status === 'implemented' || rec.lifecycle_status === 'accepted')
    ) {
      const recovered =
        Number(rec.verified_revenue_recovered) > 0
          ? Number(rec.verified_revenue_recovered)
          : Number(rec.estimated_recoverable_margin_14d);

      const { error: verRecErr } = await adminClient
        .from('recommendations')
        .update({
          lifecycle_status: 'verified',
          verified_at: nowIso,
          verified_revenue_recovered: recovered,
        })
        .eq('id', rec.id)
        .eq('workspace_id', workspaceId);
      if (verRecErr) throw verRecErr;

      const { error: fbErr } = await adminClient.from('recommendation_feedback').insert({
        workspace_id: workspaceId,
        recommendation_id: rec.id,
        outcome: 'verified',
        verified_revenue_recovered: recovered,
        issue_validation_status: 'verified_fixed',
        issue_validation_detail: 'Auto-verified: updated marketplace upload resolved condition.',
      });
      if (fbErr) throw fbErr;
    }
  }

  const { error: riskUpdErr } = await adminClient.from('revenue_risk_analysis').upsert(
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
  if (riskUpdErr) throw riskUpdErr;

  const { error: recAnalysisErr } = await adminClient.from('revenue_recovery_analysis').upsert(
    {
      workspace_id: workspaceId,
      analysis_date: todayDate,
      recoverable_margin_14d: totalRecoverableMargin,
    },
    { onConflict: 'workspace_id,analysis_date' },
  );
  if (recAnalysisErr) throw recAnalysisErr;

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
