import React, { useState } from 'react';
import { ArrowRight, Loader2 } from 'lucide-react';
import { OperationsDirectorAnswer, WarRoomSnapshot } from '../engine/types.ts';
import { formatMoney } from '../utils/format.ts';

interface CeoMonthlyImpactViewProps {
  snapshot: WarRoomSnapshot;
  onAskDirector?: (question: string) => Promise<OperationsDirectorAnswer>;
  getAuthHeaders?: () => Record<string, string>;
}

const DIRECTOR_QUESTIONS = [
  'What should I focus on today?',
  'Which issues have the biggest commercial impact?',
  'What can generate the fastest revenue recovery?',
  'Why did revenue drop?',
  'How can I improve marketplace performance?',
];

export const CeoMonthlyImpactView: React.FC<CeoMonthlyImpactViewProps> = ({
  snapshot,
  onAskDirector,
  getAuthHeaders,
}) => {
  const { ceoSummary, monthlyImpact, currency } = snapshot;

  const [question, setQuestion] = useState(DIRECTOR_QUESTIONS[0]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [answer, setAnswer] = useState<OperationsDirectorAnswer | null>(null);

  const askDirector = async (q: string) => {
    setQuestion(q);
    setLoading(true);
    setError(null);
    try {
      if (onAskDirector) {
        const edgeAnswer = await onAskDirector(q);
        setAnswer(edgeAnswer);
        return;
      }
      const res = await fetch('/api/director/ask', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(getAuthHeaders ? getAuthHeaders() : {}),
        },
        body: JSON.stringify({ question: q }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          (data as { error?: string }).error || 'Operations Director could not process request.',
        );
      }
      setAnswer((data as { answer: OperationsDirectorAnswer }).answer);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach Operations Director.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-8">
      {/* 1. CEO MODE: 5 EXECUTIVE ANSWERS */}
      <section className="rounded-xl border border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-6 py-5">
          <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            CEO Mode
          </div>
          <h1 className="mt-1 text-2xl font-bold text-slate-900">
            Executive Protection, Recovery &amp; Team Accountability
          </h1>
        </div>

        <div className="grid grid-cols-1 divide-y divide-slate-200 md:grid-cols-5 md:divide-x md:divide-y-0">
          <div className="p-5">
            <div className="text-xs text-slate-500">How much revenue was protected?</div>
            <div className="mt-2 text-2xl font-bold tabular-nums text-slate-900">
              {formatMoney(ceoSummary.revenueProtected, currency)}
            </div>
            <div className="mt-1 text-xs text-slate-600">Total risk neutralized across resolved cases</div>
          </div>

          <div className="p-5">
            <div className="text-xs text-slate-500">How much revenue was recovered?</div>
            <div className="mt-2 text-2xl font-bold tabular-nums text-emerald-700">
              {formatMoney(ceoSummary.revenueRecoveredThisMonth, currency)}
            </div>
            <div className="mt-1 text-xs text-slate-600">Verified monthly recovery</div>
          </div>

          <div className="p-5">
            <div className="text-xs text-slate-500">Which marketplace causes the most problems?</div>
            <div className="mt-2 text-base font-bold text-red-700">
              {ceoSummary.mostProblematicMarketplace}
            </div>
            <div className="mt-1 text-xs text-slate-600">Highest active revenue exposure</div>
          </div>

          <div className="p-5">
            <div className="text-xs text-slate-500">Which team resolves issues fastest?</div>
            <div className="mt-2 text-base font-bold text-blue-800">
              {ceoSummary.fastestResolvingTeam}
            </div>
            <div className="mt-1 text-xs text-slate-600">Measured from detection to fixed</div>
          </div>

          <div className="p-5">
            <div className="text-xs text-slate-500">Most frequent operational weakness?</div>
            <div className="mt-2 text-base font-bold text-slate-900">
              {ceoSummary.mostFrequentWeakness}
            </div>
            <div className="mt-1 text-xs text-slate-600">Top recurring commercial risk</div>
          </div>
        </div>
      </section>

      {/* 2. MONTHLY IMPACT DASHBOARD */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-6">
        <div>
          <h2 className="text-lg font-bold text-slate-900">Monthly Operational Impact</h2>
          <p className="text-xs text-slate-500">
            Execution throughput, resolution velocity, top operational risks, and team accountability.
          </p>
        </div>

        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4 lg:grid-cols-8 border-b border-slate-200 pb-6 tabular-nums">
          <div>
            <div className="text-xs text-slate-500">Issues Detected</div>
            <div className="mt-1 text-2xl font-bold text-slate-900">{monthlyImpact.issuesDetected}</div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Issues Resolved</div>
            <div className="mt-1 text-2xl font-bold text-emerald-700">{monthlyImpact.issuesResolved}</div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Resolution Rate</div>
            <div className="mt-1 text-2xl font-bold text-slate-900">{monthlyImpact.resolutionRatePct}%</div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Avg Resolution Time</div>
            <div className="mt-1 text-2xl font-bold text-slate-900">{monthlyImpact.avgResolutionTimeHours}h</div>
          </div>
          <div>
            <div className="text-xs text-slate-500">14d Margin At Risk</div>
            <div className="mt-1 text-2xl font-bold text-red-700">
              {formatMoney(monthlyImpact.revenueAtRisk, currency)}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Revenue Recovered</div>
            <div className="mt-1 text-2xl font-bold text-emerald-700">
              {formatMoney(monthlyImpact.revenueRecovered, currency)}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Acceptance Rate</div>
            <div className="mt-1 text-2xl font-bold text-blue-800">
              {snapshot.recommendationAccuracy.acceptedCount +
                snapshot.recommendationAccuracy.rejectedCount >
              0
                ? `${snapshot.recommendationAccuracy.acceptanceRatePct}%`
                : '—'}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Recovery Accuracy</div>
            <div className="mt-1 text-2xl font-bold text-emerald-700">
              {snapshot.recommendationAccuracy.verifiedCount > 0
                ? `${snapshot.recommendationAccuracy.revenueValidationAccuracyPct}%`
                : '—'}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          {/* Top Operational Risks */}
          <div>
            <h3 className="text-sm font-bold text-slate-900">Top Operational Risks</h3>
            <table className="mt-3 w-full text-left text-xs">
              <thead className="border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="py-2 font-semibold">Risk Type</th>
                  <th className="py-2 text-right font-semibold">Active Count</th>
                  <th className="py-2 text-right font-semibold">14d Margin Risk</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {monthlyImpact.topOperationalRisks.map((r) => (
                  <tr key={r.label}>
                    <td className="py-2.5 font-medium text-slate-900">{r.label}</td>
                    <td className="py-2.5 text-right tabular-nums text-slate-700">{r.count}</td>
                    <td className="py-2.5 text-right font-bold tabular-nums text-red-700">
                      {formatMoney(r.revenueAtRisk, currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Top Team Performance */}
          <div>
            <h3 className="text-sm font-bold text-slate-900">Top Team Performance</h3>
            <table className="mt-3 w-full text-left text-xs">
              <thead className="border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="py-2 font-semibold">Owner Role</th>
                  <th className="py-2 text-right font-semibold">Open / Fixed</th>
                  <th className="py-2 text-right font-semibold">Avg Speed</th>
                  <th className="py-2 text-right font-semibold">Recovered</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {monthlyImpact.topTeamPerformance.map((team) => (
                  <tr key={team.team}>
                    <td className="py-2.5 font-medium text-slate-900">{team.team}</td>
                    <td className="py-2.5 text-right tabular-nums text-slate-700">
                      {team.openTasks} / {team.resolvedTasks}
                    </td>
                    <td className="py-2.5 text-right tabular-nums text-slate-700">
                      {team.avgResolutionHours > 0 ? `${team.avgResolutionHours}h` : '—'}
                    </td>
                    <td className="py-2.5 text-right font-bold tabular-nums text-emerald-700">
                      {formatMoney(team.recoveredRevenue, currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Benchmarking Engine & Industry Comparison Metrics */}
        <div className="border-t border-slate-200 pt-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Benchmarking Engine &amp; Industry Comparison Metrics
              </h3>
              <p className="text-xs text-slate-500">
                Live merchant operational performance compared against omnichannel retail benchmarks and top-quartile execution targets.
              </p>
            </div>
          </div>

          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="py-2 pr-3 font-semibold">Operational Benchmark</th>
                  <th className="py-2 px-3 text-right font-semibold">Your Performance</th>
                  <th className="py-2 px-3 text-right font-semibold">Industry Benchmark</th>
                  <th className="py-2 px-3 text-right font-semibold">Top Quartile</th>
                  <th className="py-2 px-3 text-right font-semibold">Variance</th>
                  <th className="py-2 pl-3 text-right font-semibold">Standing</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 tabular-nums">
                {snapshot.recommendationAccuracy.benchmarks.map((bm) => (
                  <tr key={bm.id}>
                    <td className="py-2.5 pr-3">
                      <div className="font-semibold text-slate-900">{bm.metric}</div>
                      <div className="text-[11px] text-slate-500">{bm.sourceNote}</div>
                    </td>
                    <td className="py-2.5 px-3 text-right font-bold text-slate-900 whitespace-nowrap">
                      {bm.merchantValue}
                    </td>
                    <td className="py-2.5 px-3 text-right text-slate-700 whitespace-nowrap">
                      {bm.industryBenchmark}
                    </td>
                    <td className="py-2.5 px-3 text-right text-slate-600 whitespace-nowrap">
                      {bm.topQuartileTarget}
                    </td>
                    <td className="py-2.5 px-3 text-right text-slate-700 whitespace-nowrap">
                      {bm.deltaLabel}
                    </td>
                    <td className="py-2.5 pl-3 text-right font-bold whitespace-nowrap">
                      <span
                        className={
                          bm.status === 'ahead'
                            ? 'text-emerald-700'
                            : bm.status === 'lagging'
                              ? 'text-red-700'
                              : 'text-amber-700'
                        }
                      >
                        {bm.status === 'ahead'
                          ? 'Ahead'
                          : bm.status === 'lagging'
                            ? 'Below Benchmark'
                            : 'On Track'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* 3. OPERATIONS DIRECTOR COMMAND CONSOLE */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
        <div>
          <h2 className="text-lg font-bold text-slate-900">
            Operations Director — Executive Decision Desk
          </h2>
          <p className="text-xs text-slate-600">
            Ask a direct commercial or operational question. Answers come with decisions, assigned owners, and expected recovery.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {DIRECTOR_QUESTIONS.map((q) => (
            <button
              key={q}
              type="button"
              onClick={() => askDirector(q)}
              disabled={loading}
              className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-800 transition-colors hover:border-blue-700 hover:bg-blue-50 hover:text-blue-900"
            >
              {q}
            </button>
          ))}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            askDirector(question);
          }}
          className="flex flex-wrap gap-3"
        >
          <input
            type="text"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Ask your Operations Director..."
            className="min-w-[260px] flex-1 rounded-lg border border-slate-300 px-3.5 py-2 text-sm text-slate-900 focus:border-blue-700 focus:outline-none"
          />
          <button
            type="submit"
            disabled={loading}
            className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-60 whitespace-nowrap"
          >
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowRight className="h-4 w-4" />}
            Get Operations Decision
          </button>
        </form>

        {error && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
            {error}
          </div>
        )}

        {answer && !loading && (
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-6 space-y-4">
            {answer.degradedMode && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
                <span className="font-semibold">Deterministic Mode:</span>{' '}
                {answer.degradedReason || 'AI synthesis is currently unavailable; showing deterministic live workspace telemetry.'}
              </div>
            )}
            <div>
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-semibold uppercase tracking-wide text-blue-800">
                  Operations Directive
                </div>
                <span className="text-[11px] font-medium text-slate-500">
                  {answer.sourceMode === 'deterministic' ? 'Deterministic Telemetry' : 'AI Executive Brief'}
                </span>
              </div>
              <h3 className="mt-1 text-lg font-bold text-slate-900">{answer.headlineDecision}</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-slate-700">{answer.directAnswer}</p>
            </div>

            <div className="border-t border-slate-200 pt-4">
              <div className="text-xs font-bold text-slate-900">Required Execution Sequence</div>
              <div className="mt-2.5 space-y-2">
                {answer.actionPlan.map((step) => (
                  <div
                    key={step.step}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-4 py-3 text-xs"
                  >
                    <div>
                      <span className="font-bold text-slate-900">
                        {step.step}. [{step.marketplace}]
                      </span>{' '}
                      <span className="text-slate-800">{step.action}</span>
                    </div>
                    <div className="flex items-center gap-4 shrink-0">
                      <span className="font-medium text-slate-600">{step.owner}</span>
                      <span className="font-bold tabular-nums text-emerald-700">
                        {step.expectedRecovery}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
