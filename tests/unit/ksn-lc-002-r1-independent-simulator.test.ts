import { describe, it, expect } from "vitest";
import {
  DEFAULT_GLOBAL_IMPORT_SETTINGS,
  calculateExpressLandedCost,
  calculateOceanFclLandedCost,
  calculateTargetMarginPricing,
  type GlobalImportCostSettings,
  type ProductLandedCostEstimateRecord,
} from "@/lib/landed-cost-v1";
import {
  buildSimulationSnapshotFromProduct,
  buildStandaloneSimulationSnapshot,
  evaluateProvisionalStatus,
  extractEngineInputsFromSnapshot,
  restoreSimulationSnapshotFromSaved,
  type CatalogProductForSimulator,
} from "@/lib/landed-cost-v1/simulator-snapshot";
import { buildExpressVsOceanComparison } from "@/lib/landed-cost-v1/trading-simulator-helpers";

function makeSettings(overrides?: Partial<GlobalImportCostSettings>): GlobalImportCostSettings {
  return {
    ...DEFAULT_GLOBAL_IMPORT_SETTINGS,
    version: 1,
    defaultDutyRatePct: 15,
    defaultContainerType: "40HQ",
    letustoTargetMarginPct: 30,
    retailerTargetMarginPct: 60,
    ...overrides,
  };
}

const CABW_001_PRODUCT: CatalogProductForSimulator = {
  id: "d626c9f1-36a9-4c5d-a130-01f67266d9dc",
  name: "클린올바디워시",
  letusto_sku: "CABW-001",
  price_usd_fob: 4.8,
  package_width: 8,
  package_depth: 7.5,
  package_height: 18,
  package_weight: 598,
  carton_pack_qty: 20,
  carton_width: 43.5,
  carton_depth: 33,
  carton_height: 20,
  carton_weight: 10, // Inconsistent: 598g x 20 = 11.96kg > 10kg
  trading_wholesale_price: 9.5,
  trading_srp_price: 22.0,
  trading_map_price: 19.95,
};

const CABW_001_ESTIMATE: ProductLandedCostEstimateRecord = {
  productId: CABW_001_PRODUCT.id,
  estimationMode: "AUTO",
  shippingMethod: "OCEAN_FCL",
  overrides: {
    containerType: null,
    dutyRatePct: null,
    logisticsCostUsd: 9000,
    importQuantity: null,
    otherImportCostTotalUsd: 0,
    loadingEfficiencyPct: null,
    letustoTargetMarginPct: null,
    retailerTargetMarginPct: null,
  },
  manualLandedCostUsd: null,
  manualReason: null,
  manualSource: null,
  calculatedLandedCostUsd: null,
  calculatedSnapshot: null,
  settingsVersionUsed: 1,
  inputsFingerprint: null,
};

