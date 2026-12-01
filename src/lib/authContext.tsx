import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Session, User } from '@supabase/supabase-js';
import { CurrencyCode, PendingUserInvite } from '../engine/types.ts';
import { getSupabaseClient, isSupabaseConfigured } from './supabase.ts';
import {
  acceptWorkspaceInviteInSupabase,
  declineWorkspaceInviteInSupabase,
  fetchMyPendingInvitesInSupabase,
} from './supabaseOpsService.ts';

export type WorkspaceAppRole =
  | 'Owner'
  | 'Admin'
  | 'Inventory Manager'
  | 'Content Manager'
  | 'Marketplace Manager'
  | 'Executive';

export interface WorkspaceMembership {
  workspaceId: string;
  workspaceName: string;
  defaultCurrency: CurrencyCode;
  pointsBalance: number;
  role: WorkspaceAppRole;
  status: string;
  createdAt?: string;
  ownerUserId?: string;
}

export interface UserProfileSummary {
  id: string;
  email: string;
  fullName: string | null;
  defaultWorkspaceId: string | null;
  platformRole: 'platform_admin' | 'platform_owner' | null;
}

interface AuthContextValue {
  supabaseEnabled: boolean;
  loading: boolean;
  authError: string | null;
  pointsRefreshError: string | null;
  session: Session | null;
  user: User | null;
  profile: UserProfileSummary | null;
  memberships: WorkspaceMembership[];
  pendingInvites: PendingUserInvite[];
  activeWorkspaceId: string | null;
  activeWorkspaceRole: WorkspaceAppRole | null;
  canWriteOperations: boolean;
  setActiveWorkspaceId: (workspaceId: string) => void;
  signInWithPassword: (email: string, password: string) => Promise<void>;
  signUpWithPassword: (params: {
    email: string;
    password: string;
    fullName: string;
    workspaceName?: string;
    currency?: CurrencyCode;
  }) => Promise<{ requiresEmailConfirmation: boolean }>;
  createWorkspace: (name: string, currency?: CurrencyCode) => Promise<string>;
  acceptInvite: (inviteId: string) => Promise<void>;
  declineInvite: (inviteId: string) => Promise<void>;
  signOut: () => Promise<void>;
  refreshMemberships: () => Promise<void>;
  retryAuthLoad: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const WRITE_ROLES: WorkspaceAppRole[] = [
  'Owner',
  'Admin',
  'Inventory Manager',
  'Content Manager',
  'Marketplace Manager',
];

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const supabaseEnabled = isSupabaseConfigured();
  const [loading, setLoading] = useState(supabaseEnabled);
  const [authError, setAuthError] = useState<string | null>(null);
  const [pointsRefreshError, setPointsRefreshError] = useState<string | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<UserProfileSummary | null>(null);
  const [memberships, setMemberships] = useState<WorkspaceMembership[]>([]);
  const [pendingInvites, setPendingInvites] = useState<PendingUserInvite[]>([]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string | null>(null);
  const inFlightLoadRef = useRef<{ userId: string; promise: Promise<void> } | null>(null);

  const loadUserWorkspaceData = useCallback(async (userId: string) => {
    if (inFlightLoadRef.current?.userId === userId) {
      return inFlightLoadRef.current.promise;
    }

    const promise = (async () => {
      const sb = getSupabaseClient();
      setAuthError(null);

      try {
        await sb.rpc('accept_pending_workspace_invites');
      } catch {
        // Safe no-op if migration not yet applied or user email not verified yet
      }

      const [profRes, memRes, pendingInvRes] = await Promise.all([
        sb
          .from('users_profiles')
          .select('id, email, full_name, default_workspace_id, platform_role')
          .eq('id', userId)
          .maybeSingle(),
        sb
          .from('workspace_members')
          .select('workspace_id, role, status, workspaces!inner(id, name, default_currency, created_at, owner_user_id)')
          .eq('user_id', userId)
          .eq('status', 'active'),
        fetchMyPendingInvitesInSupabase().catch(() => [] as PendingUserInvite[]),
      ]);

      if (profRes.error) throw profRes.error;
      if (memRes.error) throw memRes.error;
      const workspaceIds = (memRes.data ?? []).map((row) => row.workspace_id);
      const { data: pointBalances, error: pointsError } = workspaceIds.length
        ? await sb
            .from('workspace_point_balances')
            .select('workspace_id, points_balance')
            .in('workspace_id', workspaceIds)
        : { data: [], error: null };
      if (pointsError) throw pointsError;
      const pointsByWorkspace = new Map(
        (pointBalances ?? []).map((row) => [row.workspace_id, Number(row.points_balance)]),
      );

      setProfile(profRes.data ? {
          id: profRes.data.id,
          email: profRes.data.email,
          fullName: profRes.data.full_name,
          defaultWorkspaceId: profRes.data.default_workspace_id,
          platformRole: profRes.data.platform_role,
      } : null);

      const mapped: WorkspaceMembership[] = (memRes.data ?? []).map((row: Record<string, unknown>) => {
        const ws = Array.isArray(row.workspaces) ? row.workspaces[0] : (row.workspaces as Record<string, unknown>);
        return {
          workspaceId: String(row.workspace_id),
          workspaceName: String(ws?.name ?? 'Workspace'),
          defaultCurrency: (ws?.default_currency as CurrencyCode) ?? 'ZAR',
          pointsBalance: pointsByWorkspace.get(String(row.workspace_id)) ?? 0,
          role: row.role as WorkspaceAppRole,
          status: String(row.status),
          createdAt: ws?.created_at ? String(ws.created_at) : undefined,
          ownerUserId: ws?.owner_user_id ? String(ws.owner_user_id) : undefined,
        };
      });
      setMemberships(mapped);
      setPendingInvites(pendingInvRes);

      setActiveWorkspaceId((prev) => {
        if (prev && mapped.some((m) => m.workspaceId === prev)) return prev;
        const defId = profRes.data?.default_workspace_id;
        if (defId && mapped.some((m) => m.workspaceId === defId)) return defId;
        return mapped[0]?.workspaceId ?? null;
      });
    })().catch((err) => {
      setAuthError(err instanceof Error ? err.message : 'Unable to load workspace access.');
      throw err;
    }).finally(() => {
      if (inFlightLoadRef.current?.userId === userId) {
        inFlightLoadRef.current = null;
      }
    });

    inFlightLoadRef.current = { userId, promise };
    return promise;
  }, []);

  useEffect(() => {
    if (!supabaseEnabled || !activeWorkspaceId) return;

    let active = true;
    const refreshPoints = async () => {
      const { data, error } = await getSupabaseClient()
        .from('workspace_point_balances')
        .select('points_balance')
        .eq('workspace_id', activeWorkspaceId)
        .maybeSingle();
      if (!active) return;
      if (error) {
        setPointsRefreshError(`Unable to refresh workspace points: ${error.message}`);
        return;
      }
      setPointsRefreshError(null);
      const pointsBalance = Number(data?.points_balance ?? 0);
      setMemberships((current) =>
        current.map((membership) =>
          membership.workspaceId === activeWorkspaceId
            ? { ...membership, pointsBalance }
            : membership,
        ),
      );
    };

    void refreshPoints();
    const intervalId = window.setInterval(() => void refreshPoints(), 30_000);
    window.addEventListener('focus', refreshPoints);
    return () => {
      active = false;
      window.clearInterval(intervalId);
      window.removeEventListener('focus', refreshPoints);
    };
  }, [supabaseEnabled, activeWorkspaceId]);

  useEffect(() => {
    if (!supabaseEnabled) {
      setLoading(false);
      return;
    }

    const sb = getSupabaseClient();
    let mounted = true;

    (async () => {
      try {
        const { data, error } = await sb.auth.getSession();
        if (error) throw error;
        if (!mounted) return;
        setSession(data.session ?? null);
        if (data.session?.user) {
          await loadUserWorkspaceData(data.session.user.id);
        }
      } catch (err) {
        if (mounted) {
          setAuthError(err instanceof Error ? err.message : 'Session initialization failed.');
        }
      } finally {
        if (mounted) setLoading(false);
      }
    })();

    const { data: sub } = sb.auth.onAuthStateChange(async (_event, nextSession) => {
      if (!mounted) return;
      setSession(nextSession);
      try {
        if (nextSession?.user) {
          await loadUserWorkspaceData(nextSession.user.id);
        } else {
          setProfile(null);
          setMemberships([]);
          setPendingInvites([]);
          setActiveWorkspaceId(null);
          setAuthError(null);
        }
      } catch {
        // Error captured in authError state
      } finally {
        if (mounted) setLoading(false);
      }
    });

    return () => {
      mounted = false;
      sub.subscription.unsubscribe();
    };
  }, [supabaseEnabled, loadUserWorkspaceData]);

  const signInWithPassword = async (email: string, password: string) => {
    const sb = getSupabaseClient();
    const { error } = await sb.auth.signInWithPassword({ email, password });
    if (error) throw error;
  };

  const createWorkspace = async (name: string, currency: CurrencyCode = 'ZAR'): Promise<string> => {
    const sb = getSupabaseClient();
    const { data, error } = await sb.rpc('create_workspace_for_current_user', {
      p_name: name,
      p_currency: currency,
    });
    if (error) throw error;
    const workspaceId =
      typeof data === 'string'
        ? data
        : String((data as { id?: string } | null)?.id ?? '');
    if (!workspaceId) {
      throw new Error('Workspace provisioning did not return a valid workspace ID.');
    }
    const currentUser = session?.user ?? (await sb.auth.getUser()).data.user;
    if (currentUser) {
      await loadUserWorkspaceData(currentUser.id);
    }
    setActiveWorkspaceId(workspaceId);
    return workspaceId;
  };

  const acceptInvite = async (inviteId: string) => {
    const wsId = await acceptWorkspaceInviteInSupabase(inviteId);
    if (session?.user) {
      await loadUserWorkspaceData(session.user.id);
    }
    if (wsId) {
      setActiveWorkspaceId(wsId);
    }
  };

  const declineInvite = async (inviteId: string) => {
    await declineWorkspaceInviteInSupabase(inviteId);
    if (session?.user) {
      await loadUserWorkspaceData(session.user.id);
    }
  };

  const signUpWithPassword = async (params: {
    email: string;
    password: string;
    fullName: string;
    workspaceName?: string;
    currency?: CurrencyCode;
  }): Promise<{ requiresEmailConfirmation: boolean }> => {
    const sb = getSupabaseClient();
    const { data, error } = await sb.auth.signUp({
      email: params.email,
      password: params.password,
      options: {
        emailRedirectTo: typeof window !== 'undefined' ? window.location.origin : undefined,
        data: { full_name: params.fullName },
      },
    });
    if (error) throw error;

    if (data.session?.user) {
      try {
        await sb.rpc('accept_pending_workspace_invites');
      } catch {
        // Safe no-op if no pending invites
      }

      const { data: existingMems } = await sb
        .from('workspace_members')
        .select('workspace_id')
        .eq('user_id', data.session.user.id)
        .eq('status', 'active');

      if ((existingMems ?? []).length > 0) {
        await loadUserWorkspaceData(data.session.user.id);
        return { requiresEmailConfirmation: false };
      }

      const wsName = params.workspaceName?.trim() || `${params.fullName.trim() || 'Merchant'} Operations`;
      await createWorkspace(wsName, params.currency ?? 'ZAR');
      return { requiresEmailConfirmation: false };
    }
    return { requiresEmailConfirmation: true };
  };

  const signOut = async () => {
    if (!supabaseEnabled) return;
    const sb = getSupabaseClient();
    await sb.auth.signOut();
  };

  const refreshMemberships = async () => {
    if (session?.user) {
      await loadUserWorkspaceData(session.user.id);
    }
  };

  const retryAuthLoad = async () => {
    if (!supabaseEnabled) return;
    setLoading(true);
    setAuthError(null);
    try {
      const sb = getSupabaseClient();
      const { data, error } = await sb.auth.getSession();
      if (error) throw error;
      setSession(data.session ?? null);
      if (data.session?.user) {
        await loadUserWorkspaceData(data.session.user.id);
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Unable to refresh authentication.');
    } finally {
      setLoading(false);
    }
  };

  const activeMembership = memberships.find((m) => m.workspaceId === activeWorkspaceId) ?? null;
  const activeWorkspaceRole = activeMembership?.role ?? null;
  const canWriteOperations =
    !supabaseEnabled ||
    profile?.platformRole === 'platform_owner' ||
    (activeWorkspaceRole !== null &&
      WRITE_ROLES.includes(activeWorkspaceRole) &&
      (activeMembership?.pointsBalance ?? 0) > 0);

  return (
    <AuthContext.Provider
      value={{
        supabaseEnabled,
        loading,
        authError,
        pointsRefreshError,
        session,
        user: session?.user ?? null,
        profile,
        memberships,
        pendingInvites,
        activeWorkspaceId,
        activeWorkspaceRole,
        canWriteOperations,
        setActiveWorkspaceId,
        signInWithPassword,
        signUpWithPassword,
        createWorkspace,
        acceptInvite,
        declineInvite,
        signOut,
        refreshMemberships,
        retryAuthLoad,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
