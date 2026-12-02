import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { calculateUnitEconomics } from '../src/engine/commercialSafety.ts';
import { normalizeChannelId, normalizePayloadToUnifiedRecords } from '../src/engine/connectors.ts';
import {
  clearSlotFieldsFromRecords,
  createDefaultFeedSlotStates,
  mergeSlotPayloadIntoRecords,
} from '../src/engine/dataCenters.ts';
import { buildWarRoomSnapshot } from '../src/engine/diagnostics.ts';
import { buildRevenueIntelligence } from '../src/engine/revenueIntelligence.ts';
import { summarizeRevenueWindow } from '../src/engine/revenueTrends.ts';
import { estimateAgedStorageExposure } from '../supabase/functions/_shared/financialExposure.ts';
import {
  LearningRecord,
  RecommendationLifecycleRecord,
  UnifiedSkuRecord,
} from '../src/engine/types.ts';
import { autoVerifyImplementedRecommendations } from '../src/engine/validationAndBenchmarks.ts';
import { formatMoney, getCurrencySymbol } from '../src/utils/format.ts';

process.env.NODE_ENV = 'test';

const TEST_TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ecompilot-hardening-'));
const TEST_DB_PATH = path.join(TEST_TMP_DIR, 'ops_db.json');
process.env.ECOMPILOT_DB_PATH = TEST_DB_PATH;

const { createApp } = await import('../server.ts');

