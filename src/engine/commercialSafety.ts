import { MARKETPLACE_COMMAND_CENTERS } from './connectors.ts';
import {
  ChannelId,
  ExecutionDecision,
  UnifiedSkuRecord,
  UnitEconomicsBreakdown,
} from './types.ts';

export const DEFAULT_VAT_RATE_PCT = 15;
export const DEFAULT_MIN_MARGIN_PCT = 10;

export function calculateUnitEconomics(
  r: UnifiedSkuRecord,
  overridePrice?: number,
): UnitEconomicsBreakdown {
  const evaluatedPrice = Math.max(0.01, overridePrice ?? r.sellingPrice);
  const hasValidCost = Number.isFinite(r.unitCost) && r.unitCost > 0;
  const costPrice = hasValidCost ? r.unitCost : 0;
  const marketplaceFeePct = Math.max(0, r.marketplaceFeePct);
  const fulfillmentCost = Math.max(0, r.fulfillmentCost);
  const shippingCost = Math.max(0, r.shippingCost ?? 0);
  const vatRatePct = Math.max(0, r.vatRatePct ?? DEFAULT_VAT_RATE_PCT);
  const adCost = Math.max(0, r.adCostPerUnit ?? 0);
  const minMarginPct = Math.max(0, r.minMarginPct ?? DEFAULT_MIN_MARGIN_PCT);

  const commission = Number((evaluatedPrice * (marketplaceFeePct / 100)).toFixed(2));
  const vatFraction = vatRatePct > 0 ? vatRatePct / (100 + vatRatePct) : 0;
  const vatAmount = Number((evaluatedPrice * vatFraction).toFixed(2));

  const fixedPerUnit = costPrice + fulfillmentCost + shippingCost + adCost;
  const netUnitProfit = hasValidCost
    ? Number((evaluatedPrice - fixedPerUnit - commission - vatAmount).toFixed(2))
    : 0;
  const netMarginPct = hasValidCost
    ? Number(((netUnitProfit / evaluatedPrice) * 100).toFixed(1))
    : 0;

  const retentionAfterFeeAndVat = Math.max(0.05, 1 - marketplaceFeePct / 100 - vatFraction);
  const breakEvenPrice = hasValidCost ? Math.ceil(fixedPerUnit / retentionAfterFeeAndVat) : 0;

  const retentionWithMinMargin = Math.max(
    0.05,
    1 - marketplaceFeePct / 100 - vatFraction - minMarginPct / 100,
  );
  const safeMinimumPrice = hasValidCost ? Math.ceil(fixedPerUnit / retentionWithMinMargin) : 0;

  return {
    evaluatedPrice: Number(evaluatedPrice.toFixed(2)),
    costPrice: Number(costPrice.toFixed(2)),
    marketplaceFeePct,
    commission,
    shippingCost: Number(shippingCost.toFixed(2)),
    fulfillmentCost: Number(fulfillmentCost.toFixed(2)),
    vatRatePct,
    vatAmount,
    adCost: Number(adCost.toFixed(2)),
    netUnitProfit,
    netMarginPct,
    breakEvenPrice,
    safeMinimumPrice,
    isLossMaking: hasValidCost && netUnitProfit <= 0,
    belowMinMargin: hasValidCost && netMarginPct < minMarginPct,
    hasValidCost,
  };
}

export function calculateAvailableInventory(r: UnifiedSkuRecord): {
  availableInventory: number;
  daysCover: number;
} {
  const availableInventory = Math.max(0, r.stockOnHand + r.inboundStock - r.reservedStock);
  const daysCover =
    r.dailyVelocity > 0 ? Number((availableInventory / r.dailyVelocity).toFixed(1)) : 999;
  return { availableInventory, daysCover };
}

export function suggestBestAlternativeChannel(
  currentChannel: ChannelId,
  r: UnifiedSkuRecord,
): { channel: ChannelId; channelName: string; feeSavingsPct: number; estimatedUnitGain: number } {
  // Prefer D2C Shopify (2.9% fee) if currently on high-commission marketplace, else lowest-fee channel
  const candidates: ChannelId[] = ['shopify', 'amazon_vendor', 'leroy_merlin', 'makro', 'takealot', 'amazon_sp'];
  let bestChannel: ChannelId = currentChannel === 'shopify' ? 'takealot' : 'shopify';
  let bestFee = MARKETPLACE_COMMAND_CENTERS[bestChannel].defaultFeePct;

  for (const ch of candidates) {
    if (ch === currentChannel) continue;
    const fee = MARKETPLACE_COMMAND_CENTERS[ch].defaultFeePct;
    if (fee < bestFee) {
      bestFee = fee;
      bestChannel = ch;
    }
  }

  const feeSavingsPct = Number(Math.max(0, r.marketplaceFeePct - bestFee).toFixed(1));
  const estimatedUnitGain = Math.round(r.sellingPrice * (feeSavingsPct / 100));

  return {
    channel: bestChannel,
    channelName: MARKETPLACE_COMMAND_CENTERS[bestChannel].name,
    feeSavingsPct,
    estimatedUnitGain,
  };
}

/**
 * Commercial Safety Gate:
 * Filters and validates every generated decision before it reaches the merchant.
 * - Never allows pricing below break-even or minimum margin threshold
 * - Never allows inventory liquidation / outbound transfers on low-cover SKUs
 * - Prevents duplicate 14-day revenue/margin exposure stacking on the same SKU
 */
