import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, CheckCircle2, FileUp, ShieldCheck } from 'lucide-react';
import { List, RowComponentProps } from 'react-window';
import { MARKETPLACE_COMMAND_CENTERS } from '../engine/connectors.ts';
import {
  CurrencyCode,
  ExecutionTask,
  LearningRecord,
  RecommendationAccuracySummary,
  RecommendationLifecycleRecord,
  RejectionReason,
  TaskOverride,
} from '../engine/types.ts';
import { REJECTION_REASON_LABELS } from '../engine/validationAndBenchmarks.ts';
import { formatCompactDate, formatMoney } from '../utils/format.ts';

interface ResolutionCenterProps {
  tasks: ExecutionTask[];
  learningHistory: LearningRecord[];
  recommendationLedger: RecommendationLifecycleRecord[];
  recommendationAccuracy: RecommendationAccuracySummary;
  currency: CurrencyCode;
  focusedTaskId: string | null;
  onSelectTask: (taskId: string) => void;
  onResolveTask: (taskId: string, payload: TaskOverride & { resolutionHoursOverride?: number }) => Promise<void>;
  onSaveProgress: (taskId: string, payload: TaskOverride) => Promise<void>;
  onRecommendationFeedback: (
    decisionId: string,
    payload: {
      outcome: 'accepted' | 'rejected' | 'implemented' | 'restore';
      rejectionReason?: RejectionReason;
      rejectionNote?: string;
    },
  ) => Promise<void>;
  onValidateRecommendation: (
    decisionId: string,
    payload: {
      verifiedRevenueRecovered: number;
      validationNotes?: string;
      issueResolvedConfirmed?: boolean;
    },
  ) => Promise<void>;
  canWriteOperations?: boolean;
}

const MAX_EVIDENCE_BYTES = 50 * 1024 * 1024;
const TABLE_PAGE_SIZE = 50;
const VIRTUALIZE_QUEUE_THRESHOLD = 40;

interface QueueRowData {
  tasks: ExecutionTask[];
  selectedTaskId: string | null;
  currency: CurrencyCode;
  onSelectTask: (taskId: string) => void;
}

const VirtualQueueRow = ({
  ariaAttributes,
  index,
  style,
  tasks,
  selectedTaskId,
  currency,
  onSelectTask,
}: RowComponentProps<QueueRowData>) => {
  const t = tasks[index];
  if (!t) return null;
  const isSelected = selectedTaskId === t.taskId;
  return (
    <div {...ariaAttributes} style={style} className="border-b border-slate-200">
      <button
        type="button"
        onClick={() => onSelectTask(t.taskId)}
        className={`h-full w-full px-5 py-3 text-left transition-colors ${
          isSelected ? 'bg-blue-50' : 'hover:bg-slate-50'
        }`}
      >
        <div className="flex items-center justify-between text-xs">
          <span
            className={`font-bold uppercase ${
              t.priority === 'critical' ? 'text-red-700' : 'text-amber-700'
            }`}
          >
            {t.priority}
          </span>
          <span className="font-bold tabular-nums text-blue-800">
            {formatMoney(t.recoverableRevenue, currency)} rec.
          </span>
        </div>
        <div className="mt-1 truncate text-sm font-bold text-slate-900">{t.productTitle}</div>
        <div className="mt-0.5 truncate text-xs text-slate-600">{t.issue}</div>
        <div className="mt-1 truncate text-[11px] text-slate-500">
          {MARKETPLACE_COMMAND_CENTERS[t.platform].shortName} · {t.assignedTo}
        </div>
      </button>
    </div>
  );
};

