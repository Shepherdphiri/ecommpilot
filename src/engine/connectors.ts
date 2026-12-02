import {
  ChannelId,
  DataSourceOrigin,
  ListingStatus,
  MarketplaceCommandMeta,
  UnifiedSkuRecord,
} from './types.ts';

export const MARKETPLACE_COMMAND_CENTERS: Record<ChannelId, MarketplaceCommandMeta> = {
  shopify: {
    id: 'shopify',
    name: 'Shopify',
    shortName: 'Shopify',
    commandCenterTitle: 'SHOPIFY COMMAND CENTER',
    specialistRole: 'Shopify Storefront & Inventory Specialist',
    focusAreas: ['Inventory', 'Collections', 'Growth Opportunities', 'Pricing', 'Dead Stock'],
    protocol: 'Shopify Admin & Storefront API',
    region: 'Direct-to-Consumer',
    defaultFeePct: 2.9,
  },
  takealot: {
    id: 'takealot',
    name: 'Takealot',
    shortName: 'Takealot',
    commandCenterTitle: 'TAKEALOT COMMAND CENTER',
    specialistRole: 'Takealot Buyability & Marketplace Specialist',
    focusAreas: ['Buyability', 'Inventory', 'Pricing', 'Content', 'Offer Health'],
    protocol: 'Takealot Seller API v2',
    region: 'South Africa',
    defaultFeePct: 14.5,
  },
  amazon_sp: {
    id: 'amazon_sp',
    name: 'Amazon Seller Central',
    shortName: 'Amazon',
    commandCenterTitle: 'AMAZON COMMAND CENTER',
    specialistRole: 'Amazon Buy Box & FBA Operations Specialist',
    focusAreas: ['Buy Box', 'Suppressed Listings', 'FBA Health', 'Reviews', 'Pricing'],
    protocol: 'Amazon SP-API',
    region: 'US / EU / ZA',
    defaultFeePct: 15.0,
  },
  amazon_vendor: {
    id: 'amazon_vendor',
    name: 'Amazon Vendor Central',
    shortName: 'Amazon Vendor',
    commandCenterTitle: 'AMAZON VENDOR COMMAND CENTER',
    specialistRole: 'Amazon Vendor PO & Chargeback Specialist',
    focusAreas: ['ASN Compliance', 'PO Fulfilment', 'Instock %', 'Chargebacks'],
    protocol: 'Amazon Vendor EDI',
    region: 'Wholesale / Retail',
    defaultFeePct: 8.5,
  },
  makro: {
    id: 'makro',
    name: 'Makro Marketplace',
    shortName: 'Makro',
    commandCenterTitle: 'MAKRO COMMAND CENTER',
    specialistRole: 'Makro Content & SLA Specialist',
    focusAreas: ['Content Quality', 'Availability', 'Pricing', 'Order Performance'],
    protocol: 'Massmart Seller API',
    region: 'South Africa',
    defaultFeePct: 13.0,
  },
  leroy_merlin: {
    id: 'leroy_merlin',
    name: 'Leroy Merlin Marketplace',
    shortName: 'Leroy Merlin',
    commandCenterTitle: 'LEROY MERLIN COMMAND CENTER',
    specialistRole: 'Leroy Merlin Compliance & Attribute Specialist',
    focusAreas: ['Compliance', 'Attributes', 'Availability', 'Pricing'],
    protocol: 'Mirakl Seller API',
    region: 'South Africa / EMEA',
    defaultFeePct: 12.0,
  },
};

export const CHANNEL_LIST: MarketplaceCommandMeta[] = [
  MARKETPLACE_COMMAND_CENTERS.shopify,
  MARKETPLACE_COMMAND_CENTERS.takealot,
  MARKETPLACE_COMMAND_CENTERS.amazon_sp,
  MARKETPLACE_COMMAND_CENTERS.makro,
  MARKETPLACE_COMMAND_CENTERS.leroy_merlin,
  MARKETPLACE_COMMAND_CENTERS.amazon_vendor,
];

export function normalizeChannelId(raw: string): ChannelId | null {
  const v = (raw || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (v.includes('shopify')) return 'shopify';
  if (v.includes('takealot')) return 'takealot';
  if (v.includes('makro') || v.includes('massmart')) return 'makro';
  if (v.includes('vendor')) return 'amazon_vendor';
  if (v.includes('amazon')) return 'amazon_sp';
  if (v.includes('leroy')) return 'leroy_merlin';
  return null;
}

function parseListingStatus(raw: string | undefined, stock?: number): ListingStatus {
  const s = (raw || '').trim().toLowerCase();
  if (s.includes('non_buyable') || s.includes('non-buyable') || s.includes('not buyable')) {
    return 'non_buyable';
  }
  if (s.includes('suppress') || s.includes('blocked') || s.includes('suspended')) {
    return 'suppressed';
  }
  if (s.includes('draft') || s.includes('inactive')) return 'draft';
  if (s.includes('out') || (typeof stock === 'number' && stock <= 0 && s !== 'active')) {
    return 'out_of_stock';
  }
  return 'active';
}

function toNum(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const cleaned = value.replace(/[^0-9.-]/g, '');
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : fallback;
  }
  return fallback;
}

function toBool(value: unknown, fallback = false): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const v = value.trim().toLowerCase();
    if (['false', '0', 'no', 'missing', 'none', 'fail', 'non_compliant'].includes(v)) return false;
    if (['true', '1', 'yes', 'ok', 'pass', 'compliant'].includes(v)) return true;
  }
  return fallback;
}

