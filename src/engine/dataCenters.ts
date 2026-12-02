import { MARKETPLACE_COMMAND_CENTERS, normalizePayloadToUnifiedRecords } from './connectors.ts';
import {
  AnalysisCapabilityStatus,
  ChannelId,
  DataSourceOrigin,
  FeedSlotPersistence,
  MarketplaceDataCenterStatus,
  MarketplaceFeedSlotDefinition,
  MarketplaceFeedSlotId,
  MarketplaceFeedSlotStatus,
  UnifiedSkuRecord,
} from './types.ts';

export const DATA_CENTER_CHANNELS: ChannelId[] = [
  'shopify',
  'takealot',
  'amazon_sp',
  'makro',
  'leroy_merlin',
  'amazon_vendor',
];

export const MARKETPLACE_FEED_SLOTS: MarketplaceFeedSlotDefinition[] = [
  // ================= SHOPIFY =================
  {
    slotId: 'shopify_products',
    channel: 'shopify',
    title: 'Upload Products Export',
    description: 'Shopify Products CSV with SKU, status (active/draft), collections, images, and retail price.',
    required: true,
    expectedColumns: ['sku', 'title', 'collection', 'listing_status', 'selling_price', 'image_count'],
    weightPct: 34,
    unlocksSummary: 'Collection Visibility & Draft Growth, Listing Quality',
  },
  {
    slotId: 'shopify_inventory',
    channel: 'shopify',
    title: 'Upload Inventory Export',
    description: 'Shopify Location Inventory CSV with available stock, inbound POs, unit cost, and lead time.',
    required: true,
    expectedColumns: ['sku', 'stock_on_hand', 'inbound_stock', 'lead_time_days', 'unit_cost'],
    weightPct: 33,
    unlocksSummary: 'Stock Cover & Replenishment Sizing',
  },
  {
    slotId: 'shopify_orders',
    channel: 'shopify',
    title: 'Upload Orders Export',
    description: 'Shopify Orders / Sales summary CSV with 30-day units sold, 14-day velocity trend, and returns.',
    required: true,
    expectedColumns: ['sku', 'units_sold_30d', 'daily_velocity', 'velocity_change_14d_pct', 'return_rate_pct'],
    weightPct: 33,
    unlocksSummary: 'Velocity-Spike Stockouts, Dead Stock, Revenue-At-Risk Sizing',
  },

  // ================= TAKEALOT =================
  {
    slotId: 'takealot_offers',
    channel: 'takealot',
    title: 'Upload Offers Export',
    description: 'Takealot Seller Portal Offers CSV with offer status (Buyable / Non-Buyable), GTIN, brand, and price.',
    required: true,
    expectedColumns: ['sku', 'title', 'listing_status', 'selling_price', 'buy_box_price', 'has_barcode_gtin', 'image_count'],
    weightPct: 35,
    unlocksSummary: 'Non-Buyable Offer Recovery, Buy Box & Pricing Audit',
  },
  {
    slotId: 'takealot_sales',
    channel: 'takealot',
    title: 'Upload Sales Report',
    description: 'Takealot Sales Report with 30-day unit velocity, 14-day sales surge, and return rates.',
    required: true,
    expectedColumns: ['sku', 'units_sold_30d', 'daily_velocity', 'velocity_change_14d_pct', 'return_rate_pct'],
    weightPct: 35,
    unlocksSummary: 'Revenue-At-Risk Sizing & Velocity-Spike Stockout Alerts',
  },
  {
    slotId: 'takealot_inventory',
    channel: 'takealot',
    title: 'Upload Inventory Report',
    description: 'Takealot DC & Lead-Time Inventory CSV with available DC stock, inbound shipments, and lead days.',
    required: true,
    expectedColumns: ['sku', 'stock_on_hand', 'inbound_stock', 'lead_time_days', 'unit_cost'],
    weightPct: 30,
    unlocksSummary: 'Takealot DC Stockout Prevention & Stranded Stock Valuation',
  },

  // ================= AMAZON =================
  {
    slotId: 'amazon_listings',
    channel: 'amazon_sp',
    title: 'Upload Listings Export',
    description: 'Amazon Category Listings Report with ASIN/SKU, active/suppressed status, images, and attributes.',
    required: true,
    expectedColumns: ['sku', 'title', 'listing_status', 'attribute_completion_pct', 'image_count'],
    weightPct: 25,
    unlocksSummary: 'Suppressed Listing & Catalog Health Audit',
  },
  {
    slotId: 'amazon_orders',
    channel: 'amazon_sp',
    title: 'Upload Orders Export',
    description: 'Amazon Order & Returns Report with daily velocity, 30-day orders, rating, and return rate.',
    required: true,
    expectedColumns: ['sku', 'units_sold_30d', 'daily_velocity', 'velocity_change_14d_pct', 'return_rate_pct', 'review_rating'],
    weightPct: 25,
    unlocksSummary: 'Demand Surge, NCX Return Suppression & Revenue Impact',
  },
  {
    slotId: 'amazon_fba_inventory',
    channel: 'amazon_sp',
    title: 'Upload FBA Inventory Report',
    description: 'Amazon Manage FBA Inventory CSV with fulfillable units, inbound working qty, and lead time.',
    required: true,
    expectedColumns: ['sku', 'stock_on_hand', 'inbound_stock', 'lead_time_days', 'unit_cost'],
    weightPct: 25,
    unlocksSummary: 'FBA Stockout Risk & Replenishment PO Sizing',
  },
  {
    slotId: 'amazon_pricing',
    channel: 'amazon_sp',
    title: 'Upload Pricing Report',
    description: 'Amazon Business & Featured Offer Pricing CSV with your price, Buy Box price, and Buy Box ownership.',
    required: true,
    expectedColumns: ['sku', 'selling_price', 'buy_box_price', 'buy_box_owned', 'msrp'],
    weightPct: 25,
    unlocksSummary: 'Buy Box Ownership Loss & Repricing Guardrails',
  },

  // ================= MAKRO =================
  {
    slotId: 'makro_products',
    channel: 'makro',
    title: 'Upload Product Export',
    description: 'Makro / Massmart Seller Portal Product CSV with suppressed status, attribute %, and images.',
    required: true,
    expectedColumns: ['sku', 'title', 'listing_status', 'attribute_completion_pct', 'image_count', 'selling_price'],
    weightPct: 35,
    unlocksSummary: 'Makro Suppressed Listing & Content Completeness',
  },
  {
    slotId: 'makro_inventory',
    channel: 'makro',
    title: 'Upload Inventory Export',
    description: 'Makro Stock Availability Export with warehouse stock on hand, inbound units, and lead time.',
    required: true,
    expectedColumns: ['sku', 'stock_on_hand', 'inbound_stock', 'lead_time_days', 'unit_cost'],
    weightPct: 32,
    unlocksSummary: 'Makro Stockout & Replenishment Planning',
  },
  {
    slotId: 'makro_orders',
    channel: 'makro',
    title: 'Upload Orders Export',
    description: 'Makro Order Performance Export with 30-day sales velocity and dispatch SLA breach %.',
    required: true,
    expectedColumns: ['sku', 'units_sold_30d', 'daily_velocity', 'velocity_change_14d_pct', 'dispatch_sla_breach_pct'],
    weightPct: 33,
    unlocksSummary: 'Velocity Stockouts, Dispatch SLA Breach & Revenue Impact',
  },

  // ================= LEROY MERLIN =================
  {
    slotId: 'leroy_products',
    channel: 'leroy_merlin',
    title: 'Upload Product Feed',
    description: 'Leroy Merlin Mirakl Product Feed with category compliance flag, technical attributes %, and brand.',
    required: true,
    expectedColumns: ['sku', 'title', 'listing_status', 'category_compliant', 'attribute_completion_pct', 'has_brand_attribute'],
    weightPct: 35,
    unlocksSummary: 'Category Compliance & Attribute Rejection Diagnostics',
  },
  {
    slotId: 'leroy_inventory',
    channel: 'leroy_merlin',
    title: 'Upload Inventory Feed',
    description: 'Leroy Merlin Mirakl Offer Inventory Feed with stock quantity, inbound stock, and supplier lead time.',
    required: true,
    expectedColumns: ['sku', 'stock_on_hand', 'inbound_stock', 'lead_time_days', 'selling_price'],
    weightPct: 32,
    unlocksSummary: 'DIY Stockout Risk & Pricing Competitiveness',
  },
  {
    slotId: 'leroy_orders',
    channel: 'leroy_merlin',
    title: 'Upload Orders Export',
    description: 'Leroy Merlin Orders Export with unit velocity, 14-day demand change, and returns.',
    required: true,
    expectedColumns: ['sku', 'units_sold_30d', 'daily_velocity', 'velocity_change_14d_pct'],
    weightPct: 33,
    unlocksSummary: 'Velocity-Adjusted Replenishment & Revenue-At-Risk Sizing',
  },

  // ================= AMAZON VENDOR =================
  {
    slotId: 'amazon_vendor_edi',
    channel: 'amazon_vendor',
    title: 'Upload Vendor PO & ASN Report',
    description: 'Amazon Vendor Central EDI 856 ASN, PO fill rate, and shortage chargeback ledger.',
    required: true,
    expectedColumns: ['sku', 'title', 'stock_on_hand', 'daily_velocity', 'po_fill_rate_pct', 'asn_compliance_ok', 'chargeback_risk_amount'],
    weightPct: 100,
    unlocksSummary: 'ASN Compliance, Chargeback Disputes & PO Fill Rate',
  },
];

