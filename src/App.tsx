import React, { useEffect, useState } from 'react';
import {
  BarChart3,
  CheckSquare,
  FileText,
  Layers,
  Loader2,
  Mail,
  Printer,
  ShieldAlert,
  ShieldCheck,
  Upload,
  Menu,
  X,
} from 'lucide-react';
import { AuthGate } from './components/AuthGate.tsx';
import { CeoMonthlyImpactView } from './components/CeoMonthlyImpactView.tsx';
import { DataConnectorsView } from './components/DataConnectorsView.tsx';
import { EmailView } from './components/EmailView.tsx';
import { MarketplaceCommandCenter } from './components/MarketplaceCommandCenter.tsx';
import { OperationsWarRoom } from './components/OperationsWarRoom.tsx';
import { PrintablePdfView } from './components/PrintablePdfView.tsx';
import { ResolutionCenter } from './components/ResolutionCenter.tsx';
import { TaskEngineView } from './components/TaskEngineView.tsx';
import { DEFAULT_MERCHANT_RECORDS } from './engine/connectors.ts';
import { buildWarRoomSnapshot } from './engine/diagnostics.ts';
import {
  ChannelId,
  CurrencyCode,
  ExecutionTask,
  MarketplaceFeedSlotId,
  RejectionReason,
  RoleActionPackId,
  SmartOwnerRole,
  TaskOverride,
  TaskStatus,
  WarRoomSnapshot,
} from './engine/types.ts';
import { useAuth } from './lib/authContext.tsx';
import {
  askSupabaseOperationsDirector,
  clearSlotInSupabase,
  fetchSupabaseWarRoomSnapshot,
  generateDailyBriefInSupabase,
  generatePdfReportInSupabase,
  submitRecommendationFeedbackToSupabase,
  updateTaskInSupabase,
  updateWorkspaceCurrencyInSupabase,
  uploadSlotToSupabase,
  validateRecommendationInSupabase,
} from './lib/supabaseOpsService.ts';

type NavView =
  | 'warroom'
  | 'channels'
  | 'tasks'
  | 'resolution'
  | 'ceo'
  | 'upload'
  | 'email'
  | 'pdf';

const NAV_ITEMS: {
  id: NavView;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}[] = [
  { id: 'warroom', label: 'Operations War Room', icon: ShieldAlert },
  { id: 'channels', label: 'Marketplace Centers', icon: Layers },
  { id: 'tasks', label: 'Task Engine', icon: CheckSquare },
  { id: 'resolution', label: 'Resolution Center', icon: ShieldCheck },
  { id: 'ceo', label: 'CEO Mode & Impact', icon: BarChart3 },
  { id: 'upload', label: 'Marketplace Data Centers', icon: Upload },
  { id: 'email', label: 'Email View', icon: Mail },
  { id: 'pdf', label: 'Printable PDF View', icon: FileText },
];

