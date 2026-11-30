import React, { useMemo, useState } from 'react';
import { CheckCircle2, Search } from 'lucide-react';
import { MARKETPLACE_COMMAND_CENTERS } from '../engine/connectors.ts';
import {
  CurrencyCode,
  ExecutionTask,
  SmartOwnerRole,
  TaskStatus,
} from '../engine/types.ts';
import { formatMoney } from '../utils/format.ts';

interface TaskEngineViewProps {
  tasks: ExecutionTask[];
  todayDate: string;
  currency: CurrencyCode;
  onUpdateTask: (
    taskId: string,
    patch: { status?: TaskStatus; assignedTo?: SmartOwnerRole; dueDate?: string },
  ) => Promise<void> | void;
  onOpenResolution: (task: ExecutionTask) => void;
  canWriteOperations?: boolean;
}

const ALL_STATUSES: TaskStatus[] = [
  'Open',
  'In Progress',
  'Blocked',
  'Waiting',
  'Resolved',
  'Cancelled',
];

const SMART_ROLES: SmartOwnerRole[] = [
  'Inventory Manager',
  'Content Manager',
  'Ecommerce Manager',
  'Marketplace Manager',
  'Vendor Operations Manager',
  'Operations Director',
];

const TASKS_PER_PAGE = 50;