interface AnalysisDependencyRule {
  id: string;
  channel: ChannelId;
  title: string;
  description: string;
  requiredSlotIds: MarketplaceFeedSlotId[];
}

export const MARKETPLACE_ANALYSIS_RULES: AnalysisDependencyRule[] = [
  // Shopify
  {
    id: 'shp_collection_growth',
    channel: 'shopify',
    title: 'Collection Visibility & Draft Growth Analysis',
    description: 'Detects draft/unassigned SKUs with active warehouse stock blocking D2C conversion.',
    requiredSlotIds: ['shopify_products', 'shopify_inventory'],
  },
  {
    id: 'shp_stockout',
    channel: 'shopify',
    title: 'Velocity-Adjusted Stockout Forecasting',
    description: 'Compares 14-day order velocity surge against on-hand stock and supplier lead time.',
    requiredSlotIds: ['shopify_inventory', 'shopify_orders'],
  },
  {
    id: 'shp_dead_stock',
    channel: 'shopify',
    title: 'Dead Stock Working Capital Analysis',
    description: 'Identifies overstocked slow movers tying up working capital above 60 days cover.',
    requiredSlotIds: ['shopify_inventory', 'shopify_orders'],
  },

  // Takealot
  {
    id: 'tkl_buyability',
    channel: 'takealot',
    title: 'Takealot Non-Buyable Offer Recovery',
    description: 'Pinpoints non-buyable holds (missing GTIN barcode, low image count, missing brand).',
    requiredSlotIds: ['takealot_offers'],
  },
  {
    id: 'tkl_buybox',
    channel: 'takealot',
    title: 'Takealot Buy Box & Pricing Competitiveness',
    description: 'Flags active offers losing the Buy Box due to price gaps vs competing sellers.',
    requiredSlotIds: ['takealot_offers', 'takealot_sales'],
  },
  {
    id: 'tkl_stockout',
    channel: 'takealot',
    title: 'Takealot DC Stockout & Lead-Time Risk',
    description: 'Cross-references Takealot DC stock cover against 14-day unit sales velocity.',
    requiredSlotIds: ['takealot_inventory', 'takealot_sales'],
  },

  // Amazon
  {
    id: 'amz_suppressed',
    channel: 'amazon_sp',
    title: 'Suppressed Listing & NCX Return Alert',
    description: 'Detects suppressed ASINs driven by high return rates, review drops, or missing catalog specs.',
    requiredSlotIds: ['amazon_listings', 'amazon_orders'],
  },
  {
    id: 'amz_fba_stockout',
    channel: 'amazon_sp',
    title: 'FBA Stockout & Velocity Surge Forecasting',
    description: 'Calculates FBA days-of-cover against supplier lead times and 14-day order acceleration.',
    requiredSlotIds: ['amazon_fba_inventory', 'amazon_orders'],
  },
  {
    id: 'amz_buybox',
    channel: 'amazon_sp',
    title: 'Buy Box Ownership & Repricing Strategy',
    description: 'Tracks Buy Box losses and revenue exposure when competitor offers undercut your price.',
    requiredSlotIds: ['amazon_pricing', 'amazon_orders'],
  },

  // Makro
  {
    id: 'mkr_suppressed',
    channel: 'makro',
    title: 'Makro Suppressed Listing & Content Deficit',
    description: 'Finds suppressed Massmart listings with incomplete product attributes and missing images.',
    requiredSlotIds: ['makro_products'],
  },
  {
    id: 'mkr_sla',
    channel: 'makro',
    title: 'Dispatch SLA Breach & Order Performance',
    description: 'Monitors late dispatch SLA percentages threatening seller standing.',
    requiredSlotIds: ['makro_products', 'makro_orders'],
  },
  {
    id: 'mkr_stockout',
    channel: 'makro',
    title: 'Makro Availability & Stockout Risk',
    description: 'Cross-checks stock cover against order velocity and replenishment lead times.',
    requiredSlotIds: ['makro_inventory', 'makro_orders'],
  },

  // Leroy Merlin
  {
    id: 'lrm_compliance',
    channel: 'leroy_merlin',
    title: 'Mirakl Category Compliance & Attribute Audit',
    description: 'Detects rejected DIY listings failing technical voltage, IP rating, or brand attributes.',
    requiredSlotIds: ['leroy_products'],
  },
  {
    id: 'lrm_stockout',
    channel: 'leroy_merlin',
    title: 'Leroy Merlin Replenishment & Stockout Risk',
    description: 'Predicts upcoming stockouts by joining Mirakl inventory feeds with order velocity.',
    requiredSlotIds: ['leroy_inventory', 'leroy_orders'],
  },
  {
    id: 'lrm_pricing',
    channel: 'leroy_merlin',
    title: 'DIY Buy Box & Pricing Competitiveness',
    description: 'Identifies Buy Box pricing gaps across active Leroy Merlin offers.',
    requiredSlotIds: ['leroy_products', 'leroy_inventory', 'leroy_orders'],
  },

  // Amazon Vendor
  {
    id: 'avn_asn',
    channel: 'amazon_vendor',
    title: 'EDI 856 ASN Compliance & Chargeback Recovery',
    description: 'Tracks ASN mismatches, PO fill rate drops, and disputable vendor chargebacks.',
    requiredSlotIds: ['amazon_vendor_edi'],
  },
];

