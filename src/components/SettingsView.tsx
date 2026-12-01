import React, { useEffect, useState } from 'react';
import {
  Bell,
  Building2,
  Check,
  Info,
  LogOut,
  Mail,
  Plus,
  RefreshCw,
  RotateCcw,
  Shield,
  Sparkles,
  Tag,
  Trash2,
  User,
  UserPlus,
  Users,
} from 'lucide-react';
import {
  CurrencyCode,
  NotificationPreferences,
  SaaSWorkspaceState,
  TeamRole,
  WarRoomSnapshot,
} from '../engine/types.ts';
import { formatCompactDate } from '../utils/format.ts';
import { PlatformAiSettingsView } from './PlatformAiSettingsView.tsx';

export type SettingsTabId =
  | 'workspace'
  | 'team'
  | 'notifications'
  | 'profile'
  | 'ai-api'
  | 'system'
  | 'version';

interface SettingsViewProps {
  saasState: SaaSWorkspaceState;
  snapshot: WarRoomSnapshot;
  supabaseEnabled: boolean;
  isPlatformOwner: boolean;
  initialTab?: SettingsTabId;
  onUpdateWorkspace: (patch: { name?: string; currency?: CurrencyCode }) => Promise<void>;
  onCreateWorkspace: (name: string, currency: CurrencyCode) => Promise<void>;
  onSwitchWorkspace: (workspaceId: string) => Promise<void>;
  onInviteMember: (email: string, role: TeamRole) => Promise<void>;
  onResendInvite: (inviteId: string) => Promise<void>;
  onCancelInvite: (inviteId: string) => Promise<void>;
  onChangeMemberRole: (memberId: string, role: TeamRole) => Promise<void>;
  onToggleMemberSuspend: (memberId: string, suspend: boolean) => Promise<void>;
  onRemoveMember: (memberId: string) => Promise<void>;
  onTransferOwnership?: (newOwnerMemberId: string) => Promise<void>;
  onUpdateProfile: (patch: {
    name?: string;
    notificationPreferences?: NotificationPreferences;
  }) => Promise<void>;
  onSignOut: () => Promise<void>;
}

const TEAM_ROLES: TeamRole[] = [
  'Owner',
  'Admin',
  'Inventory Manager',
  'Content Manager',
  'Marketplace Manager',
  'Executive',
];

const AUDIT_LABELS: Record<string, string> = {
  user_invited: 'User Invited',
  invite_resent: 'Invite Resent',
  invite_cancelled: 'Invite Cancelled',
  invite_accepted: 'Invite Accepted',
  invite_declined: 'Invite Declined',
  role_changed: 'Role Changed',
  access_suspended: 'Access Suspended',
  access_reactivated: 'Access Reactivated',
  access_removed: 'Access Removed',
  workspace_created: 'Workspace Created',
  workspace_updated: 'Workspace Updated',
  ownership_transferred: 'Ownership Transferred',
  slot_cleared: 'Feed Slot Cleared',
  upload_processed: 'Upload Processed',
};

const SETTINGS_PAGE_SIZE = 50;

