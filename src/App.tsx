import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Building2,
  Check,
  CheckSquare,
  ChevronDown,
  CreditCard,
  FileText,
  Globe,
  Hammer,
  Layers,
  Loader2,
  LogOut,
  Mail,
  Menu,
  MessageCircle,
  PackageCheck,
  Plus,
  PlugZap,
  Printer,
  ScrollText,
  Settings,
  Shield,
  ShieldAlert,
  ShieldCheck,
  ShoppingBag,
  Store,
  Truck,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { AuthGate } from './components/AuthGate.tsx';
import { CeoMonthlyImpactView } from './components/CeoMonthlyImpactView.tsx';
import { DataConnectorsView } from './components/DataConnectorsView.tsx';
import { EmailView } from './components/EmailView.tsx';
import { MarketplaceCommandCenter } from './components/MarketplaceCommandCenter.tsx';
import { MarketplaceIntegrationsView } from './components/MarketplaceIntegrationsView.tsx';
import {
  GettingStartedChecklist,
  MarketplaceSelectionModal,
} from './components/OnboardingFlow.tsx';
import { OperationsWarRoom } from './components/OperationsWarRoom.tsx';
import { PlatformAdminSection, PlatformAdminView } from './components/PlatformAdminView.tsx';
import { PrintablePdfView } from './components/PrintablePdfView.tsx';
import { ResolutionCenter } from './components/ResolutionCenter.tsx';
import { SettingsTabId, SettingsView } from './components/SettingsView.tsx';
import { SupportView } from './components/SupportView.tsx';
import { TaskEngineView } from './components/TaskEngineView.tsx';
import { DEFAULT_MERCHANT_RECORDS } from './engine/connectors.ts';
import { buildWarRoomSnapshot } from './engine/diagnostics.ts';
import {
  ChannelId,
  CurrencyCode,
  ExecutionTask,
  MarketplaceFeedSlotId,
  NotificationPreferences,
  OnboardingState,
  RejectionReason,
  RoleActionPackId,
  SaaSWorkspaceState,
  SmartOwnerRole,
  TaskOverride,
  TaskStatus,
  TeamRole,
  UploadProcessingSummary,
  WarRoomSnapshot,
} from './engine/types.ts';
import { useAuth } from './lib/authContext.tsx';
import {
  askSupabaseOperationsDirector,
  cancelInviteInSupabase,
  changeMemberRoleInSupabase,
  clearSlotInSupabase,
  EdgeSaasPayload,
  fetchSaasStateFromSupabase,
  fetchSupabaseWarRoomSnapshot,
  generateDailyBriefInSupabase,
  generatePdfReportInSupabase,
  fetchDailyBriefHistoryFromSupabase,
  fetchRevenueHistoryFromSupabase,
  inviteMemberInSupabase,
  removeMemberInSupabase,
  resendInviteInSupabase,
  saveOnboardingInSupabase,
  submitRecommendationFeedbackToSupabase,
  toggleMemberSuspensionInSupabase,
  transferWorkspaceOwnershipInSupabase,
  updateProfileNotificationsInSupabase,
  updateTaskInSupabase,
  updateWorkspaceCurrencyInSupabase,
  updateWorkspaceSettingsInSupabase,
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
  | 'integrations'
  | 'email'
  | 'pdf'
  | 'settings'
  | 'platform-workspaces'
  | 'platform-users'
  | 'platform-subscriptions'
  | 'platform-connections'
  | 'platform-audit'
  | 'platform-health';

type PlatformNavView = Extract<NavView, `platform-${string}`>;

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
  { id: 'integrations', label: 'Marketplace Integrations', icon: PlugZap },
  { id: 'email', label: 'Email View', icon: Mail },
  { id: 'pdf', label: 'Printable PDF View', icon: FileText },
  { id: 'settings', label: 'Settings', icon: Settings },
];

const PLATFORM_ADMIN_ITEMS: {
  id: PlatformNavView;
  section: PlatformAdminSection;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}[] = [
  { id: 'platform-workspaces', section: 'workspaces', label: 'Workspaces', icon: Building2 },
  { id: 'platform-users', section: 'users', label: 'Users', icon: Users },
  { id: 'platform-subscriptions', section: 'subscriptions', label: 'Subscriptions', icon: CreditCard },
  { id: 'platform-connections', section: 'connections', label: 'Marketplace Connections', icon: PlugZap },
  { id: 'platform-audit', section: 'audit', label: 'Audit Logs', icon: ScrollText },
  { id: 'platform-health', section: 'health', label: 'System Health', icon: Activity },
];

const QUICK_MARKETPLACES: {
  id: ChannelId | 'all';
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}[] = [
  { id: 'shopify', label: 'Shopify', icon: ShoppingBag },
  { id: 'takealot', label: 'Takealot', icon: PackageCheck },
  { id: 'amazon_sp', label: 'Amazon Seller', icon: Store },
  { id: 'amazon_vendor', label: 'Amazon Vendor', icon: Truck },
  { id: 'makro', label: 'Makro', icon: Building2 },
  { id: 'leroy_merlin', label: 'Leroy Merlin', icon: Hammer },
  { id: 'all', label: 'All Channels', icon: Globe },
];

function createFallbackSaasState(snapshot: WarRoomSnapshot): SaaSWorkspaceState {
  const hasUploads = snapshot.dataCenters.some((dc) => dc.uploadedCount > 0);
  return {
    workspace: {
      id: 'ws-default',
      name: snapshot.merchantName,
      currency: snapshot.currency,
      createdAt: snapshot.generatedAt,
      ownerName: 'Workspace Owner',
      ownerEmail: 'owner@vanguardretail.co.za',
      role: 'Owner',
      hasUploads,
    },
    workspaces: [
      {
        id: 'ws-default',
        name: snapshot.merchantName,
        currency: snapshot.currency,
        createdAt: snapshot.generatedAt,
        ownerName: 'Workspace Owner',
        ownerEmail: 'owner@vanguardretail.co.za',
        role: 'Owner',
        hasUploads,
      },
    ],
    currentUser: {
      id: 'usr-owner-1',
      name: 'Workspace Owner',
      email: 'owner@vanguardretail.co.za',
      role: 'Owner',
      notificationPreferences: {
        dailyBrief: true,
        criticalAlerts: true,
        stockoutAlerts: true,
        weeklyDigest: true,
        briefTime: '06:30',
      },
    },
    teamMembers: [
      {
        id: 'mem-owner-1',
        userId: 'usr-owner-1',
        name: 'Workspace Owner',
        email: 'owner@vanguardretail.co.za',
        role: 'Owner',
        status: 'active',
        lastActiveAt: snapshot.generatedAt,
        createdAt: snapshot.generatedAt,
      },
    ],
    pendingInvites: [],
    auditLogs: [],
    onboarding: {
      workspaceCreated: true,
      selectedMarketplace: 'takealot',
      firstExportUploaded: hasUploads,
      analysisGenerated: snapshot.records.length > 0,
      tasksReviewed: snapshot.completedTasksCount > 0,
      checklistDismissed: true,
      showMarketplaceSetupModal: false,
    },
  };
}

function createEmptySupabaseSnapshot(): WarRoomSnapshot {
  return buildWarRoomSnapshot([], {
    merchantName: 'Workspace',
    currency: 'ZAR',
    sourceLabel: 'Supabase PostgreSQL',
    learningHistory: [],
  });
}

