import React, { useEffect, useMemo, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import {
  filterDecisionsForRolePack,
  ROLE_ACTION_PACKS,
} from '../engine/actionPacks.ts';
import { MARKETPLACE_COMMAND_CENTERS } from '../engine/connectors.ts';
import { RoleActionPackId, WarRoomSnapshot } from '../engine/types.ts';
import { formatCompactDate, formatMoney } from '../utils/format.ts';

interface EmailViewProps {
  snapshot: WarRoomSnapshot;
  defaultRecipientEmail?: string;
  onSaveDailyBrief?: (rolePack: RoleActionPackId, recipientEmail: string) => Promise<void>;
}

export const EmailView: React.FC<EmailViewProps> = ({
  snapshot,
  defaultRecipientEmail = '',
  onSaveDailyBrief,
}) => {
  const [recipientEmail, setRecipientEmail] = useState(defaultRecipientEmail);
  const [sendSchedule, setSendSchedule] = useState('06:30 Local Time');
  const [selectedPack, setSelectedPack] = useState<RoleActionPackId>('all');
  const [copiedMode, setCopiedMode] = useState<'html' | 'text' | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);

  useEffect(() => {
    if (!recipientEmail && defaultRecipientEmail) {
      setRecipientEmail(defaultRecipientEmail);
    }
  }, [defaultRecipientEmail, recipientEmail]);

  const {
    currency,
    revenueAtRisk,
    netMarginRisk14d,
    revenueRecoverable,
    workingCapitalTrapped,
    storageFeeExposure,
    returnCostExposure,
    revenueRecoveredThisMonth,
    criticalIssuesCount,
    tasksDueTodayCount,
    overdueTasksCount,
    mostImportantAction,
    decisions,
    learningHistory,
    marketplaceStats,
    ceoSummary,
  } = snapshot;

  const packMeta = ROLE_ACTION_PACKS.find((p) => p.id === selectedPack) || ROLE_ACTION_PACKS[0];
  const scopedDecisions = useMemo(
    () => filterDecisionsForRolePack(decisions, selectedPack),
    [decisions, selectedPack],
  );
  const recentLearnings = useMemo(() => learningHistory.slice(0, 5), [learningHistory]);

  const emailSubject =
    selectedPack === 'Executive'
      ? `[EcomPilot Executive Financial Pack] ${formatMoney(netMarginRisk14d, currency)} 14d Margin Risk · ${formatMoney(revenueRecoverable, currency)} Recoverable`
      : `[EcomPilot ${packMeta.label}] ${scopedDecisions.length} Priority Actions · ${formatMoney(
          scopedDecisions.reduce((s, d) => s + d.estimatedRecoverableMargin, 0),
          currency,
        )} Recoverable Margin`;

  const plainTextEmail = useMemo(() => {
    const lines = [
      `Subject: ${emailSubject}`,
      `To: ${recipientEmail}`,
      `Date: ${formatCompactDate(snapshot.generatedAt)}`,
      `Action Pack: ${packMeta.label}`,
      '',
      `OPERATIONS BRIEF — ${snapshot.merchantName.toUpperCase()}`,
      '',
      `14d Revenue At Risk: ${formatMoney(revenueAtRisk, currency)}`,
      `14d Net Margin Risk: ${formatMoney(netMarginRisk14d, currency)}`,
      `Recoverable Margin (14d): ${formatMoney(revenueRecoverable, currency)}`,
      `Working Capital Trapped: ${formatMoney(workingCapitalTrapped, currency)}`,
      `Storage Fee Exposure: ${formatMoney(storageFeeExposure, currency)}/mo`,
      `Return Cost Exposure (14d): ${formatMoney(returnCostExposure, currency)}`,
      `Verified Monthly Recovery: ${formatMoney(revenueRecoveredThisMonth, currency)}`,
      '',
    ];

    if (selectedPack === 'Executive') {
      lines.push('CHANNEL FINANCIAL OUTCOMES:');
      marketplaceStats.forEach((ms) => {
        lines.push(
          `- ${ms.name}: ${formatMoney(ms.revenueAtRisk, currency)} 14d Revenue Risk | ${formatMoney(ms.recoverableRevenue, currency)} Recoverable Margin (${ms.openIssues} issues)`,
        );
      });
    } else {
      if (selectedPack === 'all' && mostImportantAction) {
        lines.push(
          `MOST IMPORTANT ACTION: ${mostImportantAction.headline} (Expected Margin Recovery: ${formatMoney(mostImportantAction.expectedRecovery, currency)})`,
          '',
        );
      }
      lines.push(`${packMeta.label.toUpperCase()} (${scopedDecisions.length} TASKS):`);
      scopedDecisions.forEach((d) => {
        lines.push(
          `[${d.severity.toUpperCase()}] ${d.issue} — ${d.productTitle} (${MARKETPLACE_COMMAND_CENTERS[d.channel].shortName})\n   Data Used: ${d.trustAudit.dataUsed}\n   Rule: ${d.trustAudit.ruleTriggered}\n   Calculation: ${d.trustAudit.calculation}\n   Action: ${d.whatMustBeDone}\n   Owner: ${d.whoShouldDoIt} | Due: ${d.whenItShouldBeDone}`,
        );
      });
    }

    return lines.join('\n');
  }, [
    currency,
    emailSubject,
    marketplaceStats,
    mostImportantAction,
    netMarginRisk14d,
    packMeta.label,
    recipientEmail,
    returnCostExposure,
    revenueAtRisk,
    revenueRecoverable,
    revenueRecoveredThisMonth,
    scopedDecisions,
    selectedPack,
    snapshot.generatedAt,
    snapshot.merchantName,
    storageFeeExposure,
    workingCapitalTrapped,
  ]);

  const handleCopyPlain = async () => {
    setCopyError(null);
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error('Clipboard access is unavailable in this browser context.');
      }
      await navigator.clipboard.writeText(plainTextEmail);
      setCopiedMode('text');
      setTimeout(() => setCopiedMode(null), 1800);
      if (onSaveDailyBrief) void onSaveDailyBrief(selectedPack, recipientEmail).catch(() => {});
    } catch (err) {
      setCopyError(err instanceof Error ? err.message : 'Unable to copy brief to clipboard.');
    }
  };

  const handleCopyHtml = async () => {
    setCopyError(null);
    const el = document.getElementById('ecompilot-ops-email-body');
    if (!el) return;
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error('Clipboard access is unavailable in this browser context.');
      }
      await navigator.clipboard.writeText(el.innerHTML);
      setCopiedMode('html');
      setTimeout(() => setCopiedMode(null), 1800);
      if (onSaveDailyBrief) void onSaveDailyBrief(selectedPack, recipientEmail).catch(() => {});
    } catch (err) {
      setCopyError(err instanceof Error ? err.message : 'Unable to copy HTML brief to clipboard.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="space-y-4 rounded-xl border border-slate-200 bg-white px-6 py-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-4">
            <div>
              <label htmlFor="email-recipient" className="block text-[11px] font-medium text-slate-500">
                Recipient Inbox
              </label>
              <input
                id="email-recipient"
                type="email"
                placeholder="ops@yourcompany.com"
                value={recipientEmail}
                onChange={(e) => setRecipientEmail(e.target.value)}
                className="mt-0.5 w-60 rounded-md border border-slate-200 px-2.5 py-1 text-xs text-slate-900 focus:border-blue-700 focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="email-cadence" className="block text-[11px] font-medium text-slate-500">
                Daily Dispatch
              </label>
              <select
                id="email-cadence"
                value={sendSchedule}
                onChange={(e) => setSendSchedule(e.target.value)}
                className="mt-0.5 rounded-md border border-slate-200 px-2.5 py-1 text-xs text-slate-900 focus:border-blue-700 focus:outline-none"
              >
                <option>06:30 Local Time</option>
                <option>07:00 Local Time</option>
                <option>08:00 Local Time</option>
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleCopyPlain}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              {copiedMode === 'text' ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
              {copiedMode === 'text' ? 'Copied Text' : 'Copy Plain Text'}
            </button>
            <button
              type="button"
              onClick={handleCopyHtml}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap"
            >
              {copiedMode === 'html' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copiedMode === 'html' ? 'Copied HTML' : 'Copy Email HTML'}
            </button>
          </div>
        </div>

        {/* Phase 7: Role-Specific Daily Action Pack Selector */}
        <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
          <span className="text-xs font-semibold text-slate-600 mr-1">Daily Action Pack:</span>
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
        {copyError && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
            {copyError}
          </div>
        )}
      </div>

      <div className="mx-auto max-w-3xl overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div className="border-b border-slate-200 bg-slate-50 px-8 py-5 space-y-2 text-xs">
          <div className="flex items-baseline gap-3">
            <span className="w-16 shrink-0 font-medium text-slate-500">From</span>
            <span className="font-medium text-slate-900">EcomPilot Operations &lt;ops@ecompilot.ai&gt;</span>
          </div>
          <div className="flex items-baseline gap-3">
            <span className="w-16 shrink-0 font-medium text-slate-500">To</span>
            <span className="text-slate-900">{recipientEmail}</span>
          </div>
          <div className="flex items-baseline gap-3">
            <span className="w-16 shrink-0 font-medium text-slate-500">Schedule</span>
            <span className="text-slate-600">
              {sendSchedule} · {formatCompactDate(snapshot.generatedAt)} · {packMeta.label}
            </span>
          </div>
          <div className="flex items-baseline gap-3 pt-1">
            <span className="w-16 shrink-0 font-medium text-slate-500">Subject</span>
            <span className="text-sm font-bold text-slate-900">{emailSubject}</span>
          </div>
        </div>

        <div id="ecompilot-ops-email-body" className="px-8 py-8 space-y-7 text-slate-900">
          <div className="border-b border-slate-200 pb-6">
            <div className="text-xs font-semibold tracking-wide text-blue-700">
              ECOMPILOT · {packMeta.label.toUpperCase()}
            </div>
            <h2 className="mt-2 text-xl font-bold text-slate-900">
              {snapshot.merchantName} — {packMeta.label}
            </h2>
            <p className="mt-1 text-xs text-slate-600">{packMeta.summary}</p>
            {selectedPack === 'all' && mostImportantAction && (
              <p className="mt-2.5 text-sm text-slate-800">
                <span className="font-bold text-red-700">Most Important Action:</span>{' '}
                {mostImportantAction.headline} — Expected Margin Recovery:{' '}
                <span className="font-bold text-emerald-700">
                  {formatMoney(mostImportantAction.expectedRecovery, currency)}
                </span>
              </p>
            )}
          </div>

          {/* Separated Financial Exposure Strip */}
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 border-b border-slate-200 pb-6 tabular-nums">
            <div>
              <div className="text-xs text-slate-500">14d Revenue At Risk</div>
              <div className="mt-1 text-lg font-bold text-slate-900">
                {formatMoney(revenueAtRisk, currency)}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">14d Net Margin Risk</div>
              <div className="mt-1 text-lg font-bold text-red-700">
                {formatMoney(netMarginRisk14d, currency)}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Recoverable Margin (14d)</div>
              <div className="mt-1 text-lg font-bold text-blue-800">
                {formatMoney(revenueRecoverable, currency)}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Working Capital Trapped</div>
              <div className="mt-1 text-base font-bold text-amber-700">
                {formatMoney(workingCapitalTrapped, currency)}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Storage Fee Exposure (/mo)</div>
              <div className="mt-1 text-base font-bold text-slate-900">
                {formatMoney(storageFeeExposure, currency)}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Return Cost Exposure (14d)</div>
              <div className="mt-1 text-base font-bold text-red-700">
                {formatMoney(returnCostExposure, currency)}
              </div>
            </div>
          </div>

          {selectedPack === 'Executive' ? (
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Executive Financial Outcomes by Marketplace
              </h3>
              <table className="mt-3 w-full border-collapse text-left text-xs">
                <thead className="border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="py-2 font-semibold">Marketplace</th>
                    <th className="py-2 text-right font-semibold">Open Issues</th>
                    <th className="py-2 text-right font-semibold">14d Revenue Risk</th>
                    <th className="py-2 text-right font-semibold">Recoverable Margin</th>
                    <th className="py-2 text-right font-semibold">Verified Recovered</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 tabular-nums">
                  {marketplaceStats.map((ms) => (
                    <tr key={ms.channel}>
                      <td className="py-2.5 font-semibold text-slate-900">{ms.name}</td>
                      <td className="py-2.5 text-right">{ms.openIssues}</td>
                      <td className="py-2.5 text-right text-red-700 font-semibold">
                        {formatMoney(ms.revenueAtRisk, currency)}
                      </td>
                      <td className="py-2.5 text-right text-blue-800 font-bold">
                        {formatMoney(ms.recoverableRevenue, currency)}
                      </td>
                      <td className="py-2.5 text-right text-emerald-700 font-bold">
                        {formatMoney(ms.recoveredRevenue, currency)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                {packMeta.label} — Assigned Decisions ({scopedDecisions.length})
              </h3>
              {scopedDecisions.length === 0 ? (
                <p className="mt-3 text-xs text-slate-500">
                  No open tasks assigned to this role pack.
                </p>
              ) : (
                <div className="mt-3 divide-y divide-slate-200 border-t border-b border-slate-200">
                  {scopedDecisions.map((d) => (
                    <div key={d.id} className="py-4 space-y-1.5">
                      <div className="flex items-baseline justify-between gap-4">
                        <div className="text-sm font-bold text-slate-900">
                          <span className={d.severity === 'critical' ? 'text-red-700' : 'text-amber-700'}>
                            [{d.severity.toUpperCase()}]
                          </span>{' '}
                          {d.issue} — {d.productTitle} ({MARKETPLACE_COMMAND_CENTERS[d.channel].shortName})
                        </div>
                        <div className="text-xs font-bold tabular-nums text-blue-800 whitespace-nowrap">
                          {formatMoney(d.estimatedRecoverableMargin, currency)} margin ({d.confidenceScore}%)
                        </div>
                      </div>
                      <div className="text-xs text-slate-700">
                        <span className="font-semibold">Data &amp; Rule:</span> {d.trustAudit.dataUsed} · {d.trustAudit.ruleTriggered}
                      </div>
                      <div className="text-xs text-slate-700">
                        <span className="font-semibold">Calculation:</span> {d.trustAudit.calculation}
                      </div>
                      <div className="text-xs font-semibold text-slate-900">
                        Action: {d.whatMustBeDone} · Owner: {d.whoShouldDoIt} · Due: {d.whenItShouldBeDone}
                      </div>
                      <div className="text-xs text-emerald-800">
                        If You Act: {d.trustAudit.ifAct}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="border-t border-slate-200 pt-5 text-xs text-slate-700 space-y-1.5">
            <div className="font-bold text-slate-900">Accountability &amp; Verified Recovery</div>
            <p>
              Critical Issues: {criticalIssuesCount} · Due Today: {tasksDueTodayCount} ({overdueTasksCount} overdue) · Verified Monthly Recovery: {formatMoney(revenueRecoveredThisMonth, currency)}
            </p>
            <p>Most problematic channel: {ceoSummary.mostProblematicMarketplace}</p>
            <p>Fastest resolving team: {ceoSummary.fastestResolvingTeam}</p>
            {recentLearnings.length > 0 && (
              <p>
                Verified recoveries:{' '}
                {recentLearnings
                  .map((l) => `${l.issueType} (${formatMoney(l.recoveredRevenue, currency)})`)
                  .join(' · ')}
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
