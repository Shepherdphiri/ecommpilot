export function estimateAgedStorageExposure(storageFeeMonthly: number): {
  revenueRisk14d: number;
  marginRisk14d: number;
  recoverableMargin14d: number;
} {
  const marginRisk14d = Math.round(Math.max(0, storageFeeMonthly) * 14 / 30);
  return {
    revenueRisk14d: 0,
    marginRisk14d,
    recoverableMargin14d: Math.round(marginRisk14d * 0.72),
  };
}