export default function App() {
  const {
    supabaseEnabled,
    loading: authLoading,
    pointsRefreshError,
    user,
    profile,
    memberships,
    activeWorkspaceId,
    activeWorkspaceRole,
    canWriteOperations,
    pendingInvites,
    setActiveWorkspaceId,
    createWorkspace,
    acceptInvite,
    declineInvite,
    refreshMemberships,
    signOut,
  } = useAuth();

  const [activeView, setActiveView] = useState<NavView>(() =>
    new URLSearchParams(window.location.search).get('view') === 'integrations'
      ? 'integrations'
      : 'warroom',
  );
  const isPlatformOwner = profile?.platformRole === 'platform_owner';
  const activePointsBalance =
    memberships.find((membership) => membership.workspaceId === activeWorkspaceId)?.pointsBalance ?? 0;
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTabId>('team');
  const [selectedChannel, setSelectedChannel] = useState<ChannelId>('takealot');
  const [focusedTaskId, setFocusedTaskId] = useState<string | null>(null);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [supportOpen, setSupportOpen] = useState(false);

  // Express local session auth state (in-memory Bearer token only; never stored in localStorage/sessionStorage)
  const [expressToken, setExpressToken] = useState<string | null>(null);
  const expressTokenRef = useRef<string | null>(null);
  expressTokenRef.current = expressToken;
  const [expressAuthChecked, setExpressAuthChecked] = useState(supabaseEnabled);
  const [expressAuthInitialized, setExpressAuthInitialized] = useState(false);
  const [expressAuthenticated, setExpressAuthenticated] = useState(false);
  const [authName, setAuthName] = useState('');
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [authErr, setAuthErr] = useState<string | null>(null);

  // Pending invite banner action feedback
  const [inviteActionBusyId, setInviteActionBusyId] = useState<string | null>(null);
  const [inviteActionErr, setInviteActionErr] = useState<string | null>(null);

  // Workspace switcher & Create Workspace modal state
  const [wsDropdownOpen, setWsDropdownOpen] = useState(false);
  const [createWsModalOpen, setCreateWsModalOpen] = useState(false);
  const [newWorkspaceName, setNewWorkspaceName] = useState('');
  const [newWorkspaceCurrency, setNewWorkspaceCurrency] = useState<CurrencyCode>('ZAR');
  const [creatingWorkspace, setCreatingWorkspace] = useState(false);
  const [createWsError, setCreateWsError] = useState<string | null>(null);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);

  // Local onboarding overlay overrides for Supabase mode
  const [supabaseOnboardingMap, setSupabaseOnboardingMap] = useState<
    Record<string, OnboardingState>
  >({});

  const membershipsRef = useRef(memberships);
  membershipsRef.current = memberships;
  const supabaseOnboardingMapRef = useRef(supabaseOnboardingMap);
  supabaseOnboardingMapRef.current = supabaseOnboardingMap;

  const [snapshot, setSnapshot] = useState<WarRoomSnapshot>(() =>
    supabaseEnabled ? createEmptySupabaseSnapshot() : buildWarRoomSnapshot(DEFAULT_MERCHANT_RECORDS),
  );
  const [saasState, setSaasState] = useState<SaaSWorkspaceState>(() =>
    createFallbackSaasState(
      supabaseEnabled
        ? createEmptySupabaseSnapshot()
        : buildWarRoomSnapshot(DEFAULT_MERCHANT_RECORDS),
    ),
  );
  const [loadingInitial, setLoadingInitial] = useState(true);

  useEffect(() => {
    if (!isPlatformOwner && activeView.startsWith('platform-')) {
      setActiveView('warroom');
    }
  }, [activeView, isPlatformOwner]);

  const apiFetch = useCallback(
    async (input: string, init: RequestInit = {}): Promise<Response> => {
      const headers = new Headers(init.headers ?? {});
      if (expressTokenRef.current) {
        headers.set('Authorization', `Bearer ${expressTokenRef.current}`);
      }
      const res = await fetch(input, { ...init, headers });
      if (!supabaseEnabled && res.status === 401) {
        expressTokenRef.current = null;
        setExpressToken(null);
        setExpressAuthenticated(false);
        setAuthErr('Your operator session expired or requires sign-in.');
      }
      return res;
    },
    [supabaseEnabled],
  );
  const loadDailyBriefHistory = useCallback(
    () => (activeWorkspaceId ? fetchDailyBriefHistoryFromSupabase(activeWorkspaceId) : Promise.resolve([])),
    [activeWorkspaceId],
  );

  useEffect(() => {
    if (supabaseEnabled) return;
    let active = true;
    (async () => {
      try {
        const res = await fetch('/api/saas/auth/status');
        const data = await res.json().catch(() => ({}));
        if (!active) return;
        setExpressAuthInitialized(Boolean((data as { initialized?: boolean }).initialized));
        setExpressAuthenticated(Boolean((data as { authenticated?: boolean }).authenticated));
      } catch (err) {
        if (!active) return;
        setAuthErr(err instanceof Error ? err.message : 'Unable to reach operations backend.');
      } finally {
        if (active) setExpressAuthChecked(true);
      }
    })();
    return () => {
      active = false;
    };
  }, [supabaseEnabled]);

  const loadWorkspaceBundle = useCallback(async () => {
    if (supabaseEnabled) {
      if (authLoading || !user || !activeWorkspaceId) {
        if (!authLoading) setLoadingInitial(false);
        return;
      }
      setLoadingInitial(true);
      setWorkspaceError(null);
      try {
        const liveSnapshot = await fetchSupabaseWarRoomSnapshot(activeWorkspaceId);
        setSnapshot(liveSnapshot);

        let saasErrMsg: string | null = null;
        const edgeSaas = await fetchSaasStateFromSupabase(activeWorkspaceId).catch((err) => {
          saasErrMsg =
            err instanceof Error
              ? err.message
              : 'Failed to load workspace team & settings.';
          return null;
        });
        if (saasErrMsg) {
          setWorkspaceError(saasErrMsg);
        }

        const hasUploads = liveSnapshot.dataCenters.some((dc) => dc.uploadedCount > 0);
        const persistedOnboarding = edgeSaas?.workspace.onboardingState ?? {};
        const defaultOnboarding: OnboardingState = {
          workspaceCreated: true,
          selectedMarketplace: null,
          firstExportUploaded: hasUploads,
          analysisGenerated: liveSnapshot.records.length > 0,
          tasksReviewed: liveSnapshot.completedTasksCount > 0,
          checklistDismissed: hasUploads && liveSnapshot.records.length > 0,
          showMarketplaceSetupModal: !hasUploads && liveSnapshot.records.length === 0,
          ...persistedOnboarding,
        };
        const existingOnboarding: OnboardingState =
          supabaseOnboardingMapRef.current[activeWorkspaceId] ?? defaultOnboarding;

        const currentMemberships = membershipsRef.current;
        if (edgeSaas) {
          setSaasState({
            workspace: edgeSaas.workspace,
            workspaces: currentMemberships.map((m) => ({
              id: m.workspaceId,
              name:
                m.workspaceId === edgeSaas.workspace.id ? edgeSaas.workspace.name : m.workspaceName,
              currency:
                m.workspaceId === edgeSaas.workspace.id
                  ? edgeSaas.workspace.currency
                  : m.defaultCurrency,
              createdAt: m.createdAt || edgeSaas.workspace.createdAt,
              ownerName: edgeSaas.workspace.ownerName,
              ownerEmail: edgeSaas.workspace.ownerEmail,
              role: m.role,
              hasUploads: m.workspaceId === edgeSaas.workspace.id ? hasUploads : undefined,
            })),
            currentUser: edgeSaas.currentUser,
            teamMembers: edgeSaas.teamMembers,
            pendingInvites: edgeSaas.pendingInvites,
            auditLogs: edgeSaas.auditLogs,
            totalAuditLogs: edgeSaas.totalAuditLogs,
            onboarding: {
              ...existingOnboarding,
              firstExportUploaded: existingOnboarding.firstExportUploaded || hasUploads,
              analysisGenerated:
                existingOnboarding.analysisGenerated || liveSnapshot.records.length > 0,
            },
          });
        } else {
          const activeMem = currentMemberships.find((m) => m.workspaceId === activeWorkspaceId);
          const resolvedName = profile?.fullName || user.email || 'Account User';
          const resolvedEmail = user.email || '';
          const resolvedRole = activeMem?.role || activeWorkspaceRole || 'Owner';
          setSaasState({
            workspace: {
              id: activeWorkspaceId,
              name: activeMem?.workspaceName || liveSnapshot.merchantName,
              currency: activeMem?.defaultCurrency || liveSnapshot.currency,
              createdAt: activeMem?.createdAt || liveSnapshot.generatedAt,
              ownerName: resolvedName,
              ownerEmail: resolvedEmail,
              role: resolvedRole,
              hasUploads,
            },
            workspaces: currentMemberships.map((m) => ({
              id: m.workspaceId,
              name: m.workspaceName,
              currency: m.defaultCurrency,
              createdAt: m.createdAt || liveSnapshot.generatedAt,
              ownerName: resolvedName,
              ownerEmail: resolvedEmail,
              role: m.role,
              hasUploads: m.workspaceId === activeWorkspaceId ? hasUploads : undefined,
            })),
            currentUser: {
              id: user.id,
              name: resolvedName,
              email: resolvedEmail,
              role: resolvedRole,
              notificationPreferences: {
                dailyBrief: true,
                criticalAlerts: true,
                stockoutAlerts: true,
                weeklyDigest: true,
                briefTime: '06:30',
              },
            },
            teamMembers: [],
            pendingInvites: [],
            auditLogs: [],
            onboarding: {
              ...existingOnboarding,
              firstExportUploaded: existingOnboarding.firstExportUploaded || hasUploads,
              analysisGenerated:
                existingOnboarding.analysisGenerated || liveSnapshot.records.length > 0,
            },
          });
        }
      } catch (err) {
        setSnapshot(createEmptySupabaseSnapshot());
        setWorkspaceError(
          err instanceof Error ? err.message : 'Failed to load workspace data from Supabase.',
        );
      } finally {
        setLoadingInitial(false);
      }
      return;
    }

    if (!expressAuthChecked || !expressAuthenticated) {
      if (expressAuthChecked) setLoadingInitial(false);
      return;
    }

    setWorkspaceError(null);
    setLoadingInitial(true);
    try {
      const [opsRes, saasRes] = await Promise.all([
        apiFetch('/api/ops/state'),
        apiFetch('/api/saas/state'),
      ]);
      if (!opsRes.ok) {
        throw new Error(`Failed to load operations state (HTTP ${opsRes.status}).`);
      }
      const opsData = await opsRes.json();
      if (opsData.snapshot) {
        setSnapshot(opsData.snapshot as WarRoomSnapshot);
      }
      if (!saasRes.ok) {
        throw new Error(`Failed to load workspace state (HTTP ${saasRes.status}).`);
      }
      const saasData = await saasRes.json();
      if (saasData.saasState) {
        setSaasState(saasData.saasState as SaaSWorkspaceState);
      }
    } catch (err) {
      setWorkspaceError(
        err instanceof Error ? err.message : 'Failed to connect to operations backend.',
      );
    } finally {
      setLoadingInitial(false);
    }
  }, [
    supabaseEnabled,
    authLoading,
    user?.id,
    activeWorkspaceId,
    expressAuthChecked,
    expressAuthenticated,
    apiFetch,
  ]);

  useEffect(() => {
    void loadWorkspaceBundle();
  }, [loadWorkspaceBundle]);

  useEffect(() => {
    if (!supabaseEnabled) return;
    setSaasState((prev) => ({
      ...prev,
      workspaces: memberships.map((m) => ({
        id: m.workspaceId,
        name: m.workspaceName,
        currency: m.defaultCurrency,
        createdAt: m.createdAt || prev.workspace.createdAt,
        ownerName: prev.workspace.ownerName,
        ownerEmail: prev.workspace.ownerEmail,
        role: m.role,
      })),
    }));
  }, [supabaseEnabled, memberships]);

  const handleExpressAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthErr(null);
    setAuthBusy(true);
    try {
      const endpoint = expressAuthInitialized ? '/api/saas/auth/login' : '/api/saas/auth/setup';
      const bodyPayload = expressAuthInitialized
        ? { email: authEmail.trim(), password: authPassword }
        : {
            email: authEmail.trim(),
            name: authName.trim() || 'Workspace Owner',
            password: authPassword,
          };
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyPayload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error((data as { error?: string }).error || 'Authentication failed.');
      }
      const token = (data as { token?: string }).token;
      if (!token) {
        throw new Error('Server did not issue an authentication token.');
      }
      expressTokenRef.current = token;
      setExpressToken(token);
      setExpressAuthInitialized(true);
      setExpressAuthenticated(true);
      setAuthPassword('');
      if ((data as { saasState?: SaaSWorkspaceState }).saasState) {
        setSaasState((data as { saasState: SaaSWorkspaceState }).saasState);
      }
    } catch (err) {
      setAuthErr(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setAuthBusy(false);
    }
  };

  if (supabaseEnabled && authLoading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-slate-500" />
      </div>
    );
  }

  if (supabaseEnabled && (!user || (!activeWorkspaceId && !isPlatformOwner))) {
    return <AuthGate />;
  }

  if (!supabaseEnabled && !expressAuthChecked) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-slate-500" />
      </div>
    );
  }

  if (!supabaseEnabled && !expressAuthenticated) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center px-4 py-10">
        <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-7 shadow-sm space-y-5">
          <div>
            <div className="text-lg font-bold tracking-tight text-slate-900">EcomPilot AI</div>
            <h1 className="mt-2 text-base font-bold text-slate-900">
              {expressAuthInitialized ? 'Sign In to Workspace' : 'Claim Workspace Operator Access'}
            </h1>
            <p className="mt-1 text-xs text-slate-500">
              {expressAuthInitialized
                ? 'Authenticate to access marketplace diagnostics, uploads, and team controls.'
                : 'First-run setup: establish the primary Workspace Owner password (min 8 characters).'}
            </p>
          </div>

          {authErr && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
              {authErr}
            </div>
          )}

          <form onSubmit={(e) => void handleExpressAuthSubmit(e)} className="space-y-4">
            {!expressAuthInitialized && (
              <div>
                <label className="block text-xs font-medium text-slate-700" htmlFor="express-name">
                  Full Name
                </label>
                <input
                  id="express-name"
                  type="text"
                  value={authName}
                  onChange={(e) => setAuthName(e.target.value)}
                  placeholder="Alex Morgan"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
                  required
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-700" htmlFor="express-email">
                Work Email
              </label>
              <input
                id="express-email"
                type="email"
                value={authEmail}
                onChange={(e) => setAuthEmail(e.target.value)}
                placeholder="owner@yourcompany.com"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700" htmlFor="express-password">
                Password
              </label>
              <input
                id="express-password"
                type="password"
                value={authPassword}
                onChange={(e) => setAuthPassword(e.target.value)}
                placeholder="At least 8 characters"
                minLength={8}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
                required
              />
            </div>

            <button
              type="submit"
              disabled={authBusy}
              className="w-full rounded-lg bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {authBusy
                ? 'Authenticating...'
                : expressAuthInitialized
                  ? 'Sign In'
                  : 'Initialize & Sign In'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  // ==================== OPERATIONS HANDLERS ====================

  const effectiveCanWriteOperations = supabaseEnabled
    ? canWriteOperations
    : saasState.currentUser.role !== 'Executive';

  const assertCanWriteOperations = () => {
    if (!effectiveCanWriteOperations) {
      throw new Error(
        `Your role (${activeWorkspaceRole ?? saasState.currentUser.role ?? 'Executive'}) has read-only access. Contact Support if your workspace has no points, or ask a Workspace Owner or Admin for operational write permissions.`,
      );
    }
  };

  const handleUpdateTask = async (
    taskId: string,
    patch: TaskOverride & { resolutionHoursOverride?: number },
  ) => {
    assertCanWriteOperations();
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

    const res = await apiFetch(`/api/ops/tasks/${encodeURIComponent(taskId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error((data as { error?: string }).error || 'Failed to update task.');
    }
    setSnapshot(data.snapshot as WarRoomSnapshot);
    setSaasState((prev) => ({
      ...prev,
      onboarding: { ...prev.onboarding, tasksReviewed: true },
    }));
  };

  const handleTaskQuickUpdate = async (
    taskId: string,
    patch: { status?: TaskStatus; assignedTo?: SmartOwnerRole; dueDate?: string },
  ) => {
    await handleUpdateTask(taskId, patch);
  };

  const handleRecommendationFeedback = async (
    decisionId: string,
    payload: {
      outcome: 'accepted' | 'rejected' | 'implemented' | 'restore';
      rejectionReason?: RejectionReason;
      rejectionNote?: string;
    },
  ) => {
    assertCanWriteOperations();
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

    const res = await apiFetch(
      `/api/ops/recommendations/${encodeURIComponent(decisionId)}/feedback`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error((data as { error?: string }).error || 'Failed to save recommendation feedback.');
    }
    setSnapshot(data.snapshot as WarRoomSnapshot);
  };

  const handleValidateRecommendation = async (
    decisionId: string,
    payload: {
      verifiedRevenueRecovered: number;
      validationNotes?: string;
      issueResolvedConfirmed?: boolean;
    },
  ) => {
    assertCanWriteOperations();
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

    const res = await apiFetch(
      `/api/ops/recommendations/${encodeURIComponent(decisionId)}/validate`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error((data as { error?: string }).error || 'Failed to validate recommendation.');
    }
    setSnapshot(data.snapshot as WarRoomSnapshot);
  };

  const handleOpenResolution = (task: ExecutionTask) => {
    setFocusedTaskId(task.taskId);
    setActiveView('resolution');
  };

  const handleOpenChannelCenter = (ch: ChannelId) => {
    setSelectedChannel(ch);
    setActiveView('channels');
  };

  const handleQuickMarketplaceClick = (target: ChannelId | 'all') => {
    setMobileNavOpen(false);
    if (target === 'all') {
      setActiveView('warroom');
      return;
    }
    setSelectedChannel(target);
    setActiveView('channels');
  };

  const handleUploadSlot = async (
    slotId: MarketplaceFeedSlotId,
    format: 'csv' | 'json',
    payload: string | Record<string, unknown>[],
    fileName?: string,
    sourceOrigin: 'csv_upload' | 'json_upload' | 'api_connector' = 'csv_upload',
  ): Promise<UploadProcessingSummary | void> => {
    assertCanWriteOperations();
    if (supabaseEnabled && activeWorkspaceId && user) {
      const { snapshot: next, uploadSummary } = await uploadSlotToSupabase({
        workspaceId: activeWorkspaceId,
        userId: user.id,
        slotId,
        format,
        payload,
        fileName,
      });
      setSnapshot(next);
      setSupabaseOnboardingMap((prev) => ({
        ...prev,
        [activeWorkspaceId]: {
          ...(prev[activeWorkspaceId] ?? saasState.onboarding),
          firstExportUploaded: true,
          analysisGenerated: true,
          showMarketplaceSetupModal: false,
        },
      }));
      return uploadSummary;
    }

    const res = await apiFetch('/api/ops/data-centers/upload-slot', {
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
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error((data as { error?: string }).error || 'Marketplace upload failed.');
    }
    setSnapshot(data.snapshot as WarRoomSnapshot);
    if (data.saasState) setSaasState(data.saasState as SaaSWorkspaceState);
  };

  const handleClearSlot = async (params: {
    slotId?: MarketplaceFeedSlotId;
    channel?: ChannelId;
  }) => {
    assertCanWriteOperations();
    if (supabaseEnabled && activeWorkspaceId) {
      const next = await clearSlotInSupabase(activeWorkspaceId, params);
      setSnapshot(next);
      return;
    }

    const res = await apiFetch('/api/ops/data-centers/clear-slot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error((data as { error?: string }).error || 'Failed to clear uploaded slot.');
    }
    setSnapshot(data.snapshot as WarRoomSnapshot);
    if (data.saasState) setSaasState(data.saasState as SaaSWorkspaceState);
  };

  const handleResetDemo = async () => {
    if (supabaseEnabled && activeWorkspaceId) {
      const next = await fetchSupabaseWarRoomSnapshot(activeWorkspaceId);
      setSnapshot(next);
      setFocusedTaskId(null);
      return;
    }

    const res = await apiFetch('/api/ops/reset', { method: 'POST' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error((data as { error?: string }).error || 'Failed to refresh workspace data.');
    }
    setSnapshot(data.snapshot as WarRoomSnapshot);
    if (data.saasState) setSaasState(data.saasState as SaaSWorkspaceState);
    setFocusedTaskId(null);
  };

  const handleCurrencyChange = async (currency: CurrencyCode) => {
    assertCanWriteOperations();
    if (supabaseEnabled && activeWorkspaceId) {
      const next = await updateWorkspaceCurrencyInSupabase(activeWorkspaceId, currency);
      setSnapshot(next);
      await loadWorkspaceBundle();
      return;
    }

    const res = await apiFetch('/api/ops/currency', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ currency }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error((data as { error?: string }).error || 'Failed to update reporting currency.');
    }
    setSnapshot(data.snapshot as WarRoomSnapshot);
    if (data.saasState) setSaasState(data.saasState as SaaSWorkspaceState);
  };

  // ==================== SAAS WORKSPACE, TEAM & ONBOARDING HANDLERS ====================

  const applyEdgeSaasPayload = (payload: EdgeSaasPayload) => {
    setSaasState((prev) => ({
      ...prev,
      workspace: payload.workspace,
      workspaces: prev.workspaces.map((w) =>
        w.id === payload.workspace.id ? { ...w, ...payload.workspace } : w,
      ),
      currentUser: payload.currentUser,
      teamMembers: payload.teamMembers,
      pendingInvites: payload.pendingInvites,
      auditLogs: payload.auditLogs,
      totalAuditLogs: payload.totalAuditLogs ?? prev.totalAuditLogs,
    }));
  };

  const handleCreateWorkspaceAction = async (name: string, currency: CurrencyCode) => {
    if (supabaseEnabled) {
      const wsId = await createWorkspace(name, currency);
      setSupabaseOnboardingMap((prev) => ({
        ...prev,
        [wsId]: {
          workspaceCreated: true,
          selectedMarketplace: null,
          firstExportUploaded: false,
          analysisGenerated: false,
          tasksReviewed: false,
          checklistDismissed: false,
          showMarketplaceSetupModal: true,
        },
      }));
      setFocusedTaskId(null);
      setActiveView('warroom');
      return;
    }

    const res = await apiFetch('/api/saas/workspaces', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, currency }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Failed to create workspace.');
    }
    setSaasState(data.saasState as SaaSWorkspaceState);
    setSnapshot(data.snapshot as WarRoomSnapshot);
    setFocusedTaskId(null);
    setActiveView('warroom');
  };

  const handleSwitchWorkspaceAction = async (workspaceId: string) => {
    setWsDropdownOpen(false);
    setMobileNavOpen(false);
    setFocusedTaskId(null);
    if (supabaseEnabled) {
      setActiveWorkspaceId(workspaceId);
      return;
    }

    const res = await apiFetch('/api/saas/workspaces/switch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to switch workspace.');
    setSaasState(data.saasState as SaaSWorkspaceState);
    setSnapshot(data.snapshot as WarRoomSnapshot);
  };

  const handleUpdateWorkspaceAction = async (patch: { name?: string; currency?: CurrencyCode }) => {
    if (supabaseEnabled && activeWorkspaceId) {
      const next = await updateWorkspaceSettingsInSupabase(activeWorkspaceId, patch);
      applyEdgeSaasPayload(next);
      await refreshMemberships();
      const liveSnapshot = await fetchSupabaseWarRoomSnapshot(activeWorkspaceId);
      setSnapshot(liveSnapshot);
      return;
    }

    const res = await apiFetch('/api/saas/workspaces/current', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to update workspace.');
    setSaasState(data.saasState as SaaSWorkspaceState);
    setSnapshot(data.snapshot as WarRoomSnapshot);
  };

  const handleInviteMemberAction = async (email: string, role: TeamRole) => {
    if (supabaseEnabled && activeWorkspaceId) {
      const next = await inviteMemberInSupabase(activeWorkspaceId, email, role);
      applyEdgeSaasPayload(next);
      return;
    }

    const res = await apiFetch('/api/saas/team/invite', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, role }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to invite team member.');
    setSaasState(data.saasState as SaaSWorkspaceState);
  };

  const handleResendInviteAction = async (inviteId: string) => {
    if (supabaseEnabled && activeWorkspaceId) {
      const next = await resendInviteInSupabase(activeWorkspaceId, inviteId);
      applyEdgeSaasPayload(next);
      return;
    }

    const res = await apiFetch(`/api/saas/team/invites/${encodeURIComponent(inviteId)}/resend`, {
      method: 'POST',
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to resend invitation.');
    setSaasState(data.saasState as SaaSWorkspaceState);
  };

  const handleCancelInviteAction = async (inviteId: string) => {
    if (supabaseEnabled && activeWorkspaceId) {
      const next = await cancelInviteInSupabase(activeWorkspaceId, inviteId);
      applyEdgeSaasPayload(next);
      return;
    }

    const res = await apiFetch(`/api/saas/team/invites/${encodeURIComponent(inviteId)}`, {
      method: 'DELETE',
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to cancel invitation.');
    setSaasState(data.saasState as SaaSWorkspaceState);
  };

  const handleChangeMemberRoleAction = async (memberId: string, role: TeamRole) => {
    if (supabaseEnabled && activeWorkspaceId) {
      const next = await changeMemberRoleInSupabase(activeWorkspaceId, memberId, role);
      applyEdgeSaasPayload(next);
      return;
    }

    const res = await apiFetch(`/api/saas/team/members/${encodeURIComponent(memberId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to change role.');
    setSaasState(data.saasState as SaaSWorkspaceState);
  };

  const handleToggleMemberSuspendAction = async (memberId: string, suspend: boolean) => {
    if (supabaseEnabled && activeWorkspaceId) {
      const next = await toggleMemberSuspensionInSupabase(activeWorkspaceId, memberId, suspend);
      applyEdgeSaasPayload(next);
      return;
    }

    const res = await apiFetch(`/api/saas/team/members/${encodeURIComponent(memberId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: suspend ? 'suspended' : 'active' }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to update member access.');
    setSaasState(data.saasState as SaaSWorkspaceState);
  };

  const handleRemoveMemberAction = async (memberId: string) => {
    if (supabaseEnabled && activeWorkspaceId) {
      const next = await removeMemberInSupabase(activeWorkspaceId, memberId);
      applyEdgeSaasPayload(next);
      return;
    }

    const res = await apiFetch(`/api/saas/team/members/${encodeURIComponent(memberId)}`, {
      method: 'DELETE',
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to remove team member.');
    setSaasState(data.saasState as SaaSWorkspaceState);
  };

  const handleTransferOwnershipAction = async (newOwnerMemberId: string) => {
    if (supabaseEnabled && activeWorkspaceId) {
      const next = await transferWorkspaceOwnershipInSupabase(activeWorkspaceId, newOwnerMemberId);
      applyEdgeSaasPayload(next);
      await refreshMemberships();
      const liveSnapshot = await fetchSupabaseWarRoomSnapshot(activeWorkspaceId);
      setSnapshot(liveSnapshot);
      return;
    }

    const res = await apiFetch('/api/saas/workspaces/transfer-ownership', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ newOwnerMemberId }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to transfer workspace ownership.');
    setSaasState(data.saasState as SaaSWorkspaceState);
  };

  const handleUpdateProfileAction = async (patch: {
    name?: string;
    notificationPreferences?: NotificationPreferences;
  }) => {
    if (supabaseEnabled && activeWorkspaceId) {
      const next = await updateProfileNotificationsInSupabase(activeWorkspaceId, {
        fullName: patch.name,
        notificationPreferences: patch.notificationPreferences,
      });
      applyEdgeSaasPayload(next);
      await refreshMemberships();
      return;
    }

    const res = await apiFetch('/api/saas/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to update profile.');
    setSaasState(data.saasState as SaaSWorkspaceState);
  };

  const handleSignOut = async () => {
    if (supabaseEnabled) {
      await signOut();
      return;
    }
    await apiFetch('/api/saas/auth/logout', { method: 'POST' }).catch(() => {});
    expressTokenRef.current = null;
    setExpressToken(null);
    setExpressAuthenticated(false);
    setAuthPassword('');
  };

  const updateOnboarding = async (patch: Partial<OnboardingState>) => {
    if (supabaseEnabled && activeWorkspaceId) {
      const nextOnboarding: OnboardingState = {
        ...(supabaseOnboardingMapRef.current[activeWorkspaceId] ?? saasState.onboarding),
        ...patch,
      };
      setSupabaseOnboardingMap((prev) => ({
        ...prev,
        [activeWorkspaceId]: nextOnboarding,
      }));
      setSaasState((prev) => ({
        ...prev,
        onboarding: nextOnboarding,
      }));
      if (activeWorkspaceRole === 'Owner' || activeWorkspaceRole === 'Admin') {
        void saveOnboardingInSupabase(activeWorkspaceId, nextOnboarding).catch(() => {});
      }
      return;
    }

    setSaasState((prev) => ({
      ...prev,
      onboarding: { ...prev.onboarding, ...patch },
    }));
    const res = await apiFetch('/api/saas/onboarding', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error((data as { error?: string }).error || 'Failed to update onboarding status.');
    }
  };

  const handleSelectOnboardingMarketplace = (ch: ChannelId) => {
    setSelectedChannel(ch);
    setActiveView('upload');
    void updateOnboarding({
      selectedMarketplace: ch,
      showMarketplaceSetupModal: false,
    });
  };

  const handleInlineCreateWorkspaceSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newWorkspaceName.trim();
    if (clean.length < 2) {
      setCreateWsError('Workspace name must be at least 2 characters.');
      return;
    }
    setCreateWsError(null);
    setCreatingWorkspace(true);
    try {
      await handleCreateWorkspaceAction(clean, newWorkspaceCurrency);
      setNewWorkspaceName('');
      setCreateWsModalOpen(false);
      setWsDropdownOpen(false);
    } catch (err) {
      setCreateWsError(err instanceof Error ? err.message : 'Workspace creation failed.');
    } finally {
      setCreatingWorkspace(false);
    }
  };

  const activeNavLabel =
    NAV_ITEMS.find((n) => n.id === activeView)?.label ??
    PLATFORM_ADMIN_ITEMS.find((n) => n.id === activeView)?.label ??
    'Operations War Room';
  const activeTaskCount = snapshot.tasks.filter(
    (t) => t.status !== 'Resolved' && t.status !== 'Cancelled',
  ).length;

  const displayName =
    profile?.fullName || saasState.currentUser.name || 'Workspace Owner';
  const displayEmail = user?.email || saasState.currentUser.email || '';
  const displayRole = activeWorkspaceRole || saasState.currentUser.role || 'Owner';
  const displayWorkspaceName = saasState.workspace.name || snapshot.merchantName;

  const renderSidebarContent = (isMobile = false) => (
    <>
      {/* Top Brand + Fixed Workspace Switcher */}
      <div className="shrink-0 border-b border-slate-200 px-4 py-3.5 space-y-3">
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={() => {
              setActiveView('warroom');
              if (isMobile) setMobileNavOpen(false);
            }}
            className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap"
          >
            EcomPilot AI
          </button>
          {isMobile ? (
            <button
              type="button"
              onClick={() => setMobileNavOpen(false)}
              className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100"
              aria-label="Close navigation"
            >
              <X className="h-5 w-5" />
            </button>
          ) : (
            <span className="text-[11px] font-semibold text-slate-400 tabular-nums">v1.0</span>
          )}
        </div>

        {/* Workspace Switcher */}
        <div className="relative">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Current Workspace
          </div>
          <button
            type="button"
            onClick={() => setWsDropdownOpen((o) => !o)}
            className="mt-1 flex w-full items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-left text-xs font-semibold text-slate-900 transition-colors hover:border-slate-300 hover:bg-slate-100"
          >
            <span className="truncate">{displayWorkspaceName}</span>
            <ChevronDown
              className={`h-3.5 w-3.5 shrink-0 text-slate-500 transition-transform ${
                wsDropdownOpen ? 'rotate-180' : ''
              }`}
            />
          </button>

          {wsDropdownOpen && (
            <div className="absolute left-0 right-0 top-full z-30 mt-1 rounded-lg border border-slate-200 bg-white py-1.5 shadow-lg">
              <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Switch Workspace
              </div>
              <div className="max-h-48 overflow-y-auto">
                {saasState.workspaces.map((ws) => {
                  const selected = ws.id === saasState.workspace.id;
                  return (
                    <button
                      key={ws.id}
                      type="button"
                      onClick={() => void handleSwitchWorkspaceAction(ws.id)}
                      className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors ${
                        selected
                          ? 'bg-blue-50 font-semibold text-blue-800'
                          : 'text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <span className="truncate">{ws.name}</span>
                      {selected && <Check className="h-3.5 w-3.5 shrink-0 text-blue-700" />}
                    </button>
                  );
                })}
              </div>
              <div className="mt-1 border-t border-slate-100 pt-1 px-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setWsDropdownOpen(false);
                    setCreateWsError(null);
                    setCreateWsModalOpen(true);
                  }}
                  className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-50"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Create Workspace</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Scrollable Navigation + Always-Visible Marketplace Quick Access */}
      <div className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
        <nav className="space-y-0.5" aria-label="Operations Execution Navigation">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  if (item.id === 'settings') {
                    setSettingsInitialTab('team');
                  }
                  setActiveView(item.id);
                  if (isMobile) setMobileNavOpen(false);
                }}
                className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-[13px] font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-blue-50 text-blue-800'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Icon
                    className={`h-4 w-4 shrink-0 ${active ? 'text-blue-700' : 'text-slate-400'}`}
                  />
                  <span className="truncate">{item.label}</span>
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

        {isPlatformOwner && (
          <section aria-label="Platform Admin">
            <div className="mb-1 flex items-center gap-2 px-3 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              <Shield className="h-3.5 w-3.5" />
              Platform Admin
            </div>
            <nav className="space-y-0.5" aria-label="Platform Administration Navigation">
              {PLATFORM_ADMIN_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = activeView === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveView(item.id);
                      if (isMobile) setMobileNavOpen(false);
                    }}
                    className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-[13px] font-medium transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-blue-50 text-blue-800'
                        : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                    }`}
                  >
                    <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-blue-700' : 'text-slate-400'}`} />
                    <span className="truncate">{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </section>
        )}

      </div>

      {/* Pinned Bottom User Panel + Developer Credit Footer */}
      <div className="sticky bottom-0 shrink-0 border-t border-slate-200 bg-white px-3.5 py-3 space-y-2.5">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-slate-900 text-xs font-bold text-white">
              {displayName.slice(0, 2).toUpperCase()}
            </div>
            <div className="min-w-0">
              <div className="truncate text-xs font-semibold text-slate-900">{displayName}</div>
              <div className="truncate text-[11px] text-slate-500">{displayEmail}</div>
              <div className="truncate text-[10px] font-medium text-slate-500">
                {displayRole} · {displayWorkspaceName}
              </div>
            </div>
          </div>
          <div className="flex flex-col items-end gap-1 shrink-0">
            <button
              type="button"
              onClick={() => {
                setSettingsInitialTab('profile');
                setActiveView('settings');
                if (isMobile) setMobileNavOpen(false);
              }}
              className="text-[11px] font-medium text-slate-500 hover:text-slate-900"
              title="Account Settings"
            >
              Profile
            </button>
            {((supabaseEnabled && user) || (!supabaseEnabled && expressAuthenticated)) && (
              <button
                type="button"
                onClick={() => void handleSignOut()}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-red-600 hover:text-red-800"
              >
                <LogOut className="h-3 w-3" />
                Sign Out
              </button>
            )}
          </div>
        </div>

        {/* Subtle Developer Credit Footer */}
        <div className="border-t border-slate-100 pt-2 text-[10px] leading-tight text-slate-400">
          <div>Developed by Shepherd Zisper Phiri</div>
          <div className="mt-0.5 flex items-center justify-between">
            <span>EcomPilot AI · Version 1.0</span>
            <span>&copy; 2026</span>
          </div>
        </div>
      </div>
    </>
  );

  const showGettingStarted =
    !saasState.onboarding.checklistDismissed &&
    (activeView === 'warroom' || activeView === 'upload' || activeView === 'channels');

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex">
      {/* Fixed Full-Height Desktop Sidebar */}
      <aside className="hidden sticky top-0 h-screen w-64 shrink-0 flex-col border-r border-slate-200 bg-white lg:flex print:hidden">
        {renderSidebarContent(false)}
      </aside>

      {/* Mobile Navigation Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden print:hidden">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setMobileNavOpen(false)}
          />
          <div className="relative z-10 flex h-full w-72 flex-col border-r border-slate-200 bg-white">
            {renderSidebarContent(true)}
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 border-b border-slate-200 bg-white print:hidden">
          <div className="flex h-16 items-center justify-between gap-4 px-6">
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
                  {displayWorkspaceName}
                </span>
                <span className="text-slate-300 hidden sm:inline" aria-hidden="true">
                  /
                </span>
                <span className="font-semibold text-slate-900 truncate">{activeNavLabel}</span>
                {loadingInitial && <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-400" />}
              </div>
            </div>

            <div className="flex items-center gap-2.5 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setSettingsInitialTab('team');
                  setActiveView('settings');
                }}
                className="hidden sm:inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                <Settings className="h-3.5 w-3.5" />
                Team &amp; Settings
              </button>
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
          </div>
          <nav
            className="border-t border-slate-100 px-3 sm:px-6"
            aria-label="Marketplace Quick Access"
          >
            <div className="flex items-center gap-1.5 overflow-x-auto py-1.5">
              <span className="hidden shrink-0 px-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400 sm:inline">
                Marketplaces
              </span>
              {QUICK_MARKETPLACES.map((mp) => {
                const Icon = mp.icon;
                const isSelected =
                  mp.id === 'all'
                    ? activeView === 'warroom'
                    : (activeView === 'channels' || activeView === 'upload') &&
                      selectedChannel === mp.id;
                return (
                  <button
                    key={mp.id}
                    type="button"
                    title={mp.label}
                    aria-current={isSelected ? 'page' : undefined}
                    onClick={() => handleQuickMarketplaceClick(mp.id)}
                    className={`inline-flex shrink-0 items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap focus:outline-none focus:ring-2 focus:ring-blue-300 ${
                      isSelected
                        ? 'bg-slate-900 text-white'
                        : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                    }`}
                  >
                    <Icon
                      className={`h-3.5 w-3.5 shrink-0 ${
                        isSelected ? 'text-white' : 'text-slate-400'
                      }`}
                    />
                    <span>{mp.label}</span>
                  </button>
                );
              })}
            </div>
          </nav>
        </header>

        <main className="flex-1 p-6 lg:p-8 print:p-0">
          <div className="mx-auto max-w-[1280px] print:max-w-none">
            {isPlatformOwner && supabaseEnabled && (
              <div className="mb-4 text-right text-xs font-medium text-emerald-700 print:hidden">
                Platform Owner · unlimited operations access
              </div>
            )}
            {supabaseEnabled && activeWorkspaceId && activePointsBalance === 0 && !isPlatformOwner && (
              <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950 print:hidden">
                <span>
                  0 points remaining. This workspace is in read-only mode. Contact Support for help restoring access.
                </span>
                <button
                  type="button"
                  onClick={() => setSupportOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-amber-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-800"
                >
                  <MessageCircle className="h-3.5 w-3.5" />
                  Contact Support
                </button>
              </div>
            )}
            {supabaseEnabled && activeWorkspaceId && activePointsBalance > 0 && !isPlatformOwner && (
              <div className="mb-4 text-right text-xs font-medium text-slate-500 print:hidden">
                {activePointsBalance} points remaining
              </div>
            )}
            {pointsRefreshError && (
              <div role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800 print:hidden">
                {pointsRefreshError}
              </div>
            )}
            {workspaceError && (
              <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-900 print:hidden">
                <div className="flex items-center gap-2.5">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-red-700" />
                  <span className="font-medium">{workspaceError}</span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => void loadWorkspaceBundle()}
                    className="rounded-md border border-red-300 bg-white px-2.5 py-1 font-semibold text-red-800 hover:bg-red-100"
                  >
                    Retry
                  </button>
                  <button
                    type="button"
                    onClick={() => setWorkspaceError(null)}
                    className="font-medium text-red-700 underline"
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            )}

            {supabaseEnabled && pendingInvites.length > 0 && (
              <div className="mb-6 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3.5 text-xs text-blue-950 space-y-2.5 print:hidden">
                <div className="font-semibold">
                  You have {pendingInvites.length} pending workspace invitation
                  {pendingInvites.length === 1 ? '' : 's'}
                </div>
                {inviteActionErr && (
                  <div className="rounded-md border border-red-200 bg-red-50 px-3 py-1.5 text-red-800">
                    {inviteActionErr}
                  </div>
                )}
                <div className="space-y-2">
                  {pendingInvites.map((inv) => {
                    const busy = inviteActionBusyId === inv.id;
                    return (
                      <div
                        key={inv.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-blue-200 bg-white px-3 py-2"
                      >
                        <div className="min-w-0">
                          <span className="font-semibold text-slate-900">{inv.workspaceName}</span>
                          <span className="text-slate-500">
                            {' '}
                            · Role: <strong className="text-slate-700">{inv.role}</strong> · Invited
                            by {inv.invitedByEmail || 'Workspace Admin'}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={async () => {
                              setInviteActionErr(null);
                              setInviteActionBusyId(inv.id);
                              try {
                                await acceptInvite(inv.id);
                              } catch (err) {
                                setInviteActionErr(
                                  err instanceof Error
                                    ? err.message
                                    : 'Failed to accept invitation.',
                                );
                              } finally {
                                setInviteActionBusyId(null);
                              }
                            }}
                            className="rounded-md bg-blue-700 px-3 py-1 font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
                          >
                            Accept
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={async () => {
                              setInviteActionErr(null);
                              setInviteActionBusyId(inv.id);
                              try {
                                await declineInvite(inv.id);
                              } catch (err) {
                                setInviteActionErr(
                                  err instanceof Error
                                    ? err.message
                                    : 'Failed to decline invitation.',
                                );
                              } finally {
                                setInviteActionBusyId(null);
                              }
                            }}
                            className="rounded-md border border-slate-300 bg-white px-3 py-1 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                          >
                            Decline
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {showGettingStarted && (
              <GettingStartedChecklist
                workspaceName={displayWorkspaceName}
                onboarding={saasState.onboarding}
                snapshot={snapshot}
                onChooseMarketplace={() =>
                  void updateOnboarding({ showMarketplaceSetupModal: true })
                }
                onGoToDataCenter={(ch) => {
                  setSelectedChannel(ch);
                  setActiveView('upload');
                }}
                onGoToWarRoom={() => setActiveView('warroom')}
                onGoToTasks={() => setActiveView('tasks')}
                onDismiss={() => void updateOnboarding({ checklistDismissed: true })}
              />
            )}

            {activeView.startsWith('platform-') && isPlatformOwner && (
              <PlatformAdminView
                section={
                  PLATFORM_ADMIN_ITEMS.find((item) => item.id === activeView)?.section ??
                  'workspaces'
                }
              />
            )}

            {activeView === 'warroom' && (
              <OperationsWarRoom
                snapshot={snapshot}
                canWriteOperations={effectiveCanWriteOperations}
                onOpenResolution={handleOpenResolution}
                onOpenChannelCenter={handleOpenChannelCenter}
                onNavigate={setActiveView}
                onRecommendationFeedback={handleRecommendationFeedback}
                onLoadRevenueHistory={
                  supabaseEnabled && activeWorkspaceId
                    ? () => fetchRevenueHistoryFromSupabase(activeWorkspaceId)
                    : undefined
                }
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
                canWriteOperations={effectiveCanWriteOperations}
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
                canWriteOperations={effectiveCanWriteOperations}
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
                  supabaseEnabled && activeWorkspaceId && effectiveCanWriteOperations
                    ? (q) => askSupabaseOperationsDirector(activeWorkspaceId, q)
                    : undefined
                }
                getAuthHeaders={(): Record<string, string> =>
                  expressTokenRef.current
                    ? { Authorization: `Bearer ${expressTokenRef.current}` }
                    : {}
                }
              />
            )}

            {activeView === 'upload' && (
              <DataConnectorsView
                snapshot={snapshot}
                selectedChannel={selectedChannel}
                canWriteOperations={effectiveCanWriteOperations}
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
                defaultRecipientEmail={displayEmail}
                onSaveDailyBrief={
                  supabaseEnabled && activeWorkspaceId && effectiveCanWriteOperations
                    ? async (pack: RoleActionPackId, email: string) => {
                        const saved = await generateDailyBriefInSupabase(activeWorkspaceId, pack, email);
                        return { briefId: saved.briefId, createdAt: saved.createdAt };
                      }
                    : undefined
                }
                onLoadDailyBriefs={
                  supabaseEnabled && activeWorkspaceId
                    ? loadDailyBriefHistory
                    : undefined
                }
              />
            )}

            {activeView === 'pdf' && (
              <PrintablePdfView
                snapshot={snapshot}
                onArchivePdfReport={
                  supabaseEnabled && activeWorkspaceId && effectiveCanWriteOperations
                    ? async (pack: RoleActionPackId) => {
                        await generatePdfReportInSupabase(activeWorkspaceId, pack);
                      }
                    : undefined
                }
              />
            )}

            {activeView === 'integrations' && activeWorkspaceId && (
              <MarketplaceIntegrationsView
                workspaceId={activeWorkspaceId}
                workspaceRole={activeWorkspaceRole || saasState.currentUser.role}
                supabaseEnabled={supabaseEnabled}
                canWriteOperations={effectiveCanWriteOperations}
                onOpenUpload={(channel) => {
                  setSelectedChannel(channel);
                  setActiveView('upload');
                }}
              />
            )}

            {activeView === 'settings' && (
              <SettingsView
                saasState={saasState}
                snapshot={snapshot}
                supabaseEnabled={supabaseEnabled}
                isPlatformOwner={isPlatformOwner}
                initialTab={settingsInitialTab}
                onUpdateWorkspace={handleUpdateWorkspaceAction}
                onCreateWorkspace={handleCreateWorkspaceAction}
                onSwitchWorkspace={handleSwitchWorkspaceAction}
                onInviteMember={handleInviteMemberAction}
                onResendInvite={handleResendInviteAction}
                onCancelInvite={handleCancelInviteAction}
                onChangeMemberRole={handleChangeMemberRoleAction}
                onToggleMemberSuspend={handleToggleMemberSuspendAction}
                onRemoveMember={handleRemoveMemberAction}
                onTransferOwnership={handleTransferOwnershipAction}
                onUpdateProfile={handleUpdateProfileAction}
                onSignOut={handleSignOut}
              />
            )}
          </div>
        </main>
      </div>

      {/* Create Workspace Modal (triggered from Sidebar Switcher) */}
      {createWsModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 print:hidden">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl space-y-4">
            <div className="flex items-start justify-between">
              <div>
                <h2 className="text-lg font-bold text-slate-900">Create New Workspace</h2>
                <p className="mt-1 text-xs text-slate-500">
                  Launch a dedicated operations workspace for a brand or store group.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCreateWsModalOpen(false)}
                className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                aria-label="Close modal"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {createWsError && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
                {createWsError}
              </div>
            )}

            <form onSubmit={(e) => void handleInlineCreateWorkspaceSubmit(e)} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700" htmlFor="modal-ws-name">
                  Workspace Name
                </label>
                <input
                  id="modal-ws-name"
                  type="text"
                  placeholder="e.g., Horizon Home Retail"
                  value={newWorkspaceName}
                  onChange={(e) => setNewWorkspaceName(e.target.value)}
                  className="mt-1.5 w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
                  required
                  minLength={2}
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700" htmlFor="modal-ws-currency">
                  Reporting Currency
                </label>
                <select
                  id="modal-ws-currency"
                  value={newWorkspaceCurrency}
                  onChange={(e) => setNewWorkspaceCurrency(e.target.value as CurrencyCode)}
                  className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900"
                >
                  <option value="ZAR">ZAR (South African Rand - R)</option>
                  <option value="USD">USD (US Dollar - $)</option>
                  <option value="EUR">EUR (Euro - €)</option>
                  <option value="GBP">GBP (British Pound - £)</option>
                </select>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setCreateWsModalOpen(false)}
                  className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creatingWorkspace || newWorkspaceName.trim().length < 2}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {creatingWorkspace ? 'Creating...' : 'Create & Onboard'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* First-Time User Marketplace Selection Onboarding Modal */}
      {saasState.onboarding.showMarketplaceSetupModal && (
        <MarketplaceSelectionModal
          workspaceName={displayWorkspaceName}
          onSelectMarketplace={handleSelectOnboardingMarketplace}
          onSkip={() => void updateOnboarding({ showMarketplaceSetupModal: false })}
        />
      )}

      {supportOpen && (
        <div className="fixed inset-x-3 bottom-20 z-[70] max-h-[min(76vh,720px)] overflow-y-auto rounded-2xl shadow-2xl sm:inset-x-auto sm:right-6 sm:w-[min(800px,calc(100vw-3rem))] print:hidden">
          <SupportView floating onClose={() => setSupportOpen(false)} />
        </div>
      )}
      <button
        type="button"
        onClick={() => setSupportOpen((open) => !open)}
        aria-expanded={supportOpen}
        aria-label={supportOpen ? 'Close Help & Support' : 'Open Help & Support'}
        className="fixed bottom-5 right-5 z-[71] inline-flex items-center gap-2 rounded-full bg-blue-700 px-4 py-3 text-sm font-semibold text-white shadow-lg transition hover:bg-blue-800 focus:outline-none focus:ring-4 focus:ring-blue-200 print:hidden"
      >
        {supportOpen ? <X className="h-5 w-5" /> : <MessageCircle className="h-5 w-5" />}
        <span>{supportOpen ? 'Close' : 'Help & Support'}</span>
      </button>
    </div>
  );
}