export function normalizePayloadToUnifiedRecords(
  rows: Record<string, unknown>[],
  sourceOrigin: DataSourceOrigin,
  defaultChannel?: ChannelId,
): UnifiedSkuRecord[] {
  const nowIso = new Date().toISOString();

  return rows
    .filter((row) => row && Object.keys(row).length > 0)
    .map((row, idx) => {
      const normalizedKeys: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(row)) {
        normalizedKeys[k.trim().toLowerCase().replace(/[\s-]+/g, '_')] = v;
      }

      const pick = (...keys: string[]) => {
        for (const key of keys) {
          if (
            normalizedKeys[key] !== undefined &&
            normalizedKeys[key] !== null &&
            String(normalizedKeys[key]).trim() !== ''
          ) {
            return normalizedKeys[key];
          }
        }
        return undefined;
      };

      const channelRaw = pick('channel', 'marketplace', 'platform', 'store', 'sales_channel');
      const normalizedChannel =
        channelRaw === undefined ? undefined : normalizeChannelId(String(channelRaw));
      const channel =
        defaultChannel ??
        normalizedChannel ??
        (channelRaw === undefined ? 'shopify' : null);
      if (!channel) {
        throw new Error(
          `Unsupported marketplace "${String(channelRaw)}" on row ${idx + 1}.`,
        );
      }
      const channelDef = MARKETPLACE_COMMAND_CENTERS[channel];

      const sku = String(
        pick(
          'sku',
          'seller_sku',
          'tsin',
          'asin',
          'variant_sku',
          'item_sku',
          'product_sku',
          'product_id',
        ) ??
          `SKU-${channel.toUpperCase()}-${idx + 101}`,
      ).trim();

      const rawTitle = pick('title', 'product_title', 'name', 'product_name', 'item_name');
      const title = rawTitle !== undefined ? String(rawTitle).trim() : '';

      const rawCategory = pick('category', 'department', 'product_type', 'vertical');
      const category = rawCategory !== undefined ? String(rawCategory).trim() : '';

      const rawCollection = pick('collection', 'merch_collection', 'storefront_collection');
      const collection = rawCollection !== undefined ? String(rawCollection).trim() : '';

      const stockRaw = pick(
        'stock_on_hand',
        'stock',
        'current_stock',
        'inventory',
        'qty',
        'quantity',
        'available',
        'available_quantity',
      );
      const reservedRaw = pick('reserved_stock', 'reserved');
      const inboundRaw = pick('inbound_stock', 'inbound', 'on_order', 'po_qty');
      const leadTimeRaw = pick('lead_time_days', 'lead_time', 'replenishment_days');

      const hasInventoryData =
        stockRaw !== undefined ||
        reservedRaw !== undefined ||
        inboundRaw !== undefined ||
        leadTimeRaw !== undefined;

      const stockOnHand =
        stockRaw !== undefined ? Math.max(0, Math.round(toNum(stockRaw, 0))) : 0;
      const reservedStock =
        reservedRaw !== undefined ? Math.max(0, Math.round(toNum(reservedRaw, 0))) : 0;
      const inboundStock =
        inboundRaw !== undefined ? Math.max(0, Math.round(toNum(inboundRaw, 0))) : 0;
      const leadTimeDays =
        leadTimeRaw !== undefined ? Math.max(1, Math.round(toNum(leadTimeRaw, 14))) : 14;

      const unitsSold30dRaw = pick('units_sold_30d', 'sales_30d', 'monthly_units', 'orders_30d');
      const velocityRaw = pick('daily_velocity', 'velocity', 'avg_daily_sales', 'units_per_day');
      const velocityChangeRaw = pick('velocity_change_14d_pct', 'velocity_change');
      const returnRateRaw = pick('return_rate_pct', 'returns_pct', 'return_rate');
      const reviewRatingRaw = pick('review_rating', 'rating');
      const dispatchSlaRaw = pick('dispatch_sla_breach_pct', 'late_dispatch_pct');

      const hasOrdersData =
        unitsSold30dRaw !== undefined ||
        velocityRaw !== undefined ||
        velocityChangeRaw !== undefined ||
        returnRateRaw !== undefined ||
        reviewRatingRaw !== undefined ||
        dispatchSlaRaw !== undefined;

      const dailyVelocity =
        velocityRaw !== undefined
          ? Math.max(0, toNum(velocityRaw, 0))
          : unitsSold30dRaw !== undefined
            ? Math.max(0, toNum(unitsSold30dRaw, 0) / 30)
            : 0;
      const unitsSold30d =
        unitsSold30dRaw !== undefined
          ? Math.max(0, Math.round(toNum(unitsSold30dRaw, 0)))
          : Math.round(dailyVelocity * 30);

      const velocityChange14dPct =
        velocityChangeRaw !== undefined ? toNum(velocityChangeRaw, 0) : 0;
      const reorderRaw = pick('recommended_reorder_qty', 'reorder_qty');
      const recommendedReorderQty =
        reorderRaw !== undefined ? Math.max(0, Math.round(toNum(reorderRaw, 0))) : 0;

      const sellingPriceRaw = pick('selling_price', 'price', 'offer_price', 'retail_price', 'variant_price');
      const unitCostRaw = pick('unit_cost', 'cost', 'cogs', 'landed_cost');
      const msrpRaw = pick('msrp', 'rrp', 'list_price');
      const buyBoxRaw = pick('buy_box_price', 'buybox_price', 'competitor_price', 'lowest_offer');
      const buyBoxOwnedRaw = pick('buy_box_owned', 'owns_buy_box', 'buybox_won');
      const feePctRaw = pick('marketplace_fee_pct', 'fee_pct', 'commission_pct');
      const fulfillmentRaw = pick('fulfillment_cost', 'pick_pack_cost');
      const shippingRaw = pick('shipping_cost', 'courier_cost', 'freight_cost');
      const vatRaw = pick('vat_rate_pct', 'vat_pct', 'tax_pct');
      const adCostRaw = pick('ad_cost_per_unit', 'ad_cost', 'cpc_cost');
      const minMarginRaw = pick('min_margin_pct', 'margin_floor_pct');

      const hasPricingData =
        (sellingPriceRaw !== undefined && toNum(sellingPriceRaw, 0) > 0) ||
        (unitCostRaw !== undefined && toNum(unitCostRaw, 0) > 0) ||
        buyBoxRaw !== undefined ||
        buyBoxOwnedRaw !== undefined ||
        (msrpRaw !== undefined && toNum(msrpRaw, 0) > 0);

      const sellingPrice =
        sellingPriceRaw !== undefined ? Math.max(0, toNum(sellingPriceRaw, 0)) : 0;
      const unitCost =
        unitCostRaw !== undefined ? Math.max(0, toNum(unitCostRaw, 0)) : 0;
      const marketplaceFeePct =
        feePctRaw !== undefined
          ? Math.max(0, toNum(feePctRaw, channelDef.defaultFeePct))
          : channelDef.defaultFeePct;
      const fulfillmentCost =
        fulfillmentRaw !== undefined ? Math.max(0, toNum(fulfillmentRaw, 0)) : 0;
      const shippingCost =
        shippingRaw !== undefined ? Math.max(0, toNum(shippingRaw, 0)) : 0;
      const vatRatePct = vatRaw !== undefined ? Math.max(0, toNum(vatRaw, 15)) : 15;
      const adCostPerUnit =
        adCostRaw !== undefined ? Math.max(0, toNum(adCostRaw, 0)) : 0;
      const minMarginPct =
        minMarginRaw !== undefined ? Math.max(0, toNum(minMarginRaw, 10)) : 10;
      const msrp =
        msrpRaw !== undefined ? Math.max(0, toNum(msrpRaw, 0)) : 0;

      const buyBoxPrice = buyBoxRaw !== undefined ? Math.max(0, toNum(buyBoxRaw, 0)) : null;
      const buyBoxOwned =
        buyBoxOwnedRaw !== undefined
          ? toBool(buyBoxOwnedRaw, false)
          : buyBoxPrice === null || sellingPrice <= 0
            ? true
            : sellingPrice <= buyBoxPrice * 1.01;

      const statusRaw = pick('listing_status', 'offer_status', 'status', 'state');
      const imageCountRaw = pick('image_count', 'images', 'num_images');
      const titleLengthRaw = pick('title_length');
      const hasBrandRaw = pick('has_brand_attribute', 'has_brand', 'brand_ok');
      const hasBarcodeRaw = pick('has_barcode_gtin', 'has_gtin', 'has_ean', 'barcode_ok');
      const attrRaw = pick('attribute_completion_pct', 'completeness_pct');
      const categoryCompliantRaw = pick('category_compliant', 'compliance_ok');
      const descCharsRaw = pick('description_chars', 'desc_length');

      const hasCatalogData =
        rawTitle !== undefined ||
        rawCategory !== undefined ||
        rawCollection !== undefined ||
        statusRaw !== undefined ||
        imageCountRaw !== undefined ||
        hasBrandRaw !== undefined ||
        hasBarcodeRaw !== undefined ||
        attrRaw !== undefined ||
        categoryCompliantRaw !== undefined ||
        descCharsRaw !== undefined;
      const hasListingQualityData =
        titleLengthRaw !== undefined ||
        imageCountRaw !== undefined ||
        hasBrandRaw !== undefined ||
        hasBarcodeRaw !== undefined ||
        attrRaw !== undefined ||
        categoryCompliantRaw !== undefined ||
        descCharsRaw !== undefined;

      const listingStatus =
        statusRaw !== undefined
          ? parseListingStatus(String(statusRaw), stockRaw !== undefined ? stockOnHand : undefined)
          : 'active';

      const imageCount =
        imageCountRaw !== undefined ? Math.max(0, Math.round(toNum(imageCountRaw, 0))) : 0;
      const titleLength =
        titleLengthRaw !== undefined
          ? Math.max(title.length, Math.round(toNum(titleLengthRaw, title.length)))
          : title.length;
      const hasBrandAttribute =
        hasBrandRaw !== undefined ? toBool(hasBrandRaw, false) : true;
      const hasBarcodeGtin =
        hasBarcodeRaw !== undefined ? toBool(hasBarcodeRaw, false) : true;
      const attributeCompletionPct =
        attrRaw !== undefined
          ? Math.min(100, Math.max(0, Math.round(toNum(attrRaw, 100))))
          : 100;
      const categoryCompliant =
        categoryCompliantRaw !== undefined ? toBool(categoryCompliantRaw, false) : true;
      const descriptionChars =
        descCharsRaw !== undefined ? Math.max(0, Math.round(toNum(descCharsRaw, 0))) : 0;
      const reviewRating =
        reviewRatingRaw !== undefined
          ? Math.min(5, Math.max(1, toNum(reviewRatingRaw, 0)))
          : 0;
      const returnRatePct =
        returnRateRaw !== undefined ? Math.max(0, toNum(returnRateRaw, 0)) : 0;
      const poFillRaw = pick('po_fill_rate_pct', 'fill_rate_pct');
      const poFillRatePct =
        poFillRaw !== undefined ? Math.min(100, Math.max(0, toNum(poFillRaw, 100))) : 100;
      const asnComplianceRaw = pick('asn_compliance_ok', 'asn_ok');
      const asnComplianceOk = toBool(asnComplianceRaw, false);
      const chargebackRaw = pick('chargeback_risk_amount', 'chargeback_risk');
      const hasVendorComplianceData =
        poFillRaw !== undefined &&
        asnComplianceRaw !== undefined &&
        chargebackRaw !== undefined;
      const hasDispatchComplianceData = dispatchSlaRaw !== undefined;
      const hasComplianceData = hasVendorComplianceData || hasDispatchComplianceData;
      const chargebackRiskAmount = Math.max(
        0,
        toNum(chargebackRaw, 0),
      );
      const dispatchSlaBreachPct =
        dispatchSlaRaw !== undefined ? Math.max(0, toNum(dispatchSlaRaw, 0)) : 0;
      const syncLatencyMinutes = Math.max(
        0,
        Math.round(toNum(pick('sync_latency_minutes', 'sync_lag_min'), 0)),
      );

      return {
        sku,
        title,
        category,
        collection,
        channel,
        sourceOrigin,
        stockOnHand,
        reservedStock,
        inboundStock,
        recommendedReorderQty,
        leadTimeDays,
        dailyVelocity: Number(dailyVelocity.toFixed(2)),
        velocityChange14dPct: Number(velocityChange14dPct.toFixed(1)),
        unitsSold30d,
        sellingPrice: Number(sellingPrice.toFixed(2)),
        unitCost: Number(unitCost.toFixed(2)),
        marketplaceFeePct: Number(marketplaceFeePct.toFixed(2)),
        fulfillmentCost: Number(fulfillmentCost.toFixed(2)),
        shippingCost: Number(shippingCost.toFixed(2)),
        vatRatePct: Number(vatRatePct.toFixed(1)),
        adCostPerUnit: Number(adCostPerUnit.toFixed(2)),
        minMarginPct: Number(minMarginPct.toFixed(1)),
        msrp: Number(msrp.toFixed(2)),
        buyBoxPrice: buyBoxPrice !== null ? Number(buyBoxPrice.toFixed(2)) : null,
        buyBoxOwned,
        listingStatus,
        imageCount,
        titleLength,
        hasBrandAttribute,
        hasBarcodeGtin,
        attributeCompletionPct,
        categoryCompliant,
        descriptionChars,
        reviewRating: Number(reviewRating.toFixed(1)),
        returnRatePct: Number(returnRatePct.toFixed(2)),
        poFillRatePct: Number(poFillRatePct.toFixed(1)),
        asnComplianceOk,
        chargebackRiskAmount: Number(chargebackRiskAmount.toFixed(2)),
        dispatchSlaBreachPct: Number(dispatchSlaBreachPct.toFixed(1)),
        syncLatencyMinutes,
        lastSyncedAt: String(pick('last_synced_at') ?? nowIso),
        hasCatalogData,
        hasInventoryData,
        hasOrdersData,
        hasPricingData,
        hasComplianceData,
        hasListingQualityData,
        hasDispatchComplianceData,
        hasVendorComplianceData,
      };
    });
}

