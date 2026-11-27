import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import {
  DEFAULT_MERCHANT_RECORDS,
  MARKETPLACE_COMMAND_CENTERS,
  normalizePayloadToUnifiedRecords,
  parseCsvText,
} from './src/engine/connectors.ts';
import {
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
const DB_PATH = path.join(DATA_DIR, 'ecompilot_ops_db.json');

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

function createSeededWorkspaceBucket(nowIso: string): WorkspaceBucket {
  const defaultId = 'ws-vanguard-primary';
  return {
    id: defaultId,
    name: 'Vanguard Omnichannel Retail',
    currency: 'ZAR',
    sourceLabel: 'Marketplace Data Centers (Synced)',
    createdAt: '2026-09-12T08:00:00.000Z',
    ownerName: 'Shepherd Zisper Phiri',
    ownerEmail: 'sheperdphiri88@gmail.com',
    records: DEFAULT_MERCHANT_RECORDS,
    taskOverrides: {},
    learningHistory: INITIAL_LEARNING_HISTORY,
    feedSlots: createDefaultFeedSlotStates(DEFAULT_MERCHANT_RECORDS, true),
    recommendationLedger: {},
    teamMembers: [
      {
        id: 'mem-owner-1',
        userId: 'usr-owner-1',
        name: 'Shepherd Zisper Phiri',
        email: 'sheperdphiri88@gmail.com',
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
        invitedByEmail: 'sheperdphiri88@gmail.com',
        invitedAt: new Date(Date.now() - 2 * 86400000).toISOString(),
      },
    ],
    auditLogs: [
      {
        id: 'aud-1',
        actorEmail: 'sheperdphiri88@gmail.com',
        actionType: 'user_invited',
        targetEmail: 'finance.director@vanguardretail.co.za',
        details: 'Invited finance.director@vanguardretail.co.za with role Executive',
        createdAt: new Date(Date.now() - 2 * 86400000).toISOString(),
      },
      {
        id: 'aud-2',
        actorEmail: 'sheperdphiri88@gmail.com',
        actionType: 'role_changed',
        targetEmail: 'anika.channels@vanguardretail.co.za',
        details: 'Changed anika.channels@vanguardretail.co.za role from Content Manager to Marketplace Manager',
        createdAt: new Date(Date.now() - 5 * 86400000).toISOString(),
      },
      {
        id: 'aud-3',
        actorEmail: 'sheperdphiri88@gmail.com',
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
    currentUser: {
      id: 'usr-owner-1',
      name: 'Shepherd Zisper Phiri',
      email: 'sheperdphiri88@gmail.com',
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
  try {
    if (fs.existsSync(DB_PATH)) {
      const raw = fs.readFileSync(DB_PATH, 'utf-8');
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
            name: 'Shepherd Zisper Phiri',
            email: 'sheperdphiri88@gmail.com',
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
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2), 'utf-8');
  } catch (err) {
    console.warn('Failed to persist ops DB:', err);
  }
}

function buildSaaSState(db: PersistedOpsDatabase): SaaSWorkspaceState {
  const active = getActiveWorkspace(db);
  const currentUserMember =
    active.teamMembers.find(
      (m) => m.email.toLowerCase() === db.currentUser.email.toLowerCase(),
    ) ?? active.teamMembers[0];
  const currentRole: TeamRole = currentUserMember?.role ?? 'Owner';
  const hasUploads = Object.values(active.feedSlots).some((s) => s.status === 'uploaded');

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
    workspaces: db.workspaces.map((ws) => {
      const mem = ws.teamMembers.find(
        (m) => m.email.toLowerCase() === db.currentUser.email.toLowerCase(),
      );
      return {
        id: ws.id,
        name: ws.name,
        currency: ws.currency,
        createdAt: ws.createdAt,
        ownerName: ws.ownerName,
        ownerEmail: ws.ownerEmail,
        role: mem?.role ?? 'Owner',
        hasUploads: Object.values(ws.feedSlots).some((s) => s.status === 'uploaded'),
      };
    }),
    currentUser: {
      id: db.currentUser.id,
      name: db.currentUser.name,
      email: db.currentUser.email,
      role: currentRole,
      notificationPreferences: db.currentUser.notificationPreferences,
    },
    teamMembers: active.teamMembers,
    pendingInvites: active.pendingInvites.filter((i) => i.status === 'pending'),
    auditLogs: active.auditLogs.slice(0, 50),
    onboarding: {
      ...active.onboarding,
      firstExportUploaded: active.onboarding.firstExportUploaded || hasUploads,
      analysisGenerated: active.onboarding.analysisGenerated || active.records.length > 0,
    },
  };
}

function buildAndPersistSnapshot(db: PersistedOpsDatabase, autoVerify = false): WarRoomSnapshot {
  const nowIso = new Date().toISOString();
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

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '8mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      geminiConfigured: Boolean(
        process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY',
      ),
    });
  });

  // ============================================================================
  // SAAS WORKSPACE, TEAM COLLABORATION & ONBOARDING ROUTES (PREVIEW ENGINE)
  // ============================================================================

  app.get('/api/saas/state', (_req, res) => {
    const db = loadDb();
    res.json({ saasState: buildSaaSState(db) });
  });

  app.post('/api/saas/workspaces', (req, res) => {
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
      ownerName: db.currentUser.name,
      ownerEmail: db.currentUser.email,
      records: [],
      taskOverrides: {},
      learningHistory: [],
      feedSlots: createDefaultFeedSlotStates([], false),
      recommendationLedger: {},
      teamMembers: [
        {
          id: `mem-owner-${Date.now()}`,
          userId: db.currentUser.id,
          name: db.currentUser.name,
          email: db.currentUser.email,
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
          actorEmail: db.currentUser.email,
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
    res.json({ saasState: buildSaaSState(db), snapshot });
  });

  app.post('/api/saas/workspaces/switch', (req, res) => {
    const { workspaceId } = req.body as { workspaceId?: string };
    const db = loadDb();
    const target = db.workspaces.find((w) => w.id === workspaceId);
    if (!target) {
      res.status(404).json({ error: 'Workspace not found.' });
      return;
    }
    db.activeWorkspaceId = target.id;
    syncRootFromWorkspace(db);
    saveDb(db);

    const snapshot = buildAndPersistSnapshot(db);
    res.json({ saasState: buildSaaSState(db), snapshot });
  });

  app.patch('/api/saas/workspaces/current', (req, res) => {
    const { name, currency } = req.body as { name?: string; currency?: CurrencyCode };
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
        actorEmail: db.currentUser.email,
        actionType: 'workspace_updated',
        details: `Updated workspace ${changes.join(' and ')}`,
        createdAt: new Date().toISOString(),
      });
    }

    saveDb(db);
    const snapshot = buildAndPersistSnapshot(db);
    res.json({ saasState: buildSaaSState(db), snapshot });
  });

  app.post('/api/saas/team/invite', (req, res) => {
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

    if (active.teamMembers.some((m) => m.email.toLowerCase() === cleanEmail)) {
      res.status(409).json({ error: `${cleanEmail} is already a member of this workspace.` });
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
      invitedByEmail: db.currentUser.email,
      invitedAt: nowIso,
    });

    active.auditLogs.unshift({
      id: `aud-${Date.now()}`,
      actorEmail: db.currentUser.email,
      actionType: 'user_invited',
      targetEmail: cleanEmail,
      details: `Invited ${cleanEmail} with role ${role}`,
      createdAt: nowIso,
    });

    saveDb(db);
    res.json({ saasState: buildSaaSState(db) });
  });

  app.post('/api/saas/team/invites/:inviteId/resend', (req, res) => {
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
      actorEmail: db.currentUser.email,
      actionType: 'invite_resent',
      targetEmail: invite.email,
      details: `Resent ${invite.role} invitation to ${invite.email}`,
      createdAt: nowIso,
    });

    saveDb(db);
    res.json({ saasState: buildSaaSState(db) });
  });

  app.delete('/api/saas/team/invites/:inviteId', (req, res) => {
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
      actorEmail: db.currentUser.email,
      actionType: 'invite_cancelled',
      targetEmail: invite.email,
      details: `Cancelled pending invitation for ${invite.email}`,
      createdAt: new Date().toISOString(),
    });

    saveDb(db);
    res.json({ saasState: buildSaaSState(db) });
  });

  app.patch('/api/saas/team/members/:memberId', (req, res) => {
    const { memberId } = req.params;
    const { role, status } = req.body as {
      role?: TeamRole;
      status?: 'active' | 'suspended';
    };

    const db = loadDb();
    const active = getActiveWorkspace(db);
    const member = active.teamMembers.find((m) => m.id === memberId);
    if (!member) {
      res.status(404).json({ error: 'Team member not found.' });
      return;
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
          actorEmail: db.currentUser.email,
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
      if (member.email.toLowerCase() === db.currentUser.email.toLowerCase() && status === 'suspended') {
        res.status(400).json({ error: 'You cannot suspend your own account.' });
        return;
      }
      if (member.status !== status) {
        member.status = status;
        active.auditLogs.unshift({
          id: `aud-${Date.now() + 1}`,
          actorEmail: db.currentUser.email,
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
    res.json({ saasState: buildSaaSState(db) });
  });

  app.delete('/api/saas/team/members/:memberId', (req, res) => {
    const { memberId } = req.params;
    const db = loadDb();
    const active = getActiveWorkspace(db);
    const member = active.teamMembers.find((m) => m.id === memberId);
    if (!member) {
      res.status(404).json({ error: 'Team member not found.' });
      return;
    }
    if (member.role === 'Owner') {
      res.status(400).json({ error: 'The Workspace Owner cannot be removed.' });
      return;
    }
    if (member.email.toLowerCase() === db.currentUser.email.toLowerCase()) {
      res.status(400).json({ error: 'You cannot remove your own membership from here.' });
      return;
    }

    active.teamMembers = active.teamMembers.filter((m) => m.id !== memberId);
    active.auditLogs.unshift({
      id: `aud-${Date.now()}`,
      actorEmail: db.currentUser.email,
      actionType: 'access_removed',
      targetEmail: member.email,
      details: `Removed ${member.email} (${member.role}) from workspace`,
      createdAt: new Date().toISOString(),
    });

    saveDb(db);
    res.json({ saasState: buildSaaSState(db) });
  });

  app.patch('/api/saas/profile', (req, res) => {
    const { name, notificationPreferences } = req.body as {
      name?: string;
      notificationPreferences?: Partial<NotificationPreferences>;
    };
    const db = loadDb();
    if (typeof name === 'string' && name.trim().length >= 2) {
      const cleanName = name.trim().slice(0, 120);
      db.currentUser.name = cleanName;
      for (const ws of db.workspaces) {
        for (const m of ws.teamMembers) {
          if (m.email.toLowerCase() === db.currentUser.email.toLowerCase()) {
            m.name = cleanName;
          }
        }
        if (ws.ownerEmail.toLowerCase() === db.currentUser.email.toLowerCase()) {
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
    res.json({ saasState: buildSaaSState(db) });
  });

  app.post('/api/saas/onboarding', (req, res) => {
    const patch = req.body as Partial<OnboardingState>;
    const db = loadDb();
    const active = getActiveWorkspace(db);
    active.onboarding = {
      ...active.onboarding,
      ...patch,
    };
    saveDb(db);
    res.json({ saasState: buildSaaSState(db) });
  });

  // ============================================================================
  // EXISTING OPERATIONS EXECUTION ROUTES (ACTIVE WORKSPACE SCOPED)
  // ============================================================================

  app.get('/api/ops/state', (_req, res) => {
    const db = loadDb();
    const snapshot = buildAndPersistSnapshot(db);
    res.json({ snapshot });
  });

  // Merchant Feedback Loop: Accept, Reject (with reason), Mark Implemented, or Restore a recommendation
  app.post('/api/ops/recommendations/:decisionId/feedback', (req, res) => {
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
  app.post('/api/ops/recommendations/:decisionId/validate', (req, res) => {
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
  app.post('/api/ops/tasks/:taskId', (req, res) => {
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

    const nextOverride: TaskOverride = {
      ...prevOverride,
      ...patch,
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
  app.post('/api/ops/ingest', (req, res) => {
    try {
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
      const snapshot = buildAndPersistSnapshot(db, true);

      res.json({ snapshot, ingestedCount: unified.length, saasState: buildSaaSState(db) });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to process uploaded merchant data.',
      });
    }
  });

  // Upload a specific export into a Marketplace Data Center slot
  app.post('/api/ops/data-centers/upload-slot', (req, res) => {
    try {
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
      const snapshot = buildAndPersistSnapshot(db, true);

      res.json({ snapshot, ingestedCount: rawRows.length, saasState: buildSaaSState(db) });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to process marketplace export.',
      });
    }
  });

  // Clear a single upload slot or all slots for a marketplace
  app.post('/api/ops/data-centers/clear-slot', (req, res) => {
    const { slotId, channel } = req.body as {
      slotId?: MarketplaceFeedSlotId;
      channel?: ChannelId;
    };
    const db = loadDb();

    if (slotId) {
      const def = getSlotDefinition(slotId);
      if (def) {
        db.feedSlots[slotId] = {
          slotId,
          channel: def.channel,
          status: 'missing',
          lastUploadedAt: null,
          recordsImported: 0,
        };
      }
    } else if (channel) {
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
    }

    saveDb(db);
    const snapshot = buildAndPersistSnapshot(db);
    res.json({ snapshot });
  });

  // Update currency preference
  app.post('/api/ops/currency', (req, res) => {
    const { currency } = req.body as { currency: CurrencyCode };
    if (!['ZAR', 'USD', 'EUR', 'GBP'].includes(currency)) {
      res.status(400).json({ error: 'Unsupported currency.' });
      return;
    }
    const db = loadDb();
    db.currency = currency;
    saveDb(db);

    const snapshot = buildAndPersistSnapshot(db);
    res.json({ snapshot, saasState: buildSaaSState(db) });
  });

  // Reset active workspace data cleanly (loads sample seed for primary or clears slots)
  app.post('/api/ops/reset', (_req, res) => {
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
    res.json({ snapshot, saasState: buildSaaSState(db) });
  });

  // Operations Director Q&A endpoint
  app.post('/api/director/ask', async (req, res) => {
    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: 'API key is not configured in Settings > Secrets.',
      });
      return;
    }

    try {
      const { question } = req.body as { question: string };
      if (!question || !question.trim()) {
        res.status(400).json({ error: 'Question is required.' });
        return;
      }

      const db = loadDb();
      const snapshot = buildAndPersistSnapshot(db);

      const prompt = `You are employed as the Head of Ecommerce, Operations Director, Inventory Planner, Marketplace Specialist, and Commercial Manager for ${snapshot.merchantName}.

Live War Room State (Commercial Safety & Trust Engine — Never Combine Distinct Metrics):
- 14-Day Revenue At Risk (SKU-deduplicated): R${snapshot.revenueAtRisk.toLocaleString()}
- 14-Day Net Margin Risk (SKU-deduplicated): R${snapshot.netMarginRisk14d.toLocaleString()}
- 14-Day Recoverable Margin: R${snapshot.revenueRecoverable.toLocaleString()}
- Working Capital Trapped (>90d stock): R${snapshot.workingCapitalTrapped.toLocaleString()}
- Monthly Storage Fee Exposure (>150d stock): R${snapshot.storageFeeExposure.toLocaleString()}
- 14-Day Return Cost Exposure (>6% returns): R${snapshot.returnCostExposure.toLocaleString()}
- Critical Issues: ${snapshot.criticalIssuesCount} | High Issues: ${snapshot.highIssuesCount}
- Tasks Due Today: ${snapshot.tasksDueTodayCount} | Overdue Tasks: ${snapshot.overdueTasksCount}
- Verified Revenue Recovered This Month: R${snapshot.revenueRecoveredThisMonth.toLocaleString()}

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

Merchant Question: "${question}"

Respond with commercially safe operational decisions, exact calculations, assigned owners, and ZAR recovery targets—never recommend below-cost pricing, and warn if any analyses are blocked due to missing exports.`;

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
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
          question,
          ...parsed,
          generatedAt: new Date().toISOString(),
        } satisfies OperationsDirectorAnswer,
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Operations Director request failed.',
      });
    }
  });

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

startServer();
