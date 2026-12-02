import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Check,
  CheckCircle2,
  ClipboardList,
  RotateCcw,
  ShieldCheck,
  ThumbsDown,
  ThumbsUp,
} from 'lucide-react';
import { List, RowComponentProps, useDynamicRowHeight } from 'react-window';
import { MARKETPLACE_COMMAND_CENTERS } from '../engine/connectors.ts';
import { buildRevenueIntelligence } from '../engine/revenueIntelligence.ts';
import { SkuCommandCenter } from './SkuCommandCenter.tsx';
import {
  ChannelId,
  CurrencyCode,
  ExecutionDecision,
  ExecutionTask,
  RecommendationLifecycleRecord,
  RejectionReason,
  RevenueHistoryPoint,
  WarRoomSnapshot,
} from '../engine/types.ts';
import { summarizeRevenueWindow } from '../engine/revenueTrends.ts';
import { REJECTION_REASON_LABELS } from '../engine/validationAndBenchmarks.ts';
import { formatCompactDate, formatMoney } from '../utils/format.ts';

interface OperationsWarRoomProps {
  snapshot: WarRoomSnapshot;
  onOpenResolution: (task: ExecutionTask) => void;
  onOpenChannelCenter: (channel: ChannelId) => void;
  onNavigate: (view: 'warroom' | 'channels' | 'tasks' | 'resolution' | 'ceo' | 'upload' | 'email' | 'pdf') => void;
  onRecommendationFeedback: (
    decisionId: string,
    payload: {
      outcome: 'accepted' | 'rejected' | 'implemented' | 'restore';
      rejectionReason?: RejectionReason;
      rejectionNote?: string;
    },
  ) => Promise<void>;
  onLoadRevenueHistory?: () => Promise<RevenueHistoryPoint[]>;
  canWriteOperations?: boolean;
}

const REJECTION_OPTIONS = Object.entries(REJECTION_REASON_LABELS) as [RejectionReason, string][];
const VIRTUALIZE_THRESHOLD = 40;

function formatLongDayCounts(value: string): string {
  return value.replace(/\b(\d+(?:\.\d+)?)\s*(?:d|days?)\b/gi, (match, rawDays: string) =>
    Number(rawDays) > 365 ? '>365 days' : match,
  );
}

interface DecisionCardProps {
  dec: ExecutionDecision;
  linkedTask?: ExecutionTask;
  currency: CurrencyCode;
  todayDate: string;
  canWriteOperations: boolean;
  rejectingId: string | null;
  rejectionReason: RejectionReason;
  rejectionNote: string;
  submittingId: string | null;
  onSetRejectingId: (id: string | null) => void;
  onSetRejectionReason: (reason: RejectionReason) => void;
  onSetRejectionNote: (note: string) => void;
  onSubmitFeedback: (
    decisionId: string,
    payload: {
      outcome: 'accepted' | 'rejected' | 'implemented' | 'restore';
      rejectionReason?: RejectionReason;
      rejectionNote?: string;
    },
  ) => Promise<void>;
  onNavigate: (view: 'warroom' | 'channels' | 'tasks' | 'resolution' | 'ceo' | 'upload' | 'email' | 'pdf') => void;
  onOpenResolution: (task: ExecutionTask) => void;
}

