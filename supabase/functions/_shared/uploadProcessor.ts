import { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import { estimateAgedStorageExposure } from './financialExposure.ts';
import {
  assertValidUuid,
  chunkArray,
  fetchAllPaged,
  isSafeWorkspaceStoragePath,
  logSecurityViolation,
  MAX_UPLOAD_BYTES,
  completeWorkspacePoint,
  requireWorkspaceAuth,
  reserveWorkspacePoint,
  refundWorkspacePoint,
  ResponseError,
  runInBatches,
} from './supabase.ts';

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
  takealot: { takealot_offers: 35, takealot_sales: 35, takealot_inventory: 30 },
  amazon_sp: { amazon_listings: 25, amazon_orders: 25, amazon_fba_inventory: 25, amazon_pricing: 25 },
  amazon_vendor: { amazon_vendor_edi: 100 },
  makro: { makro_products: 35, makro_inventory: 32, makro_orders: 33 },
  leroy_merlin: { leroy_products: 35, leroy_inventory: 32, leroy_orders: 33 },
};

const CURRENCY_SYMBOLS: Record<string, string> = {
  ZAR: 'R',
  USD: '$',
  EUR: '€',
  GBP: '£',
};

export function getCurrencySymbol(currency?: string | null): string {
  const code = String(currency ?? 'ZAR').toUpperCase();
  return CURRENCY_SYMBOLS[code] ?? 'R';
}

export function fmtCurr(amount: number, sym: string): string {
  const rounded = Math.round(amount * 100) / 100;
  return Number.isInteger(rounded) ? `${sym}${rounded}` : `${sym}${rounded.toFixed(2)}`;
}

type SlotOwnershipKind = 'products' | 'inventory' | 'orders' | 'pricing' | 'vendor_edi';

