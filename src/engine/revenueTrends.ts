import { RevenueHistoryPoint } from './types.ts';

export interface RevenueWindowSummary {
  days: 7 | 30 | 90;
  currentRevenue: number;
  previousRevenue: number;
  currentUnits: number;
  previousUnits: number;
  currentReportingDays: number;
  previousReportingDays: number;
  revenueChangePct: number | null;
}

function shiftDate(date: string, offsetDays: number): string {
  const shifted = new Date(`${date}T00:00:00.000Z`);
  shifted.setUTCDate(shifted.getUTCDate() + offsetDays);
  return shifted.toISOString().slice(0, 10);
}

export function summarizeRevenueWindow(
  points: RevenueHistoryPoint[],
  asOfDate: string,
  days: 7 | 30 | 90,
): RevenueWindowSummary {
  const currentStart = shiftDate(asOfDate, -(days - 1));
  const previousEnd = shiftDate(currentStart, -1);
  const previousStart = shiftDate(previousEnd, -(days - 1));
  const current = points.filter(
    (point) => point.saleDate >= currentStart && point.saleDate <= asOfDate,
  );
  const previous = points.filter(
    (point) => point.saleDate >= previousStart && point.saleDate <= previousEnd,
  );
  const currentRevenue = current.reduce((sum, point) => sum + point.grossRevenue, 0);
  const previousRevenue = previous.reduce((sum, point) => sum + point.grossRevenue, 0);

  return {
    days,
    currentRevenue,
    previousRevenue,
    currentUnits: current.reduce((sum, point) => sum + point.unitsSold, 0),
    previousUnits: previous.reduce((sum, point) => sum + point.unitsSold, 0),
    currentReportingDays: current.length,
    previousReportingDays: previous.length,
    revenueChangePct:
      previousRevenue > 0
        ? ((currentRevenue - previousRevenue) / previousRevenue) * 100
        : null,
  };
}
