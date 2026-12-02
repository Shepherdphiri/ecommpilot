import { calculateUnitEconomics } from './commercialSafety.ts';
import {
  ExecutionDecision,
  LearningRecord,
  UnifiedSkuRecord,
} from './types.ts';

const HEALTH_WEIGHTS = {
  inventory: 30,
  listing: 25,
  pricing: 20,
  compliance: 15,
  sales: 10,
} as const;
const MAX_STOCKOUT_FORECAST_DAYS = 365;

export interface SkuRevenueIntelligence {
  key: string;
  sku: string;
  title: string;
  channel: UnifiedSkuRecord['channel'];
  estimatedRevenue30d: number | null;
  dailyRevenueAverage: number | null;
  weeklyRevenueAverage: number | null;
  revenueAtRisk14d: number;
  lostSalesEstimate14d: number;
  opportunityValue: number;
  revenueRecovered: number;
  daysOfCover: number | null;
  forecastedStockoutDate: string | null;
  inventoryRiskScore: number | null;
  listingRiskScore: number | null;
  pricingRiskScore: number | null;
  healthFactors: {
    inventory: number | null;
    listing: number | null;
    pricing: number | null;
    compliance: number | null;
    sales: number | null;
  };
  merchantHealthScore: number | null;
  healthCoveragePct: number;
  topAction: ExecutionDecision | null;
}

export interface MerchantHealthSummary {
  score: number | null;
  coveragePct: number;
  skuCount: number;
  rating: 'Excellent' | 'Good' | 'Needs Attention' | 'Critical' | 'Insufficient data';
}

function clamp(value: number, min = 0, max = 100): number {
  return Math.min(max, Math.max(min, value));
}

function daysBetweenStockout(available: number, dailyVelocity: number): number | null {
  if (dailyVelocity <= 0) return null;
  return available / dailyVelocity;
}

function inventoryHealth(record: UnifiedSkuRecord, daysCover: number | null): number | null {
  if (!record.hasInventoryData || !record.hasOrdersData) return null;
  const available = Math.max(0, record.stockOnHand + record.inboundStock - record.reservedStock);
  if (available === 0 && record.dailyVelocity > 0) return 0;
  if (record.dailyVelocity <= 0) return available > 0 ? 45 : 30;
  if (daysCover === null) return null;
  if (daysCover < record.leadTimeDays) {
    return clamp(35 + (daysCover / Math.max(1, record.leadTimeDays)) * 55);
  }
  if (daysCover <= 90) return 100;
  if (daysCover <= 180) return 85;
  if (daysCover <= 365) return 65;
  return 45;
}

function listingHealth(record: UnifiedSkuRecord): number | null {
  if (!(record.hasListingQualityData ?? record.hasCatalogData ?? true)) return null;
  const statusScore =
    record.listingStatus === 'active'
      ? 100
      : record.listingStatus === 'out_of_stock'
        ? 40
        : record.listingStatus === 'draft'
          ? 35
          : 20;
  const imageScore = clamp((record.imageCount / 5) * 100);
  const titleScore = clamp((record.titleLength / 60) * 100);
  const attributesScore = clamp(record.attributeCompletionPct);
  const categoryScore = record.categoryCompliant ? 100 : 20;
  return (
    statusScore * 0.25 +
    imageScore * 0.15 +
    titleScore * 0.15 +
    attributesScore * 0.25 +
    categoryScore * 0.2
  );
}

function pricingHealth(record: UnifiedSkuRecord): number | null {
  if (!record.hasPricingData || record.sellingPrice <= 0) return null;
  const economics = calculateUnitEconomics(record);
  let score = economics.hasValidCost ? 100 : 65;
  if (economics.isLossMaking) score = 10;
  else if (economics.belowMinMargin) score = 35;
  if (
    record.buyBoxPrice !== null &&
    record.buyBoxPrice > 0 &&
    record.sellingPrice > record.buyBoxPrice
  ) {
    const priceGapPct = ((record.sellingPrice - record.buyBoxPrice) / record.buyBoxPrice) * 100;
    score -= clamp(priceGapPct * 2, 0, 50);
  }
  return clamp(score);
}

