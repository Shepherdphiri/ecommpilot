import { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import { fetchAllPaged, fetchAllPagedParallel } from './supabase.ts';
import { calculateUnitEconomics, MarketplaceChannel } from './uploadProcessor.ts';

const CHANNEL_NAMES: Record<MarketplaceChannel, string> = {
  shopify: 'Shopify D2C',
  takealot: 'Takealot Seller',
  amazon_sp: 'Amazon Seller Central',
  amazon_vendor: 'Amazon Vendor Central',
  makro: 'Makro Marketplace',
  leroy_merlin: 'Leroy Merlin',
};

const SLOT_DEFINITIONS: Array<{
  slotId: string;
  channel: MarketplaceChannel;
  title: string;
  description: string;
  required: boolean;
  expectedColumns: string[];
  weightPct: number;
  unlocksSummary: string;
}> = [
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

const ANALYSIS_RULES: Array<{
  id: string;
  channel: MarketplaceChannel;
  title: string;
  description: string;
  requiredSlotIds: string[];
}> = [
  { id: 'shp_collection_growth', channel: 'shopify', title: 'Collection Visibility & Draft Growth Analysis', description: 'Detects draft/unassigned SKUs with active warehouse stock blocking D2C conversion.', requiredSlotIds: ['shopify_products', 'shopify_inventory'] },
  { id: 'shp_stockout', channel: 'shopify', title: 'Velocity-Adjusted Stockout Forecasting', description: 'Compares 14-day order velocity surge against on-hand stock and supplier lead time.', requiredSlotIds: ['shopify_inventory', 'shopify_orders'] },
  { id: 'shp_dead_stock', channel: 'shopify', title: 'Dead Stock Working Capital Analysis', description: 'Identifies overstocked slow movers tying up working capital above 60 days cover.', requiredSlotIds: ['shopify_inventory', 'shopify_orders'] },
  { id: 'tkl_buyability', channel: 'takealot', title: 'Takealot Non-Buyable Offer Recovery', description: 'Pinpoints non-buyable holds (missing GTIN barcode, low image count, missing brand).', requiredSlotIds: ['takealot_offers'] },
  { id: 'tkl_buybox', channel: 'takealot', title: 'Takealot Buy Box & Pricing Competitiveness', description: 'Flags active offers losing the Buy Box due to price gaps vs competing sellers.', requiredSlotIds: ['takealot_offers', 'takealot_sales'] },
  { id: 'tkl_stockout', channel: 'takealot', title: 'Takealot DC Stockout & Lead-Time Risk', description: 'Cross-references Takealot DC stock cover against 14-day unit sales velocity.', requiredSlotIds: ['takealot_inventory', 'takealot_sales'] },
  { id: 'amz_suppressed', channel: 'amazon_sp', title: 'Suppressed Listing & NCX Return Alert', description: 'Detects suppressed ASINs driven by high return rates, review drops, or missing catalog specs.', requiredSlotIds: ['amazon_listings', 'amazon_orders'] },
  { id: 'amz_fba_stockout', channel: 'amazon_sp', title: 'FBA Stockout & Velocity Surge Forecasting', description: 'Calculates FBA days-of-cover against supplier lead times and 14-day order acceleration.', requiredSlotIds: ['amazon_fba_inventory', 'amazon_orders'] },
  { id: 'amz_buybox', channel: 'amazon_sp', title: 'Buy Box Ownership & Repricing Strategy', description: 'Tracks Buy Box losses and revenue exposure when competitor offers undercut your price.', requiredSlotIds: ['amazon_pricing', 'amazon_orders'] },
  { id: 'mkr_suppressed', channel: 'makro', title: 'Makro Suppressed Listing & Content Deficit', description: 'Finds suppressed Massmart listings with incomplete product attributes and missing images.', requiredSlotIds: ['makro_products'] },
  { id: 'mkr_sla', channel: 'makro', title: 'Dispatch SLA Breach & Order Performance', description: 'Monitors late dispatch SLA percentages threatening seller standing.', requiredSlotIds: ['makro_products', 'makro_orders'] },
  { id: 'mkr_stockout', channel: 'makro', title: 'Makro Availability & Stockout Risk', description: 'Cross-checks stock cover against order velocity and replenishment lead times.', requiredSlotIds: ['makro_inventory', 'makro_orders'] },
  { id: 'lrm_compliance', channel: 'leroy_merlin', title: 'Mirakl Category Compliance & Attribute Audit', description: 'Detects rejected DIY listings failing technical voltage, IP rating, or brand attributes.', requiredSlotIds: ['leroy_products'] },
  { id: 'lrm_stockout', channel: 'leroy_merlin', title: 'Leroy Merlin Replenishment & Stockout Risk', description: 'Predicts upcoming stockouts by joining Mirakl inventory feeds with order velocity.', requiredSlotIds: ['leroy_inventory', 'leroy_orders'] },
  { id: 'lrm_pricing', channel: 'leroy_merlin', title: 'DIY Buy Box & Pricing Competitiveness', description: 'Identifies Buy Box pricing gaps across active Leroy Merlin offers.', requiredSlotIds: ['leroy_products', 'leroy_inventory', 'leroy_orders'] },
  { id: 'avn_asn', channel: 'amazon_vendor', title: 'EDI 856 ASN Compliance & Chargeback Recovery', description: 'Tracks ASN mismatches, PO fill rate drops, and disputable vendor chargebacks.', requiredSlotIds: ['amazon_vendor_edi'] },
];

const REJECTION_REASON_LABELS: Record<string, string> = {
  inaccurate_data: 'Source export data stale or inaccurate',
  margin_too_thin: 'Margin / fee economics unacceptable',
  supplier_constraint: 'Supplier MOQ or lead-time constraint',
  channel_policy_conflict: 'Marketplace policy or promo conflict',
  already_handled: 'Already resolved outside EcomPilot',
  not_priority: 'Low commercial priority right now',
};

const CATEGORY_LABELS: Record<string, string> = {
  stockout: 'Stockout Risk',
  dead_stock: 'Dead Stock',
  aged_storage: 'Aged Storage (>150d)',
  inter_channel_transfer: 'Inter-Channel Transfer',
  buyability: 'Non-Buyable Offer',
  buy_box: 'Buy Box & Repricing',
  pricing: 'Margin Floor Protection',
  listing_quality: 'Listing Quality',
  category_compliance: 'Category Compliance',
  returns: 'High Returns (>6%)',
  review_health: 'Low Rating (<3.8★)',
  sla_breach: 'Dispatch SLA Breach (>4%)',
  vendor_asn: 'Vendor ASN / Chargebacks',
};

export interface WarRoomPageOptions {
  page?: number;
  pageSize?: number;
  channel?: string;
  severity?: string;
  category?: string;
  search?: string;
}

export async function buildWarRoomSnapshotFromDb(
  adminClient: SupabaseClient,
  workspaceId: string,
  pageOpts?: WarRoomPageOptions,
) {
  const now = new Date();
  const nowIso = now.toISOString();
  const todayDate = nowIso.slice(0, 10);
  const monthStartIso = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();

  if (pageOpts && (pageOpts.page !== undefined || pageOpts.pageSize !== undefined)) {
    return buildPagedWarRoomSnapshotFromDb(adminClient, workspaceId, pageOpts, nowIso, todayDate);
  }

  const [
    wsRes,
    uploadsData,
    productChannelsData,
    productsData,
    snapshotsData,
    issuesData,
    recsData,
    auditsData,
    tasksData,
    feedbackData,
    historyData,
  ] = await Promise.all([
    adminClient.from('workspaces').select('id, name, default_currency').eq('id', workspaceId).single(),
    fetchAllPaged<Record<string, unknown>>((from, to) =>
      adminClient
        .from('marketplace_uploads')
        .select('*')
        .eq('workspace_id', workspaceId)
        .order('uploaded_at', { ascending: false })
        .range(from, to),
    ),
    fetchAllPaged<Record<string, unknown>>((from, to) =>
      adminClient
        .from('product_channels')
        .select('*')
        .eq('workspace_id', workspaceId)
        .range(from, to),
    ),
    fetchAllPaged<Record<string, unknown>>((from, to) =>
      adminClient
        .from('products')
        .select('id, title, category, collection, brand, gtin_barcode')
        .eq('workspace_id', workspaceId)
        .range(from, to),
    ),
    fetchAllPaged<Record<string, unknown>>((from, to) =>
      adminClient
        .from('inventory_snapshots')
        .select('*')
        .eq('workspace_id', workspaceId)
        .eq('is_current', true)
        .range(from, to),
    ),
    fetchAllPaged<Record<string, unknown>>((from, to) =>
      adminClient.from('issues').select('*').eq('workspace_id', workspaceId).range(from, to),
    ),
    fetchAllPaged<Record<string, unknown>>((from, to) =>
      adminClient
        .from('recommendations')
        .select('*')
        .eq('workspace_id', workspaceId)
        .order('priority_score', { ascending: false })
        .range(from, to),
    ),
    fetchAllPaged<Record<string, unknown>>((from, to) =>
      adminClient.from('trust_audits').select('*').eq('workspace_id', workspaceId).range(from, to),
    ),
    fetchAllPaged<Record<string, unknown>>((from, to) =>
      adminClient.from('tasks').select('*').eq('workspace_id', workspaceId).range(from, to),
    ),
    fetchAllPaged<Record<string, unknown>>((from, to) =>
      adminClient
        .from('recommendation_feedback')
        .select('*')
        .eq('workspace_id', workspaceId)
        .order('created_at', { ascending: false })
        .range(from, to),
    ),
    fetchAllPaged<Record<string, unknown>>((from, to) =>
      adminClient
        .from('resolution_history')
        .select('*')
        .eq('workspace_id', workspaceId)
        .order('resolved_at', { ascending: false })
        .range(from, to),
    ),
  ]);

  if (wsRes.error) throw wsRes.error;
  const workspace = wsRes.data;

  // Map latest processed upload per slot
  const latestSlotUpload = new Map<string, Record<string, unknown>>();
  for (const u of uploadsData) {
    if (u.processing_status === 'processed' && !latestSlotUpload.has(String(u.slot_id))) {
      latestSlotUpload.set(String(u.slot_id), u);
    }
  }

  const channelsOrder: MarketplaceChannel[] = ['shopify', 'takealot', 'amazon_sp', 'makro', 'leroy_merlin', 'amazon_vendor'];
  const dataCenters = channelsOrder.map((channel) => {
    const channelDefs = SLOT_DEFINITIONS.filter((s) => s.channel === channel);
    const missingRequiredFiles = channelDefs
      .filter((d) => d.required && !latestSlotUpload.has(d.slotId))
      .map((d) => d.title.replace(/^Upload\s+/i, ''));

    const slots = channelDefs.map((def) => {
      const persisted = latestSlotUpload.get(def.slotId);
      const uploaded = Boolean(persisted);
      const otherMissing = channelDefs
        .filter((other) => other.required && other.slotId !== def.slotId && !latestSlotUpload.has(other.slotId))
        .map((other) => other.title.replace(/^Upload\s+/i, ''));

      return {
        ...def,
        status: uploaded ? 'uploaded' : 'missing',
        lastUploadedAt: (persisted?.uploaded_at as string) ?? null,
        recordsImported: Number(persisted?.records_imported ?? 0),
        fileName: (persisted?.file_name as string) ?? undefined,
        sectionReadinessScore: uploaded ? 100 : 0,
        missingRequiredFiles: uploaded ? otherMissing : [def.title.replace(/^Upload\s+/i, ''), ...otherMissing],
      };
    });

    const totalWeight = channelDefs.reduce((s, d) => s + d.weightPct, 0) || 100;
    const earnedWeight = slots.reduce((s, slot) => s + (slot.status === 'uploaded' ? slot.weightPct : 0), 0);
    const readinessScore = Math.round((earnedWeight / totalWeight) * 100);

    const analyses = ANALYSIS_RULES.filter((r) => r.channel === channel).map((rule) => {
      const missingIds = rule.requiredSlotIds.filter((id) => !latestSlotUpload.has(id));
      const requiredFileLabels = rule.requiredSlotIds.map(
        (id) => (SLOT_DEFINITIONS.find((s) => s.slotId === id)?.title || id).replace(/^Upload\s+/i, ''),
      );
      const missingFileLabels = missingIds.map(
        (id) => (SLOT_DEFINITIONS.find((s) => s.slotId === id)?.title || id).replace(/^Upload\s+/i, ''),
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
        blockedReason: available ? undefined : `Blocked: Missing ${missingFileLabels.join(' & ')}`,
      };
    });

    return {
      channel,
      name: CHANNEL_NAMES[channel],
      readinessScore,
      uploadedCount: slots.filter((s) => s.status === 'uploaded').length,
      totalSlotsCount: slots.length,
      missingRequiredFiles,
      slots,
      analyses,
      availableAnalysesCount: analyses.filter((a) => a.status === 'available').length,
      blockedAnalysesCount: analyses.filter((a) => a.status === 'blocked').length,
    };
  });

  const prodById = new Map<string, Record<string, unknown>>();
  for (const p of productsData) prodById.set(String(p.id), p);

  const snapByPcId = new Map<string, Record<string, unknown>>();
  for (const s of snapshotsData) snapByPcId.set(String(s.product_channel_id), s);

  // Records formatted for UI — strictly honor null/absent vs populated fields without inventing fake values
  const records = productChannelsData.map((pc) => {
    const prod = prodById.get(String(pc.product_id));
    const snap = snapByPcId.get(String(pc.id));

    const hasPricingData = pc.selling_price !== null && Number(pc.selling_price) > 0;
    const hasInventoryData = snap?.stock_on_hand !== null && snap?.stock_on_hand !== undefined;
    const hasOrdersData = snap?.daily_velocity !== null && snap?.daily_velocity !== undefined;
    const hasCatalogData = Boolean(pc.channel_title || pc.listing_status);
    const hasListingQualityData = [
      pc.image_count,
      pc.title_length,
      pc.has_brand_attribute,
      pc.has_barcode_gtin,
      pc.attribute_completion_pct,
      pc.category_compliant,
      pc.description_chars,
    ].some((value) => value !== null && value !== undefined);
    const hasVendorComplianceData =
      snap?.po_fill_rate_pct !== null &&
      snap?.po_fill_rate_pct !== undefined &&
      snap?.asn_compliance_ok !== null &&
      snap?.asn_compliance_ok !== undefined &&
      snap?.chargeback_risk_amount !== null &&
      snap?.chargeback_risk_amount !== undefined;
    const hasDispatchComplianceData =
      snap?.dispatch_sla_breach_pct !== null && snap?.dispatch_sla_breach_pct !== undefined;
    const hasComplianceData = hasVendorComplianceData || hasDispatchComplianceData;

    return {
      sku: String(pc.channel_sku),
      title: String(pc.channel_title ?? prod?.title ?? pc.channel_sku),
      category: String(pc.category ?? prod?.category ?? ''),
      collection: String(pc.collection ?? prod?.collection ?? ''),
      channel: pc.channel as MarketplaceChannel,
      sourceOrigin: pc.source_origin,
      hasCatalogData,
      hasInventoryData,
      hasOrdersData,
      hasPricingData,
      hasComplianceData,
      hasListingQualityData,
      hasVendorComplianceData,
      hasDispatchComplianceData,
      stockOnHand: hasInventoryData ? Number(snap!.stock_on_hand) : 0,
      reservedStock: snap?.reserved_stock !== null && snap?.reserved_stock !== undefined ? Number(snap.reserved_stock) : 0,
      inboundStock: snap?.inbound_stock !== null && snap?.inbound_stock !== undefined ? Number(snap.inbound_stock) : 0,
      recommendedReorderQty:
        snap?.recommended_reorder_qty !== null && snap?.recommended_reorder_qty !== undefined
          ? Number(snap.recommended_reorder_qty)
          : 0,
      leadTimeDays: snap?.lead_time_days !== null && snap?.lead_time_days !== undefined ? Number(snap.lead_time_days) : 0,
      dailyVelocity: hasOrdersData ? Number(snap!.daily_velocity) : 0,
      velocityChange14dPct:
        snap?.velocity_change_14d_pct !== null && snap?.velocity_change_14d_pct !== undefined
          ? Number(snap.velocity_change_14d_pct)
          : 0,
      unitsSold30d: snap?.units_sold_30d !== null && snap?.units_sold_30d !== undefined ? Number(snap.units_sold_30d) : 0,
      sellingPrice: hasPricingData ? Number(pc.selling_price) : 0,
      unitCost: pc.unit_cost !== null && pc.unit_cost !== undefined ? Number(pc.unit_cost) : 0,
      marketplaceFeePct: Number(pc.marketplace_fee_pct ?? 0),
      fulfillmentCost: Number(pc.fulfillment_cost ?? 0),
      shippingCost: Number(pc.shipping_cost ?? 0),
      vatRatePct: Number(pc.vat_rate_pct ?? 15),
      adCostPerUnit: Number(pc.ad_cost_per_unit ?? 0),
      minMarginPct: Number(pc.min_margin_pct ?? 10),
      msrp: pc.msrp !== null && pc.msrp !== undefined ? Number(pc.msrp) : 0,
      buyBoxPrice: pc.buy_box_price !== null && pc.buy_box_price !== undefined ? Number(pc.buy_box_price) : null,
      buyBoxOwned: pc.buy_box_owned !== null && pc.buy_box_owned !== undefined ? Boolean(pc.buy_box_owned) : true,
      listingStatus: (pc.listing_status as string) ?? 'active',
      imageCount: pc.image_count !== null && pc.image_count !== undefined ? Number(pc.image_count) : 0,
      titleLength: pc.title_length !== null && pc.title_length !== undefined ? Number(pc.title_length) : 0,
      hasBrandAttribute: pc.has_brand_attribute !== null ? Boolean(pc.has_brand_attribute) : true,
      hasBarcodeGtin: pc.has_barcode_gtin !== null ? Boolean(pc.has_barcode_gtin) : true,
      attributeCompletionPct:
        pc.attribute_completion_pct !== null && pc.attribute_completion_pct !== undefined
          ? Number(pc.attribute_completion_pct)
          : 0,
      categoryCompliant: pc.category_compliant !== null ? Boolean(pc.category_compliant) : true,
      descriptionChars:
        pc.description_chars !== null && pc.description_chars !== undefined ? Number(pc.description_chars) : 0,
      reviewRating: pc.review_rating !== null && pc.review_rating !== undefined ? Number(pc.review_rating) : 0,
      returnRatePct: pc.return_rate_pct !== null && pc.return_rate_pct !== undefined ? Number(pc.return_rate_pct) : 0,
      poFillRatePct: snap?.po_fill_rate_pct !== null && snap?.po_fill_rate_pct !== undefined ? Number(snap.po_fill_rate_pct) : 0,
      asnComplianceOk: snap?.asn_compliance_ok !== null && snap?.asn_compliance_ok !== undefined ? Boolean(snap.asn_compliance_ok) : true,
      chargebackRiskAmount:
        snap?.chargeback_risk_amount !== null && snap?.chargeback_risk_amount !== undefined
          ? Number(snap.chargeback_risk_amount)
          : 0,
      dispatchSlaBreachPct:
        snap?.dispatch_sla_breach_pct !== null && snap?.dispatch_sla_breach_pct !== undefined
          ? Number(snap.dispatch_sla_breach_pct)
          : 0,
      syncLatencyMinutes:
        snap?.sync_latency_minutes !== null && snap?.sync_latency_minutes !== undefined
          ? Number(snap.sync_latency_minutes)
          : 0,
      lastSyncedAt: String(pc.last_synced_at),
    };
  });

  const issueById = new Map<string, Record<string, unknown>>();
  for (const iss of issuesData) issueById.set(String(iss.id), iss);

  const auditByRecId = new Map<string, Record<string, unknown>>();
  for (const a of auditsData) auditByRecId.set(String(a.recommendation_id), a);

  const taskByRecId = new Map<string, Record<string, unknown>>();
  for (const t of tasksData) taskByRecId.set(String(t.recommendation_id), t);

  const latestFeedbackByRecId = new Map<string, Record<string, unknown>>();
  for (const fb of feedbackData) {
    const rid = String(fb.recommendation_id);
    if (!latestFeedbackByRecId.has(rid)) {
      latestFeedbackByRecId.set(rid, fb);
    }
  }

  const allMappedDecisions = recsData.map((rec, index) => {
    const issue = issueById.get(String(rec.issue_id));
    const audit = auditByRecId.get(String(rec.id));
    const taskRow = taskByRecId.get(String(rec.id));
    const econ =
      rec.unit_economics && Object.keys(rec.unit_economics as Record<string, unknown>).length > 0
        ? rec.unit_economics
        : calculateUnitEconomics({
            selling_price: 0,
            unit_cost: 0,
            marketplace_fee_pct: 14.5,
            fulfillment_cost: 0,
            shipping_cost: 0,
            vat_rate_pct: 15,
            ad_cost_per_unit: 0,
            min_margin_pct: 10,
          });

    return {
      id: String(rec.decision_key),
      sku: String(rec.sku),
      productTitle: String(issue?.product_title ?? rec.sku),
      channel: rec.channel as MarketplaceChannel,
      category: String(rec.category),
      severity: (issue?.severity as 'critical' | 'high' | 'medium') ?? 'high',
      priorityRank: index + 1,
      priorityScore: Number(rec.priority_score),
      issue: String(issue?.title ?? rec.category),
      whyItHappened: String(issue?.root_cause ?? ''),
      whatMustBeDone: String(rec.recommended_action),
      whoShouldDoIt: String(rec.owner_role),
      whenItShouldBeDone: String(rec.due_date),
      expectedResult: String(rec.expected_result),
      estimatedRevenueAtRisk: Number(rec.estimated_revenue_at_risk_14d),
      estimatedNetMarginRisk14d: Number(rec.estimated_net_margin_risk_14d),
      estimatedRecoverableRevenue: Number(rec.estimated_recoverable_margin_14d),
      estimatedRecoverableMargin: Number(rec.estimated_recoverable_margin_14d),
      workingCapitalTrapped: Number(rec.working_capital_trapped),
      storageFeeExposure: Number(rec.storage_fee_exposure),
      returnCostExposure: Number(rec.return_cost_exposure_14d),
      confidenceScore: Number(rec.confidence_score),
      unitEconomics: econ,
      trustAudit: {
        dataUsed: String(audit?.data_used ?? ''),
        ruleTriggered: String(audit?.rule_triggered ?? ''),
        calculation: String(audit?.calculation ?? ''),
        confidence: String(audit?.confidence_basis ?? `${rec.confidence_score}%`),
        ifDoNothing: String(audit?.if_do_nothing ?? ''),
        ifAct: String(audit?.if_act ?? rec.expected_result),
      },
      safetyBlockedPriceCut: Boolean(rec.safety_blocked_price_cut),
      playbook: taskRow?.playbook ?? {
        title: `${CHANNEL_NAMES[rec.channel as MarketplaceChannel] || rec.channel} Execution Playbook`,
        steps: [{ stepNumber: 1, instruction: String(rec.recommended_action), completed: false }],
        expectedOutcome: String(rec.expected_result),
        estimatedTimeLabel: '25 mins',
      },
      rootCauseMetrics: Array.isArray(issue?.root_cause_metrics) ? issue.root_cause_metrics : [],
      actionType: String(rec.action_type),
      suggestedTargetPrice: rec.suggested_target_price !== null ? Number(rec.suggested_target_price) : undefined,
      suggestedReorderUnits: rec.suggested_reorder_units !== null ? Number(rec.suggested_reorder_units) : undefined,
      detectedAt: String(issue?.detected_at ?? rec.presented_at),
      lifecycleStatus: String(rec.lifecycle_status),
      issueStatus: String(issue?.status ?? 'open'),
      taskStatus: String(taskRow?.status ?? 'Open'),
      calibrationAdjustmentPct: Number(rec.calibration_adjustment_pct ?? 0),
    };
  });

  const decisions = allMappedDecisions
    .filter(
      (d) =>
        d.lifecycleStatus !== 'rejected' &&
        d.lifecycleStatus !== 'implemented' &&
        d.lifecycleStatus !== 'verified' &&
        d.issueStatus !== 'resolved' &&
        d.issueStatus !== 'dismissed' &&
        d.taskStatus !== 'Resolved' &&
        d.taskStatus !== 'Cancelled',
    )
    .map((d, idx) => ({ ...d, priorityRank: idx + 1 }));
  const rejectedDecisions = allMappedDecisions.filter((d) => d.lifecycleStatus === 'rejected');

  const recById = new Map<string, Record<string, unknown>>();
  for (const r of recsData) recById.set(String(r.id), r);

  const tasks = tasksData.map((t) => {
    const issue = issueById.get(String(t.issue_id));
    const rec = recById.get(String(t.recommendation_id));
    const completedSet = new Set<number>((t.completed_step_numbers as number[]) ?? []);
    const rawPlaybook = (t.playbook as {
      title?: string;
      steps?: Array<{ stepNumber: number; instruction: string; completed?: boolean }>;
      expectedOutcome?: string;
      estimatedTimeLabel?: string;
    }) ?? {};
    const steps = (rawPlaybook.steps ?? []).map((s) => ({
      stepNumber: s.stepNumber,
      instruction: s.instruction,
      completed: t.status === 'Resolved' ? true : completedSet.has(s.stepNumber),
    }));

    return {
      taskId: String(t.task_code),
      decisionId: String(rec?.decision_key ?? ''),
      sku: String(t.sku),
      productTitle: String(t.product_title),
      issue: String(issue?.title ?? t.category),
      whyItHappened: String(issue?.root_cause ?? ''),
      platform: t.channel as MarketplaceChannel,
      category: String(t.category),
      actionType: rec?.action_type as string | undefined,
      priority: t.priority as 'critical' | 'high' | 'medium',
      revenueImpact: Number(rec?.estimated_revenue_at_risk_14d ?? 0),
      netMarginRisk14d: Number(rec?.estimated_net_margin_risk_14d ?? 0),
      recoverableRevenue: Number(rec?.estimated_recoverable_margin_14d ?? 0),
      confidenceScore: Number(rec?.confidence_score ?? 85),
      assignedTo: String(t.assigned_role),
      dueDate: String(t.due_date),
      status: String(t.status),
      whatMustBeDone: String(rec?.recommended_action ?? ''),
      expectedResult: String(rec?.expected_result ?? ''),
      playbook: {
        title: rawPlaybook.title ?? 'Operational Execution Playbook',
        steps,
        expectedOutcome: rawPlaybook.expectedOutcome ?? String(rec?.expected_result ?? ''),
        estimatedTimeLabel: rawPlaybook.estimatedTimeLabel ?? '30 mins',
      },
      notes: String(t.notes ?? ''),
      evidenceFileName: (t.evidence_file_name as string) ?? undefined,
      createdAt: String(t.created_at),
      resolvedAt: (t.resolved_at as string) ?? undefined,
      resolutionTimeHours: t.resolution_time_hours !== null ? Number(t.resolution_time_hours) : undefined,
      recoveredRevenueActual: t.recovered_revenue_actual !== null ? Number(t.recovered_revenue_actual) : undefined,
    };
  });

  const learningHistory = historyData.map((h) => ({
    id: String(h.id),
    taskId: String(h.task_id),
    issueType: String(h.issue_type),
    category: String(h.category),
    marketplace: h.channel as MarketplaceChannel,
    sku: String(h.sku),
    productTitle: String(h.product_title),
    rootCause: String(h.root_cause),
    actionTaken: String(h.action_taken),
    assignedTeam: String(h.assigned_team),
    timeToResolveHours: Number(h.time_to_resolve_hours),
    timeToResolveLabel: `${Number(h.time_to_resolve_hours)} hours`,
    revenueAtRisk: Number(h.revenue_at_risk),
    recoveredRevenue: Number(h.recovered_revenue),
    status: String(h.status ?? 'verified') as 'verified' | 'superseded',
    supersededAt: (h.superseded_at as string) ?? undefined,
    supersededReason: (h.superseded_reason as string) ?? undefined,
    notes: String(h.notes),
    evidenceFileName: (h.evidence_file_name as string) ?? undefined,
    resolvedAt: String(h.resolved_at),
  }));
  const activeLearningHistory = learningHistory.filter((l) => l.status !== 'superseded');

  const recommendationLedger = recsData.map((rec) => {
    const issue = issueById.get(String(rec.issue_id));
    const fb = latestFeedbackByRecId.get(String(rec.id));
    return {
      decisionId: String(rec.decision_key),
      sku: String(rec.sku),
      productTitle: String(issue?.product_title ?? rec.sku),
      channel: rec.channel as MarketplaceChannel,
      category: String(rec.category),
      actionType: String(rec.action_type),
      issue: String(issue?.title ?? rec.category),
      status: String(rec.lifecycle_status),
      presentedAt: String(rec.presented_at),
      lastUpdatedAt: String(rec.updated_at),
      acceptedAt: (rec.accepted_at as string) ?? undefined,
      rejectedAt: (rec.rejected_at as string) ?? undefined,
      implementedAt: (rec.implemented_at as string) ?? undefined,
      verifiedAt: (rec.verified_at as string) ?? undefined,
      rejectionReason: (fb?.rejection_reason as string) ?? undefined,
      rejectionNote: (fb?.rejection_note as string) ?? undefined,
      predictedMarginRisk14d: Number(rec.estimated_net_margin_risk_14d),
      predictedRecoverableMargin: Number(rec.estimated_recoverable_margin_14d),
      verifiedRevenueRecovered: Number(rec.verified_revenue_recovered),
      issueValidationStatus: (fb?.issue_validation_status as string) ?? undefined,
      issueValidationDetail: (fb?.issue_validation_detail as string) ?? undefined,
      validationNotes: (fb?.rejection_note as string) ?? undefined,
    };
  });

  // Deduplicated SKU-level KPIs (max exposure per SKU+channel)
  const skuMap = new Map<string, { rev: number; margin: number; rec: number }>();
  for (const d of decisions) {
    const k = `${d.channel}::${d.sku}`;
    const prev = skuMap.get(k) || { rev: 0, margin: 0, rec: 0 };
    skuMap.set(k, {
      rev: Math.max(prev.rev, d.estimatedRevenueAtRisk),
      margin: Math.max(prev.margin, d.estimatedNetMarginRisk14d),
      rec: Math.max(prev.rec, d.estimatedRecoverableMargin),
    });
  }
  const revenueAtRisk = Array.from(skuMap.values()).reduce((s, v) => s + v.rev, 0);
  const netMarginRisk14d = Array.from(skuMap.values()).reduce((s, v) => s + v.margin, 0);
  const revenueRecoverable = Array.from(skuMap.values()).reduce((s, v) => s + v.rec, 0);
  const workingCapitalTrapped = decisions.reduce((s, d) => s + d.workingCapitalTrapped, 0);
  const storageFeeExposure = decisions.reduce((s, d) => s + d.storageFeeExposure, 0);
  const returnCostExposure = decisions.reduce((s, d) => s + d.returnCostExposure, 0);

  const criticalIssuesCount = decisions.filter((d) => d.severity === 'critical').length;
  const highIssuesCount = decisions.filter((d) => d.severity === 'high').length;
  const activeTasks = tasks.filter((t) => t.status !== 'Resolved' && t.status !== 'Cancelled');
  const completedTasksCount = tasks.filter((t) => t.status === 'Resolved').length;
  const tasksDueTodayCount = activeTasks.filter((t) => t.dueDate === todayDate).length;
  const overdueTasksCount = activeTasks.filter((t) => t.dueDate < todayDate).length;
  const revenueRecoveredThisMonth = activeLearningHistory
    .filter((l) => l.resolvedAt >= monthStartIso)
    .reduce((s, l) => s + l.recoveredRevenue, 0);

  const marketplaceStats = channelsOrder.map((ch) => {
    const chDecisions = decisions.filter((d) => d.channel === ch);
    const chSku = new Map<string, { rev: number; rec: number }>();
    for (const d of chDecisions) {
      const prev = chSku.get(d.sku) || { rev: 0, rec: 0 };
      chSku.set(d.sku, {
        rev: Math.max(prev.rev, d.estimatedRevenueAtRisk),
        rec: Math.max(prev.rec, d.estimatedRecoverableMargin),
      });
    }
    const chLearning = activeLearningHistory.filter((l) => l.marketplace === ch);
    return {
      channel: ch,
      name: CHANNEL_NAMES[ch],
      openIssues: chDecisions.length,
      criticalIssues: chDecisions.filter((d) => d.severity === 'critical').length,
      revenueAtRisk: Array.from(chSku.values()).reduce((s, v) => s + v.rev, 0),
      recoverableRevenue: Array.from(chSku.values()).reduce((s, v) => s + v.rec, 0),
      resolvedCount: chLearning.length,
      recoveredRevenue: chLearning.reduce((s, l) => s + l.recoveredRevenue, 0),
      topFocus: chDecisions[0]?.issue || 'Channel healthy — monitoring active',
    };
  });

  // Recommendation Accuracy Summary
  const totalPresented = recommendationLedger.length;
  const acceptedCount = recommendationLedger.filter((l) => ['accepted', 'implemented', 'verified'].includes(l.status)).length;
  const rejectedCount = recommendationLedger.filter((l) => l.status === 'rejected').length;
  const implementedCount = recommendationLedger.filter((l) => ['implemented', 'verified'].includes(l.status)).length;
  const verifiedCount = recommendationLedger.filter((l) => l.status === 'verified').length;
  const decidedCount = acceptedCount + rejectedCount;
  const acceptanceRatePct = decidedCount > 0 ? Math.round((acceptedCount / decidedCount) * 100) : 0;
  const implementationRatePct = acceptedCount > 0 ? Math.round((implementedCount / acceptedCount) * 100) : 0;
  const verificationRatePct = implementedCount > 0 ? Math.round((verifiedCount / implementedCount) * 100) : 0;
  const predictedRecoveryOnVerified = recommendationLedger.filter((l) => l.status === 'verified').reduce((s, l) => s + l.predictedRecoverableMargin, 0);
  const verifiedRevenueRecoveredTotal = recommendationLedger.filter((l) => l.status === 'verified').reduce((s, l) => s + l.verifiedRevenueRecovered, 0);
  const revenueValidationAccuracyPct = predictedRecoveryOnVerified > 0
    ? Math.min(130, Math.round((verifiedRevenueRecoveredTotal / predictedRecoveryOnVerified) * 100))
    : 0;
  const issueResolutionVerifiedCount = recommendationLedger.filter((l) => l.issueValidationStatus === 'verified_fixed').length;
  const issueResolutionValidationRatePct = verifiedCount > 0 ? Math.round((issueResolutionVerifiedCount / verifiedCount) * 100) : 0;

  const reasonCounts = new Map<string, number>();
  for (const l of recommendationLedger) {
    if (l.status === 'rejected' && l.rejectionReason) {
      reasonCounts.set(l.rejectionReason, (reasonCounts.get(l.rejectionReason) ?? 0) + 1);
    }
  }
  const rejectionReasons = Array.from(reasonCounts.entries()).map(([reason, count]) => ({
    reason,
    label: REJECTION_REASON_LABELS[reason] ?? reason,
    count,
    sharePct: rejectedCount > 0 ? Math.round((count / rejectedCount) * 100) : 0,
  }));

  const catGroup = new Map<string, typeof recommendationLedger>();
  for (const l of recommendationLedger) {
    const k = `${l.channel}::${l.category}`;
    const arr = catGroup.get(k) ?? [];
    arr.push(l);
    catGroup.set(k, arr);
  }
  const categoryPerformance = Array.from(catGroup.entries()).map(([key, items]) => {
    const sample = items[0];
    const pres = items.length;
    const acc = items.filter((i) => ['accepted', 'implemented', 'verified'].includes(i.status)).length;
    const rej = items.filter((i) => i.status === 'rejected').length;
    const imp = items.filter((i) => ['implemented', 'verified'].includes(i.status)).length;
    const ver = items.filter((i) => i.status === 'verified').length;
    const predRec = items.filter((i) => i.status === 'verified').reduce((s, i) => s + i.predictedRecoverableMargin, 0);
    const verRec = items.filter((i) => i.status === 'verified').reduce((s, i) => s + i.verifiedRevenueRecovered, 0);
    const dec = acc + rej;
    return {
      key,
      channel: sample.channel,
      category: sample.category,
      categoryLabel: CATEGORY_LABELS[sample.category] ?? sample.category,
      presented: pres,
      accepted: acc,
      rejected: rej,
      implemented: imp,
      verified: ver,
      acceptanceRatePct: dec > 0 ? Math.round((acc / dec) * 100) : 0,
      verificationRatePct: imp > 0 ? Math.round((ver / imp) * 100) : 0,
      predictedRecoveryTotal: predRec,
      verifiedRecoveryTotal: verRec,
      recoveryAccuracyPct: predRec > 0 ? Math.min(130, Math.round((verRec / predRec) * 100)) : 0,
      learnedPriorityMultiplier: rej > acc ? 0.8 : ver > 0 ? 1.15 : 1.0,
      adjustmentNote: rej > acc ? 'Priority down-weighted after merchant rejections' : ver > 0 ? 'Boosted by verified margin recovery' : 'Baseline model calibration',
    };
  });

  const avgResHours = activeLearningHistory.length > 0
    ? Number((activeLearningHistory.reduce((s, l) => s + l.timeToResolveHours, 0) / activeLearningHistory.length).toFixed(1))
    : 0;
  const totalIssuesCount = decisions.length + activeLearningHistory.length;
  const resolutionRatePct = totalIssuesCount > 0 ? Math.round((activeLearningHistory.length / totalIssuesCount) * 100) : 0;

  const avgDataReadiness = Math.round(dataCenters.reduce((s, d) => s + d.readinessScore, 0) / Math.max(1, dataCenters.length));
  const benchmarks = [
    {
      id: 'bm_acceptance',
      metric: 'Recommendation Acceptance Rate',
      merchantValue: decidedCount > 0 ? `${acceptanceRatePct}%` : 'Awaiting Feedback',
      industryBenchmark: '74%',
      topQuartileTarget: '86%',
      deltaLabel: decidedCount > 0 ? `${acceptanceRatePct - 74 >= 0 ? '+' : ''}${acceptanceRatePct - 74} pts` : 'No votes yet',
      status: decidedCount === 0 ? 'on_track' : acceptanceRatePct >= 74 ? 'ahead' : 'lagging',
      sourceNote: 'Live Supabase feedback funnel',
    },
    {
      id: 'bm_recovery',
      metric: 'Verified Margin Recovery Realization',
      merchantValue: verifiedCount > 0 ? `${revenueValidationAccuracyPct}%` : 'Awaiting Verification',
      industryBenchmark: '81%',
      topQuartileTarget: '92%',
      deltaLabel: verifiedCount > 0 ? `${revenueValidationAccuracyPct - 81 >= 0 ? '+' : ''}${revenueValidationAccuracyPct - 81} pts` : 'Pending verified outcomes',
      status: verifiedCount === 0 ? 'on_track' : revenueValidationAccuracyPct >= 81 ? 'ahead' : 'lagging',
      sourceNote: 'Predicted 14d recoverable vs verified recovery',
    },
    {
      id: 'bm_readiness',
      metric: 'Marketplace Data Readiness',
      merchantValue: `${avgDataReadiness}%`,
      industryBenchmark: '78%',
      topQuartileTarget: '95%',
      deltaLabel: `${avgDataReadiness - 78 >= 0 ? '+' : ''}${avgDataReadiness - 78} pts`,
      status: avgDataReadiness >= 78 ? 'ahead' : 'lagging',
      sourceNote: 'Across 6 connected marketplace data centers',
    },
  ];

  const topDecision = decisions[0];
  const topTask = topDecision ? tasks.find((t) => t.decisionId === topDecision.id) : undefined;
  const mostProblematic = [...marketplaceStats].sort((a, b) => b.revenueAtRisk - a.revenueAtRisk)[0];

  const teamGroups = new Map<string, { open: number; res: number; hours: number[]; rec: number }>();
  for (const t of tasks) {
    const g = teamGroups.get(t.assignedTo) ?? { open: 0, res: 0, hours: [], rec: 0 };
    if (t.status === 'Resolved') {
      g.res++;
      if (t.resolutionTimeHours) g.hours.push(t.resolutionTimeHours);
      g.rec += t.recoveredRevenueActual ?? 0;
    } else if (t.status !== 'Cancelled') {
      g.open++;
    }
    teamGroups.set(t.assignedTo, g);
  }
  const topTeamPerformance = Array.from(teamGroups.entries()).map(([team, g]) => ({
    team,
    openTasks: g.open,
    resolvedTasks: g.res,
    avgResolutionHours: g.hours.length > 0 ? Number((g.hours.reduce((a, b) => a + b, 0) / g.hours.length).toFixed(1)) : 0,
    recoveredRevenue: g.rec,
  }));

  const fastestTeam = [...topTeamPerformance].filter((t) => t.resolvedTasks > 0).sort((a, b) => a.avgResolutionHours - b.avgResolutionHours)[0];

  const riskCatMap = new Map<string, { count: number; margin: number }>();
  for (const d of decisions) {
    const cur = riskCatMap.get(d.category) ?? { count: 0, margin: 0 };
    riskCatMap.set(d.category, { count: cur.count + 1, margin: cur.margin + d.estimatedNetMarginRisk14d });
  }
  const topOperationalRisks = Array.from(riskCatMap.entries())
    .map(([cat, v]) => ({ label: CATEGORY_LABELS[cat] ?? cat, count: v.count, revenueAtRisk: v.margin }))
    .sort((a, b) => b.revenueAtRisk - a.revenueAtRisk)
    .slice(0, 5);

  const operationalPerformanceScore = Math.max(
    15,
    Math.min(100, Math.round(88 - criticalIssuesCount * 4 - overdueTasksCount * 3 + completedTasksCount * 4)),
  );

  let pagedDecisions = decisions;
  let pagedTasks = tasks;
  let paginationMeta:
    | { page: number; pageSize: number; totalDecisions: number; totalTasks: number }
    | undefined;

  if (pageOpts && (pageOpts.page !== undefined || pageOpts.pageSize !== undefined)) {
    const reqPage = Math.max(1, pageOpts.page ?? 1);
    const reqPageSize = Math.min(250, Math.max(1, pageOpts.pageSize ?? 100));
    const { data: pageRpc, error: pageRpcErr } = await adminClient.rpc('get_war_room_page', {
      p_workspace_id: workspaceId,
      p_page: reqPage,
      p_page_size: reqPageSize,
      p_channel: pageOpts.channel ?? null,
      p_severity: pageOpts.severity ?? null,
      p_category: pageOpts.category ?? null,
      p_search: pageOpts.search ?? null,
    });
    if (pageRpcErr) throw pageRpcErr;
    const pageData = (pageRpc ?? {}) as {
      page?: number;
      pageSize?: number;
      totalDecisions?: number;
      totalTasks?: number;
      decisions?: typeof decisions;
      tasks?: typeof tasks;
    };
    pagedDecisions = Array.isArray(pageData.decisions) ? pageData.decisions : decisions.slice(0, reqPageSize);
    pagedTasks = Array.isArray(pageData.tasks) ? pageData.tasks : tasks.slice(0, reqPageSize);
    paginationMeta = {
      page: Number(pageData.page ?? reqPage),
      pageSize: Number(pageData.pageSize ?? reqPageSize),
      totalDecisions: Number(pageData.totalDecisions ?? decisions.length),
      totalTasks: Number(pageData.totalTasks ?? tasks.length),
    };
  }

  return {
    generatedAt: nowIso,
    merchantName: workspace.name,
    currency: workspace.default_currency ?? 'ZAR',
    sourceLabel: `Supabase PostgreSQL (${records.length} live SKUs)`,
    todayDate,
    revenueAtRisk,
    netMarginRisk14d,
    revenueRecoverable,
    workingCapitalTrapped,
    storageFeeExposure,
    returnCostExposure,
    criticalIssuesCount,
    highIssuesCount,
    tasksDueTodayCount,
    overdueTasksCount,
    completedTasksCount,
    revenueRecoveredThisMonth,
    operationalPerformanceScore,
    mostImportantAction: topDecision
      ? {
          headline: `${topDecision.issue} — ${topDecision.productTitle} (${CHANNEL_NAMES[topDecision.channel]})`,
          detail: `${topDecision.whatMustBeDone} Assigned to ${topDecision.whoShouldDoIt}.`,
          expectedRecovery: topDecision.estimatedRecoverableMargin,
          channel: topDecision.channel,
          taskId: topTask?.taskId,
        }
      : null,
    decisions: pagedDecisions,
    rejectedDecisions,
    tasks: pagedTasks,
    learningHistory,
    recommendationLedger,
    recommendationAccuracy: {
      totalPresented,
      acceptedCount,
      rejectedCount,
      implementedCount,
      verifiedCount,
      pendingDecisionCount: Math.max(0, totalPresented - decidedCount),
      acceptanceRatePct,
      implementationRatePct,
      verificationRatePct,
      predictedRecoveryOnVerified,
      verifiedRevenueRecoveredTotal,
      revenueValidationAccuracyPct,
      issueResolutionVerifiedCount,
      issueResolutionValidationRatePct,
      rejectionReasons,
      categoryPerformance,
      benchmarks,
      continuousImprovementSummary:
        totalPresented === 0
          ? 'Upload marketplace exports in Data Centers to populate live Supabase decisions and feedback tracking.'
          : `${totalPresented} live recommendations tracked in Supabase (${acceptedCount} accepted, ${verifiedCount} verified).`,
    },
    marketplaceStats,
    dataCenters,
    ceoSummary: {
      revenueProtected: revenueRecoveredThisMonth,
      revenueRecoveredThisMonth,
      mostProblematicMarketplace: mostProblematic?.revenueAtRisk > 0 ? mostProblematic.name : 'No active channel risk',
      fastestResolvingTeam: fastestTeam ? `${fastestTeam.team} (${fastestTeam.avgResolutionHours}h avg)` : 'Awaiting first resolution',
      mostFrequentWeakness: topOperationalRisks[0]?.label ?? 'No active operational weaknesses',
    },
    monthlyImpact: {
      issuesDetected: totalIssuesCount,
      issuesResolved: activeLearningHistory.length,
      resolutionRatePct,
      avgResolutionTimeHours: avgResHours,
      revenueAtRisk: netMarginRisk14d,
      revenueRecovered: revenueRecoveredThisMonth,
      topOperationalRisks,
      topTeamPerformance,
    },
    records,
    pagination: paginationMeta,
  };
}

async function buildPagedWarRoomSnapshotFromDb(
  adminClient: SupabaseClient,
  workspaceId: string,
  pageOpts: WarRoomPageOptions,
  nowIso: string,
  todayDate: string,
) {
  const reqPage = Math.max(1, pageOpts.page ?? 1);
  const reqPageSize = Math.min(250, Math.max(1, pageOpts.pageSize ?? 250));

  const [
    wsRes,
    uploadsRes,
    pageRpcRes,
    rollupsRpcRes,
    historyRes,
    ledgerRes,
    rejectedRes,
    pcCountRes,
    prodCountRes,
    snapCountRes,
  ] = await Promise.all([
    adminClient.from('workspaces').select('id, name, default_currency').eq('id', workspaceId).single(),
    adminClient
      .from('marketplace_uploads')
      .select('slot_id, channel, processing_status, uploaded_at, records_imported, file_name')
      .eq('workspace_id', workspaceId)
      .order('uploaded_at', { ascending: false })
      .limit(200),
    adminClient.rpc('get_war_room_page', {
      p_workspace_id: workspaceId,
      p_page: reqPage,
      p_page_size: reqPageSize,
      p_channel: pageOpts.channel ?? null,
      p_severity: pageOpts.severity ?? null,
      p_category: pageOpts.category ?? null,
      p_search: pageOpts.search ?? null,
    }),
    adminClient.rpc('get_war_room_rollups', {
      p_workspace_id: workspaceId,
    }),
    adminClient
      .from('resolution_history')
      .select('*')
      .eq('workspace_id', workspaceId)
      .order('resolved_at', { ascending: false })
      .limit(250),
    adminClient
      .from('recommendations')
      .select(
        'decision_key, sku, channel, category, action_type, lifecycle_status, presented_at, updated_at, accepted_at, rejected_at, implemented_at, verified_at, estimated_net_margin_risk_14d, estimated_recoverable_margin_14d, verified_revenue_recovered, issues(title, product_title)',
      )
      .eq('workspace_id', workspaceId)
      .order('priority_score', { ascending: false })
      .limit(250),
    adminClient
      .from('recommendations')
      .select(
        'decision_key, sku, channel, category, action_type, recommended_action, expected_result, owner_role, due_date, estimated_revenue_at_risk_14d, estimated_net_margin_risk_14d, estimated_recoverable_margin_14d, working_capital_trapped, storage_fee_exposure, return_cost_exposure_14d, confidence_score, priority_score, unit_economics, safety_blocked_price_cut, suggested_target_price, suggested_reorder_units, presented_at, lifecycle_status, calibration_adjustment_pct, issues(title, product_title, root_cause, severity, detected_at, root_cause_metrics)',
      )
      .eq('workspace_id', workspaceId)
      .eq('lifecycle_status', 'rejected')
      .order('rejected_at', { ascending: false })
      .limit(100),
    adminClient.from('product_channels').select('id', { count: 'exact', head: true }).eq('workspace_id', workspaceId),
    adminClient.from('products').select('id', { count: 'exact', head: true }).eq('workspace_id', workspaceId),
    adminClient
      .from('inventory_snapshots')
      .select('id', { count: 'exact', head: true })
      .eq('workspace_id', workspaceId)
      .eq('is_current', true),
  ]);

  if (wsRes.error) throw wsRes.error;
  if (uploadsRes.error) throw uploadsRes.error;
  if (pageRpcRes.error) throw pageRpcRes.error;
  if (rollupsRpcRes.error) throw rollupsRpcRes.error;
  if (historyRes.error) throw historyRes.error;
  if (ledgerRes.error) throw ledgerRes.error;
  if (rejectedRes.error) throw rejectedRes.error;

  const pcCount = pcCountRes.count ?? 0;
  const prodCount = prodCountRes.count ?? 0;
  const snapCount = snapCountRes.count ?? 0;

  const [productChannelsData, productsData, snapshotsData] = await Promise.all([
    fetchAllPagedParallel<Record<string, unknown>>(
      pcCount,
      (from, to) =>
        adminClient
          .from('product_channels')
          .select(
            'id, product_id, channel, channel_sku, source_origin, channel_title, category, collection, selling_price, unit_cost, marketplace_fee_pct, fulfillment_cost, shipping_cost, vat_rate_pct, ad_cost_per_unit, min_margin_pct, msrp, buy_box_price, buy_box_owned, listing_status, image_count, title_length, has_brand_attribute, has_barcode_gtin, attribute_completion_pct, category_compliant, description_chars, review_rating, return_rate_pct, last_synced_at',
          )
          .eq('workspace_id', workspaceId)
          .order('id', { ascending: true })
          .range(from, to),
      1000,
      4,
    ),
    fetchAllPagedParallel<Record<string, unknown>>(
      prodCount,
      (from, to) =>
        adminClient
          .from('products')
          .select('id, title, category, collection')
          .eq('workspace_id', workspaceId)
          .order('id', { ascending: true })
          .range(from, to),
      1000,
      4,
    ),
    fetchAllPagedParallel<Record<string, unknown>>(
      snapCount,
      (from, to) =>
        adminClient
          .from('inventory_snapshots')
          .select(
            'product_channel_id, stock_on_hand, reserved_stock, inbound_stock, recommended_reorder_qty, lead_time_days, daily_velocity, velocity_change_14d_pct, units_sold_30d, po_fill_rate_pct, asn_compliance_ok, chargeback_risk_amount, dispatch_sla_breach_pct, sync_latency_minutes',
          )
          .eq('workspace_id', workspaceId)
          .eq('is_current', true)
          .order('id', { ascending: true })
          .range(from, to),
      1000,
      4,
    ),
  ]);

  const workspace = wsRes.data;
  const uploadsData = (uploadsRes.data ?? []) as Record<string, unknown>[];
  const latestSlotUpload = new Map<string, Record<string, unknown>>();
  for (const u of uploadsData) {
    if (u.processing_status === 'processed' && !latestSlotUpload.has(String(u.slot_id))) {
      latestSlotUpload.set(String(u.slot_id), u);
    }
  }

  const channelsOrder: MarketplaceChannel[] = [
    'shopify',
    'takealot',
    'amazon_sp',
    'makro',
    'leroy_merlin',
    'amazon_vendor',
  ];

  const dataCenters = channelsOrder.map((channel) => {
    const channelDefs = SLOT_DEFINITIONS.filter((s) => s.channel === channel);
    const missingRequiredFiles = channelDefs
      .filter((d) => d.required && !latestSlotUpload.has(d.slotId))
      .map((d) => d.title.replace(/^Upload\s+/i, ''));

    const slots = channelDefs.map((def) => {
      const persisted = latestSlotUpload.get(def.slotId);
      const uploaded = Boolean(persisted);
      const otherMissing = channelDefs
        .filter((other) => other.required && other.slotId !== def.slotId && !latestSlotUpload.has(other.slotId))
        .map((other) => other.title.replace(/^Upload\s+/i, ''));

      return {
        ...def,
        status: uploaded ? 'uploaded' : 'missing',
        lastUploadedAt: (persisted?.uploaded_at as string) ?? null,
        recordsImported: Number(persisted?.records_imported ?? 0),
        fileName: (persisted?.file_name as string) ?? undefined,
        sectionReadinessScore: uploaded ? 100 : 0,
        missingRequiredFiles: uploaded ? otherMissing : [def.title.replace(/^Upload\s+/i, ''), ...otherMissing],
      };
    });

    const totalWeight = channelDefs.reduce((s, d) => s + d.weightPct, 0) || 100;
    const earnedWeight = slots.reduce((s, slot) => s + (slot.status === 'uploaded' ? slot.weightPct : 0), 0);
    const readinessScore = Math.round((earnedWeight / totalWeight) * 100);

    const analyses = ANALYSIS_RULES.filter((r) => r.channel === channel).map((rule) => {
      const missingIds = rule.requiredSlotIds.filter((id) => !latestSlotUpload.has(id));
      const requiredFileLabels = rule.requiredSlotIds.map((id) =>
        (SLOT_DEFINITIONS.find((s) => s.slotId === id)?.title || id).replace(/^Upload\s+/i, ''),
      );
      const missingFileLabels = missingIds.map((id) =>
        (SLOT_DEFINITIONS.find((s) => s.slotId === id)?.title || id).replace(/^Upload\s+/i, ''),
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
        blockedReason: available ? undefined : `Blocked: Missing ${missingFileLabels.join(' & ')}`,
      };
    });

    return {
      channel,
      name: CHANNEL_NAMES[channel],
      readinessScore,
      uploadedCount: slots.filter((s) => s.status === 'uploaded').length,
      totalSlotsCount: slots.length,
      missingRequiredFiles,
      slots,
      analyses,
      availableAnalysesCount: analyses.filter((a) => a.status === 'available').length,
      blockedAnalysesCount: analyses.filter((a) => a.status === 'blocked').length,
    };
  });

  const prodById = new Map<string, Record<string, unknown>>();
  for (const p of productsData) prodById.set(String(p.id), p);

  const snapByPcId = new Map<string, Record<string, unknown>>();
  for (const s of snapshotsData) snapByPcId.set(String(s.product_channel_id), s);

  const records = productChannelsData.map((pc) => {
    const prod = prodById.get(String(pc.product_id));
    const snap = snapByPcId.get(String(pc.id));

    const hasPricingData = pc.selling_price !== null && Number(pc.selling_price) > 0;
    const hasInventoryData = snap?.stock_on_hand !== null && snap?.stock_on_hand !== undefined;
    const hasOrdersData = snap?.daily_velocity !== null && snap?.daily_velocity !== undefined;
    const hasCatalogData = Boolean(pc.channel_title || pc.listing_status);
    const hasListingQualityData = [
      pc.image_count,
      pc.title_length,
      pc.has_brand_attribute,
      pc.has_barcode_gtin,
      pc.attribute_completion_pct,
      pc.category_compliant,
      pc.description_chars,
    ].some((value) => value !== null && value !== undefined);
    const hasVendorComplianceData =
      snap?.po_fill_rate_pct !== null &&
      snap?.po_fill_rate_pct !== undefined &&
      snap?.asn_compliance_ok !== null &&
      snap?.asn_compliance_ok !== undefined &&
      snap?.chargeback_risk_amount !== null &&
      snap?.chargeback_risk_amount !== undefined;
    const hasDispatchComplianceData =
      snap?.dispatch_sla_breach_pct !== null && snap?.dispatch_sla_breach_pct !== undefined;
    const hasComplianceData = hasVendorComplianceData || hasDispatchComplianceData;

    return {
      sku: String(pc.channel_sku),
      title: String(pc.channel_title ?? prod?.title ?? pc.channel_sku),
      category: String(pc.category ?? prod?.category ?? ''),
      collection: String(pc.collection ?? prod?.collection ?? ''),
      channel: pc.channel as MarketplaceChannel,
      sourceOrigin: pc.source_origin,
      hasCatalogData,
      hasInventoryData,
      hasOrdersData,
      hasPricingData,
      hasComplianceData,
      hasListingQualityData,
      hasVendorComplianceData,
      hasDispatchComplianceData,
      stockOnHand: hasInventoryData ? Number(snap!.stock_on_hand) : 0,
      reservedStock: snap?.reserved_stock !== null && snap?.reserved_stock !== undefined ? Number(snap.reserved_stock) : 0,
      inboundStock: snap?.inbound_stock !== null && snap?.inbound_stock !== undefined ? Number(snap.inbound_stock) : 0,
      recommendedReorderQty:
        snap?.recommended_reorder_qty !== null && snap?.recommended_reorder_qty !== undefined
          ? Number(snap.recommended_reorder_qty)
          : 0,
      leadTimeDays: snap?.lead_time_days !== null && snap?.lead_time_days !== undefined ? Number(snap.lead_time_days) : 0,
      dailyVelocity: hasOrdersData ? Number(snap!.daily_velocity) : 0,
      velocityChange14dPct:
        snap?.velocity_change_14d_pct !== null && snap?.velocity_change_14d_pct !== undefined
          ? Number(snap.velocity_change_14d_pct)
          : 0,
      unitsSold30d: snap?.units_sold_30d !== null && snap?.units_sold_30d !== undefined ? Number(snap.units_sold_30d) : 0,
      sellingPrice: hasPricingData ? Number(pc.selling_price) : 0,
      unitCost: pc.unit_cost !== null && pc.unit_cost !== undefined ? Number(pc.unit_cost) : 0,
      marketplaceFeePct: Number(pc.marketplace_fee_pct ?? 0),
      fulfillmentCost: Number(pc.fulfillment_cost ?? 0),
      shippingCost: Number(pc.shipping_cost ?? 0),
      vatRatePct: Number(pc.vat_rate_pct ?? 15),
      adCostPerUnit: Number(pc.ad_cost_per_unit ?? 0),
      minMarginPct: Number(pc.min_margin_pct ?? 10),
      msrp: pc.msrp !== null && pc.msrp !== undefined ? Number(pc.msrp) : 0,
      buyBoxPrice: pc.buy_box_price !== null && pc.buy_box_price !== undefined ? Number(pc.buy_box_price) : null,
      buyBoxOwned: pc.buy_box_owned !== null && pc.buy_box_owned !== undefined ? Boolean(pc.buy_box_owned) : true,
      listingStatus: (pc.listing_status as string) ?? 'active',
      imageCount: pc.image_count !== null && pc.image_count !== undefined ? Number(pc.image_count) : 0,
      titleLength: pc.title_length !== null && pc.title_length !== undefined ? Number(pc.title_length) : 0,
      hasBrandAttribute: pc.has_brand_attribute !== null ? Boolean(pc.has_brand_attribute) : true,
      hasBarcodeGtin: pc.has_barcode_gtin !== null ? Boolean(pc.has_barcode_gtin) : true,
      attributeCompletionPct:
        pc.attribute_completion_pct !== null && pc.attribute_completion_pct !== undefined
          ? Number(pc.attribute_completion_pct)
          : 0,
      categoryCompliant: pc.category_compliant !== null ? Boolean(pc.category_compliant) : true,
      descriptionChars:
        pc.description_chars !== null && pc.description_chars !== undefined ? Number(pc.description_chars) : 0,
      reviewRating: pc.review_rating !== null && pc.review_rating !== undefined ? Number(pc.review_rating) : 0,
      returnRatePct: pc.return_rate_pct !== null && pc.return_rate_pct !== undefined ? Number(pc.return_rate_pct) : 0,
      poFillRatePct: snap?.po_fill_rate_pct !== null && snap?.po_fill_rate_pct !== undefined ? Number(snap.po_fill_rate_pct) : 0,
      asnComplianceOk: snap?.asn_compliance_ok !== null && snap?.asn_compliance_ok !== undefined ? Boolean(snap.asn_compliance_ok) : true,
      chargebackRiskAmount:
        snap?.chargeback_risk_amount !== null && snap?.chargeback_risk_amount !== undefined
          ? Number(snap.chargeback_risk_amount)
          : 0,
      dispatchSlaBreachPct:
        snap?.dispatch_sla_breach_pct !== null && snap?.dispatch_sla_breach_pct !== undefined
          ? Number(snap.dispatch_sla_breach_pct)
          : 0,
      syncLatencyMinutes:
        snap?.sync_latency_minutes !== null && snap?.sync_latency_minutes !== undefined
          ? Number(snap.sync_latency_minutes)
          : 0,
      lastSyncedAt: String(pc.last_synced_at),
    };
  });

  const pageData = (pageRpcRes.data ?? {}) as {
    page?: number;
    pageSize?: number;
    totalDecisions?: number;
    totalTasks?: number;
    decisions?: Array<Record<string, unknown>>;
    tasks?: Array<Record<string, unknown>>;
  };
  const pagedDecisions = Array.isArray(pageData.decisions) ? pageData.decisions : [];
  const pagedTasks = Array.isArray(pageData.tasks) ? pageData.tasks : [];

  const rollups = (rollupsRpcRes.data ?? {}) as Record<string, unknown>;
  const kpis = (rollups.kpis ?? {}) as Record<string, unknown>;
  const taskCounts = (rollups.taskCounts ?? {}) as Record<string, unknown>;
  const historyAgg = (rollups.historyAgg ?? {}) as Record<string, unknown>;
  const accuracyRaw = (rollups.accuracy ?? {}) as Record<string, unknown>;

  const revenueAtRisk = Number(kpis.revenueAtRisk ?? 0);
  const netMarginRisk14d = Number(kpis.netMarginRisk14d ?? 0);
  const revenueRecoverable = Number(kpis.revenueRecoverable ?? 0);
  const workingCapitalTrapped = Number(kpis.workingCapitalTrapped ?? 0);
  const storageFeeExposure = Number(kpis.storageFeeExposure ?? 0);
  const returnCostExposure = Number(kpis.returnCostExposure ?? 0);
  const criticalIssuesCount = Number(kpis.criticalIssuesCount ?? 0);
  const highIssuesCount = Number(kpis.highIssuesCount ?? 0);
  const openDecisionsCount = Number(kpis.openDecisionsCount ?? pageData.totalDecisions ?? pagedDecisions.length);

  const completedTasksCount = Number(taskCounts.completedTasksCount ?? 0);
  const tasksDueTodayCount = Number(taskCounts.tasksDueTodayCount ?? 0);
  const overdueTasksCount = Number(taskCounts.overdueTasksCount ?? 0);
  const revenueRecoveredThisMonth = Number(historyAgg.revenueRecoveredThisMonth ?? 0);
  const activeHistoryCount = Number(historyAgg.activeHistoryCount ?? 0);
  const avgResHours = Number(historyAgg.avgResHours ?? 0);

  const learningHistory = ((historyRes.data ?? []) as Record<string, unknown>[]).map((h) => ({
    id: String(h.id),
    taskId: String(h.task_id),
    issueType: String(h.issue_type),
    category: String(h.category),
    marketplace: h.channel as MarketplaceChannel,
    sku: String(h.sku),
    productTitle: String(h.product_title),
    rootCause: String(h.root_cause),
    actionTaken: String(h.action_taken),
    assignedTeam: String(h.assigned_team),
    timeToResolveHours: Number(h.time_to_resolve_hours),
    timeToResolveLabel: `${Number(h.time_to_resolve_hours)} hours`,
    revenueAtRisk: Number(h.revenue_at_risk),
    recoveredRevenue: Number(h.recovered_revenue),
    status: String(h.status ?? 'verified') as 'verified' | 'superseded',
    supersededAt: (h.superseded_at as string) ?? undefined,
    supersededReason: (h.superseded_reason as string) ?? undefined,
    notes: String(h.notes),
    evidenceFileName: (h.evidence_file_name as string) ?? undefined,
    resolvedAt: String(h.resolved_at),
  }));

  const recommendationLedger = ((ledgerRes.data ?? []) as Record<string, unknown>[]).map((rec) => {
    const issueJoin = Array.isArray(rec.issues) ? rec.issues[0] : (rec.issues as Record<string, unknown> | null);
    return {
      decisionId: String(rec.decision_key),
      sku: String(rec.sku),
      productTitle: String(issueJoin?.product_title ?? rec.sku),
      channel: rec.channel as MarketplaceChannel,
      category: String(rec.category),
      actionType: String(rec.action_type),
      issue: String(issueJoin?.title ?? rec.category),
      status: String(rec.lifecycle_status),
      presentedAt: String(rec.presented_at),
      lastUpdatedAt: String(rec.updated_at),
      acceptedAt: (rec.accepted_at as string) ?? undefined,
      rejectedAt: (rec.rejected_at as string) ?? undefined,
      implementedAt: (rec.implemented_at as string) ?? undefined,
      verifiedAt: (rec.verified_at as string) ?? undefined,
      predictedMarginRisk14d: Number(rec.estimated_net_margin_risk_14d),
      predictedRecoverableMargin: Number(rec.estimated_recoverable_margin_14d),
      verifiedRevenueRecovered: Number(rec.verified_revenue_recovered),
    };
  });

  const totalPresented = Number(accuracyRaw.totalPresented ?? 0);
  const acceptedCount = Number(accuracyRaw.acceptedCount ?? 0);
  const rejectedCount = Number(accuracyRaw.rejectedCount ?? 0);
  const implementedCount = Number(accuracyRaw.implementedCount ?? 0);
  const verifiedCount = Number(accuracyRaw.verifiedCount ?? 0);
  const decidedCount = acceptedCount + rejectedCount;
  const acceptanceRatePct = decidedCount > 0 ? Math.round((acceptedCount / decidedCount) * 100) : 0;
  const implementationRatePct = acceptedCount > 0 ? Math.round((implementedCount / acceptedCount) * 100) : 0;
  const verificationRatePct = implementedCount > 0 ? Math.round((verifiedCount / implementedCount) * 100) : 0;
  const predictedRecoveryOnVerified = Number(accuracyRaw.predictedRecoveryOnVerified ?? 0);
  const verifiedRevenueRecoveredTotal = Number(accuracyRaw.verifiedRevenueRecoveredTotal ?? 0);
  const revenueValidationAccuracyPct =
    predictedRecoveryOnVerified > 0
      ? Math.min(130, Math.round((verifiedRevenueRecoveredTotal / predictedRecoveryOnVerified) * 100))
      : 0;
  const issueResolutionVerifiedCount = Number(accuracyRaw.issueResolutionVerifiedCount ?? 0);
  const issueResolutionValidationRatePct =
    verifiedCount > 0 ? Math.round((issueResolutionVerifiedCount / verifiedCount) * 100) : 0;

  const rejectionReasons = (
    (accuracyRaw.rejectionReasons as Array<{ reason: string; count: number }>) ?? []
  ).map((r) => ({
    reason: r.reason,
    label: REJECTION_REASON_LABELS[r.reason] ?? r.reason,
    count: Number(r.count),
    sharePct: rejectedCount > 0 ? Math.round((Number(r.count) / rejectedCount) * 100) : 0,
  }));

  const categoryPerformance = (
    (accuracyRaw.categoryPerformance as Array<Record<string, unknown>>) ?? []
  ).map((c) => {
    const acc = Number(c.accepted ?? 0);
    const rej = Number(c.rejected ?? 0);
    const imp = Number(c.implemented ?? 0);
    const ver = Number(c.verified ?? 0);
    const predRec = Number(c.predictedRecoveryTotal ?? 0);
    const verRec = Number(c.verifiedRecoveryTotal ?? 0);
    const dec = acc + rej;
    return {
      key: String(c.key),
      channel: c.channel as MarketplaceChannel,
      category: String(c.category),
      categoryLabel: CATEGORY_LABELS[String(c.category)] ?? String(c.category),
      presented: Number(c.presented ?? 0),
      accepted: acc,
      rejected: rej,
      implemented: imp,
      verified: ver,
      acceptanceRatePct: dec > 0 ? Math.round((acc / dec) * 100) : 0,
      verificationRatePct: imp > 0 ? Math.round((ver / imp) * 100) : 0,
      predictedRecoveryTotal: predRec,
      verifiedRecoveryTotal: verRec,
      recoveryAccuracyPct: predRec > 0 ? Math.min(130, Math.round((verRec / predRec) * 100)) : 0,
      learnedPriorityMultiplier: rej > acc ? 0.8 : ver > 0 ? 1.15 : 1.0,
      adjustmentNote:
        rej > acc
          ? 'Priority down-weighted after merchant rejections'
          : ver > 0
            ? 'Boosted by verified margin recovery'
            : 'Baseline model calibration',
    };
  });

  const avgDataReadiness = Math.round(
    dataCenters.reduce((s, d) => s + d.readinessScore, 0) / Math.max(1, dataCenters.length),
  );
  const benchmarks = [
    {
      id: 'bm_acceptance',
      metric: 'Recommendation Acceptance Rate',
      merchantValue: decidedCount > 0 ? `${acceptanceRatePct}%` : 'Awaiting Feedback',
      industryBenchmark: '74%',
      topQuartileTarget: '86%',
      deltaLabel: decidedCount > 0 ? `${acceptanceRatePct - 74 >= 0 ? '+' : ''}${acceptanceRatePct - 74} pts` : 'No votes yet',
      status: decidedCount === 0 ? 'on_track' : acceptanceRatePct >= 74 ? 'ahead' : 'lagging',
      sourceNote: 'Live Supabase feedback funnel',
    },
    {
      id: 'bm_recovery',
      metric: 'Verified Margin Recovery Realization',
      merchantValue: verifiedCount > 0 ? `${revenueValidationAccuracyPct}%` : 'Awaiting Verification',
      industryBenchmark: '81%',
      topQuartileTarget: '92%',
      deltaLabel: verifiedCount > 0 ? `${revenueValidationAccuracyPct - 81 >= 0 ? '+' : ''}${revenueValidationAccuracyPct - 81} pts` : 'Pending verified outcomes',
      status: verifiedCount === 0 ? 'on_track' : revenueValidationAccuracyPct >= 81 ? 'ahead' : 'lagging',
      sourceNote: 'Predicted 14d recoverable vs verified recovery',
    },
    {
      id: 'bm_readiness',
      metric: 'Marketplace Data Readiness',
      merchantValue: `${avgDataReadiness}%`,
      industryBenchmark: '78%',
      topQuartileTarget: '95%',
      deltaLabel: `${avgDataReadiness - 78 >= 0 ? '+' : ''}${avgDataReadiness - 78} pts`,
      status: avgDataReadiness >= 78 ? 'ahead' : 'lagging',
      sourceNote: 'Across 6 connected marketplace data centers',
    },
  ];

  const marketplaceStats = ((rollups.marketplaceStats as Array<Record<string, unknown>>) ?? []).map((ms) => ({
    channel: ms.channel as MarketplaceChannel,
    name: CHANNEL_NAMES[ms.channel as MarketplaceChannel] ?? String(ms.channel),
    openIssues: Number(ms.openIssues ?? 0),
    criticalIssues: Number(ms.criticalIssues ?? 0),
    revenueAtRisk: Number(ms.revenueAtRisk ?? 0),
    recoverableRevenue: Number(ms.recoverableRevenue ?? 0),
    resolvedCount: Number(ms.resolvedCount ?? 0),
    recoveredRevenue: Number(ms.recoveredRevenue ?? 0),
    topFocus: String(ms.topFocus ?? 'Channel healthy — monitoring active'),
  }));

  const topTeamPerformance = ((rollups.topTeamPerformance as Array<Record<string, unknown>>) ?? []).map((tp) => ({
    team: String(tp.team),
    openTasks: Number(tp.openTasks ?? 0),
    resolvedTasks: Number(tp.resolvedTasks ?? 0),
    avgResolutionHours: Number(tp.avgResolutionHours ?? 0),
    recoveredRevenue: Number(tp.recoveredRevenue ?? 0),
  }));

  const topOperationalRisks = ((rollups.topOperationalRisks as Array<Record<string, unknown>>) ?? []).map((rc) => ({
    label: CATEGORY_LABELS[String(rc.category)] ?? String(rc.category),
    count: Number(rc.count ?? 0),
    revenueAtRisk: Number(rc.revenueAtRisk ?? 0),
  }));

  const topDecision = pagedDecisions[0] as Record<string, unknown> | undefined;
  const topTask = topDecision
    ? (pagedTasks.find((t) => String(t.decisionId) === String(topDecision.id)) as Record<string, unknown> | undefined)
    : undefined;
  const mostProblematic = [...marketplaceStats].sort((a, b) => b.revenueAtRisk - a.revenueAtRisk)[0];
  const fastestTeam = [...topTeamPerformance]
    .filter((t) => t.resolvedTasks > 0)
    .sort((a, b) => a.avgResolutionHours - b.avgResolutionHours)[0];

  const totalIssuesCount = openDecisionsCount + activeHistoryCount;
  const resolutionRatePct = totalIssuesCount > 0 ? Math.round((activeHistoryCount / totalIssuesCount) * 100) : 0;
  const operationalPerformanceScore = Math.max(
    15,
    Math.min(100, Math.round(88 - criticalIssuesCount * 4 - overdueTasksCount * 3 + completedTasksCount * 4)),
  );

  const rejectedDecisions = ((rejectedRes.data ?? []) as Record<string, unknown>[]).map((rec, index) => {
    const issueJoin = Array.isArray(rec.issues) ? rec.issues[0] : (rec.issues as Record<string, unknown> | null);
    const econ =
      rec.unit_economics && Object.keys(rec.unit_economics as Record<string, unknown>).length > 0
        ? rec.unit_economics
        : calculateUnitEconomics({
            selling_price: 0,
            unit_cost: 0,
            marketplace_fee_pct: 14.5,
            fulfillment_cost: 0,
            shipping_cost: 0,
            vat_rate_pct: 15,
            ad_cost_per_unit: 0,
            min_margin_pct: 10,
          });
    return {
      id: String(rec.decision_key),
      sku: String(rec.sku),
      productTitle: String(issueJoin?.product_title ?? rec.sku),
      channel: rec.channel as MarketplaceChannel,
      category: String(rec.category),
      severity: (issueJoin?.severity as 'critical' | 'high' | 'medium') ?? 'high',
      priorityRank: index + 1,
      priorityScore: Number(rec.priority_score),
      issue: String(issueJoin?.title ?? rec.category),
      whyItHappened: String(issueJoin?.root_cause ?? ''),
      whatMustBeDone: String(rec.recommended_action),
      whoShouldDoIt: String(rec.owner_role),
      whenItShouldBeDone: String(rec.due_date),
      expectedResult: String(rec.expected_result),
      estimatedRevenueAtRisk: Number(rec.estimated_revenue_at_risk_14d),
      estimatedNetMarginRisk14d: Number(rec.estimated_net_margin_risk_14d),
      estimatedRecoverableRevenue: Number(rec.estimated_recoverable_margin_14d),
      estimatedRecoverableMargin: Number(rec.estimated_recoverable_margin_14d),
      workingCapitalTrapped: Number(rec.working_capital_trapped),
      storageFeeExposure: Number(rec.storage_fee_exposure),
      returnCostExposure: Number(rec.return_cost_exposure_14d),
      confidenceScore: Number(rec.confidence_score),
      unitEconomics: econ,
      trustAudit: {
        dataUsed: '',
        ruleTriggered: '',
        calculation: '',
        confidence: `${rec.confidence_score}%`,
        ifDoNothing: '',
        ifAct: String(rec.expected_result),
      },
      safetyBlockedPriceCut: Boolean(rec.safety_blocked_price_cut),
      playbook: {
        title: `${CHANNEL_NAMES[rec.channel as MarketplaceChannel] || rec.channel} Execution Playbook`,
        steps: [{ stepNumber: 1, instruction: String(rec.recommended_action), completed: false }],
        expectedOutcome: String(rec.expected_result),
        estimatedTimeLabel: '25 mins',
      },
      rootCauseMetrics: Array.isArray(issueJoin?.root_cause_metrics) ? issueJoin.root_cause_metrics : [],
      actionType: String(rec.action_type),
      suggestedTargetPrice: rec.suggested_target_price !== null ? Number(rec.suggested_target_price) : undefined,
      suggestedReorderUnits: rec.suggested_reorder_units !== null ? Number(rec.suggested_reorder_units) : undefined,
      detectedAt: String(issueJoin?.detected_at ?? rec.presented_at),
      lifecycleStatus: String(rec.lifecycle_status),
      calibrationAdjustmentPct: Number(rec.calibration_adjustment_pct ?? 0),
    };
  });

  return {
    generatedAt: nowIso,
    merchantName: workspace.name,
    currency: workspace.default_currency ?? 'ZAR',
    sourceLabel: `Supabase PostgreSQL (${records.length} live SKUs)`,
    todayDate,
    revenueAtRisk,
    netMarginRisk14d,
    revenueRecoverable,
    workingCapitalTrapped,
    storageFeeExposure,
    returnCostExposure,
    criticalIssuesCount,
    highIssuesCount,
    tasksDueTodayCount,
    overdueTasksCount,
    completedTasksCount,
    revenueRecoveredThisMonth,
    operationalPerformanceScore,
    mostImportantAction: topDecision
      ? {
          headline: `${String(topDecision.issue)} — ${String(topDecision.productTitle)} (${CHANNEL_NAMES[topDecision.channel as MarketplaceChannel] ?? String(topDecision.channel)})`,
          detail: `${String(topDecision.whatMustBeDone)} Assigned to ${String(topDecision.whoShouldDoIt)}.`,
          expectedRecovery: Number(topDecision.estimatedRecoverableMargin ?? 0),
          channel: topDecision.channel as MarketplaceChannel,
          taskId: topTask ? String(topTask.taskId) : undefined,
        }
      : null,
    decisions: pagedDecisions,
    rejectedDecisions,
    tasks: pagedTasks,
    learningHistory,
    recommendationLedger,
    recommendationAccuracy: {
      totalPresented,
      acceptedCount,
      rejectedCount,
      implementedCount,
      verifiedCount,
      pendingDecisionCount: Math.max(0, totalPresented - decidedCount),
      acceptanceRatePct,
      implementationRatePct,
      verificationRatePct,
      predictedRecoveryOnVerified,
      verifiedRevenueRecoveredTotal,
      revenueValidationAccuracyPct,
      issueResolutionVerifiedCount,
      issueResolutionValidationRatePct,
      rejectionReasons,
      categoryPerformance,
      benchmarks,
      continuousImprovementSummary:
        totalPresented === 0
          ? 'Upload marketplace exports in Data Centers to populate live Supabase decisions and feedback tracking.'
          : `${totalPresented} live recommendations tracked in Supabase (${acceptedCount} accepted, ${verifiedCount} verified).`,
    },
    marketplaceStats,
    dataCenters,
    ceoSummary: {
      revenueProtected: revenueRecoveredThisMonth,
      revenueRecoveredThisMonth,
      mostProblematicMarketplace: mostProblematic?.revenueAtRisk > 0 ? mostProblematic.name : 'No active channel risk',
      fastestResolvingTeam: fastestTeam ? `${fastestTeam.team} (${fastestTeam.avgResolutionHours}h avg)` : 'Awaiting first resolution',
      mostFrequentWeakness: topOperationalRisks[0]?.label ?? 'No active operational weaknesses',
    },
    monthlyImpact: {
      issuesDetected: totalIssuesCount,
      issuesResolved: activeHistoryCount,
      resolutionRatePct,
      avgResolutionTimeHours: avgResHours,
      revenueAtRisk: netMarginRisk14d,
      revenueRecovered: revenueRecoveredThisMonth,
      topOperationalRisks,
      topTeamPerformance,
    },
    records,
    pagination: {
      page: Number(pageData.page ?? reqPage),
      pageSize: Number(pageData.pageSize ?? reqPageSize),
      totalDecisions: Number(pageData.totalDecisions ?? pagedDecisions.length),
      totalTasks: Number(pageData.totalTasks ?? pagedTasks.length),
    },
  };
}
