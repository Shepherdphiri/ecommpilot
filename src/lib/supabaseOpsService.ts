import {
  ChannelId,
  CurrencyCode,
  MarketplaceFeedSlotId,
  NotificationPreferences,
  OperationsDirectorAnswer,
  PendingInviteRecord,
  RejectionReason,
  RoleActionPackId,
  SaaSWorkspaceState,
  TaskOverride,
  TeamMemberRecord,
  TeamRole,
  WarRoomSnapshot,
  WorkspaceAuditRecord,
  WorkspaceSummary,
} from '../engine/types.ts';
import {
  CHANNEL_PROCESSOR_FUNCTIONS,
  CHANNEL_STORAGE_BUCKETS,
  getSupabaseClient,
  SLOT_TO_CHANNEL,
} from './supabase.ts';

async function invokeEdgeFunction<T>(name: string, body: Record<string, unknown>): Promise<T> {
  const sb = getSupabaseClient();
  const { data, error } = await sb.functions.invoke(name, { body });
  if (error) {
    throw new Error(error.message || `Edge Function ${name} failed.`);
  }
  if (data && typeof data === 'object' && 'error' in data && data.error) {
    throw new Error(String(data.error));
  }
  return data as T;
}

export async function fetchSupabaseWarRoomSnapshot(workspaceId: string): Promise<WarRoomSnapshot> {
  const res = await invokeEdgeFunction<{ ok: boolean; snapshot: WarRoomSnapshot }>('generate-war-room', {
    workspaceId,
  });
  return res.snapshot;
}

export async function uploadSlotToSupabase(params: {
  workspaceId: string;
  userId: string;
  slotId: MarketplaceFeedSlotId;
  format: 'csv' | 'json';
  payload: string | Record<string, unknown>[];
  fileName?: string;
}): Promise<WarRoomSnapshot> {
  const sb = getSupabaseClient();
  const channel = SLOT_TO_CHANNEL[params.slotId];
  const storageBucket = CHANNEL_STORAGE_BUCKETS[channel];
  const fnName = CHANNEL_PROCESSOR_FUNCTIONS[channel];

  const textBody = typeof params.payload === 'string' ? params.payload : JSON.stringify(params.payload);
  const effectiveName = (params.fileName || `${params.slotId}.${params.format}`).replace(/[^a-zA-Z0-9._-]/g, '_');
  const storagePath = `${params.workspaceId}/${params.slotId}/${Date.now()}_${effectiveName}`;
  const contentType = params.format === 'json' ? 'application/json' : 'text/csv;charset=utf-8';
  const fileBlob = new Blob([textBody], { type: contentType });

  const { error: uploadErr } = await sb.storage
    .from(storageBucket)
    .upload(storagePath, fileBlob, { contentType, upsert: false });
  if (uploadErr) {
    throw new Error(`Storage upload failed (${storageBucket}): ${uploadErr.message}`);
  }

  const { data: uploadLog, error: logErr } = await sb
    .from('marketplace_uploads')
    .insert({
      workspace_id: params.workspaceId,
      uploaded_by: params.userId,
      channel,
      slot_id: params.slotId,
      file_name: effectiveName,
      storage_bucket: storageBucket,
      storage_path: storagePath,
      file_format: params.format,
      file_size_bytes: fileBlob.size,
      processing_status: 'queued',
    })
    .select('id')
    .single();

  if (logErr || !uploadLog) {
    throw new Error(logErr?.message || 'Failed to record upload in marketplace_uploads table.');
  }

  try {
    const processed = await invokeEdgeFunction<{ ok: boolean; snapshot: WarRoomSnapshot }>(fnName, {
      workspaceId: params.workspaceId,
      slotId: params.slotId,
      uploadId: uploadLog.id,
      storageBucket,
      storagePath,
      fileFormat: params.format,
      fileName: effectiveName,
      fileSizeBytes: fileBlob.size,
    });

    return processed.snapshot;
  } catch (err) {
    await sb
      .from('marketplace_uploads')
      .update({
        processing_status: 'failed',
        error_message: err instanceof Error ? err.message : 'Edge processor invocation failed.',
      })
      .eq('id', uploadLog.id)
      .eq('workspace_id', params.workspaceId);
    throw err;
  }
}

