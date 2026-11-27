import React, { useMemo, useState } from 'react';
import { Printer } from 'lucide-react';
import {
  filterDecisionsForRolePack,
  ROLE_ACTION_PACKS,
} from '../engine/actionPacks.ts';
import { MARKETPLACE_COMMAND_CENTERS } from '../engine/connectors.ts';
import { RoleActionPackId, WarRoomSnapshot } from '../engine/types.ts';
import { formatCompactDate, formatMoney } from '../utils/format.ts';

interface PrintablePdfViewProps {
  snapshot: WarRoomSnapshot;
  onArchivePdfReport?: (rolePack: RoleActionPackId) => Promise<void>;
}

export const PrintablePdfView: React.FC<PrintablePdfViewProps> = ({ snapshot, onArchivePdfReport }) => {
  const [selectedPack, setSelectedPack] = useState<RoleActionPackId>('all');

  const {
    currency,
    revenueAtRisk,
    netMarginRisk14d,
    revenueRecoverable,
    workingCapitalTrapped,
    storageFeeExposure,
    returnCostExposure,
    criticalIssuesCount,
    tasksDueTodayCount,
    overdueTasksCount,
    revenueRecoveredThisMonth,
    operationalPerformanceScore,
    decisions,
    tasks,
    learningHistory,
    marketplaceStats,
    ceoSummary,
    monthlyImpact,
  } = snapshot;

  const packMeta = ROLE_ACTION_PACKS.find((p) => p.id === selectedPack) || ROLE_ACTION_PACKS[0];
  const scopedDecisions = useMemo(
    () => filterDecisionsForRolePack(decisions, selectedPack),
    [decisions, selectedPack],
  );

  return (
    <div className="space-y-6">
      <div className="space-y-3 rounded-xl border border-slate-200 bg-white px-6 py-4 print:hidden">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Printable Operations Execution Packet
            </h2>
            <p className="text-xs text-slate-500">
              {packMeta.summary}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              if (onArchivePdfReport) void onArchivePdfReport(selectedPack).catch(() => {});
              window.print();
            }}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-blue-800 whitespace-nowrap"
          >
            <Printer className="h-4 w-4" />
            Print / Save as PDF
          </button>
        </div>

        {/* Phase 7: Role-Specific Daily Action Pack Selector */}
        <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
          <span className="text-xs font-semibold text-slate-600 mr-1">Action Pack:</span>
          {ROLE_ACTION_PACKS.map((pack) => (
            <button
              key={pack.id}
              type="button"
              onClick={() => setSelectedPack(pack.id)}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                selectedPack === pack.id
                  ? 'bg-slate-900 text-white'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              {pack.label}
            </button>
          ))}
        </div>
      </div>

      <article className="mx-auto max-w-[920px] rounded-xl border border-slate-200 bg-white p-10 text-slate-900 print:max-w-none print:rounded-none print:border-0 print:p-0">
        <header className="flex items-start justify-between border-b-2 border-slate-900 pb-5">
          <div>
            <div className="text-xs font-semibold tracking-wider text-slate-500">
              ECOMPILOT · {packMeta.label.toUpperCase()}
            </div>
            <h1 className="mt-1 text-2xl font-bold text-slate-900">{snapshot.merchantName}</h1>
            <p className="mt-1 text-xs text-slate-600">
              Source: {snapshot.sourceLabel} · Ops Score: {operationalPerformanceScore}/100
            </p>
          </div>
          <div className="text-right text-xs text-slate-600">
            <div className="font-semibold text-slate-900">{packMeta.label}</div>
            <div className="mt-0.5 tabular-nums">{formatCompactDate(snapshot.generatedAt)}</div>
            <div className="mt-0.5 tabular-nums">
              {tasksDueTodayCount} due today · {overdueTasksCount} overdue
            </div>
          </div>
        </header>

        {/* Section 1: Separated Financial Outcomes */}
        <section className="mt-6 print-avoid-break">
          <h2 className="text-sm font-bold text-slate-900">
            1. Standardized Financial Exposure &amp; Recovery Summary
          </h2>
          <div className="mt-3 grid grid-cols-3 gap-4 border border-slate-300 p-4 tabular-nums">
            <div>
              <div className="text-xs text-slate-500">14d Revenue At Risk</div>
              <div className="mt-1 text-lg font-bold text-slate-900">
                {formatMoney(revenueAtRisk, currency)}
              </div>
              <div className="text-[11px] text-slate-600">{criticalIssuesCount} critical issues</div>
            </div>
            <div>
              <div className="text-xs text-slate-500">14d Net Margin Risk</div>
              <div className="mt-1 text-lg font-bold text-red-700">
                {formatMoney(netMarginRisk14d, currency)}
              </div>
              <div className="text-[11px] text-slate-600">SKU-deduplicated 14d net margin</div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Recoverable Margin (14d)</div>
              <div className="mt-1 text-lg font-bold text-blue-800">
                {formatMoney(revenueRecoverable, currency)}
              </div>
              <div className="text-[11px] text-slate-600">Commercial safety verified</div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Working Capital Trapped</div>
              <div className="mt-1 text-base font-bold text-amber-700">
                {formatMoney(workingCapitalTrapped, currency)}
              </div>
              <div className="text-[11px] text-slate-600">Excess &gt;90d inventory cost</div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Storage Fee Exposure (/mo)</div>
              <div className="mt-1 text-base font-bold text-slate-900">
                {formatMoney(storageFeeExposure, currency)}
              </div>
              <div className="text-[11px] text-slate-600">Aged stock &gt;150d penalty</div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Return Cost Exposure (14d)</div>
              <div className="mt-1 text-base font-bold text-red-700">
                {formatMoney(returnCostExposure, currency)}
              </div>
              <div className="text-[11px] text-slate-600">
                Recovered this month: {formatMoney(revenueRecoveredThisMonth, currency)}
              </div>
            </div>
          </div>

          <div className="mt-3 text-xs text-slate-700">
            <span className="font-semibold text-slate-900">Most Problematic Marketplace:</span>{' '}
            {ceoSummary.mostProblematicMarketplace} ·{' '}
            <span className="font-semibold text-slate-900">Fastest Resolving Team:</span>{' '}
            {ceoSummary.fastestResolvingTeam} ·{' '}
            <span className="font-semibold text-slate-900">Resolution Rate:</span>{' '}
            {monthlyImpact.resolutionRatePct}%
          </div>
        </section>

        {/* Section 2: Role-Specific Decisions or Executive Financial Breakdown */}
        {selectedPack === 'Executive' ? (
          <section className="mt-7 print-avoid-break">
            <h2 className="text-sm font-bold text-slate-900">
              2. Executive Marketplace Financial Outcomes
            </h2>
            <table className="mt-2.5 w-full border-collapse border border-slate-300 text-left text-xs">
              <thead>
                <tr className="border-b border-slate-300 bg-slate-100 text-slate-700">
                  <th className="px-3 py-2 font-semibold">Marketplace</th>
                  <th className="px-3 py-2 text-right font-semibold">Open Issues</th>
                  <th className="px-3 py-2 text-right font-semibold">Critical</th>
                  <th className="px-3 py-2 text-right font-semibold">14d Revenue At Risk</th>
                  <th className="px-3 py-2 text-right font-semibold">Recoverable Margin</th>
                  <th className="px-3 py-2 text-right font-semibold">Verified Recovered</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 tabular-nums">
                {marketplaceStats.map((ms) => (
                  <tr key={ms.channel}>
                    <td className="px-3 py-2 font-bold text-slate-900">{ms.name}</td>
                    <td className="px-3 py-2 text-right">{ms.openIssues}</td>
                    <td className="px-3 py-2 text-right text-red-700 font-semibold">{ms.criticalIssues}</td>
                    <td className="px-3 py-2 text-right text-red-700 font-semibold">
                      {formatMoney(ms.revenueAtRisk, currency)}
                    </td>
                    <td className="px-3 py-2 text-right text-blue-800 font-bold">
                      {formatMoney(ms.recoverableRevenue, currency)}
                    </td>
                    <td className="px-3 py-2 text-right text-emerald-800 font-bold">
                      {formatMoney(ms.recoveredRevenue, currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        ) : (
          <section className="mt-7">
            <h2 className="text-sm font-bold text-slate-900">
              2. {packMeta.label} — Prioritized Actions ({scopedDecisions.length})
            </h2>
            <table className="mt-2.5 w-full border-collapse border border-slate-300 text-left text-xs">
              <thead>
                <tr className="border-b border-slate-300 bg-slate-100 text-slate-700">
                  <th className="px-3 py-2 font-semibold">#</th>
                  <th className="px-3 py-2 font-semibold">Issue &amp; Channel</th>
                  <th className="px-3 py-2 font-semibold">Data, Calculation &amp; Required Action</th>
                  <th className="px-3 py-2 font-semibold">Owner &amp; Due</th>
                  <th className="px-3 py-2 text-right font-semibold">14d Margin Risk / Rec.</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {scopedDecisions.map((d) => (
                  <tr key={d.id} className="align-top print-avoid-break">
                    <td className="px-3 py-2 font-bold tabular-nums">
                      {d.priorityRank}
                      <div className="text-[10px] uppercase text-red-700">{d.severity}</div>
                    </td>
                    <td className="px-3 py-2">
                      <div className="font-bold text-slate-900">{d.issue}</div>
                      <div className="text-slate-600">
                        {d.productTitle} ({MARKETPLACE_COMMAND_CENTERS[d.channel].shortName})
                      </div>
                    </td>
                    <td className="px-3 py-2 space-y-1">
                      <div className="text-[11px] text-slate-600">
                        <span className="font-semibold text-slate-800">Data &amp; Rule:</span> {d.trustAudit.ruleTriggered}
                      </div>
                      <div className="text-[11px] text-slate-600">
                        <span className="font-semibold text-slate-800">Math:</span> {d.trustAudit.calculation}
                      </div>
                      <div className="font-semibold text-slate-900">{d.whatMustBeDone}</div>
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      <div className="font-semibold">{d.whoShouldDoIt}</div>
                      <div className="text-slate-600 tabular-nums">{d.whenItShouldBeDone}</div>
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">
                      <div className="font-bold text-red-700">
                        {formatMoney(d.estimatedNetMarginRisk14d, currency)}
                      </div>
                      <div className="text-blue-800">
                        {formatMoney(d.estimatedRecoverableMargin, currency)} ({d.confidenceScore}%)
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}

        {/* Section 3: Historical Learning Ledger */}
        <section className="mt-7 print-avoid-break">
          <h2 className="text-sm font-bold text-slate-900">
            3. Verified Resolution &amp; Recovery Ledger ({learningHistory.length})
          </h2>
          {learningHistory.length === 0 ? (
            <p className="mt-2 text-xs text-slate-500">
              No verified resolutions logged yet. Resolve tasks in the Resolution Center to populate real outcome history.
            </p>
          ) : (
            <table className="mt-2.5 w-full border-collapse border border-slate-300 text-left text-xs">
              <thead>
                <tr className="border-b border-slate-300 bg-slate-100 text-slate-700">
                  <th className="px-3 py-2 font-semibold">Resolved Issue</th>
                  <th className="px-3 py-2 font-semibold">Marketplace &amp; Team</th>
                  <th className="px-3 py-2 font-semibold">Resolve Time</th>
                  <th className="px-3 py-2 text-right font-semibold">Recovered</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {learningHistory.map((l) => (
                  <tr key={l.id}>
                    <td className="px-3 py-2 font-semibold text-slate-900">
                      {l.issueType} — {l.productTitle}
                    </td>
                    <td className="px-3 py-2">
                      {MARKETPLACE_COMMAND_CENTERS[l.marketplace].shortName} · {l.assignedTeam}
                    </td>
                    <td className="px-3 py-2 tabular-nums">{l.timeToResolveLabel}</td>
                    <td className="px-3 py-2 text-right font-bold tabular-nums text-emerald-800">
                      {formatMoney(l.recoveredRevenue, currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <footer className="mt-6 border-t border-slate-200 pt-3 text-[11px] text-slate-500">
          Total active tasks tracked: {tasks.length} · Generated by EcomPilot Commercial Trust Engine
        </footer>
      </article>
    </div>
  );
};
