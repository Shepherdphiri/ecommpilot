import { handleCors, jsonResponse } from '../_shared/cors.ts';
import {
  assertValidUuid,
  AuthContext,
  chunkArray,
  fetchAllPaged,
  requireWorkspaceAuth,
  ResponseError,
  WorkspaceRole,
} from '../_shared/supabase.ts';
import { rebuildWorkspaceWarRoom } from '../_shared/uploadProcessor.ts';

const VALID_ROLES: WorkspaceRole[] = [
  'Owner',
  'Admin',
  'Inventory Manager',
  'Content Manager',
  'Marketplace Manager',
  'Executive',
];

const VALID_CURRENCIES = ['ZAR', 'USD', 'EUR', 'GBP'] as const;

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

Deno.serve(async (req) => {
  const cors = handleCors(req);
  if (cors) return cors;

  try {
    const body = await req.json();
    const workspaceId = String(body.workspaceId ?? '');
    const action = String(body.action ?? 'get_saas_state');
    const auditLimit = Math.min(200, Math.max(10, Number(body.auditLimit ?? 50)));
    const auditOffset = Math.max(0, Number(body.auditOffset ?? 0));

    const ctx = await requireWorkspaceAuth(req, workspaceId);
    const isAdminOrOwner = ctx.role === 'Owner' || ctx.role === 'Admin';

    // Update last_active_at heartbeat safely
    const { error: hbErr } = await ctx.adminClient
      .from('workspace_members')
      .update({ last_active_at: new Date().toISOString() })
      .eq('workspace_id', ctx.workspaceId)
      .eq('user_id', ctx.userId);
    if (hbErr) throw hbErr;

    if (action === 'heartbeat') {
      return jsonResponse({ ok: true });
    }

    if (action === 'update_profile_notifications') {
      const fullName =
        typeof body.fullName === 'string' ? body.fullName.trim().slice(0, 120) : undefined;
      const prefs = body.notificationPreferences as Record<string, unknown> | undefined;

      const patch: Record<string, unknown> = {};
      if (fullName !== undefined && fullName.length > 0) {
        patch.full_name = fullName;
      }
      if (prefs && typeof prefs === 'object') {
        patch.notification_preferences = {
          dailyBrief: Boolean(prefs.dailyBrief ?? true),
          criticalAlerts: Boolean(prefs.criticalAlerts ?? true),
          stockoutAlerts: Boolean(prefs.stockoutAlerts ?? true),
          weeklyDigest: Boolean(prefs.weeklyDigest ?? true),
          briefTime: typeof prefs.briefTime === 'string' ? prefs.briefTime.slice(0, 10) : '06:30',
        };
      }

      if (Object.keys(patch).length > 0) {
        const { error: profErr } = await ctx.adminClient
          .from('users_profiles')
          .update(patch)
          .eq('id', ctx.userId);
        if (profErr) throw profErr;
      }

      return await buildSaasStateResponse(ctx, { auditLimit, auditOffset });
    }

    if (action === 'save_onboarding') {
      if (!isAdminOrOwner) {
        throw new ResponseError('Only Owners and Admins can update workspace onboarding.', 403);
      }
      const onboardingState =
        body.onboardingState && typeof body.onboardingState === 'object'
          ? body.onboardingState
          : {};
      const { error: obErr } = await ctx.adminClient
        .from('workspaces')
        .update({ onboarding_state: onboardingState })
        .eq('id', ctx.workspaceId);
      if (obErr) throw obErr;
      return await buildSaasStateResponse(ctx, { auditLimit, auditOffset });
    }

    // Mutating workspace or team actions require Owner or Admin
    if (action !== 'get_saas_state') {
      if (!isAdminOrOwner) {
        throw new ResponseError(
          `Forbidden: role "${ctx.role}" cannot modify team or workspace settings.`,
          403,
        );
      }
    }

    if (action === 'update_workspace') {
      const nextName = typeof body.name === 'string' ? body.name.trim() : undefined;
      const nextCurrency =
        typeof body.currency === 'string' ? body.currency.toUpperCase().trim() : undefined;

      const { data: currentWs, error: curWsErr } = await ctx.adminClient
        .from('workspaces')
        .select('default_currency')
        .eq('id', ctx.workspaceId)
        .single();
      if (curWsErr) throw curWsErr;

      const updateFields: Record<string, unknown> = {};
      if (nextName !== undefined) {
        if (nextName.length < 2) {
          throw new ResponseError('Workspace name must be at least 2 characters.', 400);
        }
        updateFields.name = nextName;
      }
      if (nextCurrency !== undefined) {
        if (!VALID_CURRENCIES.includes(nextCurrency as (typeof VALID_CURRENCIES)[number])) {
          throw new ResponseError('Invalid workspace currency.', 400);
        }
        updateFields.default_currency = nextCurrency;
      }

      if (Object.keys(updateFields).length > 0) {
        const { error: wsErr } = await ctx.adminClient
          .from('workspaces')
          .update(updateFields)
          .eq('id', ctx.workspaceId);
        if (wsErr) throw wsErr;

        if (nextCurrency && nextCurrency !== currentWs?.default_currency) {
          await rebuildWorkspaceWarRoom(ctx.adminClient, ctx.workspaceId, { userId: ctx.userId });
        }

        const { error: logErr } = await ctx.adminClient.from('workspace_audit_logs').insert({
          workspace_id: ctx.workspaceId,
          actor_user_id: ctx.userId,
          actor_email: ctx.email,
          action_type: 'workspace_updated',
          target_email: null,
          details: `Updated workspace settings (${Object.keys(updateFields).join(', ')})`,
        });
        if (logErr) throw logErr;
      }

      return await buildSaasStateResponse(ctx, { auditLimit, auditOffset });
    }

    if (action === 'invite_member') {
      const rawEmail = String(body.email ?? '').trim().toLowerCase();
      const role = String(body.role ?? '') as WorkspaceRole;

      if (!isValidEmail(rawEmail)) {
        throw new ResponseError('Please provide a valid email address.', 400);
      }
      if (!VALID_ROLES.includes(role)) {
        throw new ResponseError('Invalid workspace role selected.', 400);
      }
      if (role === 'Owner' && ctx.role !== 'Owner') {
        throw new ResponseError('Only a Workspace Owner can invite another Owner.', 403);
      }

      // Check if an existing user already belongs to this workspace
      const { data: existingProfile, error: profLookupErr } = await ctx.adminClient
        .from('users_profiles')
        .select('id, email')
        .ilike('email', rawEmail)
        .maybeSingle();
      if (profLookupErr) throw profLookupErr;

      if (existingProfile?.id) {
        const { data: existingMember, error: memLookupErr } = await ctx.adminClient
          .from('workspace_members')
          .select('id, status')
          .eq('workspace_id', ctx.workspaceId)
          .eq('user_id', existingProfile.id)
          .maybeSingle();
        if (memLookupErr) throw memLookupErr;

        if (existingMember) {
          if (existingMember.status === 'active') {
            throw new ResponseError(`${rawEmail} is already an active member of this workspace.`, 409);
          }
          // Security #3: Do NOT directly reactivate suspended/non-active members on invite.
          // Fall through to issue a pending workspace_invites record requiring explicit user acceptance.
        }
      }

      // Cancel any stale pending invite for this email so partial unique index stays clean
      const { error: cancelStaleErr } = await ctx.adminClient
        .from('workspace_invites')
        .update({ status: 'cancelled' })
        .eq('workspace_id', ctx.workspaceId)
        .ilike('email', rawEmail)
        .eq('status', 'pending');
      if (cancelStaleErr) throw cancelStaleErr;

      const { error: invErr } = await ctx.adminClient.from('workspace_invites').insert({
        workspace_id: ctx.workspaceId,
        email: rawEmail,
        role,
        invited_by: ctx.userId,
        invited_by_email: ctx.email,
        status: 'pending',
      });
      if (invErr) throw invErr;

      // Best-effort Supabase Auth invite email when user does not yet have an account
      if (!existingProfile?.id) {
        try {
          await ctx.adminClient.auth.admin.inviteUserByEmail(rawEmail);
        } catch {
          // Pending invite record persists so user joins upon email-verified signup even without SMTP
        }
      }

      const { error: invAuditErr } = await ctx.adminClient.from('workspace_audit_logs').insert({
        workspace_id: ctx.workspaceId,
        actor_user_id: ctx.userId,
        actor_email: ctx.email,
        action_type: 'user_invited',
        target_email: rawEmail,
        details: `Invited ${rawEmail} with role ${role}`,
      });
      if (invAuditErr) throw invAuditErr;

      return await buildSaasStateResponse(ctx, { auditLimit, auditOffset });
    }

    if (action === 'resend_invite') {
      const inviteId = assertValidUuid(body.inviteId, 'inviteId');
      const { data: invite, error: findErr } = await ctx.adminClient
        .from('workspace_invites')
        .select('id, email, role, status')
        .eq('id', inviteId)
        .eq('workspace_id', ctx.workspaceId)
        .single();

      if (findErr || !invite || invite.status !== 'pending') {
        throw new ResponseError('Pending invitation not found.', 404);
      }

      const { error: resUpdErr } = await ctx.adminClient
        .from('workspace_invites')
        .update({
          last_sent_at: new Date().toISOString(),
          expires_at: new Date(Date.now() + 14 * 86400000).toISOString(),
        })
        .eq('id', inviteId)
        .eq('workspace_id', ctx.workspaceId);
      if (resUpdErr) throw resUpdErr;

      try {
        await ctx.adminClient.auth.admin.inviteUserByEmail(invite.email);
      } catch {
        // Ignore SMTP rate limits cleanly
      }

      const { error: resLogErr } = await ctx.adminClient.from('workspace_audit_logs').insert({
        workspace_id: ctx.workspaceId,
        actor_user_id: ctx.userId,
        actor_email: ctx.email,
        action_type: 'invite_resent',
        target_email: invite.email,
        details: `Resent ${invite.role} invitation to ${invite.email}`,
      });
      if (resLogErr) throw resLogErr;

      return await buildSaasStateResponse(ctx, { auditLimit, auditOffset });
    }

    if (action === 'cancel_invite') {
      const inviteId = assertValidUuid(body.inviteId, 'inviteId');
      const { data: invite, error: findErr } = await ctx.adminClient
        .from('workspace_invites')
        .select('id, email, status')
        .eq('id', inviteId)
        .eq('workspace_id', ctx.workspaceId)
        .single();

      if (findErr || !invite) {
        throw new ResponseError('Invitation not found.', 404);
      }

      const { error: canErr } = await ctx.adminClient
        .from('workspace_invites')
        .update({ status: 'cancelled' })
        .eq('id', inviteId)
        .eq('workspace_id', ctx.workspaceId);
      if (canErr) throw canErr;

      const { error: canLogErr } = await ctx.adminClient.from('workspace_audit_logs').insert({
        workspace_id: ctx.workspaceId,
        actor_user_id: ctx.userId,
        actor_email: ctx.email,
        action_type: 'invite_cancelled',
        target_email: invite.email,
        details: `Cancelled pending invitation for ${invite.email}`,
      });
      if (canLogErr) throw canLogErr;

      return await buildSaasStateResponse(ctx, { auditLimit, auditOffset });
    }

    if (action === 'change_member_role') {
      const memberId = assertValidUuid(body.memberId, 'memberId');
      const nextRole = String(body.role ?? '') as WorkspaceRole;

      if (!VALID_ROLES.includes(nextRole)) {
        throw new ResponseError('Invalid role specified.', 400);
      }

      const { data: target, error: targetErr } = await ctx.adminClient
        .from('workspace_members')
        .select('id, user_id, role, status')
        .eq('id', memberId)
        .eq('workspace_id', ctx.workspaceId)
        .single();

      if (targetErr || !target) {
        throw new ResponseError('Team member not found.', 404);
      }

      if ((target.role === 'Owner' || nextRole === 'Owner') && ctx.role !== 'Owner') {
        throw new ResponseError('Only a Workspace Owner can modify Owner assignments.', 403);
      }

      if (target.role === 'Owner' && nextRole !== 'Owner') {
        const { count, error: cntErr } = await ctx.adminClient
          .from('workspace_members')
          .select('id', { count: 'exact', head: true })
          .eq('workspace_id', ctx.workspaceId)
          .eq('role', 'Owner')
          .eq('status', 'active');
        if (cntErr) throw cntErr;
        if ((count ?? 0) <= 1) {
          throw new ResponseError('Workspace must retain at least one active Owner.', 400);
        }
      }

      const { error: roleUpdErr } = await ctx.adminClient
        .from('workspace_members')
        .update({ role: nextRole })
        .eq('id', memberId)
        .eq('workspace_id', ctx.workspaceId);
      if (roleUpdErr) throw roleUpdErr;

      const { data: targetProfile } = await ctx.adminClient
        .from('users_profiles')
        .select('email')
        .eq('id', target.user_id)
        .maybeSingle();

      const targetEmail = targetProfile?.email ?? target.user_id;

      const { error: roleLogErr } = await ctx.adminClient.from('workspace_audit_logs').insert({
        workspace_id: ctx.workspaceId,
        actor_user_id: ctx.userId,
        actor_email: ctx.email,
        action_type: 'role_changed',
        target_email: targetEmail,
        details: `Changed ${targetEmail} role from ${target.role} to ${nextRole}`,
      });
      if (roleLogErr) throw roleLogErr;

      return await buildSaasStateResponse(ctx, { auditLimit, auditOffset });
    }

    if (action === 'suspend_member' || action === 'reactivate_member') {
      const memberId = assertValidUuid(body.memberId, 'memberId');
      const { data: target, error: targetErr } = await ctx.adminClient
        .from('workspace_members')
        .select('id, user_id, role')
        .eq('id', memberId)
        .eq('workspace_id', ctx.workspaceId)
        .single();

      if (targetErr || !target) {
        throw new ResponseError('Team member not found.', 404);
      }
      if (target.user_id === ctx.userId) {
        throw new ResponseError('You cannot suspend your own account.', 400);
      }
      if (target.role === 'Owner') {
        throw new ResponseError('Workspace Owner access cannot be suspended.', 400);
      }

      const nextStatus = action === 'suspend_member' ? 'suspended' : 'active';
      const { error: suspErr } = await ctx.adminClient
        .from('workspace_members')
        .update({ status: nextStatus })
        .eq('id', memberId)
        .eq('workspace_id', ctx.workspaceId);
      if (suspErr) throw suspErr;

      const { data: targetProfile } = await ctx.adminClient
        .from('users_profiles')
        .select('email')
        .eq('id', target.user_id)
        .maybeSingle();

      const targetEmail = targetProfile?.email ?? target.user_id;

      const { error: suspLogErr } = await ctx.adminClient.from('workspace_audit_logs').insert({
        workspace_id: ctx.workspaceId,
        actor_user_id: ctx.userId,
        actor_email: ctx.email,
        action_type: action === 'suspend_member' ? 'access_suspended' : 'access_reactivated',
        target_email: targetEmail,
        details:
          action === 'suspend_member'
            ? `Suspended workspace access for ${targetEmail}`
            : `Reactivated workspace access for ${targetEmail}`,
      });
      if (suspLogErr) throw suspLogErr;

      return await buildSaasStateResponse(ctx, { auditLimit, auditOffset });
    }

    if (action === 'remove_member') {
      const memberId = assertValidUuid(body.memberId, 'memberId');
      const { data: target, error: targetErr } = await ctx.adminClient
        .from('workspace_members')
        .select('id, user_id, role')
        .eq('id', memberId)
        .eq('workspace_id', ctx.workspaceId)
        .single();

      if (targetErr || !target) {
        throw new ResponseError('Team member not found.', 404);
      }
      if (target.user_id === ctx.userId) {
        throw new ResponseError('You cannot remove your own membership from here.', 400);
      }
      if (target.role === 'Owner') {
        throw new ResponseError('The Workspace Owner cannot be removed.', 400);
      }

      const { data: targetProfile } = await ctx.adminClient
        .from('users_profiles')
        .select('email')
        .eq('id', target.user_id)
        .maybeSingle();

      const targetEmail = targetProfile?.email ?? target.user_id;

      const { error: remMemErr } = await ctx.adminClient
        .from('workspace_members')
        .delete()
        .eq('id', memberId)
        .eq('workspace_id', ctx.workspaceId);
      if (remMemErr) throw remMemErr;

      const { error: remLogErr } = await ctx.adminClient.from('workspace_audit_logs').insert({
        workspace_id: ctx.workspaceId,
        actor_user_id: ctx.userId,
        actor_email: ctx.email,
        action_type: 'access_removed',
        target_email: targetEmail,
        details: `Removed ${targetEmail} (${target.role}) from workspace`,
      });
      if (remLogErr) throw remLogErr;

      return await buildSaasStateResponse(ctx, { auditLimit, auditOffset });
    }

    if (action === 'transfer_ownership') {
      if (ctx.role !== 'Owner') {
        throw new ResponseError('Only the active Workspace Owner can transfer workspace ownership.', 403);
      }

      let newOwnerUserId = body.newOwnerUserId ? assertValidUuid(body.newOwnerUserId, 'newOwnerUserId') : '';
      if (!newOwnerUserId && body.memberId) {
        const memberId = assertValidUuid(body.memberId, 'memberId');
        const { data: memberRow, error: memErr } = await ctx.adminClient
          .from('workspace_members')
          .select('user_id')
          .eq('id', memberId)
          .eq('workspace_id', ctx.workspaceId)
          .single();
        if (memErr || !memberRow) {
          throw new ResponseError('Target workspace member not found.', 404);
        }
        newOwnerUserId = String(memberRow.user_id);
      }
      if (!newOwnerUserId) {
        throw new ResponseError('newOwnerUserId is required to transfer workspace ownership.', 400);
      }

      const { error: rpcErr } = await ctx.userClient.rpc('transfer_workspace_ownership', {
        p_workspace_id: ctx.workspaceId,
        p_new_owner_user_id: newOwnerUserId,
      });
      if (rpcErr) {
        throw new ResponseError(rpcErr.message || 'Ownership transfer failed.', 400);
      }

      return await buildSaasStateResponse(
        { ...ctx, role: 'Admin' },
        { auditLimit, auditOffset },
      );
    }

    if (action !== 'get_saas_state') {
      throw new ResponseError(`Unsupported team workspace action "${action}".`, 400);
    }

    return await buildSaasStateResponse(ctx, { auditLimit, auditOffset });
  } catch (err) {
    const status = err instanceof ResponseError ? err.status : 500;
    return jsonResponse({ error: err instanceof Error ? err.message : 'Team operation failed.' }, status);
  }
});