export function getSlotDefinition(slotId: MarketplaceFeedSlotId): MarketplaceFeedSlotDefinition | undefined {
  return MARKETPLACE_FEED_SLOTS.find((s) => s.slotId === slotId);
}

export function createDefaultFeedSlotStates(
  records: UnifiedSkuRecord[],
  seededUploaded = true,
): Record<MarketplaceFeedSlotId, FeedSlotPersistence> {
  const nowIso = new Date().toISOString();
  const state = {} as Record<MarketplaceFeedSlotId, FeedSlotPersistence>;

  for (const def of MARKETPLACE_FEED_SLOTS) {
    const channelCount = records.filter((r) => r.channel === def.channel).length;
    const isUploaded = seededUploaded && channelCount > 0;
    state[def.slotId] = {
      slotId: def.slotId,
      channel: def.channel,
      status: isUploaded ? 'uploaded' : 'missing',
      lastUploadedAt: isUploaded ? nowIso : null,
      recordsImported: isUploaded ? channelCount : 0,
      fileName: isUploaded ? `${def.slotId}_synced.csv` : undefined,
    };
  }

  return state;
}

export function evaluateDataCenters(
  feedSlots?: Partial<Record<MarketplaceFeedSlotId, FeedSlotPersistence>>,
  records: UnifiedSkuRecord[] = [],
): MarketplaceDataCenterStatus[] {
  const fallback = createDefaultFeedSlotStates(records, true);
  const resolvedSlots: Record<MarketplaceFeedSlotId, FeedSlotPersistence> = {
    ...fallback,
    ...(feedSlots || {}),
  };

  return DATA_CENTER_CHANNELS.map((channel) => {
    const channelDefs = MARKETPLACE_FEED_SLOTS.filter((s) => s.channel === channel);
    const missingRequiredFiles = channelDefs
      .filter((d) => d.required && resolvedSlots[d.slotId]?.status !== 'uploaded')
      .map((d) => d.title.replace(/^Upload\s+/i, ''));

    const slots: MarketplaceFeedSlotStatus[] = channelDefs.map((def) => {
      const persisted = resolvedSlots[def.slotId];
      const uploaded = persisted?.status === 'uploaded';
      const otherMissing = channelDefs
        .filter((other) => other.required && other.slotId !== def.slotId && resolvedSlots[other.slotId]?.status !== 'uploaded')
        .map((other) => other.title.replace(/^Upload\s+/i, ''));

      return {
        ...def,
        status: uploaded ? 'uploaded' : 'missing',
        lastUploadedAt: persisted?.lastUploadedAt ?? null,
        recordsImported: persisted?.recordsImported ?? 0,
        fileName: persisted?.fileName,
        sectionReadinessScore: uploaded ? 100 : 0,
        missingRequiredFiles: uploaded ? otherMissing : [def.title.replace(/^Upload\s+/i, ''), ...otherMissing],
      };
    });

    const totalWeight = channelDefs.reduce((s, d) => s + d.weightPct, 0) || 100;
    const earnedWeight = slots.reduce(
      (s, slot) => s + (slot.status === 'uploaded' ? slot.weightPct : 0),
      0,
    );
    const readinessScore = Math.round((earnedWeight / totalWeight) * 100);

    const rules = MARKETPLACE_ANALYSIS_RULES.filter((r) => r.channel === channel);
    const analyses: AnalysisCapabilityStatus[] = rules.map((rule) => {
      const missingIds = rule.requiredSlotIds.filter(
        (id) => resolvedSlots[id]?.status !== 'uploaded',
      );
      const requiredFileLabels = rule.requiredSlotIds.map(
        (id) => (getSlotDefinition(id)?.title || id).replace(/^Upload\s+/i, ''),
      );
      const missingFileLabels = missingIds.map(
        (id) => (getSlotDefinition(id)?.title || id).replace(/^Upload\s+/i, ''),
      );
      const available = missingIds.length === 0;
      return {
        id: rule.id,
        channel,
        title: rule.title,
        description: rule.description,
        requiredSlotIds: rule.requiredSlotIds,
        requiredFileLabels,
        missingFileLabels,
        status: available ? 'available' : 'blocked',
        blockedReason: available
          ? undefined
          : `Blocked: Missing ${missingFileLabels.join(' & ')}`,
      };
    });

    const uploadedCount = slots.filter((s) => s.status === 'uploaded').length;
    return {
      channel,
      name: MARKETPLACE_COMMAND_CENTERS[channel].name,
      readinessScore,
      uploadedCount,
      totalSlotsCount: slots.length,
      missingRequiredFiles,
      slots,
      analyses,
      availableAnalysesCount: analyses.filter((a) => a.status === 'available').length,
      blockedAnalysesCount: analyses.filter((a) => a.status === 'blocked').length,
    };
  });
}