export function parseCsvText(csvText: string): Record<string, string>[] {
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  const normalized = csvText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    const next = normalized[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        currentField += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        currentField += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        currentRow.push(currentField.trim());
        currentField = '';
      } else if (ch === '\n') {
        currentRow.push(currentField.trim());
        if (currentRow.some((cell) => cell.length > 0)) {
          rows.push(currentRow);
        }
        currentRow = [];
        currentField = '';
      } else {
        currentField += ch;
      }
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField.trim());
    if (currentRow.some((cell) => cell.length > 0)) {
      rows.push(currentRow);
    }
  }

  if (rows.length < 2) return [];

  const headers = rows[0].map((h) => h.trim());
  const records: Record<string, string>[] = [];

  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    const obj: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      if (headers[c]) {
        obj[headers[c]] = row[c] ?? '';
      }
    }
    records.push(obj);
  }

  return records;
}

export function generateCsvTemplate(records: UnifiedSkuRecord[]): string {
  const headers = [
    'sku',
    'title',
    'category',
    'collection',
    'channel',
    'stock_on_hand',
    'inbound_stock',
    'lead_time_days',
    'daily_velocity',
    'velocity_change_14d_pct',
    'units_sold_30d',
    'selling_price',
    'unit_cost',
    'marketplace_fee_pct',
    'fulfillment_cost',
    'msrp',
    'buy_box_price',
    'buy_box_owned',
    'listing_status',
    'image_count',
    'has_barcode_gtin',
    'attribute_completion_pct',
    'category_compliant',
    'review_rating',
    'return_rate_pct',
  ];

  const escape = (val: unknown) => {
    const s = val === null || val === undefined ? '' : String(val);
    if (s.includes(',') || s.includes('"') || s.includes('\n')) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };

  const lines = [headers.join(',')];
  for (const r of records) {
    lines.push(
      [
        r.sku,
        r.title,
        r.category,
        r.collection,
        r.channel,
        r.stockOnHand,
        r.inboundStock,
        r.leadTimeDays,
        r.dailyVelocity,
        r.velocityChange14dPct,
        r.unitsSold30d,
        r.sellingPrice,
        r.unitCost,
        r.marketplaceFeePct,
        r.fulfillmentCost,
        r.msrp,
        r.buyBoxPrice ?? '',
        r.buyBoxOwned,
        r.listingStatus,
        r.imageCount,
        r.hasBarcodeGtin,
        r.attributeCompletionPct,
        r.categoryCompliant,
        r.reviewRating,
        r.returnRatePct,
      ]
        .map(escape)
        .join(','),
    );
  }

  return lines.join('\n');
}