async function startTestServer(rateLimits?: {
  auth?: number;
  ops?: number;
  director?: number;
}): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
}> {
  const app = createApp(rateLimits ? { rateLimits } : undefined);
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
  describe('Revenue intelligence engine', () => {
    it('compares real sales windows to the equivalent prior period', () => {
      const trend = summarizeRevenueWindow(
        [
          { saleDate: '2026-11-20', grossRevenue: 100, unitsSold: 1, skuCount: 1 },
          { saleDate: '2026-11-25', grossRevenue: 100, unitsSold: 2, skuCount: 1 },
          { saleDate: '2026-11-26', grossRevenue: 50, unitsSold: 1, skuCount: 1 },
          { saleDate: '2026-12-02', grossRevenue: 250, unitsSold: 5, skuCount: 2 },
          { saleDate: '2026-11-18', grossRevenue: 900, unitsSold: 20, skuCount: 10 },
        ],
        '2026-12-02',
        7,
      );

      assert.equal(trend.currentRevenue, 300);
      assert.equal(trend.previousRevenue, 200);
      assert.equal(trend.revenueChangePct, 50);
      assert.equal(trend.currentUnits, 6);
      assert.equal(trend.currentReportingDays, 2);
    });

    it('does not report percentage growth without a previous-period baseline', () => {
      const trend = summarizeRevenueWindow(
        [
          { saleDate: '2026-11-18', grossRevenue: 900, unitsSold: 20, skuCount: 10 },
          { saleDate: '2026-11-26', grossRevenue: 100, unitsSold: 1, skuCount: 1 },
          { saleDate: '2026-12-02', grossRevenue: 150, unitsSold: 2, skuCount: 1 },
        ],
        '2026-12-02',
        7,
      );

      assert.equal(trend.currentRevenue, 250);
      assert.equal(trend.previousRevenue, 0);
      assert.equal(trend.revenueChangePct, null);
      assert.equal(trend.currentReportingDays, 2);
      assert.equal(trend.previousReportingDays, 0);
    });

    it('keeps storage fees out of lost revenue and normalizes margin to 14 days', () => {
      assert.deepEqual(estimateAgedStorageExposure(1000), {
        revenueRisk14d: 0,
        marginRisk14d: 467,
        recoverableMargin14d: 336,
      });
    });

    it('does not forecast a stockout beyond the one-year horizon', () => {
      const record = normalizePayloadToUnifiedRecords(
        [
          {
            sku: 'OVERSTOCK-001',
            title: 'Overstocked product',
            stock_on_hand: 1000,
            daily_velocity: 1,
            selling_price: 100,
          },
        ],
        'csv_upload',
        'shopify',
      );
      const result = buildRevenueIntelligence(record, [], []);

      assert.equal(result.skus[0].daysOfCover, 1000);
      assert.equal(result.skus[0].forecastedStockoutDate, null);
    });

    it('does not treat aged-storage estimates as lost revenue', () => {
      const record = normalizePayloadToUnifiedRecords(
        [
          {
            sku: 'AGED-001',
            title: 'Aged inventory product',
            stock_on_hand: 1000,
            daily_velocity: 1,
            selling_price: 100,
          },
        ],
        'csv_upload',
        'shopify',
      );
      const decision = buildWarRoomSnapshot(
        normalizePayloadToUnifiedRecords(
          [
            {
              sku: 'AGED-001',
              title: 'Aged inventory product',
              stock_on_hand: 0,
              daily_velocity: 1,
              selling_price: 100,
              unit_cost: 20,
              marketplace_fee_pct: 0,
              fulfillment_cost: 0,
              shipping_cost: 0,
              vat_rate_pct: 0,
              min_margin_pct: 10,
              image_count: 5,
              title_length: 60,
              attribute_completion_pct: 100,
              category_compliant: true,
              po_fill_rate_pct: 100,
              asn_compliance_ok: true,
              chargeback_risk_amount: 0,
              dispatch_sla_breach_pct: 0,
            },
          ],
          'csv_upload',
          'shopify',
        ),
      ).decisions[0];
      assert.ok(decision);
      const result = buildRevenueIntelligence(
        record,
        [{ ...decision, category: 'aged_storage', estimatedRevenueAtRisk: 100_000 }],
        [],
      );

      assert.equal(result.skus[0].daysOfCover, 1000);
      assert.equal(result.skus[0].revenueAtRisk14d, 0);
    });

    it('does not infer aged-storage days from zero sales velocity', () => {
      const records = normalizePayloadToUnifiedRecords(
        [
          {
            sku: 'NO-VELOCITY-001',
            stock_on_hand: 1000,
            units_sold_30d: 0,
            selling_price: 100,
          },
        ],
        'csv_upload',
        'shopify',
      );
      const snapshot = buildWarRoomSnapshot(records, {
        feedSlots: createDefaultFeedSlotStates(records),
      });

      assert.equal(
        snapshot.decisions.some((decision) => decision.category === 'aged_storage'),
        false,
      );
    });

    it('applies the 30% inventory weight and uses available-factor coverage', () => {
      const record = normalizePayloadToUnifiedRecords(
        [
          {
            sku: 'RISK-001',
            title: 'Revenue risk product',
            stock_on_hand: 0,
            daily_velocity: 1,
            velocity_change_14d_pct: 50,
            selling_price: 500,
            unit_cost: 100,
            marketplace_fee_pct: 0,
            fulfillment_cost: 0,
            shipping_cost: 0,
            vat_rate_pct: 0,
            min_margin_pct: 10,
            image_count: 5,
            title_length: 60,
            attribute_completion_pct: 100,
            category_compliant: true,
            po_fill_rate_pct: 100,
            asn_compliance_ok: true,
            chargeback_risk_amount: 0,
            dispatch_sla_breach_pct: 0,
          },
        ],
        'csv_upload',
        'shopify',
      );

      const decisions = buildWarRoomSnapshot(record).decisions;
      assert.ok(decisions.length > 0);
      const learningHistory: LearningRecord[] = [
        {
          id: 'verified-recovery',
          taskId: 'task-1',
          issueType: 'Stockout',
          category: 'stockout',
          marketplace: 'shopify',
          sku: 'RISK-001',
          productTitle: 'Revenue risk product',
          rootCause: 'Insufficient inventory',
          actionTaken: 'Replenished stock',
          assignedTeam: 'Inventory Manager',
          timeToResolveHours: 2,
          timeToResolveLabel: '2 hours',
          revenueAtRisk: 500,
          recoveredRevenue: 250,
          notes: '',
          resolvedAt: '2026-12-01T10:00:00.000Z',
          status: 'verified',
        },
        {
          id: 'superseded-recovery',
          taskId: 'task-2',
          issueType: 'Stockout',
          category: 'stockout',
          marketplace: 'shopify',
          sku: 'RISK-001',
          productTitle: 'Revenue risk product',
          rootCause: 'Insufficient inventory',
          actionTaken: 'Replenished stock',
          assignedTeam: 'Inventory Manager',
          timeToResolveHours: 2,
          timeToResolveLabel: '2 hours',
          revenueAtRisk: 500,
          recoveredRevenue: 900,
          notes: '',
          resolvedAt: '2026-11-30T10:00:00.000Z',
          status: 'superseded',
        },
      ];
      const result = buildRevenueIntelligence(record, decisions, learningHistory);
      const expectedRisk = Math.max(...decisions.map((decision) => decision.estimatedRevenueAtRisk));

      assert.equal(result.skus[0].healthFactors.inventory, 0);
      assert.equal(result.merchantHealth.score, 70);
      assert.equal(result.merchantHealth.coveragePct, 100);
      assert.equal(result.skus[0].dailyRevenueAverage, 500);
      assert.equal(result.skus[0].estimatedRevenue30d, 15000);
      assert.equal(result.skus[0].daysOfCover, 0);
      assert.equal(result.skus[0].revenueAtRisk14d, expectedRisk);
      assert.equal(result.skus[0].revenueRecovered, 250);
    });

    it('does not score missing listing and compliance data as healthy or unhealthy', () => {
      const record = normalizePayloadToUnifiedRecords(
        [
          {
            sku: 'PARTIAL-001',
            title: 'Partially reported product',
            stock_on_hand: 12,
            daily_velocity: 1,
            selling_price: 250,
          },
        ],
        'csv_upload',
        'shopify',
      );

      const result = buildRevenueIntelligence(record, [], []);

      assert.equal(result.skus[0].healthFactors.listing, null);
      assert.equal(result.skus[0].healthFactors.compliance, null);
      assert.equal(result.skus[0].healthCoveragePct, 60);
      assert.equal(result.merchantHealth.coveragePct, 60);
    });
  });

  describe('Marketplace field aliases', () => {
    it('does not silently map an unknown marketplace to Shopify', () => {
      assert.equal(normalizeChannelId('Future Marketplace'), null);
      assert.throws(
        () =>
          normalizePayloadToUnifiedRecords(
            [{ sku: 'UNKNOWN-001', marketplace: 'Future Marketplace' }],
            'csv_upload',
          ),
        /Unsupported marketplace "Future Marketplace" on row 1/,
      );
      const slotScopedRecord = normalizePayloadToUnifiedRecords(
        [{ sku: 'TKL-100', marketplace: 'Future Marketplace' }],
        'csv_upload',
        'takealot',
      )[0];
      assert.equal(slotScopedRecord.channel, 'takealot');
    });

    it('recognizes marketplace-native SKU, inventory, title, and price headers', () => {
      const takealot = normalizePayloadToUnifiedRecords(
        [{ seller_sku: 'TKL-100', product_name: 'Takealot item', quantity: 8, price: '129.99' }],
        'csv_upload',
        'takealot',
      )[0];
      const shopify = normalizePayloadToUnifiedRecords(
        [{ variant_sku: 'SHP-100', title: 'Shopify item', available_quantity: 4, variant_price: 89 }],
        'csv_upload',
        'shopify',
      )[0];
      const amazon = normalizePayloadToUnifiedRecords(
        [{ item_sku: 'AMZ-100', product_title: 'Amazon item', inventory: 3 }],
        'csv_upload',
        'amazon_sp',
      )[0];

      assert.equal(takealot.sku, 'TKL-100');
      assert.equal(takealot.title, 'Takealot item');
      assert.equal(takealot.stockOnHand, 8);
      assert.equal(takealot.sellingPrice, 129.99);
      assert.equal(shopify.sku, 'SHP-100');
      assert.equal(shopify.stockOnHand, 4);
      assert.equal(shopify.sellingPrice, 89);
      assert.equal(amazon.sku, 'AMZ-100');
      assert.equal(amazon.stockOnHand, 3);
    });

    it('does not interpret unrecognized compliance values as healthy', () => {
      const [record] = normalizePayloadToUnifiedRecords(
        [
          {
            sku: 'UNKNOWN-BOOLEAN-001',
            brand_ok: 'unknown',
            has_ean: 'N/A',
            category_compliant: 'unverified',
            buy_box_owned: 'unknown',
          },
        ],
        'csv_upload',
        'amazon_sp',
      );

      assert.equal(record.hasBrandAttribute, false);
      assert.equal(record.hasBarcodeGtin, false);
      assert.equal(record.categoryCompliant, false);
      assert.equal(record.buyBoxOwned, false);
    });
  });

  describe('1. Multi-Slot Upload Strict Field Ownership, Order Aggregation & No Synthetic Defaults', () => {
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

    it('aggregates multi-line order exports by date span and preserves zero-velocity lines', () => {
      const records = mergeSlotPayloadIntoRecords(
        [],
        [
          { sku: 'ORD-AGG-1', order_id: 'O-101', order_qty: 2, order_date: '2026-11-01' },
          { sku: 'ORD-AGG-1', order_id: 'O-102', order_qty: 3, order_date: '2026-11-05' },
          { sku: 'ORD-ZERO-2', order_id: 'O-103', order_qty: 0, order_date: '2026-11-05' },
        ],
        'shopify_orders',
        'csv_upload',
      );

      const aggSku = records.find((r) => r.sku === 'ORD-AGG-1');
      const zeroSku = records.find((r) => r.sku === 'ORD-ZERO-2');
      assert.ok(aggSku);
      assert.ok(zeroSku);
      assert.equal(aggSku.unitsSold30d, 5);
      assert.equal(aggSku.dailyVelocity, 1);
      assert.equal(zeroSku.unitsSold30d, 0);
      assert.equal(zeroSku.dailyVelocity, 0);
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

  describe('2. Commercial Safety, COGS Guardrail, Evidence Auto-Verification & Currency', () => {
    it('flags missing COGS safely without false loss-making or below-cost repricing', () => {
      const noCostRec: UnifiedSkuRecord = {
        sku: 'TKL-NOCOGS-1',
        title: 'Air Fryer Missing Cost',
        category: 'Appliances',
        collection: 'Kitchen',
        channel: 'takealot',
        sourceOrigin: 'csv_upload',
        stockOnHand: 40,
        reservedStock: 0,
        inboundStock: 0,
        recommendedReorderQty: 0,
        leadTimeDays: 14,
        dailyVelocity: 3.2,
        velocityChange14dPct: 10,
        unitsSold30d: 96,
        sellingPrice: 1200,
        unitCost: 0,
        marketplaceFeePct: 14.5,
        fulfillmentCost: 60,
        shippingCost: 0,
        vatRatePct: 15,
        adCostPerUnit: 0,
        minMarginPct: 10,
        msrp: 1399,
        buyBoxPrice: 1099,
        buyBoxOwned: false,
        listingStatus: 'active',
        imageCount: 6,
        titleLength: 23,
        hasBrandAttribute: true,
        hasBarcodeGtin: true,
        attributeCompletionPct: 95,
        categoryCompliant: true,
        descriptionChars: 400,
        reviewRating: 4.6,
        returnRatePct: 1.5,
        poFillRatePct: 100,
        asnComplianceOk: true,
        chargebackRiskAmount: 0,
        dispatchSlaBreachPct: 0.5,
        syncLatencyMinutes: 4,
        lastSyncedAt: '2026-11-29T10:00:00.000Z',
        hasCatalogData: true,
        hasInventoryData: true,
        hasOrdersData: true,
        hasPricingData: true,
      };

      const econ = calculateUnitEconomics(noCostRec);
      assert.equal(econ.hasValidCost, false);
      assert.equal(econ.isLossMaking, false);
      assert.equal(econ.belowMinMargin, false);
      assert.equal(econ.netMarginPct, 0);

      const snapshot = buildWarRoomSnapshot([noCostRec], { currency: 'ZAR' });
      const repriceDec = snapshot.decisions.find((d) => d.actionType === 'reprice_buybox');
      assert.equal(repriceDec, undefined, 'Must never recommend Buy Box repricing without valid COGS');
      const marginFixDec = snapshot.decisions.find((d) => d.category === 'pricing');
      assert.equal(marginFixDec, undefined, 'Must never claim negative margin without valid COGS');
    });

    it('requires linked execution evidence before auto-verifying implemented recommendations', () => {
      const ledger: Record<string, RecommendationLifecycleRecord> = {
        'DEC-EVID-1': {
          decisionId: 'DEC-EVID-1',
          sku: 'SHP-EVID-1',
          productTitle: 'Cordless Drill',
          channel: 'shopify',
          category: 'stockout',
          actionType: 'replenish_stock',
          issue: 'Stockout Risk',
          status: 'implemented',
          presentedAt: '2026-11-25T10:00:00.000Z',
          implementedAt: '2026-11-26T10:00:00.000Z',
          lastUpdatedAt: '2026-11-26T10:00:00.000Z',
          predictedMarginRisk14d: 1800,
          predictedRecoverableMargin: 1500,
          verifiedRevenueRecovered: 0,
        },
      };

      const withoutEvidence = autoVerifyImplementedRecommendations(
        ledger,
        [],
        [],
        '2026-11-29T10:00:00.000Z',
        { 'TSK-EVID-1': { status: 'In Progress' } },
      );
      assert.equal(withoutEvidence['DEC-EVID-1'].status, 'implemented');

      const withEvidence = autoVerifyImplementedRecommendations(
        ledger,
        [],
        [],
        '2026-11-29T10:00:00.000Z',
        {
          'TSK-EVID-1': {
            status: 'In Progress',
            evidenceSummary: 'Supplier PO #PO-4491 confirmed for 120 units.',
          },
        },
      );
      assert.equal(withEvidence['DEC-EVID-1'].status, 'verified');
      assert.equal(withEvidence['DEC-EVID-1'].verifiedRevenueRecovered, 1500);
    });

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

    it('scopes revenueRecoveredThisMonth strictly to current YYYY-MM month and excludes superseded records', () => {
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
            id: 'LRN-SUPERSEDED',
            taskId: 'TSK-3',
            issueType: 'Stockout Risk',
            category: 'stockout',
            marketplace: 'shopify',
            sku: 'SKU-3',
            productTitle: 'Product 3',
            rootCause: 'Reappeared after upload',
            actionTaken: 'Reordered stock',
            assignedTeam: 'Inventory Manager',
            timeToResolveHours: 3,
            timeToResolveLabel: '3h',
            revenueAtRisk: 3000,
            recoveredRevenue: 3300,
            notes: 'Superseded regression',
            status: 'superseded',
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

  describe('3. Express Security, RBAC, Ownership Transfer, Regression Supersession & Deterministic Fallback', () => {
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

    it('sets HTTP security headers, rejects unauthenticated requests, and bootstraps first-run Owner setup', async () => {
      const unauthOps = await fetch(`${baseUrl}/api/ops/state`);
      assert.equal(unauthOps.status, 401);
      assert.equal(unauthOps.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(unauthOps.headers.get('x-frame-options'), 'SAMEORIGIN');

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

    it('enforces RBAC, ownership hijack blocks, explicit owner transfer, and suspended invite rejection', async () => {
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
        {
          id: 'mem-susp-1',
          userId: 'usr-susp-1',
          name: 'Suspended User',
          email: 'suspended@merchant.test',
          role: 'Content Manager',
          status: 'suspended',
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

      // Admin cannot hijack ownership via workspace PATCH
      const hijackPatch = await fetch(`${baseUrl}/api/saas/workspaces/current`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ ownerEmail: 'admin@merchant.test' }),
      });
      assert.equal(hijackPatch.status, 403);

      // Admin cannot call transfer-ownership
      const adminTransfer = await fetch(`${baseUrl}/api/saas/workspaces/transfer-ownership`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ newOwnerMemberId: 'mem-admin-1' }),
      });
      assert.equal(adminTransfer.status, 403);

      // Suspended member cannot be re-invited to bypass suspension
      const inviteSuspended = await fetch(`${baseUrl}/api/saas/team/invite`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${ownerToken}`,
        },
        body: JSON.stringify({ email: 'suspended@merchant.test', role: 'Content Manager' }),
      });
      assert.equal(inviteSuspended.status, 409);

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

      // Explicit Owner transfer succeeds, demotes prior owner to Admin, and logs ownership_transferred
      const transferRes = await fetch(`${baseUrl}/api/saas/workspaces/transfer-ownership`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${ownerToken}`,
        },
        body: JSON.stringify({ newOwnerMemberId: 'mem-admin-1' }),
      });
      assert.equal(transferRes.status, 200);
      const transferJson = (await transferRes.json()) as {
        saasState: {
          workspace: { ownerEmail: string };
          auditLogs: Array<{ actionType: string }>;
          teamMembers: Array<{ id: string; role: string }>;
        };
      };
      assert.equal(transferJson.saasState.workspace.ownerEmail, 'admin@merchant.test');
      assert.equal(
        transferJson.saasState.teamMembers.find((m) => m.id === ownerMemId)?.role,
        'Admin',
      );
      assert.equal(transferJson.saasState.auditLogs[0]?.actionType, 'ownership_transferred');

      // Transfer ownership back to original owner for downstream tests
      const transferBack = await fetch(`${baseUrl}/api/saas/workspaces/transfer-ownership`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ newOwnerMemberId: ownerMemId }),
      });
      assert.equal(transferBack.status, 200);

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

    it('rejects >50MB payloads, preserves partial task ownership, supersedes reopened learning history, and prevents fake clear-slot revenue', async () => {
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

      // Assign first, then send partial status update to verify omitted assignedTo/dueDate/notes are preserved
      await fetch(`${baseUrl}/api/ops/tasks/${encodeURIComponent(stockoutTask.taskId)}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${ownerToken}`,
        },
        body: JSON.stringify({
          assignedTo: 'Inventory Manager',
          dueDate: '2026-12-05',
          notes: 'Supplier PO drafted',
        }),
      }).then((r) => assert.equal(r.status, 200));

      const partialRes = await fetch(
        `${baseUrl}/api/ops/tasks/${encodeURIComponent(stockoutTask.taskId)}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${ownerToken}`,
          },
          body: JSON.stringify({ status: 'In Progress' }),
        },
      ).then((r) => r.json());

      const updatedPartialTask = (
        partialRes.snapshot.tasks as Array<{
          taskId: string;
          status: string;
          assignedTo: string;
          dueDate: string;
          notes: string;
        }>
      ).find((t) => t.taskId === stockoutTask.taskId);
      assert.equal(updatedPartialTask?.status, 'In Progress');
      assert.equal(updatedPartialTask?.assignedTo, 'Inventory Manager');
      assert.equal(updatedPartialTask?.dueDate, '2026-12-05');
      assert.equal(updatedPartialTask?.notes, 'Supplier PO drafted');

      // Resolve the task
      const resolveRes = await fetch(
        `${baseUrl}/api/ops/tasks/${encodeURIComponent(stockoutTask.taskId)}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${ownerToken}`,
          },
          body: JSON.stringify({ status: 'Resolved' }),
        },
      ).then((r) => r.json());

      assert.ok(resolveRes.snapshot.revenueRecoveredThisMonth > 0);
      const stillOpen = (
        resolveRes.snapshot.tasks as Array<{ taskId: string }>
      ).find((t) => t.taskId === stockoutTask.taskId);
      assert.equal(stillOpen, undefined, 'Resolved issue should be removed from active tasks');

      // Fresh CSV upload still showing stock_on_hand = 2 must reopen the resolved regression,
      // preserve manual assignment, and mark prior learningHistory entry as superseded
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
      const supersededLrn = (
        reuploadRes.snapshot.learningHistory as Array<{ taskId: string; status?: string }>
      ).find((l) => l.taskId === stockoutTask.taskId);
      assert.equal(supersededLrn?.status, 'superseded');
      assert.equal(reuploadRes.snapshot.revenueRecoveredThisMonth, 0);

      // Clearing a slot logs slot_cleared and creates zero fake recovered revenue
      const clearRes = await fetch(`${baseUrl}/api/ops/data-centers/clear-slot`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${ownerToken}`,
        },
        body: JSON.stringify({ slotId: 'shopify_inventory' }),
      });
      assert.equal(clearRes.status, 200);
      const clearJson = (await clearRes.json()) as {
        snapshot: { revenueRecoveredThisMonth: number };
        saasState: { auditLogs: Array<{ actionType: string }> };
      };
      assert.equal(clearJson.snapshot.revenueRecoveredThisMonth, 0);
      assert.equal(clearJson.saasState.auditLogs[0]?.actionType, 'slot_cleared');

      // Server-side pagination on /api/ops/state
      const pageRes = await fetch(`${baseUrl}/api/ops/state?page=1&pageSize=1`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
      });
      assert.equal(pageRes.status, 200);
      const pageJson = (await pageRes.json()) as {
        snapshot: {
          decisions: unknown[];
          pagination?: { page: number; pageSize: number; totalDecisions: number };
        };
      };
      assert.equal(pageJson.snapshot.pagination?.page, 1);
      assert.equal(pageJson.snapshot.pagination?.pageSize, 1);
      assert.ok(pageJson.snapshot.decisions.length <= 1);
    });

    it('returns HTTP 200 deterministic executive brief when GEMINI_API_KEY is absent', async () => {
      const prevKey = process.env.GEMINI_API_KEY;
      delete process.env.GEMINI_API_KEY;
      try {
        const res = await fetch(`${baseUrl}/api/director/ask`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${ownerToken}`,
          },
          body: JSON.stringify({ question: 'What is our highest-priority revenue risk today?' }),
        });
        assert.equal(res.status, 200);
        const json = (await res.json()) as {
          answer: {
            sourceMode?: string;
            degradedMode?: boolean;
            degradedReason?: string;
            actionPlan: unknown[];
          };
        };
        assert.equal(json.answer.sourceMode, 'deterministic');
        assert.equal(json.answer.degradedMode, true);
        assert.ok(json.answer.degradedReason);
        assert.ok(Array.isArray(json.answer.actionPlan));
      } finally {
        if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
      }
    });

    it('enforces per-IP rate limiting with 429 and Retry-After header', async () => {
      const limitedSrv = await startTestServer({ ops: 3 });
      try {
        for (let i = 0; i < 3; i++) {
          const okRes = await fetch(`${limitedSrv.baseUrl}/api/ops/state`, {
            headers: { Authorization: `Bearer ${ownerToken}` },
          });
          assert.equal(okRes.status, 200);
        }
        const blockedRes = await fetch(`${limitedSrv.baseUrl}/api/ops/state`, {
          headers: { Authorization: `Bearer ${ownerToken}` },
        });
        assert.equal(blockedRes.status, 429);
        assert.ok(blockedRes.headers.get('retry-after'));
      } finally {
        await limitedSrv.close();
      }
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

  describe('4. Performance & Scale Benchmarks (1,000, 5,000, and 10,000+ SKUs)', () => {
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

    it('evaluates 10,000 SKUs without quadratic timeout (< 6000ms)', () => {
      const records = generateSyntheticCatalog(10000);
      const t0 = performance.now();
      const snapshot = buildWarRoomSnapshot(records, { currency: 'ZAR' });
      const elapsedMs = performance.now() - t0;

      assert.equal(snapshot.records.length, 10000);
      assert.ok(snapshot.decisions.length > 0);
      assert.ok(elapsedMs < 6000, `10,000 SKU evaluation took ${elapsedMs.toFixed(1)}ms`);
    });
  });
});
