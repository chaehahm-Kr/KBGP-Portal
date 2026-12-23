import { describe, it, expect } from "vitest";
import {
  DEFAULT_GLOBAL_IMPORT_SETTINGS,
  LANDED_COST_CONTRACT_VERSION,
  calculateContainerCapacity,
  calculateOceanFclLandedCost,
  calculateTargetMarginPricing,
  computeLandedCostInputsFingerprint,
  type GlobalImportCostSettings,
} from "@/lib/landed-cost-v1";

function makeSettings(overrides?: Partial<GlobalImportCostSettings>): GlobalImportCostSettings {
  return {
    ...DEFAULT_GLOBAL_IMPORT_SETTINGS,
    containers: {
      "20FT": {
        ...DEFAULT_GLOBAL_IMPORT_SETTINGS.containers["20FT"],
        totalLogisticsCostUsd: 6000,
        maxPayloadKg: 21000,
      },
      "40FT": {
        ...DEFAULT_GLOBAL_IMPORT_SETTINGS.containers["40FT"],
        totalLogisticsCostUsd: 9000,
        maxPayloadKg: 26000,
      },
      "40HQ": {
        ...DEFAULT_GLOBAL_IMPORT_SETTINGS.containers["40HQ"],
        totalLogisticsCostUsd: 10000,
        maxPayloadKg: 26500,
      },
    },
    ...overrides,
  };
}