export function buildSampleConnectorPayload(channel: ChannelId): Record<string, unknown>[] {
  switch (channel) {
    case 'shopify':
      return [
        {
          sku: 'SHP-ALV-410',
          title: 'ALVA Dual-Basket Air Fryer 8L',
          category: 'Kitchen Appliances',
          collection: 'Summer Kitchen Essentials',
          channel: 'shopify',
          stock_on_hand: 32,
          inbound_stock: 0,
          lead_time_days: 21,
          daily_velocity: 4.5,
          velocity_change_14d_pct: 42,
          selling_price: 1699,
          unit_cost: 920,
          listing_status: 'active',
        },
      ];
    case 'takealot':
      return [
        {
          sku: 'TKL-CSA-909',
          title: 'CASA 30L Stainless Pedal Bin',
          category: 'Home & Kitchen',
          channel: 'takealot',
          stock_on_hand: 54,
          daily_velocity: 3.1,
          selling_price: 599,
          unit_cost: 290,
          listing_status: 'non_buyable',
          image_count: 2,
          has_barcode_gtin: false,
        },
      ];
    case 'amazon_sp':
      return [
        {
          sku: 'AMZ-ALV-119',
          title: 'ALVA 2000W Ceramic Tower Heater',
          category: 'Climate Control',
          channel: 'amazon_sp',
          stock_on_hand: 94,
          daily_velocity: 2.9,
          selling_price: 1299,
          unit_cost: 640,
          buy_box_price: 1189,
          buy_box_owned: false,
          listing_status: 'active',
        },
      ];
    case 'makro':
      return [
        {
          sku: 'MKR-CHF-205',
          title: 'ChefForge Cast Iron Cookware Set',
          category: 'Cookware',
          channel: 'makro',
          stock_on_hand: 38,
          daily_velocity: 1.7,
          selling_price: 1799,
          unit_cost: 950,
          listing_status: 'suppressed',
          image_count: 2,
          attribute_completion_pct: 52,
        },
      ];
    case 'leroy_merlin':
      return [
        {
          sku: 'LRM-RYB-512',
          title: 'LaserLine 360 Green Beam Cross-Level',
          category: 'Power Tools & DIY',
          channel: 'leroy_merlin',
          stock_on_hand: 42,
          daily_velocity: 1.5,
          selling_price: 2150,
          unit_cost: 1120,
          listing_status: 'non_buyable',
          attribute_completion_pct: 48,
          category_compliant: false,
        },
      ];
    case 'amazon_vendor':
      return [
        {
          sku: 'AVN-VLT-804',
          title: 'VoltCore 1200Wh Solar Backup Station',
          category: 'Backup Power',
          channel: 'amazon_vendor',
          stock_on_hand: 92,
          daily_velocity: 2.2,
          selling_price: 8900,
          unit_cost: 5400,
          po_fill_rate_pct: 74,
          asn_compliance_ok: false,
          chargeback_risk_amount: 5400,
        },
      ];
  }
}