const DecisionCard: React.FC<DecisionCardProps> = ({
  dec,
  linkedTask,
  currency,
  todayDate,
  canWriteOperations,
  rejectingId,
  rejectionReason,
  rejectionNote,
  submittingId,
  onSetRejectingId,
  onSetRejectionReason,
  onSetRejectionNote,
  onSubmitFeedback,
  onNavigate,
  onOpenResolution,
}) => (
  <article className="rounded-xl border border-slate-200 bg-white p-6">
    <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4">
      <div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span
            className={`font-bold uppercase tracking-wide ${
              dec.severity === 'critical'
                ? 'text-red-700'
                : dec.severity === 'high'
                  ? 'text-amber-700'
                  : 'text-slate-700'
            }`}
          >
            {dec.severity}
          </span>
          <span className="text-slate-300" aria-hidden="true">·</span>
          <span className="font-semibold text-slate-800">
            #{dec.priorityRank} Priority
          </span>
          <span className="text-slate-300" aria-hidden="true">·</span>
          <span className="font-medium text-slate-700">
            {MARKETPLACE_COMMAND_CENTERS[dec.channel].name}
          </span>
          <span className="text-slate-300" aria-hidden="true">·</span>
          <span className="tabular-nums text-slate-500">{dec.sku}</span>
          {dec.unitEconomics?.hasValidCost === false && (
            <>
              <span className="text-slate-300" aria-hidden="true">·</span>
              <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold text-amber-800">
                Missing Cost Data
              </span>
            </>
          )}
        </div>

        <h3 className="mt-1.5 text-lg font-bold text-slate-900">
          {dec.issue} — {dec.productTitle}
        </h3>
      </div>

      {/* Revenue Recovery Engine Strip */}
      <div className="flex flex-wrap items-center gap-6 shrink-0">
        <div className="text-right">
          <div className="text-[11px] text-slate-500">14d Revenue At Risk</div>
          <div className="text-base font-bold tabular-nums text-slate-900">
            {dec.category === 'aged_storage'
              ? 'No direct lost-sale estimate'
              : formatMoney(dec.estimatedRevenueAtRisk, currency)}
          </div>
        </div>
        <div className="text-right">
          <div className="text-[11px] text-slate-500">14d Margin Risk</div>
          <div className="text-base font-bold tabular-nums text-red-700">
            {formatMoney(dec.estimatedNetMarginRisk14d, currency)}
          </div>
        </div>
        <div className="text-right">
          <div className="text-[11px] text-slate-500">Recoverable Margin</div>
          <div className="text-lg font-bold tabular-nums text-blue-800">
            {formatMoney(dec.estimatedRecoverableMargin, currency)}
          </div>
        </div>
        <div className="text-right">
          <div className="text-[11px] text-slate-500">Confidence</div>
          <div className="text-lg font-bold tabular-nums text-slate-900">
            {dec.confidenceScore}%
          </div>
        </div>
      </div>
    </div>

    {/* Root Cause Engine Metrics */}
    <div className="grid grid-cols-2 gap-4 border-b border-slate-100 py-3.5 sm:grid-cols-5">
      {dec.rootCauseMetrics.map((m) => (
        <div key={m.label}>
          <div className="text-[11px] text-slate-500">{m.label}</div>
          <div
            className={`mt-0.5 text-sm font-bold tabular-nums ${
              m.tone === 'critical'
                ? 'text-red-700'
                : m.tone === 'warning'
                  ? 'text-amber-700'
                  : 'text-slate-900'
            }`}
          >
            {formatLongDayCounts(m.value)}
          </div>
        </div>
      ))}
      <div>
        <div className="text-[11px] text-slate-500">Smart Owner</div>
        <div className="mt-0.5 text-sm font-semibold text-slate-900">
          {dec.whoShouldDoIt}
        </div>
      </div>
      <div>
        <div className="text-[11px] text-slate-500">Due Date</div>
        <div className="mt-0.5 text-sm font-semibold tabular-nums text-slate-900">
          {dec.whenItShouldBeDone < todayDate
            ? `Overdue (${dec.whenItShouldBeDone})`
            : dec.whenItShouldBeDone === todayDate
              ? 'Due Today'
              : dec.whenItShouldBeDone}
        </div>
      </div>
    </div>

    {/* Why It Happened -> What Must Be Done -> Expected Result */}
    <div className="grid grid-cols-1 gap-4 pt-4 md:grid-cols-3">
      <div>
        <div className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
          Root Cause
        </div>
        <p className="mt-1 text-sm text-slate-700">{formatLongDayCounts(dec.whyItHappened)}</p>
        {dec.learningNote && (
          <p className="mt-1.5 text-xs text-blue-800">{dec.learningNote}</p>
        )}
      </div>

      <div>
        <div className="text-[11px] font-bold uppercase tracking-wide text-blue-800">
          Execution Decision &amp; Playbook
        </div>
        <p className="mt-1 text-sm font-semibold text-slate-900">
          {dec.whatMustBeDone}
        </p>
        <div className="mt-1.5 text-xs text-slate-500">
          {dec.playbook.steps.length}-step playbook ({dec.playbook.estimatedTimeLabel})
        </div>
      </div>

      <div>
        <div className="text-[11px] font-bold uppercase tracking-wide text-emerald-800">
          Expected Outcome
        </div>
        <p className="mt-1 text-sm text-emerald-900">{dec.expectedResult}</p>
      </div>
    </div>

    {/* Trust Engine Audit Trail */}
    <div className="mt-4 grid grid-cols-1 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-xs md:grid-cols-2">
      <div className="space-y-1">
        <div>
          <span className="font-bold text-slate-800">Data Used: </span>
          <span className="text-slate-600">{formatLongDayCounts(dec.trustAudit.dataUsed)}</span>
        </div>
        <div>
          <span className="font-bold text-slate-800">Rule Triggered: </span>
          <span className="text-slate-700">{formatLongDayCounts(dec.trustAudit.ruleTriggered)}</span>
        </div>
        <div>
          <span className="font-bold text-slate-800">Calculation: </span>
          <span className="text-slate-700">{formatLongDayCounts(dec.trustAudit.calculation)}</span>
        </div>
      </div>
      <div className="space-y-1">
        <div>
          <span className="font-bold text-red-800">If You Do Nothing: </span>
          <span className="text-slate-700">
            {dec.category === 'aged_storage'
              ? `Continuing at this rate incurs approximately ${formatMoney(dec.storageFeeExposure, currency)} in storage fees per month (${formatMoney(dec.estimatedNetMarginRisk14d, currency)} per 14 days).`
              : dec.trustAudit.ifDoNothing}
          </span>
        </div>
        <div>
          <span className="font-bold text-emerald-800">If You Act: </span>
          <span className="text-slate-700">
            {dec.category === 'aged_storage' ? dec.expectedResult : dec.trustAudit.ifAct}
          </span>
        </div>
        <div>
          <span className="font-bold text-slate-800">Confidence Basis: </span>
          <span className="text-slate-600">{dec.trustAudit.confidence}</span>
        </div>
      </div>
    </div>

    {/* Action Footer & Merchant Validation Loop */}
    <div className="mt-5 space-y-3 border-t border-slate-100 pt-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500">
          <span className="font-medium text-slate-700">
            Task: {linkedTask?.taskId} · Status: {linkedTask?.status ?? 'Open'}
          </span>
          <span className="text-slate-300" aria-hidden="true">·</span>
          <span
            className={`font-semibold capitalize ${
              dec.lifecycleStatus === 'verified'
                ? 'text-emerald-700'
                : dec.lifecycleStatus === 'implemented'
                  ? 'text-amber-700'
                  : dec.lifecycleStatus === 'accepted'
                    ? 'text-blue-800'
                    : 'text-slate-600'
            }`}
          >
            Recommendation: {dec.lifecycleStatus ?? 'presented'}
          </span>
          {dec.calibrationAdjustmentPct !== undefined && dec.calibrationAdjustmentPct !== 0 && (
            <>
              <span className="text-slate-300" aria-hidden="true">·</span>
              <span className="font-medium text-blue-800">
                Learned weight {dec.calibrationAdjustmentPct > 0 ? `+${dec.calibrationAdjustmentPct}%` : `${dec.calibrationAdjustmentPct}%`}
              </span>
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {dec.lifecycleStatus !== 'accepted' && dec.lifecycleStatus !== 'implemented' && dec.lifecycleStatus !== 'verified' && (
            <button
              type="button"
              disabled={!canWriteOperations || submittingId === dec.id}
              onClick={() => onSubmitFeedback(dec.id, { outcome: 'accepted' })}
              className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-800 hover:bg-blue-100 disabled:opacity-60 whitespace-nowrap"
            >
              <ThumbsUp className="h-3.5 w-3.5" />
              Accept
            </button>
          )}
          {dec.lifecycleStatus !== 'implemented' && dec.lifecycleStatus !== 'verified' && (
            <button
              type="button"
              disabled={!canWriteOperations || submittingId === dec.id}
              onClick={() => onSubmitFeedback(dec.id, { outcome: 'implemented' })}
              className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-60 whitespace-nowrap"
            >
              <Check className="h-3.5 w-3.5" />
              Mark Implemented
            </button>
          )}
          <button
            type="button"
            disabled={!canWriteOperations || submittingId === dec.id}
            onClick={() =>
              onSetRejectingId(rejectingId === dec.id ? null : dec.id)
            }
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-red-700 hover:border-red-200 hover:bg-red-50 disabled:opacity-60 whitespace-nowrap"
          >
            <ThumbsDown className="h-3.5 w-3.5" />
            Reject
          </button>
          <button
            type="button"
            onClick={() => onNavigate('tasks')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
          >
            <ClipboardList className="h-3.5 w-3.5" />
            Manage Task
          </button>
          {linkedTask && (
            <button
              type="button"
              onClick={() => onOpenResolution(linkedTask)}
              className="rounded-lg bg-blue-700 px-4 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 whitespace-nowrap"
            >
              Execute Playbook &amp; Resolve
            </button>
          )}
        </div>
      </div>

      {rejectingId === dec.id && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-red-200 bg-red-50/70 p-3 text-xs">
          <span className="font-semibold text-red-900">Rejection Reason:</span>
          <select
            aria-label="Rejection Reason"
            value={rejectionReason}
            onChange={(e) => onSetRejectionReason(e.target.value as RejectionReason)}
            className="rounded-md border border-red-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-red-500 focus:outline-none"
          >
            {REJECTION_OPTIONS.map(([val, label]) => (
              <option key={val} value={val}>
                {label}
              </option>
            ))}
          </select>
          <input
            type="text"
            value={rejectionNote}
            onChange={(e) => onSetRejectionNote(e.target.value)}
            placeholder="Optional note to train prioritization..."
            className="min-w-[200px] flex-1 rounded-md border border-red-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-red-500 focus:outline-none"
          />
          <button
            type="button"
            disabled={submittingId === dec.id}
            onClick={() =>
              onSubmitFeedback(dec.id, {
                outcome: 'rejected',
                rejectionReason,
                rejectionNote,
              })
            }
            className="rounded-md bg-red-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-800 disabled:opacity-60"
          >
            Confirm Reject
          </button>
          <button
            type="button"
            onClick={() => onSetRejectingId(null)}
            className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Cancel
          </button>
        </div>
      )}
    </div>
  </article>
);

interface VirtualDecisionRowData {
  decisions: ExecutionDecision[];
  tasksByDecisionId: Map<string, ExecutionTask>;
  currency: CurrencyCode;
  todayDate: string;
  canWriteOperations: boolean;
  rejectingId: string | null;
  rejectionReason: RejectionReason;
  rejectionNote: string;
  submittingId: string | null;
  onSetRejectingId: (id: string | null) => void;
  onSetRejectionReason: (reason: RejectionReason) => void;
  onSetRejectionNote: (note: string) => void;
  onSubmitFeedback: DecisionCardProps['onSubmitFeedback'];
  onNavigate: DecisionCardProps['onNavigate'];
  onOpenResolution: DecisionCardProps['onOpenResolution'];
}

const VirtualDecisionRow = ({
  ariaAttributes,
  index,
  style,
  decisions,
  tasksByDecisionId,
  ...rest
}: RowComponentProps<VirtualDecisionRowData>) => {
  const dec = decisions[index];
  if (!dec) return null;
  return (
    <div {...ariaAttributes} style={style} className="pb-4">
      <DecisionCard dec={dec} linkedTask={tasksByDecisionId.get(dec.id)} {...rest} />
    </div>
  );
};

export const OperationsWarRoom: React.FC<OperationsWarRoomProps> = ({
  snapshot,
  onOpenResolution,
  onOpenChannelCenter,
  onNavigate,
  onRecommendationFeedback,
  onLoadRevenueHistory,
  canWriteOperations = true,
}) => {
  const {
    currency,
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
    decisions,
    rejectedDecisions,
    tasks,
    marketplaceStats,
    recommendationAccuracy,
    recommendationLedger,
  } = snapshot;

  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectionReason, setRejectionReason] = useState<RejectionReason>('margin_too_thin');
  const [rejectionNote, setRejectionNote] = useState('');
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const [showRejected, setShowRejected] = useState(false);
  const [revenueHistory, setRevenueHistory] = useState<RevenueHistoryPoint[]>([]);
  const [revenueHistoryLoading, setRevenueHistoryLoading] = useState(false);
  const [revenueHistoryError, setRevenueHistoryError] = useState<string | null>(null);
  const [revenueTrendDays, setRevenueTrendDays] = useState<7 | 30 | 90>(30);
  const [selectedSkuKey, setSelectedSkuKey] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    if (!onLoadRevenueHistory) {
      setRevenueHistory([]);
      setRevenueHistoryError(null);
      setRevenueHistoryLoading(false);
      return () => {
        active = false;
      };
    }

    setRevenueHistoryLoading(true);
    setRevenueHistoryError(null);
    onLoadRevenueHistory()
      .then((points) => {
        if (active) setRevenueHistory(points);
      })
      .catch((error: unknown) => {
        if (active) {
          setRevenueHistoryError(
            error instanceof Error ? error.message : 'Failed to load revenue history.',
          );
        }
      })
      .finally(() => {
        if (active) setRevenueHistoryLoading(false);
      });

    return () => {
      active = false;
    };
  }, [onLoadRevenueHistory]);

  const tasksByDecisionId = useMemo(() => {
    const map = new Map<string, ExecutionTask>();
    for (const t of tasks) {
      map.set(t.decisionId, t);
    }
    return map;
  }, [tasks]);

  const ledgerByDecisionId = useMemo(() => {
    const map = new Map<string, RecommendationLifecycleRecord>();
    for (const l of recommendationLedger) {
      map.set(l.decisionId, l);
    }
    return map;
  }, [recommendationLedger]);

  const dataCenterByChannel = useMemo(() => {
    const map = new Map(snapshot.dataCenters.map((dc) => [dc.channel, dc]));
    return map;
  }, [snapshot.dataCenters]);

  const dataQualityCounts = useMemo(() => {
    const inventoryRecords = snapshot.records.filter(
      (record) =>
        record.stockOnHand + record.inboundStock - record.reservedStock > 0,
    );

    return {
      recordsReviewed: inventoryRecords.length,
      missingUnitCost: inventoryRecords.filter((record) => record.unitCost <= 0).length,
      extremeCover: inventoryRecords.filter(
        (record) =>
          record.dailyVelocity > 0 &&
          (record.stockOnHand + record.inboundStock - record.reservedStock) /
            record.dailyVelocity >
            365,
      ).length,
      zeroVelocity: inventoryRecords.filter((record) => record.dailyVelocity <= 0).length,
    };
  }, [snapshot.records]);

  const revenueIntelligence = useMemo(
    () => buildRevenueIntelligence(snapshot.records, decisions, snapshot.learningHistory),
    [snapshot.records, decisions, snapshot.learningHistory],
  );
  const revenueWindow = useMemo(
    () => summarizeRevenueWindow(revenueHistory, snapshot.todayDate, revenueTrendDays),
    [revenueHistory, snapshot.todayDate, revenueTrendDays],
  );
  const highestRiskSkus = useMemo(
    () =>
      [...revenueIntelligence.skus]
        .filter(
          (sku) =>
            sku.revenueAtRisk14d > 0 ||
            (sku.merchantHealthScore !== null && sku.merchantHealthScore < 75),
        )
        .sort(
          (a, b) =>
            b.revenueAtRisk14d - a.revenueAtRisk14d ||
            (b.inventoryRiskScore ?? 0) - (a.inventoryRiskScore ?? 0),
        )
        .slice(0, 5),
    [revenueIntelligence.skus],
  );
  const selectedSku = selectedSkuKey
    ? snapshot.records.find((record) => `${record.channel}:${record.sku}` === selectedSkuKey)
    : undefined;
  const selectedSkuIntelligence = selectedSkuKey
    ? revenueIntelligence.skus.find((sku) => sku.key === selectedSkuKey)
    : undefined;

  const executiveMetrics = useMemo(() => {
    const stockoutDecisions = decisions.filter((decision) => decision.category === 'stockout');
    const pricingDecisions = decisions.filter((decision) => decision.category === 'pricing');
    const listingDecisions = decisions.filter((decision) => decision.category === 'listing_quality');
    const criticalDecisions = decisions.filter((decision) => decision.severity === 'critical');
    const topAction = (items: ExecutionDecision[]) =>
      [...items].sort((a, b) => b.priorityScore - a.priorityScore)[0];

    return {
      stockouts: {
        count: stockoutDecisions.length,
        impact: stockoutDecisions.reduce((sum, decision) => sum + decision.estimatedRevenueAtRisk, 0),
        action: topAction(stockoutDecisions),
      },
      pricing: {
        count: pricingDecisions.length,
        impact: pricingDecisions.reduce((sum, decision) => sum + decision.estimatedNetMarginRisk14d, 0),
        action: topAction(pricingDecisions),
      },
      listings: {
        count: listingDecisions.length,
        impact: listingDecisions.reduce((sum, decision) => sum + decision.estimatedRecoverableMargin, 0),
        action: topAction(listingDecisions),
      },
      critical: {
        count: criticalDecisions.length,
        impact: criticalDecisions.reduce((sum, decision) => sum + decision.estimatedNetMarginRisk14d, 0),
        action: topAction(criticalDecisions),
      },
    };
  }, [decisions]);
  const openRecommendationsCount = snapshot.pagination?.totalDecisions ?? decisions.length;

  const dynamicRowHeight = useDynamicRowHeight({
    defaultRowHeight: 420,
    key: decisions.length,
  });

  const topTask = mostImportantAction?.taskId
    ? tasks.find((t) => t.taskId === mostImportantAction.taskId)
    : tasks.find((t) => t.status !== 'Resolved' && t.status !== 'Cancelled');

  const submitFeedback = async (
    decisionId: string,
    payload: {
      outcome: 'accepted' | 'rejected' | 'implemented' | 'restore';
      rejectionReason?: RejectionReason;
      rejectionNote?: string;
    },
  ) => {
    setSubmittingId(decisionId);
    setFeedbackError(null);
    try {
      await onRecommendationFeedback(decisionId, payload);
      if (payload.outcome === 'rejected') {
        setRejectingId(null);
        setRejectionNote('');
      }
    } catch (err) {
      setFeedbackError(
        err instanceof Error ? err.message : 'Failed to update recommendation status.',
      );
    } finally {
      setSubmittingId(null);
    }
  };

  const virtualRowProps = useMemo<VirtualDecisionRowData>(
    () => ({
      decisions,
      tasksByDecisionId,
      currency,
      todayDate: snapshot.todayDate,
      canWriteOperations,
      rejectingId,
      rejectionReason,
      rejectionNote,
      submittingId,
      onSetRejectingId: setRejectingId,
      onSetRejectionReason: setRejectionReason,
      onSetRejectionNote: setRejectionNote,
      onSubmitFeedback: submitFeedback,
      onNavigate,
      onOpenResolution,
    }),
    [
      decisions,
      tasksByDecisionId,
      currency,
      snapshot.todayDate,
      canWriteOperations,
      rejectingId,
      rejectionReason,
      rejectionNote,
      submittingId,
    ],
  );

  return (
    <div className="space-y-8">
      {/* 1. OPERATIONS WAR ROOM MASTHEAD & PRIMARY EXECUTION METRICS */}
      <section className="rounded-xl border border-slate-200 bg-white">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 px-6 py-5">
          <div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <span className="font-semibold text-slate-800">{snapshot.merchantName}</span>
              <span aria-hidden="true">·</span>
              <span>{snapshot.sourceLabel}</span>
              <span aria-hidden="true">·</span>
              <span>Updated {formatCompactDate(snapshot.generatedAt)}</span>
            </div>
            <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">
              OPERATIONS WAR ROOM
            </h1>
            <p className="mt-1 text-xs text-slate-600">
              Problem → Root Cause → Decision → Task → Resolution → Outcome → Revenue Recovered
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('ceo')}
              className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              Ask Operations Director
            </button>
            <button
              type="button"
              onClick={() => onNavigate('tasks')}
              className="rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              Open Task Engine ({tasksDueTodayCount} Due)
            </button>
          </div>
        </div>

        {/* 7 War Room Executive KPIs */}
        <div className="grid grid-cols-2 divide-y divide-slate-200 sm:grid-cols-4 lg:grid-cols-7 lg:divide-x lg:divide-y-0">
          <div className="p-4">
            <div className="text-xs font-medium text-slate-500">Revenue At Risk</div>
            <div className="mt-1.5 text-xl font-bold tabular-nums text-red-700">
              {formatMoney(revenueAtRisk, currency)}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">Active exposure</div>
          </div>

          <div className="p-4">
            <div className="text-xs font-medium text-slate-500">Est. Recoverable Margin (14d)</div>
            <div className="mt-1.5 text-xl font-bold tabular-nums text-blue-800">
              {formatMoney(revenueRecoverable, currency)}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">Deduplicated and confidence-weighted</div>
          </div>

          <div className="p-4">
            <div className="text-xs font-medium text-slate-500">Critical Issues</div>
            <div className="mt-1.5 text-xl font-bold tabular-nums text-slate-900">
              {criticalIssuesCount}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">{highIssuesCount} high priority</div>
          </div>

          <div className="p-4">
            <div className="text-xs font-medium text-slate-500">Tasks Due Today</div>
            <div className="mt-1.5 text-xl font-bold tabular-nums text-slate-900">
              {tasksDueTodayCount}
            </div>
            <div className="mt-0.5 text-[11px] font-medium text-red-700">
              {overdueTasksCount} overdue
            </div>
          </div>

          <div className="p-4">
            <div className="text-xs font-medium text-slate-500">Completed Tasks</div>
            <div className="mt-1.5 text-xl font-bold tabular-nums text-emerald-700">
              {completedTasksCount}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">
              {snapshot.monthlyImpact.resolutionRatePct}% resolution rate
            </div>
          </div>

          <div className="p-4">
            <div className="text-xs font-medium text-slate-500">Recovered This Month</div>
            <div className="mt-1.5 text-xl font-bold tabular-nums text-emerald-700">
              {formatMoney(revenueRecoveredThisMonth, currency)}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">Verified in ledger</div>
          </div>

          <div className="p-4">
            <div className="text-xs font-medium text-slate-500">Ops Performance Score</div>
            <div className="mt-1.5 text-xl font-bold tabular-nums text-slate-900">
              {operationalPerformanceScore}/100
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">
              {snapshot.monthlyImpact.avgResolutionTimeHours}h avg fix time
            </div>
          </div>
        </div>

        <section aria-label="Executive action queue" className="border-t border-slate-200 bg-slate-50 p-5 sm:p-6">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold uppercase tracking-wide text-slate-800">
                Executive action queue
              </h2>
              <p className="mt-1 text-[11px] text-slate-600">
                Category counts use the loaded queue; estimates may overlap by SKU. Trend comparison starts when enough history exists.
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('tasks')}
              className="text-xs font-semibold text-blue-800 hover:text-blue-900"
            >
              Open all recommendations
            </button>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            <article className="rounded-lg border border-red-200 bg-white p-4">
              <div className="text-xs font-semibold text-slate-600">Stockout revenue risk</div>
              <div className="mt-1 text-xl font-bold tabular-nums text-red-700">
                {executiveMetrics.stockouts.count} open
              </div>
              <div className="mt-1 text-xs text-slate-600">
                Est. 14-day revenue at risk: {formatMoney(executiveMetrics.stockouts.impact, currency)}
              </div>
              <p className="mt-2 line-clamp-2 text-xs text-slate-700">
                {executiveMetrics.stockouts.action?.whatMustBeDone ?? 'No stockout actions are currently open.'}
              </p>
              <div className="mt-2 text-[10px] text-slate-500">Trend: baseline being established</div>
            </article>

            <article className="rounded-lg border border-amber-200 bg-white p-4">
              <div className="text-xs font-semibold text-slate-600">Pricing issues</div>
              <div className="mt-1 text-xl font-bold tabular-nums text-amber-700">
                {executiveMetrics.pricing.count} open
              </div>
              <div className="mt-1 text-xs text-slate-600">
                Est. 14-day margin risk: {formatMoney(executiveMetrics.pricing.impact, currency)}
              </div>
              <p className="mt-2 line-clamp-2 text-xs text-slate-700">
                {executiveMetrics.pricing.action?.whatMustBeDone ?? 'No pricing actions are currently open.'}
              </p>
              <div className="mt-2 text-[10px] text-slate-500">Trend: baseline being established</div>
            </article>

            <article className="rounded-lg border border-blue-200 bg-white p-4">
              <div className="text-xs font-semibold text-slate-600">Listing issues</div>
              <div className="mt-1 text-xl font-bold tabular-nums text-blue-800">
                {executiveMetrics.listings.count} open
              </div>
              <div className="mt-1 text-xs text-slate-600">
                Est. recoverable margin: {formatMoney(executiveMetrics.listings.impact, currency)}
              </div>
              <p className="mt-2 line-clamp-2 text-xs text-slate-700">
                {executiveMetrics.listings.action?.whatMustBeDone ?? 'No listing fixes are currently open.'}
              </p>
              <div className="mt-2 text-[10px] text-slate-500">Trend: baseline being established</div>
            </article>

            <article className="rounded-lg border border-slate-200 bg-white p-4">
              <div className="text-xs font-semibold text-slate-600">Open recommendations</div>
              <div className="mt-1 text-xl font-bold tabular-nums text-slate-900">
                {openRecommendationsCount}
              </div>
              <div className="mt-1 text-xs text-slate-600">
                Est. recoverable margin: {formatMoney(revenueRecoverable, currency)}
              </div>
              <p className="mt-2 line-clamp-2 text-xs text-slate-700">
                {mostImportantAction?.detail ?? 'No active recommendations. Keep marketplace feeds current.'}
              </p>
              <div className="mt-2 text-[10px] text-slate-500">Trend: baseline being established</div>
            </article>

            <article className="rounded-lg border border-red-200 bg-white p-4">
              <div className="text-xs font-semibold text-slate-600">Critical marketplace alerts</div>
              <div className="mt-1 text-xl font-bold tabular-nums text-red-700">
                {executiveMetrics.critical.count}
              </div>
              <div className="mt-1 text-xs text-slate-600">
                Est. 14-day margin risk: {formatMoney(executiveMetrics.critical.impact, currency)}
              </div>
              <p className="mt-2 line-clamp-2 text-xs text-slate-700">
                {executiveMetrics.critical.action?.whatMustBeDone ?? 'No critical alerts are currently open.'}
              </p>
              <div className="mt-2 text-[10px] text-slate-500">Trend: baseline being established</div>
            </article>

            <article className="rounded-lg border border-amber-200 bg-white p-4">
              <div className="text-xs font-semibold text-slate-600">Inventory data checks</div>
              <div className="mt-1 text-xl font-bold tabular-nums text-amber-700">
                {dataQualityCounts.missingUnitCost +
                  dataQualityCounts.extremeCover +
                  dataQualityCounts.zeroVelocity}{' '}
                flags
              </div>
              <div className="mt-1 text-xs text-slate-600">
                Accuracy needs physical or marketplace count reconciliation.
              </div>
              <p className="mt-2 line-clamp-2 text-xs text-slate-700">
                Verify missing costs, extreme cover, and zero-velocity stock before acting.
              </p>
              <button
                type="button"
                onClick={() => onNavigate('upload')}
                className="mt-2 text-[10px] font-semibold text-blue-800 hover:text-blue-900"
              >
                Review inventory feeds
              </button>
            </article>
          </div>
        </section>

        {/* Separated Financial Risk Breakdown (Never Combined) */}
        <div className="grid grid-cols-2 divide-y divide-slate-200 border-t border-slate-200 bg-slate-50 sm:grid-cols-5 sm:divide-x sm:divide-y-0 tabular-nums">
          <div className="px-4 py-3">
            <div className="text-[11px] text-slate-500">14-Day Net Margin Risk</div>
            <div className="mt-0.5 text-sm font-bold text-red-700">
              {formatMoney(netMarginRisk14d, currency)}
            </div>
          </div>
          <div className="px-4 py-3">
            <div className="text-[11px] text-slate-500">Recoverable Margin (14d)</div>
            <div className="mt-0.5 text-sm font-bold text-blue-800">
              {formatMoney(revenueRecoverable, currency)}
            </div>
          </div>
          <div className="px-4 py-3">
            <div className="text-[11px] text-slate-500">Working Capital Trapped</div>
            <div className="mt-0.5 text-sm font-bold text-amber-700">
              {formatMoney(workingCapitalTrapped, currency)}
            </div>
          </div>
          <div className="px-4 py-3">
            <div className="text-[11px] text-slate-500">Estimated Storage Exposure (/mo)</div>
            <div className="mt-0.5 text-sm font-bold text-slate-900">
              {formatMoney(storageFeeExposure, currency)}
            </div>
            <div className="mt-0.5 text-[10px] text-slate-500">Proxy only; not marketplace billing data</div>
          </div>
          <div className="px-4 py-3">
            <div className="text-[11px] text-slate-500">Return Cost Exposure (14d)</div>
            <div className="mt-0.5 text-sm font-bold text-red-700">
              {formatMoney(returnCostExposure, currency)}
            </div>
          </div>
        </div>

        <div
          aria-label="Inventory data quality checks"
          className="border-t border-slate-200 bg-amber-50/60 px-6 py-4"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-xs font-bold uppercase tracking-wide text-slate-800">
                Inventory data checks
              </h2>
              <p className="mt-1 text-[11px] text-slate-600">
                Verify flagged inventory inputs before acting on stock recommendations.
                {` ${dataQualityCounts.recordsReviewed} inventory records reviewed.`}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('upload')}
              className="rounded-md border border-amber-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-amber-100"
            >
              Review data feeds
            </button>
          </div>
          <div className="mt-3 grid grid-cols-1 gap-2 text-xs sm:grid-cols-3">
            <div className="rounded-md border border-amber-200 bg-white px-3 py-2">
              <span className="font-bold tabular-nums text-slate-900">
                {dataQualityCounts.missingUnitCost}
              </span>{' '}
              <span className="text-slate-600">with missing unit cost</span>
            </div>
            <div className="rounded-md border border-amber-200 bg-white px-3 py-2">
              <span className="font-bold tabular-nums text-slate-900">
                {dataQualityCounts.extremeCover}
              </span>{' '}
              <span className="text-slate-600">with over 365 days of stock cover</span>
            </div>
            <div className="rounded-md border border-amber-200 bg-white px-3 py-2">
              <span className="font-bold tabular-nums text-slate-900">
                {dataQualityCounts.zeroVelocity}
              </span>{' '}
              <span className="text-slate-600">with inventory but zero sales velocity</span>
            </div>
          </div>
          <p className="mt-2 text-[10px] text-slate-500">
            These checks flag records for review; they do not alter recommendation calculations.
          </p>
        </div>

        {/* Recommendation Validation Funnel Strip */}
        <div className="flex flex-wrap items-center justify-between gap-4 border-t border-slate-200 bg-white px-6 py-3 text-xs tabular-nums">
          <div className="flex flex-wrap items-center gap-4">
            <span className="font-semibold text-slate-800">Recommendation Accuracy Loop:</span>
            <span className="text-slate-600">
              Presented <span className="font-bold text-slate-900">{recommendationAccuracy.totalPresented}</span>
            </span>
            <span className="text-slate-600">
              Accepted <span className="font-bold text-blue-800">{recommendationAccuracy.acceptedCount}</span>
            </span>
            <span className="text-slate-600">
              Rejected <span className="font-bold text-red-700">{recommendationAccuracy.rejectedCount}</span>
            </span>
            <span className="text-slate-600">
              Implemented <span className="font-bold text-amber-700">{recommendationAccuracy.implementedCount}</span>
            </span>
            <span className="text-slate-600">
              Verified <span className="font-bold text-emerald-700">{recommendationAccuracy.verifiedCount}</span>
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <span className="text-slate-600">
              Acceptance Rate:{' '}
              <span className="font-bold text-slate-900">
                {recommendationAccuracy.acceptedCount + recommendationAccuracy.rejectedCount > 0
                  ? `${recommendationAccuracy.acceptanceRatePct}%`
                  : 'Awaiting Feedback'}
              </span>
            </span>
            <span className="text-slate-600">
              Recovery Accuracy:{' '}
              <span className="font-bold text-emerald-700">
                {recommendationAccuracy.verifiedCount > 0
                  ? `${recommendationAccuracy.revenueValidationAccuracyPct}%`
                  : 'Pending Verification'}
              </span>
            </span>
          </div>
        </div>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-sm font-bold uppercase tracking-wide text-slate-800">
              Historical revenue
            </h2>
            <p className="mt-1 text-xs text-slate-600">
              Actual gross revenue from uploaded order history, compared with the prior period.
            </p>
          </div>
          <div className="flex gap-1 rounded-lg bg-slate-100 p-1" aria-label="Revenue trend period">
            {([7, 30, 90] as const).map((days) => (
              <button
                key={days}
                type="button"
                aria-pressed={revenueTrendDays === days}
                onClick={() => setRevenueTrendDays(days)}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold ${
                  revenueTrendDays === days
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {days} days
              </button>
            ))}
          </div>
        </div>
        {revenueHistoryError ? (
          <p role="alert" className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-800">
            {revenueHistoryError}
          </p>
        ) : revenueHistoryLoading ? (
          <p className="mt-4 text-sm text-slate-500">Loading stored sales history…</p>
        ) : revenueHistory.length === 0 ? (
          <p className="mt-4 rounded-lg bg-slate-50 px-3 py-3 text-sm text-slate-600">
            No dated sales history is available yet. Upload marketplace order exports to establish
            real 7-, 30-, and 90-day trends.
          </p>
        ) : (
          <div className="mt-5 grid grid-cols-2 gap-4 sm:grid-cols-4">
            <div>
              <div className="text-[11px] font-medium text-slate-500">
                Revenue · last {revenueTrendDays} days
              </div>
              <div className="mt-1 text-xl font-bold tabular-nums text-slate-900">
                {formatMoney(revenueWindow.currentRevenue, currency)}
              </div>
            </div>
            <div>
              <div className="text-[11px] font-medium text-slate-500">Change vs prior period</div>
              <div
                className={`mt-1 text-xl font-bold tabular-nums ${
                  revenueWindow.revenueChangePct === null
                    ? 'text-slate-500'
                    : revenueWindow.revenueChangePct < 0
                      ? 'text-red-700'
                      : 'text-emerald-700'
                }`}
              >
                {revenueWindow.revenueChangePct === null
                  ? 'Baseline unavailable'
                  : `${revenueWindow.revenueChangePct > 0 ? '+' : ''}${revenueWindow.revenueChangePct.toFixed(1)}%`}
              </div>
            </div>
            <div>
              <div className="text-[11px] font-medium text-slate-500">Units sold</div>
              <div className="mt-1 text-xl font-bold tabular-nums text-slate-900">
                {revenueWindow.currentUnits.toLocaleString()}
              </div>
            </div>
            <div>
              <div className="text-[11px] font-medium text-slate-500">Dates with sales records</div>
              <div className="mt-1 text-xl font-bold tabular-nums text-slate-900">
                {revenueWindow.currentReportingDays}
                <span className="ml-1 text-xs font-medium text-slate-500">
                  / {revenueTrendDays}
                </span>
              </div>
            </div>
          </div>
        )}
      </section>

      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 px-5 py-4 sm:px-6">
          <div>
            <h2 className="text-sm font-bold uppercase tracking-wide text-slate-800">
              Revenue intelligence · SKU risk
            </h2>
            <p className="mt-1 text-xs text-slate-600">
              Revenue run-rate uses current daily velocity × price; exposure uses the loaded recommendation queue and is deduplicated per SKU.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <div className="text-right">
              <div className="text-[11px] font-medium text-slate-500">Merchant health</div>
              <div className="text-xl font-bold tabular-nums text-slate-900">
                {revenueIntelligence.merchantHealth.score === null
                  ? '—'
                  : `${revenueIntelligence.merchantHealth.score}/100`}
              </div>
            </div>
            <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-700">
              {revenueIntelligence.merchantHealth.rating}
            </span>
          </div>
        </div>
        <div className="flex flex-wrap gap-x-5 gap-y-1 border-b border-slate-100 px-5 py-3 text-xs text-slate-600 sm:px-6">
          <span>
            Data coverage: <strong>{revenueIntelligence.merchantHealth.coveragePct}%</strong>
          </span>
          <span>
            SKUs scored:{' '}
            <strong>
              {
                revenueIntelligence.skus.filter((sku) => sku.merchantHealthScore !== null)
                  .length
              }
            </strong>
          </span>
          <span>Weights: inventory 30% · listing 25% · pricing 20% · compliance 15% · sales 10%</span>
        </div>
        {highestRiskSkus.length === 0 ? (
          <p className="px-5 py-6 text-sm text-slate-500 sm:px-6">
            {revenueIntelligence.skus.length === 0
              ? 'Upload inventory, sales, and pricing data to calculate SKU-level revenue risk.'
              : 'No high-risk SKUs found in the loaded recommendations and available source data.'}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-xs">
              <thead className="bg-slate-50 text-[10px] uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-5 py-2.5 font-semibold sm:px-6">SKU / marketplace</th>
                  <th className="px-4 py-2.5 font-semibold">14d revenue risk</th>
                  <th className="px-4 py-2.5 font-semibold">Est. daily revenue</th>
                  <th className="px-4 py-2.5 font-semibold">Days of cover</th>
                  <th className="px-4 py-2.5 font-semibold">Health</th>
                  <th className="px-5 py-2.5 font-semibold sm:px-6">Recommended action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {highestRiskSkus.map((sku) => (
                  <tr key={sku.key} className="align-top">
                    <td className="px-5 py-3 sm:px-6">
                      <div className="font-semibold text-slate-900">{sku.sku}</div>
                      <button
                        type="button"
                        onClick={() => setSelectedSkuKey(sku.key)}
                        className="mt-0.5 block max-w-[280px] truncate text-left text-[11px] font-medium text-blue-800 hover:underline"
                      >
                        {sku.title} · View SKU
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenChannelCenter(sku.channel)}
                        className="mt-0.5 text-left text-[10px] text-slate-500 hover:text-blue-800 hover:underline"
                      >
                        {MARKETPLACE_COMMAND_CENTERS[sku.channel].shortName} marketplace
                      </button>
                    </td>
                    <td className="px-4 py-3 font-semibold tabular-nums text-red-700">
                      {sku.revenueAtRisk14d > 0 ? formatMoney(sku.revenueAtRisk14d, currency) : '—'}
                    </td>
                    <td className="px-4 py-3 tabular-nums text-slate-700">
                      {sku.dailyRevenueAverage === null
                        ? 'Insufficient data'
                        : formatMoney(sku.dailyRevenueAverage, currency)}
                    </td>
                    <td className="px-4 py-3 tabular-nums text-slate-700">
                      {sku.daysOfCover === null
                        ? 'Insufficient data'
                        : sku.daysOfCover > 365
                          ? '>365 days'
                          : `${sku.daysOfCover.toFixed(1)} days`}
                      {sku.daysOfCover !== null && (
                        <div className="mt-0.5 text-[10px] text-slate-500">
                          {sku.daysOfCover > 365
                            ? 'No stockout forecast within 365 days'
                            : sku.forecastedStockoutDate
                              ? `Stockout ${sku.forecastedStockoutDate}`
                              : 'Stockout date unavailable'}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 tabular-nums text-slate-700">
                      {sku.merchantHealthScore === null
                        ? 'Insufficient data'
                        : `${sku.merchantHealthScore}/100`}
                      {sku.healthCoveragePct < 100 && (
                        <div className="mt-0.5 text-[10px] text-slate-500">
                          {sku.healthCoveragePct}% factor coverage
                        </div>
                      )}
                    </td>
                    <td className="px-5 py-3 text-slate-700 sm:px-6">
                      {sku.topAction?.whatMustBeDone ?? 'Review SKU performance and source data.'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 2. MOST IMPORTANT ACTION TODAY */}
      {mostImportantAction && (
        <section className="rounded-xl border border-slate-900 bg-white p-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="max-w-3xl">
              <div className="text-xs font-bold uppercase tracking-wider text-red-700">
                Most Important Action Today
              </div>
              <h2 className="mt-1 text-2xl font-bold text-slate-900">
                {mostImportantAction.headline}
              </h2>
              <p className="mt-1.5 text-sm text-slate-600">{mostImportantAction.detail}</p>
            </div>

            <div className="flex flex-wrap items-center gap-6 shrink-0">
              <div>
                <div className="text-xs text-slate-500">Expected Recovery</div>
                <div className="mt-0.5 text-2xl font-bold tabular-nums text-emerald-700">
                  {formatMoney(mostImportantAction.expectedRecovery, currency)}
                </div>
              </div>

              {topTask && (
                <button
                  type="button"
                  onClick={() => onOpenResolution(topTask)}
                  className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-blue-800 whitespace-nowrap"
                >
                  Execute &amp; Resolve Now
                  <ArrowRight className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>
        </section>
      )}

      {/* 3. MARKETPLACE COMMAND CENTERS OVERVIEW */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-bold uppercase tracking-wide text-slate-700">
            Marketplace Command Centers
          </h2>
          <button
            type="button"
            onClick={() => onNavigate('channels')}
            className="text-xs font-medium text-blue-700 hover:text-blue-800"
          >
            View All Channel Centers
          </button>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {marketplaceStats.map((ms) => {
            const dc = dataCenterByChannel.get(ms.channel);
            const readiness = dc?.readinessScore ?? 100;
            const blockedCount = dc?.blockedAnalysesCount ?? 0;
            return (
              <button
                key={ms.channel}
                type="button"
                onClick={() => onOpenChannelCenter(ms.channel)}
                className="group flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5 text-left transition-colors hover:border-blue-700"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-base font-bold text-slate-900 group-hover:text-blue-800">
                      {ms.name}
                    </span>
                    <span
                      className={`text-xs font-bold tabular-nums ${
                        ms.criticalIssues > 0 ? 'text-red-700' : 'text-emerald-700'
                      }`}
                    >
                      {ms.openIssues} active
                    </span>
                  </div>
                  <div className="mt-1 text-xs text-slate-500">{ms.topFocus}</div>
                  <div className="mt-2 flex items-center justify-between text-[11px] tabular-nums">
                    <span className="text-slate-500">
                      Data Readiness:{' '}
                      <span
                        className={`font-bold ${
                          readiness === 100 ? 'text-emerald-700' : 'text-amber-700'
                        }`}
                      >
                        {readiness}%
                      </span>
                    </span>
                    {blockedCount > 0 && (
                      <span className="font-semibold text-red-700">
                        {blockedCount} analysis blocked
                      </span>
                    )}
                  </div>
                </div>

                <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3 text-xs tabular-nums">
                  <div>
                    <span className="text-slate-500">Risk: </span>
                    <span className="font-bold text-red-700">
                      {formatMoney(ms.revenueAtRisk, currency)}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500">Recoverable: </span>
                    <span className="font-bold text-blue-800">
                      {formatMoney(ms.recoverableRevenue, currency)}
                    </span>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* 4. EXECUTION QUEUE (Problem -> Root Cause -> Decision -> Task -> Outcome) */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Active Execution Queue ({decisions.length} Prioritized Actions)
            </h2>
            <p className="text-xs text-slate-500">
              Ranked by recoverable revenue and confidence score calibrated by the Historical Learning Engine.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('resolution')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap"
          >
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-700" />
            Open Resolution Center
          </button>
        </div>

        {feedbackError && (
          <div className="flex items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-medium text-red-900">
            <span>{feedbackError}</span>
            <button
              type="button"
              onClick={() => setFeedbackError(null)}
              className="underline shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {decisions.length === 0 ? (() => {
          const noDataUploaded =
            snapshot.records.length === 0 ||
            snapshot.dataCenters.every((dc) => dc.uploadedCount === 0);
          return (
            <div className="rounded-xl border border-slate-200 bg-white px-6 py-12 text-center">
              <CheckCircle2
                className={`mx-auto h-8 w-8 ${noDataUploaded ? 'text-blue-700' : 'text-emerald-600'}`}
              />
              <h3 className="mt-3 text-base font-semibold text-slate-900">
                {noDataUploaded
                  ? 'Upload Your First Marketplace Export'
                  : 'All operational issues resolved'}
              </h3>
              <p className="mt-1 text-xs text-slate-500">
                {noDataUploaded
                  ? 'Upload CSV or JSON exports in Marketplace Data Centers to populate diagnostics, margin exposure, and execution tasks.'
                  : 'Upload fresh marketplace exports or review the Historical Learning Engine in the Resolution Center.'}
              </p>
              {noDataUploaded && (
                <button
                  type="button"
                  onClick={() => onNavigate('upload')}
                  className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800"
                >
                  Open Marketplace Data Centers
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          );
        })() : decisions.length > VIRTUALIZE_THRESHOLD ? (
          <List
            rowComponent={VirtualDecisionRow}
            rowCount={decisions.length}
            rowHeight={dynamicRowHeight}
            rowProps={virtualRowProps}
            defaultHeight={760}
            overscanCount={4}
            style={{ height: 760 }}
          />
        ) : (
          <div className="space-y-4">
            {decisions.map((dec) => (
              <DecisionCard
                key={dec.id}
                dec={dec}
                linkedTask={tasksByDecisionId.get(dec.id)}
                currency={currency}
                todayDate={snapshot.todayDate}
                canWriteOperations={canWriteOperations}
                rejectingId={rejectingId}
                rejectionReason={rejectionReason}
                rejectionNote={rejectionNote}
                submittingId={submittingId}
                onSetRejectingId={setRejectingId}
                onSetRejectionReason={setRejectionReason}
                onSetRejectionNote={setRejectionNote}
                onSubmitFeedback={submitFeedback}
                onNavigate={onNavigate}
                onOpenResolution={onOpenResolution}
              />
            ))}
          </div>
        )}

        {rejectedDecisions.length > 0 && (
          <div className="rounded-xl border border-slate-200 bg-white">
            <button
              type="button"
              onClick={() => setShowRejected(!showRejected)}
              className="flex w-full items-center justify-between px-5 py-3 text-left text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <span>
                Rejected Recommendations ({rejectedDecisions.length}) — Logged in Merchant Feedback Loop
              </span>
              <span className="text-blue-700">{showRejected ? 'Hide' : 'Review & Restore'}</span>
            </button>
            {showRejected && (
              <div className="divide-y divide-slate-200 border-t border-slate-200">
                {rejectedDecisions.map((rej) => {
                  const ledger = ledgerByDecisionId.get(rej.id);
                  return (
                    <div
                      key={rej.id}
                      className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-xs"
                    >
                      <div>
                        <span className="font-bold text-slate-900">
                          {rej.issue} — {rej.productTitle}
                        </span>
                        <span className="ml-2 text-slate-500">
                          ({MARKETPLACE_COMMAND_CENTERS[rej.channel].shortName} · {rej.sku})
                        </span>
                        <div className="mt-0.5 text-red-700">
                          Reason:{' '}
                          {ledger?.rejectionReason
                            ? REJECTION_REASON_LABELS[ledger.rejectionReason]
                            : 'Rejected'}
                          {ledger?.rejectionNote ? ` — "${ledger.rejectionNote}"` : ''}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={!canWriteOperations || submittingId === rej.id}
                        onClick={() => submitFeedback(rej.id, { outcome: 'restore' })}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-60"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        Restore to Queue
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </section>
      {selectedSku && selectedSkuIntelligence && (
        <SkuCommandCenter
          record={selectedSku}
          intelligence={selectedSkuIntelligence}
          records={snapshot.records}
          decisions={decisions}
          currency={currency}
          onClose={() => setSelectedSkuKey(null)}
          onOpenChannelCenter={onOpenChannelCenter}
        />
      )}
    </div>
  );
};