function hasNonEmptyKey(row: Record<string, unknown>, ...keys: string[]): boolean {
  for (const [rawKey, val] of Object.entries(row)) {
    const k = rawKey.trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (keys.includes(k) && val !== undefined && val !== null && String(val).trim() !== '') {
      return true;
    }
  }
  return false;
}

type SlotFieldGroup = 'catalog' | 'inventory' | 'orders' | 'pricing' | 'vendor_edi';

function getOwnedGroupsForSlot(slotId: MarketplaceFeedSlotId): Set<SlotFieldGroup> {
  switch (slotId) {
    case 'shopify_products':
    case 'makro_products':
      return new Set(['catalog', 'pricing']);
    case 'takealot_offers':
      return new Set(['catalog', 'pricing']);
    case 'amazon_listings':
    case 'leroy_products':
      return new Set(['catalog']);
    case 'shopify_inventory':
    case 'takealot_inventory':
    case 'amazon_fba_inventory':
    case 'makro_inventory':
      return new Set(['inventory']);
    case 'leroy_inventory':
      return new Set(['inventory', 'pricing']);
    case 'shopify_orders':
    case 'takealot_sales':
    case 'amazon_orders':
    case 'makro_orders':
    case 'leroy_orders':
      return new Set(['orders']);
    case 'amazon_pricing':
      return new Set(['pricing']);
    case 'amazon_vendor_edi':
      return new Set(['catalog', 'inventory', 'orders', 'pricing', 'vendor_edi']);
  }
}

function createEmptySlotRecord(
  sku: string,
  channel: ChannelId,
  sourceOrigin: DataSourceOrigin,
  lastSyncedAt: string,
): UnifiedSkuRecord {
  return {
    sku,
    title: '',
    category: '',
    collection: '',
    channel,
    sourceOrigin,
    stockOnHand: 0,
    reservedStock: 0,
    inboundStock: 0,
    recommendedReorderQty: 0,
    leadTimeDays: 14,
    dailyVelocity: 0,
    velocityChange14dPct: 0,
    unitsSold30d: 0,
    sellingPrice: 0,
    unitCost: 0,
    marketplaceFeePct: MARKETPLACE_COMMAND_CENTERS[channel].defaultFeePct,
    fulfillmentCost: 0,
    shippingCost: 0,
    vatRatePct: 15,
    adCostPerUnit: 0,
    minMarginPct: 10,
    msrp: 0,
    buyBoxPrice: null,
    buyBoxOwned: true,
    listingStatus: 'active',
    imageCount: 0,
    titleLength: 0,
    hasBrandAttribute: true,
    hasBarcodeGtin: true,
    attributeCompletionPct: 100,
    categoryCompliant: true,
    descriptionChars: 0,
    reviewRating: 0,
    returnRatePct: 0,
    poFillRatePct: 100,
    asnComplianceOk: true,
    chargebackRiskAmount: 0,
    dispatchSlaBreachPct: 0,
    syncLatencyMinutes: 0,
    lastSyncedAt,
    hasCatalogData: false,
    hasInventoryData: false,
    hasOrdersData: false,
    hasPricingData: false,
    hasComplianceData: false,
    hasListingQualityData: false,
    hasDispatchComplianceData: false,
    hasVendorComplianceData: false,
  };
}

/**
 * Merges a slot-specific export (e.g., Shopify Orders Export, Takealot Offers Export, Amazon Pricing Report)
 * into existing catalog records by SKU + Channel using strict field ownership.
 * Never overwrites fields belonging to other slots and never injects fake values for absent columns.
 */
