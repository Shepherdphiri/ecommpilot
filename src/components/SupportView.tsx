import React, { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, LifeBuoy, Loader2, MessageCircle, RefreshCw, Send, X } from 'lucide-react';
import { useAuth } from '../lib/authContext.tsx';
import { getSupabaseClient } from '../lib/supabase.ts';

interface SupportConversation {
  id: string;
  workspace_id: string;
  created_by: string;
  subject: string;
  status: 'open' | 'closed';
  created_at: string;
  updated_at: string;
}

interface SupportMessage {
  id: string;
  conversation_id: string;
  sender_user_id: string;
  body: string;
  created_at: string;
}

interface SupportProfile {
  id: string;
  email: string;
  full_name: string | null;
}

interface SupportViewProps {
  floating?: boolean;
  onClose?: () => void;
}

export const SupportView: React.FC<SupportViewProps> = ({ floating = false, onClose }) => {
  const { supabaseEnabled, user, profile, activeWorkspaceId } = useAuth();
  const isPlatformOwner = profile?.platformRole === 'platform_owner';
  const [conversations, setConversations] = useState<SupportConversation[]>([]);
  const [messages, setMessages] = useState<SupportMessage[]>([]);
  const [profilesById, setProfilesById] = useState<Record<string, SupportProfile>>({});
  const [workspaceNames, setWorkspaceNames] = useState<Record<string, string>>({});
  const [selectedConversationId, setSelectedConversationId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const developerContactFooter = (
    <footer className="border-t border-slate-200 bg-slate-50 px-5 py-3 text-xs text-slate-600">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-semibold text-slate-800">Developer contact</span>
        <span>Shepherd Zisper Phiri</span>
        <a className="hover:text-blue-700" href="tel:+27687982000">
          +27687982000
        </a>
        <a className="hover:text-blue-700" href="mailto:shepherdphiri88@gmail.com">
          shepherdphiri88@gmail.com
        </a>
      </div>
    </footer>
  );

  const loadConversations = useCallback(async () => {
    if (!user || !supabaseEnabled) return;
    const sb = getSupabaseClient();
    let query = sb
      .from('support_conversations')
      .select('id,workspace_id,created_by,subject,status,created_at,updated_at')
      .order('updated_at', { ascending: false })
      .limit(100);

    if (!isPlatformOwner) {
      if (!activeWorkspaceId) {
        setConversations([]);
        setSelectedConversationId(null);
        setLoading(false);
        return;
      }
      query = query.eq('workspace_id', activeWorkspaceId).eq('created_by', user.id);
    }

    const { data, error: conversationsError } = await query;
    if (conversationsError) throw conversationsError;
    const rows = (data ?? []) as SupportConversation[];
    setConversations(rows);

    const profileIds = [...new Set(rows.map((conversation) => conversation.created_by))];
    if (profileIds.length > 0) {
      const { data: profiles, error: profilesError } = await sb
        .from('users_profiles')
        .select('id,email,full_name')
        .in('id', profileIds);
      if (profilesError) throw profilesError;
      setProfilesById(
        Object.fromEntries(
          ((profiles ?? []) as SupportProfile[]).map((supportProfile) => [
            supportProfile.id,
            supportProfile,
          ]),
        ),
      );
    } else {
      setProfilesById({});
    }

    if (isPlatformOwner && rows.length > 0) {
      const workspaceIds = [...new Set(rows.map((conversation) => conversation.workspace_id))];
      const { data: workspaces, error: workspacesError } = await sb
        .from('workspaces')
        .select('id,name')
        .in('id', workspaceIds);
      if (workspacesError) throw workspacesError;
      setWorkspaceNames(
        Object.fromEntries(
          ((workspaces ?? []) as Array<{ id: string; name: string }>).map((workspace) => [
            workspace.id,
            workspace.name,
          ]),
        ),
      );
    }

    setSelectedConversationId((current) =>
      current && rows.some((conversation) => conversation.id === current)
        ? current
        : rows[0]?.id ?? null,
    );
    setError(null);
    setLoading(false);
  }, [activeWorkspaceId, isPlatformOwner, supabaseEnabled, user]);

  const loadMessages = useCallback(async (conversationId: string) => {
    const { data, error: messagesError } = await getSupabaseClient()
      .from('support_messages')
      .select('id,conversation_id,sender_user_id,body,created_at')
      .eq('conversation_id', conversationId)
      .order('created_at', { ascending: false })
      .limit(500);
    if (messagesError) throw messagesError;
    setMessages(((data ?? []) as SupportMessage[]).reverse());
    setError(null);
  }, []);

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        await loadConversations();
      } catch (loadError) {
        if (active) {
          setError(loadError instanceof Error ? loadError.message : 'Unable to load support conversations.');
          setLoading(false);
        }
      }
    };
    void refresh();
    const intervalId = window.setInterval(() => void refresh(), 15000);
    return () => {
      active = false;
      window.clearInterval(intervalId);
    };
  }, [loadConversations]);

  useEffect(() => {
    if (!selectedConversationId) {
      setMessages([]);
      return;
    }
    let active = true;
    const refresh = async () => {
      try {
        await loadMessages(selectedConversationId);
      } catch (loadError) {
        if (active) {
          setError(loadError instanceof Error ? loadError.message : 'Unable to load support messages.');
        }
      }
    };
    void refresh();
    const intervalId = window.setInterval(() => void refresh(), 5000);
    return () => {
      active = false;
      window.clearInterval(intervalId);
    };
  }, [loadMessages, selectedConversationId]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const selectedConversation = useMemo(
    () => conversations.find((conversation) => conversation.id === selectedConversationId) ?? null,
    [conversations, selectedConversationId],
  );
  const openConversation = conversations.find((conversation) => conversation.status === 'open');

  const startConversation = async () => {
    if (!user || !activeWorkspaceId) return;
    setError(null);
    setSending(true);
    try {
      const { data, error: createError } = await getSupabaseClient()
        .from('support_conversations')
        .insert({
          workspace_id: activeWorkspaceId,
          created_by: user.id,
          subject: 'Support request',
        })
        .select('id')
        .single();

      if (createError?.code === '23505') {
        const { data: existing, error: existingError } = await getSupabaseClient()
          .from('support_conversations')
          .select('id')
          .eq('workspace_id', activeWorkspaceId)
          .eq('created_by', user.id)
          .eq('status', 'open')
          .maybeSingle();
        if (existingError) throw existingError;
        if (!existing) throw createError;
        setSelectedConversationId(existing.id);
      } else if (createError) {
        throw createError;
      } else if (data) {
        setSelectedConversationId(data.id);
      }

      await loadConversations();
    } catch (createError) {
      setError(createError instanceof Error ? createError.message : 'Unable to start a support conversation.');
    } finally {
      setSending(false);
    }
  };

  const sendMessage = async (event: FormEvent) => {
    event.preventDefault();
    const body = draft.trim();
    if (!user || !selectedConversation || !body || body.length > 4000) return;
    setSending(true);
    setError(null);
    try {
      const { error: sendError } = await getSupabaseClient().from('support_messages').insert({
        conversation_id: selectedConversation.id,
        sender_user_id: user.id,
        body,
      });
      if (sendError) throw sendError;
      setDraft('');
      await loadMessages(selectedConversation.id);
      await loadConversations();
    } catch (sendError) {
      setError(sendError instanceof Error ? sendError.message : 'Unable to send your message.');
    } finally {
      setSending(false);
    }
  };

  const setConversationStatus = async (status: 'open' | 'closed') => {
    if (!selectedConversation) return;
    setError(null);
    try {
      const { error: updateError } = await getSupabaseClient()
        .from('support_conversations')
        .update({ status })
        .eq('id', selectedConversation.id);
      if (updateError) throw updateError;
      await loadConversations();
    } catch (updateError) {
      setError(updateError instanceof Error ? updateError.message : 'Unable to update the conversation.');
    }
  };

  if (!supabaseEnabled || !user) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
        <LifeBuoy className="mx-auto h-8 w-8 text-blue-600" />
        <h2 className="mt-3 text-lg font-semibold text-slate-900">Help & Support</h2>
        <p className="mt-2 text-sm text-slate-600">Sign in to contact EcomPilot Support.</p>
        <div className="mt-6 text-left">{developerContactFooter}</div>
      </div>
    );
  }

  return (
    <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-50 text-blue-700">
            <LifeBuoy className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-lg font-semibold text-slate-900">Help & Support</h2>
            <p className="text-xs text-slate-500">
              {isPlatformOwner
                ? 'Reply to workspace support conversations.'
                : 'Send a private message to the EcomPilot platform owner.'}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadConversations().catch((loadError) => setError(loadError.message))}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
          {floating && onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Help & Support"
              className="rounded-lg border border-slate-200 p-2 text-slate-500 hover:bg-slate-50 hover:text-slate-800"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </header>

      {error && (
        <div role="alert" className="mx-5 mt-4 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-800">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <div className="grid min-h-[520px] md:grid-cols-[280px_minmax(0,1fr)]">
        <aside className="border-b border-slate-200 bg-slate-50 p-4 md:border-b-0 md:border-r">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              {isPlatformOwner ? 'Inbox' : 'Your conversations'}
            </h3>
            {!isPlatformOwner && !openConversation && activeWorkspaceId && (
              <button
                type="button"
                disabled={sending}
                onClick={() => void startConversation()}
                className="rounded-md bg-blue-700 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
              >
                New chat
              </button>
            )}
          </div>

          {loading ? (
            <div className="flex items-center gap-2 py-4 text-xs text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading conversations…
            </div>
          ) : conversations.length === 0 ? (
            <p className="rounded-lg border border-dashed border-slate-300 px-3 py-4 text-xs leading-5 text-slate-500">
              {isPlatformOwner
                ? 'No workspace messages yet.'
                : activeWorkspaceId
                  ? 'No support conversation yet. Start a chat to contact the platform owner.'
                  : 'Select a workspace before starting a support chat.'}
            </p>
          ) : (
            <div className="space-y-1.5">
              {conversations.map((conversation) => {
                const creator = profilesById[conversation.created_by];
                const active = conversation.id === selectedConversationId;
                return (
                  <button
                    key={conversation.id}
                    type="button"
                    onClick={() => setSelectedConversationId(conversation.id)}
                    className={`w-full rounded-lg border px-3 py-2.5 text-left transition-colors ${
                      active
                        ? 'border-blue-200 bg-blue-50'
                        : 'border-transparent bg-white hover:border-slate-200'
                    }`}
                  >
                    <span className="flex items-center justify-between gap-2">
                      <span className="truncate text-xs font-semibold text-slate-800">
                        {isPlatformOwner ? creator?.full_name || creator?.email || 'Workspace user' : conversation.subject}
                      </span>
                      <span
                        className={`shrink-0 rounded-full px-1.5 py-0.5 text-[9px] font-semibold uppercase ${
                          conversation.status === 'open'
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-slate-200 text-slate-600'
                        }`}
                      >
                        {conversation.status}
                      </span>
                    </span>
                    {isPlatformOwner && (
                      <span className="mt-1 block truncate text-[10px] text-slate-500">
                        {workspaceNames[conversation.workspace_id] ?? 'Workspace'}
                      </span>
                    )}
                    <span className="mt-1 block text-[10px] text-slate-400">
                      {new Date(conversation.updated_at).toLocaleString()}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </aside>

        <div className="flex min-h-[520px] flex-col">
          {selectedConversation ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-5 py-3">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    {isPlatformOwner
                      ? profilesById[selectedConversation.created_by]?.email || 'Workspace support request'
                      : 'EcomPilot Support'}
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    {isPlatformOwner
                      ? workspaceNames[selectedConversation.workspace_id] ?? 'Workspace'
                      : 'Only you and the platform owner can see this conversation.'}
                  </p>
                </div>
                {isPlatformOwner && (
                  <button
                    type="button"
                    onClick={() =>
                      void setConversationStatus(
                        selectedConversation.status === 'open' ? 'closed' : 'open',
                      )
                    }
                    className="rounded-md border border-slate-200 px-2.5 py-1.5 text-[11px] font-medium text-slate-600 hover:bg-slate-50"
                  >
                    {selectedConversation.status === 'open' ? 'Close conversation' : 'Reopen conversation'}
                  </button>
                )}
              </div>

              <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
                {messages.length === 0 && (
                  <p className="py-8 text-center text-xs text-slate-400">
                    {isPlatformOwner
                      ? 'Reply here to help this workspace.'
                      : 'Tell us how we can help. Your message goes directly to the platform owner.'}
                  </p>
                )}
                {messages.map((message) => {
                  const ownMessage = message.sender_user_id === user.id;
                  const messageSender = profilesById[message.sender_user_id];
                  const senderName = ownMessage
                    ? 'You'
                    : isPlatformOwner
                      ? messageSender?.full_name || messageSender?.email || 'Workspace user'
                      : 'EcomPilot Support';
                  return (
                    <div
                      key={message.id}
                      className={`flex ${ownMessage ? 'justify-end' : 'justify-start'}`}
                    >
                      <div
                        className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 ${
                          ownMessage
                            ? 'rounded-br-md bg-blue-700 text-white'
                            : 'rounded-bl-md bg-slate-100 text-slate-800'
                        }`}
                      >
                        <div className={`mb-1 flex items-center gap-2 text-[10px] ${ownMessage ? 'text-blue-100' : 'text-slate-500'}`}>
                          <span className="font-semibold">{senderName}</span>
                          <span>{new Date(message.created_at).toLocaleString()}</span>
                        </div>
                        <p className="whitespace-pre-wrap break-words text-sm leading-5">{message.body}</p>
                      </div>
                    </div>
                  );
                })}
                <div ref={messagesEndRef} />
              </div>

              {selectedConversation.status === 'open' ? (
                <form onSubmit={(event) => void sendMessage(event)} className="border-t border-slate-200 p-4">
                  <div className="flex items-end gap-2">
                    <textarea
                      value={draft}
                      onChange={(event) => setDraft(event.target.value)}
                      maxLength={4000}
                      rows={2}
                      placeholder="Write a message…"
                      aria-label="Support message"
                      className="min-h-12 flex-1 resize-y rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-900 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                    />
                    <button
                      type="submit"
                      disabled={sending || !draft.trim() || draft.trim().length > 4000}
                      className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-blue-700 px-3.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                      Send
                    </button>
                  </div>
                  <p className="mt-1.5 text-right text-[10px] text-slate-400">{draft.length}/4000</p>
                </form>
              ) : (
                <div className="border-t border-slate-200 px-5 py-4 text-xs text-slate-500">
                  This conversation is closed.
                </div>
              )}
            </>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
              <MessageCircle className="h-9 w-9 text-slate-300" />
              <p className="mt-3 text-sm font-medium text-slate-700">
                {isPlatformOwner ? 'Select a conversation to reply' : 'Your support chat is ready'}
              </p>
              {!isPlatformOwner && conversations.length === 0 && activeWorkspaceId && (
                <button
                  type="button"
                  disabled={sending}
                  onClick={() => void startConversation()}
                  className="mt-4 inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
                >
                  <MessageCircle className="h-4 w-4" />
                  Contact Support
                </button>
              )}
            </div>
          )}
        </div>
      </div>
      {developerContactFooter}
    </section>
  );
};
