import {
  ChannelId,
  CurrencyCode,
  MarketplaceFeedSlotId,
  NotificationPreferences,
  OnboardingState,
  OperationsDirectorAnswer,
  PendingInviteRecord,
  PendingUserInvite,
  RejectionReason,
  RevenueHistoryPoint,
  RoleActionPackId,
  SaaSWorkspaceState,
  TaskOverride,
  TeamMemberRecord,
  TeamRole,
  UploadProcessingSummary,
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

export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

export class UploadProcessingError extends Error {
  constructor(
    message: string,
    readonly uploadSummary?: UploadProcessingSummary,
  ) {
    super(message);
    this.name = 'UploadProcessingError';
  }
}

async function invokeEdgeFunction<T>(name: string, body: Record<string, unknown>): Promise<T> {
  const sb = getSupabaseClient();
  const { data, error } = await sb.functions.invoke(name, { body });
  if (error) {
    if (error.context instanceof Response) {
      const responseBody = await error.context
        .clone()
        .json()
        .catch(() => null);
      if (
        responseBody &&
        typeof responseBody === 'object' &&
        'error' in responseBody &&
        typeof responseBody.error === 'string' &&
        responseBody.error.trim()
      ) {
        throw new Error(responseBody.error);
      }
    }
    throw new Error(error.message || `Edge Function ${name} failed.`);
  }
  if (data && typeof data === 'object' && 'error' in data && data.error) {
    throw new Error(String(data.error));
  }
  return data as T;
}

export async function fetchSupabaseWarRoomSnapshot(
  workspaceId: string,
  opts?: {
    page?: number;
    pageSize?: number;
    channel?: ChannelId | 'all';
    severity?: string;
    category?: string;
    search?: string;
  },
): Promise<WarRoomSnapshot> {
  const res = await invokeEdgeFunction<{ ok: boolean; snapshot: WarRoomSnapshot }>('generate-war-room', {
    workspaceId,
    page: 1,
    pageSize: 250,
    ...(opts ?? {}),
  });
  return res.snapshot;
}

interface AnalysisBatchResponse {
  ok: boolean;
  analysis?: {
    done: boolean;
    status: string;
    errorMessage?: string | null;
    totalSkus?: number;
    processedSkus?: number;
    batchSkus?: string[];
  };
}

async function runAnalysisJobToCompletion(workspaceId: string, analysisJobId: string): Promise<void> {
  const maxIterations = 200;
  for (let i = 0; i < maxIterations; i++) {
    const res = await invokeEdgeFunction<AnalysisBatchResponse>('generate-war-room', {
      workspaceId,
      analysisJobId,
      batchSize: 400,
      returnSnapshot: false,
    });
    const analysis = res.analysis;
    if (!analysis) break;
    if (analysis.status === 'failed') {
      throw new Error(analysis.errorMessage || 'War Room analysis job failed.');
    }
    if (analysis.done) {
      return;
    }
    if (!analysis.batchSkus || analysis.batchSkus.length === 0) {
      // Another worker is completing the final batch; wait briefly before re-checking status.
      await new Promise((resolve) => setTimeout(resolve, 350));
    }
  }
}

export async function uploadSlotToSupabase(params: {
  workspaceId: string;
  userId: string;
  slotId: MarketplaceFeedSlotId;
  format: 'csv' | 'json';
  payload: string | Record<string, unknown>[];
  fileName?: string;
}): Promise<{ snapshot: WarRoomSnapshot; uploadSummary: UploadProcessingSummary }> {
  const sb = getSupabaseClient();
  const channel = SLOT_TO_CHANNEL[params.slotId];
  const storageBucket = CHANNEL_STORAGE_BUCKETS[channel];
  const fnName = CHANNEL_PROCESSOR_FUNCTIONS[channel];

  const textBody = typeof params.payload === 'string' ? params.payload : JSON.stringify(params.payload);
  const byteLength = new Blob([textBody]).size;
  if (byteLength > MAX_UPLOAD_BYTES) {
    throw new Error('Upload file exceeds the 50 MB limit. Please split the export into smaller batches.');
  }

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
    // Prevent orphaned objects in Storage if DB insert fails
    await sb.storage.from(storageBucket).remove([storagePath]).catch(() => {});
    throw new Error(logErr?.message || 'Failed to record upload in marketplace_uploads table.');
  }

  try {
    const processed = await invokeEdgeFunction<{
      ok: boolean;
      result?: {
        analysisJobId?: string;
        processedRows?: number;
        skippedRows?: number;
        rowIssues?: UploadProcessingSummary['rowIssues'];
        fieldMappingConfidence?: number;
        mappedFields?: string[];
      };
      snapshot?: WarRoomSnapshot;
    }>(fnName, {
      workspaceId: params.workspaceId,
      slotId: params.slotId,
      uploadId: uploadLog.id,
      storageBucket,
      storagePath,
      fileFormat: params.format,
      fileName: effectiveName,
      fileSizeBytes: fileBlob.size,
    });

    const result = processed.result;
    const uploadSummary: UploadProcessingSummary = {
      processedRows: Number(result?.processedRows ?? 0),
      successfulRows: Math.max(
        0,
        Number(result?.processedRows ?? 0) - Number(result?.skippedRows ?? 0),
      ),
      skippedRows: Number(result?.skippedRows ?? 0),
      rowIssues: result?.rowIssues ?? [],
      fieldMappingConfidence: Number(result?.fieldMappingConfidence ?? 0),
      mappedFields: result?.mappedFields ?? [],
    };

    if (processed.result?.analysisJobId) {
      await runAnalysisJobToCompletion(params.workspaceId, processed.result.analysisJobId);
      return {
        snapshot: await fetchSupabaseWarRoomSnapshot(params.workspaceId, { page: 1, pageSize: 250 }),
        uploadSummary,
      };
    }

    if (processed.snapshot) {
      return { snapshot: processed.snapshot, uploadSummary };
    }

    return {
      snapshot: await fetchSupabaseWarRoomSnapshot(params.workspaceId, { page: 1, pageSize: 250 }),
      uploadSummary,
    };
  } catch (err) {
    await sb
      .from('marketplace_uploads')
      .update({
        processing_status: 'failed',
        error_message: err instanceof Error ? err.message : 'Edge processor invocation failed.',
      })
      .eq('id', uploadLog.id)
      .eq('workspace_id', params.workspaceId);
    const { data: failedUpload } = await sb
      .from('marketplace_uploads')
      .select('processed_rows, records_imported, skipped_rows, issues')
      .eq('id', uploadLog.id)
      .eq('workspace_id', params.workspaceId)
      .maybeSingle();
    const issueRows = Array.isArray(failedUpload?.issues)
      ? failedUpload.issues.filter(
          (issue): issue is UploadProcessingSummary['rowIssues'][number] =>
            typeof issue === 'object' &&
            issue !== null &&
            'rowNumber' in issue &&
            typeof issue.rowNumber === 'number' &&
            'field' in issue &&
            typeof issue.field === 'string' &&
            'reason' in issue &&
            typeof issue.reason === 'string',
        )
      : [];
    const uploadSummary =
      failedUpload && issueRows.length > 0
        ? {
            processedRows: Number(failedUpload.processed_rows ?? 0),
            successfulRows: Number(failedUpload.records_imported ?? 0),
            skippedRows: Number(failedUpload.skipped_rows ?? 0),
            rowIssues: issueRows,
            fieldMappingConfidence: 0,
            mappedFields: [],
          }
        : undefined;
    const message = err instanceof Error ? err.message : 'Marketplace upload processing failed.';
    throw new UploadProcessingError(message, uploadSummary);
  }
}

