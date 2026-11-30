import 'dotenv/config';
import express, { NextFunction, Request, Response } from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { formatMoney } from './src/utils/format.ts';
import {
  DEFAULT_MERCHANT_RECORDS,
  MARKETPLACE_COMMAND_CENTERS,
  normalizePayloadToUnifiedRecords,
  parseCsvText,
} from './src/engine/connectors.ts';
import {
  clearSlotFieldsFromRecords,
  createDefaultFeedSlotStates,
  getSlotDefinition,
  MARKETPLACE_FEED_SLOTS,
  mergeSlotPayloadIntoRecords,
} from './src/engine/dataCenters.ts';
import {
  applyExecutionFixToRecords,
  buildWarRoomSnapshot,
  INITIAL_LEARNING_HISTORY,
} from './src/engine/diagnostics.ts';
import {
  autoVerifyImplementedRecommendations,
  REJECTION_REASON_LABELS,
  syncRecommendationLedger,
  validateIssueResolution,
} from './src/engine/validationAndBenchmarks.ts';
import {
  ChannelId,
  CurrencyCode,
  DataSourceOrigin,
  FeedSlotPersistence,
  LearningRecord,
  MarketplaceFeedSlotId,
  NotificationPreferences,
  OnboardingState,
  OperationsDirectorAnswer,
  PendingInviteRecord,
  RecommendationLifecycleRecord,
  RejectionReason,
  SaaSWorkspaceState,
  TaskOverride,
  TeamMemberRecord,
  TeamRole,
  UnifiedSkuRecord,
  WarRoomSnapshot,
  WorkspaceAuditRecord,
} from './src/engine/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = path.resolve(__dirname, 'data');
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_REVOKED_TOKENS = 10_000;
const EPHEMERAL_FALLBACK_SECRET = crypto.randomBytes(32).toString('hex');
const revokedTokenIds = new Map<string, number>();

function revokeToken(jti: string, exp: number): void {
  const now = Date.now();
  for (const [id, expiry] of revokedTokenIds.entries()) {
    if (expiry <= now) revokedTokenIds.delete(id);
  }
  if (revokedTokenIds.size >= MAX_REVOKED_TOKENS) {
    const oldest = revokedTokenIds.keys().next().value;
    if (oldest) revokedTokenIds.delete(oldest);
  }
  revokedTokenIds.set(jti, exp);
}

interface RateLimitBucket {
  timestamps: number[];
}

function createRateLimiter(maxRequests: number, windowMs: number) {
  const buckets = new Map<string, RateLimitBucket>();
  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    const cutoff = now - windowMs;
    if (buckets.size > 5_000) {
      for (const [k, b] of buckets.entries()) {
        if (b.timestamps.length === 0 || b.timestamps[b.timestamps.length - 1] <= cutoff) {
          buckets.delete(k);
        }
      }
    }
    const key = req.ip || req.socket.remoteAddress || 'unknown';
    const bucket = buckets.get(key) ?? { timestamps: [] };
    bucket.timestamps = bucket.timestamps.filter((t) => t > cutoff);
    if (bucket.timestamps.length >= maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((bucket.timestamps[0] + windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: 'Rate limit exceeded. Please wait briefly before sending more requests.',
      });
      return;
    }
    bucket.timestamps.push(now);
    buckets.set(key, bucket);
    next();
  };
}

function getDbPath(): string {
  if (process.env.ECOMPILOT_DB_PATH) {
    return path.resolve(process.env.ECOMPILOT_DB_PATH);
  }
  return path.join(DATA_DIR, 'ecompilot_ops_db.json');
}

const VALID_TEAM_ROLES: TeamRole[] = [
  'Owner',
  'Admin',
  'Inventory Manager',
  'Content Manager',
  'Marketplace Manager',
  'Executive',
];

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

interface WorkspaceBucket {
  id: string;
  name: string;
  currency: CurrencyCode;
  sourceLabel: string;
  createdAt: string;
  ownerName: string;
  ownerEmail: string;
  records: UnifiedSkuRecord[];
  taskOverrides: Record<string, TaskOverride>;
  learningHistory: LearningRecord[];
  feedSlots: Record<MarketplaceFeedSlotId, FeedSlotPersistence>;
  recommendationLedger: Record<string, RecommendationLifecycleRecord>;
  teamMembers: TeamMemberRecord[];
  pendingInvites: PendingInviteRecord[];
  auditLogs: WorkspaceAuditRecord[];
  onboarding: OnboardingState;
}

interface PersistedOpsDatabase {
  activeWorkspaceId: string;
  authPasswordHash?: string;
  authSalt?: string;
  sessionSecret?: string;
  currentUser: {
    id: string;
    name: string;
    email: string;
    notificationPreferences: NotificationPreferences;
  };
  workspaces: WorkspaceBucket[];
  // Active workspace mirrored root fields for backward compatibility
  merchantName: string;
  currency: CurrencyCode;
  sourceLabel: string;
  records: UnifiedSkuRecord[];
  taskOverrides: Record<string, TaskOverride>;
  learningHistory: LearningRecord[];
  feedSlots: Record<MarketplaceFeedSlotId, FeedSlotPersistence>;
  recommendationLedger: Record<string, RecommendationLifecycleRecord>;
}

function hashPassword(password: string, salt: string): string {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function verifyPassword(password: string, salt: string, storedHash: string): boolean {
  try {
    const derived = crypto.scryptSync(password, salt, 64);
    const target = Buffer.from(storedHash, 'hex');
    if (derived.length !== target.length) return false;
    return crypto.timingSafeEqual(derived, target);
  } catch {
    return false;
  }
}

function getSessionSecret(db: PersistedOpsDatabase): string {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16) {
    return process.env.SESSION_SECRET;
  }
  if (!db.sessionSecret) {
    db.sessionSecret = crypto.randomBytes(32).toString('hex');
    saveDb(db);
  }
  return db.sessionSecret || EPHEMERAL_FALLBACK_SECRET;
}

interface ExpressTokenPayload {
  sub: string;
  email: string;
  name: string;
  jti: string;
  exp: number;
}

function issueSessionToken(
  user: { id: string; email: string; name: string },
  secret: string,
): string {
  const payload: ExpressTokenPayload = {
    sub: user.id,
    email: user.email.toLowerCase(),
    name: user.name,
    jti: crypto.randomUUID(),
    exp: Date.now() + SESSION_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function verifySessionToken(token: string, secret: string): ExpressTokenPayload | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [encoded, providedSig] = parts;
    const expectedSig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
    const bufA = Buffer.from(providedSig, 'utf-8');
    const bufB = Buffer.from(expectedSig, 'utf-8');
    if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
      return null;
    }
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8')) as ExpressTokenPayload;
    if (!payload?.jti || !payload?.email || typeof payload.exp !== 'number') return null;
    if (payload.exp <= Date.now()) return null;
    const revokedExp = revokedTokenIds.get(payload.jti);
    if (revokedExp !== undefined) {
      if (revokedExp <= Date.now()) {
        revokedTokenIds.delete(payload.jti);
      } else {
        return null;
      }
    }
    return payload;
  } catch {
    return null;
  }
}

interface AuthenticatedRequest extends Request {
  authUser?: ExpressTokenPayload;
}

function createSeededWorkspaceBucket(nowIso: string): WorkspaceBucket {
  const defaultId = 'ws-vanguard-primary';
  const defaultOwnerEmail = 'owner@vanguardretail.co.za';
  const defaultOwnerName = 'Workspace Owner';
  return {
    id: defaultId,
    name: 'Vanguard Omnichannel Retail',
    currency: 'ZAR',
    sourceLabel: 'Marketplace Data Centers (Synced)',
    createdAt: '2026-09-12T08:00:00.000Z',
    ownerName: defaultOwnerName,
    ownerEmail: defaultOwnerEmail,
    records: DEFAULT_MERCHANT_RECORDS,
    taskOverrides: {},
    learningHistory: INITIAL_LEARNING_HISTORY,
    feedSlots: createDefaultFeedSlotStates(DEFAULT_MERCHANT_RECORDS, true),
    recommendationLedger: {},
    teamMembers: [
      {
        id: 'mem-owner-1',
        userId: 'usr-owner-1',
        name: defaultOwnerName,
        email: defaultOwnerEmail,
        role: 'Owner',
        status: 'active',
        lastActiveAt: nowIso,
        createdAt: '2026-09-12T08:00:00.000Z',
      },
      {
        id: 'mem-inv-2',
        userId: 'usr-inv-2',
        name: 'Thabo Mokoena',
        email: 'thabo.inventory@vanguardretail.co.za',
        role: 'Inventory Manager',
        status: 'active',
        lastActiveAt: new Date(Date.now() - 35 * 60000).toISOString(),
        createdAt: '2026-09-18T10:15:00.000Z',
      },
      {
        id: 'mem-mkt-3',
        userId: 'usr-mkt-3',
        name: 'Anika van der Merwe',
        email: 'anika.channels@vanguardretail.co.za',
        role: 'Marketplace Manager',
        status: 'active',
        lastActiveAt: new Date(Date.now() - 3 * 3600000).toISOString(),
        createdAt: '2026-09-20T09:30:00.000Z',
      },
      {
        id: 'mem-cnt-4',
        userId: 'usr-cnt-4',
        name: 'Kagiso Ndlovu',
        email: 'kagiso.content@vanguardretail.co.za',
        role: 'Content Manager',
        status: 'active',
        lastActiveAt: new Date(Date.now() - 86400000).toISOString(),
        createdAt: '2026-10-02T14:20:00.000Z',
      },
    ],
    pendingInvites: [
      {
        id: 'inv-exec-1',
        email: 'finance.director@vanguardretail.co.za',
        role: 'Executive',
        status: 'pending',
        invitedByEmail: defaultOwnerEmail,
        invitedAt: new Date(Date.now() - 2 * 86400000).toISOString(),
      },
    ],
    auditLogs: [
      {
        id: 'aud-1',
        actorEmail: defaultOwnerEmail,
        actionType: 'user_invited',
        targetEmail: 'finance.director@vanguardretail.co.za',
        details: 'Invited finance.director@vanguardretail.co.za with role Executive',
        createdAt: new Date(Date.now() - 2 * 86400000).toISOString(),
      },
      {
        id: 'aud-2',
        actorEmail: defaultOwnerEmail,
        actionType: 'role_changed',
        targetEmail: 'anika.channels@vanguardretail.co.za',
        details: 'Changed anika.channels@vanguardretail.co.za role from Content Manager to Marketplace Manager',
        createdAt: new Date(Date.now() - 5 * 86400000).toISOString(),
      },
      {
        id: 'aud-3',
        actorEmail: defaultOwnerEmail,
        actionType: 'workspace_created',
        details: 'Initialized workspace Vanguard Omnichannel Retail (ZAR)',
        createdAt: '2026-09-12T08:00:00.000Z',
      },
    ],
    onboarding: {
      workspaceCreated: true,
      selectedMarketplace: 'takealot',
      firstExportUploaded: true,
      analysisGenerated: true,
      tasksReviewed: true,
      checklistDismissed: true,
      showMarketplaceSetupModal: false,
    },
  };
}