export function mergeSlotPayloadIntoRecords(
  existingRecords: UnifiedSkuRecord[],
  rawRows: Record<string, unknown>[],
  slotId: MarketplaceFeedSlotId,
  sourceOrigin: DataSourceOrigin,
): UnifiedSkuRecord[] {
  const def = getSlotDefinition(slotId);
  if (!def) return existingRecords;

  const owned = getOwnedGroupsForSlot(slotId);
  const incoming = normalizePayloadToUnifiedRecords(rawRows, sourceOrigin, def.channel);
  const map = new Map<string, UnifiedSkuRecord>();
  for (const rec of existingRecords) {
    map.set(`${rec.channel}::${rec.sku}`, rec);
  }

  const orderLineAgg = new Map<
    string,
    {
      unitsFromLines: number;
      hasLineQty: boolean;
      hasExplicitVelocity: boolean;
      minDateMs: number | null;
      maxDateMs: number | null;
    }
  >();

  incoming.forEach((inc, idx) => {
    const raw = rawRows[idx] || {};
    const key = `${def.channel}::${inc.sku}`;
    const prev = map.get(key);

    const merged: UnifiedSkuRecord = prev
      ? { ...prev, sourceOrigin, lastSyncedAt: inc.lastSyncedAt }
      : createEmptySlotRecord(inc.sku, def.channel, sourceOrigin, inc.lastSyncedAt);

    if (owned.has('catalog')) {
      merged.hasCatalogData = true;
      if (
        hasNonEmptyKey(
          raw,
          'title_length',
          'image_count',
          'images',
          'num_images',
          'has_brand_attribute',
          'has_brand',
          'brand_ok',
          'has_barcode_gtin',
          'has_gtin',
          'has_ean',
          'barcode_ok',
          'attribute_completion_pct',
          'completeness_pct',
          'category_compliant',
          'compliance_ok',
          'description_chars',
          'desc_length',
        )
      ) {
        merged.hasListingQualityData = true;
      }
      if (hasNonEmptyKey(raw, 'title', 'product_title', 'name', 'product_name', 'item_name')) {
        merged.title = inc.title;
        merged.titleLength = inc.titleLength;
      }
      if (hasNonEmptyKey(raw, 'category', 'department', 'product_type', 'vertical')) merged.category = inc.category;
      if (hasNonEmptyKey(raw, 'collection', 'merch_collection', 'storefront_collection')) merged.collection = inc.collection;
      if (hasNonEmptyKey(raw, 'listing_status', 'offer_status', 'status', 'state')) merged.listingStatus = inc.listingStatus;
      if (hasNonEmptyKey(raw, 'image_count', 'images', 'num_images')) merged.imageCount = inc.imageCount;
      if (hasNonEmptyKey(raw, 'description_chars', 'desc_length')) merged.descriptionChars = inc.descriptionChars;
      if (hasNonEmptyKey(raw, 'has_brand_attribute', 'has_brand', 'brand_ok')) merged.hasBrandAttribute = inc.hasBrandAttribute;
      if (hasNonEmptyKey(raw, 'has_barcode_gtin', 'has_gtin', 'has_ean', 'barcode_ok')) merged.hasBarcodeGtin = inc.hasBarcodeGtin;
      if (hasNonEmptyKey(raw, 'attribute_completion_pct', 'completeness_pct')) merged.attributeCompletionPct = inc.attributeCompletionPct;
      if (hasNonEmptyKey(raw, 'category_compliant', 'compliance_ok')) merged.categoryCompliant = inc.categoryCompliant;
    }

    if (owned.has('inventory')) {
      merged.hasInventoryData = true;
      if (hasNonEmptyKey(raw, 'stock_on_hand', 'stock', 'current_stock', 'inventory', 'qty', 'quantity', 'available')) {
        merged.stockOnHand = inc.stockOnHand;
      }
      if (hasNonEmptyKey(raw, 'reserved_stock', 'reserved')) merged.reservedStock = inc.reservedStock;
      if (hasNonEmptyKey(raw, 'inbound_stock', 'inbound', 'on_order', 'po_qty')) merged.inboundStock = inc.inboundStock;
      if (hasNonEmptyKey(raw, 'lead_time_days', 'lead_time', 'replenishment_days')) merged.leadTimeDays = inc.leadTimeDays;
      if (hasNonEmptyKey(raw, 'recommended_reorder_qty', 'reorder_qty')) merged.recommendedReorderQty = inc.recommendedReorderQty;
      if (hasNonEmptyKey(raw, 'unit_cost', 'cost', 'cogs', 'landed_cost')) merged.unitCost = inc.unitCost;
    }

    if (owned.has('orders')) {
      merged.hasOrdersData = true;
      if (hasNonEmptyKey(raw, 'dispatch_sla_breach_pct', 'late_dispatch_pct')) {
        merged.hasComplianceData = true;
        merged.hasDispatchComplianceData = true;
      }
      const hasExplicitVel = hasNonEmptyKey(
        raw,
        'daily_velocity',
        'velocity',
        'avg_daily_sales',
        'units_per_day',
        'units_sold_30d',
        'sales_30d',
        'monthly_units',
        'orders_30d',
      );
      if (hasExplicitVel) {
        merged.dailyVelocity = inc.dailyVelocity;
        merged.unitsSold30d = inc.unitsSold30d;
      }
      if (hasNonEmptyKey(raw, 'order_id', 'external_order_id', 'order_qty', 'quantity', 'units')) {
        const normRaw: Record<string, unknown> = {};
        for (const [rk, rv] of Object.entries(raw)) {
          normRaw[rk.trim().toLowerCase().replace(/[\s-]+/g, '_')] = rv;
        }
        const qtyVal = normRaw.order_qty ?? normRaw.quantity ?? normRaw.units;
        const parsedQty = qtyVal !== undefined && qtyVal !== null && String(qtyVal).trim() !== ''
          ? Math.max(0, Math.round(Number(String(qtyVal).replace(/[^0-9.-]/g, '')) || 0))
          : undefined;
        const agg = orderLineAgg.get(key) ?? {
          unitsFromLines: 0,
          hasLineQty: false,
          hasExplicitVelocity: false,
          minDateMs: null,
          maxDateMs: null,
        };
        if (hasExplicitVel) agg.hasExplicitVelocity = true;
        if (parsedQty !== undefined) {
          agg.unitsFromLines += parsedQty;
          agg.hasLineQty = true;
        }
        const dateVal = normRaw.sale_date ?? normRaw.order_date ?? normRaw.ordered_at ?? normRaw.date;
        if (dateVal) {
          const parsedD = new Date(String(dateVal));
          if (!Number.isNaN(parsedD.getTime())) {
            const ms = Date.UTC(parsedD.getUTCFullYear(), parsedD.getUTCMonth(), parsedD.getUTCDate());
            agg.minDateMs = agg.minDateMs === null ? ms : Math.min(agg.minDateMs, ms);
            agg.maxDateMs = agg.maxDateMs === null ? ms : Math.max(agg.maxDateMs, ms);
          }
        }
        orderLineAgg.set(key, agg);
      }
      if (hasNonEmptyKey(raw, 'velocity_change_14d_pct', 'velocity_change')) merged.velocityChange14dPct = inc.velocityChange14dPct;
      if (hasNonEmptyKey(raw, 'return_rate_pct', 'returns_pct', 'return_rate')) merged.returnRatePct = inc.returnRatePct;
      if (hasNonEmptyKey(raw, 'review_rating', 'rating')) merged.reviewRating = inc.reviewRating;
      if (hasNonEmptyKey(raw, 'dispatch_sla_breach_pct', 'late_dispatch_pct')) merged.dispatchSlaBreachPct = inc.dispatchSlaBreachPct;
    }

    if (owned.has('pricing')) {
      if (
        hasNonEmptyKey(
          raw,
          'selling_price',
          'price',
          'offer_price',
          'retail_price',
          'buy_box_price',
          'buybox_price',
          'competitor_price',
          'lowest_offer',
          'msrp',
          'rrp',
          'list_price',
          'unit_cost',
          'cost',
          'cogs',
          'landed_cost',
        )
      ) {
        merged.hasPricingData = true;
      }
      if (hasNonEmptyKey(raw, 'selling_price', 'price', 'offer_price', 'retail_price')) merged.sellingPrice = inc.sellingPrice;
      if (hasNonEmptyKey(raw, 'buy_box_price', 'buybox_price', 'competitor_price', 'lowest_offer')) merged.buyBoxPrice = inc.buyBoxPrice;
      if (hasNonEmptyKey(raw, 'buy_box_owned', 'owns_buy_box', 'buybox_won')) merged.buyBoxOwned = inc.buyBoxOwned;
      if (hasNonEmptyKey(raw, 'msrp', 'rrp', 'list_price')) merged.msrp = inc.msrp;
      if (hasNonEmptyKey(raw, 'marketplace_fee_pct', 'fee_pct', 'commission_pct')) merged.marketplaceFeePct = inc.marketplaceFeePct;
      if (hasNonEmptyKey(raw, 'fulfillment_cost', 'pick_pack_cost')) merged.fulfillmentCost = inc.fulfillmentCost;
      if (hasNonEmptyKey(raw, 'shipping_cost', 'courier_cost', 'freight_cost')) merged.shippingCost = inc.shippingCost;
      if (hasNonEmptyKey(raw, 'vat_rate_pct', 'vat_pct', 'tax_pct')) merged.vatRatePct = inc.vatRatePct;
      if (hasNonEmptyKey(raw, 'ad_cost_per_unit', 'ad_cost', 'cpc_cost')) merged.adCostPerUnit = inc.adCostPerUnit;
      if (hasNonEmptyKey(raw, 'min_margin_pct', 'margin_floor_pct')) merged.minMarginPct = inc.minMarginPct;
      if (hasNonEmptyKey(raw, 'unit_cost', 'cost', 'cogs', 'landed_cost')) merged.unitCost = inc.unitCost;
    }

    if (owned.has('vendor_edi')) {
      if (
        hasNonEmptyKey(raw, 'po_fill_rate_pct', 'fill_rate_pct') &&
        hasNonEmptyKey(raw, 'asn_compliance_ok', 'asn_ok') &&
        hasNonEmptyKey(raw, 'chargeback_risk_amount', 'chargeback_risk')
      ) {
        merged.hasComplianceData = true;
        merged.hasVendorComplianceData = true;
      }
      if (hasNonEmptyKey(raw, 'po_fill_rate_pct', 'fill_rate_pct')) merged.poFillRatePct = inc.poFillRatePct;
      if (hasNonEmptyKey(raw, 'asn_compliance_ok', 'asn_ok')) merged.asnComplianceOk = inc.asnComplianceOk;
      if (hasNonEmptyKey(raw, 'chargeback_risk_amount', 'chargeback_risk')) merged.chargebackRiskAmount = inc.chargebackRiskAmount;
    }

    map.set(key, merged);
  });

  for (const [key, agg] of orderLineAgg.entries()) {
    if (!agg.hasExplicitVelocity && agg.hasLineQty) {
      const rec = map.get(key);
      if (rec) {
        const spanDays =
          agg.minDateMs !== null && agg.maxDateMs !== null
            ? Math.max(1, Math.round((agg.maxDateMs - agg.minDateMs) / 86400000) + 1)
            : 30;
        const computedVel = Number((agg.unitsFromLines / spanDays).toFixed(2));
        rec.dailyVelocity = computedVel;
        rec.unitsSold30d = spanDays <= 30 ? agg.unitsFromLines : Math.round(computedVel * 30);
      }
    }
  }

  return Array.from(map.values());
}