export default function App() {
  const {
    supabaseEnabled,
    loading: authLoading,
    user,
    profile,
    activeWorkspaceId,
    activeWorkspaceRole,
    signOut,
  } = useAuth();

  const [activeView, setActiveView] = useState<NavView>('warroom');
  const [selectedChannel, setSelectedChannel] = useState<ChannelId>('takealot');
  const [focusedTaskId, setFocusedTaskId] = useState<string | null>(null);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const [snapshot, setSnapshot] = useState<WarRoomSnapshot>(() =>
    buildWarRoomSnapshot(DEFAULT_MERCHANT_RECORDS),
  );
  const [loadingInitial, setLoadingInitial] = useState(true);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      if (supabaseEnabled) {
        if (authLoading || !user || !activeWorkspaceId) {
          if (!authLoading) setLoadingInitial(false);
          return;
        }
        setLoadingInitial(true);
        try {
          const liveSnapshot = await fetchSupabaseWarRoomSnapshot(activeWorkspaceId);
          if (!cancelled) setSnapshot(liveSnapshot);
        } finally {
          if (!cancelled) setLoadingInitial(false);
        }
        return;
      }

      try {
        const res = await fetch('/api/ops/state');
        if (res.ok) {
          const data = await res.json();
          if (!cancelled && data.snapshot) {
            setSnapshot(data.snapshot as WarRoomSnapshot);
          }
        }
      } catch {
        // Fallback already initialized with deterministic engine
      } finally {
        if (!cancelled) setLoadingInitial(false);
      }
    };
    load();
    return () => {
      cancelled = true;
    };
  }, [supabaseEnabled, authLoading, user?.id, activeWorkspaceId]);

  if (supabaseEnabled && authLoading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-slate-500" />
      </div>
    );
  }

  if (supabaseEnabled && (!user || !activeWorkspaceId)) {
    return <AuthGate />;
  }

  const handleUpdateTask = async (
    taskId: string,
    patch: TaskOverride & { resolutionHoursOverride?: number },
  ) => {
    if (supabaseEnabled && activeWorkspaceId && user) {
      const next = await updateTaskInSupabase({
        workspaceId: activeWorkspaceId,
        userId: user.id,
        taskCode: taskId,
        patch,
      });
      setSnapshot(next);
      return;
    }

    const res = await fetch(`/api/ops/tasks/${encodeURIComponent(taskId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (res.ok) {
      const data = await res.json();
      setSnapshot(data.snapshot as WarRoomSnapshot);
    }
  };

  const handleTaskQuickUpdate = (
    taskId: string,
    patch: { status?: TaskStatus; assignedTo?: SmartOwnerRole; dueDate?: string },
  ) => {
    void handleUpdateTask(taskId, patch);
  };

  const handleRecommendationFeedback = async (
    decisionId: string,
    payload: {
      outcome: 'accepted' | 'rejected' | 'implemented' | 'restore';
      rejectionReason?: RejectionReason;
      rejectionNote?: string;
    },
  ) => {
    if (supabaseEnabled && activeWorkspaceId && user) {
      const next = await submitRecommendationFeedbackToSupabase({
        workspaceId: activeWorkspaceId,
        userId: user.id,
        decisionKey: decisionId,
        payload,
      });
      setSnapshot(next);
      return;
    }

    const res = await fetch(
      `/api/ops/recommendations/${encodeURIComponent(decisionId)}/feedback`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
    );
    if (res.ok) {
      const data = await res.json();
      setSnapshot(data.snapshot as WarRoomSnapshot);
    }
  };

  const handleValidateRecommendation = async (
    decisionId: string,
    payload: {
      verifiedRevenueRecovered: number;
      validationNotes?: string;
      issueResolvedConfirmed?: boolean;
    },
  ) => {
    if (supabaseEnabled && activeWorkspaceId && user) {
      const next = await validateRecommendationInSupabase({
        workspaceId: activeWorkspaceId,
        userId: user.id,
        decisionKey: decisionId,
        payload,
      });
      setSnapshot(next);
      return;
    }

    const res = await fetch(
      `/api/ops/recommendations/${encodeURIComponent(decisionId)}/validate`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
    );
    if (res.ok) {
      const data = await res.json();
      setSnapshot(data.snapshot as WarRoomSnapshot);
    }
  };

  const handleOpenResolution = (task: ExecutionTask) => {
    setFocusedTaskId(task.taskId);
    setActiveView('resolution');
  };

  const handleOpenChannelCenter = (ch: ChannelId) => {
    setSelectedChannel(ch);
    setActiveView('channels');
  };

  const handleUploadSlot = async (
    slotId: MarketplaceFeedSlotId,
    format: 'csv' | 'json',
    payload: string | Record<string, unknown>[],
    fileName?: string,
    sourceOrigin: 'csv_upload' | 'json_upload' | 'api_connector' = 'csv_upload',
  ) => {
    if (supabaseEnabled && activeWorkspaceId && user) {
      const next = await uploadSlotToSupabase({
        workspaceId: activeWorkspaceId,
        userId: user.id,
        slotId,
        format,
        payload,
        fileName,
      });
      setSnapshot(next);
      return;
    }

    const res = await fetch('/api/ops/data-centers/upload-slot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slotId,
        format,
        payload,
        fileName,
        sourceOrigin,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Marketplace upload failed.');
    }
    setSnapshot(data.snapshot as WarRoomSnapshot);
  };

  const handleClearSlot = async (params: {
    slotId?: MarketplaceFeedSlotId;
    channel?: ChannelId;
  }) => {
    if (supabaseEnabled && activeWorkspaceId) {
      const next = await clearSlotInSupabase(activeWorkspaceId, params);
      setSnapshot(next);
      return;
    }

    const res = await fetch('/api/ops/data-centers/clear-slot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    if (res.ok) {
      const data = await res.json();
      setSnapshot(data.snapshot as WarRoomSnapshot);
    }
  };

  const handleResetDemo = async () => {
    if (supabaseEnabled && activeWorkspaceId) {
      const next = await fetchSupabaseWarRoomSnapshot(activeWorkspaceId);
      setSnapshot(next);
      setFocusedTaskId(null);
      return;
    }

    const res = await fetch('/api/ops/reset', { method: 'POST' });
    if (res.ok) {
      const data = await res.json();
      setSnapshot(data.snapshot as WarRoomSnapshot);
      setFocusedTaskId(null);
    }
  };

  const handleCurrencyChange = async (currency: CurrencyCode) => {
    if (supabaseEnabled && activeWorkspaceId) {
      const next = await updateWorkspaceCurrencyInSupabase(activeWorkspaceId, currency);
      setSnapshot(next);
      return;
    }

    const res = await fetch('/api/ops/currency', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ currency }),
    });
    if (res.ok) {
      const data = await res.json();
      setSnapshot(data.snapshot as WarRoomSnapshot);
    }
  };

  const activeNavLabel = NAV_ITEMS.find((n) => n.id === activeView)?.label ?? 'Operations War Room';
  const activeTaskCount = snapshot.tasks.filter(
    (t) => t.status !== 'Resolved' && t.status !== 'Cancelled',
  ).length;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden w-64 shrink-0 flex-col border-r border-slate-200 bg-white lg:flex print:hidden">
        <div className="flex h-16 items-center border-b border-slate-200 px-6">
          <button
            type="button"
            onClick={() => setActiveView('warroom')}
            className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap"
          >
            EcomPilot AI
          </button>
        </div>

        <nav className="flex-1 space-y-1 px-3 py-5" aria-label="Operations Execution Navigation">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveView(item.id)}
                className={`flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-blue-50 text-blue-800'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <span className="flex items-center gap-3">
                  <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-blue-700' : 'text-slate-400'}`} />
                  <span>{item.label}</span>
                </span>
                {item.id === 'tasks' && activeTaskCount > 0 && (
                  <span className="text-xs font-bold tabular-nums text-red-700">
                    {activeTaskCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-slate-200 p-4 space-y-3">
          <div>
            <div className="text-xs font-semibold text-slate-900 truncate">
              {snapshot.merchantName}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500 tabular-nums">
              Ops Score: {snapshot.operationalPerformanceScore}/100 · {snapshot.learningHistory.length} learned
            </div>
          </div>
          <div className="flex items-center justify-between gap-2 border-t border-slate-100 pt-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-slate-900 text-xs font-bold text-white">
                {(profile?.fullName || user?.email || 'SP').slice(0, 2).toUpperCase()}
              </div>
              <div className="min-w-0">
                <div className="truncate text-xs font-semibold text-slate-900">
                  {activeWorkspaceRole || 'Operations Dept.'}
                </div>
                <div className="truncate text-[11px] text-slate-500">
                  {user?.email || 'sheperdphiri88@gmail.com'}
                </div>
              </div>
            </div>
            {supabaseEnabled && user && (
              <button
                type="button"
                onClick={() => void signOut()}
                className="text-[11px] font-medium text-slate-500 hover:text-slate-900 shrink-0"
              >
                Sign out
              </button>
            )}
          </div>
        </div>
      </aside>

      {/* Mobile Navigation Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden print:hidden">
          <div className="fixed inset-0 bg-slate-900/40" onClick={() => setMobileNavOpen(false)} />
          <div className="relative z-10 flex w-64 flex-col border-r border-slate-200 bg-white">
            <div className="flex h-16 items-center justify-between border-b border-slate-200 px-5">
              <span className="text-lg font-bold text-slate-900">EcomPilot AI</span>
              <button
                type="button"
                onClick={() => setMobileNavOpen(false)}
                className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100"
                aria-label="Close navigation"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <nav className="flex-1 space-y-1 px-3 py-4">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = activeView === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveView(item.id);
                      setMobileNavOpen(false);
                    }}
                    className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium ${
                      active ? 'bg-blue-50 text-blue-800' : 'text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-16 items-center justify-between gap-4 border-b border-slate-200 bg-white px-6 print:hidden">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="rounded-md p-2 text-slate-600 hover:bg-slate-100 lg:hidden"
              aria-label="Open navigation"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-slate-500 truncate hidden sm:inline">
                {snapshot.merchantName}
              </span>
              <span className="text-slate-300 hidden sm:inline" aria-hidden="true">/</span>
              <span className="font-semibold text-slate-900 truncate">{activeNavLabel}</span>
              {loadingInitial && <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-400" />}
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => setActiveView('upload')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              <Upload className="h-3.5 w-3.5" />
              Data Centers
            </button>
            <button
              type="button"
              onClick={() => {
                if (activeView === 'pdf') {
                  window.print();
                } else {
                  setActiveView('pdf');
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              <Printer className="h-3.5 w-3.5" />
              {activeView === 'pdf' ? 'Print PDF' : 'Printable PDF'}
            </button>
          </div>
        </header>

        <main className="flex-1 p-6 lg:p-8 print:p-0">
          <div className="mx-auto max-w-[1280px] print:max-w-none">
            {activeView === 'warroom' && (
              <OperationsWarRoom
                snapshot={snapshot}
                onOpenResolution={handleOpenResolution}
                onOpenChannelCenter={handleOpenChannelCenter}
                onNavigate={setActiveView}
                onRecommendationFeedback={handleRecommendationFeedback}
              />
            )}

            {activeView === 'channels' && (
              <MarketplaceCommandCenter
                snapshot={snapshot}
                selectedChannel={selectedChannel}
                onSelectChannel={setSelectedChannel}
                onOpenResolution={handleOpenResolution}
                onNavigateUpload={() => setActiveView('upload')}
              />
            )}

            {activeView === 'tasks' && (
              <TaskEngineView
                tasks={snapshot.tasks}
                todayDate={snapshot.todayDate}
                currency={snapshot.currency}
                onUpdateTask={handleTaskQuickUpdate}
                onOpenResolution={handleOpenResolution}
              />
            )}

            {activeView === 'resolution' && (
              <ResolutionCenter
                tasks={snapshot.tasks}
                learningHistory={snapshot.learningHistory}
                recommendationLedger={snapshot.recommendationLedger}
                recommendationAccuracy={snapshot.recommendationAccuracy}
                currency={snapshot.currency}
                focusedTaskId={focusedTaskId}
                onSelectTask={setFocusedTaskId}
                onResolveTask={handleUpdateTask}
                onSaveProgress={handleUpdateTask}
                onRecommendationFeedback={handleRecommendationFeedback}
                onValidateRecommendation={handleValidateRecommendation}
              />
            )}

            {activeView === 'ceo' && (
              <CeoMonthlyImpactView
                snapshot={snapshot}
                onAskDirector={
                  supabaseEnabled && activeWorkspaceId
                    ? (q) => askSupabaseOperationsDirector(activeWorkspaceId, q)
                    : undefined
                }
              />
            )}

            {activeView === 'upload' && (
              <DataConnectorsView
                snapshot={snapshot}
                selectedChannel={selectedChannel}
                onSelectChannel={setSelectedChannel}
                onUploadSlot={handleUploadSlot}
                onClearSlot={handleClearSlot}
                onResetDemo={handleResetDemo}
                onCurrencyChange={handleCurrencyChange}
                onGoToWarRoom={() => setActiveView('warroom')}
                onOpenChannelCenter={handleOpenChannelCenter}
              />
            )}

            {activeView === 'email' && (
              <EmailView
                snapshot={snapshot}
                onSaveDailyBrief={
                  supabaseEnabled && activeWorkspaceId
                    ? async (pack: RoleActionPackId, email: string) => {
                        await generateDailyBriefInSupabase(activeWorkspaceId, pack, email);
                      }
                    : undefined
                }
              />
            )}

            {activeView === 'pdf' && (
              <PrintablePdfView
                snapshot={snapshot}
                onArchivePdfReport={
                  supabaseEnabled && activeWorkspaceId
                    ? async (pack: RoleActionPackId) => {
                        await generatePdfReportInSupabase(activeWorkspaceId, pack);
                      }
                    : undefined
                }
              />
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
