import { createClient, SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';

export type WorkspaceRole =
  | 'Owner'
  | 'Admin'
  | 'Inventory Manager'
  | 'Content Manager'
  | 'Marketplace Manager'
  | 'Executive';

export interface AuthContext {
  userId: string;
  email: string;
  workspaceId: string;
  role: WorkspaceRole;
  userClient: SupabaseClient;
  adminClient: SupabaseClient;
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

  if (!workspaceId) {
    throw new ResponseError('workspaceId is required.', 400);
  }

  const { data: membership, error: memberErr } = await adminClient
    .from('workspace_members')
    .select('role, status')
    .eq('workspace_id', workspaceId)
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
    workspaceId,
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
