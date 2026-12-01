import { createClient, SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';

export type WorkspaceRole =
  | 'Owner'
  | 'Admin'
  | 'Inventory Manager'
  | 'Content Manager'
  | 'Marketplace Manager'
  | 'Executive';

export const MAX_UPLOAD_BYTES = 52_428_800; // 50 MB

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isValidUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_REGEX.test(value.trim());
}

export function assertValidUuid(value: unknown, fieldName: string): string {
  if (!isValidUuid(value)) {
    throw new ResponseError(`Invalid ${fieldName} format: expected UUID.`, 400);
  }
  return value.trim();
}

export function isSafeWorkspaceStoragePath(workspaceId: string, storagePath: string): boolean {
  if (!isValidUuid(workspaceId)) return false;
  if (typeof storagePath !== 'string' || !storagePath) return false;
  if (storagePath.includes('\0') || storagePath.includes('\\') || storagePath.startsWith('/')) {
    return false;
  }
  const segments = storagePath.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..')) {
    return false;
  }
  return storagePath.startsWith(`${workspaceId}/`);
}

export async function logSecurityViolation(
  adminClient: SupabaseClient,
  params: {
    workspaceId: string;
    userId: string;
    email: string;
    details: string;
    metadata?: Record<string, unknown>;
  },
): Promise<void> {
  if (!isValidUuid(params.workspaceId)) return;
  try {
    await adminClient.from('workspace_audit_logs').insert({
      workspace_id: params.workspaceId,
      actor_user_id: params.userId,
      actor_email: params.email || 'unknown',
      action_type: 'security_violation',
      target_email: null,
      details: params.details,
      metadata: params.metadata ?? {},
    });
  } catch {
    // Never mask primary security rejection on audit write error
  }
}

export function chunkArray<T>(items: T[], chunkSize = 250): T[][] {
  if (items.length === 0) return [];
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  return chunks;
}

export async function fetchAllPaged<T>(
  fetchPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
  pageSize = 1000,
): Promise<T[]> {
  const all: T[] = [];
  let from = 0;
  while (true) {
    const to = from + pageSize - 1;
    const { data, error } = await fetchPage(from, to);
    if (error) throw error;
    const rows = data ?? [];
    all.push(...rows);
    if (rows.length < pageSize) break;
    from += pageSize;
  }
  return all;
}

export async function runInBatches<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const limit = Math.max(1, concurrency);
  const results = new Array<R>(items.length);
  let cursor = 0;

  async function runWorker() {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) break;
      results[idx] = await worker(items[idx], idx);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => runWorker());
  await Promise.all(workers);
  return results;
}

export async function fetchAllPagedParallel<T>(
  totalCount: number,
  fetchPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
  pageSize = 1000,
  concurrency = 4,
): Promise<T[]> {
  if (totalCount <= 0) return [];
  const ranges: Array<{ from: number; to: number }> = [];
  for (let from = 0; from < totalCount; from += pageSize) {
    ranges.push({ from, to: Math.min(totalCount - 1, from + pageSize - 1) });
  }
  const pages = await runInBatches(ranges, concurrency, async (r) => {
    const { data, error } = await fetchPage(r.from, r.to);
    if (error) throw error;
    return data ?? [];
  });
  return pages.flat();
}

export interface AuthContext {
  userId: string;
  email: string;
  workspaceId: string;
  role: WorkspaceRole;
  userClient: SupabaseClient;
  adminClient: SupabaseClient;
}

export async function reserveWorkspacePoint(
  adminClient: SupabaseClient,
  workspaceId: string,
  userId: string,
  actionType: string,
): Promise<string> {
  const { data, error } = await adminClient.rpc('reserve_workspace_point_usage', {
    p_workspace_id: workspaceId,
    p_actor_user_id: userId,
    p_action_type: actionType,
    p_request_id: crypto.randomUUID(),
  });

  if (error?.message.includes('INSUFFICIENT_WORKSPACE_POINTS')) {
    throw new ResponseError(
      'This workspace has no points remaining. You can still view workspace data; contact Support for help restoring access.',
      402,
    );
  }
  if (error) throw new Error(`Unable to reserve a workspace point: ${error.message}`);
  if (typeof data !== 'string') throw new Error('Point reservation did not return an ID.');
  return data;
}