function getActiveWorkspace(db: PersistedOpsDatabase): WorkspaceBucket {
  const found = db.workspaces.find((w) => w.id === db.activeWorkspaceId);
  if (found) return found;
  db.activeWorkspaceId = db.workspaces[0].id;
  return db.workspaces[0];
}

function syncWorkspaceFromRoot(db: PersistedOpsDatabase): void {
  const active = getActiveWorkspace(db);
  active.name = db.merchantName;
  active.currency = db.currency;
  active.sourceLabel = db.sourceLabel;
  active.records = db.records;
  active.taskOverrides = db.taskOverrides;
  active.learningHistory = db.learningHistory;
  active.feedSlots = db.feedSlots;
  active.recommendationLedger = db.recommendationLedger;
}

function syncRootFromWorkspace(db: PersistedOpsDatabase): void {
  const active = getActiveWorkspace(db);
  db.merchantName = active.name;
  db.currency = active.currency;
  db.sourceLabel = active.sourceLabel;
  db.records = active.records;
  db.taskOverrides = active.taskOverrides;
  db.learningHistory = active.learningHistory;
  db.feedSlots = active.feedSlots;
  db.recommendationLedger = active.recommendationLedger;
}

function createInitialDb(): PersistedOpsDatabase {
  const nowIso = new Date().toISOString();
  const primary = createSeededWorkspaceBucket(nowIso);
  return {
    activeWorkspaceId: primary.id,
    sessionSecret: crypto.randomBytes(32).toString('hex'),
    currentUser: {
      id: 'usr-owner-1',
      name: primary.ownerName,
      email: primary.ownerEmail,
      notificationPreferences: {
        dailyBrief: true,
        criticalAlerts: true,
        stockoutAlerts: true,
        weeklyDigest: true,
        briefTime: '06:30',
      },
    },
    workspaces: [primary],
    merchantName: primary.name,
    currency: primary.currency,
    sourceLabel: primary.sourceLabel,
    records: primary.records,
    taskOverrides: primary.taskOverrides,
    learningHistory: primary.learningHistory,
    feedSlots: primary.feedSlots,
    recommendationLedger: primary.recommendationLedger,
  };
}

function normalizeRecords(records: UnifiedSkuRecord[]): UnifiedSkuRecord[] {
  return records.map((r) => ({
    ...r,
    inboundStock: r.inboundStock ?? 0,
    reservedStock: r.reservedStock ?? 0,
    shippingCost: r.shippingCost ?? 0,
    vatRatePct: r.vatRatePct ?? 15,
    adCostPerUnit: r.adCostPerUnit ?? 0,
    minMarginPct: r.minMarginPct ?? 10,
  }));
}

function loadDb(): PersistedOpsDatabase {
  const dbPath = getDbPath();
  try {
    if (fs.existsSync(dbPath)) {
      const raw = fs.readFileSync(dbPath, 'utf-8');
      const parsed = JSON.parse(raw) as PersistedOpsDatabase;
      if (parsed && Array.isArray(parsed.records)) {
        const nowIso = new Date().toISOString();
        parsed.records = normalizeRecords(parsed.records);
        if (!parsed.feedSlots) {
          parsed.feedSlots = createDefaultFeedSlotStates(parsed.records, true);
        }
        if (!parsed.recommendationLedger) {
          parsed.recommendationLedger = {};
        }

        if (!parsed.currentUser) {
          parsed.currentUser = {
            id: 'usr-owner-1',
            name: 'Workspace Owner',
            email: 'owner@vanguardretail.co.za',
            notificationPreferences: {
              dailyBrief: true,
              criticalAlerts: true,
              stockoutAlerts: true,
              weeklyDigest: true,
              briefTime: '06:30',
            },
          };
        }

        if (!Array.isArray(parsed.workspaces) || parsed.workspaces.length === 0) {
          const seeded = createSeededWorkspaceBucket(nowIso);
          seeded.name = parsed.merchantName || seeded.name;
          seeded.currency = parsed.currency || seeded.currency;
          seeded.sourceLabel = parsed.sourceLabel || seeded.sourceLabel;
          seeded.records = parsed.records;
          seeded.taskOverrides = parsed.taskOverrides || {};
          seeded.learningHistory = parsed.learningHistory || INITIAL_LEARNING_HISTORY;
          seeded.feedSlots = parsed.feedSlots;
          seeded.recommendationLedger = parsed.recommendationLedger;
          parsed.workspaces = [seeded];
          parsed.activeWorkspaceId = seeded.id;
        } else {
          parsed.workspaces = parsed.workspaces.map((ws) => ({
            ...ws,
            records: normalizeRecords(ws.records || []),
          }));
          if (!parsed.activeWorkspaceId) {
            parsed.activeWorkspaceId = parsed.workspaces[0].id;
          }
          syncRootFromWorkspace(parsed);
        }
        return parsed;
      }
    }
  } catch (err) {
    console.warn('Could not read persisted ops DB, reinitializing:', err);
  }
  const initial = createInitialDb();
  saveDb(initial);
  return initial;
}

