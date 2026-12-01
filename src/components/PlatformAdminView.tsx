import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Loader2, RefreshCw, ShieldCheck } from 'lucide-react';
import { getSupabaseClient } from '../lib/supabase.ts';

export type PlatformAdminSection =
  | 'workspaces'
  | 'users'
  | 'subscriptions'
  | 'connections'
  | 'uploads'
  | 'audit'
  | 'health';

interface WorkspaceRow {
  id: string;
  name: string;
  slug: string;
  status: 'active' | 'suspended';
  owner_user_id: string;
  owner_email?: string;
  owner_name?: string | null;
  created_at: string;
  points_balance?: number;
}

interface UserRow {
  id: string;
  email: string;
  full_name: string | null;
  platform_role: 'platform_admin' | 'platform_owner' | null;
  created_at: string;
}

interface UploadRow {
  id: string;
  workspace_id: string;
  workspace_name?: string;
  channel: string;
  file_name: string;
  processing_status: string;
  file_size_bytes: number;
  uploaded_at: string;
  storage_bucket: string;
  storage_path: string;
}

interface ConnectionRow {
  id: string;
  workspace_id: string;
  workspace_name?: string;
  channel: string;
  account_label: string;
  status: string;
  last_synced_at: string | null;
}

interface AuditRow {
  id: string;
  action_type: string;
  target_type: string;
  target_label: string;
  actor_email: string;
  created_at: string;
  details?: string;
}

const PAGE_SIZE = 50;

const SECTION_TITLES: Record<PlatformAdminSection, string> = {
  workspaces: 'Workspaces',
  users: 'Users',
  subscriptions: 'Subscriptions',
  connections: 'Marketplace Connections',
  uploads: 'Uploads',
  audit: 'Audit Logs',
  health: 'System Health',
};

function formatDate(value: string | null | undefined): string {
  if (!value) return '—';
  return new Date(value).toLocaleString();
}