export function applyCommercialSafetyLayer(
  rawDecisions: ExecutionDecision[],
  records: UnifiedSkuRecord[],
): {
  validatedDecisions: ExecutionDecision[];
  deduplicated14dRevenueAtRisk: number;
  deduplicated14dNetMarginRisk: number;
  deduplicated14dRecoverableMargin: number;
  totalWorkingCapitalTrapped: number;
  totalStorageFeeExposure: number;
  totalReturnCostExposure: number;
} {
  const recordMap = new Map<string, UnifiedSkuRecord>();
  for (const r of records) {
    recordMap.set(`${r.channel}::${r.sku}`, r);
  }

  const validatedDecisions: ExecutionDecision[] = [];

  for (const dec of rawDecisions) {
    const rec = recordMap.get(`${dec.channel}::${dec.sku}`);
    if (!rec) {
      validatedDecisions.push(dec);
      continue;
    }

    const { daysCover } = calculateAvailableInventory(rec);

    // Safety Guard 1: Never recommend liquidation or dead-stock discounting on a SKU with < 45 days cover
    if (dec.actionType === 'liquidate_dead_stock' && daysCover < 45) {
      continue;
    }

    // Safety Guard 2: Never recommend outbound stock transfer if source channel would drop below safe lead-time buffer
    if (dec.actionType === 'transfer_stock' && dec.transferFromChannel && dec.transferFromSku) {
      const sourceRec = recordMap.get(`${dec.transferFromChannel}::${dec.transferFromSku}`);
      if (sourceRec) {
        const { availableInventory: srcAvail } = calculateAvailableInventory(sourceRec);
        const minSafeUnits = Math.ceil(sourceRec.dailyVelocity * (sourceRec.leadTimeDays + 14));
        if (srcAvail - (dec.transferQty ?? 0) < minSafeUnits) {
          continue;
        }
      }
    }

    // Safety Guard 3: Never recommend a selling price below break-even or safe minimum price, or without valid cost data
    if (
      dec.actionType === 'reprice_buybox' &&
      (!dec.unitEconomics.hasValidCost ||
        (dec.suggestedTargetPrice !== undefined &&
          dec.suggestedTargetPrice < dec.unitEconomics.safeMinimumPrice))
    ) {
      continue;
    }

    // Safety Guard 4: Never emit an action with negative recoverable margin unless it's fixing an active loss
    if (dec.estimatedRecoverableMargin <= 0 && dec.actionType !== 'fix_margin') {
      continue;
    }

    validatedDecisions.push(dec);
  }

  // Deduplicate 14-day Revenue At Risk & Net Margin Risk per SKU+Channel
  // (A single SKU with multiple concurrent operational issues cannot lose more than 100% of its 14-day sales/margin)
  const skuMaxRevRisk = new Map<string, number>();
  const skuMaxMarginRisk = new Map<string, number>();
  const skuMaxRecoverableMargin = new Map<string, number>();

  for (const dec of validatedDecisions) {
    const key = `${dec.channel}::${dec.sku}`;
    skuMaxRevRisk.set(key, Math.max(skuMaxRevRisk.get(key) ?? 0, dec.estimatedRevenueAtRisk));
    skuMaxMarginRisk.set(
      key,
      Math.max(skuMaxMarginRisk.get(key) ?? 0, dec.estimatedNetMarginRisk14d),
    );
    skuMaxRecoverableMargin.set(
      key,
      Math.max(skuMaxRecoverableMargin.get(key) ?? 0, dec.estimatedRecoverableMargin),
    );
  }

  const deduplicated14dRevenueAtRisk = Array.from(skuMaxRevRisk.values()).reduce(
    (s, v) => s + v,
    0,
  );
  const deduplicated14dNetMarginRisk = Array.from(skuMaxMarginRisk.values()).reduce(
    (s, v) => s + v,
    0,
  );
  const deduplicated14dRecoverableMargin = Array.from(skuMaxRecoverableMargin.values()).reduce(
    (s, v) => s + v,
    0,
  );

  // Separate Working Capital Trapped, Storage Fee Exposure, and Return Cost Exposure (deduplicated per SKU)
  const skuCapital = new Map<string, number>();
  const skuStorage = new Map<string, number>();
  const skuReturns = new Map<string, number>();

  for (const dec of validatedDecisions) {
    const key = `${dec.channel}::${dec.sku}`;
    if (dec.workingCapitalTrapped > 0) {
      skuCapital.set(key, Math.max(skuCapital.get(key) ?? 0, dec.workingCapitalTrapped));
    }
    if (dec.storageFeeExposure > 0) {
      skuStorage.set(key, Math.max(skuStorage.get(key) ?? 0, dec.storageFeeExposure));
    }
    if (dec.returnCostExposure > 0) {
      skuReturns.set(key, Math.max(skuReturns.get(key) ?? 0, dec.returnCostExposure));
    }
  }

  return {
    validatedDecisions,
    deduplicated14dRevenueAtRisk,
    deduplicated14dNetMarginRisk,
    deduplicated14dRecoverableMargin,
    totalWorkingCapitalTrapped: Array.from(skuCapital.values()).reduce((s, v) => s + v, 0),
    totalStorageFeeExposure: Array.from(skuStorage.values()).reduce((s, v) => s + v, 0),
    totalReturnCostExposure: Array.from(skuReturns.values()).reduce((s, v) => s + v, 0),
  };
}