function complianceHealth(record: UnifiedSkuRecord): number | null {
  const hasVendorCompliance = record.hasVendorComplianceData ?? record.hasComplianceData ?? false;
  const hasDispatchCompliance = record.hasDispatchComplianceData ?? false;
  if (!hasVendorCompliance && !hasDispatchCompliance) return null;

  const fillRate = clamp(record.poFillRatePct);
  const asnScore = record.asnComplianceOk ? 100 : 0;
  const dispatchScore =
    record.dispatchSlaBreachPct <= 2
      ? 100
      : record.dispatchSlaBreachPct <= 5
        ? 70
        : record.dispatchSlaBreachPct <= 10
          ? 35
          : 0;
  const chargebackScore = record.chargebackRiskAmount > 0 ? 40 : 100;
  if (hasVendorCompliance && hasDispatchCompliance) {
    return fillRate * 0.4 + asnScore * 0.3 + dispatchScore * 0.2 + chargebackScore * 0.1;
  }
  if (hasVendorCompliance) {
    return fillRate * 0.45 + asnScore * 0.3 + chargebackScore * 0.25;
  }
  return dispatchScore;
}

function salesHealth(record: UnifiedSkuRecord): number | null {
  if (!record.hasOrdersData) return null;
  if (record.dailyVelocity <= 0) return 20;
  return clamp(75 + record.velocityChange14dPct * 0.5, 25, 100);
}

function weightedHealthScore(scores: {
  inventory: number | null;
  listing: number | null;
  pricing: number | null;
  compliance: number | null;
  sales: number | null;
}): { score: number | null; coveragePct: number } {
  let weightedTotal = 0;
  let weightAvailable = 0;
  for (const [factor, weight] of Object.entries(HEALTH_WEIGHTS) as [
    keyof typeof HEALTH_WEIGHTS,
    number,
  ][]) {
    const score = scores[factor];
    if (score === null) continue;
    weightedTotal += score * weight;
    weightAvailable += weight;
  }
  return {
    score: weightAvailable > 0 ? Math.round(weightedTotal / weightAvailable) : null,
    coveragePct: weightAvailable,
  };
}

function healthRating(score: number | null): MerchantHealthSummary['rating'] {
  if (score === null) return 'Insufficient data';
  if (score >= 90) return 'Excellent';
  if (score >= 75) return 'Good';
  if (score >= 50) return 'Needs Attention';
  return 'Critical';
}