export const ResolutionCenter: React.FC<ResolutionCenterProps> = ({
  tasks,
  learningHistory,
  recommendationLedger,
  recommendationAccuracy,
  currency,
  focusedTaskId,
  onSelectTask,
  onResolveTask,
  onSaveProgress,
  onRecommendationFeedback,
  onValidateRecommendation,
  canWriteOperations = true,
}) => {
  const activeTasks = useMemo(
    () => tasks.filter((t) => t.status !== 'Resolved' && t.status !== 'Cancelled'),
    [tasks],
  );
  const ledgerByDecisionId = useMemo(() => {
    const map = new Map<string, RecommendationLifecycleRecord>();
    for (const l of recommendationLedger) map.set(l.decisionId, l);
    return map;
  }, [recommendationLedger]);
  const selectedTask =
    tasks.find((t) => t.taskId === focusedTaskId) || activeTasks[0] || tasks[0] || null;

  const [notes, setNotes] = useState('');
  const [evidenceFileName, setEvidenceFileName] = useState<string | undefined>(undefined);
  const [evidenceFile, setEvidenceFile] = useState<File | undefined>(undefined);
  const [recoveredAmount, setRecoveredAmount] = useState<number>(0);
  const [resolutionHours, setResolutionHours] = useState<number>(6);
  const [completedSteps, setCompletedSteps] = useState<number[]>([]);
  const [saving, setSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [validationBusyId, setValidationBusyId] = useState<string | null>(null);
  const [validatingId, setValidatingId] = useState<string | null>(null);
  const [validateAmount, setValidateAmount] = useState<number>(0);
  const [validateNotes, setValidateNotes] = useState('');
  const [learningPage, setLearningPage] = useState(1);
  const [ledgerPage, setLedgerPage] = useState(1);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!selectedTask) return;
    setNotes(selectedTask.notes || '');
    setEvidenceFileName(selectedTask.evidenceFileName);
    setEvidenceFile(undefined);
    setRecoveredAmount(Math.max(0, selectedTask.recoveredRevenueActual ?? selectedTask.recoverableRevenue));
    setResolutionHours(6);
    setCompletedSteps(
      selectedTask.playbook.steps.filter((s) => s.completed).map((s) => s.stepNumber),
    );
    setStatusMessage(null);
    setErrorMsg(null);
  }, [selectedTask?.taskId]);

  const handleToggleStep = async (stepNumber: number) => {
    if (!selectedTask) return;
    const prevSteps = completedSteps;
    const next = completedSteps.includes(stepNumber)
      ? completedSteps.filter((n) => n !== stepNumber)
      : [...completedSteps, stepNumber];
    setCompletedSteps(next);
    setErrorMsg(null);
    try {
      await onSaveProgress(selectedTask.taskId, {
        completedStepNumbers: next,
        status: selectedTask.status === 'Open' ? 'In Progress' : selectedTask.status,
      });
    } catch (err) {
      setCompletedSteps(prevSteps);
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save step progress.');
    }
  };

  const handleEvidencePick = (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_EVIDENCE_BYTES) {
      setErrorMsg('Evidence attachment exceeds the 50 MB size limit.');
      return;
    }
    setEvidenceFileName(file.name);
    setEvidenceFile(file);
  };

  const handleMarkFixed = async () => {
    if (!selectedTask) return;
    setSaving(true);
    setStatusMessage(null);
    setErrorMsg(null);
    try {
      const safeRecovered = Math.max(0, Number(recoveredAmount) || 0);
      const safeHours = Math.max(1, Number(resolutionHours) || 1);
      await onResolveTask(selectedTask.taskId, {
        status: 'Resolved',
        notes: notes || `Executed ${selectedTask.playbook.title}`,
        evidenceFileName,
        evidenceFile,
        completedStepNumbers: selectedTask.playbook.steps.map((s) => s.stepNumber),
        recoveredRevenueActual: safeRecovered,
        resolutionHoursOverride: safeHours,
      });
      setEvidenceFile(undefined);
      setStatusMessage(
        `Task ${selectedTask.taskId} marked fixed. ${formatMoney(recoveredAmount, currency)} logged to Historical Learning Engine.`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to mark task fixed.');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveNotes = async () => {
    if (!selectedTask) return;
    setSaving(true);
    setStatusMessage(null);
    setErrorMsg(null);
    try {
      await onSaveProgress(selectedTask.taskId, {
        notes,
        evidenceFileName,
        evidenceFile,
        completedStepNumbers: completedSteps,
      });
      setEvidenceFile(undefined);
      setStatusMessage('Progress notes and evidence saved.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save progress notes.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white px-6 py-5">
        <div>
          <h1 className="text-xl font-bold text-slate-900">
            Resolution Center &amp; Historical Learning Engine
          </h1>
          <p className="mt-1 text-xs text-slate-600">
            Execute operational playbooks, attach evidence, log resolution time, and record verified revenue recovery to train future confidence scores.
          </p>
        </div>
        <div className="flex items-center gap-6 tabular-nums">
          <div>
            <div className="text-xs text-slate-500">Pending Resolution</div>
            <div className="text-xl font-bold text-slate-900">{activeTasks.length}</div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Learned Resolutions</div>
            <div className="text-xl font-bold text-emerald-700">{learningHistory.length}</div>
          </div>
        </div>
      </div>

      {/* Main Split: Queue on Left, Active Resolution Workspace on Right */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Queue */}
        <div className="lg:col-span-4 rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="border-b border-slate-200 bg-slate-50 px-5 py-3 text-xs font-bold text-slate-700">
            Execution Queue ({activeTasks.length} open)
          </div>
          {activeTasks.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">
              {tasks.length === 0
                ? 'No tasks yet — upload marketplace exports to generate tasks.'
                : 'All active tasks have been resolved.'}
            </div>
          ) : activeTasks.length > VIRTUALIZE_QUEUE_THRESHOLD ? (
            <List
              rowComponent={VirtualQueueRow}
              rowCount={activeTasks.length}
              rowHeight={104}
              rowProps={{
                tasks: activeTasks,
                selectedTaskId: selectedTask?.taskId ?? null,
                currency,
                onSelectTask,
              }}
              defaultHeight={560}
              overscanCount={6}
              style={{ height: 560 }}
            />
          ) : (
            <div className="divide-y divide-slate-200 max-h-[600px] overflow-y-auto">
              {activeTasks.map((t) => {
                const isSelected = selectedTask?.taskId === t.taskId;
                return (
                  <button
                    key={t.taskId}
                    type="button"
                    onClick={() => onSelectTask(t.taskId)}
                    className={`w-full px-5 py-4 text-left transition-colors ${
                      isSelected ? 'bg-blue-50' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span
                        className={`font-bold uppercase ${
                          t.priority === 'critical' ? 'text-red-700' : 'text-amber-700'
                        }`}
                      >
                        {t.priority}
                      </span>
                      <span className="font-bold tabular-nums text-blue-800">
                        {formatMoney(t.recoverableRevenue, currency)} rec.
                      </span>
                    </div>
                    <div className="mt-1 text-sm font-bold text-slate-900">{t.productTitle}</div>
                    <div className="mt-0.5 text-xs text-slate-600">{t.issue}</div>
                    <div className="mt-1 text-[11px] text-slate-500">
                      {MARKETPLACE_COMMAND_CENTERS[t.platform].shortName} · {t.assignedTo}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Active Resolution Workspace */}
        <div className="lg:col-span-8 rounded-xl border border-slate-200 bg-white p-6">
          {!selectedTask ? (
            <div className="py-16 text-center">
              <CheckCircle2 className="mx-auto h-8 w-8 text-emerald-600" />
              <div className="mt-2 text-sm font-semibold text-slate-900">
                Select a task to execute and resolve
              </div>
            </div>
          ) : (
            <div className="space-y-6">
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-4">
                <div>
                  <div className="text-xs text-slate-500">
                    {selectedTask.taskId} · {MARKETPLACE_COMMAND_CENTERS[selectedTask.platform].name} · Assigned to{' '}
                    <span className="font-semibold text-slate-800">{selectedTask.assignedTo}</span>
                  </div>
                  <h2 className="mt-1 text-xl font-bold text-slate-900">
                    {selectedTask.issue} — {selectedTask.productTitle}
                  </h2>
                  <p className="mt-1 text-sm text-slate-600">{selectedTask.whyItHappened}</p>
                </div>

                <div className="text-right tabular-nums shrink-0">
                  <div className="text-xs text-slate-500">Task &amp; Validation Status</div>
                  <div className="text-sm font-bold text-slate-900">
                    {selectedTask.status} ·{' '}
                    <span className="capitalize text-blue-800">
                      {ledgerByDecisionId.get(selectedTask.decisionId)?.status ?? 'presented'}
                    </span>
                  </div>
                </div>
              </div>

              {/* Operational Playbook Interactive Checklist */}
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-5">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-bold text-slate-900">
                    {selectedTask.playbook.title}
                  </h3>
                  <span className="text-xs text-slate-500">
                    Expected: {selectedTask.playbook.expectedOutcome}
                  </span>
                </div>

                <div className="mt-3 space-y-2">
                  {selectedTask.playbook.steps.map((step) => {
                    const checked = completedSteps.includes(step.stepNumber);
                    return (
                      <label
                        key={step.stepNumber}
                        className="flex cursor-pointer items-start gap-3 rounded-md border border-slate-200 bg-white px-3.5 py-2.5 text-sm transition-colors hover:border-blue-600"
                      >
                        <input
                          type="checkbox"
                          disabled={!canWriteOperations}
                          checked={checked}
                          onChange={() => handleToggleStep(step.stepNumber)}
                          className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-700 disabled:opacity-50"
                        />
                        <span className={checked ? 'text-slate-400 line-through' : 'text-slate-900'}>
                          <span className="font-semibold">Step {step.stepNumber}:</span>{' '}
                          {step.instruction}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* Resolution Form: Notes, Evidence Upload, Resolution Time, Revenue Recovery */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="res-recovered" className="block text-xs font-semibold text-slate-700">
                    Verified Revenue Recovery ({currency}) — Predicted:{' '}
                    {formatMoney(selectedTask.recoverableRevenue, currency)}
                  </label>
                  <input
                    id="res-recovered"
                    type="number"
                    min={0}
                    disabled={!canWriteOperations}
                    value={recoveredAmount}
                    onChange={(e) => setRecoveredAmount(Math.max(0, Number(e.target.value) || 0))}
                    className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-semibold tabular-nums text-slate-900 focus:border-blue-700 focus:outline-none disabled:bg-slate-50"
                  />
                  {selectedTask.recoverableRevenue > 0 && (
                    <div className="mt-1 text-[11px] tabular-nums text-slate-500">
                      Realization vs Predicted:{' '}
                      <span className="font-semibold text-slate-800">
                        {Math.round((recoveredAmount / selectedTask.recoverableRevenue) * 100)}%
                      </span>
                    </div>
                  )}
                </div>

                <div>
                  <label htmlFor="res-hours" className="block text-xs font-semibold text-slate-700">
                    Resolution Time (Hours)
                  </label>
                  <input
                    id="res-hours"
                    type="number"
                    min={1}
                    value={resolutionHours}
                    onChange={(e) => setResolutionHours(Math.max(1, Number(e.target.value) || 1))}
                    className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-semibold tabular-nums text-slate-900 focus:border-blue-700 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="res-notes" className="block text-xs font-semibold text-slate-700">
                  Resolution Notes
                </label>
                <textarea
                  id="res-notes"
                  rows={3}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Document what was fixed, PO reference, Takealot ticket ID, or repricing confirmation..."
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-blue-700 focus:outline-none"
                />
              </div>

              {/* Upload Evidence */}
              <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-dashed border-slate-300 bg-slate-50 px-4 py-3">
                <div className="flex items-center gap-3 text-xs">
                  <FileUp className="h-4 w-4 text-slate-500" />
                  <div>
                    <div className="font-semibold text-slate-800">
                      {evidenceFileName ? `Evidence attached: ${evidenceFileName}` : 'Attach Resolution Evidence (Screenshot, PO PDF, Feed Receipt)'}
                    </div>
                  </div>
                </div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".pdf,.png,.jpg,.jpeg,.webp,.csv,.txt"
                  onChange={(e) => handleEvidencePick(e.target.files?.[0])}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={!canWriteOperations}
                  onClick={() => fileInputRef.current?.click()}
                  className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-100 disabled:opacity-50 whitespace-nowrap"
                >
                  Upload Evidence
                </button>
              </div>

              {errorMsg && (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-medium text-red-900">
                  <span>{errorMsg}</span>
                  <button
                    type="button"
                    onClick={() => setErrorMsg(null)}
                    className="underline shrink-0"
                  >
                    Dismiss
                  </button>
                </div>
              )}

              {statusMessage && (
                <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-900">
                  <Check className="h-4 w-4 text-emerald-700" />
                  {statusMessage}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-end gap-3 border-t border-slate-200 pt-4">
                <button
                  type="button"
                  onClick={handleSaveNotes}
                  disabled={!canWriteOperations || saving}
                  className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-60"
                >
                  Save Notes &amp; Progress
                </button>
                {selectedTask.status !== 'Resolved' && (
                  <button
                    type="button"
                    onClick={handleMarkFixed}
                    disabled={!canWriteOperations || saving}
                    className="inline-flex items-center gap-2 rounded-lg bg-emerald-700 px-5 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
                  >
                    <ShieldCheck className="h-4 w-4" />
                    Mark Fixed &amp; Record Recovery
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Historical Learning Engine Ledger */}
      <section className="rounded-xl border border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-6 py-4">
          <h2 className="text-base font-bold text-slate-900">
            Historical Learning Engine ({learningHistory.length} Recorded Outcomes)
          </h2>
          <p className="text-xs text-slate-500">
            Every resolved issue stores resolution time, evidence, and recovered revenue to calibrate future confidence scores.
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-500">
              <tr>
                <th className="px-6 py-3 font-semibold">Resolved Issue</th>
                <th className="px-4 py-3 font-semibold">Marketplace &amp; Team</th>
                <th className="px-4 py-3 font-semibold">Time To Resolve</th>
                <th className="px-4 py-3 text-right font-semibold">Recovered Revenue</th>
                <th className="px-6 py-3 font-semibold">Evidence &amp; Outcome Notes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {learningHistory.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-6 py-8 text-center text-xs text-slate-500">
                    No resolved outcomes recorded yet. Mark an execution task fixed above to record verified recovery in the Historical Learning Engine.
                  </td>
                </tr>
              ) : (() => {
                const totalLrnPages = Math.max(1, Math.ceil(learningHistory.length / TABLE_PAGE_SIZE));
                const safeLrnPage = Math.min(learningPage, totalLrnPages);
                return learningHistory
                  .slice((safeLrnPage - 1) * TABLE_PAGE_SIZE, safeLrnPage * TABLE_PAGE_SIZE)
                  .map((lrn) => {
                    const isSuperseded = lrn.status === 'superseded';
                    return (
                      <tr
                        key={lrn.id}
                        className={`align-top ${isSuperseded ? 'bg-amber-50/40 text-slate-500' : 'hover:bg-slate-50/70'}`}
                      >
                        <td className="px-6 py-4">
                          <div className="flex items-center gap-2">
                            <span className={`text-sm font-bold ${isSuperseded ? 'line-through text-slate-500' : 'text-slate-900'}`}>
                              {lrn.issueType}
                            </span>
                            {isSuperseded && (
                              <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-amber-800">
                                Superseded
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 text-slate-600">
                            {lrn.productTitle} ({lrn.sku})
                          </div>
                        </td>
                        <td className="px-4 py-4 whitespace-nowrap">
                          <div className="font-semibold text-slate-900">
                            {MARKETPLACE_COMMAND_CENTERS[lrn.marketplace].name}
                          </div>
                          <div className="text-slate-500">{lrn.assignedTeam}</div>
                        </td>
                        <td className="px-4 py-4 whitespace-nowrap tabular-nums">
                          <span className="font-bold text-slate-900">{lrn.timeToResolveLabel}</span>
                          <div className="text-[11px] text-slate-500">
                            {formatCompactDate(lrn.resolvedAt)}
                          </div>
                        </td>
                        <td
                          className={`px-4 py-4 text-right font-bold tabular-nums whitespace-nowrap ${
                            isSuperseded ? 'line-through text-slate-400' : 'text-emerald-700'
                          }`}
                        >
                          {formatMoney(lrn.recoveredRevenue, currency)}
                        </td>
                        <td className="px-6 py-4 max-w-[300px]">
                          <div className="text-slate-800">{lrn.notes}</div>
                          {isSuperseded && lrn.supersededReason && (
                            <div className="mt-1 text-[11px] font-medium text-amber-800">
                              {lrn.supersededReason}
                            </div>
                          )}
                          {lrn.evidenceFileName && (
                            <div className="mt-1 text-[11px] font-medium text-blue-800">
                              Evidence: {lrn.evidenceFileName}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  });
              })()}
            </tbody>
          </table>
        </div>
        {learningHistory.length > TABLE_PAGE_SIZE && (() => {
          const totalLrnPages = Math.ceil(learningHistory.length / TABLE_PAGE_SIZE);
          const safeLrnPage = Math.min(learningPage, totalLrnPages);
          return (
            <div className="flex items-center justify-between border-t border-slate-200 px-6 py-3 text-xs text-slate-600">
              <span className="tabular-nums">
                Showing {(safeLrnPage - 1) * TABLE_PAGE_SIZE + 1}–
                {Math.min(safeLrnPage * TABLE_PAGE_SIZE, learningHistory.length)} of {learningHistory.length} outcomes
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={safeLrnPage <= 1}
                  onClick={() => setLearningPage((p) => Math.max(1, p - 1))}
                  className="rounded border border-slate-200 px-2.5 py-1 font-medium hover:bg-slate-50 disabled:opacity-50"
                >
                  Previous
                </button>
                <span className="tabular-nums">Page {safeLrnPage} / {totalLrnPages}</span>
                <button
                  type="button"
                  disabled={safeLrnPage >= totalLrnPages}
                  onClick={() => setLearningPage((p) => Math.min(totalLrnPages, p + 1))}
                  className="rounded border border-slate-200 px-2.5 py-1 font-medium hover:bg-slate-50 disabled:opacity-50"
                >
                  Next
                </button>
              </div>
            </div>
          );
        })()}
      </section>
      {/* Recommendation Accuracy, Validation Funnel & Continuous Improvement */}
      <section className="rounded-xl border border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-6 py-4">
          <h2 className="text-base font-bold text-slate-900">
            Recommendation Accuracy Tracking &amp; Validation Engine
          </h2>
          <p className="mt-0.5 text-xs text-slate-600">
            {recommendationAccuracy.continuousImprovementSummary}
          </p>
        </div>

        {/* Lifecycle Funnel Metrics */}
        <div className="grid grid-cols-2 divide-y divide-slate-200 border-b border-slate-200 sm:grid-cols-4 lg:grid-cols-8 lg:divide-x lg:divide-y-0 tabular-nums">
          <div className="p-4">
            <div className="text-[11px] text-slate-500">Presented</div>
            <div className="mt-1 text-lg font-bold text-slate-900">
              {recommendationAccuracy.totalPresented}
            </div>
          </div>
          <div className="p-4">
            <div className="text-[11px] text-slate-500">Accepted</div>
            <div className="mt-1 text-lg font-bold text-blue-800">
              {recommendationAccuracy.acceptedCount}
            </div>
          </div>
          <div className="p-4">
            <div className="text-[11px] text-slate-500">Rejected</div>
            <div className="mt-1 text-lg font-bold text-red-700">
              {recommendationAccuracy.rejectedCount}
            </div>
          </div>
          <div className="p-4">
            <div className="text-[11px] text-slate-500">Implemented</div>
            <div className="mt-1 text-lg font-bold text-amber-700">
              {recommendationAccuracy.implementedCount}
            </div>
          </div>
          <div className="p-4">
            <div className="text-[11px] text-slate-500">Verified</div>
            <div className="mt-1 text-lg font-bold text-emerald-700">
              {recommendationAccuracy.verifiedCount}
            </div>
          </div>
          <div className="p-4">
            <div className="text-[11px] text-slate-500">Acceptance Rate</div>
            <div className="mt-1 text-lg font-bold text-slate-900">
              {recommendationAccuracy.acceptedCount + recommendationAccuracy.rejectedCount > 0
                ? `${recommendationAccuracy.acceptanceRatePct}%`
                : '—'}
            </div>
          </div>
          <div className="p-4">
            <div className="text-[11px] text-slate-500">Recovery Accuracy</div>
            <div className="mt-1 text-lg font-bold text-emerald-700">
              {recommendationAccuracy.verifiedCount > 0
                ? `${recommendationAccuracy.revenueValidationAccuracyPct}%`
                : '—'}
            </div>
          </div>
          <div className="p-4">
            <div className="text-[11px] text-slate-500">Issue Fix Validated</div>
            <div className="mt-1 text-lg font-bold text-slate-900">
              {recommendationAccuracy.verifiedCount > 0
                ? `${recommendationAccuracy.issueResolutionValidationRatePct}%`
                : '—'}
            </div>
          </div>
        </div>

        {/* Rejection Reasons + Historical Category Performance */}
        <div className="grid grid-cols-1 gap-6 p-6 lg:grid-cols-12 border-b border-slate-200">
          <div className="lg:col-span-4">
            <h3 className="text-sm font-bold text-slate-900">Rejection Reasons</h3>
            {recommendationAccuracy.rejectionReasons.length === 0 ? (
              <p className="mt-2 text-xs text-slate-500">
                No rejected recommendations recorded. Rejecting a recommendation in the War Room logs its reason here and down-weights similar future suggestions.
              </p>
            ) : (
              <div className="mt-3 space-y-2 text-xs">
                {recommendationAccuracy.rejectionReasons.map((item) => (
                  <div
                    key={item.reason}
                    className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 tabular-nums"
                  >
                    <span className="font-medium text-slate-800">{item.label}</span>
                    <span className="font-bold text-red-700">
                      {item.count} ({item.sharePct}%)
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="lg:col-span-8">
            <h3 className="text-sm font-bold text-slate-900">
              Historical Recommendation Performance &amp; Priority Calibration
            </h3>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="py-2 pr-3 font-semibold">Marketplace &amp; Rule</th>
                    <th className="py-2 px-2 text-right font-semibold">Pres / Acc / Rej</th>
                    <th className="py-2 px-2 text-right font-semibold">Impl / Ver</th>
                    <th className="py-2 px-2 text-right font-semibold">Verified Recovery</th>
                    <th className="py-2 pl-2 text-right font-semibold">Learned Weight</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 tabular-nums">
                  {recommendationAccuracy.categoryPerformance.map((cp) => (
                    <tr key={cp.key}>
                      <td className="py-2 pr-3">
                        <div className="font-semibold text-slate-900">
                          {MARKETPLACE_COMMAND_CENTERS[cp.channel].shortName} · {cp.categoryLabel}
                        </div>
                        <div className="text-[11px] text-slate-500">{cp.adjustmentNote}</div>
                      </td>
                      <td className="py-2 px-2 text-right whitespace-nowrap">
                        {cp.presented} / <span className="text-blue-800 font-semibold">{cp.accepted}</span> /{' '}
                        <span className="text-red-700 font-semibold">{cp.rejected}</span>
                      </td>
                      <td className="py-2 px-2 text-right whitespace-nowrap">
                        {cp.implemented} / <span className="text-emerald-700 font-semibold">{cp.verified}</span>
                      </td>
                      <td className="py-2 px-2 text-right font-bold text-emerald-700 whitespace-nowrap">
                        {cp.verified > 0
                          ? `${formatMoney(cp.verifiedRecoveryTotal, currency)} (${cp.recoveryAccuracyPct}%)`
                          : '—'}
                      </td>
                      <td className="py-2 pl-2 text-right font-bold whitespace-nowrap">
                        <span
                          className={
                            cp.learnedPriorityMultiplier > 1
                              ? 'text-emerald-700'
                              : cp.learnedPriorityMultiplier < 1
                                ? 'text-red-700'
                                : 'text-slate-700'
                          }
                        >
                          {cp.learnedPriorityMultiplier.toFixed(2)}x
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Per-Recommendation Lifecycle & Outcome Validation Table */}
        {validationError && (
          <div className="mx-6 my-3 flex items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-medium text-red-900">
            <span>{validationError}</span>
            <button
              type="button"
              onClick={() => setValidationError(null)}
              className="underline shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-500">
              <tr>
                <th className="px-6 py-3 font-semibold">Recommendation</th>
                <th className="px-4 py-3 font-semibold">Lifecycle Stage</th>
                <th className="px-4 py-3 text-right font-semibold">Predicted Margin</th>
                <th className="px-4 py-3 text-right font-semibold">Verified Recovery</th>
                <th className="px-4 py-3 font-semibold">Issue Resolution Validation</th>
                <th className="px-6 py-3 text-right font-semibold">Validate</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {(() => {
                const totalLedgerPages = Math.max(1, Math.ceil(recommendationLedger.length / TABLE_PAGE_SIZE));
                const safeLedgerPage = Math.min(ledgerPage, totalLedgerPages);
                return recommendationLedger
                  .slice((safeLedgerPage - 1) * TABLE_PAGE_SIZE, safeLedgerPage * TABLE_PAGE_SIZE)
                  .map((entry) => (
                <tr key={entry.decisionId} className="align-top hover:bg-slate-50/70">
                  <td className="px-6 py-3.5">
                    <div className="font-bold text-slate-900">{entry.issue}</div>
                    <div className="text-slate-600">
                      {entry.productTitle} ({MARKETPLACE_COMMAND_CENTERS[entry.channel].shortName} · {entry.sku})
                    </div>
                  </td>
                  <td className="px-4 py-3.5 whitespace-nowrap">
                    <span
                      className={`font-bold uppercase ${
                        entry.status === 'verified'
                          ? 'text-emerald-700'
                          : entry.status === 'implemented'
                            ? 'text-amber-700'
                            : entry.status === 'accepted'
                              ? 'text-blue-800'
                              : entry.status === 'rejected'
                                ? 'text-red-700'
                                : 'text-slate-700'
                      }`}
                    >
                      {entry.status}
                    </span>
                    {entry.rejectionReason && (
                      <div className="mt-0.5 text-[11px] text-red-700">
                        {REJECTION_REASON_LABELS[entry.rejectionReason]}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3.5 text-right font-semibold tabular-nums text-slate-900 whitespace-nowrap">
                    {formatMoney(entry.predictedRecoverableMargin, currency)}
                  </td>
                  <td className="px-4 py-3.5 text-right font-bold tabular-nums text-emerald-700 whitespace-nowrap">
                    {entry.status === 'verified'
                      ? formatMoney(entry.verifiedRevenueRecovered, currency)
                      : '—'}
                  </td>
                  <td className="px-4 py-3.5 max-w-[280px]">
                    {entry.issueValidationDetail ? (
                      <div>
                        <span
                          className={`font-semibold ${
                            entry.issueValidationStatus === 'verified_fixed'
                              ? 'text-emerald-700'
                              : 'text-amber-700'
                          }`}
                        >
                          {entry.issueValidationStatus === 'verified_fixed'
                            ? 'Verified Fixed'
                            : entry.issueValidationStatus === 'partial_fix'
                              ? 'Partial Fix'
                              : 'Pending Re-upload'}
                        </span>
                        <div className="text-[11px] text-slate-600">
                          {entry.issueValidationDetail}
                        </div>
                      </div>
                    ) : (
                      <span className="text-slate-400">Awaiting execution</span>
                    )}
                  </td>
                  <td className="px-6 py-3.5 text-right whitespace-nowrap">
                    {entry.status === 'rejected' ? (
                      <button
                        type="button"
                        disabled={!canWriteOperations || validationBusyId === entry.decisionId}
                        onClick={async () => {
                          setValidationError(null);
                          setValidationBusyId(entry.decisionId);
                          try {
                            await onRecommendationFeedback(entry.decisionId, { outcome: 'restore' });
                          } catch (err) {
                            setValidationError(
                              err instanceof Error
                                ? err.message
                                : 'Failed to restore recommendation.',
                            );
                          } finally {
                            setValidationBusyId(null);
                          }
                        }}
                        className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                      >
                        Restore
                      </button>
                    ) : validatingId === entry.decisionId ? (
                      <div className="flex flex-col items-end gap-1.5">
                        <input
                          type="number"
                          min={0}
                          value={validateAmount}
                          onChange={(e) => setValidateAmount(Math.max(0, Number(e.target.value) || 0))}
                          className="w-28 rounded border border-slate-300 px-2 py-1 text-xs tabular-nums"
                        />
                        <input
                          type="text"
                          value={validateNotes}
                          onChange={(e) => setValidateNotes(e.target.value)}
                          placeholder="Validation note"
                          className="w-40 rounded border border-slate-300 px-2 py-1 text-xs"
                        />
                        <div className="flex gap-1.5">
                          <button
                            type="button"
                            disabled={!canWriteOperations || validationBusyId === entry.decisionId}
                            onClick={async () => {
                              setValidationError(null);
                              setValidationBusyId(entry.decisionId);
                              try {
                                await onValidateRecommendation(entry.decisionId, {
                                  verifiedRevenueRecovered: Math.max(0, Number(validateAmount) || 0),
                                  validationNotes: validateNotes,
                                  issueResolvedConfirmed: true,
                                });
                                setValidatingId(null);
                                setValidateNotes('');
                              } catch (err) {
                                setValidationError(
                                  err instanceof Error
                                    ? err.message
                                    : 'Failed to validate recommendation outcome.',
                                );
                              } finally {
                                setValidationBusyId(null);
                              }
                            }}
                            className="rounded bg-emerald-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
                          >
                            Confirm
                          </button>
                          <button
                            type="button"
                            onClick={() => setValidatingId(null)}
                            className="rounded border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-600"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={!canWriteOperations}
                        onClick={() => {
                          setValidatingId(entry.decisionId);
                          setValidateAmount(
                            entry.verifiedRevenueRecovered > 0
                              ? entry.verifiedRevenueRecovered
                              : entry.predictedRecoverableMargin,
                          );
                          setValidateNotes(entry.validationNotes || '');
                        }}
                        className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-blue-800 hover:bg-blue-50 disabled:opacity-50"
                      >
                        {entry.status === 'verified' ? 'Re-validate' : 'Verify Outcome'}
                      </button>
                    )}
                  </td>
                </tr>
              ));
              })()}
            </tbody>
          </table>
        </div>
        {recommendationLedger.length > TABLE_PAGE_SIZE && (() => {
          const totalLedgerPages = Math.ceil(recommendationLedger.length / TABLE_PAGE_SIZE);
          const safeLedgerPage = Math.min(ledgerPage, totalLedgerPages);
          return (
            <div className="flex items-center justify-between border-t border-slate-200 px-6 py-3 text-xs text-slate-600">
              <span className="tabular-nums">
                Showing {(safeLedgerPage - 1) * TABLE_PAGE_SIZE + 1}–
                {Math.min(safeLedgerPage * TABLE_PAGE_SIZE, recommendationLedger.length)} of {recommendationLedger.length} recommendations
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={safeLedgerPage <= 1}
                  onClick={() => setLedgerPage((p) => Math.max(1, p - 1))}
                  className="rounded border border-slate-200 px-2.5 py-1 font-medium hover:bg-slate-50 disabled:opacity-50"
                >
                  Previous
                </button>
                <span className="tabular-nums">Page {safeLedgerPage} / {totalLedgerPages}</span>
                <button
                  type="button"
                  disabled={safeLedgerPage >= totalLedgerPages}
                  onClick={() => setLedgerPage((p) => Math.min(totalLedgerPages, p + 1))}
                  className="rounded border border-slate-200 px-2.5 py-1 font-medium hover:bg-slate-50 disabled:opacity-50"
                >
                  Next
                </button>
              </div>
            </div>
          );
        })()}
      </section>
    </div>
  );
};