/**
 * Clears only the fields owned by a cleared slot (without corrupting sibling slots).
 * If no slots remain uploaded for that channel, removes all channel records.
 */
export function clearSlotFieldsFromRecords(
  existingRecords: UnifiedSkuRecord[],
  options: {
    channel: ChannelId;
    slotId?: MarketplaceFeedSlotId;
    remainingUploadedSlots?: MarketplaceFeedSlotId[];
  },
): UnifiedSkuRecord[] {
  const { channel, slotId, remainingUploadedSlots = [] } = options;

  if (!slotId || remainingUploadedSlots.length === 0) {
    return existingRecords.filter((r) => r.channel !== channel);
  }

  const remainingGroups = new Set<SlotFieldGroup>();
  for (const rem of remainingUploadedSlots) {
    for (const g of getOwnedGroupsForSlot(rem)) {
      remainingGroups.add(g);
    }
  }

  return existingRecords.map((r) => {
    if (r.channel !== channel) return r;
    const next = { ...r };

    if (!remainingGroups.has('catalog')) {
      next.hasCatalogData = false;
      next.hasListingQualityData = false;
      next.title = '';
      next.titleLength = 0;
      next.category = '';
      next.collection = '';
      next.listingStatus = 'active';
      next.imageCount = 0;
      next.descriptionChars = 0;
      next.hasBrandAttribute = true;
      next.hasBarcodeGtin = true;
      next.attributeCompletionPct = 100;
      next.categoryCompliant = true;
    }
    if (!remainingGroups.has('inventory')) {
      next.hasInventoryData = false;
      next.stockOnHand = 0;
      next.reservedStock = 0;
      next.inboundStock = 0;
      next.recommendedReorderQty = 0;
      next.leadTimeDays = 14;
    }
    if (!remainingGroups.has('orders')) {
      next.hasOrdersData = false;
      next.dailyVelocity = 0;
      next.velocityChange14dPct = 0;
      next.unitsSold30d = 0;
      next.returnRatePct = 0;
      next.reviewRating = 0;
      next.dispatchSlaBreachPct = 0;
    }
    if (!remainingGroups.has('orders')) next.hasDispatchComplianceData = false;
    if (!remainingGroups.has('vendor_edi')) next.hasVendorComplianceData = false;
    next.hasComplianceData = Boolean(
      next.hasDispatchComplianceData || next.hasVendorComplianceData,
    );
    if (!remainingGroups.has('pricing')) {
      next.hasPricingData = false;
      next.sellingPrice = 0;
      next.msrp = 0;
      next.buyBoxPrice = null;
      next.buyBoxOwned = true;
    }
    if (!remainingGroups.has('inventory') && !remainingGroups.has('pricing')) {
      next.unitCost = 0;
    }

    return next;
  });
}

