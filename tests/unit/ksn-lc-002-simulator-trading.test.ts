import { describe, it, expect } from "vitest";
import {
  DEFAULT_GLOBAL_IMPORT_SETTINGS,
  calculateExpressLandedCost,
  calculateOceanFclLandedCost,
  calculateTargetMarginPricing,
  type GlobalImportCostSettings,
  type ProductLogisticsInput,
} from "@/lib/landed-cost-v1";
import {
  buildExpressVsOceanComparison,
  computeOperationalCostConfirmationPreview,
  computeOperationalCostRelevanceFingerprint,
  resolveTradingEffectiveCostState,
} from "@/lib/landed-cost-v1/trading-simulator-helpers";

function makeQaSettings(overrides?: Partial<GlobalImportCostSettings>): GlobalImportCostSettings {
  return {
    ...DEFAULT_GLOBAL_IMPORT_SETTINGS,
    version: 2,
    defaultDutyRatePct: 15,
    letustoTargetMarginPct: 30,
    retailerTargetMarginPct: 60,
    containers: {
      ...DEFAULT_GLOBAL_IMPORT_SETTINGS.containers,
      "20FT": {
        ...DEFAULT_GLOBAL_IMPORT_SETTINGS.containers["20FT"],
        totalLogisticsCostUsd: 6500,
        availableCargoCbm: 28,
        maxPayloadKg: 21000,
        loadingEfficiencyPct: 100,
      },
      "40FT": {
        ...DEFAULT_GLOBAL_IMPORT_SETTINGS.containers["40FT"],
        totalLogisticsCostUsd: 9000,
        availableCargoCbm: 58,
        maxPayloadKg: 26000,
        loadingEfficiencyPct: 100,
      },
      "40HQ": {
        ...DEFAULT_GLOBAL_IMPORT_SETTINGS.containers["40HQ"],
        totalLogisticsCostUsd: 10000,
        availableCargoCbm: 68,
        maxPayloadKg: 26000,
        loadingEfficiencyPct: 100,
      },
    },
    ...overrides,
  };
}

// 40 x 40 x 42.5 cm = 0.068 CBM => 68 / 0.068 = 1,000 cartons * 20 EA = 20,000 units
const FIXTURE_LOGISTICS: ProductLogisticsInput = {
  packageWeightG: 500,
  cartonPackQty: 20,
  cartonWidthCm: 40,
  cartonDepthCm: 40,
  cartonHeightCm: 42.5,
  cartonWeightKg: 11,
};