export async function clearSlotInSupabase(
  workspaceId: string,
  params: { slotId?: MarketplaceFeedSlotId; channel?: ChannelId },
): Promise<WarRoomSnapshot> {
  const res = await invokeEdgeFunction<{ ok: boolean; snapshot: WarRoomSnapshot }>('generate-war-room', {
    workspaceId,
    clearSlotId: params.slotId,
    clearChannel: params.channel,
  });
  return res.snapshot;
}

export async function updateTaskInSupabase(params: {
  workspaceId: string;
  userId: string;
  taskCode: string;
  patch: TaskOverride & { resolutionHoursOverride?: number; evidenceFile?: File };
}): Promise<WarRoomSnapshot> {
  const sb = getSupabaseClient();
  const { workspaceId, userId, taskCode, patch } = params;

  const { data: taskRow, error: taskFetchErr } = await sb
    .from('tasks')
    .select('*, issues!inner(title, root_cause), recommendations!inner(recommended_action, estimated_revenue_at_risk_14d, estimated_recoverable_margin_14d, verified_revenue_recovered)')
    .eq('workspace_id', workspaceId)
    .eq('task_code', taskCode)
    .single();

  if (taskFetchErr || !taskRow) {
    throw new Error(taskFetchErr?.message || `Task ${taskCode} not found.`);
  }

  let evidenceBucket: string | undefined = taskRow.evidence_bucket ?? undefined;
  let evidencePath: string | undefined = taskRow.evidence_path ?? undefined;
  let evidenceFileName: string | undefined = patch.evidenceFileName ?? taskRow.evidence_file_name ?? undefined;

  if (patch.evidenceFile) {
    const safeName = patch.evidenceFile.name.replace(/[^a-zA-Z0-9._-]/g, '_');
    evidenceBucket = 'evidence-files';
    evidencePath = `${workspaceId}/tasks/${taskCode}/${Date.now()}_${safeName}`;
    evidenceFileName = patch.evidenceFile.name;

    const { error: evErr } = await sb.storage
      .from('evidence-files')
      .upload(evidencePath, patch.evidenceFile, { upsert: false });
    if (evErr) throw new Error(`Evidence upload failed: ${evErr.message}`);
  }

  const nowIso = new Date().toISOString();
  const nextStatus = patch.status ?? taskRow.status;

  const taskUpdate: Record<string, unknown> = {
    status: nextStatus,
  };
  if (patch.assignedTo !== undefined) taskUpdate.assigned_role = patch.assignedTo;
  if (patch.dueDate !== undefined) taskUpdate.due_date = patch.dueDate;
  if (patch.notes !== undefined) taskUpdate.notes = patch.notes;
  if (patch.completedStepNumbers !== undefined) taskUpdate.completed_step_numbers = patch.completedStepNumbers;
  if (evidenceBucket) taskUpdate.evidence_bucket = evidenceBucket;
  if (evidencePath) taskUpdate.evidence_path = evidencePath;
  if (evidenceFileName) taskUpdate.evidence_file_name = evidenceFileName;

  if (nextStatus === 'Resolved' && taskRow.status !== 'Resolved') {
    const recMeta = Array.isArray(taskRow.recommendations) ? taskRow.recommendations[0] : taskRow.recommendations;
    const issueMeta = Array.isArray(taskRow.issues) ? taskRow.issues[0] : taskRow.issues;
    const resolvedHours = patch.resolutionHoursOverride ?? 6;
    const recoveredVal =
      patch.recoveredRevenueActual ?? Number(recMeta?.estimated_recoverable_margin_14d ?? 0);

    taskUpdate.resolved_at = nowIso;
    taskUpdate.resolution_time_hours = resolvedHours;
    taskUpdate.recovered_revenue_actual = recoveredVal;

    const { error: issErr } = await sb
      .from('issues')
      .update({ status: 'resolved', resolved_at: nowIso })
      .eq('id', taskRow.issue_id)
      .eq('workspace_id', workspaceId);
    if (issErr) throw issErr;

    const { error: recUpdErr } = await sb
      .from('recommendations')
      .update({
        lifecycle_status: 'implemented',
        implemented_at: nowIso,
        verified_revenue_recovered: recoveredVal,
      })
      .eq('id', taskRow.recommendation_id)
      .eq('workspace_id', workspaceId);
    if (recUpdErr) throw recUpdErr;

    const { error: fbErr } = await sb.from('recommendation_feedback').insert({
      workspace_id: workspaceId,
      recommendation_id: taskRow.recommendation_id,
      actor_user_id: userId,
      outcome: 'implemented',
      verified_revenue_recovered: recoveredVal,
      issue_validation_status: 'pending_reupload',
      issue_validation_detail: 'Marked fixed in Resolution Center; awaiting updated marketplace upload to confirm metric resolution.',
    });
    if (fbErr) throw fbErr;

    const { error: histErr } = await sb.from('resolution_history').insert({
      workspace_id: workspaceId,
      task_id: taskRow.id,
      recommendation_id: taskRow.recommendation_id,
      resolved_by: userId,
      channel: taskRow.channel,
      category: taskRow.category,
      sku: taskRow.sku,
      product_title: taskRow.product_title,
      issue_type: String(issueMeta?.title ?? taskRow.category),
      root_cause: String(issueMeta?.root_cause ?? ''),
      action_taken: String(recMeta?.recommended_action ?? ''),
      assigned_team: patch.assignedTo ?? taskRow.assigned_role,
      time_to_resolve_hours: resolvedHours,
      revenue_at_risk: Number(recMeta?.estimated_revenue_at_risk_14d ?? 0),
      recovered_revenue: recoveredVal,
      issue_validation_status: 'pending_reupload',
      issue_validation_detail: 'Awaiting fresh marketplace export confirmation.',
      notes: patch.notes ?? taskRow.notes ?? '',
      evidence_file_name: evidenceFileName ?? null,
      evidence_storage_path: evidencePath ?? null,
      resolved_at: nowIso,
    });
    if (histErr) throw histErr;
  } else if (nextStatus === 'Cancelled' && taskRow.status !== 'Cancelled') {
    const { error: issErr } = await sb
      .from('issues')
      .update({ status: 'dismissed' })
      .eq('id', taskRow.issue_id)
      .eq('workspace_id', workspaceId);
    if (issErr) throw issErr;

    const { error: recErr } = await sb
      .from('recommendations')
      .update({ lifecycle_status: 'rejected', rejected_at: nowIso })
      .eq('id', taskRow.recommendation_id)
      .eq('workspace_id', workspaceId);
    if (recErr) throw recErr;
  }

  const { error: updErr } = await sb
    .from('tasks')
    .update(taskUpdate)
    .eq('id', taskRow.id)
    .eq('workspace_id', workspaceId);
  if (updErr) throw updErr;

  return fetchSupabaseWarRoomSnapshot(workspaceId);
}

