import React, { useState } from 'react';
import { Loader2, ShieldCheck } from 'lucide-react';
import { useAuth } from '../lib/authContext.tsx';

export const AuthGate: React.FC = () => {
  const {
    user,
    memberships,
    pendingInvites,
    authError,
    signInWithPassword,
    signUpWithPassword,
    createWorkspace,
    acceptInvite,
    declineInvite,
    signOut,
    retryAuthLoad,
  } = useAuth();
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [workspaceName, setWorkspaceName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    setBusy(true);
    try {
      if (mode === 'signin') {
        await signInWithPassword(email, password);
      } else {
        const res = await signUpWithPassword({
          email,
          password,
          fullName,
          workspaceName: workspaceName.trim() || undefined,
        });
        if (res.requiresEmailConfirmation) {
          setInfo('Account created. Check your inbox to confirm your email, then sign in.');
          setMode('signin');
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!workspaceName.trim()) return;
    setError(null);
    setBusy(true);
    try {
      await createWorkspace(workspaceName.trim(), 'ZAR');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create workspace.');
    } finally {
      setBusy(false);
    }
  };

  // Signed in, but needs initial workspace provisioned (or has verified pending invites)
  if (user && memberships.length === 0) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-8 space-y-5">
          <div>
            <div className="text-xs font-semibold uppercase tracking-wide text-blue-700">
              EcomPilot AI Workspace Setup
            </div>
            <h1 className="mt-1 text-2xl font-bold text-slate-900">Create Merchant Workspace</h1>
            <p className="mt-1 text-xs text-slate-600">
              Signed in as {user.email}. Create your merchant operations workspace to begin.
            </p>
          </div>

          {authError && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800 flex items-center justify-between gap-2">
              <span>{authError}</span>
              <button
                type="button"
                onClick={() => void retryAuthLoad()}
                className="font-semibold underline shrink-0"
              >
                Retry
              </button>
            </div>
          )}

          {pendingInvites.length > 0 && (
            <div className="space-y-2 rounded-lg border border-blue-200 bg-blue-50/70 p-3.5">
              <div className="text-xs font-semibold text-blue-900">
                Pending Workspace Invitations ({pendingInvites.length})
              </div>
              {pendingInvites.map((inv) => (
                <div key={inv.id} className="rounded-md border border-blue-200 bg-white p-2.5 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-900 truncate">{inv.workspaceName}</div>
                    <div className="text-[11px] text-slate-500">
                      Role: {inv.role} · From {inv.invitedByEmail || 'Workspace Admin'}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setBusy(true);
                        setError(null);
                        void acceptInvite(inv.id)
                          .catch((err) => setError(err instanceof Error ? err.message : 'Could not accept invitation.'))
                          .finally(() => setBusy(false));
                      }}
                      className="rounded bg-blue-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
                    >
                      Accept
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setBusy(true);
                        setError(null);
                        void declineInvite(inv.id)
                          .catch((err) => setError(err instanceof Error ? err.message : 'Could not decline invitation.'))
                          .finally(() => setBusy(false));
                      }}
                      className="rounded border border-slate-300 px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                    >
                      Decline
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          <form onSubmit={handleCreateWorkspace} className="space-y-4">
            <div>
              <label htmlFor="ws-name" className="block text-xs font-semibold text-slate-700">
                Merchant / Organization Name
              </label>
              <input
                id="ws-name"
                type="text"
                required
                value={workspaceName}
                onChange={(e) => setWorkspaceName(e.target.value)}
                placeholder="e.g. Apex Omnichannel Retail"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm text-slate-900 focus:border-blue-700 focus:outline-none"
              />
            </div>

            {error && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2 text-xs text-red-800">
                {error}
              </div>
            )}

            <div className="flex items-center justify-between gap-3 pt-2">
              <button
                type="button"
                onClick={() => void signOut()}
                className="text-xs font-medium text-slate-600 hover:text-slate-900"
              >
                Sign out
              </button>
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-60"
              >
                {busy && <Loader2 className="h-4 w-4 animate-spin" />}
                Initialize Workspace
              </button>
            </div>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
      <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-8 space-y-6">
        <div className="flex items-center justify-between border-b border-slate-200 pb-4">
          <div>
            <div className="text-lg font-bold text-slate-900">EcomPilot AI</div>
            <div className="text-xs text-slate-500">Operations Execution Platform · Supabase Auth</div>
          </div>
          <ShieldCheck className="h-6 w-6 text-blue-700" />
        </div>

        <div className="grid grid-cols-2 gap-2 rounded-lg bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => {
              setMode('signin');
              setError(null);
            }}
            className={`rounded-md py-1.5 text-xs font-semibold ${
              mode === 'signin' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            Sign In
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('signup');
              setError(null);
            }}
            className={`rounded-md py-1.5 text-xs font-semibold ${
              mode === 'signup' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            Create Account
          </button>
        </div>

        <form onSubmit={handleAuthSubmit} className="space-y-4">
          {mode === 'signup' && (
            <>
              <div>
                <label htmlFor="auth-name" className="block text-xs font-semibold text-slate-700">
                  Full Name
                </label>
                <input
                  id="auth-name"
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Alex Morgan"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm text-slate-900 focus:border-blue-700 focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="auth-ws" className="block text-xs font-semibold text-slate-700">
                  Workspace Name <span className="font-normal text-slate-400">(optional if invited)</span>
                </label>
                <input
                  id="auth-ws"
                  type="text"
                  value={workspaceName}
                  onChange={(e) => setWorkspaceName(e.target.value)}
                  placeholder="Merchant Operations Workspace"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm text-slate-900 focus:border-blue-700 focus:outline-none"
                />
              </div>
            </>
          )}

          <div>
            <label htmlFor="auth-email" className="block text-xs font-semibold text-slate-700">
              Work Email
            </label>
            <input
              id="auth-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="ops@company.com"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm text-slate-900 focus:border-blue-700 focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="auth-pass" className="block text-xs font-semibold text-slate-700">
              Password
            </label>
            <input
              id="auth-pass"
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm text-slate-900 focus:border-blue-700 focus:outline-none"
            />
          </div>

          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2 text-xs text-red-800">
              {error}
            </div>
          )}

          {info && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs text-emerald-800">
              {info}
            </div>
          )}

          <button
            type="submit"
            disabled={busy}
            className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-60"
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            {mode === 'signin' ? 'Sign In to Workspace' : 'Create Workspace Account'}
          </button>
        </form>
      </div>
    </div>
  );
};
