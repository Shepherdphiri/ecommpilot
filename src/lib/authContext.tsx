import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { Session, User } from '@supabase/supabase-js';
import { CurrencyCode } from '../engine/types.ts';
import { getSupabaseClient, isSupabaseConfigured } from './supabase.ts';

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
}

interface AuthContextValue {
  supabaseEnabled: boolean;
  loading: boolean;
  session: Session | null;
  user: User | null;
  profile: UserProfileSummary | null;
  memberships: WorkspaceMembership[];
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
  signOut: () => Promise<void>;
  refreshMemberships: () => Promise<void>;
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
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<UserProfileSummary | null>(null);
  const [memberships, setMemberships] = useState<WorkspaceMembership[]>([]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string | null>(null);

  const loadUserWorkspaceData = useCallback(async (userId: string) => {
    const sb = getSupabaseClient();
    try {
      await sb.rpc('accept_pending_workspace_invites');
    } catch {
      // Safe no-op if migration not yet applied
    }

    const [profRes, memRes] = await Promise.all([
      sb
        .from('users_profiles')
        .select('id, email, full_name, default_workspace_id')
        .eq('id', userId)
        .maybeSingle(),
      sb
        .from('workspace_members')
        .select('workspace_id, role, status, workspaces!inner(id, name, default_currency, created_at, owner_user_id)')
        .eq('user_id', userId)
        .eq('status', 'active'),
    ]);

    if (profRes.data) {
      setProfile({
        id: profRes.data.id,
        email: profRes.data.email,
        fullName: profRes.data.full_name,
        defaultWorkspaceId: profRes.data.default_workspace_id,
      });
    }

    const mapped: WorkspaceMembership[] = (memRes.data ?? []).map((row: Record<string, unknown>) => {
      const ws = Array.isArray(row.workspaces) ? row.workspaces[0] : (row.workspaces as Record<string, unknown>);
      return {
        workspaceId: String(row.workspace_id),
        workspaceName: String(ws?.name ?? 'Workspace'),
        defaultCurrency: (ws?.default_currency as CurrencyCode) ?? 'ZAR',
        role: row.role as WorkspaceAppRole,
        status: String(row.status),
        createdAt: ws?.created_at ? String(ws.created_at) : undefined,
        ownerUserId: ws?.owner_user_id ? String(ws.owner_user_id) : undefined,
      };
    });
    setMemberships(mapped);

    setActiveWorkspaceId((prev) => {
      if (prev && mapped.some((m) => m.workspaceId === prev)) return prev;
      const defId = profRes.data?.default_workspace_id;
      if (defId && mapped.some((m) => m.workspaceId === defId)) return defId;
      return mapped[0]?.workspaceId ?? null;
    });
  }, []);

  useEffect(() => {
    if (!supabaseEnabled) {
      setLoading(false);
      return;
    }

    const sb = getSupabaseClient();
    let mounted = true;

    sb.auth.getSession().then(async ({ data }) => {
      if (!mounted) return;
      setSession(data.session ?? null);
      if (data.session?.user) {
        try {
          await loadUserWorkspaceData(data.session.user.id);
        } catch {
          // Handled safely in UI state
        }
      }
      if (mounted) setLoading(false);
    });

    const { data: sub } = sb.auth.onAuthStateChange(async (_event, nextSession) => {
      if (!mounted) return;
      setSession(nextSession);
      if (nextSession?.user) {
        await loadUserWorkspaceData(nextSession.user.id);
      } else {
        setProfile(null);
        setMemberships([]);
        setActiveWorkspaceId(null);
      }
      setLoading(false);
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

  const activeMembership = memberships.find((m) => m.workspaceId === activeWorkspaceId) ?? null;
  const activeWorkspaceRole = activeMembership?.role ?? null;
  const canWriteOperations = !supabaseEnabled || (activeWorkspaceRole !== null && WRITE_ROLES.includes(activeWorkspaceRole));

  return (
    <AuthContext.Provider
      value={{
        supabaseEnabled,
        loading,
        session,
        user: session?.user ?? null,
        profile,
        memberships,
        activeWorkspaceId,
        activeWorkspaceRole,
        canWriteOperations,
        setActiveWorkspaceId,
        signInWithPassword,
        signUpWithPassword,
        createWorkspace,
        signOut,
        refreshMemberships,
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