describe("KSN-LC-001-R1: Catalog Provisional Capacity, Planned Qty & Operational Guards", () => {
  it("CABW-001 real stored data: produces clearly labeled provisional volume-only capacity & preview while blocking operational confirmation", () => {
    // Exact CABW-001 values audited from Production Supabase:
    // 20 pcs/ctn, 43.5 x 33 x 20 cm = 0.02871 CBM, 598g/pkg (sum 11.96kg > 10kg carton), $4.80 FOB, $9,000 product override freight
    const res = calculateOceanFclLandedCost({
      fobUnitCostUsd: 4.8,
      logistics: {
        packageWeightG: 598,
        cartonPackQty: 20,
        cartonWidthCm: 43.5,
        cartonDepthCm: 33,
        cartonHeightCm: 20,
        cartonWeightKg: 10,
        storedCartonCbm: 0.02871,
      },
      globalSettings: DEFAULT_GLOBAL_IMPORT_SETTINGS, // Global 40HQ freight & payload are NULL (Not Configured)
      productOverrides: {
        logisticsCostUsd: 9000,
        otherImportCostTotalUsd: 0,
      },
    });

    expect(res.contractVersion).toBe(LANDED_COST_CONTRACT_VERSION);
    // Operational confirmation MUST stay blocked!
    expect(res.isReady).toBe(false);
    expect(res.breakdown).toBeNull();
    expect(res.eligibleForOperationalConfirmation).toBe(false);

    // Provisional volume-only capacity MUST be computed: floor(68 / 0.02871) = 2,368 cartons * 20 = 47,360 units
    expect(res.isProvisional).toBe(true);
    expect(res.capacity?.capacityStatus).toBe("PROVISIONAL_VOLUME_ONLY");
    expect(res.capacity?.limitingFactor).toBe("VOLUME_ONLY_WEIGHT_INVALID");
    expect(res.capacity?.estimatedCartons).toBe(2368);
    expect(res.capacity?.estimatedUnits).toBe(47360);
    expect(res.capacity?.estimatedTotalWeightKg).toBeNull();
    expect(res.issues.some((i) => i.code === "CARTON_WEIGHT_LESS_THAN_PACKAGES")).toBe(true);

    // Provisional breakdown for Catalog preview:
    // $9,000 / 47,360 = $0.190033... -> $0.1900, duty = $4.80 * 0.15 = $0.72, landed = $5.7100
    expect(res.provisionalBreakdown).not.toBeNull();
    expect(res.provisionalBreakdown?.importQuantity).toBe(47360);
    expect(res.provisionalBreakdown?.dutyPerUnitUsd).toBe(0.72);
    expect(res.provisionalBreakdown?.logisticsPerUnitUsd).toBeCloseTo(0.19, 4);
    expect(res.provisionalBreakdown?.landedCostPerUnitUsd).toBeCloseTo(5.71, 4);

    // Effective freight source is PRODUCT_OVERRIDE ($9,000) while Global 40HQ remains null
    expect(res.resolvedInputs.logisticsCostPerContainerUsd?.value).toBe(9000);
    expect(res.resolvedInputs.logisticsCostPerContainerUsd?.source).toBe("PRODUCT_OVERRIDE");
  });

  it("never invents capacity when volume dimensions or carton pack qty are missing/invalid", () => {
    const cap = calculateContainerCapacity(
      {
        packageWeightG: 200,
        cartonPackQty: 20,
        cartonWidthCm: null,
        cartonDepthCm: 33,
        cartonHeightCm: 20,
        cartonWeightKg: 5,
      },
      makeSettings().containers["40HQ"]
    );
    expect(cap.capacityStatus).toBe("UNAVAILABLE");
    expect(cap.isProvisional).toBe(false);
    expect(cap.estimatedCartons).toBeNull();
    expect(cap.estimatedUnits).toBeNull();
  });

  it("marks missing payload (unconfigured maxPayloadKg) as PROVISIONAL_VOLUME_ONLY and blocks operational confirmation", () => {
    const settingsNoPayload: GlobalImportCostSettings = {
      ...DEFAULT_GLOBAL_IMPORT_SETTINGS,
      containers: {
        ...DEFAULT_GLOBAL_IMPORT_SETTINGS.containers,
        "40HQ": {
          ...DEFAULT_GLOBAL_IMPORT_SETTINGS.containers["40HQ"],
          totalLogisticsCostUsd: 10000,
          maxPayloadKg: null,
        },
      },
    };
    const res = calculateOceanFclLandedCost({
      fobUnitCostUsd: 4.8,
      logistics: {
        packageWeightG: 400,
        cartonPackQty: 20,
        cartonWidthCm: 40,
        cartonDepthCm: 34,
        cartonHeightCm: 50,
        cartonWeightKg: 10,
      },
      globalSettings: settingsNoPayload,
    });
    expect(res.isReady).toBe(true);
    expect(res.isProvisional).toBe(true);
    expect(res.eligibleForOperationalConfirmation).toBe(false);
    expect(res.capacity?.capacityStatus).toBe("PROVISIONAL_VOLUME_ONLY");
    expect(res.capacity?.limitingFactor).toBe("VOLUME_ONLY_PAYLOAD_UNCONFIGURED");
    expect(res.breakdown?.landedCostPerUnitUsd).toBe(6.02);
  });

  it("preserves explicit manual planned quantity for partial loads and flags over-capacity when limit shrinks", () => {
    const settings = makeSettings();
    const logistics = {
      packageWeightG: 400,
      cartonPackQty: 20,
      cartonWidthCm: 40,
      cartonDepthCm: 34,
      cartonHeightCm: 50,
      cartonWeightKg: 10,
    };

    // Partial load 10,000 units in 40HQ (max 20,000): full $10,000 freight allocated -> $1.00/unit
    const partial = calculateOceanFclLandedCost({
      fobUnitCostUsd: 4.8,
      logistics,
      globalSettings: settings,
      productOverrides: { importQuantity: 10000, otherImportCostTotalUsd: 0 },
    });
    expect(partial.isReady).toBe(true);
    expect(partial.eligibleForOperationalConfirmation).toBe(true);
    expect(partial.breakdown?.logisticsPerUnitUsd).toBe(1.0);
    expect(partial.breakdown?.otherImportCostPerUnitUsd).toBe(0);
    expect(partial.breakdown?.landedCostPerUnitUsd).toBe(6.52);

    // Same explicit 10,000 quantity on 20FT (max 8,220 units -> floor(28/0.068)=411 ctns * 20 = 8,220) -> OVER_CONTAINER_CAPACITY
    const overOn20ft = calculateOceanFclLandedCost({
      fobUnitCostUsd: 4.8,
      logistics,
      globalSettings: settings,
      productOverrides: { containerType: "20FT", importQuantity: 10000 },
    });
    expect(overOn20ft.isReady).toBe(false);
    expect(overOn20ft.provisionalBreakdown).toBeNull();
    expect(overOn20ft.issues.some((i) => i.code === "OVER_CONTAINER_CAPACITY")).toBe(true);
  });

  it("matches required arithmetic fixture: FOB $4.80, Qty 20,000, Logistics $10,000, 15% FOB duty -> Landed $6.02, Wholesale $8.60, SRP $21.50", () => {
    const res = calculateOceanFclLandedCost({
      fobUnitCostUsd: 4.8,
      logistics: {
        packageWeightG: 400,
        cartonPackQty: 20,
        cartonWidthCm: 40,
        cartonDepthCm: 34,
        cartonHeightCm: 50,
        cartonWeightKg: 10,
      },
      globalSettings: makeSettings(),
      productOverrides: { otherImportCostTotalUsd: 0 },
    });
    expect(res.isReady).toBe(true);
    expect(res.isProvisional).toBe(false);
    expect(res.eligibleForOperationalConfirmation).toBe(true);
    expect(res.breakdown?.landedCostPerUnitUsd).toBe(6.02);

    const pricing = calculateTargetMarginPricing({
      landedCostPerUnitUsd: res.breakdown!.landedCostPerUnitUsd,
      letustoTargetMarginPct: 30,
      retailerTargetMarginPct: 60,
    });
    expect(pricing.recommendedWholesaleUsd).toBe(8.6);
    expect(pricing.recommendedSrpUsd).toBe(21.5);
  });

  it("detects stale inputs when container freight or logistics change", () => {
    const base = {
      fobUnitCostUsd: 4.8,
      logistics: { cartonPackQty: 20, cartonWidthCm: 43.5, cartonDepthCm: 33, cartonHeightCm: 20, cartonWeightKg: 10 },
      settingsVersion: 1,
      dutyEstimationBasis: "FOB_VALUE",
      containerConfigSnapshot: {
        containerType: "40HQ" as const,
        totalLogisticsCostUsd: null,
        availableCargoCbm: 68,
        maxPayloadKg: null,
        loadingEfficiencyPct: 100,
      },
      overrides: { logisticsCostUsd: 9000 },
    };
    const fp1 = computeLandedCostInputsFingerprint(base);
    const fp2 = computeLandedCostInputsFingerprint({
      ...base,
      logistics: { ...base.logistics, cartonWeightKg: 12.5 },
    });
    expect(fp1).not.toBe(fp2);
  });
});