export async function submitRecommendationFeedbackToSupabase(params: {
  workspaceId: string;
  userId: string;
  decisionKey: string;
  payload: {
    outcome: 'accepted' | 'rejected' | 'implemented' | 'restore';
    rejectionReason?: RejectionReason;
    rejectionNote?: string;
  };
}): Promise<WarRoomSnapshot> {
  const sb = getSupabaseClient();
  const { workspaceId, userId, decisionKey, payload } = params;

  const { data: rec, error: recErr } = await sb
    .from('recommendations')
    .select('id, issue_id, lifecycle_status')
    .eq('workspace_id', workspaceId)
    .eq('decision_key', decisionKey)
    .single();
  if (recErr || !rec) throw new Error(recErr?.message || `Recommendation ${decisionKey} not found.`);

  const nowIso = new Date().toISOString();
  const nextStatus = payload.outcome === 'restore' ? 'presented' : payload.outcome;
  const recPatch: Record<string, unknown> = { lifecycle_status: nextStatus };
  if (payload.outcome === 'accepted') recPatch.accepted_at = nowIso;
  if (payload.outcome === 'rejected') recPatch.rejected_at = nowIso;
  if (payload.outcome === 'implemented') recPatch.implemented_at = nowIso;
  if (payload.outcome === 'restore') recPatch.rejected_at = null;

  const { error: recUpdErr } = await sb
    .from('recommendations')
    .update(recPatch)
    .eq('id', rec.id)
    .eq('workspace_id', workspaceId);
  if (recUpdErr) throw recUpdErr;

  if (payload.outcome === 'rejected') {
    const { error: issErr } = await sb
      .from('issues')
      .update({ status: 'dismissed' })
      .eq('id', rec.issue_id)
      .eq('workspace_id', workspaceId);
    if (issErr) throw issErr;

    const { error: tskErr } = await sb
      .from('tasks')
      .update({ status: 'Cancelled' })
      .eq('recommendation_id', rec.id)
      .eq('workspace_id', workspaceId)
      .neq('status', 'Resolved');
    if (tskErr) throw tskErr;
  } else if (payload.outcome === 'restore') {
    const { error: issErr } = await sb
      .from('issues')
      .update({ status: 'open', resolved_at: null })
      .eq('id', rec.issue_id)
      .eq('workspace_id', workspaceId)
      .eq('status', 'dismissed');
    if (issErr) throw issErr;

    const { error: tskErr } = await sb
      .from('tasks')
      .update({ status: 'Open', resolved_at: null })
      .eq('recommendation_id', rec.id)
      .eq('workspace_id', workspaceId)
      .eq('status', 'Cancelled');
    if (tskErr) throw tskErr;
  } else if (payload.outcome === 'accepted' || payload.outcome === 'implemented') {
    const { error: tskErr } = await sb
      .from('tasks')
      .update({ status: 'In Progress' })
      .eq('recommendation_id', rec.id)
      .eq('workspace_id', workspaceId)
      .eq('status', 'Open');
    if (tskErr) throw tskErr;
  }

  const { error: fbErr } = await sb.from('recommendation_feedback').insert({
    workspace_id: workspaceId,
    recommendation_id: rec.id,
    actor_user_id: userId,
    outcome: payload.outcome === 'restore' ? 'restored' : payload.outcome,
    rejection_reason: payload.outcome === 'rejected' ? payload.rejectionReason ?? 'not_priority' : null,
    rejection_note: payload.rejectionNote ?? null,
  });
  if (fbErr) throw fbErr;

  return fetchSupabaseWarRoomSnapshot(workspaceId);
}