export async function requireWorkspacePoints(
  adminClient: SupabaseClient,
  workspaceId: string,
  userId: string,
): Promise<number> {
  const { data: profile, error: profileError } = await adminClient
    .from('users_profiles')
    .select('platform_role')
    .eq('id', userId)
    .maybeSingle();
  if (profileError) throw new Error(`Unable to check platform role: ${profileError.message}`);
  if (profile?.platform_role === 'platform_owner') return Number.MAX_SAFE_INTEGER;

  const { data, error } = await adminClient
    .from('workspace_point_balances')
    .select('points_balance')
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (error) throw new Error(`Unable to check workspace points: ${error.message}`);
  const balance = Number(data?.points_balance ?? 0);
  if (balance <= 0) {
    throw new ResponseError(
      'This workspace is in read-only mode because it has no points remaining. Contact Support for help restoring access.',
      402,
    );
  }
  return balance;
}

export async function completeWorkspacePoint(
  adminClient: SupabaseClient,
  transactionId: string,
): Promise<void> {
  const { error } = await adminClient.rpc('complete_workspace_point_usage', {
    p_transaction_id: transactionId,
  });
  if (error) throw new Error(`Unable to complete workspace point usage: ${error.message}`);
}

export async function refundWorkspacePoint(
  adminClient: SupabaseClient,
  transactionId: string,
  reason: string,
): Promise<void> {
  const { error } = await adminClient.rpc('refund_workspace_point_usage', {
    p_transaction_id: transactionId,
    p_reason: reason.slice(0, 500),
  });
  if (error) throw new Error(`Unable to refund workspace point usage: ${error.message}`);
}

export async function withWorkspacePoint<T>(
  adminClient: SupabaseClient,
  workspaceId: string,
  userId: string,
  actionType: string,
  operation: () => Promise<T>,
): Promise<T> {
  const reservationId = await reserveWorkspacePoint(
    adminClient,
    workspaceId,
    userId,
    actionType,
  );
  try {
    const result = await operation();
    await completeWorkspacePoint(adminClient, reservationId);
    return result;
  } catch (error) {
    try {
      await refundWorkspacePoint(
        adminClient,
        reservationId,
        error instanceof Error ? error.message : 'Paid action failed.',
      );
    } catch (refundError) {
      throw new Error(
        `${error instanceof Error ? error.message : 'Paid action failed.'} ` +
          `The point refund also failed: ${refundError instanceof Error ? refundError.message : 'unknown error'}.`,
      );
    }
    throw error;
  }
}

export async function requireWorkspaceAuth(
  req: Request,
  workspaceId: string,
  allowedRoles?: WorkspaceRole[],
): Promise<AuthContext> {
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

  if (!supabaseUrl || !anonKey || !serviceKey) {
    throw new Error('Supabase runtime environment variables are not configured.');
  }

  const authHeader = req.headers.get('Authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw new ResponseError('Missing Authorization Bearer token.', 401);
  }

  const cleanWorkspaceId = assertValidUuid(workspaceId, 'workspaceId');

  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false },
  });

  const adminClient = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false },
  });

  const { data: userData, error: userErr } = await userClient.auth.getUser();
  if (userErr || !userData?.user) {
    throw new ResponseError('Invalid or expired user session.', 401);
  }

  const { data: membership, error: memberErr } = await adminClient
    .from('workspace_members')
    .select('role, status')
    .eq('workspace_id', cleanWorkspaceId)
    .eq('user_id', userData.user.id)
    .single();

  if (memberErr || !membership || membership.status !== 'active') {
    throw new ResponseError('Forbidden: user is not an active member of this workspace.', 403);
  }

  const role = membership.role as WorkspaceRole;
  if (allowedRoles && !allowedRoles.includes(role)) {
    throw new ResponseError(`Forbidden: role "${role}" lacks permission for this operation.`, 403);
  }

  return {
    userId: userData.user.id,
    email: userData.user.email ?? '',
    workspaceId: cleanWorkspaceId,
    role,
    userClient,
    adminClient,
  };
}

export class ResponseError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}