async function buildSaasStateResponse(
  ctx: AuthContext,
  opts: { auditLimit: number; auditOffset: number },
) {
  const [wsRes, membersData, invitesRes, logsRes, profileRes, uploadsRes] = await Promise.all([
    ctx.adminClient
      .from('workspaces')
      .select('id, name, default_currency, owner_user_id, created_at, onboarding_state')
      .eq('id', ctx.workspaceId)
      .single(),
    fetchAllPaged<{
      id: string;
      user_id: string;
      role: string;
      status: string;
      last_active_at: string | null;
      created_at: string;
    }>((from, to) =>
      ctx.adminClient
        .from('workspace_members')
        .select('id, user_id, role, status, last_active_at, created_at')
        .eq('workspace_id', ctx.workspaceId)
        .order('created_at', { ascending: true })
        .range(from, to),
    ),
    ctx.adminClient
      .from('workspace_invites')
      .select('id, email, role, status, invited_by_email, last_sent_at, created_at')
      .eq('workspace_id', ctx.workspaceId)
      .eq('status', 'pending')
      .order('created_at', { ascending: false }),
    ctx.adminClient
      .from('workspace_audit_logs')
      .select('id, actor_email, action_type, target_email, details, created_at', { count: 'exact' })
      .eq('workspace_id', ctx.workspaceId)
      .order('created_at', { ascending: false })
      .range(opts.auditOffset, opts.auditOffset + opts.auditLimit - 1),
    ctx.adminClient
      .from('users_profiles')
      .select('id, email, full_name, notification_preferences')
      .eq('id', ctx.userId)
      .maybeSingle(),
    ctx.adminClient
      .from('marketplace_uploads')
      .select('id', { count: 'exact', head: true })
      .eq('workspace_id', ctx.workspaceId),
  ]);

  if (wsRes.error) throw wsRes.error;
  if (invitesRes.error) throw invitesRes.error;
  if (logsRes.error) throw logsRes.error;
  if (profileRes.error) throw profileRes.error;
  if (uploadsRes.error) throw uploadsRes.error;

  const memberUserIds = Array.from(
    new Set([
      wsRes.data.owner_user_id,
      ...membersData.map((m) => String(m.user_id)),
    ]),
  );

  const profileMap = new Map<string, { email: string; full_name: string | null }>();
  for (const idChunk of chunkArray(memberUserIds, 250)) {
    const { data: profilesData, error: profListErr } = await ctx.adminClient
      .from('users_profiles')
      .select('id, email, full_name')
      .in('id', idChunk);
    if (profListErr) throw profListErr;
    for (const p of profilesData ?? []) {
      profileMap.set(String(p.id), { email: String(p.email), full_name: p.full_name as string | null });
    }
  }

  const ownerProf = profileMap.get(String(wsRes.data.owner_user_id));

  const teamMembers = membersData.map((m) => {
    const prof = profileMap.get(String(m.user_id));
    return {
      id: String(m.id),
      userId: String(m.user_id),
      name: prof?.full_name || prof?.email?.split('@')[0] || 'Team Member',
      email: prof?.email || 'member@workspace',
      role: m.role,
      status: m.status,
      lastActiveAt: m.last_active_at || m.created_at,
      createdAt: m.created_at,
    };
  });

  const pendingInvites = (invitesRes.data ?? []).map((inv) => ({
    id: String(inv.id),
    email: String(inv.email),
    role: inv.role,
    status: inv.status,
    invitedByEmail: inv.invited_by_email || undefined,
    invitedAt: inv.last_sent_at || inv.created_at,
  }));

  const auditLogs = (logsRes.data ?? []).map((log) => ({
    id: String(log.id),
    actorEmail: String(log.actor_email),
    actionType: log.action_type,
    targetEmail: log.target_email || undefined,
    details: String(log.details),
    createdAt: log.created_at,
  }));

  const notificationPreferences = profileRes.data?.notification_preferences ?? {
    dailyBrief: true,
    criticalAlerts: true,
    stockoutAlerts: true,
    weeklyDigest: true,
    briefTime: '06:30',
  };

  return jsonResponse({
    ok: true,
    workspace: {
      id: String(wsRes.data.id),
      name: String(wsRes.data.name),
      currency: wsRes.data.default_currency,
      createdAt: wsRes.data.created_at,
      ownerName: ownerProf?.full_name || ownerProf?.email || 'Owner',
      ownerEmail: ownerProf?.email || '',
      role: ctx.role,
      hasUploads: (uploadsRes.count ?? 0) > 0,
      onboardingState: wsRes.data.onboarding_state ?? {},
    },
    currentUser: {
      id: ctx.userId,
      name: profileRes.data?.full_name || ctx.email.split('@')[0] || 'Merchant Operator',
      email: profileRes.data?.email || ctx.email,
      role: ctx.role,
      notificationPreferences,
    },
    teamMembers,
    pendingInvites,
    auditLogs,
    totalAuditLogs: logsRes.count ?? auditLogs.length,
  });
}