describe("KSN-LC-002 Pricing Simulator & Trading Operational Cost Integration", () => {
  it("21A: guarantees cross-menu consistency (Catalog = Simulator = Trading) on Owner fixture", () => {
    const settings = makeQaSettings();
    const catalog = calculateOceanFclLandedCost({
      fobUnitCostUsd: 4.8,
      logistics: FIXTURE_LOGISTICS,
      globalSettings: settings,
      purpose: "ESTIMATED_CATALOG",
    });
    const simulator = calculateOceanFclLandedCost({
      fobUnitCostUsd: 4.8,
      logistics: FIXTURE_LOGISTICS,
      globalSettings: settings,
      purpose: "SIMULATED_SCENARIO",
    });
    const trading = calculateOceanFclLandedCost({
      fobUnitCostUsd: 4.8,
      logistics: FIXTURE_LOGISTICS,
      globalSettings: settings,
      purpose: "CONFIRMED_OPERATIONAL",
    });

    for (const res of [catalog, simulator, trading]) {
      expect(res.isReady).toBe(true);
      expect(res.breakdown?.importQuantity).toBe(20000);
      expect(res.breakdown?.logisticsPerUnitUsd).toBe(0.5);
      expect(res.breakdown?.dutyPerUnitUsd).toBe(0.72);
      expect(res.breakdown?.importCostPerUnitUsd).toBe(1.22);
      expect(res.breakdown?.landedCostPerUnitUsd).toBe(6.02);
    }

    const pricing = calculateTargetMarginPricing({
      landedCostPerUnitUsd: simulator.breakdown!.landedCostPerUnitUsd,
      letustoTargetMarginPct: 30,
      retailerTargetMarginPct: 60,
    });
    expect(pricing.recommendedWholesaleUsd).toBe(8.6);
    expect(pricing.recommendedSrpUsd).toBe(21.5);
  });

  it("21B: warns on CABW-001 carton weight inconsistency (598g x 20 = 11.96kg > 10kg) while permitting CBM estimate per Owner R2 policy", () => {
    const settings = makeQaSettings();
    const res = calculateOceanFclLandedCost({
      fobUnitCostUsd: 4.8,
      logistics: {
        packageWeightG: 598,
        cartonPackQty: 20,
        cartonWidthCm: 40,
        cartonDepthCm: 40,
        cartonHeightCm: 42.5,
        cartonWeightKg: 10,
      },
      globalSettings: settings,
      purpose: "SIMULATED_SCENARIO",
    });
    expect(res.isReady).toBe(true);
    expect(res.isProvisional).toBe(true);
    expect(res.eligibleForOperationalConfirmation).toBe(true);
    expect(res.issues.some((i) => i.code === "CARTON_WEIGHT_LESS_THAN_PACKAGES" && i.severity === "WARNING")).toBe(true);
  });

  it("21D: handles partial FCL full-container allocation, over-capacity block, and multi-container opt-in", () => {
    const settings = makeQaSettings();

    // Partial FCL: 5,000 units still carries full $10,000 container freight => $2.00/unit
    const partial = calculateOceanFclLandedCost({
      fobUnitCostUsd: 4.8,
      logistics: FIXTURE_LOGISTICS,
      globalSettings: settings,
      scenarioOverrides: { importQuantity: 5000 },
      purpose: "SIMULATED_SCENARIO",
    });
    expect(partial.isReady).toBe(true);
    expect(partial.containerCount).toBe(1);
    expect(partial.breakdown?.logisticsPerUnitUsd).toBe(2.0);
    expect(partial.breakdown?.landedCostPerUnitUsd).toBe(7.52);

    // Over-capacity with allowMultiContainer=false => BLOCKED
    const overBlocked = calculateOceanFclLandedCost({
      fobUnitCostUsd: 4.8,
      logistics: FIXTURE_LOGISTICS,
      globalSettings: settings,
      scenarioOverrides: { importQuantity: 25000 },
      allowMultiContainer: false,
      purpose: "SIMULATED_SCENARIO",
    });
    expect(overBlocked.isReady).toBe(false);
    expect(overBlocked.issues.some((i) => i.code === "OVER_CONTAINER_CAPACITY")).toBe(true);

    // Over-capacity with allowMultiContainer=true => 2 containers ($20,000)
    const overMulti = calculateOceanFclLandedCost({
      fobUnitCostUsd: 4.8,
      logistics: FIXTURE_LOGISTICS,
      globalSettings: settings,
      scenarioOverrides: { importQuantity: 25000 },
      allowMultiContainer: true,
      purpose: "SIMULATED_SCENARIO",
    });
    expect(overMulti.isReady).toBe(true);
    expect(overMulti.containerCount).toBe(2);
    expect(overMulti.breakdown?.totalLogisticsCostUsd).toBe(20000);
    expect(overMulti.breakdown?.logisticsPerUnitUsd).toBe(0.8);
  });

  it("21C: Express Freight blocks missing quote (never substitutes $0) and calculates valid quote", () => {
    const settings = makeQaSettings();
    const missing = calculateExpressLandedCost({
      fobUnitCostUsd: 4.8,
      importQuantity: 1000,
      expressShippingTotalUsd: null,
      globalSettings: settings,
    });
    expect(missing.isReady).toBe(false);
    expect(missing.issues.some((i) => i.code === "EXPRESS_QUOTE_MISSING")).toBe(true);

    const valid = calculateExpressLandedCost({
      fobUnitCostUsd: 4.8,
      importQuantity: 1000,
      expressShippingTotalUsd: 1800,
      shippingQuoteSource: "TWODAY_API",
      globalSettings: settings,
    });
    expect(valid.isReady).toBe(true);
    expect(valid.breakdown?.logisticsPerUnitUsd).toBe(1.8);
    expect(valid.breakdown?.dutyPerUnitUsd).toBe(0.72);
    expect(valid.breakdown?.landedCostPerUnitUsd).toBe(7.32);
  });

  it("8: Express vs Ocean comparison detects different quantities and computes unit savings", () => {
    const settings = makeQaSettings();
    const ocean = calculateOceanFclLandedCost({
      fobUnitCostUsd: 4.8,
      logistics: FIXTURE_LOGISTICS,
      globalSettings: settings,
      purpose: "SIMULATED_SCENARIO",
    });
    const express = calculateExpressLandedCost({
      fobUnitCostUsd: 4.8,
      importQuantity: 1000,
      expressShippingTotalUsd: 1800,
      globalSettings: settings,
    });

    const diffQtyComp = buildExpressVsOceanComparison({
      expressResult: express,
      oceanResult: ocean,
      letustoTargetMarginPct: 30,
      retailerTargetMarginPct: 60,
    });
    expect(diffQtyComp.isPureShippingMethodComparison).toBe(false);
    expect(diffQtyComp.assumptionDifferences.length).toBeGreaterThan(0);
    expect(diffQtyComp.lowerCostMethod).toBe("OCEAN_FCL");
    expect(diffQtyComp.unitSavingsUsd).toBe(1.3);

    // Same-quantity comparison
    const expressSameQty = calculateExpressLandedCost({
      fobUnitCostUsd: 4.8,
      importQuantity: 20000,
      expressShippingTotalUsd: 36000,
      globalSettings: settings,
    });
    const sameQtyComp = buildExpressVsOceanComparison({
      expressResult: expressSameQty,
      oceanResult: ocean,
      letustoTargetMarginPct: 30,
      retailerTargetMarginPct: 60,
    });
    expect(sameQtyComp.isPureShippingMethodComparison).toBe(true);
  });

  it("13 & 18: preserves legacy manual overrides without falsely marking confirmed and never displays $0.00 for unknown cost", () => {
    const settings = makeQaSettings();
    const liveAuto = calculateOceanFclLandedCost({
      fobUnitCostUsd: 4.8,
      logistics: FIXTURE_LOGISTICS,
      globalSettings: settings,
    });

    const unknown = resolveTradingEffectiveCostState({
      overrideLandedCost: 0,
      overrideReason: null,
      overrideUpdatedAt: null,
      baseInboundLandedCost: 0,
      confirmedSource: null,
      confirmedAt: null,
      confirmedByName: null,
      confirmedFingerprint: null,
      confirmedSettingsVersion: null,
      confirmedSnapshot: null,
      currentRelevanceFingerprint: "fp-1",
      liveAutoEstimate: liveAuto,
    });
    expect(unknown.state).toBe("UNCONFIRMED_NOT_AVAILABLE");
    expect(unknown.effectiveCostUsd).toBeNull();
    expect(unknown.displayCost).toBe("Unconfirmed / Not Available");

    const legacy = resolveTradingEffectiveCostState({
      overrideLandedCost: 5.5,
      overrideReason: "Old manual cost",
      overrideUpdatedAt: "2026-01-10T00:00:00Z",
      baseInboundLandedCost: null,
      confirmedSource: null,
      confirmedAt: null,
      confirmedByName: null,
      confirmedFingerprint: null,
      confirmedSettingsVersion: null,
      confirmedSnapshot: null,
      currentRelevanceFingerprint: "fp-1",
      liveAutoEstimate: liveAuto,
    });
    expect(legacy.state).toBe("LEGACY_UNCONFIRMED_OVERRIDE");
    expect(legacy.effectiveCostUsd).toBe(5.5);
    expect(legacy.isLegacyUnconfirmed).toBe(true);
  });

  it("16: Stale / Review Required detects real cost input changes while ignoring target margin and overridden globals", () => {
    const settingsV1 = makeQaSettings();
    const fpInitial = computeOperationalCostRelevanceFingerprint({
      fobUnitCostUsd: 4.8,
      logistics: FIXTURE_LOGISTICS,
      globalSettings: settingsV1,
    });

    // Target margin change ONLY -> must NOT trigger cost review alert
    const settingsMarginChanged = makeQaSettings({ letustoTargetMarginPct: 35, retailerTargetMarginPct: 55 });
    const fpMarginOnly = computeOperationalCostRelevanceFingerprint({
      fobUnitCostUsd: 4.8,
      logistics: FIXTURE_LOGISTICS,
      globalSettings: settingsMarginChanged,
    });
    expect(fpMarginOnly).toBe(fpInitial);

    // Product overrides freight to $12,000 -> global freight change must NOT false-trigger
    const fpProdOvBefore = computeOperationalCostRelevanceFingerprint({
      fobUnitCostUsd: 4.8,
      logistics: FIXTURE_LOGISTICS,
      globalSettings: settingsV1,
      productOverrides: { logisticsCostUsd: 12000 },
    });
    const settingsGlobalFreightChanged = makeQaSettings();
    settingsGlobalFreightChanged.containers["40HQ"].totalLogisticsCostUsd = 14000;
    const fpProdOvAfter = computeOperationalCostRelevanceFingerprint({
      fobUnitCostUsd: 4.8,
      logistics: FIXTURE_LOGISTICS,
      globalSettings: settingsGlobalFreightChanged,
      productOverrides: { logisticsCostUsd: 12000 },
    });
    expect(fpProdOvAfter).toBe(fpProdOvBefore);

    // FOB changes from $4.80 -> $5.20 -> MUST trigger Review Required while preserving confirmed $6.02
    const fpFobChanged = computeOperationalCostRelevanceFingerprint({
      fobUnitCostUsd: 5.2,
      logistics: FIXTURE_LOGISTICS,
      globalSettings: settingsV1,
    });
    expect(fpFobChanged).not.toBe(fpInitial);

    const newEstimate = calculateOceanFclLandedCost({
      fobUnitCostUsd: 5.2,
      logistics: FIXTURE_LOGISTICS,
      globalSettings: settingsV1,
    });
    const state = resolveTradingEffectiveCostState({
      overrideLandedCost: 6.02,
      overrideReason: "Confirmed v1",
      overrideUpdatedAt: "2026-12-22T00:00:00Z",
      baseInboundLandedCost: null,
      confirmedSource: "CATALOG_ESTIMATE",
      confirmedAt: "2026-12-22T00:00:00Z",
      confirmedByName: "QA Admin",
      confirmedFingerprint: fpInitial,
      confirmedSettingsVersion: 2,
      confirmedSnapshot: null,
      currentRelevanceFingerprint: fpFobChanged,
      liveAutoEstimate: newEstimate,
    });
    expect(state.state).toBe("CONFIRMED_OPERATIONAL");
    expect(state.effectiveCostUsd).toBe(6.02); // Preserved!
    expect(state.reviewRequired).toBe(true);
    expect(state.latestAutoEstimateUsd).toBe(6.48); // $5.20 + $0.50 + $0.78
  });

  it("15: Selling Price Protection recalculates gross margins while keeping wholesale/SRP unchanged", () => {
    const preview = computeOperationalCostConfirmationPreview({
      previousEffectiveCostUsd: 5.0,
      proposedCostUsd: 6.02,
      currentWholesaleUsd: 10.0,
      currentSrpUsd: 25.0,
      letustoTargetMarginPct: 30,
      retailerTargetMarginPct: 60,
    });
    expect(preview.sellingPricesUnchanged).toBe(true);
    expect(preview.currentWholesaleUsd).toBe(10.0);
    expect(preview.currentSrpUsd).toBe(25.0);
    expect(preview.existingPricing.existingComparison.letustoGrossMarginPct).toBe(50);
    expect(preview.proposedPricing.existingComparison.letustoGrossMarginPct).toBe(39.8);
    expect(preview.proposedPricing.recommendedWholesaleUsd).toBe(8.6);
    expect(preview.proposedPricing.recommendedSrpUsd).toBe(21.5);
  });
});
