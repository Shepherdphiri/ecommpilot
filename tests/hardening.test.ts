import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { clearSlotFieldsFromRecords, mergeSlotPayloadIntoRecords } from '../src/engine/dataCenters.ts';
import { buildWarRoomSnapshot } from '../src/engine/diagnostics.ts';
import { UnifiedSkuRecord } from '../src/engine/types.ts';
import { formatMoney, getCurrencySymbol } from '../src/utils/format.ts';

process.env.NODE_ENV = 'test';

const TEST_TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ecompilot-hardening-'));
const TEST_DB_PATH = path.join(TEST_TMP_DIR, 'ops_db.json');
process.env.ECOMPILOT_DB_PATH = TEST_DB_PATH;

const { createApp } = await import('../server.ts');

async function startTestServer(): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
}> {
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

function generateSyntheticCatalog(count: number): UnifiedSkuRecord[] {
  const channels = ['shopify', 'takealot', 'amazon_sp', 'amazon_vendor', 'makro', 'leroy_merlin'] as const;
  const rows: UnifiedSkuRecord[] = [];
  for (let i = 0; i < count; i++) {
    const channel = channels[i % channels.length];
    const sku = `SKU-SCALE-${String(i + 1).padStart(5, '0')}`;
    const isCriticalStockout = i % 10 === 0;
    const isOverstock = i % 11 === 1;
    const isBuyBoxLost = i % 7 === 2 && (channel === 'takealot' || channel === 'amazon_sp');
    const isContentWeak = i % 9 === 3;
    const sellingPrice = 420 + (i % 15) * 35;
    const unitCost = isCriticalStockout ? 190 : 210 + (i % 10) * 15;
    rows.push({
      sku,
      title: isContentWeak ? `Item ${i}` : `Vanguard Pro Hardware Unit ${i + 1} Heavy Duty Series`,
      channel,
      category: 'Hardware & Tools',
      collection: 'Core Range',
      listingStatus: 'active',
      stockOnHand: isCriticalStockout ? 4 : isOverstock ? 480 : 48,
      reservedStock: 2,
      inboundStock: isCriticalStockout ? 0 : 25,
      leadTimeDays: 14,
      recommendedReorderQty: isCriticalStockout ? 80 : 0,
      dailyVelocity: isCriticalStockout ? 3.5 : isOverstock ? 0.6 : 1.8,
      velocityChange14dPct: isCriticalStockout ? 15 : -4,
      unitsSold30d: isCriticalStockout ? 105 : 54,
      sellingPrice,
      msrp: sellingPrice + 80,
      buyBoxPrice: isBuyBoxLost ? sellingPrice - 25 : sellingPrice,
      buyBoxOwned: !isBuyBoxLost,
      unitCost,
      marketplaceFeePct: 14,
      fulfillmentCost: 35,
      shippingCost: 22,
      vatRatePct: 15,
      adCostPerUnit: 18,
      minMarginPct: 12,
      imageCount: isContentWeak ? 1 : 5,
      titleLength: isContentWeak ? 8 : 52,
      descriptionChars: isContentWeak ? 60 : 420,
      hasBrandAttribute: !isContentWeak,
      hasBarcodeGtin: true,
      attributeCompletionPct: isContentWeak ? 45 : 96,
      categoryCompliant: !isContentWeak,
      returnRatePct: i % 13 === 4 ? 14 : 2.5,
      reviewRating: 4.4,
      dispatchSlaBreachPct: i % 17 === 5 ? 9.5 : 1.1,
      poFillRatePct: 98,
      asnComplianceOk: true,
      chargebackRiskAmount: 0,
      syncLatencyMinutes: 6,
      sourceOrigin: 'csv_upload',
      lastSyncedAt: '2026-11-29T10:00:00.000Z',
      hasCatalogData: true,
      hasInventoryData: true,
      hasOrdersData: true,
      hasPricingData: true,
    });
  }
  return rows;
}

describe('EcomPilot AI Production Hardening Suite', () => {
  describe('1. Multi-Slot Upload Strict Field Ownership & No Synthetic Defaults', () => {
    it('preserves catalog, pricing, inventory, and orders fields across successive slot uploads', () => {
      let records: UnifiedSkuRecord[] = [];

      // Step 1: Products slot upload
      records = mergeSlotPayloadIntoRecords(
        records,
        [
          {
            sku: 'SHP-ALPHA-100',
            title: 'Apex Cordless Brushless Drill 20V',
            category: 'Power Tools',
            collection: 'Pro Workshop',
            selling_price: 1899,
            image_count: 6,
            description_chars: 480,
            has_brand_attribute: true,
            has_barcode_gtin: true,
            attribute_completion_pct: 95,
          },
        ],
        'shopify_products',
        'csv_upload',
      );

      assert.equal(records.length, 1);
      assert.equal(records[0].title, 'Apex Cordless Brushless Drill 20V');
      assert.equal(records[0].sellingPrice, 1899);
      assert.equal(records[0].hasCatalogData, true);
      assert.equal(records[0].hasInventoryData, false);
      assert.equal(records[0].hasOrdersData, false);
      assert.equal(records[0].stockOnHand, 0);

      // Step 2: Inventory slot upload (must NOT overwrite title or price with synthetic fallbacks)
      records = mergeSlotPayloadIntoRecords(
        records,
        [
          {
            sku: 'SHP-ALPHA-100',
            stock_on_hand: 14,
            reserved_stock: 3,
            inbound_stock: 40,
            lead_time_days: 10,
            unit_cost: 920,
          },
        ],
        'shopify_inventory',
        'csv_upload',
      );

      assert.equal(records[0].title, 'Apex Cordless Brushless Drill 20V');
      assert.equal(records[0].sellingPrice, 1899);
      assert.equal(records[0].stockOnHand, 14);
      assert.equal(records[0].inboundStock, 40);
      assert.equal(records[0].leadTimeDays, 10);
      assert.equal(records[0].hasInventoryData, true);

      // Step 3: Orders slot upload (must NOT overwrite stock, title, or price)
      records = mergeSlotPayloadIntoRecords(
        records,
        [
          {
            sku: 'SHP-ALPHA-100',
            daily_velocity: 4.5,
            units_sold_30d: 135,
            return_rate_pct: 2.1,
            review_rating: 4.8,
          },
        ],
        'shopify_orders',
        'csv_upload',
      );

      assert.equal(records[0].title, 'Apex Cordless Brushless Drill 20V');
      assert.equal(records[0].sellingPrice, 1899);
      assert.equal(records[0].stockOnHand, 14);
      assert.equal(records[0].dailyVelocity, 4.5);
      assert.equal(records[0].unitsSold30d, 135);
      assert.equal(records[0].hasOrdersData, true);
    });

    it('never injects synthetic Product SKU titles or R899 pricing when absent', () => {
      const records = mergeSlotPayloadIntoRecords(
        [],
        [
          {
            sku: 'TKL-ONLY-INV-9',
            stock_on_hand: 22,
            lead_time_days: 7,
          },
        ],
        'takealot_inventory',
        'csv_upload',
      );

      assert.equal(records.length, 1);
      assert.equal(records[0].title, '');
      assert.notEqual(records[0].title, 'Product TKL-ONLY-INV-9');
      assert.equal(records[0].sellingPrice, 0);
      assert.notEqual(records[0].sellingPrice, 899);
      assert.equal(records[0].hasCatalogData, false);
      assert.equal(records[0].hasPricingData, false);
      assert.equal(records[0].hasInventoryData, true);
    });

    it('isolates channels and cleanly clears single slot vs entire channel', () => {
      let records = mergeSlotPayloadIntoRecords(
        [],
        [
          { sku: 'SHP-1', title: 'Shopify Lamp', selling_price: 550 },
        ],
        'shopify_products',
        'csv_upload',
      );
      records = mergeSlotPayloadIntoRecords(
        records,
        [{ sku: 'SHP-1', stock_on_hand: 20 }],
        'shopify_inventory',
        'csv_upload',
      );
      records = mergeSlotPayloadIntoRecords(
        records,
        [{ sku: 'TKL-1', stock_on_hand: 12 }],
        'takealot_inventory',
        'csv_upload',
      );

      // Clear only shopify_inventory while keeping shopify_products and takealot untouched
      const afterSingleClear = clearSlotFieldsFromRecords(records, {
        channel: 'shopify',
        slotId: 'shopify_inventory',
        remainingUploadedSlots: ['shopify_products'],
      });

      const shopifyRec = afterSingleClear.find((r) => r.channel === 'shopify');
      const takealotRec = afterSingleClear.find((r) => r.channel === 'takealot');
      assert.ok(shopifyRec);
      assert.ok(takealotRec);
      assert.equal(shopifyRec.title, 'Shopify Lamp');
      assert.equal(shopifyRec.hasCatalogData, true);
      assert.equal(shopifyRec.hasInventoryData, false);
      assert.equal(shopifyRec.stockOnHand, 0);
      assert.equal(takealotRec.stockOnHand, 12);

      // Clear entire shopify channel when no slots remain
      const afterChannelClear = clearSlotFieldsFromRecords(afterSingleClear, {
        channel: 'shopify',
        remainingUploadedSlots: [],
      });
      assert.equal(afterChannelClear.some((r) => r.channel === 'shopify'), false);
      assert.equal(afterChannelClear.some((r) => r.channel === 'takealot'), true);
    });
  });

  describe('2. Multi-Currency Formatting & Monthly Revenue Scoping', () => {
    it('formats ZAR, USD, EUR, GBP without hardcoded R symbol', () => {
      assert.equal(getCurrencySymbol('ZAR'), 'R');
      assert.equal(getCurrencySymbol('USD'), '$');
      assert.equal(getCurrencySymbol('EUR'), '€');
      assert.equal(getCurrencySymbol('GBP'), '£');

      assert.ok(formatMoney(12500, 'USD').startsWith('$'));
      assert.ok(formatMoney(12500, 'EUR').startsWith('€'));
      assert.ok(formatMoney(12500, 'GBP').startsWith('£'));
      assert.equal(formatMoney(12500, 'USD').includes('R'), false);
    });

    it('scopes revenueRecoveredThisMonth strictly to current YYYY-MM month', () => {
      const currentMonthIso = new Date().toISOString();
      const now = new Date();
      const prevMonthDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15, 12, 0, 0));
      const prevMonthIso = prevMonthDate.toISOString();

      const snap = buildWarRoomSnapshot([], {
        currency: 'USD',
        learningHistory: [
          {
            id: 'LRN-THIS-MONTH',
            taskId: 'TSK-1',
            issueType: 'Stockout Risk',
            category: 'stockout',
            marketplace: 'shopify',
            sku: 'SKU-1',
            productTitle: 'Product 1',
            rootCause: 'Low DC stock',
            actionTaken: 'Reordered stock',
            assignedTeam: 'Inventory Manager',
            timeToResolveHours: 4,
            timeToResolveLabel: '4h',
            revenueAtRisk: 4000,
            recoveredRevenue: 4200,
            notes: 'PO confirmed',
            resolvedAt: currentMonthIso,
          },
          {
            id: 'LRN-LAST-MONTH',
            taskId: 'TSK-2',
            issueType: 'Buy Box Loss',
            category: 'buy_box',
            marketplace: 'takealot',
            sku: 'SKU-2',
            productTitle: 'Product 2',
            rootCause: 'Undercut price',
            actionTaken: 'Adjusted buy box',
            assignedTeam: 'Marketplace Manager',
            timeToResolveHours: 5,
            timeToResolveLabel: '5h',
            revenueAtRisk: 9000,
            recoveredRevenue: 9500,
            notes: 'Won Buy Box',
            resolvedAt: prevMonthIso,
          },
        ],
      });

      assert.equal(snap.completedTasksCount, 2);
      assert.equal(snap.revenueRecoveredThisMonth, 4200);
    });
  });

  describe('3. Express Fail-Closed Auth, RBAC, 50MB Limits & Regression Lifecycle', () => {
    let baseUrl = '';
    let closeServer: () => Promise<void>;
    let ownerToken = '';
    let adminToken = '';
    let execToken = '';
    const operatorPassword = 'HardenedPassword#2026';

    before(async () => {
      if (fs.existsSync(TEST_DB_PATH)) fs.unlinkSync(TEST_DB_PATH);
      const srv = await startTestServer();
      baseUrl = srv.baseUrl;
      closeServer = srv.close;
    });

    after(async () => {
      await closeServer();
      fs.rmSync(TEST_TMP_DIR, { recursive: true, force: true });
    });

    it('rejects unauthenticated requests with 401 and bootstraps first-run Owner setup', async () => {
      const unauthOps = await fetch(`${baseUrl}/api/ops/state`);
      assert.equal(unauthOps.status, 401);

      const unauthSaas = await fetch(`${baseUrl}/api/saas/state`);
      assert.equal(unauthSaas.status, 401);

      const statusBefore = await fetch(`${baseUrl}/api/saas/auth/status`).then((r) => r.json());
      assert.equal(statusBefore.initialized, false);
      assert.equal(statusBefore.authenticated, false);

      const setupRes = await fetch(`${baseUrl}/api/saas/auth/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'owner@merchant.test',
          name: 'Merchant Owner',
          password: operatorPassword,
        }),
      });
      assert.equal(setupRes.status, 200);
      const setupJson = (await setupRes.json()) as { token: string };
      assert.ok(setupJson.token);
      ownerToken = setupJson.token;

      // Second setup attempt must be blocked (409)
      const secondSetup = await fetch(`${baseUrl}/api/saas/auth/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'attacker@merchant.test',
          name: 'Attacker',
          password: operatorPassword,
        }),
      });
      assert.equal(secondSetup.status, 409);

      const authOps = await fetch(`${baseUrl}/api/ops/state`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
      });
      assert.equal(authOps.status, 200);
    });

    it('enforces RBAC: blocks Admin privilege escalation, final Owner removal, and Executive write ops', async () => {
      // Seed Admin & Executive members in persisted workspace DB and authenticate via /login
      const rawDb = JSON.parse(fs.readFileSync(TEST_DB_PATH, 'utf-8'));
      const activeWs = rawDb.workspaces[0];
      activeWs.teamMembers.push(
        {
          id: 'mem-admin-1',
          userId: 'usr-admin-1',
          name: 'Workspace Admin',
          email: 'admin@merchant.test',
          role: 'Admin',
          status: 'active',
          lastActiveAt: new Date().toISOString(),
          createdAt: new Date().toISOString(),
        },
        {
          id: 'mem-exec-1',
          userId: 'usr-exec-1',
          name: 'Workspace Executive',
          email: 'exec@merchant.test',
          role: 'Executive',
          status: 'active',
          lastActiveAt: new Date().toISOString(),
          createdAt: new Date().toISOString(),
        },
      );
      fs.writeFileSync(TEST_DB_PATH, JSON.stringify(rawDb, null, 2), 'utf-8');

      const adminLogin = await fetch(`${baseUrl}/api/saas/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'admin@merchant.test', password: operatorPassword }),
      }).then((r) => r.json());
      adminToken = adminLogin.token;

      const execLogin = await fetch(`${baseUrl}/api/saas/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'exec@merchant.test', password: operatorPassword }),
      }).then((r) => r.json());
      execToken = execLogin.token;

      const ownerMemId = activeWs.teamMembers.find((m: { role: string }) => m.role === 'Owner').id;

      // Admin cannot invite Owner
      const inviteOwnerByAdmin = await fetch(`${baseUrl}/api/saas/team/invite`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ email: 'newowner@merchant.test', role: 'Owner' }),
      });
      assert.equal(inviteOwnerByAdmin.status, 403);

      // Admin cannot promote self/another member to Owner
      const promoteToOwner = await fetch(`${baseUrl}/api/saas/team/members/mem-admin-1`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ role: 'Owner' }),
      });
      assert.equal(promoteToOwner.status, 403);

      // Admin cannot demote or suspend Owner
      const demoteOwner = await fetch(`${baseUrl}/api/saas/team/members/${ownerMemId}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ role: 'Admin' }),
      });
      assert.equal(demoteOwner.status, 403);

      // Admin cannot remove Owner
      const removeOwnerByAdmin = await fetch(`${baseUrl}/api/saas/team/members/${ownerMemId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(removeOwnerByAdmin.status, 403);

      // Even Owner cannot demote the final active Owner
      const demoteLastOwner = await fetch(`${baseUrl}/api/saas/team/members/${ownerMemId}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${ownerToken}`,
        },
        body: JSON.stringify({ role: 'Admin' }),
      });
      assert.equal(demoteLastOwner.status, 400);

      // Executive can read ops state (200) but cannot mutate operations (403)
      const execRead = await fetch(`${baseUrl}/api/ops/state`, {
        headers: { Authorization: `Bearer ${execToken}` },
      });
      assert.equal(execRead.status, 200);

      const execWriteUpload = await fetch(`${baseUrl}/api/ops/data-centers/upload-slot`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${execToken}`,
        },
        body: JSON.stringify({
          slotId: 'shopify_products',
          format: 'csv',
          payload: 'sku,title,selling_price\nS-1,Item,100',
        }),
      });
      assert.equal(execWriteUpload.status, 403);
    });

    it('rejects >50MB upload payloads with 413 and reopens resolved regression tasks on fresh CSV upload', async () => {
      // >50MB payload test
      const oversizedCsv = 'sku,title,selling_price\n' + 'A'.repeat(50 * 1024 * 1024 + 4096);
      const bigRes = await fetch(`${baseUrl}/api/ops/data-centers/upload-slot`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${ownerToken}`,
        },
        body: JSON.stringify({
          slotId: 'shopify_products',
          format: 'csv',
          payload: oversizedCsv,
        }),
      });
      assert.equal(bigRes.status, 413);

      // Upload SKU with critical stockout risk across products, inventory, and orders
      await fetch(`${baseUrl}/api/ops/data-centers/upload-slot`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${ownerToken}`,
        },
        body: JSON.stringify({
          slotId: 'shopify_products',
          format: 'csv',
          payload: 'sku,title,selling_price\nSHP-REG-1,Vanguard Cordless Grinder 18V Pro,1200',
        }),
      }).then((r) => assert.equal(r.status, 200));

      await fetch(`${baseUrl}/api/ops/data-centers/upload-slot`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${ownerToken}`,
        },
        body: JSON.stringify({
          slotId: 'shopify_inventory',
          format: 'csv',
          payload: 'sku,stock_on_hand,inbound_stock,lead_time_days,unit_cost\nSHP-REG-1,3,0,14,500',
        }),
      }).then((r) => assert.equal(r.status, 200));

      const upload3 = await fetch(`${baseUrl}/api/ops/data-centers/upload-slot`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${ownerToken}`,
        },
        body: JSON.stringify({
          slotId: 'shopify_orders',
          format: 'csv',
          payload: 'sku,daily_velocity,units_sold_30d\nSHP-REG-1,5,150',
        }),
      }).then((r) => r.json());

      const stockoutTask = (
        upload3.snapshot.tasks as Array<{ taskId: string; sku: string; category: string }>
      ).find((t) => t.sku === 'SHP-REG-1' && t.category === 'stockout');
      assert.ok(stockoutTask, 'Expected stockout task to be detected');

      // Assign + Resolve the task
      const resolveRes = await fetch(
        `${baseUrl}/api/ops/tasks/${encodeURIComponent(stockoutTask.taskId)}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${ownerToken}`,
          },
          body: JSON.stringify({
            status: 'Resolved',
            assignedTo: 'Inventory Manager',
            dueDate: '2026-12-05',
          }),
        },
      ).then((r) => r.json());

      const stillOpen = (
        resolveRes.snapshot.tasks as Array<{ taskId: string }>
      ).find((t) => t.taskId === stockoutTask.taskId);
      assert.equal(stillOpen, undefined, 'Resolved issue should be removed from active tasks');

      const ledgerAfterResolve = (
        resolveRes.snapshot.recommendationLedger as Array<{ decisionId: string; status: string }>
      ).find((l) => l.decisionId === `DEC-${stockoutTask.taskId.replace(/^TSK-/, '')}`);
      assert.equal(ledgerAfterResolve?.status, 'verified');

      const learningAfterResolve = (
        resolveRes.snapshot.learningHistory as Array<{ taskId: string }>
      ).find((l) => l.taskId === stockoutTask.taskId);
      assert.ok(learningAfterResolve, 'Expected resolved task in learningHistory');

      // Fresh CSV upload still showing stock_on_hand = 2 must reopen the resolved regression while preserving manual assignment
      const reuploadRes = await fetch(`${baseUrl}/api/ops/data-centers/upload-slot`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${ownerToken}`,
        },
        body: JSON.stringify({
          slotId: 'shopify_inventory',
          format: 'csv',
          payload: 'sku,stock_on_hand,inbound_stock,lead_time_days,unit_cost\nSHP-REG-1,2,0,14,500',
        }),
      }).then((r) => r.json());

      const reopenedTask = (
        reuploadRes.snapshot.tasks as Array<{
          taskId: string;
          status: string;
          assignedTo: string;
          dueDate: string;
        }>
      ).find((t) => t.taskId === stockoutTask.taskId);

      assert.equal(reopenedTask?.status, 'Open');
      assert.equal(reopenedTask?.assignedTo, 'Inventory Manager');
      assert.equal(reopenedTask?.dueDate, '2026-12-05');
    });

    it('revokes session token jti on logout so token is immediately rejected', async () => {
      const logoutRes = await fetch(`${baseUrl}/api/saas/auth/logout`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(logoutRes.status, 200);

      const afterLogout = await fetch(`${baseUrl}/api/ops/state`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(afterLogout.status, 401);
    });
  });

  describe('4. Performance & Scale Benchmarks (1,000 and 5,000 SKUs)', () => {
    it('evaluates 1,000 SKUs accurately within 1500ms and deduplicates SKU exposure totals', () => {
      const records = generateSyntheticCatalog(1000);
      const t0 = performance.now();
      const snapshot = buildWarRoomSnapshot(records, { currency: 'ZAR' });
      const elapsedMs = performance.now() - t0;

      assert.equal(snapshot.records.length, 1000);
      assert.ok(snapshot.decisions.length > 0);
      assert.ok(elapsedMs < 1500, `1,000 SKU evaluation took ${elapsedMs.toFixed(1)}ms`);

      const uniqueSkuRevenueCap = records.reduce(
        (sum, r) => sum + Math.max(0, r.sellingPrice) * Math.max(1, r.unitsSold30d),
        0,
      );
      assert.ok(snapshot.revenueRecoverable <= uniqueSkuRevenueCap);
    });

    it('evaluates 5,000 SKUs without quadratic timeout (< 4000ms)', () => {
      const records = generateSyntheticCatalog(5000);
      const t0 = performance.now();
      const snapshot = buildWarRoomSnapshot(records, { currency: 'ZAR' });
      const elapsedMs = performance.now() - t0;

      assert.equal(snapshot.records.length, 5000);
      assert.ok(snapshot.decisions.length > 0);
      assert.ok(elapsedMs < 4000, `5,000 SKU evaluation took ${elapsedMs.toFixed(1)}ms`);
    });
  });
});