function saveDb(db: PersistedOpsDatabase): void {
  try {
    syncWorkspaceFromRoot(db);
    const dbPath = getDbPath();
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmpPath = `${dbPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(db, null, 2), 'utf-8');
    fs.renameSync(tmpPath, dbPath);
  } catch (err) {
    console.warn('Failed to persist ops DB:', err);
  }
}

function getCallerMembership(
  workspace: WorkspaceBucket,
  callerEmail?: string,
): TeamMemberRecord | undefined {
  if (!callerEmail) return undefined;
  return workspace.teamMembers.find(
    (m) => m.email.toLowerCase() === callerEmail.toLowerCase() && m.status === 'active',
  );
}

function buildSaaSState(
  db: PersistedOpsDatabase,
  callerEmail?: string,
  auditLimit = 50,
  auditOffset = 0,
): SaaSWorkspaceState {
  const active = getActiveWorkspace(db);
  const effectiveEmail = callerEmail || db.currentUser.email;
  const currentUserMember =
    active.teamMembers.find(
      (m) => m.email.toLowerCase() === effectiveEmail.toLowerCase(),
    ) ?? active.teamMembers[0];
  const currentRole: TeamRole = currentUserMember?.role ?? 'Executive';
  const hasUploads = Object.values(active.feedSlots).some((s) => s.status === 'uploaded');
  const safeLimit = Math.min(200, Math.max(1, auditLimit));
  const safeOffset = Math.max(0, auditOffset);

  return {
    workspace: {
      id: active.id,
      name: active.name,
      currency: active.currency,
      createdAt: active.createdAt,
      ownerName: active.ownerName,
      ownerEmail: active.ownerEmail,
      role: currentRole,
      hasUploads,
    },
    workspaces: db.workspaces
      .filter((ws) =>
        ws.teamMembers.some(
          (m) => m.email.toLowerCase() === effectiveEmail.toLowerCase() && m.status === 'active',
        ),
      )
      .map((ws) => {
        const mem = ws.teamMembers.find(
          (m) => m.email.toLowerCase() === effectiveEmail.toLowerCase(),
        );
        return {
          id: ws.id,
          name: ws.name,
          currency: ws.currency,
          createdAt: ws.createdAt,
          ownerName: ws.ownerName,
          ownerEmail: ws.ownerEmail,
          role: mem?.role ?? 'Executive',
          hasUploads: Object.values(ws.feedSlots).some((s) => s.status === 'uploaded'),
        };
      }),
    currentUser: {
      id: currentUserMember?.userId ?? db.currentUser.id,
      name: currentUserMember?.name ?? db.currentUser.name,
      email: effectiveEmail,
      role: currentRole,
      notificationPreferences: db.currentUser.notificationPreferences,
    },
    teamMembers: active.teamMembers,
    pendingInvites: active.pendingInvites.filter((i) => i.status === 'pending'),
    auditLogs: active.auditLogs.slice(safeOffset, safeOffset + safeLimit),
    totalAuditLogs: active.auditLogs.length,
    onboarding: {
      ...active.onboarding,
      firstExportUploaded: active.onboarding.firstExportUploaded || hasUploads,
      analysisGenerated: active.onboarding.analysisGenerated || active.records.length > 0,
    },
  };
}

function buildAndPersistSnapshot(
  db: PersistedOpsDatabase,
  options: { autoVerify?: boolean; reopenRegressions?: boolean } = {},
): WarRoomSnapshot {
  const { autoVerify = false, reopenRegressions = false } = options;
  const nowIso = new Date().toISOString();

  // If fresh exports were uploaded, reopen any previously resolved/verified issues whose underlying condition still exists in live export
  if (reopenRegressions) {
    const rawSnapshot = buildWarRoomSnapshot(db.records, {
      merchantName: db.merchantName,
      currency: db.currency,
      sourceLabel: db.sourceLabel,
      taskOverrides: {},
      learningHistory: db.learningHistory,
      feedSlots: db.feedSlots,
      recommendationLedger: {},
    });

    let reopenedAny = false;
    const reopenedTaskIds = new Set<string>();
    for (const dec of rawSnapshot.decisions) {
      const taskId = `TSK-${dec.id.replace(/^DEC-/, '')}`;
      const existingTask = db.taskOverrides[taskId];
      if (existingTask?.status === 'Resolved') {
        db.taskOverrides[taskId] = {
          ...existingTask,
          status: 'Open',
          resolvedAt: undefined,
        };
        reopenedTaskIds.add(taskId);
        reopenedAny = true;
      }
      const existingLedger = db.recommendationLedger[dec.id];
      if (
        existingLedger &&
        (existingLedger.status === 'verified' || existingLedger.status === 'implemented')
      ) {
        db.recommendationLedger[dec.id] = {
          ...existingLedger,
          status: 'presented',
          implementedAt: undefined,
          verifiedAt: undefined,
          lastUpdatedAt: nowIso,
          issueValidationStatus: undefined,
          issueValidationDetail: 'Reopened: condition still active in newly uploaded marketplace export.',
        };
        reopenedTaskIds.add(taskId);
        reopenedAny = true;
      }
    }
    if (reopenedTaskIds.size > 0) {
      db.learningHistory = db.learningHistory.map((lrn) =>
        reopenedTaskIds.has(lrn.taskId) && lrn.status !== 'superseded'
          ? {
              ...lrn,
              status: 'superseded',
              supersededAt: nowIso,
              supersededReason:
                'Superseded: underlying issue reappeared in subsequent marketplace export.',
            }
          : lrn,
      );
    }
    if (reopenedAny) {
      saveDb(db);
    }
  }

  let snapshot = buildWarRoomSnapshot(db.records, {
    merchantName: db.merchantName,
    currency: db.currency,
    sourceLabel: db.sourceLabel,
    taskOverrides: db.taskOverrides,
    learningHistory: db.learningHistory,
    feedSlots: db.feedSlots,
    recommendationLedger: db.recommendationLedger,
  });

  const ledgerMap: Record<string, RecommendationLifecycleRecord> = {};
  for (const entry of snapshot.recommendationLedger) {
    ledgerMap[entry.decisionId] = entry;
  }

  let updatedLedger = syncRecommendationLedger(ledgerMap, snapshot.decisions, nowIso);
  if (autoVerify) {
    updatedLedger = autoVerifyImplementedRecommendations(
      updatedLedger,
      snapshot.decisions,
      db.records,
      nowIso,
      db.taskOverrides,
    );
  }

  const prevCount = Object.keys(db.recommendationLedger).length;
  db.recommendationLedger = updatedLedger;

  if (autoVerify || Object.keys(updatedLedger).length !== prevCount) {
    snapshot = buildWarRoomSnapshot(db.records, {
      merchantName: db.merchantName,
      currency: db.currency,
      sourceLabel: db.sourceLabel,
      taskOverrides: db.taskOverrides,
      learningHistory: db.learningHistory,
      feedSlots: db.feedSlots,
      recommendationLedger: db.recommendationLedger,
    });
    saveDb(db);
  }

  return snapshot;
}

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY' || apiKey.trim() === '') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export function createApp(options?: {
  rateLimits?: { auth?: number; ops?: number; director?: number };
}) {
  const app = express();
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });
  app.use(express.json({ limit: '52mb' }));

  const authRateLimiter = createRateLimiter(options?.rateLimits?.auth ?? 60, 60_000);
  const opsRateLimiter = createRateLimiter(options?.rateLimits?.ops ?? 180, 60_000);
  const directorRateLimiter = createRateLimiter(options?.rateLimits?.director ?? 40, 60_000);
  app.use('/api/saas/auth', authRateLimiter);

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      geminiConfigured: Boolean(
        process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY',
      ),
    });
  });

  // ============================================================================
  // EXPRESS LOCAL SESSION AUTHENTICATION (FAIL-CLOSED BEARER TOKEN)
  // ============================================================================

  app.get('/api/saas/auth/status', (req: AuthenticatedRequest, res: Response) => {
    const db = loadDb();
    const secret = getSessionSecret(db);
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const payload = token ? verifySessionToken(token, secret) : null;
    res.json({
      initialized: Boolean(db.authPasswordHash),
      authenticated: Boolean(payload),
      currentUser: payload
        ? { id: payload.sub, name: payload.name, email: payload.email }
        : undefined,
    });
  });

  app.post('/api/saas/auth/setup', (req, res) => {
    const db = loadDb();
    if (db.authPasswordHash) {
      res.status(409).json({ error: 'Workspace operator credentials are already initialized. Please sign in.' });
      return;
    }

    const { email, name, password } = req.body as {
      email?: string;
      name?: string;
      password?: string;
    };
    const cleanEmail = String(email ?? '').trim().toLowerCase();
    const cleanPassword = String(password ?? '');
    const cleanName = String(name ?? 'Workspace Owner').trim().slice(0, 120) || 'Workspace Owner';

    if (!isValidEmail(cleanEmail)) {
      res.status(400).json({ error: 'Please provide a valid email address.' });
      return;
    }
    if (cleanPassword.length < 8) {
      res.status(400).json({ error: 'Password must be at least 8 characters long.' });
      return;
    }

    const salt = crypto.randomBytes(16).toString('hex');
    db.authSalt = salt;
    db.authPasswordHash = hashPassword(cleanPassword, salt);
    db.currentUser.email = cleanEmail;
    db.currentUser.name = cleanName;

    const active = getActiveWorkspace(db);
    const ownerMem = active.teamMembers.find((m) => m.role === 'Owner');
    if (ownerMem) {
      ownerMem.email = cleanEmail;
      ownerMem.name = cleanName;
      ownerMem.lastActiveAt = new Date().toISOString();
    }
    active.ownerEmail = cleanEmail;
    active.ownerName = cleanName;

    const secret = getSessionSecret(db);
    saveDb(db);
    const token = issueSessionToken({ id: db.currentUser.id, email: cleanEmail, name: cleanName }, secret);
    res.json({
      token,
      user: { id: db.currentUser.id, name: cleanName, email: cleanEmail },
      saasState: buildSaaSState(db, cleanEmail),
    });
  });

  app.post('/api/saas/auth/login', (req, res) => {
    const db = loadDb();
    if (!db.authPasswordHash || !db.authSalt) {
      res.status(400).json({ error: 'Account credentials have not been initialized yet.' });
      return;
    }

    const { email, password } = req.body as { email?: string; password?: string };
    const cleanEmail = String(email ?? '').trim().toLowerCase();
    const cleanPassword = String(password ?? '');

    if (!isValidEmail(cleanEmail) || !cleanPassword) {
      res.status(400).json({ error: 'Email and password are required.' });
      return;
    }

    if (!verifyPassword(cleanPassword, db.authSalt, db.authPasswordHash)) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    const active = getActiveWorkspace(db);
    const matchingMember =
      active.teamMembers.find((m) => m.email.toLowerCase() === cleanEmail) ??
      db.workspaces.flatMap((w) => w.teamMembers).find((m) => m.email.toLowerCase() === cleanEmail);

    const isPrimaryUser = db.currentUser.email.toLowerCase() === cleanEmail;
    if (!isPrimaryUser && !matchingMember) {
      res.status(403).json({ error: 'Access denied: user is not a member of this workspace.' });
      return;
    }
    if (matchingMember && matchingMember.status === 'suspended') {
      res.status(403).json({ error: 'Your workspace access has been suspended.' });
      return;
    }

    const userId = matchingMember?.userId ?? db.currentUser.id;
    const userName = matchingMember?.name ?? db.currentUser.name;
    if (matchingMember) {
      matchingMember.lastActiveAt = new Date().toISOString();
      saveDb(db);
    }

    const secret = getSessionSecret(db);
    const token = issueSessionToken({ id: userId, email: cleanEmail, name: userName }, secret);
    res.json({
      token,
      user: { id: userId, name: userName, email: cleanEmail },
      saasState: buildSaaSState(db, cleanEmail),
    });
  });

  app.post('/api/saas/auth/logout', (req, res) => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (token) {
      const db = loadDb();
      const payload = verifySessionToken(token, getSessionSecret(db));
      if (payload?.jti) {
        revokeToken(payload.jti, payload.exp);
      }
    }
    res.json({ ok: true });
  });

  const requireAuth = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) {
      res.status(401).json({ error: 'Authentication required. Missing Bearer token.' });
      return;
    }

    const db = loadDb();
    const payload = verifySessionToken(token, getSessionSecret(db));
    if (!payload) {
      res.status(401).json({ error: 'Session invalid or expired. Please sign in again.' });
      return;
    }

    req.authUser = payload;
    next();
  };

  const requireActiveWorkspaceMember = (allowedRoles?: TeamRole[]) => {
    return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      const callerEmail = req.authUser?.email;
      if (!callerEmail) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }
      const db = loadDb();
      const active = getActiveWorkspace(db);
      const member = getCallerMembership(active, callerEmail);
      if (!member) {
        res.status(403).json({ error: 'Forbidden: active workspace membership required.' });
        return;
      }
      if (allowedRoles && !allowedRoles.includes(member.role)) {
        res.status(403).json({
          error: `Forbidden: requires role ${allowedRoles.join(' or ')} (your role: ${member.role}).`,
        });
        return;
      }
      next();
    };
  };

  app.use('/api/saas', (req, res, next) => {
    if (req.path.startsWith('/auth/')) return next();
    return requireAuth(req as AuthenticatedRequest, res, next);
  });
  app.use('/api/ops', opsRateLimiter, requireAuth);
  app.use('/api/director', directorRateLimiter, requireAuth);

  // ============================================================================
  // SAAS WORKSPACE, TEAM COLLABORATION & ONBOARDING ROUTES (AUTHENTICATED + RBAC)
  // ============================================================================

  app.get('/api/saas/state', requireActiveWorkspaceMember(), (req: AuthenticatedRequest, res) => {
    const db = loadDb();
    const auditLimit = Number(req.query.auditLimit ?? 50);
    const auditOffset = Number(req.query.auditOffset ?? 0);
    res.json({ saasState: buildSaaSState(db, req.authUser?.email, auditLimit, auditOffset) });
  });

  app.post('/api/saas/workspaces', (req: AuthenticatedRequest, res) => {
    const callerEmail = req.authUser!.email;
    const callerName = req.authUser!.name;
    const { name, currency = 'ZAR' } = req.body as {
      name?: string;
      currency?: CurrencyCode;
    };
    const cleanName = String(name ?? '').trim();
    if (cleanName.length < 2) {
      res.status(400).json({ error: 'Workspace name must be at least 2 characters.' });
      return;
    }
    const validCurrency: CurrencyCode = ['ZAR', 'USD', 'EUR', 'GBP'].includes(currency)
      ? currency
      : 'ZAR';

    const db = loadDb();
    const nowIso = new Date().toISOString();
    const newId = `ws-${Date.now()}`;
    const newWorkspace: WorkspaceBucket = {
      id: newId,
      name: cleanName,
      currency: validCurrency,
      sourceLabel: 'New Workspace (Awaiting Marketplace Exports)',
      createdAt: nowIso,
      ownerName: callerName,
      ownerEmail: callerEmail,
      records: [],
      taskOverrides: {},
      learningHistory: [],
      feedSlots: createDefaultFeedSlotStates([], false),
      recommendationLedger: {},
      teamMembers: [
        {
          id: `mem-owner-${Date.now()}`,
          userId: req.authUser!.sub,
          name: callerName,
          email: callerEmail,
          role: 'Owner',
          status: 'active',
          lastActiveAt: nowIso,
          createdAt: nowIso,
        },
      ],
      pendingInvites: [],
      auditLogs: [
        {
          id: `aud-${Date.now()}`,
          actorEmail: callerEmail,
          actionType: 'workspace_created',
          details: `Created workspace ${cleanName} (${validCurrency})`,
          createdAt: nowIso,
        },
      ],
      onboarding: {
        workspaceCreated: true,
        selectedMarketplace: null,
        firstExportUploaded: false,
        analysisGenerated: false,
        tasksReviewed: false,
        checklistDismissed: false,
        showMarketplaceSetupModal: true,
      },
    };

    db.workspaces = [newWorkspace, ...db.workspaces];
    db.activeWorkspaceId = newId;
    syncRootFromWorkspace(db);
    saveDb(db);

    const snapshot = buildAndPersistSnapshot(db);
    res.json({ saasState: buildSaaSState(db, callerEmail), snapshot });
  });

  app.post('/api/saas/workspaces/switch', (req: AuthenticatedRequest, res) => {
    const callerEmail = req.authUser!.email;
    const { workspaceId } = req.body as { workspaceId?: string };
    const db = loadDb();
    const target = db.workspaces.find((w) => w.id === workspaceId);
    if (!target) {
      res.status(404).json({ error: 'Workspace not found.' });
      return;
    }
    if (!getCallerMembership(target, callerEmail)) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this workspace.' });
      return;
    }
    db.activeWorkspaceId = target.id;
    syncRootFromWorkspace(db);
    saveDb(db);

    const snapshot = buildAndPersistSnapshot(db);
    res.json({ saasState: buildSaaSState(db, callerEmail), snapshot });
  });

  app.patch(
    '/api/saas/workspaces/current',
    requireActiveWorkspaceMember(['Owner', 'Admin']),
    (req: AuthenticatedRequest, res) => {
      const callerEmail = req.authUser!.email;
      const body = (req.body ?? {}) as Record<string, unknown>;
      if ('ownerEmail' in body || 'ownerName' in body || 'ownerUserId' in body || 'owner_user_id' in body) {
        res.status(403).json({
          error: 'Workspace ownership cannot be modified directly. Use the explicit Transfer Ownership workflow.',
        });
        return;
      }
      const { name, currency } = body as { name?: string; currency?: CurrencyCode };
      const db = loadDb();
      const active = getActiveWorkspace(db);
      const changes: string[] = [];

      if (typeof name === 'string') {
        const cleanName = name.trim();
        if (cleanName.length < 2) {
          res.status(400).json({ error: 'Workspace name must be at least 2 characters.' });
          return;
        }
        if (cleanName !== active.name) {
          active.name = cleanName;
          db.merchantName = cleanName;
          changes.push(`name to "${cleanName}"`);
        }
      }

      if (currency && ['ZAR', 'USD', 'EUR', 'GBP'].includes(currency) && currency !== active.currency) {
        active.currency = currency;
        db.currency = currency;
        changes.push(`currency to ${currency}`);
      }

      if (changes.length > 0) {
        active.auditLogs.unshift({
          id: `aud-${Date.now()}`,
          actorEmail: callerEmail,
          actionType: 'workspace_updated',
          details: `Updated workspace ${changes.join(' and ')}`,
          createdAt: new Date().toISOString(),
        });
      }

      saveDb(db);
      const snapshot = buildAndPersistSnapshot(db);
      res.json({ saasState: buildSaaSState(db, callerEmail), snapshot });
    },
  );

  app.post(
    '/api/saas/workspaces/transfer-ownership',
    requireActiveWorkspaceMember(['Owner']),
    (req: AuthenticatedRequest, res) => {
      const callerEmail = req.authUser!.email;
      const { newOwnerMemberId } = req.body as { newOwnerMemberId?: string };
      if (!newOwnerMemberId || typeof newOwnerMemberId !== 'string') {
        res.status(400).json({ error: 'newOwnerMemberId is required.' });
        return;
      }

      const db = loadDb();
      const active = getActiveWorkspace(db);
      const caller = getCallerMembership(active, callerEmail);
      if (!caller || caller.role !== 'Owner') {
        res.status(403).json({ error: 'Only an active Workspace Owner can transfer ownership.' });
        return;
      }

      const target = active.teamMembers.find((m) => m.id === newOwnerMemberId);
      if (!target) {
        res.status(404).json({ error: 'Target team member not found in this workspace.' });
        return;
      }
      if (target.status !== 'active') {
        res.status(400).json({ error: 'Ownership can only be transferred to an active team member.' });
        return;
      }
      if (target.id === caller.id || target.role === 'Owner') {
        res.status(400).json({ error: 'Target member is already a Workspace Owner.' });
        return;
      }

      const nowIso = new Date().toISOString();
      caller.role = 'Admin';
      target.role = 'Owner';
      active.ownerEmail = target.email;
      active.ownerName = target.name;
      active.auditLogs.unshift({
        id: `aud-${Date.now()}`,
        actorEmail: callerEmail,
        actionType: 'ownership_transferred',
        targetEmail: target.email,
        details: `Transferred workspace ownership from ${caller.email} to ${target.email}`,
        createdAt: nowIso,
      });

      saveDb(db);
      res.json({ saasState: buildSaaSState(db, callerEmail) });
    },
  );

  app.post(
    '/api/saas/team/invite',
    requireActiveWorkspaceMember(['Owner', 'Admin']),
    (req: AuthenticatedRequest, res) => {
      const callerEmail = req.authUser!.email;
      const { email, role } = req.body as { email?: string; role?: TeamRole };
      const cleanEmail = String(email ?? '').trim().toLowerCase();
      if (!isValidEmail(cleanEmail)) {
        res.status(400).json({ error: 'Please enter a valid email address.' });
        return;
      }
      if (!role || !VALID_TEAM_ROLES.includes(role)) {
        res.status(400).json({ error: 'Please select a valid team role.' });
        return;
      }

      const db = loadDb();
      const active = getActiveWorkspace(db);
      const caller = getCallerMembership(active, callerEmail);
      if (role === 'Owner' && caller?.role !== 'Owner') {
        res.status(403).json({ error: 'Forbidden: only a Workspace Owner can invite another Owner.' });
        return;
      }

      const existingMember = active.teamMembers.find(
        (m) => m.email.toLowerCase() === cleanEmail,
      );
      if (existingMember) {
        res.status(409).json({
          error:
            existingMember.status === 'suspended'
              ? `Cannot invite suspended member ${cleanEmail}; reactivate or remove them from Team Members instead.`
              : `${cleanEmail} is already a member of this workspace.`,
        });
        return;
      }

      const nowIso = new Date().toISOString();
      active.pendingInvites = active.pendingInvites.filter(
        (inv) => !(inv.email.toLowerCase() === cleanEmail && inv.status === 'pending'),
      );

      active.pendingInvites.unshift({
        id: `inv-${Date.now()}`,
        email: cleanEmail,
        role,
        status: 'pending',
        invitedByEmail: callerEmail,
        invitedAt: nowIso,
      });

      active.auditLogs.unshift({
        id: `aud-${Date.now()}`,
        actorEmail: callerEmail,
        actionType: 'user_invited',
        targetEmail: cleanEmail,
        details: `Invited ${cleanEmail} with role ${role}`,
        createdAt: nowIso,
      });

      saveDb(db);
      res.json({ saasState: buildSaaSState(db, callerEmail) });
    },
  );

  app.post(
    '/api/saas/team/invites/:inviteId/resend',
    requireActiveWorkspaceMember(['Owner', 'Admin']),
    (req: AuthenticatedRequest, res) => {
      const callerEmail = req.authUser!.email;
      const { inviteId } = req.params;
      const db = loadDb();
      const active = getActiveWorkspace(db);
      const invite = active.pendingInvites.find((i) => i.id === inviteId && i.status === 'pending');
      if (!invite) {
        res.status(404).json({ error: 'Pending invitation not found.' });
        return;
      }

      const nowIso = new Date().toISOString();
      invite.invitedAt = nowIso;
      active.auditLogs.unshift({
        id: `aud-${Date.now()}`,
        actorEmail: callerEmail,
        actionType: 'invite_resent',
        targetEmail: invite.email,
        details: `Resent ${invite.role} invitation to ${invite.email}`,
        createdAt: nowIso,
      });

      saveDb(db);
      res.json({ saasState: buildSaaSState(db, callerEmail) });
    },
  );

  app.delete(
    '/api/saas/team/invites/:inviteId',
    requireActiveWorkspaceMember(['Owner', 'Admin']),
    (req: AuthenticatedRequest, res) => {
      const callerEmail = req.authUser!.email;
      const { inviteId } = req.params;
      const db = loadDb();
      const active = getActiveWorkspace(db);
      const invite = active.pendingInvites.find((i) => i.id === inviteId);
      if (!invite) {
        res.status(404).json({ error: 'Invitation not found.' });
        return;
      }

      invite.status = 'cancelled';
      active.auditLogs.unshift({
        id: `aud-${Date.now()}`,
        actorEmail: callerEmail,
        actionType: 'invite_cancelled',
        targetEmail: invite.email,
        details: `Cancelled pending invitation for ${invite.email}`,
        createdAt: new Date().toISOString(),
      });

      saveDb(db);
      res.json({ saasState: buildSaaSState(db, callerEmail) });
    },
  );

  app.patch(
    '/api/saas/team/members/:memberId',
    requireActiveWorkspaceMember(['Owner', 'Admin']),
    (req: AuthenticatedRequest, res) => {
      const callerEmail = req.authUser!.email;
      const { memberId } = req.params;
      const { role, status } = req.body as {
        role?: TeamRole;
        status?: 'active' | 'suspended';
      };

      const db = loadDb();
      const active = getActiveWorkspace(db);
      const caller = getCallerMembership(active, callerEmail);
      const member = active.teamMembers.find((m) => m.id === memberId);
      if (!member) {
        res.status(404).json({ error: 'Team member not found.' });
        return;
      }

      // Admin cannot modify or privilege-escalate Owner accounts
      if (caller?.role !== 'Owner') {
        if (member.role === 'Owner') {
          res.status(403).json({ error: 'Forbidden: Admins cannot modify a Workspace Owner.' });
          return;
        }
        if (role === 'Owner') {
          res.status(403).json({ error: 'Forbidden: Admins cannot promote members to Owner.' });
          return;
        }
      }

      const nowIso = new Date().toISOString();
      if (role) {
        if (!VALID_TEAM_ROLES.includes(role)) {
          res.status(400).json({ error: 'Invalid role selected.' });
          return;
        }
        if (member.role === 'Owner' && role !== 'Owner') {
          const ownerCount = active.teamMembers.filter(
            (m) => m.role === 'Owner' && m.status === 'active',
          ).length;
          if (ownerCount <= 1) {
            res.status(400).json({ error: 'Workspace must retain at least one active Owner.' });
            return;
          }
        }
        if (member.role !== role) {
          const prevRole = member.role;
          member.role = role;
          active.auditLogs.unshift({
            id: `aud-${Date.now()}`,
            actorEmail: callerEmail,
            actionType: 'role_changed',
            targetEmail: member.email,
            details: `Changed ${member.email} role from ${prevRole} to ${role}`,
            createdAt: nowIso,
          });
        }
      }

      if (status && (status === 'active' || status === 'suspended')) {
        if (member.role === 'Owner' && status === 'suspended') {
          res.status(400).json({ error: 'Workspace Owner access cannot be suspended.' });
          return;
        }
        if (member.email.toLowerCase() === callerEmail.toLowerCase() && status === 'suspended') {
          res.status(400).json({ error: 'You cannot suspend your own account.' });
          return;
        }
        if (member.status !== status) {
          member.status = status;
          active.auditLogs.unshift({
            id: `aud-${Date.now() + 1}`,
            actorEmail: callerEmail,
            actionType: status === 'suspended' ? 'access_suspended' : 'access_reactivated',
            targetEmail: member.email,
            details:
              status === 'suspended'
                ? `Suspended workspace access for ${member.email}`
                : `Reactivated workspace access for ${member.email}`,
            createdAt: nowIso,
          });
        }
      }

      saveDb(db);
      res.json({ saasState: buildSaaSState(db, callerEmail) });
    },
  );

  app.delete(
    '/api/saas/team/members/:memberId',
    requireActiveWorkspaceMember(['Owner', 'Admin']),
    (req: AuthenticatedRequest, res) => {
      const callerEmail = req.authUser!.email;
      const { memberId } = req.params;
      const db = loadDb();
      const active = getActiveWorkspace(db);
      const caller = getCallerMembership(active, callerEmail);
      const member = active.teamMembers.find((m) => m.id === memberId);
      if (!member) {
        res.status(404).json({ error: 'Team member not found.' });
        return;
      }
      if (member.role === 'Owner') {
        if (caller?.role !== 'Owner') {
          res.status(403).json({ error: 'Forbidden: Admins cannot remove a Workspace Owner.' });
          return;
        }
        const activeOwners = active.teamMembers.filter(
          (m) => m.role === 'Owner' && m.status === 'active',
        ).length;
        if (activeOwners <= 1) {
          res.status(400).json({ error: 'The final active Workspace Owner cannot be removed.' });
          return;
        }
      }
      if (member.email.toLowerCase() === callerEmail.toLowerCase()) {
        res.status(400).json({ error: 'You cannot remove your own membership from here.' });
        return;
      }

      active.teamMembers = active.teamMembers.filter((m) => m.id !== memberId);
      active.auditLogs.unshift({
        id: `aud-${Date.now()}`,
        actorEmail: callerEmail,
        actionType: 'access_removed',
        targetEmail: member.email,
        details: `Removed ${member.email} (${member.role}) from workspace`,
        createdAt: new Date().toISOString(),
      });

      saveDb(db);
      res.json({ saasState: buildSaaSState(db, callerEmail) });
    },
  );

  app.patch('/api/saas/profile', requireActiveWorkspaceMember(), (req: AuthenticatedRequest, res) => {
    const callerEmail = req.authUser!.email;
    const { name, notificationPreferences } = req.body as {
      name?: string;
      notificationPreferences?: Partial<NotificationPreferences>;
    };
    const db = loadDb();
    if (typeof name === 'string' && name.trim().length >= 2) {
      const cleanName = name.trim().slice(0, 120);
      if (db.currentUser.email.toLowerCase() === callerEmail.toLowerCase()) {
        db.currentUser.name = cleanName;
      }
      for (const ws of db.workspaces) {
        for (const m of ws.teamMembers) {
          if (m.email.toLowerCase() === callerEmail.toLowerCase()) {
            m.name = cleanName;
          }
        }
        if (ws.ownerEmail.toLowerCase() === callerEmail.toLowerCase()) {
          ws.ownerName = cleanName;
        }
      }
    }
    if (notificationPreferences && typeof notificationPreferences === 'object') {
      db.currentUser.notificationPreferences = {
        ...db.currentUser.notificationPreferences,
        ...notificationPreferences,
      };
    }

    saveDb(db);
    res.json({ saasState: buildSaaSState(db, callerEmail) });
  });

  app.post(
    '/api/saas/onboarding',
    requireActiveWorkspaceMember(['Owner', 'Admin', 'Inventory Manager', 'Content Manager', 'Marketplace Manager']),
    (req: AuthenticatedRequest, res) => {
      const patch = req.body as Partial<OnboardingState>;
      const db = loadDb();
      const active = getActiveWorkspace(db);
      active.onboarding = {
        ...active.onboarding,
        ...patch,
      };
      saveDb(db);
      res.json({ saasState: buildSaaSState(db, req.authUser?.email) });
    },
  );

  // ============================================================================
  // EXISTING OPERATIONS EXECUTION ROUTES (ACTIVE WORKSPACE SCOPED + RBAC)
  // ============================================================================

  const WRITE_OPS_ROLES: TeamRole[] = [
    'Owner',
    'Admin',
    'Inventory Manager',
    'Content Manager',
    'Marketplace Manager',
  ];

  app.get('/api/ops/state', requireActiveWorkspaceMember(), (req, res) => {
    const db = loadDb();
    const snapshot = buildAndPersistSnapshot(db);
    const hasFilterOrPage =
      req.query.page !== undefined ||
      req.query.pageSize !== undefined ||
      req.query.channel !== undefined ||
      req.query.severity !== undefined ||
      req.query.category !== undefined ||
      req.query.search !== undefined;

    if (!hasFilterOrPage) {
      res.json({
        snapshot: {
          ...snapshot,
          pagination: {
            page: 1,
            pageSize: snapshot.decisions.length,
            totalDecisions: snapshot.decisions.length,
            totalTasks: snapshot.tasks.length,
          },
        },
      });
      return;
    }

    const channelFilter = typeof req.query.channel === 'string' && req.query.channel !== 'all' ? req.query.channel : null;
    const severityFilter = typeof req.query.severity === 'string' && req.query.severity !== 'all' ? req.query.severity : null;
    const categoryFilter = typeof req.query.category === 'string' && req.query.category !== 'all' ? req.query.category : null;
    const searchFilter = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';

    const filteredDecisions = snapshot.decisions.filter((d) => {
      if (channelFilter && d.channel !== channelFilter) return false;
      if (severityFilter && d.severity !== severityFilter) return false;
      if (categoryFilter && d.category !== categoryFilter) return false;
      if (
        searchFilter &&
        !d.sku.toLowerCase().includes(searchFilter) &&
        !d.productTitle.toLowerCase().includes(searchFilter) &&
        !d.issue.toLowerCase().includes(searchFilter)
      ) {
        return false;
      }
      return true;
    });

    const filteredTasks = snapshot.tasks.filter((t) => {
      if (channelFilter && t.platform !== channelFilter) return false;
      if (severityFilter && t.priority !== severityFilter) return false;
      if (categoryFilter && t.category !== categoryFilter) return false;
      if (
        searchFilter &&
        !t.sku.toLowerCase().includes(searchFilter) &&
        !t.productTitle.toLowerCase().includes(searchFilter) &&
        !t.issue.toLowerCase().includes(searchFilter)
      ) {
        return false;
      }
      return true;
    });

    const safePage = Math.max(1, Math.floor(Number(req.query.page ?? 1) || 1));
    const safePageSize = Math.min(200, Math.max(1, Math.floor(Number(req.query.pageSize ?? 50) || 50)));
    const offset = (safePage - 1) * safePageSize;

    res.json({
      snapshot: {
        ...snapshot,
        decisions: filteredDecisions.slice(offset, offset + safePageSize),
        tasks: filteredTasks.slice(offset, offset + safePageSize),
        pagination: {
          page: safePage,
          pageSize: safePageSize,
          totalDecisions: filteredDecisions.length,
          totalTasks: filteredTasks.length,
        },
      },
    });
  });

  // Merchant Feedback Loop: Accept, Reject (with reason), Mark Implemented, or Restore a recommendation
  app.post('/api/ops/recommendations/:decisionId/feedback', requireActiveWorkspaceMember(WRITE_OPS_ROLES), (req, res) => {
    const { decisionId } = req.params;
    const { outcome, rejectionReason, rejectionNote } = req.body as {
      outcome: 'accepted' | 'rejected' | 'implemented' | 'restore';
      rejectionReason?: RejectionReason;
      rejectionNote?: string;
    };

    if (!['accepted', 'rejected', 'implemented', 'restore'].includes(outcome)) {
      res.status(400).json({ error: 'Invalid recommendation feedback outcome.' });
      return;
    }

    if (
      outcome === 'rejected' &&
      (!rejectionReason || !(rejectionReason in REJECTION_REASON_LABELS))
    ) {
      res.status(400).json({ error: 'A valid rejection reason is required when rejecting a recommendation.' });
      return;
    }

    const db = loadDb();
    const currentSnapshot = buildAndPersistSnapshot(db);
    const matchingDecision =
      currentSnapshot.decisions.find((d) => d.id === decisionId) ||
      currentSnapshot.rejectedDecisions.find((d) => d.id === decisionId);
    const existingEntry = db.recommendationLedger[decisionId];

    if (!matchingDecision && !existingEntry) {
      res.status(404).json({ error: `Recommendation ${decisionId} not found.` });
      return;
    }

    const nowIso = new Date().toISOString();
    const taskId = `TSK-${decisionId.replace(/^DEC-/, '')}`;

    const baseEntry: RecommendationLifecycleRecord = existingEntry ?? {
      decisionId,
      sku: matchingDecision!.sku,
      productTitle: matchingDecision!.productTitle,
      channel: matchingDecision!.channel,
      category: matchingDecision!.category,
      actionType: matchingDecision!.actionType,
      issue: matchingDecision!.issue,
      status: 'presented',
      presentedAt: nowIso,
      lastUpdatedAt: nowIso,
      predictedMarginRisk14d: matchingDecision!.estimatedNetMarginRisk14d,
      predictedRecoverableMargin: matchingDecision!.estimatedRecoverableMargin,
      verifiedRevenueRecovered: 0,
    };

    if (outcome === 'accepted') {
      db.recommendationLedger[decisionId] = {
        ...baseEntry,
        status: baseEntry.status === 'verified' || baseEntry.status === 'implemented' ? baseEntry.status : 'accepted',
        acceptedAt: baseEntry.acceptedAt || nowIso,
        lastUpdatedAt: nowIso,
        rejectionReason: undefined,
        rejectionNote: undefined,
      };
      const prevTask = db.taskOverrides[taskId] || {};
      if (!prevTask.status || prevTask.status === 'Open') {
        db.taskOverrides[taskId] = { ...prevTask, status: 'In Progress' };
      }
    } else if (outcome === 'rejected') {
      db.recommendationLedger[decisionId] = {
        ...baseEntry,
        status: 'rejected',
        rejectedAt: nowIso,
        lastUpdatedAt: nowIso,
        rejectionReason,
        rejectionNote: rejectionNote?.trim() || undefined,
      };
      const prevTask = db.taskOverrides[taskId] || {};
      db.taskOverrides[taskId] = {
        ...prevTask,
        status: 'Cancelled',
        notes: rejectionNote?.trim()
          ? `Rejected (${REJECTION_REASON_LABELS[rejectionReason!]}): ${rejectionNote.trim()}`
          : `Rejected: ${REJECTION_REASON_LABELS[rejectionReason!]}`,
      };
    } else if (outcome === 'implemented') {
      db.recommendationLedger[decisionId] = {
        ...baseEntry,
        status: baseEntry.status === 'verified' ? 'verified' : 'implemented',
        acceptedAt: baseEntry.acceptedAt || nowIso,
        implementedAt: baseEntry.implementedAt || nowIso,
        lastUpdatedAt: nowIso,
      };
      const prevTask = db.taskOverrides[taskId] || {};
      db.taskOverrides[taskId] = { ...prevTask, status: 'In Progress' };
    } else if (outcome === 'restore') {
      db.recommendationLedger[decisionId] = {
        ...baseEntry,
        status: 'presented',
        rejectedAt: undefined,
        rejectionReason: undefined,
        rejectionNote: undefined,
        lastUpdatedAt: nowIso,
      };
      const prevTask = db.taskOverrides[taskId] || {};
      if (prevTask.status === 'Cancelled') {
        db.taskOverrides[taskId] = { ...prevTask, status: 'Open' };
      }
    }

    saveDb(db);
    const snapshot = buildAndPersistSnapshot(db);
    res.json({ snapshot });
  });

  // Revenue Recovered & Issue Resolution Validation endpoint
  app.post('/api/ops/recommendations/:decisionId/validate', requireActiveWorkspaceMember(WRITE_OPS_ROLES), (req, res) => {
    const { decisionId } = req.params;
    const { verifiedRevenueRecovered, validationNotes, issueResolvedConfirmed } = req.body as {
      verifiedRevenueRecovered: number;
      validationNotes?: string;
      issueResolvedConfirmed?: boolean;
    };

    if (typeof verifiedRevenueRecovered !== 'number' || verifiedRevenueRecovered < 0 || Number.isNaN(verifiedRevenueRecovered)) {
      res.status(400).json({ error: 'Verified revenue recovered must be a non-negative number.' });
      return;
    }

    const db = loadDb();
    const existingEntry = db.recommendationLedger[decisionId];
    if (!existingEntry) {
      res.status(404).json({ error: `Recommendation ${decisionId} not found in ledger.` });
      return;
    }

    const nowIso = new Date().toISOString();
    const rec = db.records.find(
      (r) => r.channel === existingEntry.channel && r.sku === existingEntry.sku,
    );
    const resolutionCheck = validateIssueResolution(
      rec,
      existingEntry.category,
      existingEntry.actionType,
      db.currency,
    );

    db.recommendationLedger[decisionId] = {
      ...existingEntry,
      status: 'verified',
      acceptedAt: existingEntry.acceptedAt || nowIso,
      implementedAt: existingEntry.implementedAt || nowIso,
      verifiedAt: nowIso,
      lastUpdatedAt: nowIso,
      verifiedRevenueRecovered: Math.round(verifiedRevenueRecovered),
      issueValidationStatus: issueResolvedConfirmed ? 'verified_fixed' : resolutionCheck.status,
      issueValidationDetail: issueResolvedConfirmed
        ? validationNotes?.trim() || resolutionCheck.detail
        : resolutionCheck.detail,
      validationNotes: validationNotes?.trim() || existingEntry.validationNotes,
    };

    const taskId = `TSK-${decisionId.replace(/^DEC-/, '')}`;
    db.learningHistory = db.learningHistory.map((lrn) =>
      lrn.taskId === taskId
        ? {
            ...lrn,
            recoveredRevenue: Math.round(verifiedRevenueRecovered),
            notes: validationNotes?.trim() || lrn.notes,
          }
        : lrn,
    );

    saveDb(db);
    const snapshot = buildAndPersistSnapshot(db);
    res.json({ snapshot });
  });

  // Update Task status, owner, playbook steps, notes, evidence, or resolve into Historical Learning Engine
  app.post('/api/ops/tasks/:taskId', requireActiveWorkspaceMember(WRITE_OPS_ROLES), (req, res) => {
    const { taskId } = req.params;
    const patch = req.body as TaskOverride & {
      resolutionHoursOverride?: number;
    };

    const db = loadDb();
    const currentSnapshot = buildAndPersistSnapshot(db);

    const targetTask = currentSnapshot.tasks.find((t) => t.taskId === taskId);
    if (!targetTask) {
      res.status(404).json({ error: `Task ${taskId} not found.` });
      return;
    }

    const prevOverride = db.taskOverrides[taskId] || {};
    const nextStatus = patch.status ?? prevOverride.status ?? targetTask.status;
    const nowIso = new Date().toISOString();

    const sanitizedPatch: Partial<TaskOverride> = {};
    if (patch.assignedTo !== undefined) sanitizedPatch.assignedTo = patch.assignedTo;
    if (patch.dueDate !== undefined) sanitizedPatch.dueDate = patch.dueDate;
    if (patch.notes !== undefined) sanitizedPatch.notes = patch.notes;
    if (patch.completedStepNumbers !== undefined) sanitizedPatch.completedStepNumbers = patch.completedStepNumbers;
    if (patch.evidenceFileName !== undefined) sanitizedPatch.evidenceFileName = patch.evidenceFileName;
    if (patch.evidenceSummary !== undefined) sanitizedPatch.evidenceSummary = patch.evidenceSummary;
    if (patch.recoveredRevenueActual !== undefined) sanitizedPatch.recoveredRevenueActual = patch.recoveredRevenueActual;

    const nextOverride: TaskOverride = {
      ...prevOverride,
      ...sanitizedPatch,
      status: nextStatus,
      resolvedAt: nextStatus === 'Resolved' ? nowIso : prevOverride.resolvedAt,
    };

    db.taskOverrides[taskId] = nextOverride;

    const active = getActiveWorkspace(db);
    active.onboarding.tasksReviewed = true;

    const decisionId = targetTask.decisionId;
    const ledgerEntry = db.recommendationLedger[decisionId];
    const allPlaybookStepsDone =
      Array.isArray(patch.completedStepNumbers) &&
      targetTask.playbook.steps.length > 0 &&
      patch.completedStepNumbers.length >= targetTask.playbook.steps.length;

    if (ledgerEntry) {
      if (nextStatus === 'In Progress' && ledgerEntry.status === 'presented') {
        db.recommendationLedger[decisionId] = {
          ...ledgerEntry,
          status: allPlaybookStepsDone ? 'implemented' : 'accepted',
          acceptedAt: ledgerEntry.acceptedAt || nowIso,
          implementedAt: allPlaybookStepsDone ? nowIso : ledgerEntry.implementedAt,
          lastUpdatedAt: nowIso,
        };
      } else if (allPlaybookStepsDone && nextStatus !== 'Resolved' && ledgerEntry.status !== 'verified') {
        db.recommendationLedger[decisionId] = {
          ...ledgerEntry,
          status: 'implemented',
          acceptedAt: ledgerEntry.acceptedAt || nowIso,
          implementedAt: ledgerEntry.implementedAt || nowIso,
          lastUpdatedAt: nowIso,
        };
      } else if (nextStatus === 'Cancelled') {
        db.recommendationLedger[decisionId] = {
          ...ledgerEntry,
          status: 'rejected',
          rejectedAt: nowIso,
          rejectionReason: ledgerEntry.rejectionReason || 'not_priority',
          lastUpdatedAt: nowIso,
        };
      }
    }

    if (nextStatus === 'Resolved' && targetTask.status !== 'Resolved') {
      db.records = applyExecutionFixToRecords(db.records, targetTask);

      const elapsedHours =
        patch.resolutionHoursOverride ??
        Math.max(
          2,
          Math.round((Date.now() - new Date(targetTask.createdAt).getTime()) / (1000 * 60 * 60)),
        );
      const timeLabel =
        elapsedHours >= 24 ? `${(elapsedHours / 24).toFixed(1)} Days` : `${elapsedHours} Hours`;

      const actualRecovered = Math.max(
        0,
        Math.round(patch.recoveredRevenueActual ?? targetTask.recoverableRevenue),
      );

      const updatedSkuRecord = db.records.find(
        (r) => r.channel === targetTask.platform && r.sku === targetTask.sku,
      );
      const resolutionValidation = validateIssueResolution(
        updatedSkuRecord,
        targetTask.category,
        targetTask.actionType ?? 'replenish_stock',
        db.currency,
      );

      if (db.recommendationLedger[decisionId]) {
        db.recommendationLedger[decisionId] = {
          ...db.recommendationLedger[decisionId],
          status: 'verified',
          acceptedAt: db.recommendationLedger[decisionId].acceptedAt || nowIso,
          implementedAt: db.recommendationLedger[decisionId].implementedAt || nowIso,
          verifiedAt: nowIso,
          lastUpdatedAt: nowIso,
          verifiedRevenueRecovered: actualRecovered,
          issueValidationStatus: resolutionValidation.status,
          issueValidationDetail: resolutionValidation.detail,
          validationNotes: nextOverride.notes || 'Resolved and validated in Resolution Center.',
        };
      }

      const learningEntry: LearningRecord = {
        id: `LRN-${Date.now()}`,
        taskId: targetTask.taskId,
        issueType: targetTask.issue,
        category: targetTask.category,
        marketplace: targetTask.platform,
        sku: targetTask.sku,
        productTitle: targetTask.productTitle,
        rootCause: targetTask.whyItHappened,
        actionTaken: targetTask.whatMustBeDone,
        assignedTeam: nextOverride.assignedTo ?? targetTask.assignedTo,
        timeToResolveHours: elapsedHours,
        timeToResolveLabel: timeLabel,
        revenueAtRisk: targetTask.revenueImpact,
        recoveredRevenue: actualRecovered,
        notes: nextOverride.notes || 'Fixed and verified in Resolution Center.',
        evidenceFileName: nextOverride.evidenceFileName,
        resolvedAt: nowIso,
      };

      db.learningHistory = [learningEntry, ...db.learningHistory];
    }

    saveDb(db);
    const snapshot = buildAndPersistSnapshot(db);
    res.json({ snapshot });
  });

  // Ingest CSV or JSON from Upload or Marketplace API Connector
  app.post('/api/ops/ingest', requireActiveWorkspaceMember(WRITE_OPS_ROLES), (req: AuthenticatedRequest, res) => {
    try {
      const payloadByteLength = Buffer.byteLength(JSON.stringify(req.body ?? {}), 'utf-8');
      if (payloadByteLength > MAX_UPLOAD_BYTES) {
        res.status(413).json({ error: 'Upload payload exceeds the 50MB limit.' });
        return;
      }
      const {
        format,
        payload,
        sourceOrigin = 'csv_upload',
        defaultChannel,
        sourceLabel,
        mergeWithExisting = false,
      } = req.body as {
        format: 'csv' | 'json';
        payload: string | Record<string, unknown>[];
        sourceOrigin?: 'csv_upload' | 'json_upload' | 'api_connector';
        defaultChannel?: ChannelId;
        sourceLabel?: string;
        mergeWithExisting?: boolean;
      };

      let rawRows: Record<string, unknown>[] = [];
      if (format === 'csv') {
        if (typeof payload !== 'string' || payload.trim().length === 0) {
          res.status(400).json({ error: 'CSV payload is empty.' });
          return;
        }
        rawRows = parseCsvText(payload);
      } else if (format === 'json') {
        if (Array.isArray(payload)) {
          rawRows = payload;
        } else if (typeof payload === 'string') {
          const parsed = JSON.parse(payload);
          rawRows = Array.isArray(parsed) ? parsed : [parsed];
        }
      }

      if (rawRows.length === 0) {
        res.status(400).json({
          error: 'No valid SKU rows found. Check headers (sku, title, channel, stock_on_hand, selling_price).',
        });
        return;
      }

      const unified = normalizePayloadToUnifiedRecords(rawRows, sourceOrigin, defaultChannel);
      const db = loadDb();

      if (mergeWithExisting) {
        const map = new Map<string, UnifiedSkuRecord>();
        for (const r of db.records) map.set(`${r.channel}::${r.sku}`, r);
        for (const r of unified) map.set(`${r.channel}::${r.sku}`, r);
        db.records = Array.from(map.values());
      } else {
        db.records = unified;
        db.taskOverrides = {};
      }

      db.sourceLabel =
        sourceLabel ||
        (sourceOrigin === 'api_connector' ? 'Marketplace API Sync' : 'Uploaded Merchant File');

      const touchedChannels = new Set(unified.map((r) => r.channel));
      const nowIso = new Date().toISOString();
      for (const slot of MARKETPLACE_FEED_SLOTS) {
        if (touchedChannels.has(slot.channel)) {
          const chCount = unified.filter((r) => r.channel === slot.channel).length;
          db.feedSlots[slot.slotId] = {
            slotId: slot.slotId,
            channel: slot.channel,
            status: 'uploaded',
            lastUploadedAt: nowIso,
            recordsImported: chCount,
            fileName: `${slot.slotId}.csv`,
          };
        }
      }

      const active = getActiveWorkspace(db);
      active.onboarding.firstExportUploaded = true;
      active.onboarding.analysisGenerated = true;
      active.onboarding.showMarketplaceSetupModal = false;

      saveDb(db);
      const snapshot = buildAndPersistSnapshot(db, {
        autoVerify: true,
        reopenRegressions: true,
      });

      res.json({
        snapshot,
        ingestedCount: unified.length,
        saasState: buildSaaSState(db, req.authUser?.email),
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to process uploaded merchant data.',
      });
    }
  });

  // Upload a specific export into a Marketplace Data Center slot
  app.post('/api/ops/data-centers/upload-slot', requireActiveWorkspaceMember(WRITE_OPS_ROLES), (req: AuthenticatedRequest, res) => {
    try {
      const payloadByteLength = Buffer.byteLength(JSON.stringify(req.body ?? {}), 'utf-8');
      if (payloadByteLength > MAX_UPLOAD_BYTES) {
        res.status(413).json({ error: 'Upload file exceeds the 50MB limit.' });
        return;
      }

      const {
        slotId,
        format,
        payload,
        fileName,
        sourceOrigin = 'csv_upload',
      } = req.body as {
        slotId: MarketplaceFeedSlotId;
        format: 'csv' | 'json';
        payload: string | Record<string, unknown>[];
        fileName?: string;
        sourceOrigin?: DataSourceOrigin;
      };

      const slotDef = getSlotDefinition(slotId);
      if (!slotDef) {
        res.status(400).json({ error: `Unknown Data Center upload slot: ${slotId}` });
        return;
      }

      let rawRows: Record<string, unknown>[] = [];
      if (format === 'csv') {
        if (typeof payload !== 'string' || payload.trim().length === 0) {
          res.status(400).json({ error: `${slotDef.title} CSV is empty.` });
          return;
        }
        rawRows = parseCsvText(payload);
      } else if (format === 'json') {
        if (Array.isArray(payload)) {
          rawRows = payload;
        } else if (typeof payload === 'string') {
          const parsed = JSON.parse(payload);
          rawRows = Array.isArray(parsed) ? parsed : [parsed];
        }
      }

      if (rawRows.length === 0) {
        res.status(400).json({
          error: `No valid rows parsed for ${slotDef.title}. Expected columns: ${slotDef.expectedColumns.join(', ')}.`,
        });
        return;
      }

      const db = loadDb();
      db.records = mergeSlotPayloadIntoRecords(db.records, rawRows, slotId, sourceOrigin);

      const nowIso = new Date().toISOString();
      db.feedSlots[slotId] = {
        slotId,
        channel: slotDef.channel,
        status: 'uploaded',
        lastUploadedAt: nowIso,
        recordsImported: rawRows.length,
        fileName: fileName || `${slotId}.${format}`,
      };
      db.sourceLabel = `${MARKETPLACE_COMMAND_CENTERS[slotDef.channel].name} Data Center (${slotDef.title.replace(/^Upload\s+/i, '')})`;

      const active = getActiveWorkspace(db);
      active.onboarding.selectedMarketplace = active.onboarding.selectedMarketplace ?? slotDef.channel;
      active.onboarding.firstExportUploaded = true;
      active.onboarding.analysisGenerated = true;
      active.onboarding.showMarketplaceSetupModal = false;

      saveDb(db);
      const snapshot = buildAndPersistSnapshot(db, {
        autoVerify: true,
        reopenRegressions: true,
      });

      res.json({
        snapshot,
        ingestedCount: rawRows.length,
        saasState: buildSaaSState(db, req.authUser?.email),
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to process marketplace export.',
      });
    }
  });

  // Clear a single upload slot or all slots for a marketplace (cleanly preserving sibling slot fields)
  app.post('/api/ops/data-centers/clear-slot', requireActiveWorkspaceMember(WRITE_OPS_ROLES), (req: AuthenticatedRequest, res) => {
    const { slotId, channel } = req.body as {
      slotId?: MarketplaceFeedSlotId;
      channel?: ChannelId;
    };
    if (!slotId && !channel) {
      res.status(400).json({ error: 'Either slotId or channel is required.' });
      return;
    }

    const db = loadDb();
    const active = getActiveWorkspace(db);
    const actorEmail = req.authUser!.email;

    if (slotId) {
      const def = getSlotDefinition(slotId);
      if (!def) {
        res.status(400).json({ error: `Unknown Data Center upload slot: ${slotId}` });
        return;
      }
      db.feedSlots[slotId] = {
        slotId,
        channel: def.channel,
        status: 'missing',
        lastUploadedAt: null,
        recordsImported: 0,
      };
      const remainingUploadedSlots = MARKETPLACE_FEED_SLOTS
        .filter((s) => s.channel === def.channel && s.slotId !== slotId && db.feedSlots[s.slotId]?.status === 'uploaded')
        .map((s) => s.slotId);
      db.records = clearSlotFieldsFromRecords(db.records, {
        channel: def.channel,
        slotId,
        remainingUploadedSlots,
      });
      active.auditLogs.unshift({
        id: `aud-${Date.now()}`,
        actorEmail,
        actionType: 'slot_cleared',
        details: `Cleared ${def.title} feed slot for ${MARKETPLACE_COMMAND_CENTERS[def.channel].name} without altering verified revenue`,
        createdAt: new Date().toISOString(),
      });
    } else if (channel) {
      if (!MARKETPLACE_COMMAND_CENTERS[channel]) {
        res.status(400).json({ error: `Unknown marketplace channel: ${channel}` });
        return;
      }
      for (const def of MARKETPLACE_FEED_SLOTS) {
        if (def.channel === channel) {
          db.feedSlots[def.slotId] = {
            slotId: def.slotId,
            channel: def.channel,
            status: 'missing',
            lastUploadedAt: null,
            recordsImported: 0,
          };
        }
      }
      db.records = clearSlotFieldsFromRecords(db.records, { channel });
      active.auditLogs.unshift({
        id: `aud-${Date.now()}`,
        actorEmail,
        actionType: 'slot_cleared',
        details: `Cleared all marketplace feed slots for ${MARKETPLACE_COMMAND_CENTERS[channel].name}`,
        createdAt: new Date().toISOString(),
      });
    }

    saveDb(db);
    const snapshot = buildAndPersistSnapshot(db);
    res.json({ snapshot, saasState: buildSaaSState(db, actorEmail) });
  });

  // Update currency preference
  app.post('/api/ops/currency', requireActiveWorkspaceMember(['Owner', 'Admin']), (req: AuthenticatedRequest, res) => {
    const { currency } = req.body as { currency: CurrencyCode };
    if (!['ZAR', 'USD', 'EUR', 'GBP'].includes(currency)) {
      res.status(400).json({ error: 'Unsupported currency.' });
      return;
    }
    const db = loadDb();
    db.currency = currency;
    saveDb(db);

    const snapshot = buildAndPersistSnapshot(db);
    res.json({ snapshot, saasState: buildSaaSState(db, req.authUser?.email) });
  });

  // Reset active workspace data cleanly (loads sample seed for primary or clears slots)
  app.post('/api/ops/reset', requireActiveWorkspaceMember(['Owner', 'Admin']), (req: AuthenticatedRequest, res) => {
    const db = loadDb();
    const active = getActiveWorkspace(db);
    if (active.id === 'ws-vanguard-primary') {
      const seeded = createSeededWorkspaceBucket(new Date().toISOString());
      db.records = seeded.records;
      db.taskOverrides = {};
      db.learningHistory = seeded.learningHistory;
      db.feedSlots = seeded.feedSlots;
      db.recommendationLedger = {};
      db.sourceLabel = seeded.sourceLabel;
    } else {
      db.records = DEFAULT_MERCHANT_RECORDS;
      db.taskOverrides = {};
      db.learningHistory = INITIAL_LEARNING_HISTORY;
      db.feedSlots = createDefaultFeedSlotStates(DEFAULT_MERCHANT_RECORDS, true);
      db.recommendationLedger = {};
      db.sourceLabel = 'Marketplace Data Centers (Synced Sample)';
      active.onboarding.firstExportUploaded = true;
      active.onboarding.analysisGenerated = true;
      active.onboarding.showMarketplaceSetupModal = false;
    }
    saveDb(db);
    const snapshot = buildAndPersistSnapshot(db);
    res.json({ snapshot, saasState: buildSaaSState(db, req.authUser?.email) });
  });

  function buildDeterministicDirectorAnswer(
    snapshot: WarRoomSnapshot,
    question: string,
    degradedReason: string,
  ): OperationsDirectorAnswer {
    const cur = snapshot.currency;
    const topDecisions = snapshot.decisions.slice(0, 4);
    const blockedCount = snapshot.dataCenters.reduce(
      (sum, dc) => sum + dc.blockedAnalysesCount,
      0,
    );

    const headlineDecision =
      topDecisions.length > 0
        ? `Prioritize ${topDecisions[0].sku} (${MARKETPLACE_COMMAND_CENTERS[topDecisions[0].channel].name}) — ${formatMoney(topDecisions[0].estimatedRecoverableMargin, cur)} 14d recoverable margin`
        : `${snapshot.merchantName}: No active commercial threats detected in current exports`;

    const directAnswerParts = [
      `Deterministic analysis from live workspace telemetry (${cur}): 14-day revenue at risk is ${formatMoney(snapshot.revenueAtRisk, cur)}, 14-day net margin risk is ${formatMoney(snapshot.netMarginRisk14d, cur)}, and recoverable margin is ${formatMoney(snapshot.revenueRecoverable, cur)} across ${snapshot.criticalIssuesCount} critical and ${snapshot.highIssuesCount} high-severity issues.`,
    ];
    if (blockedCount > 0) {
      directAnswerParts.push(
        `Note: ${blockedCount} marketplace diagnostic analyses are currently blocked pending required feed slot uploads.`,
      );
    }

    return {
      question,
      headlineDecision,
      directAnswer: directAnswerParts.join(' '),
      actionPlan: topDecisions.map((d, idx) => ({
        step: idx + 1,
        marketplace: MARKETPLACE_COMMAND_CENTERS[d.channel].name,
        action: `${d.sku}: ${d.whatMustBeDone}`,
        owner: d.whoShouldDoIt,
        expectedRecovery: formatMoney(d.estimatedRecoverableMargin, cur),
      })),
      generatedAt: new Date().toISOString(),
      sourceMode: 'deterministic',
      degradedMode: true,
      degradedReason,
    };
  }

  // Operations Director Q&A endpoint
  app.post('/api/director/ask', requireActiveWorkspaceMember(), async (req, res) => {
    const { question } = (req.body ?? {}) as { question?: string };
    if (!question || !question.trim()) {
      res.status(400).json({ error: 'Question is required.' });
      return;
    }

    const db = loadDb();
    const snapshot = buildAndPersistSnapshot(db);
    const cur = snapshot.currency;
    const ai = getGeminiClient();

    if (!ai) {
      res.json({
        answer: buildDeterministicDirectorAnswer(
          snapshot,
          question.trim(),
          'AI synthesis unavailable (GEMINI_API_KEY not configured). Showing deterministic live snapshot brief.',
        ),
      });
      return;
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 12000);
    try {
      const prompt = `You are employed as the Head of Ecommerce, Operations Director, Inventory Planner, Marketplace Specialist, and Commercial Manager for ${snapshot.merchantName}.

Live War Room State (Commercial Safety & Trust Engine — Reporting Currency: ${cur}):
- 14-Day Revenue At Risk (SKU-deduplicated): ${formatMoney(snapshot.revenueAtRisk, cur)}
- 14-Day Net Margin Risk (SKU-deduplicated): ${formatMoney(snapshot.netMarginRisk14d, cur)}
- 14-Day Recoverable Margin: ${formatMoney(snapshot.revenueRecoverable, cur)}
- Working Capital Trapped (>90d stock): ${formatMoney(snapshot.workingCapitalTrapped, cur)}
- Monthly Storage Fee Exposure (>150d stock): ${formatMoney(snapshot.storageFeeExposure, cur)}
- 14-Day Return Cost Exposure (>6% returns): ${formatMoney(snapshot.returnCostExposure, cur)}
- Critical Issues: ${snapshot.criticalIssuesCount} | High Issues: ${snapshot.highIssuesCount}
- Tasks Due Today: ${snapshot.tasksDueTodayCount} | Overdue Tasks: ${snapshot.overdueTasksCount}
- Verified Revenue Recovered This Month: ${formatMoney(snapshot.revenueRecoveredThisMonth, cur)}

Merchant Validation & Recommendation Accuracy:
- Presented: ${snapshot.recommendationAccuracy.totalPresented} | Accepted: ${snapshot.recommendationAccuracy.acceptedCount} | Rejected: ${snapshot.recommendationAccuracy.rejectedCount} | Implemented: ${snapshot.recommendationAccuracy.implementedCount} | Verified: ${snapshot.recommendationAccuracy.verifiedCount}
- Acceptance Rate: ${snapshot.recommendationAccuracy.acceptanceRatePct}% | Predicted-vs-Verified Recovery Accuracy: ${snapshot.recommendationAccuracy.revenueValidationAccuracyPct}%
- Industry Benchmarks: ${snapshot.recommendationAccuracy.benchmarks.map((b) => `${b.metric}: ${b.merchantValue} vs ${b.industryBenchmark} industry`).join('; ')}

Marketplace Data Center Readiness (Available vs Blocked Analyses):
${JSON.stringify(
  snapshot.dataCenters.map((dc) => ({
    marketplace: dc.name,
    readinessScore: `${dc.readinessScore}%`,
    missingRequiredFiles: dc.missingRequiredFiles,
    availableAnalyses: dc.analyses.filter((a) => a.status === 'available').map((a) => a.title),
    blockedAnalyses: dc.analyses
      .filter((a) => a.status === 'blocked')
      .map((a) => `${a.title} (${a.blockedReason})`),
  })),
  null,
  2,
)}

Top Open Decisions (Verified by Commercial Safety Layer):
${JSON.stringify(
  snapshot.decisions.slice(0, 6).map((d) => ({
    rank: d.priorityRank,
    sku: d.sku,
    product: d.productTitle,
    marketplace: MARKETPLACE_COMMAND_CENTERS[d.channel].name,
    issue: d.issue,
    rootCause: d.whyItHappened,
    action: d.whatMustBeDone,
    owner: d.whoShouldDoIt,
    marginRisk14d: d.estimatedNetMarginRisk14d,
    recoverableMargin: d.estimatedRecoverableMargin,
    confidence: d.confidenceScore,
    ruleTriggered: d.trustAudit.ruleTriggered,
    calculation: d.trustAudit.calculation,
  })),
  null,
  2,
)}

Merchant Question: "${question.trim().slice(0, 500)}"

Respond with commercially safe operational decisions, exact calculations, assigned owners, and ${cur} recovery targets—never recommend below-cost pricing, and warn if any analyses are blocked due to missing exports.`;

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          abortSignal: controller.signal,
          systemInstruction:
            'You are an internal Ecommerce Operations Director. Answer strictly with concrete decisions, owners, and expected revenue recovery grounded in the live data.',
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              headlineDecision: { type: Type.STRING },
              directAnswer: { type: Type.STRING },
              actionPlan: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    step: { type: Type.INTEGER },
                    marketplace: { type: Type.STRING },
                    action: { type: Type.STRING },
                    owner: { type: Type.STRING },
                    expectedRecovery: { type: Type.STRING },
                  },
                  required: ['step', 'marketplace', 'action', 'owner', 'expectedRecovery'],
                },
              },
            },
            required: ['headlineDecision', 'directAnswer', 'actionPlan'],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? '{}').trim()) as Omit<
        OperationsDirectorAnswer,
        'question' | 'generatedAt'
      >;

      res.json({
        answer: {
          question: question.trim(),
          ...parsed,
          generatedAt: new Date().toISOString(),
          sourceMode: 'ai',
          degradedMode: false,
        } satisfies OperationsDirectorAnswer,
      });
    } catch (err) {
      const isTimeout = err instanceof Error && err.name === 'AbortError';
      res.json({
        answer: buildDeterministicDirectorAnswer(
          snapshot,
          question.trim(),
          isTimeout
            ? 'AI synthesis timed out after 12 seconds. Showing deterministic live snapshot brief.'
            : 'AI synthesis temporarily unavailable. Showing deterministic live snapshot brief.',
        ),
      });
    } finally {
      clearTimeout(timeoutId);
    }
  });

  return app;
}

async function startServer() {
  const app = createApp();

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`EcomPilot Operations Execution Platform listening on http://0.0.0.0:${PORT}`);
  });
}

if (process.env.NODE_ENV !== 'test') {
  startServer();
}