export function buildRevenueIntelligence(
  records: UnifiedSkuRecord[],
  decisions: ExecutionDecision[],
  learningHistory: LearningRecord[],
): { skus: SkuRevenueIntelligence[]; merchantHealth: MerchantHealthSummary } {
  const decisionsBySku = new Map<string, ExecutionDecision[]>();
  for (const decision of decisions) {
    const key = `${decision.channel}:${decision.sku}`;
    const current = decisionsBySku.get(key) ?? [];
    current.push(decision);
    decisionsBySku.set(key, current);
  }

  const recoveredBySku = new Map<string, number>();
  for (const record of learningHistory) {
    if (record.status === 'superseded') continue;
    const key = `${record.marketplace}:${record.sku}`;
    recoveredBySku.set(key, (recoveredBySku.get(key) ?? 0) + record.recoveredRevenue);
  }

  const skus = records.map((record): SkuRevenueIntelligence => {
    const key = `${record.channel}:${record.sku}`;
    const available = Math.max(0, record.stockOnHand + record.inboundStock - record.reservedStock);
    const daysOfCover =
      record.hasOrdersData && record.dailyVelocity > 0
        ? daysBetweenStockout(available, record.dailyVelocity)
        : null;
    const dailyRevenueAverage =
      record.hasOrdersData && record.hasPricingData && record.sellingPrice > 0
        ? Math.max(0, record.dailyVelocity) * record.sellingPrice
        : null;
    const related = decisionsBySku.get(key) ?? [];
    const revenueRiskDecisions = related.filter((decision) => decision.category !== 'aged_storage');
    const decisionRevenueAtRisk14d = revenueRiskDecisions.reduce(
      (largest, decision) => Math.max(largest, decision.estimatedRevenueAtRisk),
      0,
    );
    const stockoutDecisionRisk = revenueRiskDecisions
      .filter((decision) => decision.category === 'stockout')
      .reduce((largest, decision) => Math.max(largest, decision.estimatedRevenueAtRisk), 0);
    const uncoveredDays =
      daysOfCover !== null
        ? clamp(record.leadTimeDays - daysOfCover, 0, 14)
        : 0;
    const lostSalesEstimate14d = Math.max(
      stockoutDecisionRisk,
      (dailyRevenueAverage ?? 0) * uncoveredDays,
    );
    const revenueAtRisk14d = Math.max(decisionRevenueAtRisk14d, lostSalesEstimate14d);
    const opportunityValue = related.reduce(
      (largest, decision) => Math.max(largest, decision.estimatedRecoverableRevenue),
      0,
    );
    const scores = {
      inventory: inventoryHealth(record, daysOfCover),
      listing: listingHealth(record),
      pricing: pricingHealth(record),
      compliance: complianceHealth(record),
      sales: salesHealth(record),
    };
    const health = weightedHealthScore(scores);
    const stockoutDate =
      daysOfCover === null || daysOfCover > MAX_STOCKOUT_FORECAST_DAYS
        ? null
        : new Date(Date.now() + daysOfCover * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const topAction = [...related].sort((a, b) => b.priorityScore - a.priorityScore)[0] ?? null;

    return {
      key,
      sku: record.sku,
      title: record.title,
      channel: record.channel,
      estimatedRevenue30d:
        dailyRevenueAverage === null ? null : dailyRevenueAverage * 30,
      dailyRevenueAverage,
      weeklyRevenueAverage:
        dailyRevenueAverage === null ? null : dailyRevenueAverage * 7,
      revenueAtRisk14d,
      lostSalesEstimate14d,
      opportunityValue,
      revenueRecovered: recoveredBySku.get(key) ?? 0,
      daysOfCover,
      forecastedStockoutDate: stockoutDate,
      inventoryRiskScore: scores.inventory === null ? null : Math.round(100 - scores.inventory),
      listingRiskScore: scores.listing === null ? null : Math.round(100 - scores.listing),
      pricingRiskScore: scores.pricing === null ? null : Math.round(100 - scores.pricing),
      healthFactors: scores,
      merchantHealthScore: health.score,
      healthCoveragePct: health.coveragePct,
      topAction,
    };
  });

  const factorKeys = Object.keys(HEALTH_WEIGHTS) as (keyof typeof HEALTH_WEIGHTS)[];
  const factorAvailability = factorKeys.map((factor) => {
    const availableScores = skus
      .map((sku) => sku.healthFactors[factor])
      .filter((score): score is number => score !== null);
    return {
      weight: HEALTH_WEIGHTS[factor],
      availability: records.length > 0 ? availableScores.length / records.length : 0,
      mean: availableScores.length
        ? availableScores.reduce((sum, score) => sum + score, 0) / availableScores.length
        : 0,
    };
  });
  const coveredWeight = factorAvailability.reduce(
    (sum, factor) => sum + factor.weight * factor.availability,
    0,
  );
  const merchantScore =
    coveredWeight > 0
      ? Math.round(
          factorAvailability.reduce(
            (sum, factor) => sum + factor.mean * factor.weight * factor.availability,
            0,
          ) / coveredWeight,
        )
      : null;
  const coveragePct = Math.round(coveredWeight);

  return {
    skus,
    merchantHealth: {
      score: merchantScore,
      coveragePct,
      skuCount: records.length,
      rating: healthRating(merchantScore),
    },
  };
}
