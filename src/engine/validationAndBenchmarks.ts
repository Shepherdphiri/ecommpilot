import { calculateAvailableInventory, calculateUnitEconomics } from './commercialSafety.ts';
import { getCurrencySymbol } from '../utils/format.ts';
import {
  ActionType,
  ChannelId,
  CurrencyCode,
  ExecutionDecision,
  HistoricalCategoryPerformance,
  IndustryBenchmarkMetric,
  IssueCategory,
  IssueValidationStatus,
  LearningRecord,
  RecommendationAccuracySummary,
  RecommendationLifecycleRecord,
  RejectionReason,
  RejectionReasonBreakdownItem,
  TaskOverride,
  UnifiedSkuRecord,
} from './types.ts';

export const REJECTION_REASON_LABELS: Record<RejectionReason, string> = {
  inaccurate_data: 'Source export data stale or inaccurate',
  margin_too_thin: 'Margin / fee economics unacceptable',
  supplier_constraint: 'Supplier MOQ or lead-time constraint',
  channel_policy_conflict: 'Marketplace policy or promo conflict',
  already_handled: 'Already resolved outside EcomPilot',
  not_priority: 'Low commercial priority right now',
};

export const ISSUE_CATEGORY_LABELS: Record<IssueCategory, string> = {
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

export function validateIssueResolution(
  record: UnifiedSkuRecord | undefined,
  category: IssueCategory,
  actionType: ActionType,
  currency: CurrencyCode = 'ZAR',
): { status: IssueValidationStatus; detail: string } {
  const curSym = getCurrencySymbol(currency);
  if (!record) {
    return {
      status: 'pending_reupload',
      detail: 'SKU not found in current catalog export; re-upload export to verify live state.',
    };
  }

  const econ = calculateUnitEconomics(record);
  const { daysCover } = calculateAvailableInventory(record);

  switch (category) {
    case 'stockout':
    case 'inter_channel_transfer': {
      if (daysCover >= record.leadTimeDays) {
        return {
          status: 'verified_fixed',
          detail: `Verified: Available cover is now ${daysCover}d (≥ ${record.leadTimeDays}d lead time).`,
        };
      }
      if (record.inboundStock > 0) {
        return {
          status: 'partial_fix',
          detail: `Inbound PO logged (${record.inboundStock} units), but ${daysCover}d cover remains below ${record.leadTimeDays}d lead time.`,
        };
      }
      return {
        status: 'pending_reupload',
        detail: `Awaiting fresh inventory export confirming inbound PO or stock increase (current ${daysCover}d cover).`,
      };
    }

    case 'buyability':
    case 'listing_quality':
    case 'category_compliance': {
      const activeOk = record.listingStatus === 'active';
      const attrOk = record.attributeCompletionPct >= 90 && record.categoryCompliant;
      if (activeOk && attrOk) {
        return {
          status: 'verified_fixed',
          detail: `Verified: Listing is active with ${record.attributeCompletionPct}% attribute completion.`,
        };
      }
      return {
        status: 'partial_fix',
        detail: `Listing status is "${record.listingStatus}" (${record.attributeCompletionPct}% attributes); awaiting next catalog sync.`,
      };
    }

    case 'pricing':
    case 'buy_box': {
      if (!econ.hasValidCost) {
        return {
          status: 'pending_reupload',
          detail: 'Missing Cost Data: upload verified unit_cost (COGS) before validating margin floor.',
        };
      }
      if (!econ.isLossMaking && !econ.belowMinMargin && (category !== 'buy_box' || record.buyBoxOwned || actionType === 'bundle_or_pause_ads')) {
        return {
          status: 'verified_fixed',
          detail: `Verified: Net unit profit is ${curSym}${econ.netUnitProfit} (${econ.netMarginPct}% margin ≥ ${record.minMarginPct}% floor).`,
        };
      }
      return {
        status: 'partial_fix',
        detail: `Current unit margin is ${econ.netMarginPct}% vs ${record.minMarginPct}% floor; verify repricer/bundle update in next pricing export.`,
      };
    }

    case 'aged_storage':
    case 'dead_stock': {
      if (daysCover <= 120) {
        return {
          status: 'verified_fixed',
          detail: `Verified: Days cover reduced to ${daysCover}d (within healthy working-capital threshold).`,
        };
      }
      return {
        status: 'pending_reupload',
        detail: `Stock cover still at ${daysCover}d; next inventory export will validate sell-through or removal.`,
      };
    }

    case 'returns': {
      if (record.returnRatePct <= 6) {
        return {
          status: 'verified_fixed',
          detail: `Verified: Return rate improved to ${record.returnRatePct}% (≤ 6% threshold).`,
        };
      }
      return {
        status: 'pending_reupload',
        detail: `Return rate currently ${record.returnRatePct}%; monitor next 14-day orders export for drop below 6%.`,
      };
    }

    case 'review_health': {
      if (record.reviewRating >= 3.8) {
        return {
          status: 'verified_fixed',
          detail: `Verified: Rating recovered to ${record.reviewRating}★ (≥ 3.8★ threshold).`,
        };
      }
      return {
        status: 'pending_reupload',
        detail: `Rating currently ${record.reviewRating}★; awaiting subsequent review/listing sync.`,
      };
    }

    case 'sla_breach': {
      if (record.dispatchSlaBreachPct <= 4) {
        return {
          status: 'verified_fixed',
          detail: `Verified: Dispatch SLA breach rate is ${record.dispatchSlaBreachPct}% (≤ 4% limit).`,
        };
      }
      return {
        status: 'pending_reupload',
        detail: `SLA breach rate currently ${record.dispatchSlaBreachPct}%; awaiting next dispatch report.`,
      };
    }

    case 'vendor_asn': {
      if (record.asnComplianceOk && record.poFillRatePct >= 92) {
        return {
          status: 'verified_fixed',
          detail: `Verified: ASN compliant and PO fill rate at ${record.poFillRatePct}%.`,
        };
      }
      return {
        status: 'pending_reupload',
        detail: `Awaiting updated Vendor EDI confirmation (fill rate ${record.poFillRatePct}%).`,
      };
    }
  }
}

export function syncRecommendationLedger(
  existingLedger: Record<string, RecommendationLifecycleRecord>,
  decisions: ExecutionDecision[],
  nowIso: string,
): Record<string, RecommendationLifecycleRecord> {
  const next: Record<string, RecommendationLifecycleRecord> = { ...existingLedger };

  for (const dec of decisions) {
    const prev = next[dec.id];
    if (!prev) {
      next[dec.id] = {
        decisionId: dec.id,
        sku: dec.sku,
        productTitle: dec.productTitle,
        channel: dec.channel,
        category: dec.category,
        actionType: dec.actionType,
        issue: dec.issue,
        status: 'presented',
        presentedAt: nowIso,
        lastUpdatedAt: nowIso,
        predictedMarginRisk14d: dec.estimatedNetMarginRisk14d,
        predictedRecoverableMargin: dec.estimatedRecoverableMargin,
        verifiedRevenueRecovered: 0,
      };
    } else if (prev.status === 'presented' || prev.status === 'accepted') {
      next[dec.id] = {
        ...prev,
        productTitle: dec.productTitle,
        issue: dec.issue,
        actionType: dec.actionType,
        predictedMarginRisk14d: dec.estimatedNetMarginRisk14d,
        predictedRecoverableMargin: dec.estimatedRecoverableMargin,
      };
    }
  }

  return next;
}

export function autoVerifyImplementedRecommendations(
  ledger: Record<string, RecommendationLifecycleRecord>,
  activeDecisions: ExecutionDecision[],
  records: UnifiedSkuRecord[],
  nowIso: string,
  taskOverrides?: Record<string, TaskOverride>,
): Record<string, RecommendationLifecycleRecord> {
  const activeIds = new Set(activeDecisions.map((d) => d.id));
  const recordMap = new Map<string, UnifiedSkuRecord>();
  for (const r of records) {
    recordMap.set(`${r.channel}::${r.sku}`, r);
  }

  const next: Record<string, RecommendationLifecycleRecord> = { ...ledger };

  for (const [id, entry] of Object.entries(next)) {
    if (entry.status !== 'implemented') continue;
    const taskId = `TSK-${id.replace(/^DEC-/, '')}`;
    const taskOverride = taskOverrides?.[taskId];
    const hasLinkedEvidence = Boolean(
      taskOverride?.evidenceFileName?.trim() ||
        taskOverride?.evidenceSummary?.trim() ||
        entry.validationNotes?.trim(),
    );
    if (!hasLinkedEvidence) continue;

    const rec = recordMap.get(`${entry.channel}::${entry.sku}`);
    const check = validateIssueResolution(rec, entry.category, entry.actionType);
    if (!activeIds.has(id) || check.status === 'verified_fixed') {
      const validatedRecovery =
        entry.verifiedRevenueRecovered > 0
          ? entry.verifiedRevenueRecovered
          : entry.predictedRecoverableMargin;
      next[id] = {
        ...entry,
        status: 'verified',
        verifiedAt: entry.verifiedAt || nowIso,
        lastUpdatedAt: nowIso,
        verifiedRevenueRecovered: validatedRecovery,
        issueValidationStatus: 'verified_fixed',
        issueValidationDetail: !activeIds.has(id)
          ? 'Auto-verified with execution evidence: condition resolved in updated marketplace export.'
          : check.detail,
      };
    }
  }

  return next;
}

export function computeLearnedAdjustment(
  channel: ChannelId,
  category: IssueCategory,
  ledgerRecords: RecommendationLifecycleRecord[],
  learningHistory: LearningRecord[],
): {
  multiplier: number;
  confidenceDelta: number;
  realizedRecoveryRatio: number | null;
  adjustmentPct: number;
  adjustmentNote: string;
} {
  const catRecords = ledgerRecords.filter(
    (r) => r.channel === channel && r.category === category,
  );
  const acceptedOrBeyond = catRecords.filter(
    (r) => r.status === 'accepted' || r.status === 'implemented' || r.status === 'verified',
  ).length;
  const rejected = catRecords.filter((r) => r.status === 'rejected').length;
  const verified = catRecords.filter((r) => r.status === 'verified' && r.predictedRecoverableMargin > 0);

  const histMatches = learningHistory.filter(
    (l) =>
      l.status !== 'superseded' &&
      l.marketplace === channel &&
      l.category === category &&
      l.revenueAtRisk > 0,
  );

  let realizedRecoveryRatio: number | null = null;
  if (verified.length > 0) {
    const predSum = verified.reduce((s, v) => s + v.predictedRecoverableMargin, 0);
    const actSum = verified.reduce((s, v) => s + v.verifiedRevenueRecovered, 0);
    realizedRecoveryRatio = predSum > 0 ? Number((actSum / predSum).toFixed(2)) : null;
  } else if (histMatches.length > 0) {
    realizedRecoveryRatio = Number(
      (
        histMatches.reduce((s, m) => s + m.recoveredRevenue / m.revenueAtRisk, 0) /
        histMatches.length
      ).toFixed(2),
    );
  }

  const reviewed = acceptedOrBeyond + rejected;
  if (reviewed === 0 && realizedRecoveryRatio === null) {
    return {
      multiplier: 1,
      confidenceDelta: 0,
      realizedRecoveryRatio: null,
      adjustmentPct: 0,
      adjustmentNote: 'Baseline weight (no merchant validation history for this rule yet)',
    };
  }

  let multiplier = 1;
  let confidenceDelta = 0;

  if (reviewed > 0) {
    const acceptanceRate = acceptedOrBeyond / reviewed;
    if (rejected >= 2 && acceptanceRate < 0.5) {
      multiplier -= Math.min(0.25, (0.5 - acceptanceRate) * 0.5 + 0.05);
      confidenceDelta -= Math.min(12, rejected * 3);
    } else if (acceptedOrBeyond >= 2 && acceptanceRate >= 0.75) {
      multiplier += Math.min(0.1, (acceptanceRate - 0.65) * 0.25);
      confidenceDelta += 3;
    }
  }

  if (realizedRecoveryRatio !== null) {
    if (realizedRecoveryRatio >= 0.9) {
      multiplier += Math.min(0.08, (realizedRecoveryRatio - 0.85) * 0.3);
      confidenceDelta += 4;
    } else if (realizedRecoveryRatio < 0.65) {
      multiplier -= Math.min(0.15, (0.7 - realizedRecoveryRatio) * 0.4);
      confidenceDelta -= 5;
    }
  }

  multiplier = Number(Math.max(0.7, Math.min(1.18, multiplier)).toFixed(2));
  const adjustmentPct = Math.round((multiplier - 1) * 100);

  const parts: string[] = [];
  if (reviewed > 0) {
    parts.push(`${acceptedOrBeyond} accepted / ${rejected} rejected`);
  }
  if (realizedRecoveryRatio !== null) {
    parts.push(`${Math.round(realizedRecoveryRatio * 100)}% realized vs predicted`);
  }

  return {
    multiplier,
    confidenceDelta,
    realizedRecoveryRatio,
    adjustmentPct,
    adjustmentNote: `Learned weight ${adjustmentPct >= 0 ? `+${adjustmentPct}%` : `${adjustmentPct}%`} (${parts.join(', ')})`,
  };
}

export function buildIndustryBenchmarks(
  records: UnifiedSkuRecord[],
  acceptanceRatePct: number,
  reviewedCount: number,
  avgResolutionHours: number,
  resolvedCount: number,
): IndustryBenchmarkMetric[] {
  const totalSkus = Math.max(1, records.length);

  // 1. Stockout Exposure Rate
  const stockoutEligible = records.filter((r) => r.hasInventoryData !== false && r.hasOrdersData !== false);
  const stockoutSkus = stockoutEligible.filter((r) => {
    if (r.dailyVelocity <= 0) return false;
    const { daysCover } = calculateAvailableInventory(r);
    return daysCover < r.leadTimeDays;
  }).length;
  const stockoutRate =
    stockoutEligible.length > 0 ? Number(((stockoutSkus / stockoutEligible.length) * 100).toFixed(1)) : 0;

  // 2. Average Return Rate
  const ordersRecords = records.filter((r) => r.hasOrdersData !== false);
  const avgReturnRate =
    ordersRecords.length > 0
      ? Number((ordersRecords.reduce((s, r) => s + r.returnRatePct, 0) / ordersRecords.length).toFixed(1))
      : 0;

  // 3. Dispatch SLA Breach Rate
  const avgSlaBreach =
    ordersRecords.length > 0
      ? Number((ordersRecords.reduce((s, r) => s + r.dispatchSlaBreachPct, 0) / ordersRecords.length).toFixed(1))
      : 0;

  // 4. Buy Box Win Rate (across competitive marketplace SKUs)
  const buyBoxEligible = records.filter(
    (r) => r.channel !== 'shopify' && r.buyBoxPrice !== null && r.hasPricingData !== false,
  );
  const buyBoxWins = buyBoxEligible.filter((r) => r.buyBoxOwned).length;
  const buyBoxWinRate =
    buyBoxEligible.length > 0 ? Number(((buyBoxWins / buyBoxEligible.length) * 100).toFixed(1)) : 100;

  // 5. Net Contribution Margin %
  const pricingRecords = records.filter(
    (r) => r.hasPricingData !== false && r.sellingPrice > 0 && r.unitCost > 0,
  );
  const avgNetMargin =
    pricingRecords.length > 0
      ? Number(
          (
            pricingRecords.reduce((s, r) => s + calculateUnitEconomics(r).netMarginPct, 0) /
            pricingRecords.length
          ).toFixed(1),
        )
      : 0;

  const mkStatusLowerBetter = (val: number, bench: number): 'ahead' | 'on_track' | 'lagging' => {
    if (val <= bench * 0.9) return 'ahead';
    if (val <= bench * 1.15) return 'on_track';
    return 'lagging';
  };

  const mkStatusHigherBetter = (val: number, bench: number): 'ahead' | 'on_track' | 'lagging' => {
    if (val >= bench * 1.05) return 'ahead';
    if (val >= bench * 0.9) return 'on_track';
    return 'lagging';
  };

  return [
    {
      id: 'stockout_rate',
      metric: 'Catalog Stockout Risk Rate',
      merchantValue: `${stockoutRate}%`,
      industryBenchmark: '4.5%',
      topQuartileTarget: '1.5%',
      deltaLabel: `${stockoutRate - 4.5 >= 0 ? '+' : ''}${(stockoutRate - 4.5).toFixed(1)}% vs industry`,
      status: mkStatusLowerBetter(stockoutRate, 4.5),
      sourceNote: `${stockoutSkus}/${totalSkus} SKUs with Days Cover < Lead Time`,
    },
    {
      id: 'return_rate',
      metric: 'Average Return Rate',
      merchantValue: `${avgReturnRate}%`,
      industryBenchmark: '4.2%',
      topQuartileTarget: '2.5%',
      deltaLabel: `${avgReturnRate - 4.2 >= 0 ? '+' : ''}${(avgReturnRate - 4.2).toFixed(1)}% vs industry`,
      status: mkStatusLowerBetter(avgReturnRate, 4.2),
      sourceNote: 'Omnichannel consumer retail benchmark',
    },
    {
      id: 'sla_breach',
      metric: 'Late Dispatch / SLA Breach Rate',
      merchantValue: `${avgSlaBreach}%`,
      industryBenchmark: '2.0%',
      topQuartileTarget: '0.8%',
      deltaLabel: `${avgSlaBreach - 2.0 >= 0 ? '+' : ''}${(avgSlaBreach - 2.0).toFixed(1)}% vs industry`,
      status: mkStatusLowerBetter(avgSlaBreach, 2.0),
      sourceNote: 'Marketplace seller standing threshold (<4.0%)',
    },
    {
      id: 'buy_box_win',
      metric: 'Marketplace Buy Box Win Rate',
      merchantValue: `${buyBoxWinRate}%`,
      industryBenchmark: '78.0%',
      topQuartileTarget: '90.0%',
      deltaLabel: `${buyBoxWinRate - 78 >= 0 ? '+' : ''}${(buyBoxWinRate - 78).toFixed(1)}% vs industry`,
      status: mkStatusHigherBetter(buyBoxWinRate, 78),
      sourceNote: `${buyBoxWins}/${buyBoxEligible.length} Buy-Box-eligible offers won`,
    },
    {
      id: 'net_margin',
      metric: 'Average Net Contribution Margin',
      merchantValue: `${avgNetMargin}%`,
      industryBenchmark: '18.5%',
      topQuartileTarget: '26.0%',
      deltaLabel: `${avgNetMargin - 18.5 >= 0 ? '+' : ''}${(avgNetMargin - 18.5).toFixed(1)}% vs industry`,
      status: mkStatusHigherBetter(avgNetMargin, 18.5),
      sourceNote: 'Net after COGS, fees, fulfillment, shipping & 15% VAT',
    },
    {
      id: 'rec_acceptance',
      metric: 'Recommendation Acceptance Rate',
      merchantValue: reviewedCount > 0 ? `${acceptanceRatePct}%` : 'Awaiting Feedback',
      industryBenchmark: '75.0%',
      topQuartileTarget: '88.0%',
      deltaLabel:
        reviewedCount > 0
          ? `${acceptanceRatePct - 75 >= 0 ? '+' : ''}${(acceptanceRatePct - 75).toFixed(1)}% vs ops avg`
          : `${reviewedCount} reviewed so far`,
      status: reviewedCount === 0 ? 'on_track' : mkStatusHigherBetter(acceptanceRatePct, 75),
      sourceNote: 'Share of reviewed AI recommendations accepted by merchant',
    },
    {
      id: 'resolution_speed',
      metric: 'Mean Time to Verify Resolution',
      merchantValue: resolvedCount > 0 ? `${avgResolutionHours}h` : 'No Resolutions Yet',
      industryBenchmark: '24h',
      topQuartileTarget: '8h',
      deltaLabel:
        resolvedCount > 0
          ? `${avgResolutionHours - 24 >= 0 ? '+' : ''}${avgResolutionHours - 24}h vs benchmark`
          : '0 resolved issues',
      status: resolvedCount === 0 ? 'on_track' : mkStatusLowerBetter(avgResolutionHours, 24),
      sourceNote: 'Average elapsed time from detection to verified fix',
    },
  ];
}

export function buildRecommendationAccuracySummary(
  ledgerMap: Record<string, RecommendationLifecycleRecord>,
  records: UnifiedSkuRecord[],
  learningHistory: LearningRecord[],
  avgResolutionHours: number,
): RecommendationAccuracySummary {
  const ledger = Object.values(ledgerMap);
  const totalPresented = ledger.length;

  const acceptedOnly = ledger.filter((r) => r.status === 'accepted').length;
  const rejectedCount = ledger.filter((r) => r.status === 'rejected').length;
  const implementedOnly = ledger.filter((r) => r.status === 'implemented').length;
  const verifiedCount = ledger.filter((r) => r.status === 'verified').length;

  // Funnel cumulative counts: verified implies implemented & accepted; implemented implies accepted
  const implementedCount = implementedOnly + verifiedCount;
  const acceptedCount = acceptedOnly + implementedCount;
  const pendingDecisionCount = ledger.filter((r) => r.status === 'presented').length;

  const reviewedCount = acceptedCount + rejectedCount;
  const acceptanceRatePct =
    reviewedCount > 0 ? Math.round((acceptedCount / reviewedCount) * 100) : 0;
  const implementationRatePct =
    acceptedCount > 0 ? Math.round((implementedCount / acceptedCount) * 100) : 0;
  const verificationRatePct =
    implementedCount > 0 ? Math.round((verifiedCount / implementedCount) * 100) : 0;

  const verifiedEntries = ledger.filter((r) => r.status === 'verified');
  const predictedRecoveryOnVerified = verifiedEntries.reduce(
    (s, r) => s + r.predictedRecoverableMargin,
    0,
  );
  const verifiedRevenueRecoveredTotal = verifiedEntries.reduce(
    (s, r) => s + r.verifiedRevenueRecovered,
    0,
  );
  const revenueValidationAccuracyPct =
    predictedRecoveryOnVerified > 0
      ? Math.round((verifiedRevenueRecoveredTotal / predictedRecoveryOnVerified) * 100)
      : 0;

  const issueResolutionVerifiedCount = verifiedEntries.filter(
    (r) => r.issueValidationStatus === 'verified_fixed',
  ).length;
  const issueResolutionValidationRatePct =
    verifiedCount > 0 ? Math.round((issueResolutionVerifiedCount / verifiedCount) * 100) : 0;

  // Rejection Reasons Breakdown
  const reasonCounts = new Map<RejectionReason, number>();
  for (const r of ledger) {
    if (r.status === 'rejected' && r.rejectionReason) {
      reasonCounts.set(r.rejectionReason, (reasonCounts.get(r.rejectionReason) ?? 0) + 1);
    }
  }
  const rejectionReasons: RejectionReasonBreakdownItem[] = Array.from(reasonCounts.entries())
    .map(([reason, count]) => ({
      reason,
      label: REJECTION_REASON_LABELS[reason],
      count,
      sharePct: rejectedCount > 0 ? Math.round((count / rejectedCount) * 100) : 0,
    }))
    .sort((a, b) => b.count - a.count);

  // Historical Category & Channel Performance Rollup
  const groupMap = new Map<string, RecommendationLifecycleRecord[]>();
  for (const r of ledger) {
    const key = `${r.channel}::${r.category}`;
    const arr = groupMap.get(key) ?? [];
    arr.push(r);
    groupMap.set(key, arr);
  }

  const categoryPerformance: HistoricalCategoryPerformance[] = Array.from(groupMap.entries())
    .map(([key, items]) => {
      const sample = items[0];
      const catImplemented = items.filter(
        (i) => i.status === 'implemented' || i.status === 'verified',
      ).length;
      const catVerified = items.filter((i) => i.status === 'verified').length;
      const catAccepted =
        items.filter((i) => i.status === 'accepted').length + catImplemented;
      const catRejected = items.filter((i) => i.status === 'rejected').length;
      const catReviewed = catAccepted + catRejected;
      const catVerifiedItems = items.filter((i) => i.status === 'verified');
      const predTotal = catVerifiedItems.reduce((s, i) => s + i.predictedRecoverableMargin, 0);
      const actTotal = catVerifiedItems.reduce((s, i) => s + i.verifiedRevenueRecovered, 0);

      const adj = computeLearnedAdjustment(
        sample.channel,
        sample.category,
        ledger,
        learningHistory,
      );

      return {
        key,
        channel: sample.channel,
        category: sample.category,
        categoryLabel: ISSUE_CATEGORY_LABELS[sample.category] || sample.category,
        presented: items.length,
        accepted: catAccepted,
        rejected: catRejected,
        implemented: catImplemented,
        verified: catVerified,
        acceptanceRatePct: catReviewed > 0 ? Math.round((catAccepted / catReviewed) * 100) : 0,
        verificationRatePct:
          catImplemented > 0 ? Math.round((catVerified / catImplemented) * 100) : 0,
        predictedRecoveryTotal: predTotal,
        verifiedRecoveryTotal: actTotal,
        recoveryAccuracyPct: predTotal > 0 ? Math.round((actTotal / predTotal) * 100) : 0,
        learnedPriorityMultiplier: adj.multiplier,
        adjustmentNote: adj.adjustmentNote,
      };
    })
    .sort((a, b) => b.presented - a.presented || b.verifiedRecoveryTotal - a.verifiedRecoveryTotal);

  const benchmarks = buildIndustryBenchmarks(
    records,
    acceptanceRatePct,
    reviewedCount,
    avgResolutionHours,
    verifiedCount,
  );

  const continuousImprovementSummary =
    reviewedCount === 0 && verifiedCount === 0
      ? 'Validation engine armed. Accept, reject, implement, or verify recommendations to train confidence and priority weights.'
      : `${acceptanceRatePct}% acceptance across ${reviewedCount} reviewed (${verifiedCount} verified, ${revenueValidationAccuracyPct || 0}% recovery realization). Priority weights dynamically adjusted across ${categoryPerformance.filter((c) => c.learnedPriorityMultiplier !== 1).length} rule group(s).`;

  return {
    totalPresented,
    acceptedCount,
    rejectedCount,
    implementedCount,
    verifiedCount,
    pendingDecisionCount,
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
    continuousImprovementSummary,
  };
}