export async function validateRecommendationInSupabase(params: {
  workspaceId: string;
  userId: string;
  decisionKey: string;
  payload: {
    verifiedRevenueRecovered: number;
    validationNotes?: string;
    issueResolvedConfirmed?: boolean;
  };
}): Promise<WarRoomSnapshot> {
  const sb = getSupabaseClient();
  const { workspaceId, userId, decisionKey, payload } = params;

  if (
    typeof payload.verifiedRevenueRecovered !== 'number' ||
    !Number.isFinite(payload.verifiedRevenueRecovered) ||
    payload.verifiedRevenueRecovered < 0
  ) {
    throw new Error('Verified revenue recovered must be a non-negative number.');
  }

  const { data: rec, error: recErr } = await sb
    .from('recommendations')
    .select('id, issue_id')
    .eq('workspace_id', workspaceId)
    .eq('decision_key', decisionKey)
    .single();
  if (recErr || !rec) throw new Error(recErr?.message || `Recommendation ${decisionKey} not found.`);

  const nowIso = new Date().toISOString();
  const roundedRecovery = Math.round(payload.verifiedRevenueRecovered);

  const { error: recUpdErr } = await sb
    .from('recommendations')
    .update({
      lifecycle_status: 'verified',
      verified_at: nowIso,
      verified_revenue_recovered: roundedRecovery,
    })
    .eq('id', rec.id)
    .eq('workspace_id', workspaceId);
  if (recUpdErr) throw recUpdErr;

  if (payload.issueResolvedConfirmed) {
    const { error: issErr } = await sb
      .from('issues')
      .update({ status: 'resolved', resolved_at: nowIso })
      .eq('id', rec.issue_id)
      .eq('workspace_id', workspaceId);
    if (issErr) throw issErr;

    const { error: tskErr } = await sb
      .from('tasks')
      .update({
        status: 'Resolved',
        resolved_at: nowIso,
        recovered_revenue_actual: roundedRecovery,
      })
      .eq('recommendation_id', rec.id)
      .eq('workspace_id', workspaceId)
      .neq('status', 'Resolved');
    if (tskErr) throw tskErr;
  }

  const { error: histErr } = await sb
    .from('resolution_history')
    .update({
      recovered_revenue: roundedRecovery,
      issue_validation_status: payload.issueResolvedConfirmed ? 'verified_fixed' : 'partial_fix',
      issue_validation_detail: payload.validationNotes || 'Verified in Resolution Center.',
    })
    .eq('recommendation_id', rec.id)
    .eq('workspace_id', workspaceId);
  if (histErr) throw histErr;

  const { error: fbErr } = await sb.from('recommendation_feedback').insert({
    workspace_id: workspaceId,
    recommendation_id: rec.id,
    actor_user_id: userId,
    outcome: 'verified',
    verified_revenue_recovered: roundedRecovery,
    rejection_note: payload.validationNotes ?? null,
    issue_validation_status: payload.issueResolvedConfirmed ? 'verified_fixed' : 'partial_fix',
    issue_validation_detail: payload.validationNotes || 'Verified in Resolution Center.',
  });
  if (fbErr) throw fbErr;

  return fetchSupabaseWarRoomSnapshot(workspaceId);
}