export function buildSampleSlotRows(slotId: MarketplaceFeedSlotId): Record<string, unknown>[] {
  switch (slotId) {
    case 'shopify_products':
      return [
        { sku: 'SHP-ALV-101', title: 'ALVA Air Fryer 8L Digital', category: 'Kitchen Appliances', collection: 'Countertop Appliances', listing_status: 'active', selling_price: 1625, image_count: 7 },
        { sku: 'SHP-NRD-209', title: 'Nordic Smart Espresso Maker', category: 'Kitchen Appliances', collection: 'Unassigned Drafts', listing_status: 'draft', selling_price: 2890, image_count: 2 },
        { sku: 'SHP-KTC-334', title: 'ChefForge Cast Iron Dutch Oven 6L', category: 'Cookware', collection: 'Winter Cookware', listing_status: 'active', selling_price: 1450, image_count: 6 },
      ];
    case 'shopify_inventory':
      return [
        { sku: 'SHP-ALV-101', stock_on_hand: 32, inbound_stock: 0, lead_time_days: 21, recommended_reorder_qty: 150, unit_cost: 870 },
        { sku: 'SHP-NRD-209', stock_on_hand: 46, inbound_stock: 0, lead_time_days: 14, recommended_reorder_qty: 0, unit_cost: 1590 },
        { sku: 'SHP-KTC-334', stock_on_hand: 215, inbound_stock: 0, lead_time_days: 12, recommended_reorder_qty: 0, unit_cost: 780 },
      ];
    case 'shopify_orders':
      return [
        { sku: 'SHP-ALV-101', units_sold_30d: 102, daily_velocity: 3.4, velocity_change_14d_pct: 42, return_rate_pct: 1.8 },
        { sku: 'SHP-NRD-209', units_sold_30d: 30, daily_velocity: 1.0, velocity_change_14d_pct: 0, return_rate_pct: 1.5 },
        { sku: 'SHP-KTC-334', units_sold_30d: 14, daily_velocity: 0.45, velocity_change_14d_pct: -34, return_rate_pct: 1.2 },
      ];

    case 'takealot_offers':
      return [
        { sku: 'TKL-CSA-882', title: 'CASA Pedal Bin 30L Stainless', listing_status: 'non_buyable', selling_price: 540, buy_box_price: 540, buy_box_owned: true, has_barcode_gtin: false, has_brand_attribute: true, image_count: 2 },
        { sku: 'TKL-AER-411', title: 'AeroBrew Gooseneck Electric Kettle', listing_status: 'non_buyable', selling_price: 890, buy_box_price: 890, buy_box_owned: true, has_barcode_gtin: false, has_brand_attribute: true, image_count: 3 },
        { sku: 'TKL-PUR-219', title: 'PureAir Compact Dehumidifier 12L', listing_status: 'non_buyable', selling_price: 1750, buy_box_price: 1750, buy_box_owned: true, has_barcode_gtin: true, has_brand_attribute: false, image_count: 2 },
        { sku: 'TKL-AUD-773', title: 'StudioPulse ANC Wireless Headphones', listing_status: 'active', selling_price: 1299, buy_box_price: 1149, buy_box_owned: false, has_barcode_gtin: true, has_brand_attribute: true, image_count: 6 },
      ];
    case 'takealot_sales':
      return [
        { sku: 'TKL-CSA-882', units_sold_30d: 93, daily_velocity: 3.1, velocity_change_14d_pct: 12, return_rate_pct: 2.1 },
        { sku: 'TKL-AER-411', units_sold_30d: 72, daily_velocity: 2.4, velocity_change_14d_pct: 18, return_rate_pct: 1.6 },
        { sku: 'TKL-PUR-219', units_sold_30d: 48, daily_velocity: 1.6, velocity_change_14d_pct: 24, return_rate_pct: 2.3 },
        { sku: 'TKL-AUD-773', units_sold_30d: 78, daily_velocity: 2.6, velocity_change_14d_pct: -8, return_rate_pct: 9.2 },
      ];
    case 'takealot_inventory':
      return [
        { sku: 'TKL-CSA-882', stock_on_hand: 64, inbound_stock: 0, lead_time_days: 10, unit_cost: 265 },
        { sku: 'TKL-AER-411', stock_on_hand: 42, inbound_stock: 0, lead_time_days: 12, unit_cost: 460 },
        { sku: 'TKL-PUR-219', stock_on_hand: 29, inbound_stock: 0, lead_time_days: 14, unit_cost: 980 },
        { sku: 'TKL-AUD-773', stock_on_hand: 92, inbound_stock: 0, lead_time_days: 10, unit_cost: 620 },
      ];

    case 'amazon_listings':
      return [
        { sku: 'AMZ-ALV-301', title: 'ALVA Ceramic Tower Heater 2000W', listing_status: 'active', attribute_completion_pct: 95, image_count: 7 },
        { sku: 'AMZ-PRQ-884', title: 'ProTorque 20V Brushless Impact Driver', listing_status: 'suppressed', attribute_completion_pct: 78, image_count: 3 },
      ];
    case 'amazon_orders':
      return [
        { sku: 'AMZ-ALV-301', units_sold_30d: 84, daily_velocity: 2.8, velocity_change_14d_pct: 15, return_rate_pct: 2.4, review_rating: 4.6 },
        { sku: 'AMZ-PRQ-884', units_sold_30d: 57, daily_velocity: 1.9, velocity_change_14d_pct: -12, return_rate_pct: 9.6, review_rating: 3.7 },
      ];
    case 'amazon_fba_inventory':
      return [
        { sku: 'AMZ-ALV-301', stock_on_hand: 118, inbound_stock: 0, lead_time_days: 12, unit_cost: 590 },
        { sku: 'AMZ-PRQ-884', stock_on_hand: 44, inbound_stock: 0, lead_time_days: 14, unit_cost: 1120 },
      ];
    case 'amazon_pricing':
      return [
        { sku: 'AMZ-ALV-301', selling_price: 1190, buy_box_price: 1085, buy_box_owned: false, msrp: 1299 },
        { sku: 'AMZ-PRQ-884', selling_price: 2150, buy_box_price: 2150, buy_box_owned: true, msrp: 2399 },
      ];

    case 'makro_products':
      return [
        { sku: 'MKR-CLM-307', title: 'Nordic Ceramic Tower Heater 2400W', listing_status: 'suppressed', attribute_completion_pct: 54, image_count: 2, selling_price: 1399 },
      ];
    case 'makro_inventory':
      return [
        { sku: 'MKR-CLM-307', stock_on_hand: 44, inbound_stock: 0, lead_time_days: 10, unit_cost: 780 },
      ];
    case 'makro_orders':
      return [
        { sku: 'MKR-CLM-307', units_sold_30d: 51, daily_velocity: 1.7, velocity_change_14d_pct: 9, dispatch_sla_breach_pct: 7.8 },
      ];

    case 'leroy_products':
      return [
        { sku: 'LRM-TLS-218', title: 'LaserLine 360 Cross-Level Tripod Set', listing_status: 'non_buyable', category_compliant: false, attribute_completion_pct: 46, has_brand_attribute: false, image_count: 2 },
      ];
    case 'leroy_inventory':
      return [
        { sku: 'LRM-TLS-218', stock_on_hand: 52, inbound_stock: 0, lead_time_days: 14, selling_price: 1899, unit_cost: 980 },
      ];
    case 'leroy_orders':
      return [
        { sku: 'LRM-TLS-218', units_sold_30d: 42, daily_velocity: 1.4, velocity_change_14d_pct: 6, return_rate_pct: 2.9 },
      ];

    case 'amazon_vendor_edi':
      return [
        { sku: 'AVN-LMN-509', title: 'Lumina HEPA-13 Air Purifier', stock_on_hand: 88, daily_velocity: 1.9, selling_price: 2450, po_fill_rate_pct: 76, asn_compliance_ok: false, chargeback_risk_amount: 4200 },
      ];
  }
}

export function buildSampleSlotCsv(slotId: MarketplaceFeedSlotId): string {
  const rows = buildSampleSlotRows(slotId);
  if (rows.length === 0) return '';
  const headers = Object.keys(rows[0]);
  const escape = (val: unknown) => {
    const s = val === null || val === undefined ? '' : String(val);
    if (s.includes(',') || s.includes('"') || s.includes('\n')) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };
  return [
    headers.join(','),
    ...rows.map((r) => headers.map((h) => escape(r[h])).join(',')),
  ].join('\n');
}