const RAW_DEFAULT_MERCHANT_RECORDS: Omit<
  UnifiedSkuRecord,
  'shippingCost' | 'vatRatePct' | 'adCostPerUnit' | 'minMarginPct'
>[] = [
  // ================= TAKEALOT (3 Non-Buyable Offers + Stockout) =================
  {
    sku: 'TKL-CSA-882',
    title: 'CASA Pedal Bin 30L Stainless',
    category: 'Home & Utility',
    collection: 'Kitchen Storage',
    channel: 'takealot',
    sourceOrigin: 'api_connector',
    stockOnHand: 64,
    reservedStock: 0,
    inboundStock: 0,
    recommendedReorderQty: 0,
    leadTimeDays: 10,
    dailyVelocity: 3.1,
    velocityChange14dPct: 12,
    unitsSold30d: 93,
    sellingPrice: 540,
    unitCost: 265,
    marketplaceFeePct: 14.5,
    fulfillmentCost: 55,
    msrp: 599,
    buyBoxPrice: 540,
    buyBoxOwned: true,
    listingStatus: 'non_buyable',
    imageCount: 2,
    titleLength: 28,
    hasBrandAttribute: true,
    hasBarcodeGtin: false,
    attributeCompletionPct: 68,
    categoryCompliant: true,
    descriptionChars: 190,
    reviewRating: 4.5,
    returnRatePct: 2.1,
    poFillRatePct: 98,
    asnComplianceOk: true,
    chargebackRiskAmount: 0,
    dispatchSlaBreachPct: 1.0,
    syncLatencyMinutes: 9,
    lastSyncedAt: '2026-11-27T06:45:00Z',
  },
  {
    sku: 'TKL-AER-411',
    title: 'AeroBrew Gooseneck Electric Kettle',
    category: 'Kitchen Appliances',
    collection: 'Coffee & Tea',
    channel: 'takealot',
    sourceOrigin: 'api_connector',
    stockOnHand: 42,
    reservedStock: 0,
    inboundStock: 0,
    recommendedReorderQty: 0,
    leadTimeDays: 12,
    dailyVelocity: 2.4,
    velocityChange14dPct: 18,
    unitsSold30d: 72,
    sellingPrice: 890,
    unitCost: 460,
    marketplaceFeePct: 14.5,
    fulfillmentCost: 60,
    msrp: 949,
    buyBoxPrice: 890,
    buyBoxOwned: true,
    listingStatus: 'non_buyable',
    imageCount: 3,
    titleLength: 34,
    hasBrandAttribute: true,
    hasBarcodeGtin: false,
    attributeCompletionPct: 74,
    categoryCompliant: true,
    descriptionChars: 240,
    reviewRating: 4.7,
    returnRatePct: 1.6,
    poFillRatePct: 99,
    asnComplianceOk: true,
    chargebackRiskAmount: 0,
    dispatchSlaBreachPct: 0.9,
    syncLatencyMinutes: 8,
    lastSyncedAt: '2026-11-27T06:46:00Z',
  },
  {
    sku: 'TKL-PUR-219',
    title: 'PureAir Compact Dehumidifier 12L',
    category: 'Climate Control',
    collection: 'Air Care',
    channel: 'takealot',
    sourceOrigin: 'api_connector',
    stockOnHand: 29,
    reservedStock: 0,
    inboundStock: 0,
    recommendedReorderQty: 0,
    leadTimeDays: 14,
    dailyVelocity: 1.6,
    velocityChange14dPct: 24,
    unitsSold30d: 48,
    sellingPrice: 1750,
    unitCost: 980,
    marketplaceFeePct: 14.5,
    fulfillmentCost: 95,
    msrp: 1899,
    buyBoxPrice: 1750,
    buyBoxOwned: true,
    listingStatus: 'non_buyable',
    imageCount: 2,
    titleLength: 32,
    hasBrandAttribute: false,
    hasBarcodeGtin: true,
    attributeCompletionPct: 64,
    categoryCompliant: true,
    descriptionChars: 180,
    reviewRating: 4.4,
    returnRatePct: 2.3,
    poFillRatePct: 97,
    asnComplianceOk: true,
    chargebackRiskAmount: 0,
    dispatchSlaBreachPct: 1.1,
    syncLatencyMinutes: 10,
    lastSyncedAt: '2026-11-27T06:47:00Z',
  },
  {
    sku: 'TKL-AUD-773',
    title: 'StudioPulse ANC Wireless Headphones',
    category: 'Consumer Electronics',
    collection: 'Audio',
    channel: 'takealot',
    sourceOrigin: 'api_connector',
    stockOnHand: 92,
    reservedStock: 4,
    inboundStock: 0,
    recommendedReorderQty: 0,
    leadTimeDays: 10,
    dailyVelocity: 2.6,
    velocityChange14dPct: -8,
    unitsSold30d: 78,
    sellingPrice: 1299,
    unitCost: 620,
    marketplaceFeePct: 14.5,
    fulfillmentCost: 65,
    msrp: 1499,
    buyBoxPrice: 1149,
    buyBoxOwned: false,
    listingStatus: 'active',
    imageCount: 6,
    titleLength: 45,
    hasBrandAttribute: true,
    hasBarcodeGtin: true,
    attributeCompletionPct: 94,
    categoryCompliant: true,
    descriptionChars: 610,
    reviewRating: 4.1,
    returnRatePct: 9.2,
    poFillRatePct: 97,
    asnComplianceOk: true,
    chargebackRiskAmount: 0,
    dispatchSlaBreachPct: 1.4,
    syncLatencyMinutes: 8,
    lastSyncedAt: '2026-11-27T06:48:00Z',
  },

  // ================= SHOPIFY =================
  {
    sku: 'SHP-ALV-101',
    title: 'ALVA Air Fryer 8L Digital',
    category: 'Kitchen Appliances',
    collection: 'Countertop Appliances',
    channel: 'shopify',
    sourceOrigin: 'api_connector',
    stockOnHand: 32,
    reservedStock: 2,
    inboundStock: 0,
    recommendedReorderQty: 150,
    leadTimeDays: 21,
    dailyVelocity: 3.4,
    velocityChange14dPct: 42,
    unitsSold30d: 102,
    sellingPrice: 1625,
    unitCost: 870,
    marketplaceFeePct: 2.9,
    fulfillmentCost: 85,
    msrp: 1799,
    buyBoxPrice: null,
    buyBoxOwned: true,
    listingStatus: 'active',
    imageCount: 7,
    titleLength: 42,
    hasBrandAttribute: true,
    hasBarcodeGtin: true,
    attributeCompletionPct: 96,
    categoryCompliant: true,
    descriptionChars: 640,
    reviewRating: 4.8,
    returnRatePct: 1.8,
    poFillRatePct: 100,
    asnComplianceOk: true,
    chargebackRiskAmount: 0,
    dispatchSlaBreachPct: 0.8,
    syncLatencyMinutes: 4,
    lastSyncedAt: '2026-11-27T06:50:00Z',
  },
  {
    sku: 'SHP-NRD-209',
    title: 'Nordic Smart Espresso Maker',
    category: 'Kitchen Appliances',
    collection: 'Unassigned Drafts',
    channel: 'shopify',
    sourceOrigin: 'api_connector',
    stockOnHand: 46,
    reservedStock: 0,
    inboundStock: 0,
    recommendedReorderQty: 0,
    leadTimeDays: 14,
    dailyVelocity: 1.0,
    velocityChange14dPct: 0,
    unitsSold30d: 30,
    sellingPrice: 2890,
    unitCost: 1590,
    marketplaceFeePct: 2.9,
    fulfillmentCost: 115,
    msrp: 3199,
    buyBoxPrice: null,
    buyBoxOwned: true,
    listingStatus: 'draft',
    imageCount: 2,
    titleLength: 27,
    hasBrandAttribute: true,
    hasBarcodeGtin: true,
    attributeCompletionPct: 72,
    categoryCompliant: true,
    descriptionChars: 140,
    reviewRating: 4.6,
    returnRatePct: 1.5,
    poFillRatePct: 100,
    asnComplianceOk: true,
    chargebackRiskAmount: 0,
    dispatchSlaBreachPct: 0.5,
    syncLatencyMinutes: 5,
    lastSyncedAt: '2026-11-27T06:52:00Z',
  },
  {
    sku: 'SHP-KTC-334',
    title: 'ChefForge Cast Iron Dutch Oven 6L',
    category: 'Cookware',
    collection: 'Winter Cookware',
    channel: 'shopify',
    sourceOrigin: 'api_connector',
    stockOnHand: 215,
    reservedStock: 2,
    inboundStock: 0,
    recommendedReorderQty: 0,
    leadTimeDays: 12,
    dailyVelocity: 0.45,
    velocityChange14dPct: -34,
    unitsSold30d: 14,
    sellingPrice: 1450,
    unitCost: 780,
    marketplaceFeePct: 2.9,
    fulfillmentCost: 95,
    msrp: 1599,
    buyBoxPrice: null,
    buyBoxOwned: true,
    listingStatus: 'active',
    imageCount: 6,
    titleLength: 33,
    hasBrandAttribute: true,
    hasBarcodeGtin: true,
    attributeCompletionPct: 92,
    categoryCompliant: true,
    descriptionChars: 520,
    reviewRating: 4.7,
    returnRatePct: 1.2,
    poFillRatePct: 100,
    asnComplianceOk: true,
    chargebackRiskAmount: 0,
    dispatchSlaBreachPct: 0.9,
    syncLatencyMinutes: 4,
    lastSyncedAt: '2026-11-27T06:54:00Z',
  },

  // ================= AMAZON SELLER CENTRAL =================
  {
    sku: 'AMZ-ALV-301',
    title: 'ALVA Ceramic Tower Heater 2000W',
    category: 'Climate Control',
    collection: 'Heating',
    channel: 'amazon_sp',
    sourceOrigin: 'api_connector',
    stockOnHand: 118,
    reservedStock: 6,
    inboundStock: 0,
    recommendedReorderQty: 0,
    leadTimeDays: 12,
    dailyVelocity: 2.8,
    velocityChange14dPct: 15,
    unitsSold30d: 84,
    sellingPrice: 1190,
    unitCost: 590,
    marketplaceFeePct: 15.0,
    fulfillmentCost: 85,
    msrp: 1299,
    buyBoxPrice: 1085,
    buyBoxOwned: false,
    listingStatus: 'active',
    imageCount: 7,
    titleLength: 48,
    hasBrandAttribute: true,
    hasBarcodeGtin: true,
    attributeCompletionPct: 95,
    categoryCompliant: true,
    descriptionChars: 790,
    reviewRating: 4.6,
    returnRatePct: 2.4,
    poFillRatePct: 99,
    asnComplianceOk: true,
    chargebackRiskAmount: 0,
    dispatchSlaBreachPct: 0.6,
    syncLatencyMinutes: 5,
    lastSyncedAt: '2026-11-27T06:51:00Z',
  },
  {
    sku: 'AMZ-PRQ-884',
    title: 'ProTorque 20V Brushless Impact Driver',
    category: 'Power Tools',
    collection: 'Workshop Tools',
    channel: 'amazon_sp',
    sourceOrigin: 'api_connector',
    stockOnHand: 44,
    reservedStock: 2,
    inboundStock: 0,
    recommendedReorderQty: 0,
    leadTimeDays: 14,
    dailyVelocity: 1.9,
    velocityChange14dPct: -12,
    unitsSold30d: 57,
    sellingPrice: 2150,
    unitCost: 1120,
    marketplaceFeePct: 15.0,
    fulfillmentCost: 110,
    msrp: 2399,
    buyBoxPrice: 2150,
    buyBoxOwned: true,
    listingStatus: 'suppressed',
    imageCount: 3,
    titleLength: 41,
    hasBrandAttribute: true,
    hasBarcodeGtin: true,
    attributeCompletionPct: 78,
    categoryCompliant: true,
    descriptionChars: 430,
    reviewRating: 3.7,
    returnRatePct: 9.6,
    poFillRatePct: 96,
    asnComplianceOk: true,
    chargebackRiskAmount: 0,
    dispatchSlaBreachPct: 1.2,
    syncLatencyMinutes: 7,
    lastSyncedAt: '2026-11-27T06:53:00Z',
  },

  // ================= MAKRO MARKETPLACE =================
  {
    sku: 'MKR-CLM-307',
    title: 'Nordic Ceramic Tower Heater 2400W',
    category: 'Climate Control',
    collection: 'Winter Heating',
    channel: 'makro',
    sourceOrigin: 'api_connector',
    stockOnHand: 44,
    reservedStock: 0,
    inboundStock: 0,
    recommendedReorderQty: 0,
    leadTimeDays: 10,
    dailyVelocity: 1.7,
    velocityChange14dPct: 9,
    unitsSold30d: 51,
    sellingPrice: 1399,
    unitCost: 780,
    marketplaceFeePct: 13.0,
    fulfillmentCost: 95,
    msrp: 1549,
    buyBoxPrice: 1399,
    buyBoxOwned: true,
    listingStatus: 'suppressed',
    imageCount: 2,
    titleLength: 33,
    hasBrandAttribute: false,
    hasBarcodeGtin: false,
    attributeCompletionPct: 54,
    categoryCompliant: true,
    descriptionChars: 170,
    reviewRating: 4.3,
    returnRatePct: 3.1,
    poFillRatePct: 94,
    asnComplianceOk: true,
    chargebackRiskAmount: 0,
    dispatchSlaBreachPct: 7.8,
    syncLatencyMinutes: 20,
    lastSyncedAt: '2026-11-27T06:35:00Z',
  },

  // ================= LEROY MERLIN MARKETPLACE =================
  {
    sku: 'LRM-TLS-218',
    title: 'LaserLine 360 Cross-Level Tripod Set',
    category: 'Measurement Tools',
    collection: 'DIY & Laser Tools',
    channel: 'leroy_merlin',
    sourceOrigin: 'csv_upload',
    stockOnHand: 52,
    reservedStock: 2,
    inboundStock: 0,
    recommendedReorderQty: 0,
    leadTimeDays: 14,
    dailyVelocity: 1.4,
    velocityChange14dPct: 6,
    unitsSold30d: 42,
    sellingPrice: 1899,
    unitCost: 980,
    marketplaceFeePct: 12.0,
    fulfillmentCost: 95,
    msrp: 2099,
    buyBoxPrice: 1899,
    buyBoxOwned: true,
    listingStatus: 'non_buyable',
    imageCount: 2,
    titleLength: 36,
    hasBrandAttribute: false,
    hasBarcodeGtin: true,
    attributeCompletionPct: 46,
    categoryCompliant: false,
    descriptionChars: 150,
    reviewRating: 4.4,
    returnRatePct: 2.9,
    poFillRatePct: 95,
    asnComplianceOk: true,
    chargebackRiskAmount: 0,
    dispatchSlaBreachPct: 1.8,
    syncLatencyMinutes: 19,
    lastSyncedAt: '2026-11-27T06:30:00Z',
  },

  // ================= AMAZON VENDOR CENTRAL =================
  {
    sku: 'AVN-LMN-509',
    title: 'Lumina HEPA-13 Air Purifier',
    category: 'Climate Control',
    collection: 'Air Care',
    channel: 'amazon_vendor',
    sourceOrigin: 'csv_upload',
    stockOnHand: 88,
    reservedStock: 14,
    inboundStock: 20,
    recommendedReorderQty: 0,
    leadTimeDays: 18,
    dailyVelocity: 1.9,
    velocityChange14dPct: 11,
    unitsSold30d: 57,
    sellingPrice: 2450,
    unitCost: 1490,
    marketplaceFeePct: 8.5,
    fulfillmentCost: 140,
    msrp: 2799,
    buyBoxPrice: 2450,
    buyBoxOwned: true,
    listingStatus: 'active',
    imageCount: 6,
    titleLength: 46,
    hasBrandAttribute: true,
    hasBarcodeGtin: true,
    attributeCompletionPct: 94,
    categoryCompliant: true,
    descriptionChars: 610,
    reviewRating: 4.5,
    returnRatePct: 2.7,
    poFillRatePct: 76,
    asnComplianceOk: false,
    chargebackRiskAmount: 4200,
    dispatchSlaBreachPct: 5.5,
    syncLatencyMinutes: 14,
    lastSyncedAt: '2026-11-27T06:40:00Z',
  },
  {
    sku: 'TKL-KTC-334',
    title: 'ChefForge Cast Iron Dutch Oven 6L',
    category: 'Cookware',
    collection: 'Winter Cookware',
    channel: 'takealot',
    sourceOrigin: 'api_connector',
    stockOnHand: 9,
    reservedStock: 1,
    inboundStock: 0,
    recommendedReorderQty: 45,
    leadTimeDays: 14,
    dailyVelocity: 1.8,
    velocityChange14dPct: 26,
    unitsSold30d: 54,
    sellingPrice: 1499,
    unitCost: 780,
    marketplaceFeePct: 14.5,
    fulfillmentCost: 85,
    msrp: 1599,
    buyBoxPrice: 1499,
    buyBoxOwned: true,
    listingStatus: 'active',
    imageCount: 6,
    titleLength: 33,
    hasBrandAttribute: true,
    hasBarcodeGtin: true,
    attributeCompletionPct: 92,
    categoryCompliant: true,
    descriptionChars: 520,
    reviewRating: 4.7,
    returnRatePct: 1.4,
    poFillRatePct: 98,
    asnComplianceOk: true,
    chargebackRiskAmount: 0,
    dispatchSlaBreachPct: 1.0,
    syncLatencyMinutes: 6,
    lastSyncedAt: '2026-11-27T06:55:00Z',
  },
];

export const DEFAULT_MERCHANT_RECORDS: UnifiedSkuRecord[] = RAW_DEFAULT_MERCHANT_RECORDS.map(
  (r) => ({
    ...r,
    shippingCost: 0,
    vatRatePct: 15,
    adCostPerUnit: 0,
    minMarginPct: 10,
    hasCatalogData: true,
    hasInventoryData: true,
    hasOrdersData: true,
    hasPricingData: true,
    hasComplianceData: true,
    hasListingQualityData: true,
    hasDispatchComplianceData: true,
    hasVendorComplianceData: true,
  }),
);
