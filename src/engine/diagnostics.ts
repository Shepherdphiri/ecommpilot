import {
  applyCommercialSafetyLayer,
  calculateAvailableInventory,
  calculateUnitEconomics,
  suggestBestAlternativeChannel,
} from './commercialSafety.ts';
import { MARKETPLACE_COMMAND_CENTERS } from './connectors.ts';
import { evaluateDataCenters } from './dataCenters.ts';
import { getCurrencySymbol } from '../utils/format.ts';
import {
  CeoSummaryMetrics,
  ChannelId,
  CurrencyCode,
  ExecutionDecision,
  ExecutionTask,
  FeedSlotPersistence,
  IssueCategory,
  LearningRecord,
  MarketplaceFeedSlotId,
  MarketplaceStats,
  MonthlyImpactMetrics,
  OperationalPlaybook,
  RecommendationLifecycleRecord,
  SmartOwnerRole,
  TaskOverride,
  TaskStatus,
  TeamPerformanceStats,
  UnifiedSkuRecord,
  WarRoomSnapshot,
} from './types.ts';
import {
  buildRecommendationAccuracySummary,
  computeLearnedAdjustment,
  syncRecommendationLedger,
} from './validationAndBenchmarks.ts';

function getDateStr(offsetDays = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

/**
 * Trust Engine: Never inject demo recoveries into live merchant metrics.
 * Historical learning starts empty and grows strictly from verified task resolutions.
 */
export const INITIAL_LEARNING_HISTORY: LearningRecord[] = [];

export function assignSmartOwner(category: IssueCategory): SmartOwnerRole {
  switch (category) {
    case 'stockout':
    case 'dead_stock':
    case 'aged_storage':
    case 'inter_channel_transfer':
      return 'Inventory Manager';
    case 'listing_quality':
    case 'category_compliance':
    case 'returns':
    case 'review_health':
      return 'Content Manager';
    case 'pricing':
    case 'buy_box':
    case 'buyability':
    case 'sla_breach':
      return 'Marketplace Manager';
    case 'vendor_asn':
      return 'Vendor Operations Manager';
    default:
      return 'Operations Director';
  }
}

function buildPlaybook(
  category: IssueCategory,
  channel: ChannelId,
  r: UnifiedSkuRecord,
  extras: {
    reorderQty?: number;
    safeMinPrice?: number;
    transferQty?: number;
    transferFromName?: string;
    altChannelName?: string;
    currency?: CurrencyCode;
  } = {},
  completedSteps: number[] = [],
): OperationalPlaybook {
  const curSym = getCurrencySymbol(extras.currency ?? 'ZAR');
  const mkStep = (stepNumber: number, instruction: string) => ({
    stepNumber,
    instruction,
    completed: completedSteps.includes(stepNumber),
  });

  if (category === 'inter_channel_transfer') {
    return {
      title: 'Inter-Channel Stock Rebalancing Playbook',
      steps: [
        mkStep(1, `Reserve ${extras.transferQty ?? 0} excess units in ${extras.transferFromName || 'source warehouse'} (keeping 45d buffer)`),
        mkStep(2, `Generate internal transfer manifest to ${MARKETPLACE_COMMAND_CENTERS[channel].shortName}`),
        mkStep(3, 'Update available inventory quantities across both channels'),
        mkStep(4, 'Confirm inbound receipt and pause supplier emergency order if covered'),
      ],
      expectedOutcome: `Prevents stockout using existing inventory within 48 hours`,
      estimatedTimeLabel: '25 mins',
    };
  }

  if (category === 'pricing') {
    return {
      title: 'Commercial Margin Floor & Bundle Recovery Playbook',
      steps: [
        mkStep(1, `Audit cost breakdown: COGS ${curSym}${r.unitCost}, fee ${r.marketplaceFeePct}%, fulfillment ${curSym}${r.fulfillmentCost}, ${r.vatRatePct}% VAT`),
        mkStep(2, `Raise minimum selling price to safe floor ${curSym}${extras.safeMinPrice ?? r.sellingPrice} or create a 2-pack bundle`),
        mkStep(3, 'Pause paid ad spend on negative-margin SKU immediately'),
        mkStep(4, `Evaluate shifting stock to lower-fee ${extras.altChannelName || 'Shopify D2C'}`),
      ],
      expectedOutcome: `Restores net margin above ${r.minMarginPct}% and eliminates unit losses`,
      estimatedTimeLabel: '20 mins',
    };
  }

  if (channel === 'takealot' && category === 'buyability') {
    return {
      title: 'Takealot Non-Buyable Offer Recovery Playbook',
      steps: [
        mkStep(1, 'Review exact buyability hold reason in Takealot Seller Portal'),
        mkStep(2, `Verify stock (${r.stockOnHand} units available) & barcode/GTIN (${r.hasBarcodeGtin ? 'present' : 'missing'})`),
        mkStep(3, `Verify brand tag (${r.hasBrandAttribute ? 'present' : 'missing'}) & images (${r.imageCount} uploaded)`),
        mkStep(4, 'Upload corrected catalog fields and confirm Buyable offer status'),
      ],
      expectedOutcome: 'Offer restored to Buyable within 24 hours',
      estimatedTimeLabel: '25 mins',
    };
  }

  if (category === 'stockout') {
    return {
      title: 'Available-Cover Stockout Prevention Playbook',
      steps: [
        mkStep(1, `Verify physical (${r.stockOnHand}) + inbound (${r.inboundStock}) - reserved (${r.reservedStock})`),
        mkStep(2, `Issue supplier PO for ${extras.reorderQty ?? r.recommendedReorderQty} units (${r.leadTimeDays}d lead time)`),
        mkStep(3, 'Throttle paid ad spend if days cover falls below 5 days'),
        mkStep(4, 'Request split air/courier delivery for immediate velocity buffer'),
      ],
      expectedOutcome: 'Zero stockout gap across supplier lead time',
      estimatedTimeLabel: '35 mins',
    };
  }

  if (category === 'aged_storage' || category === 'dead_stock') {
    return {
      title: 'Aged Inventory & Working Capital Release Playbook',
      steps: [
        mkStep(1, 'Isolate inventory above 90-day / 150-day cover threshold'),
        mkStep(2, `Verify clearance floor stays above break-even price`),
        mkStep(3, 'Launch 2-unit multipack or slow-mover bundle campaign'),
        mkStep(4, 'Remove aged units from DC before next monthly storage penalty'),
      ],
      expectedOutcome: 'Releases trapped working capital and halts storage penalties',
      estimatedTimeLabel: '40 mins',
    };
  }

  if (category === 'returns' || category === 'review_health') {
    return {
      title: 'Returns & Customer Quality Recovery Playbook',
      steps: [
        mkStep(1, `Audit top return reasons (${r.returnRatePct}% return rate, ${r.reviewRating}★ rating)`),
        mkStep(2, 'Inspect warehouse batch QA and packaging protection'),
        mkStep(3, 'Update dimensions, compatibility specs, and usage photos in listing'),
        mkStep(4, 'Monitor 14-day post-edit return rate drop below 4%'),
      ],
      expectedOutcome: 'Reduces reverse-logistics losses and prevents listing suppression',
      estimatedTimeLabel: '35 mins',
    };
  }

  if (category === 'sla_breach') {
    return {
      title: 'Dispatch SLA & Account Health Rescue Playbook',
      steps: [
        mkStep(1, `Audit late dispatches (${r.dispatchSlaBreachPct}% breach rate vs 4% max limit)`),
        mkStep(2, 'Switch SKU handling buffer or pre-pack fast movers before cutoff'),
        mkStep(3, 'Reconcile courier collection scans with marketplace portal'),
        mkStep(4, 'Confirm SLA metric returns below 3% within 7 days'),
      ],
      expectedOutcome: 'Protects marketplace seller standing from suspension',
      estimatedTimeLabel: '30 mins',
    };
  }

  if (category === 'buy_box') {
    return {
      title: `${MARKETPLACE_COMMAND_CENTERS[channel].shortName} Margin-Safe Buy Box Playbook`,
      steps: [
        mkStep(1, `Verify Buy Box ${curSym}${r.buyBoxPrice ?? r.sellingPrice} stays above safe floor ${curSym}${extras.safeMinPrice ?? r.sellingPrice}`),
        mkStep(2, 'Update repricer floor to safe minimum price'),
        mkStep(3, 'If Buy Box is below floor, launch multipack/bundle or pause ads'),
        mkStep(4, 'Verify Buy Box share and net unit profit after 4 hours'),
      ],
      expectedOutcome: 'Reclaims Buy Box while enforcing net margin floor',
      estimatedTimeLabel: '20 mins',
    };
  }

  if (category === 'category_compliance') {
    return {
      title: 'Mirakl Category Compliance & Attribute Playbook',
      steps: [
        mkStep(1, 'Download category attribute validation log from Mirakl'),
        mkStep(2, `Raise attribute completion from ${r.attributeCompletionPct}% to 100%`),
        mkStep(3, 'Verify brand tag and compliant product imagery'),
        mkStep(4, 'Re-submit feed and verify live offer status'),
      ],
      expectedOutcome: '100% category compliance & active buyable listing',
      estimatedTimeLabel: '30 mins',
    };
  }

  if (category === 'vendor_asn') {
    return {
      title: 'Amazon Vendor ASN & Chargeback Dispute Playbook',
      steps: [
        mkStep(1, 'Pull EDI 856 ASN transmission log & carrier POD'),
        mkStep(2, 'Reconcile pallet carton counts against Vendor Central PO'),
        mkStep(3, 'File chargeback dispute with attached POD evidence'),
        mkStep(4, 'Fix ASN automation mapping to prevent repeat shortage claims'),
      ],
      expectedOutcome: 'Reverses vendor chargeback and lifts PO fill rate above 95%',
      estimatedTimeLabel: '45 mins',
    };
  }

  return {
    title: `${MARKETPLACE_COMMAND_CENTERS[channel].shortName} Listing & Content Recovery Playbook`,
    steps: [
      mkStep(1, 'Audit suppressed or draft listing fields'),
      mkStep(2, `Complete attributes (${r.attributeCompletionPct}%) and upload 5+ compliant images`),
      mkStep(3, 'Assign to active storefront collection / category'),
      mkStep(4, 'Re-publish listing and confirm active status'),
    ],
    expectedOutcome: 'Listing active with full conversion visibility within 24 hours',
    estimatedTimeLabel: '30 mins',
  };
}

function calibrateFromRealLearning(
  channel: ChannelId,
  category: IssueCategory,
  baseConfidence: number,
  baseRecoveryRatio: number,
  dataCompletenessNote: string,
  learningHistory: LearningRecord[],
): { confidence: number; recoveryRatio: number; confidenceReason: string; learningNote?: string } {
  const exactMatches = learningHistory.filter(
    (l) => l.status !== 'superseded' && l.marketplace === channel && l.category === category,
  );

  if (exactMatches.length === 0) {
    return {
      confidence: baseConfidence,
      recoveryRatio: baseRecoveryRatio,
      confidenceReason: `${baseConfidence}% — ${dataCompletenessNote}`,
    };
  }

  const avgRatio =
    exactMatches.reduce(
      (sum, m) => sum + (m.revenueAtRisk > 0 ? m.recoveredRevenue / m.revenueAtRisk : baseRecoveryRatio),
      0,
    ) / exactMatches.length;
  const avgHours =
    exactMatches.reduce((sum, m) => sum + m.timeToResolveHours, 0) / exactMatches.length;
  const timeStr = avgHours >= 24 ? `${(avgHours / 24).toFixed(1)} days` : `${Math.round(avgHours)} hours`;
  const calibratedConfidence = Math.min(97, Math.max(70, Math.round(baseConfidence * 0.6 + avgRatio * 100 * 0.4)));

  return {
    confidence: calibratedConfidence,
    recoveryRatio: Math.min(0.92, Math.max(0.55, Number(avgRatio.toFixed(2)))),
    confidenceReason: `${calibratedConfidence}% — Calibrated from ${exactMatches.length} verified ${MARKETPLACE_COMMAND_CENTERS[channel].shortName} resolution(s)`,
    learningNote: `Calibrated from ${exactMatches.length} verified resolution(s): avg ${timeStr} to resolve, ${Math.round(avgRatio * 100)}% recovery.`,
  };
}

function normalizeProductMatchKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\b(the|and|for|with|set|kit|pro|digital|stainless|black|white)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function detectExecutionDecisionsForRecord(
  r: UnifiedSkuRecord,
  learningHistory: LearningRecord[],
  nowIso: string,
  uploadedSlotIds: Set<MarketplaceFeedSlotId>,
  currency: CurrencyCode = 'ZAR',
): ExecutionDecision[] {
  const curSym = getCurrencySymbol(currency);
  const displayTitle = r.title || r.sku;
  const decisions: ExecutionDecision[] = [];
  const econ = calculateUnitEconomics(r);
  const { availableInventory, daysCover } = calculateAvailableInventory(r);

  const hasSlot = (id: MarketplaceFeedSlotId) => uploadedSlotIds.has(id);
  const ordersUploaded =
    (r.channel === 'shopify' && hasSlot('shopify_orders')) ||
    (r.channel === 'takealot' && hasSlot('takealot_sales')) ||
    (r.channel === 'amazon_sp' && hasSlot('amazon_orders')) ||
    (r.channel === 'makro' && hasSlot('makro_orders')) ||
    (r.channel === 'leroy_merlin' && hasSlot('leroy_orders')) ||
    (r.channel === 'amazon_vendor' && hasSlot('amazon_vendor_edi'));

  const inventoryUploaded =
    (r.channel === 'shopify' && hasSlot('shopify_inventory')) ||
    (r.channel === 'takealot' && hasSlot('takealot_inventory')) ||
    (r.channel === 'amazon_sp' && hasSlot('amazon_fba_inventory')) ||
    (r.channel === 'makro' && hasSlot('makro_inventory')) ||
    (r.channel === 'leroy_merlin' && hasSlot('leroy_inventory')) ||
    (r.channel === 'amazon_vendor' && hasSlot('amazon_vendor_edi'));

  const productUploaded =
    (r.channel === 'shopify' && hasSlot('shopify_products')) ||
    (r.channel === 'takealot' && hasSlot('takealot_offers')) ||
    (r.channel === 'amazon_sp' && hasSlot('amazon_listings')) ||
    (r.channel === 'makro' && hasSlot('makro_products')) ||
    (r.channel === 'leroy_merlin' && hasSlot('leroy_products')) ||
    (r.channel === 'amazon_vendor' && hasSlot('amazon_vendor_edi'));

  const pricingUploaded =
    r.channel === 'amazon_sp'
      ? hasSlot('amazon_pricing') && ordersUploaded
      : productUploaded && ordersUploaded;

  // Standardized 14-day baseline sales & margin helper
  const velocity14dUnits = r.dailyVelocity * 14;
  const positiveUnitMargin = Math.max(0, econ.netUnitProfit);
  const revRisk14d = Math.round(velocity14dUnits * r.sellingPrice);
  const marginRisk14d = Math.round(velocity14dUnits * positiveUnitMargin);

  // 1. COMMERCIAL SAFETY: LOSS-MAKING OR BELOW-MINIMUM-MARGIN ACTIVE SKU
  if (
    productUploaded &&
    r.hasPricingData !== false &&
    r.hasOrdersData !== false &&
    r.sellingPrice > 0 &&
    r.dailyVelocity > 0 &&
    econ.hasValidCost &&
    (econ.isLossMaking || econ.belowMinMargin)
  ) {
    const active14dLoss = econ.isLossMaking
      ? Math.round(Math.abs(econ.netUnitProfit) * velocity14dUnits)
      : Math.round((econ.safeMinimumPrice - r.sellingPrice) * velocity14dUnits * 0.75);
    const marginGap14d = Math.max(150, active14dLoss);
    const alt = suggestBestAlternativeChannel(r.channel, r);
    const cal = calibrateFromRealLearning(
      r.channel,
      'pricing',
      93,
      0.85,
      'Exact unit-cost, marketplace fee, fulfillment & VAT calculation',
      learningHistory,
    );
    const recMargin = Math.round(marginGap14d * cal.recoveryRatio);

    decisions.push({
      id: `DEC-${r.sku}-MARGIN-FLOOR`,
      sku: r.sku,
      productTitle: displayTitle,
      channel: r.channel,
      category: 'pricing',
      severity: econ.isLossMaking ? 'critical' : 'high',
      priorityRank: 0,
      priorityScore: recMargin,
      issue: econ.isLossMaking ? 'Negative Unit Profit (Loss-Making SKU)' : 'Margin Below Commercial Safety Floor',
      whyItHappened: `At ${curSym}${r.sellingPrice}, COGS (${curSym}${econ.costPrice}) + ${econ.marketplaceFeePct}% fee (${curSym}${econ.commission}) + fulfillment (${curSym}${econ.fulfillmentCost}) + VAT (${curSym}${econ.vatAmount}) yield ${curSym}${econ.netUnitProfit}/unit (${econ.netMarginPct}% vs ${r.minMarginPct}% floor).`,
      whatMustBeDone: `Raise price to Safe Minimum ${curSym}${econ.safeMinimumPrice} (Break-Even ${curSym}${econ.breakEvenPrice}), bundle into 2-pack, pause paid ads, or shift stock to ${alt.channelName}.`,
      whoShouldDoIt: assignSmartOwner('pricing'),
      whenItShouldBeDone: getDateStr(0),
      expectedResult: `Stops ${curSym}${marginGap14d.toLocaleString()} in 14-day margin erosion and restores ≥${r.minMarginPct}% net margin.`,
      estimatedRevenueAtRisk: revRisk14d,
      estimatedNetMarginRisk14d: marginGap14d,
      estimatedRecoverableRevenue: recMargin,
      estimatedRecoverableMargin: recMargin,
      workingCapitalTrapped: 0,
      storageFeeExposure: 0,
      returnCostExposure: 0,
      confidenceScore: cal.confidence,
      learningNote: cal.learningNote,
      unitEconomics: econ,
      trustAudit: {
        dataUsed: `Price ${curSym}${r.sellingPrice}, Cost ${curSym}${econ.costPrice}, Fee ${econ.marketplaceFeePct}%, Fulfillment ${curSym}${econ.fulfillmentCost}, Shipping ${curSym}${econ.shippingCost}, VAT ${econ.vatRatePct}%, Velocity ${r.dailyVelocity}/day`,
        ruleTriggered: econ.isLossMaking
          ? `Net Unit Profit (${curSym}${econ.netUnitProfit}) <= ${curSym}0`
          : `Net Margin (${econ.netMarginPct}%) < Minimum Margin Threshold (${r.minMarginPct}%)`,
        calculation: `Break-Even ${curSym}${econ.breakEvenPrice} | Safe Min ${curSym}${econ.safeMinimumPrice} | 14d margin impact = ${curSym}${marginGap14d.toLocaleString()}`,
        confidence: cal.confidenceReason,
        ifDoNothing: `Every order destroys ${curSym}${Math.abs(Math.min(0, econ.netUnitProfit)).toFixed(2)} or under-earns floor across ${Math.round(velocity14dUnits)} units/14d.`,
        ifAct: `Enforcing Safe Min ${curSym}${econ.safeMinimumPrice} or bundling recovers ${curSym}${recMargin.toLocaleString()} over 14 days.`,
      },
      playbook: buildPlaybook('pricing', r.channel, r, {
        safeMinPrice: econ.safeMinimumPrice,
        altChannelName: alt.channelName,
        currency,
      }),
      rootCauseMetrics: [
        { label: 'Net Unit Profit', value: `${curSym}${econ.netUnitProfit}`, tone: econ.isLossMaking ? 'critical' : 'warning' },
        { label: 'Break-Even Price', value: `${curSym}${econ.breakEvenPrice}`, tone: 'neutral' },
        { label: 'Safe Min Price', value: `${curSym}${econ.safeMinimumPrice}`, tone: 'warning' },
      ],
      actionType: 'fix_margin',
      safetyBlockedPriceCut: true,
      suggestedTargetPrice: econ.safeMinimumPrice,
      detectedAt: nowIso,
    });
  }

  // 2. TAKEALOT NON-BUYABLE OFFER
  if (
    r.channel === 'takealot' &&
    hasSlot('takealot_offers') &&
    r.hasCatalogData !== false &&
    (r.listingStatus === 'non_buyable' || r.listingStatus === 'suppressed')
  ) {
    const missing: string[] = [];
    if (!r.hasBarcodeGtin) missing.push('missing GTIN barcode');
    if (r.imageCount < 3) missing.push(`only ${r.imageCount} product images`);
    if (!r.hasBrandAttribute) missing.push('missing brand verification');
    if (missing.length === 0) missing.push(`offer status set to "${r.listingStatus}"`);

    const cal = calibrateFromRealLearning(
      'takealot',
      'buyability',
      ordersUploaded ? 91 : 74,
      0.82,
      ordersUploaded
        ? 'Verified from Takealot Offers Export + Sales Report'
        : 'Takealot Sales Report missing — velocity estimated from offer record',
      learningHistory,
    );
    const recMargin = Math.round(marginRisk14d * cal.recoveryRatio);

    decisions.push({
      id: `DEC-${r.sku}-TKL-BUYABILITY`,
      sku: r.sku,
      productTitle: displayTitle,
      channel: 'takealot',
      category: 'buyability',
      severity: 'critical',
      priorityRank: 0,
      priorityScore: recMargin,
      issue: 'Takealot Non-Buyable Offer',
      whyItHappened: `Offer is Non-Buyable due to ${missing.join(' & ')} while ${availableInventory} available units sit idle.`,
      whatMustBeDone: `Resolve buyability hold (${missing.join(', ')}) and re-submit offer in Takealot Seller Portal.`,
      whoShouldDoIt: assignSmartOwner('buyability'),
      whenItShouldBeDone: getDateStr(0),
      expectedResult: `Restores Buyable status within 24h; recovers ${curSym}${recMargin.toLocaleString()} in 14-day net margin.`,
      estimatedRevenueAtRisk: revRisk14d,
      estimatedNetMarginRisk14d: marginRisk14d,
      estimatedRecoverableRevenue: recMargin,
      estimatedRecoverableMargin: recMargin,
      workingCapitalTrapped: 0,
      storageFeeExposure: 0,
      returnCostExposure: 0,
      confidenceScore: cal.confidence,
      learningNote: cal.learningNote,
      unitEconomics: econ,
      trustAudit: {
        dataUsed: `Offer Status: ${r.listingStatus}, GTIN: ${r.hasBarcodeGtin}, Brand: ${r.hasBrandAttribute}, Images: ${r.imageCount}, Velocity: ${r.dailyVelocity}/day`,
        ruleTriggered: `Takealot Offer Status == "${r.listingStatus}"`,
        calculation: `${r.dailyVelocity}/day × 14d × ${curSym}${positiveUnitMargin.toFixed(2)} net unit profit = ${curSym}${marginRisk14d.toLocaleString()} 14-Day Net Margin Risk`,
        confidence: cal.confidenceReason,
        ifDoNothing: `Zero sales for next 14 days (${Math.round(velocity14dUnits)} lost orders, ${curSym}${revRisk14d.toLocaleString()} revenue lost).`,
        ifAct: `Fixing ${missing.join(' & ')} unlocks ${curSym}${recMargin.toLocaleString()} net margin over 14 days.`,
      },
      playbook: buildPlaybook('buyability', 'takealot', r, { currency }),
      rootCauseMetrics: [
        { label: 'Offer Status', value: 'Non-Buyable', tone: 'critical' },
        { label: 'Available Stock', value: `${availableInventory} units`, tone: 'warning' },
        { label: 'Net Margin/Unit', value: `${curSym}${econ.netUnitProfit}`, tone: 'neutral' },
      ],
      actionType: 'restore_buyability',
      detectedAt: nowIso,
    });
  }

  // 3. INVENTORY ACCURACY ENGINE: AVAILABLE INVENTORY & DAYS COVER < LEAD TIME (EVEN IF INBOUND > 0)
  if (
    inventoryUploaded &&
    ordersUploaded &&
    r.hasInventoryData !== false &&
    r.hasOrdersData !== false &&
    r.dailyVelocity > 0 &&
    daysCover < r.leadTimeDays
  ) {
    const uncoveredDays = Math.min(14, Math.max(1, Number((r.leadTimeDays - daysCover).toFixed(1))));
    const revRisk = Math.round(r.dailyVelocity * r.sellingPrice * uncoveredDays);
    const marginRisk = Math.round(r.dailyVelocity * positiveUnitMargin * uncoveredDays);
    const reorder = Math.max(
      25,
      Math.ceil(r.dailyVelocity * (r.leadTimeDays + 21) - availableInventory),
    );
    const cal = calibrateFromRealLearning(
      r.channel,
      'stockout',
      89,
      0.78,
      'Available Inventory (Stock + Inbound - Reserved) vs Daily Velocity & Lead Time',
      learningHistory,
    );
    const recMargin = Math.round(marginRisk * cal.recoveryRatio);

    decisions.push({
      id: `DEC-${r.sku}-STOCKOUT`,
      sku: r.sku,
      productTitle: displayTitle,
      channel: r.channel,
      category: 'stockout',
      severity: daysCover <= 7 || availableInventory === 0 ? 'critical' : 'high',
      priorityRank: 0,
      priorityScore: recMargin,
      issue: 'Stockout Risk',
      whyItHappened:
        r.inboundStock > 0
          ? `Available Inventory is ${availableInventory} units (${r.stockOnHand} on hand + ${r.inboundStock} inbound - ${r.reservedStock} reserved) = ${daysCover}d cover, still below ${r.leadTimeDays}d supplier lead time.`
          : `Available Inventory is ${availableInventory} units (${daysCover}d cover) against a ${r.leadTimeDays}d lead time${r.velocityChange14dPct > 10 ? ` (+${r.velocityChange14dPct}% 14d velocity surge)` : ''}.`,
      whatMustBeDone: `Issue supplier PO for ${reorder} units immediately, expedite split shipment, and pause ads if cover < 5 days.`,
      whoShouldDoIt: assignSmartOwner('stockout'),
      whenItShouldBeDone: daysCover <= 7 ? getDateStr(0) : getDateStr(1),
      expectedResult: `Covers ${uncoveredDays}d uncovered window and protects ${curSym}${recMargin.toLocaleString()} in net margin.`,
      estimatedRevenueAtRisk: revRisk,
      estimatedNetMarginRisk14d: marginRisk,
      estimatedRecoverableRevenue: recMargin,
      estimatedRecoverableMargin: recMargin,
      workingCapitalTrapped: 0,
      storageFeeExposure: 0,
      returnCostExposure: 0,
      confidenceScore: cal.confidence,
      learningNote: cal.learningNote,
      unitEconomics: econ,
      trustAudit: {
        dataUsed: `Stock ${r.stockOnHand} + Inbound ${r.inboundStock} - Reserved ${r.reservedStock} = ${availableInventory} avail | Velocity ${r.dailyVelocity}/day | Lead Time ${r.leadTimeDays}d`,
        ruleTriggered: `Days Cover (${daysCover}d) < Supplier Lead Time (${r.leadTimeDays}d)`,
        calculation: `${uncoveredDays} uncovered days (14d cap) × ${r.dailyVelocity}/day × ${curSym}${positiveUnitMargin.toFixed(2)} net profit = ${curSym}${marginRisk.toLocaleString()}`,
        confidence: cal.confidenceReason,
        ifDoNothing: `SKU stocks out for ~${uncoveredDays} days within replenishment cycle, losing ${curSym}${revRisk.toLocaleString()} revenue (${curSym}${marginRisk.toLocaleString()} net margin).`,
        ifAct: `Ordering ${reorder} units & throttling ads preserves ${curSym}${recMargin.toLocaleString()} net margin.`,
      },
      playbook: buildPlaybook('stockout', r.channel, r, { reorderQty: reorder, currency }),
      rootCauseMetrics: [
        { label: 'Available Inv.', value: `${availableInventory} (${r.inboundStock} inb.)`, tone: 'critical' },
        { label: 'Days Cover', value: `${daysCover}d vs ${r.leadTimeDays}d LT`, tone: 'critical' },
        { label: 'Reorder Qty', value: `${reorder} units`, tone: 'neutral' },
      ],
      actionType: 'replenish_stock',
      suggestedReorderUnits: reorder,
      detectedAt: nowIso,
    });
  }

  // 4. COMMERCIAL SAFETY ON BUY BOX LOSS
  if (
    pricingUploaded &&
    r.hasPricingData !== false &&
    r.hasOrdersData !== false &&
    r.sellingPrice > 0 &&
    !r.buyBoxOwned &&
    r.buyBoxPrice !== null &&
    r.buyBoxPrice > 0 &&
    r.listingStatus === 'active' &&
    r.dailyVelocity > 0
  ) {
    const buyBoxEcon = calculateUnitEconomics(r, r.buyBoxPrice);
    const alt = suggestBestAlternativeChannel(r.channel, r);
    const missingCost = !buyBoxEcon.hasValidCost;
    const unsafeToMatch = missingCost || buyBoxEcon.isLossMaking || buyBoxEcon.belowMinMargin;
    const cal = calibrateFromRealLearning(
      r.channel,
      'buy_box',
      88,
      unsafeToMatch ? 0.68 : 0.76,
      'Pricing Report vs Unit Cost, Fees, Fulfillment & VAT',
      learningHistory,
    );
    const recMargin = Math.round(marginRisk14d * cal.recoveryRatio);

    if (unsafeToMatch) {
      decisions.push({
        id: `DEC-${r.sku}-BUYBOX-PROTECT`,
        sku: r.sku,
        productTitle: displayTitle,
        channel: r.channel,
        category: 'buy_box',
        severity: 'high',
        priorityRank: 0,
        priorityScore: recMargin,
        issue: missingCost
          ? 'Buy Box Ownership Loss (Missing Cost Data)'
          : 'Buy Box Loss (Price Match Blocked by Safety Floor)',
        whyItHappened: missingCost
          ? `Buy Box price is ${curSym}${r.buyBoxPrice} vs your ${curSym}${r.sellingPrice}, but unit_cost (COGS) is missing/zero. Automated repricing is blocked until verified cost data is uploaded.`
          : `Competitor Buy Box at ${curSym}${r.buyBoxPrice} yields ${curSym}${buyBoxEcon.netUnitProfit}/unit (${buyBoxEcon.netMarginPct}% margin), below Break-Even ${curSym}${econ.breakEvenPrice} / Safe Min ${curSym}${econ.safeMinimumPrice}.`,
        whatMustBeDone: missingCost
          ? `Upload verified unit_cost (COGS) in your Inventory/Pricing export before repricing, or bundle/pause ads in the interim.`
          : `DO NOT match ${curSym}${r.buyBoxPrice}. Keep Safe Min ${curSym}${econ.safeMinimumPrice}, launch a 2-unit bundle, pause ads, or reallocate stock to ${alt.channelName} (${alt.feeSavingsPct}% lower fee).`,
        whoShouldDoIt: assignSmartOwner('buy_box'),
        whenItShouldBeDone: getDateStr(0),
        expectedResult: missingCost
          ? `Prevents blind below-cost repricing until unit_cost is supplied.`
          : `Prevents margin-destroying discount and recovers ${curSym}${recMargin.toLocaleString()} via bundles/channel mix.`,
        estimatedRevenueAtRisk: revRisk14d,
        estimatedNetMarginRisk14d: marginRisk14d,
        estimatedRecoverableRevenue: recMargin,
        estimatedRecoverableMargin: recMargin,
        workingCapitalTrapped: 0,
        storageFeeExposure: 0,
        returnCostExposure: 0,
        confidenceScore: cal.confidence,
        learningNote: cal.learningNote,
        unitEconomics: buyBoxEcon,
        safetyBlockedPriceCut: true,
        trustAudit: {
          dataUsed: missingCost
            ? `Current ${curSym}${r.sellingPrice}, Buy Box ${curSym}${r.buyBoxPrice}, Cost: Missing Cost Data, Fee ${r.marketplaceFeePct}%, Fulfillment ${curSym}${r.fulfillmentCost}`
            : `Current ${curSym}${r.sellingPrice}, Buy Box ${curSym}${r.buyBoxPrice}, Cost ${curSym}${r.unitCost}, Fee ${r.marketplaceFeePct}%, Fulfillment ${curSym}${r.fulfillmentCost}, VAT ${r.vatRatePct}%`,
          ruleTriggered: missingCost
            ? `Commercial Safety Gate blocked price cut: Missing Cost Data (unit_cost <= 0)`
            : `Commercial Safety Gate blocked price cut: Buy Box ${curSym}${r.buyBoxPrice} < Safe Minimum Price ${curSym}${econ.safeMinimumPrice}`,
          calculation: missingCost
            ? `Safe Min Price: Missing Cost Data — price reduction blocked until COGS is supplied.`
            : `Matching ${curSym}${r.buyBoxPrice} leaves ${curSym}${buyBoxEcon.netUnitProfit}/unit (${buyBoxEcon.netMarginPct}% < ${r.minMarginPct}% floor). Protected 14d margin = ${curSym}${recMargin.toLocaleString()}`,
          confidence: cal.confidenceReason,
          ifDoNothing: `Buy Box stays lost (${curSym}${marginRisk14d.toLocaleString()} 14d margin exposure), OR blind repricing destroys margin.`,
          ifAct: missingCost
            ? `Supplying unit_cost enables safe margin-floor repricing or bundling.`
            : `Bundling + Safe Min ${curSym}${econ.safeMinimumPrice} + ${alt.channelName} allocation recovers ${curSym}${recMargin.toLocaleString()} profitably.`,
        },
        playbook: buildPlaybook('pricing', r.channel, r, {
          safeMinPrice: missingCost ? r.sellingPrice : econ.safeMinimumPrice,
          altChannelName: alt.channelName,
          currency,
        }),
        rootCauseMetrics: [
          { label: 'Buy Box Price', value: `${curSym}${r.buyBoxPrice} (Blocked)`, tone: 'critical' },
          { label: 'Safe Min Price', value: missingCost ? 'Missing Cost Data' : `${curSym}${econ.safeMinimumPrice}`, tone: 'warning' },
          { label: 'Profit @ BB', value: missingCost ? 'Missing Cost Data' : `${curSym}${buyBoxEcon.netUnitProfit}/unit`, tone: 'critical' },
        ],
        actionType: 'bundle_or_pause_ads',
        suggestedTargetPrice: missingCost ? undefined : econ.safeMinimumPrice,
        detectedAt: nowIso,
      });
    } else {
      const marginAtBuyBox14d = Math.round(velocity14dUnits * buyBoxEcon.netUnitProfit * cal.recoveryRatio);
      decisions.push({
        id: `DEC-${r.sku}-BUYBOX`,
        sku: r.sku,
        productTitle: displayTitle,
        channel: r.channel,
        category: 'buy_box',
        severity: 'high',
        priorityRank: 0,
        priorityScore: marginAtBuyBox14d,
        issue: 'Buy Box Ownership Loss',
        whyItHappened: `Offer at ${curSym}${r.sellingPrice} trails Buy Box at ${curSym}${r.buyBoxPrice} (+${curSym}${Math.round(r.sellingPrice - r.buyBoxPrice)} gap); matching ${curSym}${r.buyBoxPrice} preserves ${curSym}${buyBoxEcon.netUnitProfit}/unit (${buyBoxEcon.netMarginPct}% margin).`,
        whatMustBeDone: `Reprice SKU to ${curSym}${r.buyBoxPrice} with repricer floor locked at Safe Min ${curSym}${econ.safeMinimumPrice}.`,
        whoShouldDoIt: assignSmartOwner('buy_box'),
        whenItShouldBeDone: getDateStr(0),
        expectedResult: `Reclaims Buy Box profitably (${buyBoxEcon.netMarginPct}% net margin) and recovers ${curSym}${marginAtBuyBox14d.toLocaleString()} over 14 days.`,
        estimatedRevenueAtRisk: revRisk14d,
        estimatedNetMarginRisk14d: marginRisk14d,
        estimatedRecoverableRevenue: marginAtBuyBox14d,
        estimatedRecoverableMargin: marginAtBuyBox14d,
        workingCapitalTrapped: 0,
        storageFeeExposure: 0,
        returnCostExposure: 0,
        confidenceScore: cal.confidence,
        learningNote: cal.learningNote,
        unitEconomics: buyBoxEcon,
        trustAudit: {
          dataUsed: `Offer ${curSym}${r.sellingPrice}, Buy Box ${curSym}${r.buyBoxPrice}, Safe Min ${curSym}${econ.safeMinimumPrice}, Profit @ BB ${curSym}${buyBoxEcon.netUnitProfit} (${buyBoxEcon.netMarginPct}%)`,
          ruleTriggered: `Buy Box Owned == false AND Buy Box (${curSym}${r.buyBoxPrice}) >= Safe Min Price (${curSym}${econ.safeMinimumPrice})`,
          calculation: `${r.dailyVelocity}/day × 14d × ${curSym}${buyBoxEcon.netUnitProfit} profit @ BB × ${Math.round(cal.recoveryRatio * 100)}% = ${curSym}${marginAtBuyBox14d.toLocaleString()}`,
          confidence: cal.confidenceReason,
          ifDoNothing: `Competitor keeps Buy Box share, risking ${curSym}${marginRisk14d.toLocaleString()} 14-day margin.`,
          ifAct: `Margin-verified reprice to ${curSym}${r.buyBoxPrice} recovers ${curSym}${marginAtBuyBox14d.toLocaleString()} over 14 days.`,
        },
        playbook: buildPlaybook('buy_box', r.channel, r, {
          safeMinPrice: econ.safeMinimumPrice,
          currency,
        }),
        rootCauseMetrics: [
          { label: 'Target Reprice', value: `${curSym}${r.buyBoxPrice}`, tone: 'warning' },
          { label: 'Safe Min Floor', value: `${curSym}${econ.safeMinimumPrice}`, tone: 'neutral' },
          { label: 'Net Margin @ BB', value: `${buyBoxEcon.netMarginPct}%`, tone: 'neutral' },
        ],
        actionType: 'reprice_buybox',
        suggestedTargetPrice: r.buyBoxPrice,
        detectedAt: nowIso,
      });
    }
  }

  // 5. SHOPIFY DRAFT / COLLECTION VISIBILITY
  if (
    r.channel === 'shopify' &&
    hasSlot('shopify_products') &&
    hasSlot('shopify_inventory') &&
    r.hasCatalogData !== false &&
    r.hasInventoryData !== false &&
    r.listingStatus === 'draft' &&
    availableInventory > 10
  ) {
    const cal = calibrateFromRealLearning(
      'shopify',
      'listing_quality',
      84,
      0.72,
      'Shopify Products Export + Inventory Export',
      learningHistory,
    );
    const recMargin = Math.round(Math.max(marginRisk14d, positiveUnitMargin * 14) * cal.recoveryRatio);
    const shpCapitalTrapped = econ.hasValidCost ? Math.round(availableInventory * r.unitCost) : 0;

    decisions.push({
      id: `DEC-${r.sku}-SHP-GROWTH`,
      sku: r.sku,
      productTitle: displayTitle,
      channel: 'shopify',
      category: 'listing_quality',
      severity: 'high',
      priorityRank: 0,
      priorityScore: recMargin,
      issue: 'Collection Visibility & Draft Stock Blocked',
      whyItHappened: `${availableInventory} available units sit in "${r.collection || 'Unassigned'}" draft status with ${r.imageCount} images (${r.attributeCompletionPct}% complete).`,
      whatMustBeDone: `Publish SKU to active storefront collection and upload ${Math.max(0, 5 - r.imageCount)} more product photos.`,
      whoShouldDoIt: assignSmartOwner('listing_quality'),
      whenItShouldBeDone: getDateStr(1),
      expectedResult: `Unlocks conversion on ${availableInventory} units and recovers ${curSym}${recMargin.toLocaleString()} net margin over 14 days.`,
      estimatedRevenueAtRisk: revRisk14d,
      estimatedNetMarginRisk14d: marginRisk14d,
      estimatedRecoverableRevenue: recMargin,
      estimatedRecoverableMargin: recMargin,
      workingCapitalTrapped: shpCapitalTrapped,
      storageFeeExposure: 0,
      returnCostExposure: 0,
      confidenceScore: cal.confidence,
      learningNote: cal.learningNote,
      unitEconomics: econ,
      trustAudit: {
        dataUsed: `Status: draft, Collection: ${r.collection || 'Unassigned'}, Available Stock: ${availableInventory}, Images: ${r.imageCount}`,
        ruleTriggered: `Shopify Status == "draft" AND Available Inventory (${availableInventory}) > 10`,
        calculation: `14d margin potential = ${curSym}${marginRisk14d.toLocaleString()} | Capital idle = ${econ.hasValidCost ? `${curSym}${shpCapitalTrapped.toLocaleString()}` : 'Missing Cost Data'}`,
        confidence: cal.confidenceReason,
        ifDoNothing: `${availableInventory} units remain invisible to storefront shoppers.`,
        ifAct: `Publishing unlocks ${curSym}${recMargin.toLocaleString()} in 14-day net margin.`,
      },
      playbook: buildPlaybook('listing_quality', 'shopify', r, { currency }),
      rootCauseMetrics: [
        { label: 'Status', value: 'Draft / Unlisted', tone: 'warning' },
        { label: 'Available Stock', value: `${availableInventory} units`, tone: 'neutral' },
        { label: 'Capital Trapped', value: econ.hasValidCost ? `${curSym}${shpCapitalTrapped.toLocaleString()}` : 'Missing Cost Data', tone: 'warning' },
      ],
      actionType: 'enrich_listing',
      detectedAt: nowIso,
    });
  }

  // 6. UNIVERSAL AGED INVENTORY & STORAGE EXPOSURE (> 150 DAYS COVER)
  if (
    inventoryUploaded &&
    ordersUploaded &&
    r.hasInventoryData !== false &&
    r.hasOrdersData !== false &&
    r.dailyVelocity > 0 &&
    availableInventory > 20 &&
    daysCover > 150
  ) {
    const target90dUnits = Math.ceil(r.dailyVelocity * 90);
    const excessUnits = Math.max(0, availableInventory - target90dUnits);
    const capitalTrapped = econ.hasValidCost ? Math.round(excessUnits * r.unitCost) : 0;
    const storageExposure = Math.round(excessUnits * 18); // aged DC storage exposure
    const cal = calibrateFromRealLearning(
      r.channel,
      'aged_storage',
      80,
      0.55,
      'Available Inventory vs 150-Day Storage Cover Threshold',
      learningHistory,
    );
    const recMargin = Math.round(Math.max(0, excessUnits * positiveUnitMargin * 0.25));
    const capitalLabel = econ.hasValidCost ? `${curSym}${capitalTrapped.toLocaleString()}` : 'Missing Cost Data';
    const daysCoverLabel = daysCover > 365 ? '>365 days' : `${daysCover} days`;

    decisions.push({
      id: `DEC-${r.sku}-AGED-STORAGE`,
      sku: r.sku,
      productTitle: displayTitle,
      channel: r.channel,
      category: 'aged_storage',
      severity: 'medium',
      priorityRank: 0,
      priorityScore: Math.max(recMargin, Math.round(storageExposure * 0.8)),
      issue: 'Aged Inventory & Storage Fee Exposure (>150d Cover)',
      whyItHappened: `${availableInventory} available units at ${r.dailyVelocity}/day equal ${daysCoverLabel} cover (>${150}d limit)${econ.hasValidCost ? `, trapping ${capitalLabel} in excess stock` : ' (unit cost missing)'}.`,
      whatMustBeDone: econ.hasValidCost
        ? `Create 2-unit bundle above Break-Even ${curSym}${econ.breakEvenPrice} to clear ${excessUnits} excess units and prevent ${curSym}${storageExposure.toLocaleString()}/mo storage fees.`
        : `Upload verified unit_cost (COGS) and plan bundle/removal to clear ${excessUnits} excess units and prevent ${curSym}${storageExposure.toLocaleString()}/mo storage fees.`,
      whoShouldDoIt: assignSmartOwner('aged_storage'),
      whenItShouldBeDone: getDateStr(2),
      expectedResult: `Halts ${curSym}${storageExposure.toLocaleString()}/mo storage fees${econ.hasValidCost ? ` and releases ${capitalLabel} trapped working capital` : ''}.`,
      estimatedRevenueAtRisk: 0,
      estimatedNetMarginRisk14d: 0,
      estimatedRecoverableRevenue: recMargin,
      estimatedRecoverableMargin: recMargin,
      workingCapitalTrapped: capitalTrapped,
      storageFeeExposure: storageExposure,
      returnCostExposure: 0,
      confidenceScore: cal.confidence,
      learningNote: cal.learningNote,
      unitEconomics: econ,
      trustAudit: {
        dataUsed: `Available ${availableInventory} units, Velocity ${r.dailyVelocity}/day (${daysCoverLabel} cover), Unit Cost ${econ.hasValidCost ? `${curSym}${r.unitCost}` : 'Missing Cost Data'}`,
        ruleTriggered: `Days Cover (${daysCoverLabel}) > 150 Days Storage Threshold`,
        calculation: `Excess above 90d (${excessUnits} units) × ${econ.hasValidCost ? `${curSym}${r.unitCost}` : 'Missing Cost Data'} = ${capitalLabel} Trapped Capital | Storage Penalty = ${curSym}${storageExposure.toLocaleString()}/mo`,
        confidence: cal.confidenceReason,
        ifDoNothing: `Ongoing ${curSym}${storageExposure.toLocaleString()}/mo aged storage fees${econ.hasValidCost ? ` and ${capitalLabel} locked cash` : ''}.`,
        ifAct: econ.hasValidCost
          ? `Margin-safe bundling releases ${capitalLabel} working capital.`
          : `Supplying unit_cost enables safe clearance sizing for ${excessUnits} aged units.`,
      },
      playbook: buildPlaybook('aged_storage', r.channel, r, { currency }),
      rootCauseMetrics: [
        { label: 'Days Cover', value: daysCoverLabel, tone: 'warning' },
        { label: 'Capital Trapped', value: capitalLabel, tone: 'warning' },
        { label: 'Storage Exposure', value: `${curSym}${storageExposure.toLocaleString()}/mo`, tone: 'critical' },
      ],
      actionType: 'liquidate_dead_stock',
      detectedAt: nowIso,
    });
  }

  // 7. SUPPRESSED LISTINGS (Amazon / Makro)
  if (
    (r.channel === 'amazon_sp' || r.channel === 'makro') &&
    productUploaded &&
    r.hasCatalogData !== false &&
    r.listingStatus === 'suppressed'
  ) {
    const reasons: string[] = [];
    if (r.attributeCompletionPct < 85) reasons.push(`attribute completeness at ${r.attributeCompletionPct}%`);
    if (r.imageCount < 4) reasons.push(`only ${r.imageCount} images`);
    if (r.returnRatePct > 6) reasons.push(`${r.returnRatePct}% return rate`);
    if (r.reviewRating > 0 && r.reviewRating < 3.8) reasons.push(`${r.reviewRating}★ rating`);
    if (reasons.length === 0) reasons.push('marketplace catalog suppression');

    const cal = calibrateFromRealLearning(
      r.channel,
      'listing_quality',
      85,
      0.76,
      `${MARKETPLACE_COMMAND_CENTERS[r.channel].shortName} Catalog Export`,
      learningHistory,
    );
    const recMargin = Math.round(marginRisk14d * cal.recoveryRatio);

    decisions.push({
      id: `DEC-${r.sku}-SUPPRESSED`,
      sku: r.sku,
      productTitle: displayTitle,
      channel: r.channel,
      category: 'listing_quality',
      severity: 'critical',
      priorityRank: 0,
      priorityScore: recMargin,
      issue: `${MARKETPLACE_COMMAND_CENTERS[r.channel].shortName} Suppressed Listing`,
      whyItHappened: `Listing suppressed due to ${reasons.join(', ')} with ${availableInventory} units stranded.`,
      whatMustBeDone: `Resolve ${reasons.join(' & ')}, upload compliant attributes/images, and appeal suppression.`,
      whoShouldDoIt: assignSmartOwner('listing_quality'),
      whenItShouldBeDone: getDateStr(0),
      expectedResult: `Reactivates listing within 24h; recovers ${curSym}${recMargin.toLocaleString()} 14-day net margin.`,
      estimatedRevenueAtRisk: revRisk14d,
      estimatedNetMarginRisk14d: marginRisk14d,
      estimatedRecoverableRevenue: recMargin,
      estimatedRecoverableMargin: recMargin,
      workingCapitalTrapped: 0,
      storageFeeExposure: 0,
      returnCostExposure: 0,
      confidenceScore: cal.confidence,
      learningNote: cal.learningNote,
      unitEconomics: econ,
      trustAudit: {
        dataUsed: `Status: suppressed, Attributes: ${r.attributeCompletionPct}%, Images: ${r.imageCount}, Return Rate: ${r.returnRatePct}%`,
        ruleTriggered: `Listing Status == "suppressed"`,
        calculation: `${r.dailyVelocity}/day × 14d × ${curSym}${positiveUnitMargin.toFixed(2)} net unit profit = ${curSym}${marginRisk14d.toLocaleString()}`,
        confidence: cal.confidenceReason,
        ifDoNothing: `Listing generates ${curSym}0 for 14 days (${curSym}${marginRisk14d.toLocaleString()} lost net margin).`,
        ifAct: `Completing fields & appealing recovers ${curSym}${recMargin.toLocaleString()} net margin.`,
      },
      playbook: buildPlaybook('listing_quality', r.channel, r, { currency }),
      rootCauseMetrics: [
        { label: 'Listing Status', value: 'Suppressed', tone: 'critical' },
        { label: 'Completeness', value: `${r.attributeCompletionPct}%`, tone: 'warning' },
        { label: 'Available Stock', value: `${availableInventory} units`, tone: 'neutral' },
      ],
      actionType: 'enrich_listing',
      detectedAt: nowIso,
    });
  }

  // 8. LEROY MERLIN CATEGORY COMPLIANCE & ATTRIBUTES (Dynamic Root Cause — No Hardcoding)
  if (
    r.channel === 'leroy_merlin' &&
    hasSlot('leroy_products') &&
    r.hasCatalogData !== false &&
    (!r.categoryCompliant || r.attributeCompletionPct < 80)
  ) {
    const failedParts: string[] = [];
    if (!r.categoryCompliant) failedParts.push('category compliance validation failed');
    if (r.attributeCompletionPct < 80) failedParts.push(`attribute completion at ${r.attributeCompletionPct}% (< 80% threshold)`);
    if (!r.hasBrandAttribute) failedParts.push('missing brand attribute');
    if (r.imageCount < 3) failedParts.push(`only ${r.imageCount} product images`);

    const cal = calibrateFromRealLearning(
      'leroy_merlin',
      'category_compliance',
      83,
      0.75,
      'Leroy Merlin Product Feed',
      learningHistory,
    );
    const recMargin = Math.round(marginRisk14d * cal.recoveryRatio);

    decisions.push({
      id: `DEC-${r.sku}-LRM-COMPLIANCE`,
      sku: r.sku,
      productTitle: displayTitle,
      channel: 'leroy_merlin',
      category: 'category_compliance',
      severity: 'critical',
      priorityRank: 0,
      priorityScore: recMargin,
      issue: 'Category Compliance & Attribute Deficit',
      whyItHappened: `Mirakl feed flagged: ${failedParts.join('; ')}.`,
      whatMustBeDone: `Raise attributes from ${r.attributeCompletionPct}% to 100%${!r.hasBrandAttribute ? ', add brand tag,' : ''} and re-submit Mirakl product feed.`,
      whoShouldDoIt: assignSmartOwner('category_compliance'),
      whenItShouldBeDone: getDateStr(0),
      expectedResult: `Passes category validation and unlocks ${curSym}${recMargin.toLocaleString()} in 14-day net margin.`,
      estimatedRevenueAtRisk: revRisk14d,
      estimatedNetMarginRisk14d: marginRisk14d,
      estimatedRecoverableRevenue: recMargin,
      estimatedRecoverableMargin: recMargin,
      workingCapitalTrapped: 0,
      storageFeeExposure: 0,
      returnCostExposure: 0,
      confidenceScore: cal.confidence,
      learningNote: cal.learningNote,
      unitEconomics: econ,
      trustAudit: {
        dataUsed: `Category Compliant: ${r.categoryCompliant}, Attributes: ${r.attributeCompletionPct}%, Brand: ${r.hasBrandAttribute}, Images: ${r.imageCount}`,
        ruleTriggered: `${!r.categoryCompliant ? 'categoryCompliant == false' : `attributeCompletionPct (${r.attributeCompletionPct}%) < 80%`}`,
        calculation: `${r.dailyVelocity}/day × 14d × ${curSym}${positiveUnitMargin.toFixed(2)} net unit profit = ${curSym}${marginRisk14d.toLocaleString()}`,
        confidence: cal.confidenceReason,
        ifDoNothing: `Listing remains rejected or de-indexed in Mirakl search.`,
        ifAct: `Completing attributes to 100% recovers ${curSym}${recMargin.toLocaleString()} net margin over 14 days.`,
      },
      playbook: buildPlaybook('category_compliance', 'leroy_merlin', r, { currency }),
      rootCauseMetrics: [
        { label: 'Compliance', value: r.categoryCompliant ? 'Passed' : 'Failed', tone: r.categoryCompliant ? 'neutral' : 'critical' },
        { label: 'Attributes', value: `${r.attributeCompletionPct}%`, tone: 'critical' },
        { label: 'Available Stock', value: `${availableInventory} units`, tone: 'neutral' },
      ],
      actionType: 'complete_attributes',
      detectedAt: nowIso,
    });
  }

  // 9. UNIVERSAL RETURNS ENGINE (Return Rate > 6% across ALL marketplaces)
  if (ordersUploaded && r.hasOrdersData !== false && r.dailyVelocity > 0 && r.returnRatePct > 6) {
    const expectedReturnedUnits14d = velocity14dUnits * (r.returnRatePct / 100);
    const reverseCostPerReturn = econ.fulfillmentCost * 1.35 + econ.shippingCost + positiveUnitMargin;
    const returnCostExp = Math.round(expectedReturnedUnits14d * reverseCostPerReturn);
    const cal = calibrateFromRealLearning(
      r.channel,
      'returns',
      85,
      0.65,
      'Orders / Sales Return Rate & Reverse-Logistics Cost Model',
      learningHistory,
    );
    const recReturnSaving = Math.round(returnCostExp * cal.recoveryRatio);

    decisions.push({
      id: `DEC-${r.sku}-RETURNS`,
      sku: r.sku,
      productTitle: displayTitle,
      channel: r.channel,
      category: 'returns',
      severity: r.returnRatePct > 9 ? 'critical' : 'high',
      priorityRank: 0,
      priorityScore: recReturnSaving,
      issue: 'High Return Rate & Quality Exposure (>6%)',
      whyItHappened: `Return rate hit ${r.returnRatePct}% (exceeding 6% threshold), generating ~${expectedReturnedUnits14d.toFixed(1)} returned units every 14 days.`,
      whatMustBeDone: `Audit customer return reasons, verify batch QA/packaging, and clarify listing dimensions/compatibility.`,
      whoShouldDoIt: assignSmartOwner('returns'),
      whenItShouldBeDone: getDateStr(1),
      expectedResult: `Cuts return rate below 4% and saves ${curSym}${recReturnSaving.toLocaleString()} in 14-day return & reverse-logistics costs.`,
      estimatedRevenueAtRisk: 0,
      estimatedNetMarginRisk14d: 0,
      estimatedRecoverableRevenue: recReturnSaving,
      estimatedRecoverableMargin: recReturnSaving,
      workingCapitalTrapped: 0,
      storageFeeExposure: 0,
      returnCostExposure: returnCostExp,
      confidenceScore: cal.confidence,
      learningNote: cal.learningNote,
      unitEconomics: econ,
      trustAudit: {
        dataUsed: `Return Rate ${r.returnRatePct}%, Velocity ${r.dailyVelocity}/day, Fulfillment ${curSym}${econ.fulfillmentCost}, Net Profit ${curSym}${econ.netUnitProfit}`,
        ruleTriggered: `Return Rate (${r.returnRatePct}%) > 6% Universal Threshold`,
        calculation: `${expectedReturnedUnits14d.toFixed(1)} returns/14d × ${curSym}${reverseCostPerReturn.toFixed(0)} reverse+margin loss = ${curSym}${returnCostExp.toLocaleString()} Return Cost Exposure`,
        confidence: cal.confidenceReason,
        ifDoNothing: `${curSym}${returnCostExp.toLocaleString()} lost every 14 days to reverse shipping & write-offs, risking marketplace suspension.`,
        ifAct: `Fixing listing expectation & QA saves ${curSym}${recReturnSaving.toLocaleString()} per 14-day cycle.`,
      },
      playbook: buildPlaybook('returns', r.channel, r, { currency }),
      rootCauseMetrics: [
        { label: 'Return Rate', value: `${r.returnRatePct}%`, tone: 'critical' },
        { label: '14d Return Cost', value: `${curSym}${returnCostExp.toLocaleString()}`, tone: 'critical' },
        { label: 'Review Rating', value: r.reviewRating > 0 ? `${r.reviewRating}★` : '—', tone: r.reviewRating > 0 && r.reviewRating < 3.8 ? 'critical' : 'neutral' },
      ],
      actionType: 'audit_returns',
      detectedAt: nowIso,
    });
  }

  // 10. UNIVERSAL REVIEW HEALTH ENGINE (Review Rating < 3.8 across ALL marketplaces)
  if (ordersUploaded && r.hasOrdersData !== false && r.reviewRating > 0 && r.dailyVelocity > 0 && r.reviewRating < 3.8) {
    const conversionRiskMargin14d = Math.round(marginRisk14d * 0.45);
    const cal = calibrateFromRealLearning(
      r.channel,
      'review_health',
      81,
      0.62,
      'Marketplace Review Rating & Conversion Impact Model',
      learningHistory,
    );
    const recMargin = Math.round(conversionRiskMargin14d * cal.recoveryRatio);

    decisions.push({
      id: `DEC-${r.sku}-REVIEWS`,
      sku: r.sku,
      productTitle: displayTitle,
      channel: r.channel,
      category: 'review_health',
      severity: 'high',
      priorityRank: 0,
      priorityScore: recMargin,
      issue: 'Review Rating Below 3.8★ Threshold',
      whyItHappened: `Product rating dropped to ${r.reviewRating}★ (< 3.8★ threshold), suppressing organic search rank and conversion.`,
      whatMustBeDone: `Resolve top negative review complaints in product description/Q&A and inspect supplier defect rate.`,
      whoShouldDoIt: assignSmartOwner('review_health'),
      whenItShouldBeDone: getDateStr(1),
      expectedResult: `Protects organic conversion and recovers ${curSym}${recMargin.toLocaleString()} in 14-day net margin.`,
      estimatedRevenueAtRisk: Math.round(revRisk14d * 0.45),
      estimatedNetMarginRisk14d: conversionRiskMargin14d,
      estimatedRecoverableRevenue: recMargin,
      estimatedRecoverableMargin: recMargin,
      workingCapitalTrapped: 0,
      storageFeeExposure: 0,
      returnCostExposure: 0,
      confidenceScore: cal.confidence,
      learningNote: cal.learningNote,
      unitEconomics: econ,
      trustAudit: {
        dataUsed: `Review Rating ${r.reviewRating}★, Velocity ${r.dailyVelocity}/day, Net Profit ${curSym}${econ.netUnitProfit}`,
        ruleTriggered: `Review Rating (${r.reviewRating}★) < 3.8★ Universal Threshold`,
        calculation: `45% conversion drag on ${curSym}${marginRisk14d.toLocaleString()} 14d net margin = ${curSym}${conversionRiskMargin14d.toLocaleString()}`,
        confidence: cal.confidenceReason,
        ifDoNothing: `Conversion declines further and risks marketplace NCX suppression.`,
        ifAct: `Listing & QA remediation recovers ${curSym}${recMargin.toLocaleString()} net margin over 14 days.`,
      },
      playbook: buildPlaybook('review_health', r.channel, r, { currency }),
      rootCauseMetrics: [
        { label: 'Review Rating', value: `${r.reviewRating}★ (<3.8)`, tone: 'critical' },
        { label: 'Return Rate', value: `${r.returnRatePct}%`, tone: r.returnRatePct > 6 ? 'critical' : 'neutral' },
        { label: '14d Margin Risk', value: `${curSym}${conversionRiskMargin14d.toLocaleString()}`, tone: 'warning' },
      ],
      actionType: 'audit_returns',
      detectedAt: nowIso,
    });
  }

  // 11. UNIVERSAL DISPATCH SLA BREACH ENGINE (> 4% across ALL marketplaces)
  if (ordersUploaded && r.hasOrdersData !== false && r.dispatchSlaBreachPct > 4) {
    const cal = calibrateFromRealLearning(
      r.channel,
      'sla_breach',
      87,
      0.8,
      'Order Dispatch SLA Breach % vs 4% Account Health Threshold',
      learningHistory,
    );
    const slaMarginExposure = Math.max(400, Math.round(marginRisk14d * 0.65));
    const recMargin = Math.round(slaMarginExposure * cal.recoveryRatio);

    decisions.push({
      id: `DEC-${r.sku}-SLA`,
      sku: r.sku,
      productTitle: displayTitle,
      channel: r.channel,
      category: 'sla_breach',
      severity: r.dispatchSlaBreachPct > 7 ? 'critical' : 'high',
      priorityRank: 0,
      priorityScore: recMargin,
      issue: 'Late Dispatch & SLA Breach Alert (>4%)',
      whyItHappened: `Late dispatch / SLA breach rate reached ${r.dispatchSlaBreachPct}% (exceeding 4% marketplace account-health limit).`,
      whatMustBeDone: `Adjust warehouse dispatch cutoff, extend handling buffer by 1 day if needed, and reconcile courier scan handoffs.`,
      whoShouldDoIt: assignSmartOwner('sla_breach'),
      whenItShouldBeDone: getDateStr(0),
      expectedResult: `Brings SLA breach below 3% and protects ${curSym}${recMargin.toLocaleString()} in 14-day channel margin from suspension.`,
      estimatedRevenueAtRisk: Math.round(revRisk14d * 0.65),
      estimatedNetMarginRisk14d: slaMarginExposure,
      estimatedRecoverableRevenue: recMargin,
      estimatedRecoverableMargin: recMargin,
      workingCapitalTrapped: 0,
      storageFeeExposure: 0,
      returnCostExposure: 0,
      confidenceScore: cal.confidence,
      learningNote: cal.learningNote,
      unitEconomics: econ,
      trustAudit: {
        dataUsed: `Dispatch SLA Breach ${r.dispatchSlaBreachPct}%, Channel ${MARKETPLACE_COMMAND_CENTERS[r.channel].shortName}`,
        ruleTriggered: `Dispatch SLA Breach (${r.dispatchSlaBreachPct}%) > 4% Universal Threshold`,
        calculation: `65% suspension risk exposure on 14d net margin = ${curSym}${slaMarginExposure.toLocaleString()}`,
        confidence: cal.confidenceReason,
        ifDoNothing: `Marketplace seller score degrades, risking Buy Box loss or account suspension.`,
        ifAct: `Restoring <3% late dispatch protects ${curSym}${recMargin.toLocaleString()} in 14-day net margin.`,
      },
      playbook: buildPlaybook('sla_breach', r.channel, r, { currency }),
      rootCauseMetrics: [
        { label: 'Late Dispatch', value: `${r.dispatchSlaBreachPct}% (>4%)`, tone: 'critical' },
        { label: 'Sync Latency', value: `${r.syncLatencyMinutes ?? 0}m`, tone: 'neutral' },
        { label: 'Margin Protected', value: `${curSym}${recMargin.toLocaleString()}`, tone: 'neutral' },
      ],
      actionType: 'resolve_sla',
      detectedAt: nowIso,
    });
  }

  // 12. AMAZON VENDOR ASN & CHARGEBACK RISK
  const vendorAsnOk = r.asnComplianceOk ?? true;
  const vendorChargebackRisk = Number(r.chargebackRiskAmount ?? 0);
  const vendorPoFillRate = Number(r.poFillRatePct ?? 100);
  if (r.channel === 'amazon_vendor' && hasSlot('amazon_vendor_edi') && (!vendorAsnOk || vendorChargebackRisk > 0)) {
    const revRisk = Math.round(vendorChargebackRisk + (100 - vendorPoFillRate) * 85);
    const cal = calibrateFromRealLearning(
      'amazon_vendor',
      'vendor_asn',
      87,
      0.85,
      'Vendor Central EDI 856 ASN & Chargeback Report',
      learningHistory,
    );
    const recMargin = Math.round(revRisk * cal.recoveryRatio);

    decisions.push({
      id: `DEC-${r.sku}-AVN-ASN`,
      sku: r.sku,
      productTitle: displayTitle,
      channel: 'amazon_vendor',
      category: 'vendor_asn',
      severity: 'high',
      priorityRank: 0,
      priorityScore: recMargin,
      issue: 'ASN Compliance & Chargeback Exposure',
      whyItHappened: `EDI 856 ASN failed validation and PO fill rate dropped to ${vendorPoFillRate}% with ${curSym}${vendorChargebackRisk.toLocaleString()} chargeback.`,
      whatMustBeDone: `Submit carrier POD dispute in Vendor Central and reconcile ASN pallet manifest.`,
      whoShouldDoIt: assignSmartOwner('vendor_asn'),
      whenItShouldBeDone: getDateStr(0),
      expectedResult: `Reverses ${curSym}${recMargin.toLocaleString()} in vendor deductions and restores fill rate above 95%.`,
      estimatedRevenueAtRisk: revRisk,
      estimatedNetMarginRisk14d: revRisk,
      estimatedRecoverableRevenue: recMargin,
      estimatedRecoverableMargin: recMargin,
      workingCapitalTrapped: 0,
      storageFeeExposure: 0,
      returnCostExposure: 0,
      confidenceScore: cal.confidence,
      learningNote: cal.learningNote,
      unitEconomics: econ,
      trustAudit: {
        dataUsed: `ASN Compliant: ${vendorAsnOk}, PO Fill Rate: ${vendorPoFillRate}%, Chargeback: ${curSym}${vendorChargebackRisk}`,
        ruleTriggered: `asnComplianceOk == false OR chargebackRiskAmount > 0`,
        calculation: `${curSym}${vendorChargebackRisk} chargeback + (${100 - vendorPoFillRate}% fill gap × ${curSym}85) = ${curSym}${revRisk.toLocaleString()} direct deduction risk`,
        confidence: cal.confidenceReason,
        ifDoNothing: `Amazon deducts ${curSym}${revRisk.toLocaleString()} directly from vendor remittance.`,
        ifAct: `Filing POD dispute recovers ~${curSym}${recMargin.toLocaleString()}.`,
      },
      playbook: buildPlaybook('vendor_asn', 'amazon_vendor', r, { currency }),
      rootCauseMetrics: [
        { label: 'ASN Status', value: 'Non-Compliant', tone: 'critical' },
        { label: 'PO Fill Rate', value: `${vendorPoFillRate}%`, tone: 'warning' },
        { label: 'Chargeback Risk', value: `${curSym}${vendorChargebackRisk.toLocaleString()}`, tone: 'critical' },
      ],
      actionType: 'resolve_asn_po',
      detectedAt: nowIso,
    });
  }

  return decisions;
}

/**
 * Phase 5: Inter-Channel Inventory Engine
 * Detects Channel A (Days Cover < 10) AND Channel B (Days Cover > 90) for the same product.
 */
function detectInterChannelTransfers(
  records: UnifiedSkuRecord[],
  learningHistory: LearningRecord[],
  nowIso: string,
  currency: CurrencyCode = 'ZAR',
): ExecutionDecision[] {
  const curSym = getCurrencySymbol(currency);
  const transfers: ExecutionDecision[] = [];
  const groups = new Map<string, UnifiedSkuRecord[]>();

  for (const r of records) {
    if (r.hasInventoryData === false || r.hasOrdersData === false) continue;
    const key = normalizeProductMatchKey(r.title);
    if (!key) continue;
    const list = groups.get(key) || [];
    list.push(r);
    groups.set(key, list);
  }

  for (const [, group] of groups.entries()) {
    if (group.length < 2) continue;

    const starved = group.filter((r) => {
      const { daysCover } = calculateAvailableInventory(r);
      return r.dailyVelocity > 0 && daysCover < 10;
    });

    const overstocked = group.filter((r) => {
      const { availableInventory, daysCover } = calculateAvailableInventory(r);
      return availableInventory > 20 && daysCover > 90;
    });

    if (starved.length === 0 || overstocked.length === 0) continue;

    for (const dest of starved) {
      const src = [...overstocked].sort((a, b) => b.stockOnHand - a.stockOnHand)[0];
      if (!src || src.channel === dest.channel) continue;

      const destInv = calculateAvailableInventory(dest);
      const srcInv = calculateAvailableInventory(src);
      const srcKeepBuffer = Math.ceil(src.dailyVelocity * Math.max(45, src.leadTimeDays + 14));
      const srcExcess = Math.max(0, srcInv.availableInventory - srcKeepBuffer);
      const destNeed = Math.max(
        0,
        Math.ceil(dest.dailyVelocity * (dest.leadTimeDays + 14) - destInv.availableInventory),
      );
      const transferQty = Math.min(srcExcess, destNeed);

      if (transferQty < 5) continue;

      const econ = calculateUnitEconomics(dest);
      const uncoveredDays = Math.min(14, Math.max(1, Number((10 - destInv.daysCover).toFixed(1))));
      const revRisk14d = Math.round(dest.dailyVelocity * dest.sellingPrice * uncoveredDays);
      const marginRisk14d = Math.round(dest.dailyVelocity * Math.max(0, econ.netUnitProfit) * uncoveredDays);
      const cal = calibrateFromRealLearning(
        dest.channel,
        'inter_channel_transfer',
        92,
        0.88,
        'Cross-Channel Inventory & Velocity Comparison',
        learningHistory,
      );
      const recMargin = Math.round(marginRisk14d * cal.recoveryRatio);
      const srcName = MARKETPLACE_COMMAND_CENTERS[src.channel].shortName;
      const destName = MARKETPLACE_COMMAND_CENTERS[dest.channel].shortName;

      transfers.push({
        id: `DEC-${dest.sku}-XFER-${src.channel.toUpperCase()}`,
        sku: dest.sku,
        productTitle: dest.title || dest.sku,
        channel: dest.channel,
        category: 'inter_channel_transfer',
        severity: 'critical',
        priorityRank: 0,
        priorityScore: recMargin + 250,
        issue: `Inter-Channel Stock Transfer (${srcName} → ${destName})`,
        whyItHappened: `${destName} has only ${destInv.daysCover}d cover (${destInv.availableInventory} units @ ${dest.dailyVelocity}/day), while ${srcName} holds ${srcInv.daysCover}d cover (${srcInv.availableInventory} units @ ${src.dailyVelocity}/day).`,
        whatMustBeDone: `Transfer ${transferQty} units from ${srcName} (${src.sku}) to ${destName} (${dest.sku}), leaving ≥45d buffer in ${srcName}.`,
        whoShouldDoIt: assignSmartOwner('inter_channel_transfer'),
        whenItShouldBeDone: getDateStr(0),
        expectedResult: `Resolves ${destName} stockout in 48h with zero new supplier cash and recovers ${curSym}${recMargin.toLocaleString()} net margin.`,
        estimatedRevenueAtRisk: revRisk14d,
        estimatedNetMarginRisk14d: marginRisk14d,
        estimatedRecoverableRevenue: recMargin,
        estimatedRecoverableMargin: recMargin,
        workingCapitalTrapped: 0,
        storageFeeExposure: 0,
        returnCostExposure: 0,
        confidenceScore: cal.confidence,
        learningNote: cal.learningNote,
        unitEconomics: econ,
        trustAudit: {
          dataUsed: `${destName}: ${destInv.availableInventory} avail (${destInv.daysCover}d cover) | ${srcName}: ${srcInv.availableInventory} avail (${srcInv.daysCover}d cover)`,
          ruleTriggered: `Channel A Days Cover (${destInv.daysCover}d < 10d) AND Channel B Days Cover (${srcInv.daysCover}d > 90d)`,
          calculation: `Transfer ${transferQty} units (min of ${srcExcess} excess, ${destNeed} need) | 14d net margin saved = ${curSym}${recMargin.toLocaleString()}`,
          confidence: cal.confidenceReason,
          ifDoNothing: `${destName} stocks out while ${srcName} sits on ${srcInv.daysCover}d of slow stock.`,
          ifAct: `Internal transfer of ${transferQty} units saves ${curSym}${recMargin.toLocaleString()} net margin without waiting ${dest.leadTimeDays}d for supplier PO.`,
        },
        playbook: buildPlaybook('inter_channel_transfer', dest.channel, dest, {
          transferQty,
          transferFromName: srcName,
          currency,
        }),
        rootCauseMetrics: [
          { label: `${destName} Cover`, value: `${destInv.daysCover}d (<10d)`, tone: 'critical' },
          { label: `${srcName} Cover`, value: `${srcInv.daysCover}d (>90d)`, tone: 'warning' },
          { label: 'Transfer Qty', value: `${transferQty} units`, tone: 'neutral' },
        ],
        actionType: 'transfer_stock',
        transferQty,
        transferFromChannel: src.channel,
        transferFromSku: src.sku,
        detectedAt: nowIso,
      });
    }
  }

  return transfers;
}

export interface EngineRunOptions {
  merchantName?: string;
  currency?: CurrencyCode;
  sourceLabel?: string;
  taskOverrides?: Record<string, TaskOverride>;
  learningHistory?: LearningRecord[];
  feedSlots?: Partial<Record<MarketplaceFeedSlotId, FeedSlotPersistence>>;
  recommendationLedger?: Record<string, RecommendationLifecycleRecord>;
}

export function buildWarRoomSnapshot(
  records: UnifiedSkuRecord[],
  options: EngineRunOptions = {},
): WarRoomSnapshot {
  const nowIso = new Date().toISOString();
  const todayDate = getDateStr(0);
  const merchantName = options.merchantName || 'Vanguard Omnichannel Retail';
  const currency = options.currency || 'ZAR';
  const sourceLabel = options.sourceLabel || 'Marketplace Data Centers (Uploaded)';
  const taskOverrides = options.taskOverrides || {};
  const learningHistory = options.learningHistory ?? INITIAL_LEARNING_HISTORY;

  const dataCenters = evaluateDataCenters(options.feedSlots, records);
  const uploadedSlotIds = new Set<MarketplaceFeedSlotId>();
  for (const dc of dataCenters) {
    for (const s of dc.slots) {
      if (s.status === 'uploaded') {
        uploadedSlotIds.add(s.slotId);
      }
    }
  }

  const rawDecisions: ExecutionDecision[] = [];
  for (const r of records) {
    rawDecisions.push(
      ...detectExecutionDecisionsForRecord(r, learningHistory, nowIso, uploadedSlotIds, currency),
    );
  }
  rawDecisions.push(...detectInterChannelTransfers(records, learningHistory, nowIso, currency));

  // Phase 1 Commercial Safety Gate (validates safety constraints & deduplicates SKU exposures)
  const safetyResult = applyCommercialSafetyLayer(rawDecisions, records);

  // Sync recommendation ledger so every presented decision is tracked
  const syncedLedgerMap = syncRecommendationLedger(
    options.recommendationLedger ?? {},
    safetyResult.validatedDecisions,
    nowIso,
  );
  const ledgerList = Object.values(syncedLedgerMap);

  // Pre-compute learned calibration adjustments once per (channel, category) pair for O(N) performance on 1,000-10,000+ SKUs
  const learnedAdjCache = new Map<string, ReturnType<typeof computeLearnedAdjustment>>();
  const getLearnedAdj = (channel: ChannelId, category: IssueCategory) => {
    const key = `${channel}::${category}`;
    let cached = learnedAdjCache.get(key);
    if (!cached) {
      cached = computeLearnedAdjustment(channel, category, ledgerList, learningHistory);
      learnedAdjCache.set(key, cached);
    }
    return cached;
  };

  const activeDecisions: ExecutionDecision[] = [];
  const rejectedDecisions: ExecutionDecision[] = [];
  const tasks: ExecutionTask[] = [];

  for (const dec of safetyResult.validatedDecisions) {
    const taskId = `TSK-${dec.id.replace(/^DEC-/, '')}`;
    const override = taskOverrides[taskId];
    const status: TaskStatus = override?.status ?? 'Open';
    const assignedTo = override?.assignedTo ?? dec.whoShouldDoIt;
    const dueDate = override?.dueDate ?? dec.whenItShouldBeDone;
    const completedSteps = override?.completedStepNumbers ?? [];

    const lifecycleEntry = syncedLedgerMap[dec.id];
    const lifecycleStatus = lifecycleEntry?.status ?? 'presented';

    // Continuous Recommendation Improvement based on merchant validation & realized revenue
    const learnedAdj = getLearnedAdj(dec.channel, dec.category);
    const calibratedConfidence = Math.min(
      98,
      Math.max(55, dec.confidenceScore + learnedAdj.confidenceDelta),
    );
    const learnedPriorityScore = Math.max(
      1,
      Math.round(dec.estimatedRecoverableMargin * learnedAdj.multiplier),
    );

    const hydratedPlaybook = {
      ...dec.playbook,
      steps: dec.playbook.steps.map((s) => ({
        ...s,
        completed: completedSteps.includes(s.stepNumber),
      })),
    };

    const task: ExecutionTask = {
      taskId,
      decisionId: dec.id,
      sku: dec.sku,
      productTitle: dec.productTitle,
      issue: dec.issue,
      whyItHappened: dec.whyItHappened,
      platform: dec.channel,
      category: dec.category,
      actionType: dec.actionType,
      priority: dec.severity,
      revenueImpact: dec.estimatedRevenueAtRisk,
      netMarginRisk14d: dec.estimatedNetMarginRisk14d,
      recoverableRevenue: dec.estimatedRecoverableMargin,
      confidenceScore: calibratedConfidence,
      assignedTo,
      dueDate,
      status,
      whatMustBeDone: dec.whatMustBeDone,
      expectedResult: dec.expectedResult,
      playbook: hydratedPlaybook,
      notes: override?.notes ?? '',
      evidenceFileName: override?.evidenceFileName,
      evidenceSummary: override?.evidenceSummary,
      createdAt: dec.detectedAt,
      resolvedAt: override?.resolvedAt,
      recoveredRevenueActual: override?.recoveredRevenueActual,
    };

    tasks.push(task);

    const enrichedDecision: ExecutionDecision = {
      ...dec,
      confidenceScore: calibratedConfidence,
      priorityScore: learnedPriorityScore,
      whoShouldDoIt: assignedTo,
      whenItShouldBeDone: dueDate,
      playbook: hydratedPlaybook,
      lifecycleStatus,
      calibrationAdjustmentPct: learnedAdj.adjustmentPct,
      learningNote:
        learnedAdj.adjustmentPct !== 0
          ? learnedAdj.adjustmentNote
          : dec.learningNote,
      trustAudit: {
        ...dec.trustAudit,
        confidence:
          learnedAdj.adjustmentPct !== 0
            ? `${calibratedConfidence}% — ${learnedAdj.adjustmentNote}`
            : dec.trustAudit.confidence,
      },
    };

    if (lifecycleStatus === 'rejected') {
      rejectedDecisions.push(enrichedDecision);
    } else if (
      lifecycleStatus !== 'implemented' &&
      lifecycleStatus !== 'verified' &&
      status !== 'Resolved' &&
      status !== 'Cancelled'
    ) {
      activeDecisions.push(enrichedDecision);
    }
  }

  // Trust & Continuous Improvement Ranking: strictly by learned Recoverable Margin priorityScore (no hardcoded overrides)
  activeDecisions.sort((a, b) => {
    if (b.priorityScore !== a.priorityScore) {
      return b.priorityScore - a.priorityScore;
    }
    const sevWeight = { critical: 3, high: 2, medium: 1 };
    return sevWeight[b.severity] - sevWeight[a.severity];
  });
  activeDecisions.forEach((d, idx) => {
    d.priorityRank = idx + 1;
  });

  tasks.sort((a, b) => {
    const aDone = a.status === 'Resolved' || a.status === 'Cancelled' ? 1 : 0;
    const bDone = b.status === 'Resolved' || b.status === 'Cancelled' ? 1 : 0;
    if (aDone !== bDone) return aDone - bDone;
    return b.recoverableRevenue - a.recoverableRevenue;
  });

  // Deduplicate active KPIs across active (unresolved) decisions only
  const activeSafety = applyCommercialSafetyLayer(activeDecisions, records);
  const revenueAtRisk = activeSafety.deduplicated14dRevenueAtRisk;
  const netMarginRisk14d = activeSafety.deduplicated14dNetMarginRisk;
  const revenueRecoverable = activeSafety.deduplicated14dRecoverableMargin;
  const workingCapitalTrapped = activeSafety.totalWorkingCapitalTrapped;
  const storageFeeExposure = activeSafety.totalStorageFeeExposure;
  const returnCostExposure = activeSafety.totalReturnCostExposure;

  const criticalIssuesCount = activeDecisions.filter((d) => d.severity === 'critical').length;
  const highIssuesCount = activeDecisions.filter((d) => d.severity === 'high').length;

  const activeTasks = tasks.filter((t) => t.status !== 'Resolved' && t.status !== 'Cancelled');
  const tasksDueTodayCount = activeTasks.filter((t) => t.dueDate <= todayDate).length;
  const overdueTasksCount = activeTasks.filter((t) => t.dueDate < todayDate).length;

  // Trust Engine: Only count genuine active (non-superseded) verified resolutions scoped to the current calendar month
  const activeLearningHistory = learningHistory.filter((l) => l.status !== 'superseded');
  const currentMonthPrefix = nowIso.slice(0, 7);
  const monthlyLearningHistory = activeLearningHistory.filter(
    (l) => !l.resolvedAt || l.resolvedAt.slice(0, 7) === currentMonthPrefix,
  );
  const completedTasksCount = activeLearningHistory.length;
  const revenueRecoveredThisMonth = monthlyLearningHistory.reduce(
    (s, l) => s + l.recoveredRevenue,
    0,
  );

  // Trust Engine: #1 Most Important Action is ALWAYS #1 ranked active decision (no hardcoded overrides)
  const topDecision = activeDecisions[0];
  const mostImportantAction: WarRoomSnapshot['mostImportantAction'] = topDecision
    ? {
        headline: `${topDecision.issue}: ${topDecision.productTitle}`,
        detail: `${topDecision.whatMustBeDone} (${topDecision.trustAudit.ruleTriggered})`,
        expectedRecovery: topDecision.estimatedRecoverableMargin,
        channel: topDecision.channel,
        taskId: `TSK-${topDecision.id.replace(/^DEC-/, '')}`,
      }
    : null;

  // Pre-group channel records and decisions once (O(N)) for Per-Marketplace Stats
  const recordsByChannel = new Map<ChannelId, UnifiedSkuRecord[]>();
  for (const rec of records) {
    const arr = recordsByChannel.get(rec.channel);
    if (arr) arr.push(rec);
    else recordsByChannel.set(rec.channel, [rec]);
  }
  const activeDecsByChannel = new Map<ChannelId, ExecutionDecision[]>();
  for (const dec of activeDecisions) {
    const arr = activeDecsByChannel.get(dec.channel);
    if (arr) arr.push(dec);
    else activeDecsByChannel.set(dec.channel, [dec]);
  }
  const resolvedByChannel = new Map<ChannelId, LearningRecord[]>();
  for (const rec of activeLearningHistory) {
    const arr = resolvedByChannel.get(rec.marketplace);
    if (arr) arr.push(rec);
    else resolvedByChannel.set(rec.marketplace, [rec]);
  }

  // Per-Marketplace Stats (deduplicated per SKU within each channel)
  const marketplaceStats: MarketplaceStats[] = (
    Object.keys(MARKETPLACE_COMMAND_CENTERS) as ChannelId[]
  ).map((ch) => {
    const chDecisions = activeDecsByChannel.get(ch) ?? [];
    const chRecords = recordsByChannel.get(ch) ?? [];
    const chSafety = applyCommercialSafetyLayer(chDecisions, chRecords);
    const chResolved = resolvedByChannel.get(ch) ?? [];
    return {
      channel: ch,
      name: MARKETPLACE_COMMAND_CENTERS[ch].name,
      openIssues: chDecisions.length,
      criticalIssues: chDecisions.filter((d) => d.severity === 'critical').length,
      revenueAtRisk: chSafety.deduplicated14dRevenueAtRisk,
      recoverableRevenue: chSafety.deduplicated14dRecoverableMargin,
      resolvedCount: chResolved.length,
      recoveredRevenue: chResolved.reduce((s, l) => s + l.recoveredRevenue, 0),
      topFocus: MARKETPLACE_COMMAND_CENTERS[ch].focusAreas.slice(0, 3).join(' · '),
    };
  });

  // Team Performance (purely from live tasks & real active resolved history)
  const teams: SmartOwnerRole[] = [
    'Inventory Manager',
    'Marketplace Manager',
    'Content Manager',
    'Vendor Operations Manager',
  ];
  const topTeamPerformance: TeamPerformanceStats[] = teams.map((team) => {
    const openForTeam = activeTasks.filter((t) => t.assignedTo === team);
    const resolvedForTeam = activeLearningHistory.filter((l) => l.assignedTeam === team);
    const avgHrs =
      resolvedForTeam.length > 0
        ? resolvedForTeam.reduce((s, l) => s + l.timeToResolveHours, 0) / resolvedForTeam.length
        : 0;
    return {
      team,
      openTasks: openForTeam.length,
      resolvedTasks: resolvedForTeam.length,
      avgResolutionHours: Number(avgHrs.toFixed(1)),
      recoveredRevenue: resolvedForTeam.reduce((s, l) => s + l.recoveredRevenue, 0),
    };
  });

  const sortedBySpeed = [...topTeamPerformance]
    .filter((t) => t.resolvedTasks > 0)
    .sort((a, b) => a.avgResolutionHours - b.avgResolutionHours);
  const fastestResolvingTeam = sortedBySpeed[0]
    ? `${sortedBySpeed[0].team} (${sortedBySpeed[0].avgResolutionHours}h avg)`
    : 'Awaiting first verified resolution';

  const mostProblematic = [...marketplaceStats].sort((a, b) => b.revenueAtRisk - a.revenueAtRisk)[0];

  const riskMap = new Map<string, { count: number; revenueAtRisk: number }>();
  for (const d of activeDecisions) {
    const cur = riskMap.get(d.issue) || { count: 0, revenueAtRisk: 0 };
    riskMap.set(d.issue, {
      count: cur.count + 1,
      revenueAtRisk: cur.revenueAtRisk + d.estimatedNetMarginRisk14d,
    });
  }
  const topOperationalRisks = Array.from(riskMap.entries())
    .map(([label, v]) => ({ label, count: v.count, revenueAtRisk: v.revenueAtRisk }))
    .sort((a, b) => b.revenueAtRisk - a.revenueAtRisk);

  const totalDetectedMonthly = activeDecisions.length + activeLearningHistory.length;
  const resolutionRatePct =
    totalDetectedMonthly > 0
      ? Number(((activeLearningHistory.length / totalDetectedMonthly) * 100).toFixed(1))
      : 100;
  const avgResolutionTimeHours =
    activeLearningHistory.length > 0
      ? Number(
          (
            activeLearningHistory.reduce((s, l) => s + l.timeToResolveHours, 0) /
            activeLearningHistory.length
          ).toFixed(1),
        )
      : 0;

  const operationalPerformanceScore = Math.max(
    0,
    Math.min(100, Math.round(resolutionRatePct * 0.7 + Math.max(0, 30 - criticalIssuesCount * 3))),
  );

  const ceoSummary: CeoSummaryMetrics = {
    revenueProtected: activeLearningHistory.reduce((s, l) => s + l.revenueAtRisk, 0),
    revenueRecoveredThisMonth,
    mostProblematicMarketplace:
      mostProblematic && mostProblematic.openIssues > 0
        ? `${mostProblematic.name} (${mostProblematic.openIssues} issues)`
        : 'None',
    fastestResolvingTeam,
    mostFrequentWeakness: topOperationalRisks[0]?.label || 'None',
  };

  const monthlyImpact: MonthlyImpactMetrics = {
    issuesDetected: totalDetectedMonthly,
    issuesResolved: activeLearningHistory.length,
    resolutionRatePct,
    avgResolutionTimeHours,
    revenueAtRisk: netMarginRisk14d,
    revenueRecovered: revenueRecoveredThisMonth,
    topOperationalRisks,
    topTeamPerformance,
  };

  const recommendationAccuracy = buildRecommendationAccuracySummary(
    syncedLedgerMap,
    records,
    activeLearningHistory,
    avgResolutionTimeHours,
  );

  return {
    generatedAt: nowIso,
    merchantName,
    currency,
    sourceLabel,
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
    mostImportantAction,
    decisions: activeDecisions,
    rejectedDecisions,
    tasks,
    learningHistory,
    recommendationLedger: ledgerList,
    recommendationAccuracy,
    marketplaceStats,
    dataCenters,
    ceoSummary,
    monthlyImpact,
    records,
  };
}

export function applyExecutionFixToRecords(
  records: UnifiedSkuRecord[],
  task: Pick<ExecutionTask, 'sku' | 'platform' | 'category'>,
): UnifiedSkuRecord[] {
  return records.map((r) => {
    if (r.sku !== task.sku || r.channel !== task.platform) return r;

    switch (task.category) {
      case 'stockout':
      case 'inter_channel_transfer':
        return {
          ...r,
          inboundStock: r.inboundStock + (r.recommendedReorderQty || 80),
          stockOnHand: Math.max(r.stockOnHand, Math.round(r.dailyVelocity * (r.leadTimeDays + 14))),
          listingStatus: 'active',
        };
      case 'buyability':
        return {
          ...r,
          listingStatus: 'active',
          hasBarcodeGtin: true,
          hasBrandAttribute: true,
          imageCount: Math.max(r.imageCount, 5),
          attributeCompletionPct: 100,
        };
      case 'buy_box':
      case 'pricing': {
        const econ = calculateUnitEconomics(r);
        if (!econ.hasValidCost) return r;
        const safeTarget =
          r.buyBoxPrice !== null && r.buyBoxPrice >= econ.safeMinimumPrice
            ? r.buyBoxPrice
            : econ.safeMinimumPrice;
        return {
          ...r,
          sellingPrice: safeTarget,
          buyBoxOwned: r.buyBoxPrice !== null ? safeTarget <= r.buyBoxPrice : true,
        };
      }
      case 'listing_quality':
        return {
          ...r,
          listingStatus: 'active',
          imageCount: Math.max(r.imageCount, 6),
          attributeCompletionPct: 100,
          hasBrandAttribute: true,
          hasBarcodeGtin: true,
          descriptionChars: Math.max(r.descriptionChars, 550),
        };
      case 'category_compliance':
        return {
          ...r,
          listingStatus: 'active',
          categoryCompliant: true,
          attributeCompletionPct: 100,
          hasBrandAttribute: true,
          imageCount: Math.max(r.imageCount, 5),
        };
      case 'returns':
      case 'review_health':
        return {
          ...r,
          returnRatePct: Math.min(r.returnRatePct, 3.5),
          reviewRating: Math.max(r.reviewRating, 4.2),
        };
      case 'sla_breach':
        return {
          ...r,
          dispatchSlaBreachPct: 1.5,
        };
      case 'vendor_asn':
        return {
          ...r,
          asnComplianceOk: true,
          poFillRatePct: 97,
          chargebackRiskAmount: 0,
        };
      case 'aged_storage':
      case 'dead_stock':
        return {
          ...r,
          dailyVelocity: Number((r.dailyVelocity * 2.5).toFixed(2)),
          stockOnHand: Math.max(20, Math.round(r.stockOnHand * 0.4)),
        };
      default:
        return r;
    }
  });
}