function formatDateTimeShort(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-ZA', {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  saasState,
  snapshot,
  supabaseEnabled,
  isPlatformOwner,
  initialTab = 'team',
  onUpdateWorkspace,
  onCreateWorkspace,
  onSwitchWorkspace,
  onInviteMember,
  onResendInvite,
  onCancelInvite,
  onChangeMemberRole,
  onToggleMemberSuspend,
  onRemoveMember,
  onTransferOwnership,
  onUpdateProfile,
  onSignOut,
}) => {
  const [activeTab, setActiveTab] = useState<SettingsTabId>(initialTab);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Workspace form state
  const [wsName, setWsName] = useState(saasState.workspace.name);
  const [wsCurrency, setWsCurrency] = useState<CurrencyCode>(saasState.workspace.currency);
  const [newWsName, setNewWsName] = useState('');
  const [newWsCurrency, setNewWsCurrency] = useState<CurrencyCode>('ZAR');
  const [transferTargetId, setTransferTargetId] = useState('');

  // Invite form state
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<TeamRole>('Inventory Manager');
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [membersPage, setMembersPage] = useState(1);
  const [auditPage, setAuditPage] = useState(1);

  // Profile & notifications form state
  const [profileName, setProfileName] = useState(saasState.currentUser.name);
  const [notifPrefs, setNotifPrefs] = useState<NotificationPreferences>(
    saasState.currentUser.notificationPreferences,
  );

  useEffect(() => {
    setActiveTab(initialTab);
    setFeedback(null);
  }, [initialTab]);

  useEffect(() => {
    setWsName(saasState.workspace.name);
    setWsCurrency(saasState.workspace.currency);
  }, [saasState.workspace.id, saasState.workspace.name, saasState.workspace.currency]);

  useEffect(() => {
    setProfileName(saasState.currentUser.name);
    setNotifPrefs(saasState.currentUser.notificationPreferences);
  }, [saasState.currentUser.name, saasState.currentUser.notificationPreferences]);

  const isAdminOrOwner =
    saasState.currentUser.role === 'Owner' || saasState.currentUser.role === 'Admin';

  const runAction = async (key: string, fn: () => Promise<void>, successText?: string) => {
    setFeedback(null);
    setBusyKey(key);
    try {
      await fn();
      if (successText) {
        setFeedback({ type: 'ok', text: successText });
      }
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Operation failed.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const tabs: {
    id: SettingsTabId;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }[] = [
    { id: 'workspace', label: 'Workspace', icon: Building2 },
    { id: 'team', label: 'Team Members', icon: Users },
    { id: 'notifications', label: 'Notifications', icon: Bell },
    { id: 'profile', label: 'Profile', icon: User },
    { id: 'system', label: 'System Information', icon: Info },
    { id: 'version', label: 'Version', icon: Tag },
  ];
  if (isPlatformOwner) {
    tabs.splice(4, 0, { id: 'ai-api', label: 'Operations AI', icon: Sparkles });
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 border-b border-slate-200 pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
            Administration &amp; Collaboration
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">
            Workspace &amp; Team Settings
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Manage workspace configuration, operational team permissions, invitations, and account preferences.
          </p>
        </div>
        <div className="text-right text-xs text-slate-500">
          <div>
            Active Workspace: <span className="font-semibold text-slate-900">{saasState.workspace.name}</span>
          </div>
          <div className="mt-0.5">
            Your Role: <span className="font-semibold text-slate-900">{saasState.currentUser.role}</span>
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap items-center gap-1 border-b border-slate-200">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setActiveTab(tab.id);
                setFeedback(null);
              }}
              className={`inline-flex items-center gap-2 border-b-2 px-4 py-2.5 text-sm font-medium transition-colors whitespace-nowrap ${
                active
                  ? 'border-blue-700 text-blue-800'
                  : 'border-transparent text-slate-600 hover:border-slate-300 hover:text-slate-900'
              }`}
            >
              <Icon className={`h-4 w-4 ${active ? 'text-blue-700' : 'text-slate-400'}`} />
              <span>{tab.label}</span>
              {tab.id === 'team' && (
                <span className="text-xs font-semibold tabular-nums text-slate-500">
                  ({saasState.teamMembers.length})
                </span>
              )}
            </button>
          );
        })}
      </div>

      {feedback && (
        <div
          className={`flex items-center justify-between rounded-lg border px-4 py-3 text-sm ${
            feedback.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : 'border-red-200 bg-red-50 text-red-900'
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-xs font-medium underline ml-4 shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* ==================== WORKSPACE TAB ==================== */}
      {activeTab === 'workspace' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <section className="lg:col-span-7 rounded-xl border border-slate-200 bg-white p-6 space-y-5">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Active Workspace Details</h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Configure merchant name and reporting currency across War Room, Task Engine, and Reports.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 border-y border-slate-100 py-4 text-sm">
              <div>
                <div className="text-xs text-slate-500">Workspace Owner</div>
                <div className="mt-1 font-medium text-slate-900">{saasState.workspace.ownerName}</div>
                <div className="text-xs text-slate-500">{saasState.workspace.ownerEmail}</div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Created Date</div>
                <div className="mt-1 font-medium text-slate-900 tabular-nums">
                  {formatCompactDate(saasState.workspace.createdAt)}
                </div>
                <div className="text-xs text-slate-500">Default Currency: {saasState.workspace.currency}</div>
              </div>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void runAction(
                  'save-ws',
                  () => onUpdateWorkspace({ name: wsName, currency: wsCurrency }),
                  'Workspace settings updated.',
                );
              }}
              className="space-y-4"
            >
              <div>
                <label className="block text-xs font-medium text-slate-700" htmlFor="ws-name-input">
                  Workspace Name
                </label>
                <input
                  id="ws-name-input"
                  type="text"
                  value={wsName}
                  disabled={!isAdminOrOwner}
                  onChange={(e) => setWsName(e.target.value)}
                  className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none disabled:bg-slate-50 disabled:text-slate-500"
                  required
                  minLength={2}
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700" htmlFor="ws-currency-select">
                  Reporting Currency
                </label>
                <select
                  id="ws-currency-select"
                  value={wsCurrency}
                  disabled={!isAdminOrOwner}
                  onChange={(e) => setWsCurrency(e.target.value as CurrencyCode)}
                  className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none disabled:bg-slate-50"
                >
                  <option value="ZAR">ZAR (South African Rand - R)</option>
                  <option value="USD">USD (US Dollar - $)</option>
                  <option value="EUR">EUR (Euro - €)</option>
                  <option value="GBP">GBP (British Pound - £)</option>
                </select>
              </div>

              <div className="flex items-center justify-between pt-2">
                {!isAdminOrOwner ? (
                  <span className="text-xs text-slate-500">
                    Only Workspace Owner or Admin can edit workspace settings.
                  </span>
                ) : (
                  <span className="text-xs text-slate-500">
                    Changes reflect across all team members immediately.
                  </span>
                )}
                <button
                  type="submit"
                  disabled={!isAdminOrOwner || busyKey === 'save-ws'}
                  className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
                >
                  <Check className="h-3.5 w-3.5" />
                  {busyKey === 'save-ws' ? 'Saving...' : 'Save Workspace'}
                </button>
              </div>
            </form>
          </section>

          <section className="lg:col-span-5 space-y-6">
            {/* Switch Workspace */}
            <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
              <div>
                <h2 className="text-base font-semibold text-slate-900">Your Workspaces</h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  Switch active merchant workspace or monitor multi-brand operations.
                </p>
              </div>

              <div className="divide-y divide-slate-100 border-y border-slate-100">
                {saasState.workspaces.map((ws) => {
                  const isCurrent = ws.id === saasState.workspace.id;
                  return (
                    <div key={ws.id} className="flex items-center justify-between gap-3 py-3">
                      <div className="min-w-0">
                        <div className="truncate text-sm font-medium text-slate-900">{ws.name}</div>
                        <div className="text-xs text-slate-500 tabular-nums">
                          {ws.role} · {ws.currency} · Created {formatCompactDate(ws.createdAt)}
                        </div>
                      </div>
                      {isCurrent ? (
                        <span className="text-xs font-semibold text-blue-700 shrink-0">Active</span>
                      ) : (
                        <button
                          type="button"
                          disabled={busyKey === `switch-${ws.id}`}
                          onClick={() =>
                            void runAction(
                              `switch-${ws.id}`,
                              () => onSwitchWorkspace(ws.id),
                              `Switched workspace to ${ws.name}.`,
                            )
                          }
                          className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 shrink-0"
                        >
                          Switch
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Create New Workspace */}
            <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
              <div>
                <h2 className="text-base font-semibold text-slate-900">Create New Workspace</h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  Launch an isolated operations workspace with guided marketplace onboarding.
                </p>
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const clean = newWsName.trim();
                  if (clean.length < 2) return;
                  void runAction(
                    'create-ws',
                    async () => {
                      await onCreateWorkspace(clean, newWsCurrency);
                      setNewWsName('');
                    },
                    `Created workspace "${clean}".`,
                  );
                }}
                className="space-y-3"
              >
                <div>
                  <label className="block text-xs font-medium text-slate-700" htmlFor="new-ws-name">
                    New Workspace Name
                  </label>
                  <input
                    id="new-ws-name"
                    type="text"
                    placeholder="e.g., Cape Town Lifestyle Group"
                    value={newWsName}
                    onChange={(e) => setNewWsName(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
                    required
                    minLength={2}
                  />
                </div>
                <div className="flex items-end gap-3">
                  <div className="flex-1">
                    <label className="block text-xs font-medium text-slate-700" htmlFor="new-ws-currency">
                      Currency
                    </label>
                    <select
                      id="new-ws-currency"
                      value={newWsCurrency}
                      onChange={(e) => setNewWsCurrency(e.target.value as CurrencyCode)}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                    >
                      <option value="ZAR">ZAR (R)</option>
                      <option value="USD">USD ($)</option>
                      <option value="EUR">EUR (€)</option>
                      <option value="GBP">GBP (£)</option>
                    </select>
                  </div>
                  <button
                    type="submit"
                    disabled={busyKey === 'create-ws' || newWsName.trim().length < 2}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {busyKey === 'create-ws' ? 'Creating...' : 'Create Workspace'}
                  </button>
                </div>
              </form>
            </div>

            {saasState.currentUser.role === 'Owner' && onTransferOwnership && (() => {
              const candidates = saasState.teamMembers.filter(
                (m) =>
                  m.status === 'active' &&
                  m.role !== 'Owner' &&
                  m.email.toLowerCase() !== saasState.currentUser.email.toLowerCase(),
              );
              return (
                <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-3">
                  <div>
                    <h2 className="text-base font-semibold text-slate-900">Transfer Ownership</h2>
                    <p className="mt-0.5 text-xs text-slate-500">
                      Explicitly transfer Workspace Owner control to another active team member. Your role will become Admin.
                    </p>
                  </div>
                  {candidates.length === 0 ? (
                    <p className="text-xs text-slate-500">
                      Invite and activate at least one other team member before transferring ownership.
                    </p>
                  ) : (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (!transferTargetId) return;
                        void runAction(
                          'transfer-ownership',
                          async () => {
                            await onTransferOwnership(transferTargetId);
                            setTransferTargetId('');
                          },
                          'Workspace ownership transferred successfully.',
                        );
                      }}
                      className="space-y-3"
                    >
                      <select
                        aria-label="Select new workspace owner"
                        value={transferTargetId}
                        onChange={(e) => setTransferTargetId(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                        required
                      >
                        <option value="">Select active member...</option>
                        {candidates.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name} ({m.email} · {m.role})
                          </option>
                        ))}
                      </select>
                      <button
                        type="submit"
                        disabled={!transferTargetId || busyKey === 'transfer-ownership'}
                        className="w-full rounded-lg border border-red-300 bg-red-50 px-4 py-2 text-xs font-semibold text-red-800 hover:bg-red-100 disabled:opacity-50"
                      >
                        {busyKey === 'transfer-ownership' ? 'Transferring...' : 'Transfer Ownership'}
                      </button>
                    </form>
                  )}
                </div>
              );
            })()}
          </section>
        </div>
      )}

      {/* ==================== TEAM MANAGEMENT TAB ==================== */}
      {activeTab === 'team' && (
        <div className="space-y-6">
          {/* Invite Team Member */}
          <section className="rounded-xl border border-slate-200 bg-white p-6">
            <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
              <div className="max-w-md">
                <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
                  <UserPlus className="h-4 w-4 text-blue-700" />
                  Invite Team Member
                </h2>
                <p className="mt-1 text-xs text-slate-500">
                  Assign operational ownership across Inventory, Content, Marketplace, Admin, or Executive views.
                </p>
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const cleanEmail = inviteEmail.trim();
                  if (!cleanEmail) return;
                  void runAction(
                    'invite-member',
                    async () => {
                      await onInviteMember(cleanEmail, inviteRole);
                      setInviteEmail('');
                    },
                    `Invitation sent to ${cleanEmail} as ${inviteRole}.`,
                  );
                }}
                className="flex flex-1 flex-col gap-3 sm:flex-row sm:items-end lg:max-w-2xl"
              >
                <div className="flex-1">
                  <label className="block text-xs font-medium text-slate-700" htmlFor="invite-email">
                    Teammate Email
                  </label>
                  <input
                    id="invite-email"
                    type="email"
                    placeholder="colleague@company.com"
                    value={inviteEmail}
                    disabled={!isAdminOrOwner}
                    onChange={(e) => setInviteEmail(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none disabled:bg-slate-50"
                    required
                  />
                </div>
                <div className="sm:w-52">
                  <label className="block text-xs font-medium text-slate-700" htmlFor="invite-role">
                    Assign Role
                  </label>
                  <select
                    id="invite-role"
                    value={inviteRole}
                    disabled={!isAdminOrOwner}
                    onChange={(e) => setInviteRole(e.target.value as TeamRole)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 disabled:bg-slate-50"
                  >
                    {TEAM_ROLES.filter(
                      (r) => r !== 'Owner' || saasState.currentUser.role === 'Owner',
                    ).map((role) => (
                      <option key={role} value={role}>
                        {role}
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  type="submit"
                  disabled={!isAdminOrOwner || busyKey === 'invite-member' || !inviteEmail.trim()}
                  className="inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap h-[38px]"
                >
                  <Mail className="h-3.5 w-3.5" />
                  {busyKey === 'invite-member' ? 'Sending...' : 'Invite Member'}
                </button>
              </form>
            </div>
            {!isAdminOrOwner && (
              <p className="mt-3 text-xs text-amber-700">
                Only Owners and Admins can invite teammates or modify roles.
              </p>
            )}
          </section>

          {/* Active Team Members Table */}
          <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="border-b border-slate-200 px-6 py-4 flex items-center justify-between">
              <div>
                <h2 className="text-base font-semibold text-slate-900">Team Members</h2>
                <p className="text-xs text-slate-500">
                  Manage workspace roles, suspend access, or remove inactive collaborators.
                </p>
              </div>
              <span className="text-xs font-medium text-slate-500 tabular-nums">
                {saasState.teamMembers.length} total
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-6 py-3">Name</th>
                    <th className="px-4 py-3">Email</th>
                    <th className="px-4 py-3">Role</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Last Active</th>
                    <th className="px-6 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(() => {
                    const totalMemPages = Math.max(1, Math.ceil(saasState.teamMembers.length / SETTINGS_PAGE_SIZE));
                    const safeMemPage = Math.min(membersPage, totalMemPages);
                    return saasState.teamMembers
                      .slice((safeMemPage - 1) * SETTINGS_PAGE_SIZE, safeMemPage * SETTINGS_PAGE_SIZE)
                      .map((member) => {
                    const isSelf =
                      member.email.toLowerCase() === saasState.currentUser.email.toLowerCase();
                    const isOwnerRow = member.role === 'Owner';
                    const canModifyRow =
                      isAdminOrOwner &&
                      !isSelf &&
                      (!isOwnerRow || saasState.currentUser.role === 'Owner');

                    return (
                      <tr key={member.id} className="hover:bg-slate-50/70">
                        <td className="px-6 py-3.5 font-medium text-slate-900 whitespace-nowrap">
                          <div className="flex items-center gap-2.5">
                            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-slate-900 text-[11px] font-bold text-white">
                              {member.name.slice(0, 2).toUpperCase()}
                            </div>
                            <span>{member.name}</span>
                            {isSelf && (
                              <span className="text-[11px] font-normal text-slate-400">(You)</span>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3.5 text-slate-600">{member.email}</td>
                        <td className="px-4 py-3.5">
                          {canModifyRow ? (
                            <select
                              aria-label={`Role for ${member.email}`}
                              value={member.role}
                              disabled={busyKey === `role-${member.id}`}
                              onChange={(e) =>
                                void runAction(
                                  `role-${member.id}`,
                                  () =>
                                    onChangeMemberRole(member.id, e.target.value as TeamRole),
                                  `Updated ${member.name}'s role.`,
                                )
                              }
                              className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-800"
                            >
                              {TEAM_ROLES.filter(
                                (r) => r !== 'Owner' || saasState.currentUser.role === 'Owner',
                              ).map((role) => (
                                <option key={role} value={role}>
                                  {role}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <span className="text-xs font-semibold text-slate-800">
                              {member.role}
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3.5 whitespace-nowrap">
                          <span className="inline-flex items-center gap-1.5 text-xs font-medium">
                            <span
                              className={`h-2 w-2 rounded-full ${
                                member.status === 'active'
                                  ? 'bg-emerald-600'
                                  : member.status === 'suspended'
                                    ? 'bg-red-600'
                                    : 'bg-amber-500'
                              }`}
                            />
                            <span
                              className={
                                member.status === 'active'
                                  ? 'text-emerald-800'
                                  : member.status === 'suspended'
                                    ? 'text-red-800'
                                    : 'text-amber-800'
                              }
                            >
                              {member.status === 'active'
                                ? 'Active'
                                : member.status === 'suspended'
                                  ? 'Suspended'
                                  : 'Invited'}
                            </span>
                          </span>
                        </td>
                        <td className="px-4 py-3.5 text-xs text-slate-500 tabular-nums whitespace-nowrap">
                          {formatDateTimeShort(member.lastActiveAt)}
                        </td>
                        <td className="px-6 py-3.5 text-right whitespace-nowrap">
                          {canModifyRow && !isOwnerRow ? (
                            <div className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                disabled={busyKey === `suspend-${member.id}`}
                                onClick={() =>
                                  void runAction(
                                    `suspend-${member.id}`,
                                    () =>
                                      onToggleMemberSuspend(
                                        member.id,
                                        member.status !== 'suspended',
                                      ),
                                    member.status === 'suspended'
                                      ? `Reactivated ${member.email}.`
                                      : `Suspended ${member.email}.`,
                                  )
                                }
                                className="rounded-md border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                              >
                                {member.status === 'suspended' ? 'Reactivate' : 'Suspend Access'}
                              </button>

                              {confirmRemoveId === member.id ? (
                                <span className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    disabled={busyKey === `remove-${member.id}`}
                                    onClick={() =>
                                      void runAction(
                                        `remove-${member.id}`,
                                        async () => {
                                          await onRemoveMember(member.id);
                                          setConfirmRemoveId(null);
                                        },
                                        `Removed ${member.email} from workspace.`,
                                      )
                                    }
                                    className="rounded-md bg-red-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-red-700"
                                  >
                                    Confirm
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmRemoveId(null)}
                                    className="rounded-md border border-slate-200 px-2 py-1 text-xs text-slate-600"
                                  >
                                    Cancel
                                  </button>
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmRemoveId(member.id)}
                                  className="inline-flex items-center gap-1 rounded-md border border-red-200 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50"
                                >
                                  <Trash2 className="h-3 w-3" />
                                  Remove
                                </button>
                              )}
                            </div>
                          ) : (
                            <span className="text-xs text-slate-400">Protected</span>
                          )}
                        </td>
                      </tr>
                    );
                  });
                  })()}
                </tbody>
              </table>
            </div>
            {saasState.teamMembers.length > SETTINGS_PAGE_SIZE && (() => {
              const totalMemPages = Math.ceil(saasState.teamMembers.length / SETTINGS_PAGE_SIZE);
              const safeMemPage = Math.min(membersPage, totalMemPages);
              return (
                <div className="flex items-center justify-between border-t border-slate-200 px-6 py-3 text-xs text-slate-600">
                  <span className="tabular-nums">
                    Showing {(safeMemPage - 1) * SETTINGS_PAGE_SIZE + 1}–
                    {Math.min(safeMemPage * SETTINGS_PAGE_SIZE, saasState.teamMembers.length)} of {saasState.teamMembers.length} members
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={safeMemPage <= 1}
                      onClick={() => setMembersPage((p) => Math.max(1, p - 1))}
                      className="rounded border border-slate-200 px-2.5 py-1 font-medium hover:bg-slate-50 disabled:opacity-50"
                    >
                      Previous
                    </button>
                    <span className="tabular-nums">Page {safeMemPage} / {totalMemPages}</span>
                    <button
                      type="button"
                      disabled={safeMemPage >= totalMemPages}
                      onClick={() => setMembersPage((p) => Math.min(totalMemPages, p + 1))}
                      className="rounded border border-slate-200 px-2.5 py-1 font-medium hover:bg-slate-50 disabled:opacity-50"
                    >
                      Next
                    </button>
                  </div>
                </div>
              );
            })()}
          </section>

          {/* Pending Invitations & Audit Trail */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* Pending Invitations */}
            <section className="lg:col-span-6 rounded-xl border border-slate-200 bg-white overflow-hidden">
              <div className="border-b border-slate-200 px-6 py-4 flex items-center justify-between">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">Pending Invitations</h2>
                  <p className="text-xs text-slate-500">
                    Awaiting signup or acceptance by invited team members.
                  </p>
                </div>
                <span className="text-xs font-medium text-slate-500 tabular-nums">
                  {saasState.pendingInvites.length} pending
                </span>
              </div>

              {saasState.pendingInvites.length === 0 ? (
                <div className="px-6 py-8 text-center text-sm text-slate-500">
                  No pending invitations. Use the Invite Member form above to add collaborators.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold uppercase tracking-wider text-slate-500">
                      <tr>
                        <th className="px-5 py-3">Email</th>
                        <th className="px-3 py-3">Role</th>
                        <th className="px-3 py-3">Invited</th>
                        <th className="px-5 py-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {saasState.pendingInvites.map((inv) => (
                        <tr key={inv.id} className="hover:bg-slate-50/70">
                          <td className="px-5 py-3 font-medium text-slate-900">{inv.email}</td>
                          <td className="px-3 py-3 text-xs font-medium text-slate-700">{inv.role}</td>
                          <td className="px-3 py-3 text-xs text-slate-500 tabular-nums whitespace-nowrap">
                            {formatCompactDate(inv.invitedAt)}
                          </td>
                          <td className="px-5 py-3 text-right whitespace-nowrap">
                            {isAdminOrOwner && (
                              <div className="inline-flex items-center gap-2">
                                <button
                                  type="button"
                                  disabled={busyKey === `resend-${inv.id}`}
                                  onClick={() =>
                                    void runAction(
                                      `resend-${inv.id}`,
                                      () => onResendInvite(inv.id),
                                      `Resent invitation to ${inv.email}.`,
                                    )
                                  }
                                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                                >
                                  <RefreshCw className="h-3 w-3" />
                                  Resend Invite
                                </button>
                                <button
                                  type="button"
                                  disabled={busyKey === `cancel-${inv.id}`}
                                  onClick={() =>
                                    void runAction(
                                      `cancel-${inv.id}`,
                                      () => onCancelInvite(inv.id),
                                      `Cancelled invitation for ${inv.email}.`,
                                    )
                                  }
                                  className="rounded-md border border-red-200 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50"
                                >
                                  Cancel Invite
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {/* Audit Trail */}
            <section className="lg:col-span-6 rounded-xl border border-slate-200 bg-white overflow-hidden">
              <div className="border-b border-slate-200 px-6 py-4 flex items-center justify-between">
                <div>
                  <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
                    <Shield className="h-4 w-4 text-slate-600" />
                    Team &amp; Access Audit Trail
                  </h2>
                  <p className="text-xs text-slate-500">
                    Immutable log of invitations, role updates, and access changes.
                  </p>
                </div>
              </div>

              {saasState.auditLogs.length === 0 ? (
                <div className="px-6 py-8 text-center text-sm text-slate-500">
                  No audit events recorded yet.
                </div>
              ) : (() => {
                const totalAuditPages = Math.max(1, Math.ceil(saasState.auditLogs.length / SETTINGS_PAGE_SIZE));
                const safeAuditPage = Math.min(auditPage, totalAuditPages);
                const pageLogs = saasState.auditLogs.slice(
                  (safeAuditPage - 1) * SETTINGS_PAGE_SIZE,
                  safeAuditPage * SETTINGS_PAGE_SIZE,
                );
                return (
                  <>
                    <div className="max-h-80 overflow-y-auto divide-y divide-slate-100">
                      {pageLogs.map((log) => (
                        <div key={log.id} className="px-6 py-3 text-xs space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-slate-900">
                              {AUDIT_LABELS[log.actionType] ?? log.actionType}
                            </span>
                            <span className="text-slate-400 tabular-nums">
                              {formatDateTimeShort(log.createdAt)}
                            </span>
                          </div>
                          <p className="text-slate-700">{log.details}</p>
                          <div className="text-[11px] text-slate-400">By {log.actorEmail}</div>
                        </div>
                      ))}
                    </div>
                    {totalAuditPages > 1 && (
                      <div className="flex items-center justify-between border-t border-slate-200 px-6 py-2.5 text-xs text-slate-600">
                        <span className="tabular-nums">
                          Page {safeAuditPage} / {totalAuditPages}
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={safeAuditPage <= 1}
                            onClick={() => setAuditPage((p) => Math.max(1, p - 1))}
                            className="rounded border border-slate-200 px-2 py-1 font-medium hover:bg-slate-50 disabled:opacity-50"
                          >
                            Previous
                          </button>
                          <button
                            type="button"
                            disabled={safeAuditPage >= totalAuditPages}
                            onClick={() => setAuditPage((p) => Math.min(totalAuditPages, p + 1))}
                            className="rounded border border-slate-200 px-2 py-1 font-medium hover:bg-slate-50 disabled:opacity-50"
                          >
                            Next
                          </button>
                        </div>
                      </div>
                    )}
                  </>
                );
              })()}
            </section>
          </div>
        </div>
      )}

      {/* ==================== NOTIFICATIONS TAB ==================== */}
      {activeTab === 'notifications' && (
        <section className="max-w-2xl rounded-xl border border-slate-200 bg-white p-6 space-y-5">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Operational Alert Preferences</h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Control daily executive briefs and real-time operational exception alerts.
            </p>
          </div>

          <div className="space-y-4 divide-y divide-slate-100">
            <label className="flex items-start justify-between gap-4 pt-2 cursor-pointer">
              <div>
                <div className="text-sm font-medium text-slate-900">Daily Operations Brief</div>
                <div className="text-xs text-slate-500">
                  Morning summary of War Room exposure, critical tasks due, and recovered margin.
                </div>
              </div>
              <input
                type="checkbox"
                checked={notifPrefs.dailyBrief}
                onChange={(e) =>
                  setNotifPrefs((p) => ({ ...p, dailyBrief: e.target.checked }))
                }
                className="mt-1 h-4 w-4 rounded border-slate-300 text-blue-700"
              />
            </label>

            <label className="flex items-start justify-between gap-4 pt-4 cursor-pointer">
              <div>
                <div className="text-sm font-medium text-slate-900">Critical Buyability &amp; Margin Alerts</div>
                <div className="text-xs text-slate-500">
                  Immediate alert when high-velocity SKUs become non-buyable or fall below safe margin floor.
                </div>
              </div>
              <input
                type="checkbox"
                checked={notifPrefs.criticalAlerts}
                onChange={(e) =>
                  setNotifPrefs((p) => ({ ...p, criticalAlerts: e.target.checked }))
                }
                className="mt-1 h-4 w-4 rounded border-slate-300 text-blue-700"
              />
            </label>

            <label className="flex items-start justify-between gap-4 pt-4 cursor-pointer">
              <div>
                <div className="text-sm font-medium text-slate-900">Stockout Lead-Time Warnings</div>
                <div className="text-xs text-slate-500">
                  Notify Inventory Managers when available days-cover drops below supplier lead time.
                </div>
              </div>
              <input
                type="checkbox"
                checked={notifPrefs.stockoutAlerts}
                onChange={(e) =>
                  setNotifPrefs((p) => ({ ...p, stockoutAlerts: e.target.checked }))
                }
                className="mt-1 h-4 w-4 rounded border-slate-300 text-blue-700"
              />
            </label>

            <label className="flex items-start justify-between gap-4 pt-4 cursor-pointer">
              <div>
                <div className="text-sm font-medium text-slate-900">Weekly Executive Impact Digest</div>
                <div className="text-xs text-slate-500">
                  Weekly summary of verified revenue recovered and recommendation accuracy benchmarks.
                </div>
              </div>
              <input
                type="checkbox"
                checked={notifPrefs.weeklyDigest}
                onChange={(e) =>
                  setNotifPrefs((p) => ({ ...p, weeklyDigest: e.target.checked }))
                }
                className="mt-1 h-4 w-4 rounded border-slate-300 text-blue-700"
              />
            </label>

            <div className="flex items-center justify-between pt-4">
              <div>
                <div className="text-sm font-medium text-slate-900">Daily Brief Dispatch Time</div>
                <div className="text-xs text-slate-500">Local operational timezone schedule</div>
              </div>
              <select
                value={notifPrefs.briefTime}
                onChange={(e) => setNotifPrefs((p) => ({ ...p, briefTime: e.target.value }))}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 tabular-nums"
              >
                <option value="06:00">06:00</option>
                <option value="06:30">06:30</option>
                <option value="07:00">07:00</option>
                <option value="08:00">08:00</option>
              </select>
            </div>
          </div>

          <div className="flex justify-end pt-2">
            <button
              type="button"
              disabled={busyKey === 'save-notifs'}
              onClick={() =>
                void runAction(
                  'save-notifs',
                  () => onUpdateProfile({ notificationPreferences: notifPrefs }),
                  'Notification preferences saved.',
                )
              }
              className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              <Check className="h-3.5 w-3.5" />
              {busyKey === 'save-notifs' ? 'Saving...' : 'Save Preferences'}
            </button>
          </div>
        </section>
      )}

      {/* ==================== PROFILE TAB ==================== */}
      {activeTab === 'profile' && (
        <section className="max-w-2xl rounded-xl border border-slate-200 bg-white p-6 space-y-6">
          <div className="flex items-center gap-4 border-b border-slate-100 pb-5">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-base font-bold text-white">
              {saasState.currentUser.name.slice(0, 2).toUpperCase()}
            </div>
            <div>
              <h2 className="text-base font-semibold text-slate-900">{saasState.currentUser.name}</h2>
              <p className="text-xs text-slate-500">{saasState.currentUser.email}</p>
              <p className="mt-1 text-xs text-slate-600">
                Role: <span className="font-semibold text-slate-900">{saasState.currentUser.role}</span> · Workspace:{' '}
                <span className="font-semibold text-slate-900">{saasState.workspace.name}</span>
              </p>
            </div>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void runAction(
                'save-profile',
                () => onUpdateProfile({ name: profileName }),
                'Profile updated.',
              );
            }}
            className="space-y-4"
          >
            <div>
              <label className="block text-xs font-medium text-slate-700" htmlFor="profile-name">
                Display Name
              </label>
              <input
                id="profile-name"
                type="text"
                value={profileName}
                onChange={(e) => setProfileName(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
                required
                minLength={2}
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">Account Email</label>
              <input
                type="email"
                value={saasState.currentUser.email}
                disabled
                className="mt-1.5 w-full rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm text-slate-500"
              />
            </div>

            <div className="flex items-center justify-between pt-2">
              <button
                type="button"
                onClick={() => void onSignOut()}
                className="inline-flex items-center gap-2 rounded-lg border border-red-200 bg-white px-4 py-2 text-xs font-semibold text-red-700 hover:bg-red-50"
              >
                <LogOut className="h-3.5 w-3.5" />
                Sign Out
              </button>
              <button
                type="submit"
                disabled={busyKey === 'save-profile'}
                className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                <Check className="h-3.5 w-3.5" />
                {busyKey === 'save-profile' ? 'Saving...' : 'Save Profile'}
              </button>
            </div>
          </form>
        </section>
      )}

      {/* ==================== SYSTEM INFORMATION TAB ==================== */}
      {activeTab === 'system' && (
        <section className="max-w-3xl rounded-xl border border-slate-200 bg-white p-6 space-y-5">
          <div>
            <h2 className="text-base font-semibold text-slate-900">System Information</h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Platform runtime environment, workspace identifiers, and live operational dataset summary.
            </p>
          </div>

          <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2 border-t border-slate-100 pt-4 text-sm">
            <div className="rounded-lg border border-slate-200 p-4">
              <dt className="text-xs text-slate-500">Backend Persistence</dt>
              <dd className="mt-1 font-semibold text-slate-900">
                {supabaseEnabled
                  ? 'Supabase PostgreSQL + Storage + Edge Functions'
                  : 'Express Operations Execution Store'}
              </dd>
            </div>
            <div className="rounded-lg border border-slate-200 p-4">
              <dt className="text-xs text-slate-500">Active Workspace ID</dt>
              <dd className="mt-1 font-semibold text-slate-900 tabular-nums truncate">
                {saasState.workspace.id}
              </dd>
            </div>
            <div className="rounded-lg border border-slate-200 p-4">
              <dt className="text-xs text-slate-500">Tracked Catalog SKUs</dt>
              <dd className="mt-1 font-semibold text-slate-900 tabular-nums">
                {snapshot.records.length} channel-SKU records
              </dd>
            </div>
            <div className="rounded-lg border border-slate-200 p-4">
              <dt className="text-xs text-slate-500">Data Centers Uploaded</dt>
              <dd className="mt-1 font-semibold text-slate-900 tabular-nums">
                {snapshot.dataCenters.filter((dc) => dc.uploadedCount > 0).length} /{' '}
                {snapshot.dataCenters.length} marketplaces active
              </dd>
            </div>
            <div className="rounded-lg border border-slate-200 p-4">
              <dt className="text-xs text-slate-500">Active Decisions &amp; Tasks</dt>
              <dd className="mt-1 font-semibold text-slate-900 tabular-nums">
                {snapshot.decisions.length} decisions · {snapshot.tasks.length} tasks
              </dd>
            </div>
            <div className="rounded-lg border border-slate-200 p-4">
              <dt className="text-xs text-slate-500">Last Snapshot Sync</dt>
              <dd className="mt-1 font-semibold text-slate-900 tabular-nums">
                {formatDateTimeShort(snapshot.generatedAt)}
              </dd>
            </div>
          </dl>
        </section>
      )}

      {/* ==================== VERSION TAB ==================== */}
      {activeTab === 'version' && (
        <section className="max-w-2xl rounded-xl border border-slate-200 bg-white p-6 space-y-4">
          <div className="flex items-start justify-between border-b border-slate-100 pb-4">
            <div>
              <h2 className="text-lg font-bold text-slate-900">EcomPilot AI</h2>
              <p className="text-sm text-slate-600">Operations Execution Platform</p>
            </div>
            <span className="text-sm font-semibold text-slate-900 tabular-nums">Version 1.0</span>
          </div>

          <div className="space-y-2 text-sm text-slate-600">
            <p>
              Built for omnichannel merchants managing Shopify, Takealot, Amazon Seller, Amazon Vendor, Makro, and Leroy Merlin operations.
            </p>
            <ul className="list-disc pl-5 space-y-1 text-xs text-slate-600">
              <li>Operations War Room with SKU-deduplicated 14-day margin &amp; revenue-at-risk sizing</li>
              <li>Commercial Safety Layer &amp; Inventory Lead-Time Accuracy Engine</li>
              <li>Marketplace-Specific Data Centers with readiness scoring</li>
              <li>Task Engine, Resolution Center, Recommendation Accuracy Ledger &amp; CEO Impact Briefs</li>
              <li>Multi-workspace collaboration, RBAC Team Management &amp; Audit Trail</li>
            </ul>
          </div>

          <div className="border-t border-slate-100 pt-4 text-xs text-slate-500 space-y-0.5">
            <div>Developed by Shepherd Zisper Phiri</div>
            <div>EcomPilot AI · Version 1.0 · &copy; 2026</div>
          </div>
        </section>
      )}

      {activeTab === 'ai-api' && isPlatformOwner && (
        <PlatformAiSettingsView supabaseEnabled={supabaseEnabled} />
      )}
    </div>
  );
};