export function getSlotOwnershipKind(slotId: string): SlotOwnershipKind {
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

function normalizeColumnName(name: string): string {
  return name.trim().toLowerCase().replace(/[\s-]+/g, '_');
}

const FIELD_ALIASES: Record<string, string[]> = {
  sku: ['seller_sku', 'variant_sku', 'item_sku', 'product_sku', 'tsin', 'asin', 'product_id'],
  title: ['product_name', 'product_title', 'name', 'item_name'],
  stock_on_hand: ['quantity', 'inventory', 'stock', 'available', 'available_quantity'],
  selling_price: ['price', 'offer_price', 'retail_price', 'variant_price'],
  unit_cost: ['cost', 'cost_price', 'cogs', 'landed_cost'],
};

function getFieldMappingConfidence(columns: Set<string>): {
  confidence: number;
  mappedFields: string[];
} {
  const mappings = Object.entries(FIELD_ALIASES)
    .map(([field, aliases]) => {
      if (columns.has(field)) return { field, confidence: 100 };
      if (aliases.some((alias) => columns.has(alias))) return { field, confidence: 90 };
      return null;
    })
    .filter((mapping): mapping is { field: string; confidence: number } => mapping !== null);

  return {
    confidence: mappings.length
      ? Math.round(mappings.reduce((total, mapping) => total + mapping.confidence, 0) / mappings.length)
      : 0,
    mappedFields: mappings.map((mapping) => mapping.field),
  };
}

function parseCsvToNormalizedRows(csvText: string): Record<string, unknown>[] {
  const len = csvText.length;
  const rows: Record<string, unknown>[] = [];
  let normHeaders: string[] | null = null;
  let colIdx = 0;
  let currentRowObj: Record<string, unknown> = {};
  let rawRow: string[] = [];
  let hasNonEmpty = false;

  let inQuotes = false;
  let fieldStart = 0;
  let quoteBuf: string[] | null = null;

  const finalizeField = (endIdx: number): string => {
    const slice = csvText.slice(fieldStart, endIdx);
    const val = quoteBuf ? quoteBuf.join('') + slice : slice;
    quoteBuf = null;
    return val.trim();
  };

  const commitField = (endIdx: number) => {
    const val = finalizeField(endIdx);
    if (val.length > 0) hasNonEmpty = true;
    if (!normHeaders) {
      rawRow.push(val);
    } else if (colIdx < normHeaders.length) {
      const key = normHeaders[colIdx];
      if (key && val.length > 0) currentRowObj[key] = val;
    }
    colIdx++;
  };

  const commitRow = () => {
    if (!normHeaders) {
      if (hasNonEmpty) {
        normHeaders = rawRow.map((h) => normalizeColumnName(h));
      }
      rawRow = [];
    } else if (hasNonEmpty) {
      rows.push(currentRowObj);
      currentRowObj = {};
    }
    colIdx = 0;
    hasNonEmpty = false;
  };

  for (let i = 0; i < len; i++) {
    const ch = csvText.charCodeAt(i);
    if (inQuotes) {
      if (ch === 34) {
        // '"'
        if (i + 1 < len && csvText.charCodeAt(i + 1) === 34) {
          if (!quoteBuf) quoteBuf = [];
          quoteBuf.push(csvText.slice(fieldStart, i), '"');
          i++;
          fieldStart = i + 1;
        } else {
          if (!quoteBuf) quoteBuf = [];
          quoteBuf.push(csvText.slice(fieldStart, i));
          inQuotes = false;
          fieldStart = i + 1;
        }
      }
    } else if (ch === 34) {
      inQuotes = true;
      fieldStart = i + 1;
    } else if (ch === 44) {
      // ','
      commitField(i);
      fieldStart = i + 1;
    } else if (ch === 10 || ch === 13) {
      // '\n' or '\r'
      commitField(i);
      if (ch === 13 && i + 1 < len && csvText.charCodeAt(i + 1) === 10) i++;
      commitRow();
      fieldStart = i + 1;
    }
  }

  if (fieldStart <= len && (colIdx > 0 || fieldStart < len || quoteBuf !== null)) {
    commitField(len);
    commitRow();
  }

  return rows;
}

function normalizeJsonRows(rawRows: Record<string, unknown>[]): Record<string, unknown>[] {
  const keyCache = new Map<string, string>();
  const out = new Array<Record<string, unknown>>(rawRows.length);
  for (let i = 0; i < rawRows.length; i++) {
    const row = rawRows[i];
    const norm: Record<string, unknown> = {};
    for (const k in row) {
      if (!Object.prototype.hasOwnProperty.call(row, k)) continue;
      let nk = keyCache.get(k);
      if (nk === undefined) {
        nk = normalizeColumnName(k);
        keyCache.set(k, nk);
      }
      if (nk) {
        const v = row[k];
        if (v !== undefined && v !== null && (typeof v !== 'string' || v.trim() !== '')) {
          norm[nk] = v;
        }
      }
    }
    out[i] = norm;
  }
  return out;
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

function pickFromNorm(normRow: Record<string, unknown>, ...keys: string[]): unknown {
  for (let i = 0; i < keys.length; i++) {
    const v = normRow[keys[i]];
    if (v !== undefined) return v;
  }
  for (let i = 0; i < keys.length; i++) {
    const aliases = FIELD_ALIASES[keys[i]];
    if (!aliases) continue;
    for (const alias of aliases) {
      const value = normRow[alias];
      if (value !== undefined) return value;
    }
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
  const hasValidCost = Number.isFinite(row.unit_cost) && row.unit_cost > 0;
  const evaluatedPrice = Math.max(0.01, overridePrice ?? row.selling_price);
  const commission = Number((evaluatedPrice * (row.marketplace_fee_pct / 100)).toFixed(2));
  const vatFrac = row.vat_rate_pct > 0 ? row.vat_rate_pct / (100 + row.vat_rate_pct) : 0;
  const vatAmount = Number((evaluatedPrice * vatFrac).toFixed(2));
  const safeCost = hasValidCost ? row.unit_cost : 0;
  const fixed = safeCost + row.fulfillment_cost + row.shipping_cost + row.ad_cost_per_unit;
  const netUnitProfit = hasValidCost
    ? Number((evaluatedPrice - fixed - commission - vatAmount).toFixed(2))
    : 0;
  const netMarginPct = hasValidCost
    ? Number(((netUnitProfit / evaluatedPrice) * 100).toFixed(1))
    : 0;
  const breakEvenPrice = hasValidCost
    ? Math.ceil(fixed / Math.max(0.05, 1 - row.marketplace_fee_pct / 100 - vatFrac))
    : 0;
  const safeMinimumPrice = hasValidCost
    ? Math.ceil(
        fixed / Math.max(0.05, 1 - row.marketplace_fee_pct / 100 - vatFrac - row.min_margin_pct / 100),
      )
    : 0;
  return {
    hasValidCost,
    evaluatedPrice,
    costPrice: safeCost,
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
    isLossMaking: hasValidCost && netUnitProfit <= 0,
    belowMinMargin: hasValidCost && netMarginPct < row.min_margin_pct,
  };
}

interface ExistingProductRow {
  id: string;
  master_sku: string;
  normalized_match_key: string;
  title: string;
  category: string | null;
  collection: string | null;
  brand: string | null;
  gtin_barcode: string | null;
  base_unit_cost: number | null;
}

interface ExistingProductChannelRow {
  id: string;
  product_id: string;
  channel: MarketplaceChannel;
  channel_sku: string;
  channel_title: string | null;
  category: string | null;
  collection: string | null;
  brand: string | null;
  gtin_barcode: string | null;
  selling_price: number | null;
  unit_cost: number | null;
  marketplace_fee_pct: number;
  fulfillment_cost: number;
  shipping_cost: number;
  vat_rate_pct: number;
  ad_cost_per_unit: number;
  min_margin_pct: number;
  msrp: number | null;
  buy_box_price: number | null;
  buy_box_owned: boolean | null;
  listing_status: string | null;
  image_count: number | null;
  title_length: number | null;
  has_brand_attribute: boolean | null;
  has_barcode_gtin: boolean | null;
  attribute_completion_pct: number | null;
  category_compliant: boolean | null;
  description_chars: number | null;
  review_rating: number | null;
  return_rate_pct: number | null;
}

interface ExistingSnapshotRow {
  id: string;
  product_channel_id: string;
  stock_on_hand: number | null;
  reserved_stock: number | null;
  inbound_stock: number | null;
  available_inventory: number | null;
  recommended_reorder_qty: number | null;
  lead_time_days: number | null;
  daily_velocity: number | null;
  velocity_change_14d_pct: number | null;
  units_sold_30d: number | null;
  days_cover: number | null;
  po_fill_rate_pct: number | null;
  asn_compliance_ok: boolean | null;
  chargeback_risk_amount: number | null;
  dispatch_sla_breach_pct: number | null;
}

const PC_SELECT_COLUMNS =
  'id, product_id, channel, channel_sku, channel_title, category, collection, brand, gtin_barcode, selling_price, unit_cost, marketplace_fee_pct, fulfillment_cost, shipping_cost, vat_rate_pct, ad_cost_per_unit, min_margin_pct, msrp, buy_box_price, buy_box_owned, listing_status, image_count, title_length, has_brand_attribute, has_barcode_gtin, attribute_completion_pct, category_compliant, description_chars, review_rating, return_rate_pct';

const SNAP_SELECT_COLUMNS =
  'id, product_channel_id, stock_on_hand, reserved_stock, inbound_stock, available_inventory, recommended_reorder_qty, lead_time_days, daily_velocity, velocity_change_14d_pct, units_sold_30d, days_cover, po_fill_rate_pct, asn_compliance_ok, chargeback_risk_amount, dispatch_sla_breach_pct';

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
  const { adminClient, workspaceId, userId, channel, slotId, uploadId, storageBucket, storagePath, fileFormat } = params;

  const { error: procStartErr } = await adminClient
    .from('marketplace_uploads')
    .update({ processing_status: 'processing', error_message: null })
    .eq('id', uploadId)
    .eq('workspace_id', workspaceId);
  if (procStartErr) throw procStartErr;

  let processedRows = 0;
  let skippedRows = 0;
  let failedRows = 0;
  let validSkuRows = 0;
  let importedCount = 0;
  const rowIssues: Array<{ rowNumber: number; field: string; reason: string }> = [];
  let fieldMappingConfidence = 0;
  let mappedFields: string[] = [];

  try {
    const { data: blob, error: dlErr } = await adminClient.storage.from(storageBucket).download(storagePath);
    if (dlErr || !blob) {
      throw new Error(`Unable to read upload from storage: ${dlErr?.message ?? 'missing file'}`);
    }

    const rawText = await blob.text();
    const normRows: Record<string, unknown>[] =
      fileFormat === 'json'
        ? (() => {
            const parsed = JSON.parse(rawText);
            const arr = (Array.isArray(parsed) ? parsed : [parsed]) as Record<string, unknown>[];
            return normalizeJsonRows(arr);
          })()
        : parseCsvToNormalizedRows(rawText);

    if (normRows.length === 0) {
      throw new Error('Uploaded file contains zero parsable SKU rows.');
    }

    const nowIso = new Date().toISOString();
    const todayDate = nowIso.slice(0, 10);
    const slotKind = getSlotOwnershipKind(slotId);

    const ownsCatalogMetadata = slotKind === 'products' || slotKind === 'vendor_edi';
    const ownsPricing = slotKind === 'products' || slotKind === 'pricing' || slotKind === 'vendor_edi';
    const ownsInventory = slotKind === 'inventory' || slotKind === 'vendor_edi';
    const ownsOrders = slotKind === 'orders' || slotKind === 'vendor_edi';
    const inventoryAllowsExplicitPrice = slotId === 'leroy_inventory';

    interface ParsedSkuEntry {
      sku: string;
      handle?: string;
      rawTitle?: string;
      rawCategory?: string;
      rawCollection?: string;
      productType?: string;
      tags?: string;
      rawBrand?: string;
      rawGtin?: string;
      descriptionChars?: number;
      weightGrams?: number;
      imageUrl?: string;
      imageAltText?: string;
      option1Name?: string;
      option1Value?: string;
      option2Name?: string;
      option2Value?: string;
      option3Name?: string;
      option3Value?: string;
      warehouseLocation?: string;
      binName?: string;
      hsCode?: string;
      countryOfOrigin?: string;
      packedLength?: number;
      packedWidth?: number;
      packedHeight?: number;
      packedDimensionUnit?: string;
      sellingPrice?: number;
      msrpRaw?: number;
      unitCostRaw?: number;
      feePctRaw?: number;
      fulfillmentCostRaw?: number;
      shippingCostRaw?: number;
      vatRatePctRaw?: number;
      adCostRaw?: number;
      minMarginPctRaw?: number;
      buyBoxRaw?: number;
      buyBoxOwnedRaw?: boolean;
      listingStatus?: string;
      imageCount?: number;
      hasBrandRaw?: boolean;
      hasBarcodeRaw?: boolean;
      attrPctRaw?: number;
      categoryCompliantRaw?: boolean;
      stockOnHandRaw?: number;
      reservedStockRaw?: number;
      inboundStockRaw?: number;
      leadTimeDaysRaw?: number;
      reorderQtyRaw?: number;
      dailyVelocityRaw?: number;
      unitsSold30dRaw?: number;
      velocityChangeRaw?: number;
      returnRateRaw?: number;
      reviewRatingRaw?: number;
      dispatchSlaRaw?: number;
      poFillRateRaw?: number;
      asnCompliantRaw?: boolean;
      chargebackRiskRaw?: number;
    }

    const orderVelocityAgg = new Map<
      string,
      { unitsFromLines: number; hasLineQty: boolean; minDateMs: number | null; maxDateMs: number | null }
    >();
    const parsedBySku = new Map<string, ParsedSkuEntry>();
    const pickDef = <T>(nextVal: T | undefined, prevVal: T | undefined): T | undefined =>
      nextVal !== undefined ? nextVal : prevVal;
    const rawOrderLines: Array<{
      sku: string;
      saleDate: string;
      orderId?: string;
      orderNumber?: string;
      orderQty: number;
      unitPrice?: number;
      grossAmount?: number;
      orderLevelTotal?: number;
      orderShippingAmount?: number;
      orderCurrency?: string;
      orderStatus?: 'pending' | 'processing' | 'shipped' | 'fulfilled' | 'cancelled' | 'returned';
      orderedAtIso: string;
      slaBreached: boolean;
      rowRev?: number;
      rowRetUnits?: number;
      unitsForHistory: number;
    }> = [];

    processedRows = normRows.length;
    const detectedColumns = new Set<string>();
    for (const row of normRows) {
      for (const column of Object.keys(row)) detectedColumns.add(column);
    }
    const detectedMapping = getFieldMappingConfidence(detectedColumns);
    fieldMappingConfidence = detectedMapping.confidence;
    mappedFields = detectedMapping.mappedFields;
    const skipRow = (idx: number, field: string, reason: string) => {
      skippedRows++;
      rowIssues.push({
        rowNumber: idx + (fileFormat === 'csv' ? 2 : 1),
        field,
        reason,
      });
    };

    if (channel === 'shopify') {
      if (slotId === 'shopify_products') {
        const shopifyHandleMeta = new Map<
          string,
          {
            title?: string;
            descriptionChars?: number;
            brand?: string;
            category?: string;
            productType?: string;
            tags?: string;
            collection?: string;
            listingStatus?: string;
            imageCount: number;
          }
        >();

        for (let idx = 0; idx < normRows.length; idx++) {
          const norm = normRows[idx];
          const handleVal = pickFromNorm(norm, 'handle');
          const handle = handleVal !== undefined ? String(handleVal).trim() : undefined;

          const rawTitleVal = pickFromNorm(norm, 'title');
          const rawTitle = rawTitleVal !== undefined ? String(rawTitleVal).trim() : undefined;
          const rawDescText = pickFromNorm(norm, 'body_(html)', 'body_html', 'description');
          const rawDescChars = parseOptionalNum(pickFromNorm(norm, 'description_chars'));
          const descriptionChars =
            rawDescChars !== undefined
              ? Math.max(0, Math.round(rawDescChars))
              : rawDescText !== undefined
                ? String(rawDescText).trim().length
                : undefined;
          const rawVendorVal = pickFromNorm(norm, 'vendor', 'brand');
          const rawBrand = rawVendorVal !== undefined ? String(rawVendorVal).trim() : undefined;
          const rawProdCatVal = pickFromNorm(norm, 'product_category', 'category');
          const rawCategory = rawProdCatVal !== undefined ? String(rawProdCatVal).trim() : undefined;
          const rawTypeVal = pickFromNorm(norm, 'type', 'product_type');
          const productType = rawTypeVal !== undefined ? String(rawTypeVal).trim() : undefined;
          const rawTagsVal = pickFromNorm(norm, 'tags');
          const tags = rawTagsVal !== undefined ? String(rawTagsVal).trim() : undefined;
          const rawCollectionVal = pickFromNorm(norm, 'collection');
          const rawCollection = rawCollectionVal !== undefined ? String(rawCollectionVal).trim() : undefined;

          const publishedRaw = parseOptionalBool(pickFromNorm(norm, 'published'));
          const explicitStatusRaw = pickFromNorm(norm, 'listing_status', 'status');
          const explicitStatusStr = explicitStatusRaw !== undefined ? String(explicitStatusRaw).trim().toLowerCase() : undefined;
          const explicitListingStatus =
            explicitStatusStr === 'archived' ? 'draft' : parseListingStatus(explicitStatusRaw);
          const listingStatus =
            explicitListingStatus ??
            (publishedRaw !== undefined ? (publishedRaw ? 'active' : 'draft') : undefined);

          const imageSrcVal = pickFromNorm(norm, 'image_src');
          const imageUrl = imageSrcVal !== undefined ? String(imageSrcVal).trim() : undefined;
          const imageAltVal = pickFromNorm(norm, 'image_alt_text');
          const imageAltText = imageAltVal !== undefined ? String(imageAltVal).trim() : undefined;

          if (handle) {
            const hm = shopifyHandleMeta.get(handle) ?? { imageCount: 0 };
            if (rawTitle && !hm.title) hm.title = rawTitle;
            if (descriptionChars !== undefined && hm.descriptionChars === undefined) hm.descriptionChars = descriptionChars;
            if (rawBrand && !hm.brand) hm.brand = rawBrand;
            if (rawCategory && !hm.category) hm.category = rawCategory;
            if (productType && !hm.productType) hm.productType = productType;
            if (tags && !hm.tags) hm.tags = tags;
            if (rawCollection && !hm.collection) hm.collection = rawCollection;
            if (listingStatus && !hm.listingStatus) hm.listingStatus = listingStatus;
            if (imageUrl) hm.imageCount += 1;
            shopifyHandleMeta.set(handle, hm);
          }

          const skuRaw = pickFromNorm(norm, 'variant_sku', 'sku');
          const sku = skuRaw !== undefined ? String(skuRaw).trim() : '';
          if (!sku) {
            skipRow(idx, 'sku', 'Missing SKU or variant_sku.');
            continue;
          }

          validSkuRows++;
          importedCount++;

          const hm = handle ? shopifyHandleMeta.get(handle) : undefined;
          const resolvedTitle = rawTitle ?? hm?.title;
          const resolvedCategory = rawCategory ?? hm?.category ?? productType ?? hm?.productType;
          const resolvedCollection =
            rawCollection ?? hm?.collection ?? productType ?? hm?.productType ?? tags ?? hm?.tags;
          const resolvedBrand = rawBrand ?? hm?.brand;
          const resolvedDescChars = descriptionChars ?? hm?.descriptionChars;
          const resolvedStatus = listingStatus ?? hm?.listingStatus;

          const sellingPriceRaw = parseOptionalNum(pickFromNorm(norm, 'variant_price', 'selling_price', 'price'));
          const sellingPrice = sellingPriceRaw !== undefined && sellingPriceRaw > 0 ? sellingPriceRaw : undefined;
          const msrpRaw = parseOptionalNum(
            pickFromNorm(norm, 'variant_compare_at_price', 'compare_at_price', 'msrp'),
          );
          const rawBarcodeVal = pickFromNorm(norm, 'variant_barcodes', 'variant_barcode', 'barcode', 'gtin');
          const rawGtin = rawBarcodeVal !== undefined ? String(rawBarcodeVal).trim() : undefined;
          const weightGrams = parseOptionalNum(pickFromNorm(norm, 'variant_grams'));
          const explicitImageCount = parseImageCount(pickFromNorm(norm, 'image_count'));

          const opt1Name = pickFromNorm(norm, 'option1_name');
          const opt1Value = pickFromNorm(norm, 'option1_value');
          const opt2Name = pickFromNorm(norm, 'option2_name');
          const opt2Value = pickFromNorm(norm, 'option2_value');
          const opt3Name = pickFromNorm(norm, 'option3_name');
          const opt3Value = pickFromNorm(norm, 'option3_value');

          const prevEntry = parsedBySku.get(sku);
          parsedBySku.set(sku, {
            sku,
            handle: pickDef(handle, prevEntry?.handle),
            rawTitle: pickDef(resolvedTitle, prevEntry?.rawTitle),
            rawCategory: pickDef(resolvedCategory, prevEntry?.rawCategory),
            rawCollection: pickDef(resolvedCollection, prevEntry?.rawCollection),
            productType: pickDef(productType, prevEntry?.productType),
            tags: pickDef(tags, prevEntry?.tags),
            rawBrand: pickDef(resolvedBrand, prevEntry?.rawBrand),
            rawGtin: pickDef(rawGtin, prevEntry?.rawGtin),
            descriptionChars: pickDef(resolvedDescChars, prevEntry?.descriptionChars),
            weightGrams: pickDef(weightGrams, prevEntry?.weightGrams),
            imageUrl: pickDef(imageUrl, prevEntry?.imageUrl),
            imageAltText: pickDef(imageAltText, prevEntry?.imageAltText),
            option1Name: pickDef(opt1Name !== undefined ? String(opt1Name).trim() : undefined, prevEntry?.option1Name),
            option1Value: pickDef(opt1Value !== undefined ? String(opt1Value).trim() : undefined, prevEntry?.option1Value),
            option2Name: pickDef(opt2Name !== undefined ? String(opt2Name).trim() : undefined, prevEntry?.option2Name),
            option2Value: pickDef(opt2Value !== undefined ? String(opt2Value).trim() : undefined, prevEntry?.option2Value),
            option3Name: pickDef(opt3Name !== undefined ? String(opt3Name).trim() : undefined, prevEntry?.option3Name),
            option3Value: pickDef(opt3Value !== undefined ? String(opt3Value).trim() : undefined, prevEntry?.option3Value),
            sellingPrice: pickDef(sellingPrice, prevEntry?.sellingPrice),
            msrpRaw: pickDef(msrpRaw, prevEntry?.msrpRaw),
            listingStatus: pickDef(resolvedStatus, prevEntry?.listingStatus),
            imageCount: pickDef(explicitImageCount ?? (imageUrl ? 1 : undefined), prevEntry?.imageCount),
            hasBrandRaw: pickDef(resolvedBrand ? true : undefined, prevEntry?.hasBrandRaw),
            hasBarcodeRaw: pickDef(rawGtin ? true : undefined, prevEntry?.hasBarcodeRaw),
          });
        }

        for (const entry of parsedBySku.values()) {
          if (entry.handle) {
            const hm = shopifyHandleMeta.get(entry.handle);
            if (hm && hm.imageCount > 0 && (entry.imageCount === undefined || hm.imageCount > entry.imageCount)) {
              entry.imageCount = hm.imageCount;
            }
          }
        }

        if (skippedRows > 0) {
          console.info(`[shopify_products] Skipped ${skippedRows} rows with blank Variant SKU.`);
        }
        if (validSkuRows === 0) {
          throw new Error(`Shopify products export contains 0 valid Variant SKU rows (${skippedRows} skipped).`);
        }
      } else if (slotId === 'shopify_inventory') {
        for (let idx = 0; idx < normRows.length; idx++) {
          const norm = normRows[idx];
          const skuRaw = pickFromNorm(norm, 'sku');
          const sku = skuRaw !== undefined ? String(skuRaw).trim() : '';
          if (!sku) {
            skipRow(idx, 'sku', 'Missing SKU.');
            continue;
          }

          validSkuRows++;
          importedCount++;

          const inboundStockRaw = parseOptionalNum(
            pickFromNorm(norm, 'incoming_(not_editable)', 'incoming', 'inbound_stock'),
          );
          const availableInvRaw = parseOptionalNum(
            pickFromNorm(norm, 'available_(not_editable)', 'available'),
          );
          const onHandCurrentRaw = parseOptionalNum(
            pickFromNorm(norm, 'on_hand_(current)', 'stock_on_hand'),
          );
          const unavailableRaw = parseOptionalNum(pickFromNorm(norm, 'unavailable_(not_editable)'));
          const committedRaw = parseOptionalNum(pickFromNorm(norm, 'committed_(not_editable)'));
          const explicitReserved = parseOptionalNum(pickFromNorm(norm, 'reserved_stock'));
          const reservedStockRaw =
            explicitReserved !== undefined
              ? explicitReserved
              : unavailableRaw !== undefined || committedRaw !== undefined
                ? Math.max(0, Math.round((unavailableRaw ?? 0) + (committedRaw ?? 0)))
                : undefined;

          const stockOnHandRaw =
            onHandCurrentRaw !== undefined
              ? onHandCurrentRaw
              : availableInvRaw !== undefined
                ? Math.max(0, availableInvRaw + (reservedStockRaw ?? 0))
                : undefined;

          const leadTimeDaysRaw = parseOptionalNum(pickFromNorm(norm, 'lead_time_days', 'lead_time'));
          const reorderQtyRaw = parseOptionalNum(pickFromNorm(norm, 'recommended_reorder_qty', 'reorder_qty'));
          const unitCostRaw = parseOptionalNum(pickFromNorm(norm, 'unit_cost', 'cost', 'cost_price', 'cogs'));

          const locVal = pickFromNorm(norm, 'location');
          const binVal = pickFromNorm(norm, 'bin_name');
          const hsVal = pickFromNorm(norm, 'hs_code');
          const cooVal = pickFromNorm(norm, 'coo');
          const packedLength = parseOptionalNum(pickFromNorm(norm, 'variant_packed_length'));
          const packedWidth = parseOptionalNum(pickFromNorm(norm, 'variant_packed_width'));
          const packedHeight = parseOptionalNum(pickFromNorm(norm, 'variant_packed_height'));
          const packedDimUnitVal = pickFromNorm(norm, 'variant_packed_dimension_unit');

          const prevEntry = parsedBySku.get(sku);
          // When multiple Shopify locations appear for the same SKU, aggregate stock counts rather than dropping locations
          const aggStock =
            prevEntry?.stockOnHandRaw !== undefined && stockOnHandRaw !== undefined
              ? prevEntry.stockOnHandRaw + stockOnHandRaw
              : pickDef(stockOnHandRaw, prevEntry?.stockOnHandRaw);
          const aggInbound =
            prevEntry?.inboundStockRaw !== undefined && inboundStockRaw !== undefined
              ? prevEntry.inboundStockRaw + inboundStockRaw
              : pickDef(inboundStockRaw, prevEntry?.inboundStockRaw);
          const aggReserved =
            prevEntry?.reservedStockRaw !== undefined && reservedStockRaw !== undefined
              ? prevEntry.reservedStockRaw + reservedStockRaw
              : pickDef(reservedStockRaw, prevEntry?.reservedStockRaw);

          parsedBySku.set(sku, {
            sku,
            stockOnHandRaw: aggStock,
            inboundStockRaw: aggInbound,
            reservedStockRaw: aggReserved,
            leadTimeDaysRaw: pickDef(leadTimeDaysRaw, prevEntry?.leadTimeDaysRaw),
            reorderQtyRaw: pickDef(reorderQtyRaw, prevEntry?.reorderQtyRaw),
            unitCostRaw: pickDef(unitCostRaw, prevEntry?.unitCostRaw),
            warehouseLocation: pickDef(locVal !== undefined ? String(locVal).trim() : undefined, prevEntry?.warehouseLocation),
            binName: pickDef(binVal !== undefined ? String(binVal).trim() : undefined, prevEntry?.binName),
            hsCode: pickDef(hsVal !== undefined ? String(hsVal).trim() : undefined, prevEntry?.hsCode),
            countryOfOrigin: pickDef(cooVal !== undefined ? String(cooVal).trim() : undefined, prevEntry?.countryOfOrigin),
            packedLength: pickDef(packedLength, prevEntry?.packedLength),
            packedWidth: pickDef(packedWidth, prevEntry?.packedWidth),
            packedHeight: pickDef(packedHeight, prevEntry?.packedHeight),
            packedDimensionUnit: pickDef(
              packedDimUnitVal !== undefined ? String(packedDimUnitVal).trim() : undefined,
              prevEntry?.packedDimensionUnit,
            ),
          });
        }

        if (skippedRows > 0) {
          console.info(`[shopify_inventory] Skipped ${skippedRows} rows with blank SKU.`);
        }
        if (validSkuRows === 0) {
          throw new Error(`Shopify inventory export contains 0 valid SKU rows (${skippedRows} skipped).`);
        }
      } else {
        // shopify_orders
        const shopifyOrderMetaById = new Map<
          string,
          {
            orderNumber?: string;
            createdAtIso?: string;
            saleDate?: string;
            saleDateMs?: number | null;
            currency?: string;
            total?: number;
            shipping?: number;
            financialStatus?: string;
            fulfillmentStatus?: string;
          }
        >();

        const mapShopifyOrderStatus = (
          financialStatus?: string,
          fulfillmentStatus?: string,
        ): 'pending' | 'processing' | 'shipped' | 'fulfilled' | 'cancelled' | 'returned' => {
          const fin = (financialStatus ?? '').toLowerCase();
          const ful = (fulfillmentStatus ?? '').toLowerCase();
          if (fin === 'refunded' || fin === 'partially_refunded') return 'returned';
          if (fin === 'voided') return 'cancelled';
          if (fin === 'pending' || fin === 'authorized') return 'pending';
          if (ful === 'fulfilled') return 'fulfilled';
          if (ful === 'partial') return 'shipped';
          if (ful === 'unfulfilled' || ful === 'restocked') return 'processing';
          return 'fulfilled';
        };

        for (let idx = 0; idx < normRows.length; idx++) {
          const norm = normRows[idx];
          const idRaw = pickFromNorm(norm, 'id', 'name', 'order_id', 'external_order_id');
          const orderId = idRaw !== undefined ? String(idRaw).trim() : undefined;
          const orderNumVal = pickFromNorm(norm, 'name');
          const orderNumber = orderNumVal !== undefined ? String(orderNumVal).trim() : undefined;

          const createdAtRaw = pickFromNorm(norm, 'created_at', 'sale_date', 'order_date', 'ordered_at');
          let parsedSaleDateMs: number | null = null;
          let parsedSaleDate: string | undefined;
          let parsedOrderedAtIso: string | undefined;
          if (createdAtRaw !== undefined) {
            const d = new Date(String(createdAtRaw));
            if (!Number.isNaN(d.getTime())) {
              parsedSaleDateMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
              parsedSaleDate = d.toISOString().slice(0, 10);
              parsedOrderedAtIso = d.toISOString();
            }
          }

          const currencyVal = pickFromNorm(norm, 'currency');
          const currency = currencyVal !== undefined ? String(currencyVal).trim().toUpperCase() : undefined;
          const totalRaw = parseOptionalNum(pickFromNorm(norm, 'total', 'gross_amount'));
          const shippingRaw = parseOptionalNum(pickFromNorm(norm, 'shipping', 'shipping_amount'));
          const finVal = pickFromNorm(norm, 'financial_status');
          const financialStatus = finVal !== undefined ? String(finVal).trim() : undefined;
          const fulVal = pickFromNorm(norm, 'fulfillment_status');
          const fulfillmentStatus = fulVal !== undefined ? String(fulVal).trim() : undefined;

          if (orderId) {
            const prevMeta = shopifyOrderMetaById.get(orderId) ?? {};
            shopifyOrderMetaById.set(orderId, {
              orderNumber: prevMeta.orderNumber ?? orderNumber,
              createdAtIso: prevMeta.createdAtIso ?? parsedOrderedAtIso,
              saleDate: prevMeta.saleDate ?? parsedSaleDate,
              saleDateMs: prevMeta.saleDateMs ?? parsedSaleDateMs,
              currency: prevMeta.currency ?? currency,
              total: prevMeta.total ?? totalRaw,
              shipping: prevMeta.shipping ?? shippingRaw,
              financialStatus: prevMeta.financialStatus ?? financialStatus,
              fulfillmentStatus: prevMeta.fulfillmentStatus ?? fulfillmentStatus,
            });
          }

          const skuRaw = pickFromNorm(norm, 'lineitem_sku', 'sku');
          const sku = skuRaw !== undefined ? String(skuRaw).trim() : '';
          if (!sku) {
            skipRow(idx, 'sku', 'Missing Lineitem SKU.');
            continue;
          }

          validSkuRows++;
          importedCount++;

          const meta = orderId ? shopifyOrderMetaById.get(orderId) : undefined;
          const saleDate = parsedSaleDate ?? meta?.saleDate ?? todayDate;
          const orderedAtIso = parsedOrderedAtIso ?? meta?.createdAtIso ?? nowIso;
          const effectiveSaleDateMs = parsedSaleDateMs ?? meta?.saleDateMs ?? null;

          const rawQty = parseOptionalNum(pickFromNorm(norm, 'lineitem_quantity', 'quantity', 'order_qty', 'units'));
          const orderQty = rawQty !== undefined ? Math.max(0, Math.round(rawQty)) : 0;
          const unitPrice = parseOptionalNum(pickFromNorm(norm, 'lineitem_price', 'unit_price', 'item_price'));
          const lineTitleVal = pickFromNorm(norm, 'lineitem_name');
          const lineTitle = lineTitleVal !== undefined ? String(lineTitleVal).trim() : undefined;
          const vendorVal = pickFromNorm(norm, 'vendor');
          const vendor = vendorVal !== undefined ? String(vendorVal).trim() : undefined;
          const locVal = pickFromNorm(norm, 'location');
          const fulfillmentLocation = locVal !== undefined ? String(locVal).trim() : undefined;

          const dailyVelocityRaw = parseOptionalNum(pickFromNorm(norm, 'daily_velocity', 'velocity', 'avg_daily_sales'));
          const unitsSold30dRaw = parseOptionalNum(pickFromNorm(norm, 'units_sold_30d', 'sales_30d'));
          const velocityChangeRaw = parseOptionalNum(pickFromNorm(norm, 'velocity_change_14d_pct', 'velocity_change'));
          const returnRateRaw = parseOptionalNum(pickFromNorm(norm, 'return_rate_pct', 'return_rate'));

          if (orderId && rawQty !== undefined) {
            const prevAgg = orderVelocityAgg.get(sku) ?? {
              unitsFromLines: 0,
              hasLineQty: false,
              minDateMs: null,
              maxDateMs: null,
            };
            prevAgg.unitsFromLines += orderQty;
            prevAgg.hasLineQty = true;
            if (effectiveSaleDateMs !== null) {
              prevAgg.minDateMs =
                prevAgg.minDateMs === null ? effectiveSaleDateMs : Math.min(prevAgg.minDateMs, effectiveSaleDateMs);
              prevAgg.maxDateMs =
                prevAgg.maxDateMs === null ? effectiveSaleDateMs : Math.max(prevAgg.maxDateMs, effectiveSaleDateMs);
            }
            orderVelocityAgg.set(sku, prevAgg);
          }

          const resolvedFin = financialStatus ?? meta?.financialStatus;
          const resolvedFul = fulfillmentStatus ?? meta?.fulfillmentStatus;
          const orderStatus = mapShopifyOrderStatus(resolvedFin, resolvedFul);
          const isReturnedOrder = orderStatus === 'returned';

          const prevEntry = parsedBySku.get(sku);
          parsedBySku.set(sku, {
            sku,
            rawTitle: pickDef(lineTitle, prevEntry?.rawTitle),
            rawBrand: pickDef(vendor, prevEntry?.rawBrand),
            warehouseLocation: pickDef(fulfillmentLocation, prevEntry?.warehouseLocation),
            dailyVelocityRaw: pickDef(dailyVelocityRaw, prevEntry?.dailyVelocityRaw),
            unitsSold30dRaw: pickDef(unitsSold30dRaw, prevEntry?.unitsSold30dRaw),
            velocityChangeRaw: pickDef(velocityChangeRaw, prevEntry?.velocityChangeRaw),
            returnRateRaw: pickDef(returnRateRaw, prevEntry?.returnRateRaw),
          });

          const unitsForHistory = orderId
            ? orderQty
            : unitsSold30dRaw !== undefined
              ? Math.max(0, Math.round(unitsSold30dRaw))
              : dailyVelocityRaw !== undefined
                ? Math.max(0, Math.round(dailyVelocityRaw))
                : 0;
          const rowRev =
            orderId && unitPrice !== undefined
              ? Number((orderQty * unitPrice).toFixed(2))
              : parseOptionalNum(pickFromNorm(norm, 'gross_revenue', 'revenue'));
          const rowRetUnits = isReturnedOrder
            ? orderQty
            : returnRateRaw !== undefined
              ? Math.round(unitsForHistory * (returnRateRaw / 100))
              : 0;

          rawOrderLines.push({
            sku,
            saleDate,
            orderId,
            orderNumber: orderNumber ?? meta?.orderNumber,
            orderQty,
            unitPrice,
            orderLevelTotal: totalRaw ?? meta?.total,
            orderShippingAmount: shippingRaw ?? meta?.shipping,
            orderCurrency: currency ?? meta?.currency,
            orderStatus,
            orderedAtIso,
            slaBreached: false,
            rowRev,
            rowRetUnits,
            unitsForHistory,
          });
        }

        if (skippedRows > 0) {
          console.info(`[shopify_orders] Skipped ${skippedRows} rows with blank Lineitem SKU.`);
        }
        if (validSkuRows === 0) {
          throw new Error(`Shopify orders export contains 0 valid Lineitem SKU rows (${skippedRows} skipped).`);
        }
      }
    } else {
      for (let idx = 0; idx < normRows.length; idx++) {
        const norm = normRows[idx];
        const skuRaw = pickFromNorm(norm, 'sku', 'seller_sku', 'tsin', 'asin', 'variant_sku', 'product_id');
        if (!skuRaw) {
          skipRow(idx, 'sku', 'Missing SKU, Seller SKU, TSIN, ASIN, or product ID.');
          continue;
        }
        const sku = String(skuRaw).trim();
        if (!sku) {
          skipRow(idx, 'sku', 'SKU value is empty.');
          continue;
        }
        validSkuRows++;
        importedCount++;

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

        const saleDateRaw = ownsOrders ? pickFromNorm(norm, 'sale_date', 'order_date', 'ordered_at', 'date') : undefined;
        let parsedSaleDateMs: number | null = null;
        let saleDate = todayDate;
        let orderedAtIso = nowIso;
        if (saleDateRaw) {
          const parsedDate = new Date(String(saleDateRaw));
          if (!Number.isNaN(parsedDate.getTime())) {
            parsedSaleDateMs = Date.UTC(parsedDate.getUTCFullYear(), parsedDate.getUTCMonth(), parsedDate.getUTCDate());
            saleDate = parsedDate.toISOString().slice(0, 10);
            orderedAtIso = parsedDate.toISOString();
          }
        }

        if (slotKind === 'orders') {
          const orderIdRaw = pickFromNorm(norm, 'order_id', 'external_order_id');
          const lineQty = parseOptionalNum(pickFromNorm(norm, 'order_qty', 'quantity', 'units'));
          if (orderIdRaw && lineQty !== undefined) {
            const prevAgg = orderVelocityAgg.get(sku) ?? {
              unitsFromLines: 0,
              hasLineQty: false,
              minDateMs: null,
              maxDateMs: null,
            };
            prevAgg.unitsFromLines += Math.max(0, Math.round(lineQty));
            prevAgg.hasLineQty = true;
            if (parsedSaleDateMs !== null) {
              prevAgg.minDateMs = prevAgg.minDateMs === null ? parsedSaleDateMs : Math.min(prevAgg.minDateMs, parsedSaleDateMs);
              prevAgg.maxDateMs = prevAgg.maxDateMs === null ? parsedSaleDateMs : Math.max(prevAgg.maxDateMs, parsedSaleDateMs);
            }
            orderVelocityAgg.set(sku, prevAgg);
          }
        }

        const prevEntry = parsedBySku.get(sku);
        parsedBySku.set(sku, {
          sku,
          rawTitle: pickDef(rawTitle !== undefined ? String(rawTitle).trim() : undefined, prevEntry?.rawTitle),
          rawCategory: pickDef(rawCategory !== undefined ? String(rawCategory).trim() : undefined, prevEntry?.rawCategory),
          rawCollection: pickDef(rawCollection !== undefined ? String(rawCollection).trim() : undefined, prevEntry?.rawCollection),
          rawBrand: pickDef(rawBrand !== undefined ? String(rawBrand).trim() : undefined, prevEntry?.rawBrand),
          rawGtin: pickDef(rawGtin !== undefined ? String(rawGtin).trim() : undefined, prevEntry?.rawGtin),
          descriptionChars: pickDef(descriptionChars, prevEntry?.descriptionChars),
          sellingPrice: pickDef(sellingPrice, prevEntry?.sellingPrice),
          msrpRaw: pickDef(msrpRaw, prevEntry?.msrpRaw),
          unitCostRaw: pickDef(unitCostRaw, prevEntry?.unitCostRaw),
          feePctRaw: pickDef(feePctRaw, prevEntry?.feePctRaw),
          fulfillmentCostRaw: pickDef(fulfillmentCostRaw, prevEntry?.fulfillmentCostRaw),
          shippingCostRaw: pickDef(shippingCostRaw, prevEntry?.shippingCostRaw),
          vatRatePctRaw: pickDef(vatRatePctRaw, prevEntry?.vatRatePctRaw),
          adCostRaw: pickDef(adCostRaw, prevEntry?.adCostRaw),
          minMarginPctRaw: pickDef(minMarginPctRaw, prevEntry?.minMarginPctRaw),
          buyBoxRaw: pickDef(buyBoxRaw, prevEntry?.buyBoxRaw),
          buyBoxOwnedRaw: pickDef(buyBoxOwnedRaw, prevEntry?.buyBoxOwnedRaw),
          listingStatus: pickDef(listingStatus, prevEntry?.listingStatus),
          imageCount: pickDef(imageCount, prevEntry?.imageCount),
          hasBrandRaw: pickDef(hasBrandRaw, prevEntry?.hasBrandRaw),
          hasBarcodeRaw: pickDef(hasBarcodeRaw, prevEntry?.hasBarcodeRaw),
          attrPctRaw: pickDef(attrPctRaw, prevEntry?.attrPctRaw),
          categoryCompliantRaw: pickDef(categoryCompliantRaw, prevEntry?.categoryCompliantRaw),
          stockOnHandRaw: pickDef(stockOnHandRaw, prevEntry?.stockOnHandRaw),
          reservedStockRaw: pickDef(reservedStockRaw, prevEntry?.reservedStockRaw),
          inboundStockRaw: pickDef(inboundStockRaw, prevEntry?.inboundStockRaw),
          leadTimeDaysRaw: pickDef(leadTimeDaysRaw, prevEntry?.leadTimeDaysRaw),
          reorderQtyRaw: pickDef(reorderQtyRaw, prevEntry?.reorderQtyRaw),
          dailyVelocityRaw: pickDef(dailyVelocityRaw, prevEntry?.dailyVelocityRaw),
          unitsSold30dRaw: pickDef(unitsSold30dRaw, prevEntry?.unitsSold30dRaw),
          velocityChangeRaw: pickDef(velocityChangeRaw, prevEntry?.velocityChangeRaw),
          returnRateRaw: pickDef(returnRateRaw, prevEntry?.returnRateRaw),
          reviewRatingRaw: pickDef(reviewRatingRaw, prevEntry?.reviewRatingRaw),
          dispatchSlaRaw: pickDef(dispatchSlaRaw, prevEntry?.dispatchSlaRaw),
          poFillRateRaw: pickDef(poFillRateRaw, prevEntry?.poFillRateRaw),
          asnCompliantRaw: pickDef(asnCompliantRaw, prevEntry?.asnCompliantRaw),
          chargebackRiskRaw: pickDef(chargebackRiskRaw, prevEntry?.chargebackRiskRaw),
        });

        if (ownsOrders) {
          const orderIdRaw = pickFromNorm(norm, 'order_id', 'external_order_id');
          const rawOrderQty = parseOptionalNum(pickFromNorm(norm, 'order_qty', 'quantity', 'units'));
          const orderQty = rawOrderQty !== undefined ? Math.max(0, Math.round(rawOrderQty)) : 0;
          const unitPrice = parseOptionalNum(pickFromNorm(norm, 'unit_price', 'item_price'));
          const grossAmount = parseOptionalNum(pickFromNorm(norm, 'gross_amount', 'order_total', 'total_amount', 'revenue'));
          const slaBreached =
            parseOptionalBool(pickFromNorm(norm, 'sla_breached', 'late_dispatch')) ??
            (dispatchSlaRaw !== undefined ? dispatchSlaRaw > 4 : false);
          const unitsForHistory = orderIdRaw
            ? orderQty
            : unitsSold30dRaw !== undefined
              ? Math.max(0, Math.round(unitsSold30dRaw))
              : dailyVelocityRaw !== undefined
                ? Math.max(0, Math.round(dailyVelocityRaw))
                : 0;
          const rowRev = parseOptionalNum(pickFromNorm(norm, 'gross_revenue', 'revenue', 'gross_amount'));
          const rowRetUnits =
            parseOptionalNum(pickFromNorm(norm, 'returned_units', 'returns')) ??
            (returnRateRaw !== undefined ? Math.round(unitsForHistory * (returnRateRaw / 100)) : 0);

          rawOrderLines.push({
            sku,
            saleDate,
            orderId: orderIdRaw ? String(orderIdRaw).trim() : undefined,
            orderQty,
            unitPrice,
            grossAmount,
            orderedAtIso,
            slaBreached,
            rowRev,
            rowRetUnits,
            unitsForHistory,
          });
        }
      }
    }

    // ------------------------------------------------------------------------
    // STEP 0: SCOPED AFFECTED-SKU PRELOADS (ZERO FULL-WORKSPACE SCANS)
    // ------------------------------------------------------------------------
    const affectedSkus = Array.from(parsedBySku.keys());
    const skuChunks = chunkArray(affectedSkus, 500);

    const [prodGroups, channelGroups] = await Promise.all([
      runInBatches(skuChunks, 5, async (chunk) => {
        const { data, error } = await adminClient
          .from('products')
          .select('id, master_sku, normalized_match_key, title, category, collection, brand, gtin_barcode, base_unit_cost')
          .eq('workspace_id', workspaceId)
          .in('master_sku', chunk);
        if (error) throw error;
        return (data ?? []) as ExistingProductRow[];
      }),
      runInBatches(skuChunks, 5, async (chunk) => {
        const { data, error } = await adminClient
          .from('product_channels')
          .select(PC_SELECT_COLUMNS)
          .eq('workspace_id', workspaceId)
          .eq('channel', channel)
          .in('channel_sku', chunk);
        if (error) throw error;
        return (data ?? []) as ExistingProductChannelRow[];
      }),
    ]);

    const existingProds = prodGroups.flat();
    const existingChannels = channelGroups.flat();
    const existingPcIds = existingChannels.map((pc) => pc.id);

    const snapGroups = await runInBatches(chunkArray(existingPcIds, 500), 5, async (chunk) => {
      const { data, error } = await adminClient
        .from('inventory_snapshots')
        .select(SNAP_SELECT_COLUMNS)
        .eq('workspace_id', workspaceId)
        .eq('is_current', true)
        .in('product_channel_id', chunk);
      if (error) throw error;
      return (data ?? []) as ExistingSnapshotRow[];
    });
    const existingSnaps = snapGroups.flat();

    const productBySku = new Map<string, ExistingProductRow>();
    for (const p of existingProds) {
      productBySku.set(String(p.master_sku), p);
    }

    const channelBySku = new Map<string, ExistingProductChannelRow>();
    for (const pc of existingChannels) {
      channelBySku.set(String(pc.channel_sku), pc);
    }

    const snapByChannelId = new Map<string, ExistingSnapshotRow>();
    for (const s of existingSnaps) {
      snapByChannelId.set(String(s.product_channel_id), s);
    }

    // ------------------------------------------------------------------------
    // STEP 1: BULK UPSERT `products` (NON-DESTRUCTIVE CROSS-CHANNEL PROTECTION)
    // ------------------------------------------------------------------------
    // Channel B must NEVER overwrite Channel A's master product metadata; only insert missing SKUs or fill NULL master fields.
    const productUpserts: Record<string, unknown>[] = [];
    for (const entry of parsedBySku.values()) {
      const existingProd = productBySku.get(entry.sku);
      if (!existingProd) {
        const initTitle = ownsCatalogMetadata && entry.rawTitle ? entry.rawTitle : entry.sku;
        productUpserts.push({
          workspace_id: workspaceId,
          master_sku: entry.sku,
          normalized_match_key: normalizeMatchKey(initTitle),
          title: initTitle,
          category: ownsCatalogMetadata && entry.rawCategory ? entry.rawCategory : null,
          collection: ownsCatalogMetadata && entry.rawCollection ? entry.rawCollection : null,
          brand: ownsCatalogMetadata && entry.rawBrand ? entry.rawBrand : null,
          gtin_barcode: ownsCatalogMetadata && entry.rawGtin ? entry.rawGtin : null,
          base_unit_cost:
            (ownsInventory || ownsPricing) && entry.unitCostRaw !== undefined
              ? Math.max(0, entry.unitCostRaw)
              : null,
        });
      } else {
        const patch: Record<string, unknown> = {
          workspace_id: workspaceId,
          master_sku: existingProd.master_sku,
          normalized_match_key: existingProd.normalized_match_key,
          title: existingProd.title,
          category: existingProd.category,
          collection: existingProd.collection,
          brand: existingProd.brand,
          gtin_barcode: existingProd.gtin_barcode,
          base_unit_cost: existingProd.base_unit_cost,
        };
        let dirty = false;
        if (ownsCatalogMetadata) {
          if (entry.rawTitle && existingProd.title === existingProd.master_sku) {
            patch.title = entry.rawTitle;
            patch.normalized_match_key = normalizeMatchKey(entry.rawTitle);
            dirty = true;
          }
          if (entry.rawCategory && !existingProd.category) {
            patch.category = entry.rawCategory;
            dirty = true;
          }
          if (entry.rawCollection && !existingProd.collection) {
            patch.collection = entry.rawCollection;
            dirty = true;
          }
          if (entry.rawBrand && !existingProd.brand) {
            patch.brand = entry.rawBrand;
            dirty = true;
          }
          if (entry.rawGtin && !existingProd.gtin_barcode) {
            patch.gtin_barcode = entry.rawGtin;
            dirty = true;
          }
        }
        if ((ownsInventory || ownsPricing) && entry.unitCostRaw !== undefined && existingProd.base_unit_cost === null) {
          patch.base_unit_cost = Math.max(0, entry.unitCostRaw);
          dirty = true;
        }
        if (dirty) {
          productUpserts.push(patch);
        }
      }
    }

    const upsertedProdPages = await runInBatches(chunkArray(productUpserts, 500), 5, async (chunk) => {
      const { data: upsertedProds, error: pErr } = await adminClient
        .from('products')
        .upsert(chunk, { onConflict: 'workspace_id,master_sku' })
        .select('id, master_sku, normalized_match_key, title, category, collection, brand, gtin_barcode, base_unit_cost');
      if (pErr) throw pErr;
      return (upsertedProds ?? []) as ExistingProductRow[];
    });
    for (const upsertedProds of upsertedProdPages) {
      for (const p of upsertedProds) {
        productBySku.set(String(p.master_sku), p);
      }
    }

    // ------------------------------------------------------------------------
    // STEP 2: BULK UPSERT `product_channels` WITH STRICT FIELD OWNERSHIP
    // ------------------------------------------------------------------------
    const pcUpserts: Record<string, unknown>[] = [];

    for (const entry of parsedBySku.values()) {
      const prod = productBySku.get(entry.sku);
      if (!prod) continue;
      const existingPc = channelBySku.get(entry.sku);

      if (!existingPc) {
        const hasExplicitPrice =
          (ownsPricing || (inventoryAllowsExplicitPrice && entry.sellingPrice !== undefined)) &&
          entry.sellingPrice !== undefined;
        const initPrice = hasExplicitPrice ? entry.sellingPrice! : null;
        const initMsrp =
          initPrice !== null
            ? Math.max(initPrice, entry.msrpRaw ?? initPrice)
            : ownsPricing && entry.msrpRaw !== undefined
              ? Math.max(0, entry.msrpRaw)
              : null;
        const initBuyBoxPrice = ownsPricing && entry.buyBoxRaw !== undefined ? Math.max(0.01, entry.buyBoxRaw) : null;
        const initBuyBoxOwned =
          ownsPricing && entry.buyBoxOwnedRaw !== undefined
            ? entry.buyBoxOwnedRaw
            : initBuyBoxPrice !== null && initPrice !== null
              ? initPrice <= initBuyBoxPrice * 1.01
              : null;

        pcUpserts.push({
          workspace_id: workspaceId,
          product_id: prod.id,
          channel,
          channel_sku: entry.sku,
          source_origin: fileFormat === 'json' ? 'json_upload' : 'csv_upload',
          channel_title: ownsCatalogMetadata && entry.rawTitle ? entry.rawTitle : null,
          category: ownsCatalogMetadata && entry.rawCategory ? entry.rawCategory : null,
          collection: ownsCatalogMetadata && entry.rawCollection ? entry.rawCollection : null,
          brand: ownsCatalogMetadata && entry.rawBrand ? entry.rawBrand : null,
          gtin_barcode: ownsCatalogMetadata && entry.rawGtin ? entry.rawGtin : null,
          selling_price: initPrice,
          unit_cost:
            (ownsInventory || ownsPricing) && entry.unitCostRaw !== undefined
              ? Math.max(0, entry.unitCostRaw)
              : null,
          marketplace_fee_pct:
            ownsPricing && entry.feePctRaw !== undefined
              ? Math.min(100, Math.max(0, entry.feePctRaw))
              : CHANNEL_DEFAULT_FEE[channel],
          fulfillment_cost:
            ownsPricing && entry.fulfillmentCostRaw !== undefined ? Math.max(0, entry.fulfillmentCostRaw) : 0,
          shipping_cost:
            ownsPricing && entry.shippingCostRaw !== undefined ? Math.max(0, entry.shippingCostRaw) : 0,
          vat_rate_pct:
            ownsPricing && entry.vatRatePctRaw !== undefined ? Math.min(50, Math.max(0, entry.vatRatePctRaw)) : 15,
          ad_cost_per_unit: ownsPricing && entry.adCostRaw !== undefined ? Math.max(0, entry.adCostRaw) : 0,
          min_margin_pct:
            ownsPricing && entry.minMarginPctRaw !== undefined ? Math.min(90, Math.max(0, entry.minMarginPctRaw)) : 10,
          msrp: initMsrp,
          buy_box_price: initBuyBoxPrice,
          buy_box_owned: initBuyBoxOwned,
          listing_status: ownsCatalogMetadata && entry.listingStatus ? entry.listingStatus : null,
          image_count: ownsCatalogMetadata && entry.imageCount !== undefined ? entry.imageCount : null,
          title_length: ownsCatalogMetadata && entry.rawTitle ? entry.rawTitle.length : null,
          has_brand_attribute:
            ownsCatalogMetadata && entry.hasBrandRaw !== undefined
              ? entry.hasBrandRaw
              : ownsCatalogMetadata && entry.rawBrand !== undefined
                ? true
                : null,
          has_barcode_gtin:
            ownsCatalogMetadata && entry.hasBarcodeRaw !== undefined
              ? entry.hasBarcodeRaw
              : ownsCatalogMetadata && entry.rawGtin !== undefined
                ? true
                : null,
          attribute_completion_pct:
            ownsCatalogMetadata && entry.attrPctRaw !== undefined
              ? Math.min(100, Math.max(0, Math.round(entry.attrPctRaw)))
              : null,
          category_compliant:
            ownsCatalogMetadata && entry.categoryCompliantRaw !== undefined ? entry.categoryCompliantRaw : null,
          description_chars:
            ownsCatalogMetadata && entry.descriptionChars !== undefined ? entry.descriptionChars : null,
          review_rating:
            ownsOrders && entry.reviewRatingRaw !== undefined
              ? Math.min(5, Math.max(1, entry.reviewRatingRaw))
              : null,
          return_rate_pct:
            ownsOrders && entry.returnRateRaw !== undefined
              ? Math.min(100, Math.max(0, entry.returnRateRaw))
              : null,
          last_upload_id: uploadId,
          last_synced_at: nowIso,
        });
      } else {
        // Carry over all existing fields verbatim, mutating ONLY fields strictly owned by this slot
        const nextPc: Record<string, unknown> = {
          workspace_id: workspaceId,
          product_id: existingPc.product_id,
          channel,
          channel_sku: existingPc.channel_sku,
          source_origin: fileFormat === 'json' ? 'json_upload' : 'csv_upload',
          channel_title: existingPc.channel_title,
          category: existingPc.category,
          collection: existingPc.collection,
          brand: existingPc.brand,
          gtin_barcode: existingPc.gtin_barcode,
          selling_price: existingPc.selling_price,
          unit_cost: existingPc.unit_cost,
          marketplace_fee_pct: existingPc.marketplace_fee_pct,
          fulfillment_cost: existingPc.fulfillment_cost,
          shipping_cost: existingPc.shipping_cost,
          vat_rate_pct: existingPc.vat_rate_pct,
          ad_cost_per_unit: existingPc.ad_cost_per_unit,
          min_margin_pct: existingPc.min_margin_pct,
          msrp: existingPc.msrp,
          buy_box_price: existingPc.buy_box_price,
          buy_box_owned: existingPc.buy_box_owned,
          listing_status: existingPc.listing_status,
          image_count: existingPc.image_count,
          title_length: existingPc.title_length,
          has_brand_attribute: existingPc.has_brand_attribute,
          has_barcode_gtin: existingPc.has_barcode_gtin,
          attribute_completion_pct: existingPc.attribute_completion_pct,
          category_compliant: existingPc.category_compliant,
          description_chars: existingPc.description_chars,
          review_rating: existingPc.review_rating,
          return_rate_pct: existingPc.return_rate_pct,
          last_upload_id: uploadId,
          last_synced_at: nowIso,
        };

        if (ownsCatalogMetadata) {
          if (entry.rawTitle !== undefined) {
            nextPc.channel_title = entry.rawTitle;
            nextPc.title_length = entry.rawTitle.length;
          }
          if (entry.rawCategory !== undefined) nextPc.category = entry.rawCategory;
          if (entry.rawCollection !== undefined) nextPc.collection = entry.rawCollection;
          if (entry.rawBrand !== undefined) nextPc.brand = entry.rawBrand;
          if (entry.rawGtin !== undefined) nextPc.gtin_barcode = entry.rawGtin;
          if (entry.listingStatus !== undefined) nextPc.listing_status = entry.listingStatus;
          if (entry.imageCount !== undefined) nextPc.image_count = entry.imageCount;
          if (entry.descriptionChars !== undefined) nextPc.description_chars = entry.descriptionChars;
          if (entry.hasBrandRaw !== undefined) nextPc.has_brand_attribute = entry.hasBrandRaw;
          else if (entry.rawBrand !== undefined) nextPc.has_brand_attribute = true;
          if (entry.hasBarcodeRaw !== undefined) nextPc.has_barcode_gtin = entry.hasBarcodeRaw;
          else if (entry.rawGtin !== undefined) nextPc.has_barcode_gtin = true;
          if (entry.attrPctRaw !== undefined) {
            nextPc.attribute_completion_pct = Math.min(100, Math.max(0, Math.round(entry.attrPctRaw)));
          }
          if (entry.categoryCompliantRaw !== undefined) nextPc.category_compliant = entry.categoryCompliantRaw;
        }

        if (ownsPricing || (inventoryAllowsExplicitPrice && entry.sellingPrice !== undefined)) {
          if (entry.sellingPrice !== undefined) {
            nextPc.selling_price = entry.sellingPrice;
            if (entry.msrpRaw === undefined && (existingPc.msrp === null || Number(existingPc.msrp) === 0)) {
              nextPc.msrp = entry.sellingPrice;
            }
          }
        }

        if (ownsPricing) {
          if (entry.msrpRaw !== undefined) {
            const effPrice = entry.sellingPrice ?? Number(existingPc.selling_price ?? 0);
            nextPc.msrp = Math.max(effPrice, entry.msrpRaw);
          }
          if (entry.buyBoxRaw !== undefined) nextPc.buy_box_price = Math.max(0.01, entry.buyBoxRaw);
          if (entry.buyBoxOwnedRaw !== undefined) {
            nextPc.buy_box_owned = entry.buyBoxOwnedRaw;
          } else if (entry.buyBoxRaw !== undefined) {
            const effPrice = entry.sellingPrice ?? (existingPc.selling_price !== null ? Number(existingPc.selling_price) : null);
            if (effPrice !== null && effPrice > 0) {
              nextPc.buy_box_owned = effPrice <= entry.buyBoxRaw * 1.01;
            }
          }
          if (entry.feePctRaw !== undefined) nextPc.marketplace_fee_pct = Math.min(100, Math.max(0, entry.feePctRaw));
          if (entry.fulfillmentCostRaw !== undefined) nextPc.fulfillment_cost = Math.max(0, entry.fulfillmentCostRaw);
          if (entry.shippingCostRaw !== undefined) nextPc.shipping_cost = Math.max(0, entry.shippingCostRaw);
          if (entry.vatRatePctRaw !== undefined) nextPc.vat_rate_pct = Math.min(50, Math.max(0, entry.vatRatePctRaw));
          if (entry.adCostRaw !== undefined) nextPc.ad_cost_per_unit = Math.max(0, entry.adCostRaw);
          if (entry.minMarginPctRaw !== undefined) nextPc.min_margin_pct = Math.min(90, Math.max(0, entry.minMarginPctRaw));
        }

        if ((ownsInventory || ownsPricing) && entry.unitCostRaw !== undefined) {
          nextPc.unit_cost = Math.max(0, entry.unitCostRaw);
        }

        if (ownsOrders) {
          if (entry.returnRateRaw !== undefined) {
            nextPc.return_rate_pct = Math.min(100, Math.max(0, entry.returnRateRaw));
          }
          if (entry.reviewRatingRaw !== undefined) {
            nextPc.review_rating = Math.min(5, Math.max(1, entry.reviewRatingRaw));
          }
        }

        pcUpserts.push(nextPc);
      }
    }

    const upsertedPcPages = await runInBatches(chunkArray(pcUpserts, 500), 5, async (chunk) => {
      const { data: upsertedPcs, error: pcErr } = await adminClient
        .from('product_channels')
        .upsert(chunk, { onConflict: 'workspace_id,channel,channel_sku' })
        .select(PC_SELECT_COLUMNS);
      if (pcErr) throw pcErr;
      return (upsertedPcs ?? []) as ExistingProductChannelRow[];
    });
    for (const upsertedPcs of upsertedPcPages) {
      for (const pc of upsertedPcs) {
        channelBySku.set(String(pc.channel_sku), pc);
      }
    }

    // ------------------------------------------------------------------------
    // STEP 3: BULK UPDATE `inventory_snapshots` (STRICT SLOT OWNERSHIP, NULL-SAFE)
    // ------------------------------------------------------------------------
    const snapIdsToDeactivate: string[] = [];
    const newSnapshots: Record<string, unknown>[] = [];

    for (const entry of parsedBySku.values()) {
      const pc = channelBySku.get(entry.sku);
      if (!pc) continue;
      const existingSnap = snapByChannelId.get(pc.id);
      const shouldWriteSnapshot = !existingSnap || ownsInventory || ownsOrders;
      if (!shouldWriteSnapshot) continue;

      const nextSnap: Record<string, unknown> = {
        stock_on_hand: existingSnap?.stock_on_hand ?? null,
        reserved_stock: existingSnap?.reserved_stock ?? null,
        inbound_stock: existingSnap?.inbound_stock ?? null,
        recommended_reorder_qty: existingSnap?.recommended_reorder_qty ?? null,
        lead_time_days: existingSnap?.lead_time_days ?? null,
        daily_velocity: existingSnap?.daily_velocity ?? null,
        velocity_change_14d_pct: existingSnap?.velocity_change_14d_pct ?? null,
        units_sold_30d: existingSnap?.units_sold_30d ?? null,
        po_fill_rate_pct: existingSnap?.po_fill_rate_pct ?? null,
        asn_compliance_ok: existingSnap?.asn_compliance_ok ?? null,
        chargeback_risk_amount: existingSnap?.chargeback_risk_amount ?? null,
        dispatch_sla_breach_pct: existingSnap?.dispatch_sla_breach_pct ?? null,
      };

      if (ownsInventory) {
        if (entry.stockOnHandRaw !== undefined) nextSnap.stock_on_hand = Math.max(0, Math.round(entry.stockOnHandRaw));
        if (entry.reservedStockRaw !== undefined) nextSnap.reserved_stock = Math.max(0, Math.round(entry.reservedStockRaw));
        if (entry.inboundStockRaw !== undefined) nextSnap.inbound_stock = Math.max(0, Math.round(entry.inboundStockRaw));
        if (entry.leadTimeDaysRaw !== undefined) nextSnap.lead_time_days = Math.max(1, Math.round(entry.leadTimeDaysRaw));
        if (entry.reorderQtyRaw !== undefined) {
          nextSnap.recommended_reorder_qty = Math.max(0, Math.round(entry.reorderQtyRaw));
        }
      }

      if (ownsOrders) {
        const lineAgg = orderVelocityAgg.get(entry.sku);
        if (entry.dailyVelocityRaw !== undefined) {
          nextSnap.daily_velocity = Math.max(0, Number(entry.dailyVelocityRaw.toFixed(2)));
          nextSnap.units_sold_30d =
            entry.unitsSold30dRaw !== undefined
              ? Math.max(0, Math.round(entry.unitsSold30dRaw))
              : Math.round((nextSnap.daily_velocity as number) * 30);
        } else if (entry.unitsSold30dRaw !== undefined) {
          nextSnap.units_sold_30d = Math.max(0, Math.round(entry.unitsSold30dRaw));
          nextSnap.daily_velocity = Number(((nextSnap.units_sold_30d as number) / 30).toFixed(2));
        } else if (lineAgg?.hasLineQty && lineAgg.unitsFromLines >= 0) {
          const spanDays =
            lineAgg.minDateMs !== null && lineAgg.maxDateMs !== null
              ? Math.max(1, Math.round((lineAgg.maxDateMs - lineAgg.minDateMs) / 86400000) + 1)
              : 30;
          nextSnap.units_sold_30d = lineAgg.unitsFromLines;
          nextSnap.daily_velocity = Number((lineAgg.unitsFromLines / spanDays).toFixed(2));
        }
        if (entry.velocityChangeRaw !== undefined) {
          nextSnap.velocity_change_14d_pct = Number(entry.velocityChangeRaw.toFixed(2));
        }
        if (entry.dispatchSlaRaw !== undefined) {
          nextSnap.dispatch_sla_breach_pct = Math.min(100, Math.max(0, Number(entry.dispatchSlaRaw.toFixed(2))));
        }
      }

      if (slotKind === 'vendor_edi') {
        if (entry.poFillRateRaw !== undefined) nextSnap.po_fill_rate_pct = Math.min(100, Math.max(0, entry.poFillRateRaw));
        if (entry.asnCompliantRaw !== undefined) nextSnap.asn_compliance_ok = entry.asnCompliantRaw;
        if (entry.chargebackRiskRaw !== undefined) nextSnap.chargeback_risk_amount = Math.max(0, entry.chargebackRiskRaw);
      }

      const changed =
        !existingSnap ||
        nextSnap.stock_on_hand !== existingSnap.stock_on_hand ||
        nextSnap.reserved_stock !== existingSnap.reserved_stock ||
        nextSnap.inbound_stock !== existingSnap.inbound_stock ||
        nextSnap.recommended_reorder_qty !== existingSnap.recommended_reorder_qty ||
        nextSnap.lead_time_days !== existingSnap.lead_time_days ||
        nextSnap.daily_velocity !== existingSnap.daily_velocity ||
        nextSnap.velocity_change_14d_pct !== existingSnap.velocity_change_14d_pct ||
        nextSnap.units_sold_30d !== existingSnap.units_sold_30d ||
        nextSnap.po_fill_rate_pct !== existingSnap.po_fill_rate_pct ||
        nextSnap.asn_compliance_ok !== existingSnap.asn_compliance_ok ||
        nextSnap.chargeback_risk_amount !== existingSnap.chargeback_risk_amount ||
        nextSnap.dispatch_sla_breach_pct !== existingSnap.dispatch_sla_breach_pct;

      if (changed) {
        if (existingSnap) snapIdsToDeactivate.push(existingSnap.id);
        newSnapshots.push({
          workspace_id: workspaceId,
          product_channel_id: pc.id,
          upload_id: uploadId,
          ...nextSnap,
          is_current: true,
          snapshot_at: nowIso,
        });
      }
    }

    if (snapIdsToDeactivate.length > 0) {
      await runInBatches(chunkArray(snapIdsToDeactivate, 2500), 4, async (idChunk) => {
        const { error: deactErr } = await adminClient.rpc('deactivate_inventory_snapshots_batch', {
          p_workspace_id: workspaceId,
          p_snapshot_ids: idChunk,
        });
        if (deactErr) throw deactErr;
      });
    }

    await runInBatches(chunkArray(newSnapshots, 500), 5, async (chunk) => {
      const { error: snapInsErr } = await adminClient.from('inventory_snapshots').insert(chunk);
      if (snapInsErr) throw snapInsErr;
    });

    // ------------------------------------------------------------------------
    // STEP 4: BULK ORDERS, ORDER ITEMS & SALES HISTORY (OWNED BY ORDERS SLOTS)
    // ------------------------------------------------------------------------
    if (ownsOrders && rawOrderLines.length > 0) {
      const orderMap = new Map<string, Record<string, unknown>>();
      const salesAggMap = new Map<
        string,
        { product_channel_id: string; sale_date: string; units_sold: number; gross_revenue: number; returned_units: number }
      >();

      const orderHasExplicitTotal = new Set<string>();
      for (const line of rawOrderLines) {
        const pc = channelBySku.get(line.sku);
        if (!pc) continue;
        const effectiveSellingPrice =
          pc.selling_price !== null && Number(pc.selling_price) > 0 ? Number(pc.selling_price) : 0;
        const unitPriceForOrder = line.unitPrice ?? effectiveSellingPrice;

        if (line.orderId) {
          const lineTotal = line.grossAmount ?? Number((line.orderQty * unitPriceForOrder).toFixed(2));
          const prevOrd = orderMap.get(line.orderId);
          if (!prevOrd) {
            const initialGross =
              line.orderLevelTotal !== undefined ? Math.max(0, line.orderLevelTotal) : Math.max(0, lineTotal);
            if (line.orderLevelTotal !== undefined) {
              orderHasExplicitTotal.add(line.orderId);
            }
            orderMap.set(line.orderId, {
              workspace_id: workspaceId,
              channel,
              external_order_id: line.orderId,
              order_status: line.orderStatus ?? 'fulfilled',
              currency: line.orderCurrency ?? 'ZAR',
              gross_amount: initialGross,
              shipping_amount: line.orderShippingAmount !== undefined ? Math.max(0, line.orderShippingAmount) : 0,
              ordered_at: line.orderedAtIso,
              sla_breached: line.slaBreached,
              upload_id: uploadId,
            });
          } else {
            if (line.orderLevelTotal !== undefined) {
              if (!orderHasExplicitTotal.has(line.orderId)) {
                prevOrd.gross_amount = Math.max(0, line.orderLevelTotal);
                orderHasExplicitTotal.add(line.orderId);
              }
            } else if (!orderHasExplicitTotal.has(line.orderId)) {
              prevOrd.gross_amount = Number((Number(prevOrd.gross_amount) + Math.max(0, lineTotal)).toFixed(2));
            }
            prevOrd.sla_breached = Boolean(prevOrd.sla_breached) || line.slaBreached;
          }
        }

        if (line.unitsForHistory > 0 || line.rowRev !== undefined) {
          const histKey = `${pc.id}::${line.saleDate}`;
          const prevHist = salesAggMap.get(histKey) ?? {
            product_channel_id: pc.id,
            sale_date: line.saleDate,
            units_sold: 0,
            gross_revenue: 0,
            returned_units: 0,
          };
          const rev = line.rowRev ?? Number((line.unitsForHistory * unitPriceForOrder).toFixed(2));
          prevHist.units_sold += line.unitsForHistory;
          prevHist.gross_revenue = Number((prevHist.gross_revenue + Math.max(0, rev)).toFixed(2));
          prevHist.returned_units += Math.max(0, Math.round(line.rowRetUnits ?? 0));
          salesAggMap.set(histKey, prevHist);
        }
      }

      const orderIdByExternal = new Map<string, string>();
      const upsertedOrderPages = await runInBatches(
        chunkArray(Array.from(orderMap.values()), 500),
        5,
        async (chunk) => {
          const { data: upsertedOrds, error: ordErr } = await adminClient
            .from('orders')
            .upsert(chunk, { onConflict: 'workspace_id,channel,external_order_id' })
            .select('id, external_order_id');
          if (ordErr) throw ordErr;
          return upsertedOrds ?? [];
        },
      );
      for (const upsertedOrds of upsertedOrderPages) {
        for (const o of upsertedOrds) {
          orderIdByExternal.set(String(o.external_order_id), String(o.id));
        }
      }

      if (orderIdByExternal.size > 0) {
        const ordUuids = Array.from(orderIdByExternal.values());
        await runInBatches(chunkArray(ordUuids, 2500), 4, async (idChunk) => {
          const { error: delItemsErr } = await adminClient.rpc('delete_order_items_by_orders_batch', {
            p_workspace_id: workspaceId,
            p_order_ids: idChunk,
          });
          if (delItemsErr) throw delItemsErr;
        });

        const itemRows: Record<string, unknown>[] = [];
        for (const line of rawOrderLines) {
          if (!line.orderId || line.orderQty <= 0) continue;
          const ordUuid = orderIdByExternal.get(line.orderId);
          const pc = channelBySku.get(line.sku);
          if (!ordUuid || !pc) continue;
          const effPrice =
            line.unitPrice ??
            (pc.selling_price !== null && Number(pc.selling_price) > 0 ? Number(pc.selling_price) : 0);
          itemRows.push({
            workspace_id: workspaceId,
            order_id: ordUuid,
            product_channel_id: pc.id,
            channel_sku: line.sku,
            quantity: line.orderQty,
            unit_price: Math.max(0, effPrice),
          });
        }

        await runInBatches(chunkArray(itemRows, 500), 5, async (chunk) => {
          const { error: insItemsErr } = await adminClient.from('order_items').insert(chunk);
          if (insItemsErr) throw insItemsErr;
        });
      }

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
        await runInBatches(chunkArray(salesRows, 500), 5, async (chunk) => {
          const { error: salesErr } = await adminClient
            .from('sales_history')
            .upsert(chunk, { onConflict: 'workspace_id,product_channel_id,sale_date' });
          if (salesErr) throw salesErr;
        });
      }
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
        processed_rows: processedRows,
        skipped_rows: skippedRows,
        warning_rows: rowIssues.length,
        issues: rowIssues,
        readiness_score: readiness,
        processed_at: nowIso,
        analysis_status: 'pending',
        affected_skus_count: affectedSkus.length,
        analysis_error: null,
      })
      .eq('id', uploadId)
      .eq('workspace_id', workspaceId);
    if (doneErr) throw doneErr;

    // Split ingestion from War Room regeneration: enqueue async analysis job for affected SKUs only
    const { data: jobRow, error: jobErr } = await adminClient
      .from('workspace_analysis_jobs')
      .insert({
        workspace_id: workspaceId,
        upload_id: uploadId,
        requested_by: userId,
        channel,
        slot_id: slotId,
        affected_skus: affectedSkus,
        total_skus: affectedSkus.length,
        processed_skus: 0,
        status: 'pending',
      })
      .select('id')
      .single();
    if (jobErr || !jobRow) throw jobErr ?? new Error('Failed to queue async War Room analysis job.');

    return {
      uploadId,
      channel,
      slotId,
      processedRows,
      skippedRows,
      failedRows,
      recordsImported: importedCount,
      rowIssues,
      fieldMappingConfidence,
      mappedFields,
      readinessScore: readiness,
      affectedSkusCount: affectedSkus.length,
      analysisJobId: String(jobRow.id),
      analysisStatus: 'pending' as const,
    };
  } catch (err) {
    await adminClient
      .from('marketplace_uploads')
      .update({
        processing_status: 'failed',
        error_message: err instanceof Error ? err.message : 'Processing failed',
        processed_rows: processedRows,
        skipped_rows: skippedRows,
        warning_rows: rowIssues.length,
        issues: rowIssues,
      })
      .eq('id', uploadId)
      .eq('workspace_id', workspaceId);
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
  options?: {
    uploadedChannel?: MarketplaceChannel;
    userId?: string;
    affectedSkus?: string[];
    skipKpiRebuild?: boolean;
  },
) {
  const scopedSkus =
    options?.uploadedChannel && options?.affectedSkus && options.affectedSkus.length > 0
      ? Array.from(new Set(options.affectedSkus))
      : null;

  const wsRes = await adminClient
    .from('workspaces')
    .select('default_currency')
    .eq('id', workspaceId)
    .single();
  if (wsRes.error) throw wsRes.error;

  type IssueSummaryRow = {
    id: string;
    decision_key: string;
    status: string;
    channel: string;
    sku: string;
    product_title: string;
    category: string;
    title: string;
    root_cause: string;
  };
  type RecSummaryRow = {
    id: string;
    issue_id: string;
    decision_key: string;
    channel: string;
    sku: string;
    category: string;
    recommended_action: string;
    owner_role: string;
    lifecycle_status: string;
    estimated_net_margin_risk_14d: number;
    estimated_recoverable_margin_14d: number;
    verified_revenue_recovered: number;
  };
  type TaskSummaryRow = {
    id: string;
    task_code: string;
    issue_id: string;
    recommendation_id: string;
    status: string;
    assigned_role: string;
    assigned_user_id: string | null;
    due_date: string;
    resolution_time_hours: number | null;
    notes: string;
    evidence_file_name: string | null;
    evidence_path: string | null;
  };

  let productChannels: ExistingProductChannelRow[] = [];
  let products: ExistingProductRow[] = [];
  let currentSnaps: ExistingSnapshotRow[] = [];
  let existingIssues: IssueSummaryRow[] = [];
  let existingRecs: RecSummaryRow[] = [];
  let existingTasks: TaskSummaryRow[] = [];

  if (scopedSkus && options?.uploadedChannel) {
    const skuChunks = chunkArray(scopedSkus, 500);
    const [pcGroups, issGroups, recGroups, tskGroups] = await Promise.all([
      runInBatches(skuChunks, 5, async (chunk) => {
        const { data, error } = await adminClient
          .from('product_channels')
          .select(PC_SELECT_COLUMNS)
          .eq('workspace_id', workspaceId)
          .eq('channel', options.uploadedChannel!)
          .in('channel_sku', chunk);
        if (error) throw error;
        return (data ?? []) as ExistingProductChannelRow[];
      }),
      runInBatches(skuChunks, 5, async (chunk) => {
        const { data, error } = await adminClient
          .from('issues')
          .select('id, decision_key, status, channel, sku, product_title, category, title, root_cause')
          .eq('workspace_id', workspaceId)
          .eq('channel', options.uploadedChannel!)
          .in('sku', chunk);
        if (error) throw error;
        return (data ?? []) as IssueSummaryRow[];
      }),
      runInBatches(skuChunks, 5, async (chunk) => {
        const { data, error } = await adminClient
          .from('recommendations')
          .select(
            'id, issue_id, decision_key, channel, sku, category, recommended_action, owner_role, lifecycle_status, estimated_net_margin_risk_14d, estimated_recoverable_margin_14d, verified_revenue_recovered',
          )
          .eq('workspace_id', workspaceId)
          .eq('channel', options.uploadedChannel!)
          .in('sku', chunk);
        if (error) throw error;
        return (data ?? []) as RecSummaryRow[];
      }),
      runInBatches(skuChunks, 5, async (chunk) => {
        const { data, error } = await adminClient
          .from('tasks')
          .select(
            'id, task_code, issue_id, recommendation_id, status, assigned_role, assigned_user_id, due_date, resolution_time_hours, notes, evidence_file_name, evidence_path',
          )
          .eq('workspace_id', workspaceId)
          .eq('channel', options.uploadedChannel!)
          .in('sku', chunk);
        if (error) throw error;
        return (data ?? []) as TaskSummaryRow[];
      }),
    ]);

    productChannels = pcGroups.flat();
    existingIssues = issGroups.flat();
    existingRecs = recGroups.flat();
    existingTasks = tskGroups.flat();

    const prodIds = Array.from(new Set(productChannels.map((pc) => pc.product_id)));
    const pcIds = Array.from(new Set(productChannels.map((pc) => pc.id)));

    const [prodGroups, snapGroups] = await Promise.all([
      runInBatches(chunkArray(prodIds, 500), 5, async (chunk) => {
        const { data, error } = await adminClient
          .from('products')
          .select('id, master_sku, normalized_match_key, title, category, collection, brand, gtin_barcode, base_unit_cost')
          .eq('workspace_id', workspaceId)
          .in('id', chunk);
        if (error) throw error;
        return (data ?? []) as ExistingProductRow[];
      }),
      runInBatches(chunkArray(pcIds, 500), 5, async (chunk) => {
        const { data, error } = await adminClient
          .from('inventory_snapshots')
          .select(SNAP_SELECT_COLUMNS)
          .eq('workspace_id', workspaceId)
          .eq('is_current', true)
          .in('product_channel_id', chunk);
        if (error) throw error;
        return (data ?? []) as ExistingSnapshotRow[];
      }),
    ]);

    products = prodGroups.flat();
    currentSnaps = snapGroups.flat();
  } else {
    const channelFilter = options?.uploadedChannel;
    const [pcAll, prodAll, snapAll, issAll, recAll, tskAll] = await Promise.all([
      fetchAllPaged<ExistingProductChannelRow>((from, to) => {
        let q = adminClient.from('product_channels').select(PC_SELECT_COLUMNS).eq('workspace_id', workspaceId);
        if (channelFilter) q = q.eq('channel', channelFilter);
        return q.range(from, to);
      }),
      fetchAllPaged<ExistingProductRow>((from, to) =>
        adminClient
          .from('products')
          .select('id, master_sku, normalized_match_key, title, category, collection, brand, gtin_barcode, base_unit_cost')
          .eq('workspace_id', workspaceId)
          .range(from, to),
      ),
      fetchAllPaged<ExistingSnapshotRow>((from, to) =>
        adminClient
          .from('inventory_snapshots')
          .select(SNAP_SELECT_COLUMNS)
          .eq('workspace_id', workspaceId)
          .eq('is_current', true)
          .range(from, to),
      ),
      fetchAllPaged<IssueSummaryRow>((from, to) => {
        let q = adminClient
          .from('issues')
          .select('id, decision_key, status, channel, sku, product_title, category, title, root_cause')
          .eq('workspace_id', workspaceId);
        if (channelFilter) q = q.eq('channel', channelFilter);
        return q.range(from, to);
      }),
      fetchAllPaged<RecSummaryRow>((from, to) => {
        let q = adminClient
          .from('recommendations')
          .select(
            'id, issue_id, decision_key, channel, sku, category, recommended_action, owner_role, lifecycle_status, estimated_net_margin_risk_14d, estimated_recoverable_margin_14d, verified_revenue_recovered',
          )
          .eq('workspace_id', workspaceId);
        if (channelFilter) q = q.eq('channel', channelFilter);
        return q.range(from, to);
      }),
      fetchAllPaged<TaskSummaryRow>((from, to) => {
        let q = adminClient
          .from('tasks')
          .select(
            'id, task_code, issue_id, recommendation_id, status, assigned_role, assigned_user_id, due_date, resolution_time_hours, notes, evidence_file_name, evidence_path',
          )
          .eq('workspace_id', workspaceId);
        if (channelFilter) q = q.eq('channel', channelFilter);
        return q.range(from, to);
      }),
    ]);

    productChannels = pcAll;
    products = prodAll;
    currentSnaps = snapAll;
    existingIssues = issAll;
    existingRecs = recAll;
    existingTasks = tskAll;
  }

  const sym = getCurrencySymbol(wsRes.data?.default_currency);

  const prodById = new Map<string, ExistingProductRow>();
  for (const p of products) prodById.set(p.id, p);

  const snapByPcId = new Map<string, ExistingSnapshotRow>();
  for (const s of currentSnaps) snapByPcId.set(s.product_channel_id, s);

  const existingIssueByKey = new Map<string, (typeof existingIssues)[number]>();
  for (const iss of existingIssues) existingIssueByKey.set(String(iss.decision_key), iss);

  const existingRecByKey = new Map<string, (typeof existingRecs)[number]>();
  for (const rec of existingRecs) existingRecByKey.set(String(rec.decision_key), rec);

  const existingTaskByCode = new Map<string, (typeof existingTasks)[number]>();
  const existingTaskByRecId = new Map<string, (typeof existingTasks)[number]>();
  for (const t of existingTasks) {
    existingTaskByCode.set(String(t.task_code), t);
    existingTaskByRecId.set(String(t.recommendation_id), t);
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

  interface CandidateEntry {
    decisionKey: string;
    row: ExistingProductChannelRow;
    snap: ExistingSnapshotRow | undefined;
    title: string;
    econ: ReturnType<typeof calculateUnitEconomics> | null;
    category: string;
    severity: 'critical' | 'high' | 'medium';
    titleIssue: string;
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
    isRejectedOrDismissed: boolean;
    isVerifiedRegression: boolean;
    isClosedLocally: boolean;
    preservedIssueStatus: string;
    taskCode: string;
    prevTask?: (typeof existingTasks)[number];
  }

  const allCandidates: CandidateEntry[] = [];

  for (const row of productChannels) {
    const snap = snapByPcId.get(row.id);
    const prod = prodById.get(row.product_id);
    const displayTitle = row.channel_title || prod?.title || row.channel_sku;

    const hasPrice = row.selling_price !== null && Number(row.selling_price) > 0;
    const hasCost = row.unit_cost !== null && Number(row.unit_cost) > 0;
    const hasVelocity = snap?.daily_velocity !== null && snap?.daily_velocity !== undefined;
    const velocity = hasVelocity ? Number(snap!.daily_velocity) : 0;
    const hasStock = snap?.stock_on_hand !== null && snap?.stock_on_hand !== undefined;
    const availInventory = hasStock ? Number(snap!.available_inventory ?? snap!.stock_on_hand ?? 0) : null;
    const daysCover = snap?.days_cover !== null && snap?.days_cover !== undefined ? Number(snap!.days_cover) : null;
    const leadTimeDays =
      snap?.lead_time_days !== null && snap?.lead_time_days !== undefined ? Number(snap!.lead_time_days) : null;

    const econ = hasPrice
      ? calculateUnitEconomics({
          selling_price: Number(row.selling_price),
          unit_cost: Number(row.unit_cost ?? 0),
          marketplace_fee_pct: Number(row.marketplace_fee_pct ?? CHANNEL_DEFAULT_FEE[row.channel]),
          fulfillment_cost: Number(row.fulfillment_cost ?? 0),
          shipping_cost: Number(row.shipping_cost ?? 0),
          vat_rate_pct: Number(row.vat_rate_pct ?? 15),
          ad_cost_per_unit: Number(row.ad_cost_per_unit ?? 0),
          min_margin_pct: Number(row.min_margin_pct ?? 10),
        })
      : null;

    const positiveMargin = econ && hasPrice ? Math.max(0, econ.netUnitProfit) : 0;
    const vel14d = velocity * 14;
    const revRisk14d = hasPrice ? Math.round(vel14d * Number(row.selling_price)) : 0;
    const marginRisk14d = Math.round(vel14d * positiveMargin);

    const rowCandidates: Array<Omit<
      CandidateEntry,
      'row' | 'snap' | 'title' | 'econ' | 'isRejectedOrDismissed' | 'isVerifiedRegression' | 'isClosedLocally' | 'preservedIssueStatus' | 'taskCode' | 'prevTask'
    >> = [];

    if (hasPrice && hasCost && econ && (econ.isLossMaking || econ.belowMinMargin) && velocity > 0) {
      const loss14d = econ.isLossMaking
        ? Math.round(Math.abs(econ.netUnitProfit) * vel14d)
        : Math.round((econ.safeMinimumPrice - Number(row.selling_price)) * vel14d * 0.75);
      const impact = Math.max(150, loss14d);
      rowCandidates.push({
        decisionKey: `DEC-${row.channel}-${row.channel_sku}-MARGIN`,
        category: 'pricing',
        severity: econ.isLossMaking ? 'critical' : 'high',
        titleIssue: econ.isLossMaking ? 'Negative Unit Profit (Loss-Making SKU)' : 'Margin Below Commercial Safety Floor',
        rootCause: `Net profit is ${fmtCurr(econ.netUnitProfit, sym)}/unit (${econ.netMarginPct}% vs ${row.min_margin_pct}% floor).`,
        actionType: 'fix_margin',
        recommendedAction: `Raise price to Safe Minimum ${fmtCurr(econ.safeMinimumPrice, sym)} (Break-Even ${fmtCurr(econ.breakEvenPrice, sym)}), bundle into 2-pack, or pause paid ads.`,
        expectedResult: `Stops ${fmtCurr(impact, sym)} in 14-day margin erosion.`,
        ownerRole: 'Marketplace Manager',
        safetyBlockedPriceCut: true,
        suggestedTargetPrice: econ.safeMinimumPrice,
        revRisk14d,
        marginRisk14d: impact,
        recMargin14d: Math.round(impact * 0.85),
        confidence: 93,
        ruleTriggered: econ.isLossMaking ? 'Net Unit Profit <= 0' : `Net Margin < ${row.min_margin_pct}%`,
        calculation: `Break-Even ${fmtCurr(econ.breakEvenPrice, sym)} | Safe Min ${fmtCurr(econ.safeMinimumPrice, sym)}`,
        rootCauseMetrics: [
          { label: 'Net Profit / Unit', value: fmtCurr(econ.netUnitProfit, sym), tone: 'critical' },
          { label: 'Break-Even Price', value: fmtCurr(econ.breakEvenPrice, sym), tone: 'warning' },
          { label: 'Safe Minimum Price', value: fmtCurr(econ.safeMinimumPrice, sym), tone: 'neutral' },
        ],
      });
    }

    if (row.listing_status === 'non_buyable') {
      const missingParts: string[] = [];
      if (row.has_barcode_gtin === false) missingParts.push('missing GTIN/barcode');
      if (row.has_brand_attribute === false) missingParts.push('missing brand tag');
      if (row.image_count !== null && row.image_count < 4) missingParts.push(`only ${row.image_count} images`);
      if (row.category_compliant === false) missingParts.push('category compliance failed');
      const rec = Math.round(marginRisk14d * 0.88);
      rowCandidates.push({
        decisionKey: `DEC-${row.channel}-${row.channel_sku}-NONBUYABLE`,
        category: row.channel === 'leroy_merlin' && row.category_compliant === false ? 'category_compliance' : 'buyability',
        severity: 'critical',
        titleIssue: row.channel === 'leroy_merlin' ? 'Category Compliance & Non-Buyable Offer' : 'Non-Buyable Offer Hold',
        rootCause: `Offer flagged non-buyable (${missingParts.join(', ') || 'listing compliance hold'})${availInventory !== null ? ` with ${availInventory} units stranded` : ''}.`,
        actionType: row.channel === 'leroy_merlin' ? 'complete_attributes' : 'restore_buyability',
        recommendedAction: `Populate missing catalog fields (${missingParts.join(', ') || 'feed attributes'}) and re-submit marketplace feed.`,
        expectedResult: `Restores buyable status and recovers ${fmtCurr(rec, sym)} in 14d net margin.`,
        ownerRole: row.channel === 'takealot' ? 'Marketplace Manager' : 'Content Manager',
        safetyBlockedPriceCut: false,
        revRisk14d,
        marginRisk14d,
        recMargin14d: rec,
        confidence: 92,
        ruleTriggered: `Listing Status == "non_buyable"`,
        calculation: `${velocity}/d × 14d × ${fmtCurr(positiveMargin, sym)} net unit margin = ${fmtCurr(marginRisk14d, sym)}`,
        rootCauseMetrics: [
          { label: 'Status', value: 'Non-Buyable', tone: 'critical' },
          { label: 'Available Stock', value: availInventory !== null ? `${availInventory} units` : 'Pending upload', tone: 'neutral' },
          {
            label: 'Attributes',
            value: row.attribute_completion_pct !== null ? `${row.attribute_completion_pct}%` : 'Pending',
            tone: row.attribute_completion_pct !== null && row.attribute_completion_pct < 80 ? 'critical' : 'warning',
          },
        ],
      });
    }

    if (
      row.listing_status === 'suppressed' ||
      (row.listing_status === 'draft' && availInventory !== null && availInventory > 0)
    ) {
      const rec = Math.round(marginRisk14d * 0.78);
      rowCandidates.push({
        decisionKey: `DEC-${row.channel}-${row.channel_sku}-LISTING`,
        category: 'listing_quality',
        severity: 'critical',
        titleIssue: row.listing_status === 'draft' ? 'Draft SKU Holding Live Inventory' : 'Suppressed Marketplace Listing',
        rootCause: `Listing is "${row.listing_status}" (${row.attribute_completion_pct ?? '—'}% attributes, ${row.image_count ?? '—'} images)${availInventory !== null ? ` while ${availInventory} units sit in stock` : ''}.`,
        actionType: 'enrich_listing',
        recommendedAction: `Raise attribute completion to 100%, upload 5+ images, and publish/appeal listing status.`,
        expectedResult: `Unlocks ${fmtCurr(rec, sym)} in 14d net margin.`,
        ownerRole: 'Content Manager',
        safetyBlockedPriceCut: false,
        revRisk14d,
        marginRisk14d,
        recMargin14d: rec,
        confidence: 86,
        ruleTriggered: `Listing Status == "${row.listing_status}"`,
        calculation: `${velocity}/d × 14d × ${fmtCurr(positiveMargin, sym)} = ${fmtCurr(marginRisk14d, sym)}`,
        rootCauseMetrics: [
          { label: 'Status', value: row.listing_status, tone: 'critical' },
          { label: 'Attributes', value: row.attribute_completion_pct !== null ? `${row.attribute_completion_pct}%` : '—', tone: 'warning' },
          { label: 'Images', value: row.image_count !== null ? `${row.image_count}` : '—', tone: 'warning' },
        ],
      });
    }

    if (
      hasPrice &&
      econ &&
      row.buy_box_price !== null &&
      row.buy_box_owned === false &&
      row.listing_status === 'active'
    ) {
      const bbMarginRisk = Math.round(marginRisk14d * 0.65);
      const bbRec = Math.round(bbMarginRisk * 0.72);
      if (!hasCost || !econ.hasValidCost) {
        rowCandidates.push({
          decisionKey: `DEC-${row.channel}-${row.channel_sku}-BUYBOX`,
          category: 'buy_box',
          severity: 'high',
          titleIssue: 'Buy Box Ownership Loss (Missing Cost Data)',
          rootCause: `Your price ${fmtCurr(Number(row.selling_price), sym)} trails Buy Box ${fmtCurr(Number(row.buy_box_price), sym)}, but unit cost (COGS) is missing so price cuts are blocked.`,
          actionType: 'bundle_or_pause_ads',
          recommendedAction: `Upload verified unit_cost (COGS) before repricing to Buy Box ${fmtCurr(Number(row.buy_box_price), sym)}, or launch a multipack bundle.`,
          expectedResult: `Protects unit margin while resolving ${fmtCurr(bbRec, sym)} Buy Box exposure.`,
          ownerRole: 'Marketplace Manager',
          safetyBlockedPriceCut: true,
          suggestedTargetPrice: undefined,
          revRisk14d: Math.round(revRisk14d * 0.65),
          marginRisk14d: bbMarginRisk,
          recMargin14d: bbRec,
          confidence: 82,
          ruleTriggered: 'Buy Box Lost & Missing Cost Data (Reprice Blocked)',
          calculation: `Your Price ${fmtCurr(Number(row.selling_price), sym)} vs Buy Box ${fmtCurr(Number(row.buy_box_price), sym)} | Safe Min: Missing Cost Data`,
          rootCauseMetrics: [
            { label: 'Your Price', value: fmtCurr(Number(row.selling_price), sym), tone: 'warning' },
            { label: 'Buy Box Price', value: fmtCurr(Number(row.buy_box_price), sym), tone: 'critical' },
            { label: 'Safe Minimum', value: 'Missing Cost Data', tone: 'warning' },
          ],
        });
      } else {
        const targetEcon = calculateUnitEconomics(
          {
            selling_price: Number(row.selling_price),
            unit_cost: Number(row.unit_cost ?? 0),
            marketplace_fee_pct: Number(row.marketplace_fee_pct ?? CHANNEL_DEFAULT_FEE[row.channel]),
            fulfillment_cost: Number(row.fulfillment_cost ?? 0),
            shipping_cost: Number(row.shipping_cost ?? 0),
            vat_rate_pct: Number(row.vat_rate_pct ?? 15),
            ad_cost_per_unit: Number(row.ad_cost_per_unit ?? 0),
            min_margin_pct: Number(row.min_margin_pct ?? 10),
          },
          Number(row.buy_box_price),
        );
        const safeToMatch = !targetEcon.isLossMaking && !targetEcon.belowMinMargin;
        rowCandidates.push({
          decisionKey: `DEC-${row.channel}-${row.channel_sku}-BUYBOX`,
          category: 'buy_box',
          severity: 'high',
          titleIssue: safeToMatch
            ? 'Lost Buy Box (Margin-Safe Reprice Available)'
            : 'Lost Buy Box (Price Cut Blocked by Margin Floor)',
          rootCause: `Your price ${fmtCurr(Number(row.selling_price), sym)} trails Buy Box ${fmtCurr(Number(row.buy_box_price), sym)}; Safe Min Floor is ${fmtCurr(econ.safeMinimumPrice, sym)}.`,
          actionType: safeToMatch ? 'reprice_buybox' : 'bundle_or_pause_ads',
          recommendedAction: safeToMatch
            ? `Match Buy Box at ${fmtCurr(Number(row.buy_box_price), sym)} (preserves ${targetEcon.netMarginPct}% net margin above ${row.min_margin_pct}% floor).`
            : `Do NOT cut below Safe Min ${fmtCurr(econ.safeMinimumPrice, sym)}. Launch a 2-pack multipack or pause paid ads.`,
          expectedResult: `Recovers ${fmtCurr(bbRec, sym)} 14d net margin without eroding unit profitability.`,
          ownerRole: 'Marketplace Manager',
          safetyBlockedPriceCut: !safeToMatch,
          suggestedTargetPrice: safeToMatch ? Number(row.buy_box_price) : econ.safeMinimumPrice,
          revRisk14d: Math.round(revRisk14d * 0.65),
          marginRisk14d: bbMarginRisk,
          recMargin14d: bbRec,
          confidence: 88,
          ruleTriggered: safeToMatch ? 'Buy Box Lost & Target >= Safe Min' : 'Buy Box Below Commercial Safety Floor',
          calculation: `Current ${fmtCurr(Number(row.selling_price), sym)} vs Buy Box ${fmtCurr(Number(row.buy_box_price), sym)} (Safe Min ${fmtCurr(econ.safeMinimumPrice, sym)})`,
          rootCauseMetrics: [
            { label: 'Your Price', value: fmtCurr(Number(row.selling_price), sym), tone: 'warning' },
            { label: 'Buy Box Price', value: fmtCurr(Number(row.buy_box_price), sym), tone: 'critical' },
            { label: 'Safe Minimum', value: fmtCurr(econ.safeMinimumPrice, sym), tone: 'neutral' },
          ],
        });
      }
    }

    if (
      snap &&
      hasStock &&
      hasVelocity &&
      velocity > 0 &&
      daysCover !== null &&
      leadTimeDays !== null &&
      daysCover < leadTimeDays
    ) {
      const uncovered = Math.min(14, Math.max(1, Math.round(leadTimeDays - daysCover)));
      const sRev = hasPrice ? Math.round(velocity * Number(row.selling_price) * uncovered) : 0;
      const sMargin = Math.round(velocity * positiveMargin * uncovered);
      const reorder = Math.max(25, Math.ceil(velocity * (leadTimeDays + 21) - (availInventory ?? 0)));
      rowCandidates.push({
        decisionKey: `DEC-${row.channel}-${row.channel_sku}-STOCKOUT`,
        category: 'stockout',
        severity: daysCover <= 7 ? 'critical' : 'high',
        titleIssue: 'Stockout Risk',
        rootCause: `Available Inventory ${availInventory ?? 0} (${snap.stock_on_hand ?? 0} + ${snap.inbound_stock ?? 0} inbound - ${snap.reserved_stock ?? 0} reserved) = ${daysCover}d cover vs ${leadTimeDays}d lead time.`,
        actionType: 'replenish_stock',
        recommendedAction: `Issue supplier PO for ${reorder} units immediately and throttle paid ads if cover drops < 5d.`,
        expectedResult: `Protects ${fmtCurr(Math.round(sMargin * 0.78), sym)} net margin across ${uncovered}d uncovered window.`,
        ownerRole: 'Inventory Manager',
        safetyBlockedPriceCut: false,
        suggestedReorderUnits: reorder,
        revRisk14d: sRev,
        marginRisk14d: sMargin,
        recMargin14d: Math.round(sMargin * 0.78),
        confidence: 89,
        ruleTriggered: `Days Cover (${daysCover}d) < Lead Time (${leadTimeDays}d)`,
        calculation: `${uncovered}d × ${velocity}/day × ${fmtCurr(positiveMargin, sym)} net profit`,
        rootCauseMetrics: [
          { label: 'Available Cover', value: `${daysCover}d`, tone: 'critical' },
          { label: 'Lead Time', value: `${leadTimeDays}d`, tone: 'warning' },
          { label: 'Reorder Qty', value: `${reorder} units`, tone: 'neutral' },
        ],
      });
    }

    if (row.return_rate_pct !== null && Number(row.return_rate_pct) > 6 && velocity > 0) {
      const retPct = Number(row.return_rate_pct);
      const retCost = Math.round(
        vel14d * (retPct / 100) * (Number(row.fulfillment_cost ?? 0) + Number(row.shipping_cost ?? 0) + positiveMargin),
      );
      rowCandidates.push({
        decisionKey: `DEC-${row.channel}-${row.channel_sku}-RETURNS`,
        category: 'returns',
        severity: retPct >= 10 ? 'critical' : 'high',
        titleIssue: 'Return Rate Spike (>6%)',
        rootCause: `Return rate ${retPct}% exceeds 6% commercial threshold.`,
        actionType: 'audit_returns',
        recommendedAction: 'Audit return codes, tighten spec sheet/packaging QA, and resolve top defect driver.',
        expectedResult: `Cuts 14d reverse-logistics exposure by ${fmtCurr(Math.round(retCost * 0.65), sym)}.`,
        ownerRole: 'Content Manager',
        safetyBlockedPriceCut: false,
        revRisk14d: Math.round(revRisk14d * (retPct / 100)),
        marginRisk14d: retCost,
        recMargin14d: Math.round(retCost * 0.65),
        returnExposure: retCost,
        confidence: 87,
        ruleTriggered: `Return Rate (${retPct}%) > 6%`,
        calculation: `14d expected returns × (fulfillment + shipping + unit margin) = ${fmtCurr(retCost, sym)}`,
        rootCauseMetrics: [
          { label: 'Return Rate', value: `${retPct}%`, tone: 'critical' },
          { label: '14d Exposure', value: fmtCurr(retCost, sym), tone: 'warning' },
          {
            label: 'Rating',
            value: row.review_rating !== null ? `${row.review_rating}★` : '—',
            tone: row.review_rating !== null && row.review_rating < 3.8 ? 'critical' : 'neutral',
          },
        ],
      });
    }

    if (snap?.dispatch_sla_breach_pct !== null && snap?.dispatch_sla_breach_pct !== undefined && Number(snap.dispatch_sla_breach_pct) > 4) {
      const breachPct = Number(snap.dispatch_sla_breach_pct);
      const slaMargin = Math.round(marginRisk14d * 0.4);
      const slaRec = Math.round(slaMargin * 0.8);
      rowCandidates.push({
        decisionKey: `DEC-${row.channel}-${row.channel_sku}-SLA`,
        category: 'sla_breach',
        severity: 'high',
        titleIssue: 'Dispatch SLA Breach (>4%)',
        rootCause: `Late dispatch rate reached ${breachPct}% vs 4% marketplace threshold.`,
        actionType: 'resolve_sla',
        recommendedAction: 'Pre-pack top movers prior to courier cutoff and update handling lead time.',
        expectedResult: `Protects seller standing and ${fmtCurr(slaRec, sym)} 14d net margin.`,
        ownerRole: 'Marketplace Manager',
        safetyBlockedPriceCut: false,
        revRisk14d: Math.round(revRisk14d * 0.4),
        marginRisk14d: slaMargin,
        recMargin14d: slaRec,
        confidence: 84,
        ruleTriggered: `Dispatch SLA Breach (${breachPct}%) > 4%`,
        calculation: `40% of 14d SKU margin exposed to order throttling = ${fmtCurr(slaMargin, sym)}`,
        rootCauseMetrics: [
          { label: 'Late Dispatch', value: `${breachPct}%`, tone: 'critical' },
          { label: 'Max Allowed', value: '4.0%', tone: 'neutral' },
        ],
      });
    }

    if (
      row.channel === 'amazon_vendor' &&
      snap &&
      (snap.asn_compliance_ok === false ||
        (snap.chargeback_risk_amount !== null && Number(snap.chargeback_risk_amount) > 0) ||
        (snap.po_fill_rate_pct !== null && Number(snap.po_fill_rate_pct) < 90))
    ) {
      const cb = Math.round(Number(snap.chargeback_risk_amount ?? 0) || marginRisk14d * 0.5);
      rowCandidates.push({
        decisionKey: `DEC-${row.channel}-${row.channel_sku}-VENDOR-ASN`,
        category: 'vendor_asn',
        severity: 'critical',
        titleIssue: 'Vendor ASN Non-Compliance & Chargeback Risk',
        rootCause: `PO fill rate ${snap.po_fill_rate_pct ?? '—'}% with EDI 856 ASN discrepancy creating ${fmtCurr(cb, sym)} chargeback exposure.`,
        actionType: 'resolve_asn_po',
        recommendedAction: `Attach carrier POD, dispute chargeback in Vendor Central, and align EDI 856 ASN mapping.`,
        expectedResult: `Recovers ${fmtCurr(Math.round(cb * 0.78), sym)} in disputable vendor deductions.`,
        ownerRole: 'Vendor Operations Manager',
        safetyBlockedPriceCut: false,
        revRisk14d: cb,
        marginRisk14d: cb,
        recMargin14d: Math.round(cb * 0.78),
        confidence: 90,
        ruleTriggered: 'ASN Compliance Failed or PO Fill Rate < 90%',
        calculation: `Disputable Vendor Chargebacks = ${fmtCurr(cb, sym)}`,
        rootCauseMetrics: [
          { label: 'PO Fill Rate', value: snap.po_fill_rate_pct !== null ? `${snap.po_fill_rate_pct}%` : '—', tone: 'critical' },
          { label: 'Chargeback Risk', value: fmtCurr(cb, sym), tone: 'critical' },
        ],
      });
    }

    if (
      daysCover !== null &&
      daysCover > 150 &&
      availInventory !== null &&
      availInventory > 0 &&
      velocity > 0
    ) {
      const daysCoverLabel = daysCover > 365 ? '>365d' : `${daysCover}d`;
      const excessUnits = Math.max(1, Math.round(availInventory - velocity * 90));
      const unitCostVal = hasCost ? Number(row.unit_cost) : 0;
      const trapped = hasCost ? Math.round(excessUnits * unitCostVal) : 0;
      const storageFee = Math.round(excessUnits * 18);
      const storageImpact = estimateAgedStorageExposure(storageFee);
      rowCandidates.push({
        decisionKey: `DEC-${row.channel}-${row.channel_sku}-AGED`,
        category: 'aged_storage',
        severity: daysCover > 240 ? 'critical' : 'high',
        titleIssue: 'Aged Inventory & Storage Fee Exposure (>150d Cover)',
        rootCause: `${daysCoverLabel} cover holds ${excessUnits} excess units above 90d threshold.`,
        actionType: 'liquidate_dead_stock',
        recommendedAction: `Bundle excess stock or rebalance to high-velocity channel${econ && econ.hasValidCost ? ` while staying above Break-Even ${fmtCurr(econ.breakEvenPrice, sym)}` : ''}.`,
        expectedResult: hasCost
          ? `Unlocks ${fmtCurr(trapped, sym)} trapped working capital and cuts ${fmtCurr(storageFee, sym)}/mo storage fees.`
          : `Cuts ${fmtCurr(storageFee, sym)}/mo storage fees (upload unit_cost to value trapped capital).`,
        ownerRole: 'Inventory Manager',
        safetyBlockedPriceCut: false,
        revRisk14d: storageImpact.revenueRisk14d,
        marginRisk14d: storageImpact.marginRisk14d,
        recMargin14d: storageImpact.recoverableMargin14d,
        workingCapital: trapped,
        storageExposure: storageFee,
        confidence: 86,
        ruleTriggered: `Days Cover (${daysCoverLabel}) > 150d`,
        calculation: hasCost
          ? `${excessUnits} excess units × ${fmtCurr(unitCostVal, sym)} COGS = ${fmtCurr(trapped, sym)} capital`
          : `${excessUnits} excess units (Missing Cost Data) | ${fmtCurr(storageFee, sym)}/mo storage`,
        rootCauseMetrics: [
          { label: 'Days Cover', value: daysCoverLabel, tone: 'warning' },
          { label: 'Capital Trapped', value: hasCost ? fmtCurr(trapped, sym) : 'Missing Cost Data', tone: 'warning' },
          { label: 'Storage Penalty', value: `${fmtCurr(storageFee, sym)}/mo`, tone: 'critical' },
        ],
      });
    }

    let skuMaxRev = 0;
    let skuMaxMargin = 0;
    let skuMaxRec = 0;

    for (const c of rowCandidates) {
      activeDecisionKeys.add(c.decisionKey);

      const prevIssue = existingIssueByKey.get(c.decisionKey);
      const prevRec = existingRecByKey.get(c.decisionKey);
      const taskCode = `TSK-${c.decisionKey.replace(/^DEC-/, '')}`;
      const prevTask = existingTaskByCode.get(taskCode);

      const isRejectedOrDismissed =
        prevRec?.lifecycle_status === 'rejected' ||
        prevIssue?.status === 'dismissed' ||
        prevTask?.status === 'Cancelled';

      const isVerifiedRegression =
        (prevRec?.lifecycle_status === 'verified' ||
          prevRec?.lifecycle_status === 'implemented' ||
          prevTask?.status === 'Resolved') &&
        options?.uploadedChannel === row.channel;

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

      const preservedIssueStatus = isRejectedOrDismissed
        ? 'dismissed'
        : isClosedLocally
          ? prevIssue?.status ?? 'resolved'
          : isVerifiedRegression
            ? 'open'
            : prevIssue?.status ?? 'open';

      allCandidates.push({
        ...c,
        row,
        snap,
        title: displayTitle,
        econ,
        isRejectedOrDismissed,
        isVerifiedRegression,
        isClosedLocally,
        preservedIssueStatus,
        taskCode,
        prevTask,
      });
    }

    total14dRevRisk += skuMaxRev;
    total14dMarginRisk += skuMaxMargin;
    totalRecoverableMargin += skuMaxRec;
  }

  // ------------------------------------------------------------------------
  // BULK UPSERT ISSUES -> RECOMMENDATIONS -> TRUST_AUDITS -> TASKS
  // ------------------------------------------------------------------------
  const issueIdByKey = new Map<string, string>();
  const issueUpserts = allCandidates.map((c) => {
    const payload: Record<string, unknown> = {
      workspace_id: workspaceId,
      decision_key: c.decisionKey,
      product_channel_id: c.row.id,
      channel: c.row.channel,
      sku: c.row.channel_sku,
      product_title: c.title,
      category: c.category,
      severity: c.severity,
      title: c.titleIssue,
      root_cause: c.rootCause,
      root_cause_metrics: c.rootCauseMetrics,
      status: c.preservedIssueStatus,
    };
    if (c.preservedIssueStatus === 'open' || c.preservedIssueStatus === 'in_progress') {
      payload.resolved_at = null;
    }
    return payload;
  });

  const upIssPages = await runInBatches(chunkArray(issueUpserts, 500), 4, async (chunk) => {
    const { data: upIss, error: issErr } = await adminClient
      .from('issues')
      .upsert(chunk, { onConflict: 'workspace_id,decision_key' })
      .select('id, decision_key');
    if (issErr) throw issErr;
    return upIss ?? [];
  });
  for (const upIss of upIssPages) {
    for (const iss of upIss) {
      issueIdByKey.set(String(iss.decision_key), String(iss.id));
    }
  }

  const recIdByKey = new Map<string, string>();
  const recUpserts = allCandidates.map((c) => {
    const issueId = issueIdByKey.get(c.decisionKey);
    const payload: Record<string, unknown> = {
      workspace_id: workspaceId,
      issue_id: issueId,
      decision_key: c.decisionKey,
      channel: c.row.channel,
      sku: c.row.channel_sku,
      category: c.category,
      action_type: c.actionType,
      recommended_action: c.recommendedAction,
      expected_result: c.expectedResult,
      owner_role: c.ownerRole,
      due_date: todayDate,
      safety_blocked_price_cut: c.safetyBlockedPriceCut,
      suggested_target_price: c.suggestedTargetPrice ?? null,
      suggested_reorder_units: c.suggestedReorderUnits ?? null,
      unit_economics: c.econ ?? {},
      estimated_revenue_at_risk_14d: c.revRisk14d,
      estimated_net_margin_risk_14d: c.marginRisk14d,
      estimated_recoverable_margin_14d: c.recMargin14d,
      working_capital_trapped: c.workingCapital ?? 0,
      storage_fee_exposure: c.storageExposure ?? 0,
      return_cost_exposure_14d: c.returnExposure ?? 0,
      confidence_score: c.confidence,
      priority_score: c.recMargin14d,
    };
    if (c.isVerifiedRegression) {
      payload.lifecycle_status = 'presented';
      payload.accepted_at = null;
      payload.implemented_at = null;
      payload.rejected_at = null;
      payload.verified_at = null;
      payload.verified_revenue_recovered = 0;
    }
    return payload;
  });

  const upRecPages = await runInBatches(chunkArray(recUpserts, 500), 4, async (chunk) => {
    const { data: upRecs, error: recErr } = await adminClient
      .from('recommendations')
      .upsert(chunk, { onConflict: 'workspace_id,decision_key' })
      .select('id, decision_key');
    if (recErr) throw recErr;
    return upRecs ?? [];
  });
  for (const upRecs of upRecPages) {
    for (const r of upRecs) {
      recIdByKey.set(String(r.decision_key), String(r.id));
    }
  }

  const auditUpserts = allCandidates.map((c) => {
    const recId = recIdByKey.get(c.decisionKey);
    const priceLabel =
      c.row.selling_price !== null ? fmtCurr(Number(c.row.selling_price), sym) : 'unpriced';
    const costLabel = c.row.unit_cost !== null ? fmtCurr(Number(c.row.unit_cost), sym) : 'unknown';
    const availLabel =
      c.snap?.available_inventory !== null && c.snap?.available_inventory !== undefined
        ? `${c.snap.available_inventory} avail`
        : 'stock pending';
    const velLabel =
      c.snap?.daily_velocity !== null && c.snap?.daily_velocity !== undefined
        ? `${c.snap.daily_velocity}/d`
        : 'velocity pending';

    return {
      workspace_id: workspaceId,
      recommendation_id: recId,
      data_used: `Price ${priceLabel}, Cost ${costLabel}, Stock ${availLabel}, Velocity ${velLabel}`,
      rule_triggered: c.ruleTriggered,
      calculation: c.calculation,
      confidence_basis: `${c.confidence}% — Calculated from live Supabase catalog & inventory snapshot`,
      if_do_nothing: `14d margin exposure of ${fmtCurr(c.marginRisk14d, sym)}`,
      if_act: c.expectedResult,
    };
  });

  const regressedTaskIds: string[] = [];
  const taskUpserts = allCandidates.map((c) => {
    const issueId = issueIdByKey.get(c.decisionKey);
    const recId = recIdByKey.get(c.decisionKey);
    const avail = Number(c.snap?.available_inventory ?? 0);
    const playbook = buildEdgePlaybook(
      c.category,
      c.row.channel,
      c.row.channel_sku,
      avail,
      c.suggestedReorderUnits,
      c.suggestedTargetPrice,
    );

    if (c.isVerifiedRegression && c.prevTask?.id) {
      regressedTaskIds.push(c.prevTask.id);
    }

    const payload: Record<string, unknown> = {
      workspace_id: workspaceId,
      issue_id: issueId,
      recommendation_id: recId,
      task_code: c.taskCode,
      channel: c.row.channel,
      sku: c.row.channel_sku,
      product_title: c.title,
      category: c.category,
      priority: c.severity,
      // Data Integrity #10: Always preserve manual task assignee, due date, and notes even on regression
      assigned_role: c.prevTask ? c.prevTask.assigned_role : c.ownerRole,
      assigned_user_id: c.prevTask ? c.prevTask.assigned_user_id : null,
      due_date: c.prevTask ? c.prevTask.due_date : todayDate,
      notes: c.prevTask ? c.prevTask.notes : '',
      playbook,
    };
    if (c.isVerifiedRegression) {
      payload.status = 'Open';
      payload.resolved_at = null;
      payload.recovered_revenue_actual = null;
      payload.resolution_time_hours = null;
    }
    return payload;
  });

  await Promise.all([
    runInBatches(chunkArray(auditUpserts, 500), 4, async (chunk) => {
      const { error: auditErr } = await adminClient
        .from('trust_audits')
        .upsert(chunk, { onConflict: 'recommendation_id' });
      if (auditErr) throw auditErr;
    }),
    runInBatches(chunkArray(taskUpserts, 500), 4, async (chunk) => {
      const { error: taskErr } = await adminClient
        .from('tasks')
        .upsert(chunk, { onConflict: 'workspace_id,task_code' });
      if (taskErr) throw taskErr;
    }),
  ]);

  // Data Integrity #7: Mark prior verified resolution_history rows as 'superseded' on verified regressions
  await runInBatches(chunkArray(regressedTaskIds, 500), 4, async (chunk) => {
    const { error: supErr } = await adminClient
      .from('resolution_history')
      .update({
        status: 'superseded',
        superseded_at: nowIso,
        superseded_reason: 'Issue regressed in subsequent marketplace upload.',
      })
      .eq('workspace_id', workspaceId)
      .in('task_id', chunk)
      .eq('status', 'verified');
    if (supErr) throw supErr;
  });

  // ------------------------------------------------------------------------
  // LIFECYCLE RECONCILIATION: CLOSE FIXED ISSUES/TASKS & EVIDENCE-GATED VERIFICATION
  // ------------------------------------------------------------------------
  const issueIdsToClose: string[] = [];
  for (const [decisionKey, iss] of existingIssueByKey.entries()) {
    if (!activeDecisionKeys.has(decisionKey) && (iss.status === 'open' || iss.status === 'in_progress')) {
      issueIdsToClose.push(iss.id);
    }
  }

  await runInBatches(chunkArray(issueIdsToClose, 500), 4, async (chunk) => {
    const [{ error: closeIssErr }, { error: closeTaskErr }] = await Promise.all([
      adminClient
        .from('issues')
        .update({ status: 'resolved', resolved_at: nowIso })
        .eq('workspace_id', workspaceId)
        .in('id', chunk),
      adminClient
        .from('tasks')
        .update({ status: 'Resolved', resolved_at: nowIso })
        .eq('workspace_id', workspaceId)
        .in('issue_id', chunk)
        .in('status', ['Open', 'In Progress', 'Blocked', 'Waiting']),
    ]);
    if (closeIssErr) throw closeIssErr;
    if (closeTaskErr) throw closeTaskErr;
  });

  const recIdsToVerify: string[] = [];
  const recAmountsToVerify: number[] = [];
  const feedbackInserts: Record<string, unknown>[] = [];
  const historyUpserts: Record<string, unknown>[] = [];

  for (const [decisionKey, rec] of existingRecByKey.entries()) {
    const linkedTask = existingTaskByRecId.get(rec.id);
    const hasEvidence = Boolean(linkedTask?.evidence_path || linkedTask?.evidence_file_name);

    // Data Integrity #9: Never auto-verify 'accepted' recommendations, and require execution + evidence
    if (!activeDecisionKeys.has(decisionKey) && rec.lifecycle_status === 'implemented' && hasEvidence) {
      const recovered =
        Number(rec.verified_revenue_recovered) > 0
          ? Number(rec.verified_revenue_recovered)
          : Number(rec.estimated_recoverable_margin_14d);

      recIdsToVerify.push(rec.id);
      recAmountsToVerify.push(recovered);

      feedbackInserts.push({
        workspace_id: workspaceId,
        recommendation_id: rec.id,
        actor_user_id: options?.userId ?? null,
        outcome: 'verified',
        verified_revenue_recovered: recovered,
        issue_validation_status: 'verified_fixed',
        issue_validation_detail: 'Verified: evidence attached and updated marketplace upload resolved condition.',
      });

      const linkedIssue = existingIssueByKey.get(decisionKey);
      if (linkedTask) {
        historyUpserts.push({
          workspace_id: workspaceId,
          task_id: linkedTask.id,
          recommendation_id: rec.id,
          resolved_by: options?.userId ?? null,
          channel: rec.channel,
          category: rec.category,
          sku: rec.sku,
          product_title: linkedIssue?.product_title ?? rec.sku,
          issue_type: linkedIssue?.title ?? rec.category,
          root_cause: linkedIssue?.root_cause ?? '',
          action_taken: rec.recommended_action,
          assigned_team: linkedTask.assigned_role || rec.owner_role,
          time_to_resolve_hours: Number(linkedTask.resolution_time_hours ?? 4),
          revenue_at_risk: Number(rec.estimated_net_margin_risk_14d ?? 0),
          recovered_revenue: recovered,
          status: 'verified',
          superseded_at: null,
          superseded_reason: null,
          issue_validation_status: 'verified_fixed',
          issue_validation_detail: 'Verified: evidence attached and updated marketplace upload resolved condition.',
          notes: linkedTask.notes || 'Verified after execution evidence and subsequent marketplace upload cleared condition.',
          evidence_file_name: linkedTask.evidence_file_name,
          evidence_storage_path: linkedTask.evidence_path,
          resolved_at: nowIso,
        });
      }
    }
  }

  if (recIdsToVerify.length > 0) {
    const { error: verRecErr } = await adminClient.rpc('verify_recommendations_batch', {
      p_workspace_id: workspaceId,
      p_rec_ids: recIdsToVerify,
      p_recovered: recAmountsToVerify,
      p_verified_at: nowIso,
    });
    if (verRecErr) throw verRecErr;
  }

  await Promise.all([
    runInBatches(chunkArray(feedbackInserts, 500), 4, async (chunk) => {
      const { error: fbErr } = await adminClient.from('recommendation_feedback').insert(chunk);
      if (fbErr) throw fbErr;
    }),
    runInBatches(chunkArray(historyUpserts, 500), 4, async (chunk) => {
      const { error: histErr } = await adminClient
        .from('resolution_history')
        .upsert(chunk, { onConflict: 'workspace_id,task_id' });
      if (histErr) throw histErr;
    }),
  ]);

  let kpi: Record<string, unknown> = {};
  if (!options?.skipKpiRebuild) {
    // Recompute workspace-wide KPIs from live SQL state (essential for incremental SKU-scoped rebuilds)
    const { data: kpiSummary, error: kpiRpcErr } = await adminClient.rpc('rebuild_workspace_kpis_from_db', {
      p_workspace_id: workspaceId,
    });
    if (kpiRpcErr) throw kpiRpcErr;
    kpi = (kpiSummary ?? {}) as Record<string, unknown>;
  }

  return {
    generatedCount,
    total14dRevRisk: Number(kpi.revenueAtRisk14d ?? total14dRevRisk),
    total14dMarginRisk: Number(kpi.netMarginRisk14d ?? total14dMarginRisk),
    totalRecoverableMargin: Number(kpi.recoverableMargin14d ?? totalRecoverableMargin),
    totalWorkingCapital: Number(kpi.workingCapitalTrapped ?? totalWorkingCapital),
    totalStorageExposure: Number(kpi.storageFeeExposure ?? totalStorageExposure),
    totalReturnExposure: Number(kpi.returnCostExposure14d ?? totalReturnExposure),
  };
}

export async function reconcileClearedSlotData(
  adminClient: SupabaseClient,
  workspaceId: string,
  opts: { channel?: string; slotId?: string; userId?: string; remainingSlotsExist: boolean; details: string },
): Promise<{ analysisJobId?: string }> {
  // Data Integrity #6: Never mark cleared-slot issues as 'resolved' or synthesize recovered revenue.
  // Remove non-resolved issues (and cascading non-verified recs/tasks) while preserving genuine resolved history.
  let delQuery = adminClient
    .from('issues')
    .delete()
    .eq('workspace_id', workspaceId)
    .in('status', ['open', 'in_progress']);
  if (opts.channel) {
    delQuery = delQuery.eq('channel', opts.channel);
  }
  const { error: delIssErr } = await delQuery;
  if (delIssErr) throw delIssErr;

  let queuedJobId: string | undefined;

  if (opts.remainingSlotsExist && opts.channel) {
    const { count: chCount } = await adminClient
      .from('product_channels')
      .select('id', { count: 'exact', head: true })
      .eq('workspace_id', workspaceId)
      .eq('channel', opts.channel);

    if ((chCount ?? 0) <= 500) {
      await rebuildWorkspaceWarRoom(adminClient, workspaceId, {
        uploadedChannel: opts.channel as MarketplaceChannel,
        userId: opts.userId,
      });
    } else {
      const chSkus = await fetchAllPaged<{ channel_sku: string }>((from, to) =>
        adminClient
          .from('product_channels')
          .select('channel_sku')
          .eq('workspace_id', workspaceId)
          .eq('channel', opts.channel!)
          .range(from, to),
      );
      const affectedSkus = Array.from(new Set(chSkus.map((r) => r.channel_sku)));
      if (affectedSkus.length > 0) {
        const { data: jobRow, error: jobErr } = await adminClient
          .from('workspace_analysis_jobs')
          .insert({
            workspace_id: workspaceId,
            requested_by: opts.userId ?? null,
            channel: opts.channel,
            slot_id: opts.slotId ?? 'slot_clear_rebuild',
            affected_skus: affectedSkus,
            total_skus: affectedSkus.length,
            processed_skus: 0,
            status: 'pending',
          })
          .select('id')
          .single();
        if (jobErr) throw jobErr;
        if (jobRow?.id) queuedJobId = String(jobRow.id);
      }
      const { error: kpiErr } = await adminClient.rpc('rebuild_workspace_kpis_from_db', {
        p_workspace_id: workspaceId,
      });
      if (kpiErr) throw kpiErr;
    }
  } else {
    const { error: kpiErr } = await adminClient.rpc('rebuild_workspace_kpis_from_db', {
      p_workspace_id: workspaceId,
    });
    if (kpiErr) throw kpiErr;
  }

  await adminClient.from('workspace_audit_logs').insert({
    workspace_id: workspaceId,
    actor_user_id: opts.userId ?? null,
    actor_email: 'system',
    action_type: 'slot_cleared',
    target_email: null,
    details: opts.details,
    metadata: { channel: opts.channel ?? null, slotId: opts.slotId ?? null, analysisJobId: queuedJobId ?? null },
  });

  return { analysisJobId: queuedJobId };
}

export function triggerAsyncWarRoomAnalysis(
  req: Request,
  workspaceId: string,
  analysisJobId: string,
) {
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const authHeader = req.headers.get('Authorization');
  if (!supabaseUrl || !anonKey || !authHeader || !analysisJobId) return;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 2500);

  const bgPromise = fetch(`${supabaseUrl}/functions/v1/generate-war-room`, {
    method: 'POST',
    signal: controller.signal,
    headers: {
      Authorization: authHeader,
      apikey: anonKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      workspaceId,
      analysisJobId,
      batchSize: 400,
      runAsyncChain: true,
      returnSnapshot: false,
    }),
  })
    .catch(() => undefined)
    .finally(() => clearTimeout(timeout));

  const runtime = (globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } }).EdgeRuntime;
  if (runtime?.waitUntil) {
    runtime.waitUntil(bgPromise);
  }
}