export async function clearSlotInSupabase(
  workspaceId: string,
  params: { slotId?: MarketplaceFeedSlotId; channel?: ChannelId },
): Promise<WarRoomSnapshot> {
  const res = await invokeEdgeFunction<{
    ok: boolean;
    analysisJobId?: string;
    snapshot: WarRoomSnapshot;
  }>('generate-war-room', {
    workspaceId,
    clearSlotId: params.slotId,
    clearChannel: params.channel,
    page: 1,
    pageSize: 250,
  });

  if (res.analysisJobId) {
    await runAnalysisJobToCompletion(workspaceId, res.analysisJobId);
    return await fetchSupabaseWarRoomSnapshot(workspaceId, { page: 1, pageSize: 250 });
  }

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
    .select('*, issues!inner(title, root_cause), recommendations!inner(decision_key, recommended_action, estimated_revenue_at_risk_14d, estimated_recoverable_margin_14d, verified_revenue_recovered)')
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
    if (patch.evidenceFile.size > MAX_UPLOAD_BYTES) {
      throw new Error('Evidence attachment exceeds the 50 MB size limit.');
    }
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

  const taskMetaUpdate: Record<string, unknown> = {};
  if (patch.assignedTo !== undefined) taskMetaUpdate.assigned_role = patch.assignedTo;
  if (patch.dueDate !== undefined) taskMetaUpdate.due_date = patch.dueDate;
  if (patch.notes !== undefined) taskMetaUpdate.notes = patch.notes;
  if (patch.completedStepNumbers !== undefined) taskMetaUpdate.completed_step_numbers = patch.completedStepNumbers;
  if (evidenceBucket) taskMetaUpdate.evidence_bucket = evidenceBucket;
  if (evidencePath) taskMetaUpdate.evidence_path = evidencePath;
  if (evidenceFileName) taskMetaUpdate.evidence_file_name = evidenceFileName;

  if (nextStatus === 'Resolved' && taskRow.status !== 'Resolved') {
    if (Object.keys(taskMetaUpdate).length > 0) {
      const { error: metaErr } = await sb
        .from('tasks')
        .update(taskMetaUpdate)
        .eq('id', taskRow.id)
        .eq('workspace_id', workspaceId);
      if (metaErr) throw metaErr;
    }

    const recMeta = Array.isArray(taskRow.recommendations) ? taskRow.recommendations[0] : taskRow.recommendations;
    const resolvedHours = Math.max(0.1, Number(patch.resolutionHoursOverride ?? 6));
    const recoveredVal = Math.max(
      0,
      Number(patch.recoveredRevenueActual ?? recMeta?.estimated_recoverable_margin_14d ?? 0),
    );

    const { error: rpcErr } = await sb.rpc('resolve_task_and_record_history', {
      p_workspace_id: workspaceId,
      p_task_code: taskCode,
      p_recovered_revenue: recoveredVal,
      p_resolution_time_hours: resolvedHours,
      p_notes: patch.notes ?? taskRow.notes ?? '',
      p_evidence_file_name: evidenceFileName ?? null,
      p_evidence_path: evidencePath ?? null,
      p_evidence_bucket: evidenceBucket ?? 'evidence-files',
    });
    if (rpcErr) throw rpcErr;

    return fetchSupabaseWarRoomSnapshot(workspaceId);
  }

  const taskUpdate: Record<string, unknown> = {
    status: nextStatus,
    ...taskMetaUpdate,
  };

  if (nextStatus === 'Cancelled' && taskRow.status !== 'Cancelled') {
    const recMeta = Array.isArray(taskRow.recommendations) ? taskRow.recommendations[0] : taskRow.recommendations;
    if (recMeta?.decision_key) {
      const { error: rpcErr } = await sb.rpc('submit_recommendation_feedback_atomic', {
        p_workspace_id: workspaceId,
        p_decision_key: String(recMeta.decision_key),
        p_outcome: 'reject',
        p_rejection_reason: 'not_priority',
        p_rejection_note: patch.notes ?? 'Task cancelled',
      });
      if (rpcErr) throw rpcErr;
    } else {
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
  const { workspaceId, decisionKey, payload } = params;

  const outcomeMap: Record<'accepted' | 'rejected' | 'implemented' | 'restore', 'accept' | 'reject' | 'implement' | 'restore'> = {
    accepted: 'accept',
    rejected: 'reject',
    implemented: 'implement',
    restore: 'restore',
  };

  const { error } = await sb.rpc('submit_recommendation_feedback_atomic', {
    p_workspace_id: workspaceId,
    p_decision_key: decisionKey,
    p_outcome: outcomeMap[payload.outcome],
    p_rejection_reason: payload.outcome === 'rejected' ? payload.rejectionReason ?? 'not_priority' : null,
    p_rejection_note: payload.rejectionNote ?? null,
  });
  if (error) throw error;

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
  const { workspaceId, decisionKey, payload } = params;

  if (
    typeof payload.verifiedRevenueRecovered !== 'number' ||
    !Number.isFinite(payload.verifiedRevenueRecovered) ||
    payload.verifiedRevenueRecovered < 0
  ) {
    throw new Error('Verified revenue recovered must be a non-negative number.');
  }

  const roundedRecovery = Math.round(payload.verifiedRevenueRecovered);
  const { error } = await sb.rpc('validate_recommendation_atomic', {
    p_workspace_id: workspaceId,
    p_decision_key: decisionKey,
    p_verified_revenue_recovered: roundedRecovery,
    p_validation_notes: payload.validationNotes ?? '',
    p_issue_resolved_confirmed: payload.issueResolvedConfirmed ?? true,
  });
  if (error) throw error;

  return fetchSupabaseWarRoomSnapshot(workspaceId);
}

export async function updateWorkspaceCurrencyInSupabase(
  workspaceId: string,
  currency: CurrencyCode,
): Promise<WarRoomSnapshot> {
  await invokeTeamAction(workspaceId, 'update_workspace', { currency });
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

export interface DailyBriefHistoryRecord {
  id: string;
  brief_date: string;
  role_pack: RoleActionPackId;
  subject: string;
  summary_payload: Record<string, unknown>;
  html_body: string | null;
  created_at: string;
}

export async function fetchDailyBriefHistoryFromSupabase(
  workspaceId: string,
): Promise<DailyBriefHistoryRecord[]> {
  const { data, error } = await getSupabaseClient()
    .from('daily_briefs')
    .select('id, brief_date, role_pack, subject, summary_payload, html_body, created_at')
    .eq('workspace_id', workspaceId)
    .order('created_at', { ascending: false })
    .limit(30);
  if (error) throw new Error(`Failed to load brief history: ${error.message}`);
  return (data ?? []) as DailyBriefHistoryRecord[];
}

export async function fetchRevenueHistoryFromSupabase(
  workspaceId: string,
): Promise<RevenueHistoryPoint[]> {
  const { data, error } = await getSupabaseClient().rpc('get_sales_history_trend', {
    p_workspace_id: workspaceId,
    p_days: 180,
  });
  if (error) throw new Error(`Failed to load revenue history: ${error.message}`);
  const points = (data ?? []) as Array<{
    sale_date: string;
    gross_revenue: number | string;
    units_sold: number | string;
    sku_count: number | string;
  }>;
  return points.map((point) => ({
    saleDate: String(point.sale_date),
    grossRevenue: Number(point.gross_revenue),
    unitsSold: Number(point.units_sold),
    skuCount: Number(point.sku_count),
  }));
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

export interface EdgeSaasPayload {
  ok: boolean;
  workspace: WorkspaceSummary & { onboardingState?: Partial<OnboardingState> };
  currentUser: SaaSWorkspaceState['currentUser'];
  teamMembers: TeamMemberRecord[];
  pendingInvites: PendingInviteRecord[];
  auditLogs: WorkspaceAuditRecord[];
  totalAuditLogs?: number;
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

export function fetchSaasStateFromSupabase(
  workspaceId: string,
  opts?: { auditLimit?: number; auditOffset?: number },
): Promise<EdgeSaasPayload> {
  return invokeTeamAction(workspaceId, 'get_saas_state', opts ?? {});
}

export function updateWorkspaceSettingsInSupabase(
  workspaceId: string,
  patch: { name?: string; currency?: CurrencyCode },
): Promise<EdgeSaasPayload> {
  return invokeTeamAction(workspaceId, 'update_workspace', patch);
}

export function saveOnboardingInSupabase(
  workspaceId: string,
  onboardingState: Partial<OnboardingState>,
): Promise<EdgeSaasPayload> {
  return invokeTeamAction(workspaceId, 'save_onboarding', { onboardingState });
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

export function transferWorkspaceOwnershipInSupabase(
  workspaceId: string,
  newOwnerMemberId: string,
): Promise<EdgeSaasPayload> {
  return invokeTeamAction(workspaceId, 'transfer_ownership', { newOwnerMemberId });
}

export async function fetchMyPendingInvitesInSupabase(): Promise<PendingUserInvite[]> {
  const sb = getSupabaseClient();
  const { data, error } = await sb.rpc('get_my_pending_invites');
  if (error) throw error;
  return (data ?? []).map((row: Record<string, unknown>) => ({
    id: String(row.id),
    workspaceId: String(row.workspace_id),
    workspaceName: String(row.workspace_name ?? 'Workspace'),
    workspaceCurrency: (row.workspace_currency as CurrencyCode) ?? 'ZAR',
    email: String(row.email ?? ''),
    role: row.role as TeamRole,
    invitedByEmail: String(row.invited_by_email ?? ''),
    createdAt: String(row.created_at ?? ''),
    expiresAt: row.expires_at ? String(row.expires_at) : null,
  }));
}

export async function acceptWorkspaceInviteInSupabase(inviteId: string): Promise<string> {
  const sb = getSupabaseClient();
  const { data, error } = await sb.rpc('accept_workspace_invite', { p_invite_id: inviteId });
  if (error) throw error;
  return String(data ?? '');
}

export async function declineWorkspaceInviteInSupabase(inviteId: string): Promise<void> {
  const sb = getSupabaseClient();
  const { error } = await sb.rpc('decline_workspace_invite', { p_invite_id: inviteId });
  if (error) throw error;
}