export async function updateWorkspaceCurrencyInSupabase(
  workspaceId: string,
  currency: CurrencyCode,
): Promise<WarRoomSnapshot> {
  const sb = getSupabaseClient();
  const { error } = await sb
    .from('workspaces')
    .update({ default_currency: currency })
    .eq('id', workspaceId);
  if (error) throw error;
  return fetchSupabaseWarRoomSnapshot(workspaceId);
}

export async function askSupabaseOperationsDirector(
  workspaceId: string,
  question: string,
): Promise<OperationsDirectorAnswer> {
  const res = await invokeEdgeFunction<{ ok: boolean; answer: OperationsDirectorAnswer }>(
    'operations-director',
    { workspaceId, question },
  );
  return res.answer;
}

export async function generateDailyBriefInSupabase(
  workspaceId: string,
  rolePack: RoleActionPackId,
  recipientEmail?: string,
) {
  return invokeEdgeFunction<{
    ok: boolean;
    briefId: string;
    subject: string;
    htmlBody: string;
    createdAt: string;
  }>('generate-daily-brief', { workspaceId, rolePack, recipientEmail });
}

export async function generatePdfReportInSupabase(
  workspaceId: string,
  rolePack: RoleActionPackId,
) {
  return invokeEdgeFunction<{
    ok: boolean;
    reportId: string;
    storagePath: string;
    signedUrl: string | null;
    createdAt: string;
  }>('generate-pdf-report', { workspaceId, rolePack, reportType: 'executive_pdf' });
}

interface EdgeSaasPayload {
  ok: boolean;
  workspace: WorkspaceSummary;
  currentUser: SaaSWorkspaceState['currentUser'];
  teamMembers: TeamMemberRecord[];
  pendingInvites: PendingInviteRecord[];
  auditLogs: WorkspaceAuditRecord[];
}

async function invokeTeamAction(
  workspaceId: string,
  action: string,
  extra: Record<string, unknown> = {},
): Promise<EdgeSaasPayload> {
  return invokeEdgeFunction<EdgeSaasPayload>('manage-team-workspace', {
    workspaceId,
    action,
    ...extra,
  });
}

export function fetchSaasStateFromSupabase(workspaceId: string): Promise<EdgeSaasPayload> {
  return invokeTeamAction(workspaceId, 'get_saas_state');
}

export function updateWorkspaceSettingsInSupabase(
  workspaceId: string,
  patch: { name?: string; currency?: CurrencyCode },
): Promise<EdgeSaasPayload> {
  return invokeTeamAction(workspaceId, 'update_workspace', patch);
}

export function inviteMemberInSupabase(
  workspaceId: string,
  email: string,
  role: TeamRole,
): Promise<EdgeSaasPayload> {
  return invokeTeamAction(workspaceId, 'invite_member', { email, role });
}

export function resendInviteInSupabase(
  workspaceId: string,
  inviteId: string,
): Promise<EdgeSaasPayload> {
  return invokeTeamAction(workspaceId, 'resend_invite', { inviteId });
}

export function cancelInviteInSupabase(
  workspaceId: string,
  inviteId: string,
): Promise<EdgeSaasPayload> {
  return invokeTeamAction(workspaceId, 'cancel_invite', { inviteId });
}

export function changeMemberRoleInSupabase(
  workspaceId: string,
  memberId: string,
  role: TeamRole,
): Promise<EdgeSaasPayload> {
  return invokeTeamAction(workspaceId, 'change_member_role', { memberId, role });
}

export function toggleMemberSuspensionInSupabase(
  workspaceId: string,
  memberId: string,
  suspend: boolean,
): Promise<EdgeSaasPayload> {
  return invokeTeamAction(
    workspaceId,
    suspend ? 'suspend_member' : 'reactivate_member',
    { memberId },
  );
}

export function removeMemberInSupabase(
  workspaceId: string,
  memberId: string,
): Promise<EdgeSaasPayload> {
  return invokeTeamAction(workspaceId, 'remove_member', { memberId });
}

export function updateProfileNotificationsInSupabase(
  workspaceId: string,
  patch: { fullName?: string; notificationPreferences?: NotificationPreferences },
): Promise<EdgeSaasPayload> {
  return invokeTeamAction(workspaceId, 'update_profile_notifications', patch);
}