function formatBytes(value: number): string {
  if (!value) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const unit = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1);
  return `${(value / 1024 ** unit).toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
}

export function PlatformAdminView({ section }: { section: PlatformAdminSection }) {
  const [connectionsView, setConnectionsView] = useState<'connections' | 'uploads'>('connections');
  const currentSection = section === 'connections' ? connectionsView : section;
  const [rows, setRows] = useState<unknown[]>([]);
  const [nextOffset, setNextOffset] = useState(0);
  const [hasMore, setHasMore] = useState(true);
  const [loading, setLoading] = useState(false);
  const [actionId, setActionId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [ownerEmails, setOwnerEmails] = useState<Record<string, string>>({});
  const [pointAmounts, setPointAmounts] = useState<Record<string, string>>({});
  const [pointReasons, setPointReasons] = useState<Record<string, string>>({});
  const [healthCounts, setHealthCounts] = useState<Record<string, number | null>>({});

  const loadPage = useCallback(async (offset: number, append: boolean) => {
    if (currentSection === 'health') return;
    setLoading(true);
    setError(null);
    try {
      const sb = getSupabaseClient();
      let nextRows: unknown[] = [];

      if (currentSection === 'workspaces' || currentSection === 'subscriptions') {
        const { data, error: queryError } = await sb
          .from('workspaces')
          .select('id, name, slug, status, owner_user_id, created_at')
          .order('created_at', { ascending: false })
          .range(offset, offset + PAGE_SIZE - 1);
        if (queryError) throw queryError;
        const workspaces = data ?? [];
        const ownerIds = [...new Set(workspaces.map((row) => row.owner_user_id))];
        const { data: owners, error: ownersError } = ownerIds.length
          ? await sb.from('users_profiles').select('id, email, full_name').in('id', ownerIds)
          : { data: [], error: null };
        if (ownersError) throw ownersError;
        const ownerById = new Map((owners ?? []).map((owner) => [owner.id, owner]));
        let balanceByWorkspace = new Map<string, number>();
        if (currentSection === 'subscriptions' && ownerIds.length) {
          const workspaceIds = workspaces.map((row) => row.id);
          const { data: balances, error: balancesError } = await sb
            .from('workspace_point_balances')
            .select('workspace_id, points_balance')
            .in('workspace_id', workspaceIds);
          if (balancesError) throw balancesError;
          balanceByWorkspace = new Map(
            (balances ?? []).map((balance) => [balance.workspace_id, balance.points_balance]),
          );
        }
        nextRows = workspaces.map((workspace) => ({
          ...workspace,
          owner_email: ownerById.get(workspace.owner_user_id)?.email ?? 'Unknown user',
          owner_name: ownerById.get(workspace.owner_user_id)?.full_name ?? null,
          ...(currentSection === 'subscriptions'
            ? { points_balance: balanceByWorkspace.get(workspace.id) ?? 0 }
            : {}),
        }));
      } else if (currentSection === 'users') {
        const { data, error: queryError } = await sb
          .from('users_profiles')
          .select('id, email, full_name, platform_role, created_at')
          .order('created_at', { ascending: false })
          .range(offset, offset + PAGE_SIZE - 1);
        if (queryError) throw queryError;
        nextRows = data ?? [];
      } else if (currentSection === 'uploads') {
        const { data, error: queryError } = await sb
          .from('marketplace_uploads')
          .select('id, workspace_id, channel, file_name, processing_status, file_size_bytes, uploaded_at, storage_bucket, storage_path')
          .order('uploaded_at', { ascending: false })
          .range(offset, offset + PAGE_SIZE - 1);
        if (queryError) throw queryError;
        const uploads = data ?? [];
        const workspaceIds = [...new Set(uploads.map((row) => row.workspace_id))];
        const { data: workspaces, error: workspaceError } = workspaceIds.length
          ? await sb.from('workspaces').select('id, name').in('id', workspaceIds)
          : { data: [], error: null };
        if (workspaceError) throw workspaceError;
        const workspaceById = new Map((workspaces ?? []).map((workspace) => [workspace.id, workspace.name]));
        nextRows = uploads.map((upload) => ({
          ...upload,
          workspace_name: workspaceById.get(upload.workspace_id) ?? 'Deleted workspace',
        }));
      } else if (currentSection === 'connections') {
        const { data, error: queryError } = await sb
          .from('marketplace_connections')
          .select('id, workspace_id, channel, account_label, status, last_synced_at')
          .order('created_at', { ascending: false })
          .range(offset, offset + PAGE_SIZE - 1);
        if (queryError) throw queryError;
        const connections = data ?? [];
        const workspaceIds = [...new Set(connections.map((row) => row.workspace_id))];
        const { data: workspaces, error: workspaceError } = workspaceIds.length
          ? await sb.from('workspaces').select('id, name').in('id', workspaceIds)
          : { data: [], error: null };
        if (workspaceError) throw workspaceError;
        const workspaceById = new Map((workspaces ?? []).map((workspace) => [workspace.id, workspace.name]));
        nextRows = connections.map((connection) => ({
          ...connection,
          workspace_name: workspaceById.get(connection.workspace_id) ?? 'Deleted workspace',
        }));
      } else {
        const [platformResult, workspaceResult] = await Promise.all([
          sb.from('platform_audit_logs')
            .select('id, action_type, target_type, target_label, actor_email, created_at')
            .order('created_at', { ascending: false })
            .range(offset, offset + PAGE_SIZE - 1),
          sb.from('workspace_audit_logs')
            .select('id, action_type, actor_email, target_email, details, created_at')
            .order('created_at', { ascending: false })
            .range(offset, offset + PAGE_SIZE - 1),
        ]);
        if (platformResult.error) throw platformResult.error;
        if (workspaceResult.error) throw workspaceResult.error;
        nextRows = [
          ...(platformResult.data ?? []),
          ...(workspaceResult.data ?? []).map((row) => ({
            ...row,
            target_type: 'workspace',
            target_label: row.target_email ?? row.details,
          })),
        ].sort((a, b) => b.created_at.localeCompare(a.created_at));
      }

      setRows((current) => append ? [...current, ...nextRows] : nextRows);
      setNextOffset(offset + PAGE_SIZE);
      setHasMore(nextRows.length >= PAGE_SIZE);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : `Failed to load ${SECTION_TITLES[currentSection]}.`);
    } finally {
      setLoading(false);
    }
  }, [currentSection]);

  const loadHealth = useCallback(async () => {
    setLoading(true);
    setError(null);
    setHealthCounts({});
    try {
      const sb = getSupabaseClient();
      const results = await Promise.all([
        sb.from('workspaces').select('id', { count: 'exact', head: true }),
        sb.from('users_profiles').select('id', { count: 'exact', head: true }),
        sb.from('marketplace_uploads').select('id', { count: 'exact', head: true }),
        sb.from('marketplace_connections').select('id', { count: 'exact', head: true }),
      ]);
      const failed = results.find((result) => result.error);
      if (failed?.error) throw failed.error;
      setHealthCounts({
        workspaces: results[0].count ?? 0,
        users: results[1].count ?? 0,
        uploads: results[2].count ?? 0,
        connections: results[3].count ?? 0,
      });
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Failed to load system health.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setRows([]);
    setNextOffset(0);
    setHasMore(true);
    setNotice(null);
    if (currentSection === 'health') {
      void loadHealth();
    } else {
      void loadPage(0, false);
    }
  }, [currentSection, loadHealth, loadPage]);

  const refresh = () => {
    setNotice(null);
    if (currentSection === 'health') void loadHealth();
    else void loadPage(0, false);
  };

  const allocatePoints = async (workspace: WorkspaceRow) => {
    const points = Number(pointAmounts[workspace.id]);
    if (!Number.isInteger(points) || points < 1 || points > 1_000_000) {
      setError('Enter a whole number of points between 1 and 1,000,000.');
      return;
    }

    setActionId(workspace.id);
    setError(null);
    setNotice(null);
    try {
      const { data, error: rpcError } = await getSupabaseClient().rpc(
        'platform_allocate_workspace_points',
        {
          p_workspace_id: workspace.id,
          p_points: points,
          p_reason: pointReasons[workspace.id]?.trim() || null,
        },
      );
      if (rpcError) throw rpcError;
      setPointAmounts((current) => ({ ...current, [workspace.id]: '' }));
      setPointReasons((current) => ({ ...current, [workspace.id]: '' }));
      setNotice(`${points} points allocated to ${workspace.name}. New balance: ${data}.`);
      await loadPage(0, false);
    } catch (allocationError) {
      setError(allocationError instanceof Error ? allocationError.message : 'Failed to allocate points.');
    } finally {
      setActionId(null);
    }
  };

  const runAction = async (id: string, rpc: string, args: Record<string, unknown>, success: string) => {
    setActionId(id);
    setError(null);
    setNotice(null);
    try {
      const { error: rpcError } = await getSupabaseClient().rpc(rpc, args);
      if (rpcError) throw rpcError;
      setNotice(success);
      await loadPage(0, false);
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : 'The platform action failed.');
    } finally {
      setActionId(null);
    }
  };

  const changeWorkspaceOwner = async (workspace: WorkspaceRow) => {
    const email = ownerEmails[workspace.id]?.trim();
    if (!email) return;
    setActionId(workspace.id);
    setError(null);
    setNotice(null);
    try {
      const sb = getSupabaseClient();
      const { data: profile, error: profileError } = await sb
        .from('users_profiles')
        .select('id')
        .eq('email', email)
        .maybeSingle();
      if (profileError) throw profileError;
      if (!profile) throw new Error('No registered user was found with that email address.');
      const { error: rpcError } = await sb.rpc('platform_transfer_workspace_owner', {
        p_workspace_id: workspace.id,
        p_new_owner_id: profile.id,
      });
      if (rpcError) throw rpcError;
      setNotice(`Workspace owner changed for ${workspace.name}.`);
      setOwnerEmails((current) => ({ ...current, [workspace.id]: '' }));
      await loadPage(0, false);
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : 'Failed to change workspace owner.');
    } finally {
      setActionId(null);
    }
  };

  const viewUpload = async (upload: UploadRow) => {
    const popup = window.open('about:blank', '_blank');
    if (!popup) {
      setError('Allow pop-ups to open uploaded files.');
      return;
    }
    setActionId(upload.id);
    setError(null);
    try {
      const { data, error: signedUrlError } = await getSupabaseClient()
        .storage
        .from(upload.storage_bucket)
        .createSignedUrl(upload.storage_path, 60);
      if (signedUrlError) throw signedUrlError;
      popup.location.href = data.signedUrl;
    } catch (actionError) {
      popup.close();
      setError(actionError instanceof Error ? actionError.message : 'Failed to open uploaded file.');
    } finally {
      setActionId(null);
    }
  };

  return (
    <section className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-blue-700" />
            <h1 className="text-xl font-bold text-slate-900">{SECTION_TITLES[currentSection]}</h1>
          </div>
          <p className="mt-1 text-sm text-slate-500">Platform owner controls and cross-workspace visibility.</p>
        </div>
        <button
          type="button"
          onClick={refresh}
          disabled={loading}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {error && (
        <div role="alert" className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {notice && <div role="status" className="rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-800">{notice}</div>}

      {section === 'connections' && (
        <div className="flex gap-2">
          {(['connections', 'uploads'] as const).map((view) => (
            <button
              key={view}
              type="button"
              onClick={() => setConnectionsView(view)}
              className={`rounded-lg px-3 py-2 text-sm font-medium capitalize ${
                currentSection === view
                  ? 'bg-slate-900 text-white'
                  : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              {view === 'uploads' ? 'Uploads' : 'Connections'}
            </button>
          ))}
        </div>
      )}

      {currentSection === 'subscriptions' && (
        <>
          <div className="rounded-xl border border-blue-100 bg-blue-50 p-4 text-sm text-blue-900">
            Confirm the customer&apos;s payment, then allocate points to their workspace here. At zero points,
            workspace members retain read-only dashboard access.
          </div>
          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
            <table className="w-full min-w-[900px] text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                <tr><th className="px-4 py-3">Workspace</th><th className="px-4 py-3">Owner</th><th className="px-4 py-3">Points remaining</th><th className="px-4 py-3">Allocate points</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(rows as WorkspaceRow[]).map((workspace) => (
                  <tr key={workspace.id}>
                    <td className="px-4 py-3"><div className="font-semibold text-slate-900">{workspace.name}</div><div className="text-xs text-slate-500">{workspace.slug}</div></td>
                    <td className="px-4 py-3"><div>{workspace.owner_name || workspace.owner_email}</div><div className="text-xs text-slate-500">{workspace.owner_email}</div></td>
                    <td className="px-4 py-3 font-semibold text-slate-900">{workspace.points_balance ?? 0}</td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-2">
                        <input
                          aria-label={`Points to allocate to ${workspace.name}`}
                          type="number"
                          min="1"
                          max="1000000"
                          step="1"
                          value={pointAmounts[workspace.id] ?? ''}
                          onChange={(event) => setPointAmounts((current) => ({ ...current, [workspace.id]: event.target.value }))}
                          placeholder="Points"
                          className="w-24 rounded border border-slate-300 px-2 py-1.5 text-xs"
                        />
                        <input
                          aria-label={`Payment note for ${workspace.name}`}
                          value={pointReasons[workspace.id] ?? ''}
                          onChange={(event) => setPointReasons((current) => ({ ...current, [workspace.id]: event.target.value }))}
                          placeholder="Payment/reference note"
                          className="min-w-[180px] rounded border border-slate-300 px-2 py-1.5 text-xs"
                          maxLength={500}
                        />
                        <button
                          type="button"
                          disabled={actionId === workspace.id || !pointAmounts[workspace.id]}
                          onClick={() => void allocatePoints(workspace)}
                          className="rounded bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
                        >
                          {actionId === workspace.id ? 'Allocating…' : 'Allocate'}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
                {!loading && !error && rows.length === 0 && <tr><td colSpan={4} className="px-4 py-8 text-center text-slate-500">No workspaces found.</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}

      {currentSection === 'health' && (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {Object.entries(healthCounts).map(([label, count]) => (
            <div key={label} className="rounded-xl border border-slate-200 bg-white p-5">
              <div className="text-sm capitalize text-slate-500">{label}</div>
              <div className="mt-2 text-2xl font-bold text-slate-900">{count ?? '—'}</div>
              <div className="mt-1 text-xs text-green-700">Database query successful</div>
            </div>
          ))}
          {!loading && Object.keys(healthCounts).length === 0 && !error && (
            <div className="rounded-xl border border-slate-200 bg-white p-5 text-sm text-slate-600">No health data available.</div>
          )}
          {loading && <Loader2 className="h-5 w-5 animate-spin text-slate-500" />}
        </div>
      )}

      {currentSection === 'workspaces' && (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full min-w-[850px] text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
              <tr><th className="px-4 py-3">Workspace</th><th className="px-4 py-3">Owner</th><th className="px-4 py-3">Status</th><th className="px-4 py-3">Created</th><th className="px-4 py-3">Actions</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {(rows as WorkspaceRow[]).map((workspace) => (
                <tr key={workspace.id}>
                  <td className="px-4 py-3"><div className="font-semibold text-slate-900">{workspace.name}</div><div className="text-xs text-slate-500">{workspace.slug}</div></td>
                  <td className="px-4 py-3"><div>{workspace.owner_name || workspace.owner_email}</div><div className="text-xs text-slate-500">{workspace.owner_email}</div><div className="mt-2 flex gap-1"><input aria-label={`New owner email for ${workspace.name}`} value={ownerEmails[workspace.id] ?? ''} onChange={(event) => setOwnerEmails((current) => ({ ...current, [workspace.id]: event.target.value }))} placeholder="New owner email" type="email" className="min-w-0 rounded border border-slate-300 px-2 py-1 text-xs" /><button type="button" disabled={!ownerEmails[workspace.id]?.trim() || actionId === workspace.id} onClick={() => void changeWorkspaceOwner(workspace)} className="rounded bg-slate-100 px-2 py-1 text-xs font-medium hover:bg-slate-200 disabled:opacity-50">Change owner</button></div></td>
                  <td className="px-4 py-3"><span className={`rounded-full px-2 py-1 text-xs font-semibold ${workspace.status === 'active' ? 'bg-green-50 text-green-700' : 'bg-red-50 text-red-700'}`}>{workspace.status}</span></td>
                  <td className="px-4 py-3 text-slate-600">{formatDate(workspace.created_at)}</td>
                  <td className="px-4 py-3"><div className="flex flex-wrap gap-2"><button type="button" disabled={actionId === workspace.id} onClick={() => void runAction(workspace.id, 'platform_set_workspace_status', { p_workspace_id: workspace.id, p_status: workspace.status === 'active' ? 'suspended' : 'active' }, `Workspace ${workspace.status === 'active' ? 'suspended' : 'activated'}.`)} className="rounded-md border border-slate-300 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">{workspace.status === 'active' ? 'Suspend' : 'Activate'}</button><button type="button" disabled={actionId === workspace.id} onClick={() => { if (window.confirm(`Permanently delete "${workspace.name}" and its workspace data?`)) void runAction(workspace.id, 'platform_delete_workspace', { p_workspace_id: workspace.id }, `Workspace "${workspace.name}" deleted.`); }} className="rounded-md border border-red-200 px-2.5 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50">Delete</button></div></td>
                </tr>
              ))}
              {!loading && !error && rows.length === 0 && <tr><td colSpan={5} className="px-4 py-8 text-center text-slate-500">No workspaces found.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {currentSection === 'users' && (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full min-w-[700px] text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500"><tr><th className="px-4 py-3">User</th><th className="px-4 py-3">Platform role</th><th className="px-4 py-3">Joined</th><th className="px-4 py-3">Grant role</th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {(rows as UserRow[]).map((user) => (
                <tr key={user.id}>
                  <td className="px-4 py-3"><div className="font-semibold text-slate-900">{user.full_name || user.email}</div><div className="text-xs text-slate-500">{user.email}</div></td>
                  <td className="px-4 py-3 text-slate-700">{user.platform_role?.replace('_', ' ') ?? 'Workspace user'}</td>
                  <td className="px-4 py-3 text-slate-600">{formatDate(user.created_at)}</td>
                  <td className="px-4 py-3"><div className="flex gap-2"><button type="button" disabled={actionId === user.id} onClick={() => void runAction(user.id, 'platform_set_user_role', { p_user_id: user.id, p_platform_role: 'platform_admin' }, `Platform Admin role granted to ${user.email}.`)} className="rounded-md border border-slate-300 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">Make Platform Admin</button><button type="button" disabled={actionId === user.id} onClick={() => void runAction(user.id, 'platform_set_user_role', { p_user_id: user.id, p_platform_role: 'platform_owner' }, `Platform Owner role granted to ${user.email}.`)} className="rounded-md border border-blue-200 px-2.5 py-1.5 text-xs font-semibold text-blue-800 hover:bg-blue-50 disabled:opacity-50">Make Platform Owner</button></div></td>
                </tr>
              ))}
              {!loading && !error && rows.length === 0 && <tr><td colSpan={4} className="px-4 py-8 text-center text-slate-500">No users found.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {currentSection === 'uploads' && (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full min-w-[700px] text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500"><tr><th className="px-4 py-3">File</th><th className="px-4 py-3">Workspace</th><th className="px-4 py-3">Marketplace</th><th className="px-4 py-3">Status</th><th className="px-4 py-3">Size / uploaded</th><th className="px-4 py-3">File</th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {(rows as UploadRow[]).map((upload) => <tr key={upload.id}><td className="px-4 py-3 font-medium text-slate-900">{upload.file_name}</td><td className="px-4 py-3">{upload.workspace_name}</td><td className="px-4 py-3">{upload.channel}</td><td className="px-4 py-3">{upload.processing_status}</td><td className="px-4 py-3 text-slate-600">{formatBytes(Number(upload.file_size_bytes))} · {formatDate(upload.uploaded_at)}</td><td className="px-4 py-3"><button type="button" disabled={actionId === upload.id} onClick={() => void viewUpload(upload)} className="rounded border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">{actionId === upload.id ? 'Opening…' : 'View file'}</button></td></tr>)}
              {!loading && !error && rows.length === 0 && <tr><td colSpan={6} className="px-4 py-8 text-center text-slate-500">No uploads found.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {currentSection === 'connections' && (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full min-w-[650px] text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500"><tr><th className="px-4 py-3">Marketplace</th><th className="px-4 py-3">Account</th><th className="px-4 py-3">Workspace</th><th className="px-4 py-3">Status / last sync</th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {(rows as ConnectionRow[]).map((connection) => <tr key={connection.id}><td className="px-4 py-3 font-medium text-slate-900">{connection.channel}</td><td className="px-4 py-3">{connection.account_label}</td><td className="px-4 py-3">{connection.workspace_name}</td><td className="px-4 py-3">{connection.status} · {formatDate(connection.last_synced_at)}</td></tr>)}
              {!loading && !error && rows.length === 0 && <tr><td colSpan={4} className="px-4 py-8 text-center text-slate-500">No marketplace connections found.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {currentSection === 'audit' && (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full min-w-[700px] text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500"><tr><th className="px-4 py-3">Time</th><th className="px-4 py-3">Action</th><th className="px-4 py-3">Target</th><th className="px-4 py-3">Actor</th><th className="px-4 py-3">Details</th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {(rows as AuditRow[]).map((log) => <tr key={`${log.target_type}-${log.id}`}><td className="px-4 py-3 text-slate-600">{formatDate(log.created_at)}</td><td className="px-4 py-3 font-medium text-slate-900">{log.action_type}</td><td className="px-4 py-3">{log.target_label}</td><td className="px-4 py-3">{log.actor_email}</td><td className="px-4 py-3 text-slate-600">{log.details ?? '—'}</td></tr>)}
              {!loading && !error && rows.length === 0 && <tr><td colSpan={5} className="px-4 py-8 text-center text-slate-500">No audit events found.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {loading && <div className="flex justify-center py-3"><Loader2 className="h-5 w-5 animate-spin text-slate-500" /></div>}
      {!loading && hasMore && currentSection !== 'health' && rows.length > 0 && (
        <div className="text-center">
          <button type="button" onClick={() => void loadPage(nextOffset, true)} className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">Load more</button>
        </div>
      )}
    </section>
  );
}