describe("KSN-LC-002-R1 Independent Pricing Simulator", () => {
  it("supports standalone simulation without any product and never fabricates freight or capacity", () => {
    const settings = makeSettings(); // 40HQ freight is null (Not Configured)
    const snap = buildStandaloneSimulationSnapshot(settings);

    expect(snap.sourceMode).toBe("STANDALONE");
    expect(snap.sourceProductId).toBeNull();
    expect(snap.containerType).toBe("40HQ");
    expect(snap.letustoTargetMarginPct).toBe(30);
    expect(snap.retailerTargetMarginPct).toBe(60);
    expect(snap.missingFields.length).toBeGreaterThan(0);

    // Missing freight must NOT be treated as $0
    const edited = {
      ...snap,
      fobUnitCostUsdStr: "4.80",
      cartonPackQtyStr: "20",
      cartonWidthCmStr: "40",
      cartonDepthCmStr: "40",
      cartonHeightCmStr: "42.5",
      cartonWeightKgStr: "11",
      packageWeightGStr: "500",
      otherImportCostTotalStr: "0",
    };
    const { fobUnitCostUsd, logistics, scenarioOverrides } = extractEngineInputsFromSnapshot(edited);
    const resMissingFreight = calculateOceanFclLandedCost({
      fobUnitCostUsd,
      logistics,
      globalSettings: settings,
      scenarioOverrides,
      purpose: "SIMULATED_SCENARIO",
    });
    expect(resMissingFreight.isReady).toBe(false);
    expect(resMissingFreight.issues.some((i) => i.code === "CONTAINER_FREIGHT_NOT_CONFIGURED")).toBe(true);
  });

  it("matches exact Owner arithmetic fixture (FOB $4.80, Qty 20,000, Freight $10,000, Duty 15%, Other $0)", () => {
    const settings = makeSettings();
    const snap = {
      ...buildStandaloneSimulationSnapshot(settings),
      fobUnitCostUsdStr: "4.80",
      cartonPackQtyStr: "20",
      cartonWidthCmStr: "40",
      cartonDepthCmStr: "40",
      cartonHeightCmStr: "42.5",
      cartonWeightKgStr: "11",
      packageWeightGStr: "500",
      containerFreightOverrideStr: "10000",
      otherImportCostTotalStr: "0",
    };

    const { fobUnitCostUsd, logistics, scenarioOverrides } = extractEngineInputsFromSnapshot(snap);
    const res = calculateOceanFclLandedCost({
      fobUnitCostUsd,
      logistics,
      globalSettings: settings,
      scenarioOverrides,
      purpose: "SIMULATED_SCENARIO",
    });

    expect(res.isReady).toBe(true);
    expect(res.capacity?.estimatedUnits).toBe(20000);
    expect(res.breakdown?.importQuantity).toBe(20000);
    expect(res.breakdown?.otherImportCostTotalUsd).toBe(0);
    expect(res.breakdown?.landedCostPerUnitUsd).toBe(6.02);

    const pricing = calculateTargetMarginPricing({
      landedCostPerUnitUsd: res.breakdown!.landedCostPerUnitUsd,
      letustoTargetMarginPct: snap.letustoTargetMarginPct,
      retailerTargetMarginPct: snap.retailerTargetMarginPct,
    });
    expect(pricing.recommendedWholesaleUsd).toBe(8.6);
    expect(pricing.recommendedSrpUsd).toBe(21.5);
  });

  it("copies CABW-001 with its $9,000 override into an editable snapshot without mutating source and flags 11.96kg vs 10kg", () => {
    const settings = makeSettings();
    const snap = buildSimulationSnapshotFromProduct(CABW_001_PRODUCT, CABW_001_ESTIMATE, settings);

    expect(snap.sourceMode).toBe("CATALOG_COPY");
    expect(snap.sourceProductId).toBe(CABW_001_PRODUCT.id);
    expect(snap.fobUnitCostUsdStr).toBe("4.8");
    expect(snap.containerFreightOverrideStr).toBe("9000");
    expect(snap.copiedOverrideSummary.some((s) => s.includes("9,000"))).toBe(true);
    expect(snap.missingFields.some((m) => m.includes("11.96kg"))).toBe(true);
    expect(snap.referenceCurrentWholesaleUsd).toBe(9.5);
    expect(snap.referenceCurrentSrpUsd).toBe(22.0);

    // Editing snapshot must NOT mutate original Catalog product or estimate record
    const edited = { ...snap, fobUnitCostUsdStr: "5.25", cartonWeightKgStr: "12.5", isDirty: true };
    expect(CABW_001_PRODUCT.price_usd_fob).toBe(4.8);
    expect(CABW_001_PRODUCT.carton_weight).toBe(10);
    expect(CABW_001_ESTIMATE.overrides.logisticsCostUsd).toBe(9000);
    expect(edited.isDirty).toBe(true);

    // Original unedited CABW-001 snapshot triggers provisional/blocking status for operational confirmation
    const { fobUnitCostUsd, logistics, scenarioOverrides } = extractEngineInputsFromSnapshot(snap);
    const res = calculateOceanFclLandedCost({
      fobUnitCostUsd,
      logistics,
      globalSettings: settings,
      scenarioOverrides,
      purpose: "SIMULATED_SCENARIO",
    });
    const prov = evaluateProvisionalStatus(res);
    expect(prov.isProvisional).toBe(true);
    expect(prov.blocksOperationalConfirmation).toBe(true);
    // Contract v1.1.0: volume-only provisional preview is available while operational confirmation stays blocked
    expect(res.eligibleForOperationalConfirmation).toBe(false);
    expect(res.provisionalBreakdown).not.toBeNull();
    expect(res.provisionalBreakdown?.importQuantity).toBe(47360);
    expect(res.provisionalBreakdown?.totalLogisticsCostUsd).toBe(9000);
  });

  it("retains manual partial Planned Import Quantity separately from Max Capacity", () => {
    const settings = makeSettings();
    const snap = {
      ...buildStandaloneSimulationSnapshot(settings),
      fobUnitCostUsdStr: "4.80",
      cartonPackQtyStr: "20",
      cartonWidthCmStr: "40",
      cartonDepthCmStr: "40",
      cartonHeightCmStr: "42.5",
      cartonWeightKgStr: "11",
      packageWeightGStr: "500",
      containerFreightOverrideStr: "10000",
      plannedImportQtyStr: "5000", // Manual partial quantity
    };

    const { fobUnitCostUsd, logistics, scenarioOverrides } = extractEngineInputsFromSnapshot(snap);
    const res = calculateOceanFclLandedCost({
      fobUnitCostUsd,
      logistics,
      globalSettings: settings,
      scenarioOverrides,
      purpose: "SIMULATED_SCENARIO",
    });

    expect(res.isReady).toBe(true);
    expect(res.capacity?.estimatedUnits).toBe(20000); // Max Capacity stays 20,000
    expect(res.breakdown?.importQuantity).toBe(5000); // Planned Qty retained at 5,000
    expect(res.breakdown?.logisticsPerUnitUsd).toBe(2.0); // Full $10,000 / 5,000
    expect(res.breakdown?.landedCostPerUnitUsd).toBe(7.52);
  });

  it("restores both V1 Ocean FCL editable snapshots and legacy Express saved calculations", () => {
    const settings = makeSettings();
    const originalSnap = {
      ...buildStandaloneSimulationSnapshot(settings),
      fobUnitCostUsdStr: "4.80",
      containerFreightOverrideStr: "10000",
      plannedImportQtyStr: "12000",
      isDirty: true,
    };

    const restoredV1 = restoreSimulationSnapshotFromSaved(
      {
        id: "calc-v1",
        name: "Ocean 40HQ Partial",
        shipping_method: "OCEAN_FCL",
        container_type: "40HQ",
        landed_cost_v1_snapshot: { editableSnapshot: originalSnap },
      },
      settings
    );
    expect(restoredV1.sourceMode).toBe("SAVED_SNAPSHOT");
    expect(restoredV1.isDirty).toBe(false);
    expect(restoredV1.containerFreightOverrideStr).toBe("10000");
    expect(restoredV1.plannedImportQtyStr).toBe("12000");

    const restoredLegacy = restoreSimulationSnapshotFromSaved(
      {
        id: "calc-legacy",
        name: "Legacy Express 10%",
        supplier_unit_price: 3.5,
        import_quantity: 1000,
        import_tax_cost_percentage: 10,
        package_weight_kg: 0.15,
      },
      settings
    );
    expect(restoredLegacy.shippingMethod).toBe("EXPRESS_TWODAY");
    expect(restoredLegacy.fobUnitCostUsdStr).toBe("3.5");
    expect(restoredLegacy.plannedImportQtyStr).toBe("1000");
    expect(restoredLegacy.dutyRateOverrideStr).toBe("10");
    expect(restoredLegacy.packageWeightGStr).toBe("150");
  });

  it("discloses differing quantities in Ocean FCL vs Express comparison", () => {
    const settings = makeSettings();
    const ocean = calculateOceanFclLandedCost({
      fobUnitCostUsd: 4.8,
      logistics: {
        packageWeightG: 500,
        cartonPackQty: 20,
        cartonWidthCm: 40,
        cartonDepthCm: 40,
        cartonHeightCm: 42.5,
        cartonWeightKg: 11,
      },
      globalSettings: settings,
      scenarioOverrides: { logisticsCostUsd: 10000 },
      purpose: "SIMULATED_SCENARIO",
    });
    const express = calculateExpressLandedCost({
      fobUnitCostUsd: 4.8,
      importQuantity: 1000,
      expressShippingTotalUsd: 1500,
      globalSettings: settings,
      purpose: "SIMULATED_SCENARIO",
    });
    const comp = buildExpressVsOceanComparison({
      expressResult: express,
      oceanResult: ocean,
      letustoTargetMarginPct: 30,
      retailerTargetMarginPct: 60,
    });
    expect(comp.isPureShippingMethodComparison).toBe(false);
    expect(comp.assumptionDifferences.some((d) => d.includes("20,000"))).toBe(true);
    expect(comp.lowerCostMethod).toBe("OCEAN_FCL");
  });
});