export async function executeVerifiedMarketplaceUpload(params: {
  req: Request;
  allowedSlots: readonly string[];
  resolveChannel: (slotId: string) => MarketplaceChannel;
}) {
  const body = await params.req.json();
  const rawWorkspaceId = String(body.workspaceId ?? '');
  const slotId = String(body.slotId ?? '');
  const storagePath = String(body.storagePath ?? '');
  const fileFormat = (body.fileFormat === 'json' ? 'json' : 'csv') as 'csv' | 'json';
  const fileName = String(body.fileName ?? `${slotId}.${fileFormat}`).slice(0, 255);
  const fileSizeBytes = Number(body.fileSizeBytes ?? 0);

  const workspaceId = assertValidUuid(rawWorkspaceId, 'workspaceId');

  if (!params.allowedSlots.includes(slotId)) {
    throw new ResponseError(
      `Invalid slotId "${slotId}". Allowed: ${params.allowedSlots.join(', ')}`,
      400,
    );
  }
  if (!storagePath) {
    throw new ResponseError('storagePath is required.', 400);
  }
  if (!Number.isFinite(fileSizeBytes) || fileSizeBytes < 0 || fileSizeBytes > MAX_UPLOAD_BYTES) {
    throw new ResponseError('File exceeds the 50 MB maximum upload size limit.', 413);
  }

  const channel = params.resolveChannel(slotId);
  const storageBucket = CHANNEL_STORAGE_BUCKET[channel];

  const auth = await requireWorkspaceAuth(params.req, workspaceId, [
    'Owner',
    'Admin',
    'Inventory Manager',
    'Content Manager',
    'Marketplace Manager',
  ]);

  if (!isSafeWorkspaceStoragePath(auth.workspaceId, storagePath)) {
    await logSecurityViolation(auth.adminClient, {
      workspaceId: auth.workspaceId,
      userId: auth.userId,
      email: auth.email,
      details: `Blocked cross-workspace or unsafe storage path access: ${storagePath}`,
      metadata: { channel, slotId, storagePath },
    });
    throw new ResponseError('Forbidden: storagePath must stay inside your active workspace folder.', 403);
  }

  let uploadId = body.uploadId ? assertValidUuid(String(body.uploadId), 'uploadId') : '';
  let pointReservationId: string;
  try {
    pointReservationId = await reserveWorkspacePoint(
      auth.adminClient,
      auth.workspaceId,
      auth.userId,
      `upload:${channel}`,
    );
  } catch (error) {
    if (uploadId) {
      const { error: uploadStatusError } = await auth.adminClient
        .from('marketplace_uploads')
        .update({
          processing_status: 'failed',
          error_message: error instanceof Error ? error.message.slice(0, 1000) : 'Workspace has no points remaining.',
        })
        .eq('id', uploadId)
        .eq('workspace_id', auth.workspaceId);
      if (uploadStatusError) {
        throw new Error(`No point was available and the pending upload could not be marked failed: ${uploadStatusError.message}`);
      }
    }
    throw error;
  }
  try {
    if (uploadId) {
      const { data: existingUpload, error: uploadLookupErr } = await auth.adminClient
        .from('marketplace_uploads')
        .select('id, workspace_id, channel, slot_id, storage_bucket, storage_path')
        .eq('id', uploadId)
        .maybeSingle();

      if (uploadLookupErr) throw uploadLookupErr;

      if (
        !existingUpload ||
        existingUpload.workspace_id !== auth.workspaceId ||
        existingUpload.channel !== channel ||
        existingUpload.slot_id !== slotId ||
        existingUpload.storage_bucket !== storageBucket ||
        existingUpload.storage_path !== storagePath
      ) {
        await logSecurityViolation(auth.adminClient, {
          workspaceId: auth.workspaceId,
          userId: auth.userId,
          email: auth.email,
          details: `Blocked cross-workspace or tampered uploadId reference: ${uploadId}`,
          metadata: {
            channel,
            slotId,
            uploadId,
            storagePath,
            actualWorkspaceId: existingUpload?.workspace_id ?? null,
          },
        });
        throw new ResponseError('Forbidden: uploadId does not match active workspace, channel, or path.', 403);
      }
    } else {
      const { data: ins, error: insErr } = await auth.adminClient
        .from('marketplace_uploads')
        .insert({
          workspace_id: auth.workspaceId,
          uploaded_by: auth.userId,
          channel,
          slot_id: slotId,
          file_name: fileName,
          storage_bucket: storageBucket,
          storage_path: storagePath,
          file_format: fileFormat,
          file_size_bytes: Math.round(fileSizeBytes),
          processing_status: 'queued',
          analysis_status: 'pending',
        })
        .select('id')
        .single();
      if (insErr || !ins) throw insErr ?? new Error(`Failed to log ${channel} upload.`);
      uploadId = String(ins.id);
    }

    const result = await processMarketplaceUpload({
      adminClient: auth.adminClient,
      workspaceId: auth.workspaceId,
      userId: auth.userId,
      channel,
      slotId,
      uploadId,
      storageBucket,
      storagePath,
      fileFormat,
    });

    await auth.adminClient.from('workspace_audit_logs').insert({
      workspace_id: auth.workspaceId,
      actor_user_id: auth.userId,
      actor_email: auth.email,
      action_type: 'upload_processed',
      target_email: null,
      details: `Processed ${channel} (${slotId}) upload "${fileName}" (${result.recordsImported} rows imported, ${result.skippedRows} skipped; queued async analysis for ${result.affectedSkusCount} SKUs)`,
      metadata: {
        channel,
        slotId,
        uploadId,
        storagePath,
        processedRows: result.processedRows,
        skippedRows: result.skippedRows,
        failedRows: result.failedRows,
        recordsImported: result.recordsImported,
        affectedSkusCount: result.affectedSkusCount,
        analysisJobId: result.analysisJobId,
      },
    });

    triggerAsyncWarRoomAnalysis(params.req, auth.workspaceId, result.analysisJobId);

    await completeWorkspacePoint(auth.adminClient, pointReservationId);
    return { auth, result };
  } catch (error) {
    try {
      await refundWorkspacePoint(
        auth.adminClient,
        pointReservationId,
        error instanceof Error ? error.message : 'Marketplace upload failed.',
      );
    } catch (refundError) {
      throw new Error(
        `${error instanceof Error ? error.message : 'Marketplace upload failed.'} ` +
          `The point refund also failed: ${refundError instanceof Error ? refundError.message : 'unknown error'}.`,
      );
    }
    throw error;
  }
}

