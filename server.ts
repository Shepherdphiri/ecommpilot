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
  OperationsDirectorAnswer,
  RecommendationLifecycleRecord,
  RejectionReason,
  TaskOverride,
  UnifiedSkuRecord,
  WarRoomSnapshot,
} from './src/engine/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = path.resolve(__dirname, 'data');
const DB_PATH = path.join(DATA_DIR, 'ecompilot_ops_db.json');

interface PersistedOpsDatabase {
  merchantName: string;
  currency: CurrencyCode;
  sourceLabel: string;
  records: UnifiedSkuRecord[];
  taskOverrides: Record<string, TaskOverride>;
  learningHistory: LearningRecord[];
  feedSlots: Record<MarketplaceFeedSlotId, FeedSlotPersistence>;
  recommendationLedger: Record<string, RecommendationLifecycleRecord>;
}

function createInitialDb(): PersistedOpsDatabase {
  return {
    merchantName: 'Vanguard Omnichannel Retail',
    currency: 'ZAR',
    sourceLabel: 'Marketplace Data Centers (Synced)',
    records: DEFAULT_MERCHANT_RECORDS,
    taskOverrides: {},
    learningHistory: INITIAL_LEARNING_HISTORY,
    feedSlots: createDefaultFeedSlotStates(DEFAULT_MERCHANT_RECORDS, true),
    recommendationLedger: {},
  };
}

function loadDb(): PersistedOpsDatabase {
  try {
    if (fs.existsSync(DB_PATH)) {
      const raw = fs.readFileSync(DB_PATH, 'utf-8');
      const parsed = JSON.parse(raw) as PersistedOpsDatabase;
      if (parsed && Array.isArray(parsed.records)) {
        parsed.records = parsed.records.map((r) => ({
          ...r,
          inboundStock: r.inboundStock ?? 0,
          reservedStock: r.reservedStock ?? 0,
          shippingCost: r.shippingCost ?? 0,
          vatRatePct: r.vatRatePct ?? 15,
          adCostPerUnit: r.adCostPerUnit ?? 0,
          minMarginPct: r.minMarginPct ?? 10,
        }));
        if (!parsed.feedSlots) {
          parsed.feedSlots = createDefaultFeedSlotStates(parsed.records, true);
        }
        if (!parsed.recommendationLedger) {
          parsed.recommendationLedger = {};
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
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2), 'utf-8');
  } catch (err) {
    console.warn('Failed to persist ops DB:', err);
  }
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

  // Load full War Room state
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

    // Sync corresponding LearningRecord if present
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

    // If marking Resolved for the first time, apply catalog fix, validate issue + revenue, & store in Historical Learning Engine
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

      // Update corresponding channel slots if all-in-one payload provided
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

      saveDb(db);

      const snapshot = buildAndPersistSnapshot(db, true);

      res.json({ snapshot, ingestedCount: unified.length });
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

      saveDb(db);

      const snapshot = buildAndPersistSnapshot(db, true);

      res.json({ snapshot, ingestedCount: rawRows.length });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to process marketplace export.',
      });
    }
  });

  // Clear a single upload slot or all slots for a marketplace to test missing-file readiness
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
    res.json({ snapshot });
  });

  // Reset workspace data cleanly
  app.post('/api/ops/reset', (_req, res) => {
    const initial = createInitialDb();
    saveDb(initial);
    const snapshot = buildAndPersistSnapshot(initial);
    res.json({ snapshot });
  });

  // Operations Director Q&A endpoint (Head of Ecommerce + Ops Director + Inventory + Marketplace Specialist)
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
