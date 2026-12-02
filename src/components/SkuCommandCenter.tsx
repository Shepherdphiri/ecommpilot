import React from 'react';
import { X } from 'lucide-react';
import { calculateUnitEconomics } from '../engine/commercialSafety.ts';
import { MARKETPLACE_COMMAND_CENTERS } from '../engine/connectors.ts';
import {
  CurrencyCode,
  ExecutionDecision,
  UnifiedSkuRecord,
} from '../engine/types.ts';
import { SkuRevenueIntelligence } from '../engine/revenueIntelligence.ts';
import { formatMoney } from '../utils/format.ts';

interface SkuCommandCenterProps {
  record: UnifiedSkuRecord;
  intelligence: SkuRevenueIntelligence;
  records: UnifiedSkuRecord[];
  decisions: ExecutionDecision[];
  currency: CurrencyCode;
  onClose: () => void;
  onOpenChannelCenter: (channel: UnifiedSkuRecord['channel']) => void;
}

function displayScore(value: number | null): string {
  return value === null ? 'Insufficient data' : `${Math.round(value)}/100`;
}

export const SkuCommandCenter: React.FC<SkuCommandCenterProps> = ({
  record,
  intelligence,
  records,
  decisions,
  currency,
  onClose,
  onOpenChannelCenter,
}) => {
  const economics = calculateUnitEconomics(record);
  const marketplacePresence = records.filter((candidate) => candidate.sku === record.sku);
  const relatedDecisions = decisions.filter(
    (decision) => decision.sku === record.sku && decision.channel === record.channel,
  );
  const availableInventory = Math.max(
    0,
    record.stockOnHand + record.inboundStock - record.reservedStock,
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="sku-command-title"
    >
      <section className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
        <header className="flex items-start justify-between gap-4 border-b border-slate-200 px-5 py-4 sm:px-7">
          <div className="min-w-0">
            <div className="text-xs font-semibold uppercase tracking-wide text-blue-800">
              {MARKETPLACE_COMMAND_CENTERS[record.channel].name} · SKU command center
            </div>
            <h2 id="sku-command-title" className="mt-1 truncate text-xl font-bold text-slate-900">
              {record.title} <span className="font-medium text-slate-500">({record.sku})</span>
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close SKU command center"
            className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
          >
            <X className="h-5 w-5" />
          </button>
        </header>

        <div className="overflow-y-auto p-5 sm:p-7">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[
              ['30-day revenue run-rate', intelligence.estimatedRevenue30d],
              ['14-day revenue at risk', intelligence.revenueAtRisk14d],
              ['Potential recovery', intelligence.opportunityValue],
              ['Verified revenue recovered', intelligence.revenueRecovered],
            ].map(([label, amount]) => (
              <article key={String(label)} className="rounded-xl border border-slate-200 p-3.5">
                <div className="text-[11px] font-medium text-slate-500">{label}</div>
                <div className="mt-1 text-lg font-bold tabular-nums text-slate-900">
                  {amount === null
                    ? 'Insufficient data'
                    : label === '14-day revenue at risk' && amount === 0
                      ? 'No direct lost-sale estimate'
                      : formatMoney(Number(amount), currency)}
                </div>
              </article>
            ))}
          </div>

          <div className="mt-5 grid gap-5 lg:grid-cols-2">
            <section className="rounded-xl border border-slate-200 p-4">
              <h3 className="text-sm font-bold text-slate-900">Inventory &amp; sales</h3>
              <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 text-xs">
                <div><dt className="text-slate-500">Available stock</dt><dd className="mt-0.5 font-semibold text-slate-900">{availableInventory.toLocaleString()}</dd></div>
                <div><dt className="text-slate-500">Daily units sold</dt><dd className="mt-0.5 font-semibold text-slate-900">{record.hasOrdersData ? record.dailyVelocity.toLocaleString() : 'Insufficient data'}</dd></div>
                <div><dt className="text-slate-500">Days of cover</dt><dd className="mt-0.5 font-semibold text-slate-900">{intelligence.daysOfCover === null ? 'Insufficient data' : intelligence.daysOfCover > 365 ? '>365 days' : `${intelligence.daysOfCover.toFixed(1)} days`}</dd></div>
                <div><dt className="text-slate-500">Forecasted stockout</dt><dd className="mt-0.5 font-semibold text-slate-900">{intelligence.daysOfCover !== null && intelligence.daysOfCover > 365 ? 'Beyond 365-day forecast horizon' : intelligence.forecastedStockoutDate ?? 'Not forecastable'}</dd></div>
                <div><dt className="text-slate-500">Inbound / reserved</dt><dd className="mt-0.5 font-semibold text-slate-900">{record.inboundStock.toLocaleString()} / {record.reservedStock.toLocaleString()}</dd></div>
                <div><dt className="text-slate-500">Estimated daily revenue</dt><dd className="mt-0.5 font-semibold text-slate-900">{intelligence.dailyRevenueAverage === null ? 'Insufficient data' : formatMoney(intelligence.dailyRevenueAverage, currency)}</dd></div>
              </dl>
            </section>

            <section className="rounded-xl border border-slate-200 p-4">
              <h3 className="text-sm font-bold text-slate-900">Price &amp; listing health</h3>
              <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 text-xs">
                <div><dt className="text-slate-500">Current price</dt><dd className="mt-0.5 font-semibold text-slate-900">{record.hasPricingData ? formatMoney(record.sellingPrice, currency) : 'Insufficient data'}</dd></div>
                <div><dt className="text-slate-500">Unit cost</dt><dd className="mt-0.5 font-semibold text-slate-900">{record.unitCost > 0 ? formatMoney(record.unitCost, currency) : 'Missing cost'}</dd></div>
                <div><dt className="text-slate-500">Net unit margin</dt><dd className={`mt-0.5 font-semibold ${economics.isLossMaking ? 'text-red-700' : 'text-slate-900'}`}>{economics.hasValidCost ? `${economics.netMarginPct}%` : 'Missing cost'}</dd></div>
                <div><dt className="text-slate-500">Buy box reference</dt><dd className="mt-0.5 font-semibold text-slate-900">{record.buyBoxPrice === null ? 'Not available' : formatMoney(record.buyBoxPrice, currency)}</dd></div>
                <div><dt className="text-slate-500">Listing status</dt><dd className="mt-0.5 font-semibold capitalize text-slate-900">{record.listingStatus.replaceAll('_', ' ')}</dd></div>
                <div><dt className="text-slate-500">Attribute completion</dt><dd className="mt-0.5 font-semibold text-slate-900">{record.hasListingQualityData ? `${record.attributeCompletionPct}%` : 'Insufficient data'}</dd></div>
              </dl>
            </section>
          </div>

          <section className="mt-5 rounded-xl border border-slate-200 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-slate-900">Risk scores</h3>
              <span className="text-xs font-semibold text-slate-700">
                Overall health: {displayScore(intelligence.merchantHealthScore)} · {intelligence.healthCoveragePct}% data coverage
              </span>
            </div>
            <div className="mt-3 grid grid-cols-2 gap-3 text-xs sm:grid-cols-5">
              {Object.entries(intelligence.healthFactors).map(([factor, score]) => (
                <div key={factor} className="rounded-lg bg-slate-50 p-3">
                  <div className="capitalize text-slate-500">{factor}</div>
                  <div className="mt-1 font-bold text-slate-900">{displayScore(score)}</div>
                </div>
              ))}
            </div>
          </section>

          <section className="mt-5 rounded-xl border border-slate-200 p-4">
            <h3 className="text-sm font-bold text-slate-900">Marketplace presence</h3>
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              {marketplacePresence.map((presence) => (
                <article key={`${presence.channel}:${presence.sku}`} className="flex items-center justify-between gap-3 rounded-lg bg-slate-50 p-3">
                  <div>
                    <div className="text-xs font-semibold text-slate-900">{MARKETPLACE_COMMAND_CENTERS[presence.channel].name}</div>
                    <div className="mt-0.5 text-[11px] text-slate-600">
                      Stock {presence.hasInventoryData ? presence.stockOnHand.toLocaleString() : '—'} · Price {presence.hasPricingData ? formatMoney(presence.sellingPrice, currency) : '—'}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onOpenChannelCenter(presence.channel)}
                    className="shrink-0 text-xs font-semibold text-blue-800 hover:underline"
                  >
                    Open
                  </button>
                </article>
              ))}
            </div>
          </section>

          <section className="mt-5 rounded-xl border border-slate-200 p-4">
            <h3 className="text-sm font-bold text-slate-900">Open recommendations</h3>
            {relatedDecisions.length === 0 ? (
              <p className="mt-2 text-xs text-slate-600">No open recommendation is attached to this SKU.</p>
            ) : (
              <ul className="mt-3 space-y-3">
                {relatedDecisions.map((decision) => (
                  <li key={decision.id} className="border-l-2 border-blue-600 pl-3">
                    <div className="text-xs font-semibold text-slate-900">
                      {decision.severity.toUpperCase()} · {decision.issue}
                    </div>
                    <p className="mt-1 text-xs text-slate-700">{decision.whatMustBeDone}</p>
                    <div className="mt-1 text-[11px] text-red-700">
                      {decision.category === 'aged_storage'
                        ? `Estimated storage fees: ${formatMoney(decision.storageFeeExposure, currency)}/month`
                        : `14-day revenue risk: ${formatMoney(decision.estimatedRevenueAtRisk, currency)}`}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <p className="mt-4 text-[11px] text-slate-500">
            Revenue run-rates use imported daily sales velocity and current price. Stockout dates
            assume current velocity and available stock; they are estimates, not supplier-confirmed dates.
          </p>
        </div>
      </section>
    </div>
  );
};