export const TaskEngineView: React.FC<TaskEngineViewProps> = ({
  tasks,
  todayDate,
  currency,
  onUpdateTask,
  onOpenResolution,
  canWriteOperations = true,
}) => {
  const [statusFilter, setStatusFilter] = useState<'active' | TaskStatus>('active');
  const [roleFilter, setRoleFilter] = useState<'all' | SmartOwnerRole>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [updatingTaskId, setUpdatingTaskId] = useState<string | null>(null);

  const handleTaskChange = async (
    taskId: string,
    patch: { status?: TaskStatus; assignedTo?: SmartOwnerRole; dueDate?: string },
  ) => {
    setErrorMsg(null);
    setUpdatingTaskId(taskId);
    try {
      await onUpdateTask(taskId, patch);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update task.');
    } finally {
      setUpdatingTaskId(null);
    }
  };

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return tasks.filter((t) => {
      if (statusFilter === 'active' && (t.status === 'Resolved' || t.status === 'Cancelled')) {
        return false;
      }
      if (statusFilter !== 'active' && t.status !== statusFilter) return false;
      if (roleFilter !== 'all' && t.assignedTo !== roleFilter) return false;
      if (q) {
        const hay = `${t.taskId} ${t.sku} ${t.productTitle} ${t.issue} ${t.assignedTo}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [tasks, statusFilter, roleFilter, searchQuery]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / TASKS_PER_PAGE));
  const safePage = Math.min(page, totalPages);
  const paginatedTasks = filtered.slice((safePage - 1) * TASKS_PER_PAGE, safePage * TASKS_PER_PAGE);

  const { activeTasks, overdueCount, dueTodayCount, activeImpactTotal } = useMemo(() => {
    const active: ExecutionTask[] = [];
    let overdue = 0;
    let dueToday = 0;
    let impact = 0;
    for (const t of tasks) {
      if (t.status !== 'Resolved' && t.status !== 'Cancelled') {
        active.push(t);
        if (t.dueDate < todayDate) overdue += 1;
        if (t.dueDate <= todayDate) dueToday += 1;
        impact += t.recoverableRevenue;
      }
    }
    return {
      activeTasks: active,
      overdueCount: overdue,
      dueTodayCount: dueToday,
      activeImpactTotal: impact,
    };
  }, [tasks, todayDate]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white px-6 py-5">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Task Engine &amp; Smart Assignments</h1>
          <p className="mt-1 text-xs text-slate-600">
            Every detected issue creates an owned task with due dates, operational playbooks, and 6 execution statuses.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-6 tabular-nums">
          <div>
            <div className="text-xs text-slate-500">Due Today</div>
            <div className="text-xl font-bold text-slate-900">{dueTodayCount}</div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Overdue</div>
            <div className="text-xl font-bold text-red-700">{overdueCount}</div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Active Revenue Impact</div>
            <div className="text-xl font-bold text-blue-800">
              {formatMoney(activeImpactTotal, currency)}
            </div>
          </div>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white px-5 py-3.5">
        <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => {
              setStatusFilter('active');
              setPage(1);
            }}
            className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
              statusFilter === 'active' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            All Active ({activeTasks.length})
          </button>
          {ALL_STATUSES.map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => {
                setStatusFilter(st);
                setPage(1);
              }}
              className={`rounded-md px-2.5 py-1.5 text-xs font-medium whitespace-nowrap ${
                statusFilter === st ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              {st}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <select
            value={roleFilter}
            onChange={(e) => {
              setRoleFilter(e.target.value as 'all' | SmartOwnerRole);
              setPage(1);
            }}
            aria-label="Filter by assigned team"
            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 focus:border-blue-700 focus:outline-none"
          >
            <option value="all">All Assigned Teams</option>
            {SMART_ROLES.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>

          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setPage(1);
              }}
              placeholder="Search task, SKU..."
              className="w-48 rounded-lg border border-slate-200 bg-white py-1.5 pl-8 pr-3 text-xs text-slate-900 focus:border-blue-700 focus:outline-none"
            />
          </div>
        </div>
      </div>

      {errorMsg && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-medium text-red-900">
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

      {/* Tasks Table / Cards */}
      {filtered.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white px-6 py-12 text-center">
          <CheckCircle2 className="mx-auto h-8 w-8 text-emerald-600" />
          <h3 className="mt-3 text-sm font-semibold text-slate-900">No tasks match this filter</h3>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-500">
              <tr>
                <th className="px-5 py-3 font-semibold">Issue &amp; Platform</th>
                <th className="px-4 py-3 font-semibold">Priority</th>
                <th className="px-4 py-3 text-right font-semibold">Revenue Impact</th>
                <th className="px-4 py-3 font-semibold">Assigned To</th>
                <th className="px-4 py-3 font-semibold">Due Date</th>
                <th className="px-4 py-3 font-semibold">Status</th>
                <th className="px-5 py-3 text-right font-semibold">Execution</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {paginatedTasks.map((t) => {
                const isOverdue =
                  t.dueDate < todayDate && t.status !== 'Resolved' && t.status !== 'Cancelled';
                return (
                  <tr key={t.taskId} className="align-top hover:bg-slate-50/70">
                    <td className="px-5 py-4 max-w-[300px]">
                      <div className="text-[11px] font-medium text-slate-500">
                        {t.taskId} · {MARKETPLACE_COMMAND_CENTERS[t.platform].name} · {t.sku}
                      </div>
                      <div className="mt-0.5 text-sm font-bold text-slate-900">
                        {t.issue} — {t.productTitle}
                      </div>
                      <div className="mt-1 text-slate-600">{t.whatMustBeDone}</div>
                    </td>

                    <td className="px-4 py-4 whitespace-nowrap">
                      <span
                        className={`font-bold uppercase ${
                          t.priority === 'critical'
                            ? 'text-red-700'
                            : t.priority === 'high'
                              ? 'text-amber-700'
                              : 'text-slate-700'
                        }`}
                      >
                        {t.priority}
                      </span>
                    </td>

                    <td className="px-4 py-4 text-right whitespace-nowrap tabular-nums">
                      <div className="text-sm font-bold text-red-700">
                        {formatMoney(t.netMarginRisk14d, currency)}
                      </div>
                      <div className="text-[11px] text-blue-800">
                        {formatMoney(t.recoverableRevenue, currency)} rec. ({t.confidenceScore}%)
                      </div>
                    </td>

                    <td className="px-4 py-4 whitespace-nowrap">
                      <select
                        value={t.assignedTo}
                        disabled={!canWriteOperations || updatingTaskId === t.taskId}
                        onChange={(e) =>
                          void handleTaskChange(t.taskId, {
                            assignedTo: e.target.value as SmartOwnerRole,
                          })
                        }
                        aria-label={`Assign ${t.taskId}`}
                        className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-800 focus:border-blue-700 focus:outline-none disabled:opacity-60"
                      >
                        {SMART_ROLES.map((r) => (
                          <option key={r} value={r}>
                            {r}
                          </option>
                        ))}
                      </select>
                    </td>

                    <td className="px-4 py-4 whitespace-nowrap">
                      <input
                        type="date"
                        value={t.dueDate}
                        disabled={!canWriteOperations || updatingTaskId === t.taskId}
                        onChange={(e) => void handleTaskChange(t.taskId, { dueDate: e.target.value })}
                        aria-label={`Due date for ${t.taskId}`}
                        className={`rounded-md border px-2 py-1 text-xs tabular-nums focus:border-blue-700 focus:outline-none disabled:opacity-60 ${
                          isOverdue
                            ? 'border-red-300 bg-red-50 font-semibold text-red-800'
                            : 'border-slate-200 bg-white text-slate-800'
                        }`}
                      />
                      {isOverdue && (
                        <div className="mt-0.5 text-[11px] font-semibold text-red-700">
                          Overdue
                        </div>
                      )}
                    </td>

                    <td className="px-4 py-4 whitespace-nowrap">
                      <select
                        value={t.status}
                        disabled={!canWriteOperations || updatingTaskId === t.taskId}
                        onChange={(e) =>
                          void handleTaskChange(t.taskId, { status: e.target.value as TaskStatus })
                        }
                        aria-label={`Status for ${t.taskId}`}
                        className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-semibold text-slate-900 focus:border-blue-700 focus:outline-none disabled:opacity-60"
                      >
                        {ALL_STATUSES.map((st) => (
                          <option key={st} value={st}>
                            {st}
                          </option>
                        ))}
                      </select>
                    </td>

                    <td className="px-5 py-4 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => onOpenResolution(t)}
                        className="rounded-md bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-800"
                      >
                        {t.status === 'Resolved' ? 'View Outcome' : 'Resolve'}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {totalPages > 1 && (
            <div className="flex items-center justify-between border-t border-slate-200 px-5 py-3 text-xs text-slate-600">
              <span className="tabular-nums">
                Showing {(safePage - 1) * TASKS_PER_PAGE + 1}–
                {Math.min(safePage * TASKS_PER_PAGE, filtered.length)} of {filtered.length} tasks
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="rounded border border-slate-200 px-2.5 py-1 font-medium hover:bg-slate-50 disabled:opacity-50"
                >
                  Previous
                </button>
                <span className="tabular-nums">
                  Page {safePage} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="rounded border border-slate-200 px-2.5 py-1 font-medium hover:bg-slate-50 disabled:opacity-50"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
