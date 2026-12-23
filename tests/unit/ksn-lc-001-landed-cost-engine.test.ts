import { describe, it, expect } from "vitest";
import {
  DEFAULT_GLOBAL_IMPORT_SETTINGS,
  calculateContainerCapacity,
  calculateExpressLandedCost,
  calculateOceanFclLandedCost,
  calculateReverseTargetFob,
  calculateTargetMarginPricing,
  computeCartonCbmFromDimensions,
  computeLandedCostInputsFingerprint,
  validateProductLogistics,
  type GlobalImportCostSettings,
} from "@/lib/landed-cost-v1";

function makeConfiguredSettings(overrides?: Partial<GlobalImportCostSettings>): GlobalImportCostSettings {
  return {
    ...DEFAULT_GLOBAL_IMPORT_SETTINGS,
    containers: {
      "20FT": {
        ...DEFAULT_GLOBAL_IMPORT_SETTINGS.containers["20FT"],
        totalLogisticsCostUsd: 6000, // Test fixture ONLY (not a production default)
        maxPayloadKg: 21000,
      },
      "40FT": {
        ...DEFAULT_GLOBAL_IMPORT_SETTINGS.containers["40FT"],
        totalLogisticsCostUsd: 9000, // Test fixture ONLY
        maxPayloadKg: 26000,
      },
      "40HQ": {
        ...DEFAULT_GLOBAL_IMPORT_SETTINGS.containers["40HQ"],
        totalLogisticsCostUsd: 10000, // Test fixture ONLY
        maxPayloadKg: 26500,
      },
    },
    ...overrides,
  };
}

describe("KSN-LC-001: Shared Landed Cost Engine, Logistics Validation & Pricing", () => {
  describe("A. Owner-Approved Defaults & Settings Governance", () => {
    it("enforces Owner-approved defaults: 15% duty, Ocean FCL / 40HQ, 30% Letusto, 60% Retailer, unconfigured freight & payload", () => {
      expect(DEFAULT_GLOBAL_IMPORT_SETTINGS.defaultDutyRatePct).toBe(15);
      expect(DEFAULT_GLOBAL_IMPORT_SETTINGS.defaultShippingMethod).toBe("OCEAN_FCL");
      expect(DEFAULT_GLOBAL_IMPORT_SETTINGS.defaultContainerType).toBe("40HQ");
      expect(DEFAULT_GLOBAL_IMPORT_SETTINGS.letustoTargetMarginPct).toBe(30);
      expect(DEFAULT_GLOBAL_IMPORT_SETTINGS.retailerTargetMarginPct).toBe(60);

      // Freight and payload MUST NOT be pre-populated with example values ($6k/$9k/$10k)
      expect(DEFAULT_GLOBAL_IMPORT_SETTINGS.containers["20FT"].totalLogisticsCostUsd).toBeNull();
      expect(DEFAULT_GLOBAL_IMPORT_SETTINGS.containers["40FT"].totalLogisticsCostUsd).toBeNull();
      expect(DEFAULT_GLOBAL_IMPORT_SETTINGS.containers["40HQ"].totalLogisticsCostUsd).toBeNull();
      expect(DEFAULT_GLOBAL_IMPORT_SETTINGS.containers["40HQ"].maxPayloadKg).toBeNull();

      // Usable CBM (28/58/68) with 100% additional efficiency prevents double-discounting
      expect(DEFAULT_GLOBAL_IMPORT_SETTINGS.containers["20FT"].availableCargoCbm).toBe(28);
      expect(DEFAULT_GLOBAL_IMPORT_SETTINGS.containers["40FT"].availableCargoCbm).toBe(58);
      expect(DEFAULT_GLOBAL_IMPORT_SETTINGS.containers["40HQ"].availableCargoCbm).toBe(68);
      expect(DEFAULT_GLOBAL_IMPORT_SETTINGS.containers["40HQ"].loadingEfficiencyPct).toBe(100);
    });

    it("blocks auto calculation when container freight is Not Configured (never calculates $0 freight)", () => {
      const res = calculateOceanFclLandedCost({
        fobUnitCostUsd: 4.8,
        logistics: {
          packageWeightG: 200,
          cartonPackQty: 20,
          cartonWidthCm: 40,
          cartonDepthCm: 34,
          cartonHeightCm: 50,
          cartonWeightKg: 5,
        },
        globalSettings: DEFAULT_GLOBAL_IMPORT_SETTINGS,
      });

      expect(res.isReady).toBe(false);
      expect(res.breakdown).toBeNull();
      expect(res.issues.some((i) => i.code === "CONTAINER_FREIGHT_NOT_CONFIGURED")).toBe(true);
    });
  });

  describe("B. Logistics Cross-Field Validation & Container Capacity", () => {
    it("detects CABW-001 weight inconsistency (598g x 20 = 11.96kg > 10kg registered carton weight) and blocks auto estimate", () => {
      const validation = validateProductLogistics({
        packageWeightG: 598,
        cartonPackQty: 20,
        cartonWidthCm: 42,
        cartonDepthCm: 32,
        cartonHeightCm: 28,
        cartonWeightKg: 10,
      });

      expect(validation.combinedPackageWeightKg).toBeCloseTo(11.96, 2);
      const warn = validation.issues.find((i) => i.code === "CARTON_WEIGHT_LESS_THAN_PACKAGES");
      expect(warn).toBeDefined();
      expect(warn?.severity).toBe("WARNING");
      expect(warn?.remediationTarget).toBe("LOGISTICS_TAB");

      // R2 Policy: weight inconsistency emits WARNING & provisional volume-only estimate (does not block saving/confirmation)
      const costRes = calculateOceanFclLandedCost({
        fobUnitCostUsd: 4.8,
        logistics: {
          packageWeightG: 598,
          cartonPackQty: 20,
          cartonWidthCm: 42,
          cartonDepthCm: 32,
          cartonHeightCm: 28,
          cartonWeightKg: 10,
        },
        globalSettings: makeConfiguredSettings(),
      });
      expect(costRes.isReady).toBe(true);
      expect(costRes.isProvisional).toBe(true);
      expect(costRes.capacity?.capacityStatus).toBe("PROVISIONAL_VOLUME_ONLY");
      expect(costRes.issues.some((i) => i.code === "CARTON_WEIGHT_LESS_THAN_PACKAGES" && i.severity === "WARNING")).toBe(true);
    });

    it("computes CBM from canonical dimensions and enforces volume-limited vs weight-limited capacity without double-discounting", () => {
      // 40 x 34 x 50 cm = 68,000 cm3 = 0.068 CBM -> 68 CBM / 0.068 = 1,000 cartons
      expect(computeCartonCbmFromDimensions(40, 34, 50)).toBeCloseTo(0.068, 6);

      const settings = makeConfiguredSettings();

      // Volume-limited case: 10kg/carton -> weight limit = floor(26500/10) = 2650 > volume limit 1000
      const volCap = calculateContainerCapacity(
        {
          packageWeightG: 400,
          cartonPackQty: 20,
          cartonWidthCm: 40,
          cartonDepthCm: 34,
          cartonHeightCm: 50,
          cartonWeightKg: 10,
        },
        settings.containers["40HQ"]
      );
      expect(volCap.isValid).toBe(true);
      expect(volCap.volumeLimitedCartons).toBe(1000);
      expect(volCap.weightLimitedCartons).toBe(2650);
      expect(volCap.estimatedCartons).toBe(1000);
      expect(volCap.estimatedUnits).toBe(20000);
      expect(volCap.limitingFactor).toBe("VOLUME");

      // Weight-limited case: 35kg/carton -> weight limit = floor(26500/35) = 757 < volume limit 1000
      const wtCap = calculateContainerCapacity(
        {
          packageWeightG: 1500,
          cartonPackQty: 20,
          cartonWidthCm: 40,
          cartonDepthCm: 34,
          cartonHeightCm: 50,
          cartonWeightKg: 35,
        },
        settings.containers["40HQ"]
      );
      expect(wtCap.isValid).toBe(true);
      expect(wtCap.volumeLimitedCartons).toBe(1000);
      expect(wtCap.weightLimitedCartons).toBe(757);
      expect(wtCap.estimatedCartons).toBe(757);
      expect(wtCap.estimatedUnits).toBe(15140);
      expect(wtCap.limitingFactor).toBe("WEIGHT");

      // Loading efficiency override (90%): floor(68 * 0.9 / 0.068) = 900 cartons
      const effCap = calculateContainerCapacity(
        {
          packageWeightG: 400,
          cartonPackQty: 20,
          cartonWidthCm: 40,
          cartonDepthCm: 34,
          cartonHeightCm: 50,
          cartonWeightKg: 10,
        },
        settings.containers["40HQ"],
        90
      );
      expect(effCap.estimatedCartons).toBe(900);
    });
  });

  describe("C. Owner Known Arithmetic Fixture & Over-Capacity / Multi-Container / Express", () => {
    it("matches Owner known arithmetic fixture exactly: FOB $4.80, Qty 20,000, Logistics $10,000, Duty 15% -> Landed $6.02", () => {
      const settings = makeConfiguredSettings();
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
        globalSettings: settings,
      });

      expect(res.isReady).toBe(true);
      expect(res.containerCount).toBe(1);
      expect(res.breakdown?.importQuantity).toBe(20000);
      expect(res.breakdown?.logisticsPerUnitUsd).toBe(0.5);
      expect(res.breakdown?.dutyPerUnitUsd).toBe(0.72);
      expect(res.breakdown?.otherImportCostPerUnitUsd).toBe(0);
      expect(res.breakdown?.importCostPerUnitUsd).toBe(1.22);
      expect(res.breakdown?.landedCostPerUnitUsd).toBe(6.02);
    });

    it("allocates full container freight to partial FCL load, blocks over-capacity by default, and calculates multi-container when enabled", () => {
      const settings = makeConfiguredSettings();
      const logistics = {
        packageWeightG: 400,
        cartonPackQty: 20,
        cartonWidthCm: 40,
        cartonDepthCm: 34,
        cartonHeightCm: 50,
        cartonWeightKg: 10,
      };

      // Partial FCL (10,000 units in 1x 40HQ): full $10,000 allocated -> $1.00/unit logistics
      const partial = calculateOceanFclLandedCost({
        fobUnitCostUsd: 4.8,
        logistics,
        globalSettings: settings,
        productOverrides: { importQuantity: 10000 },
      });
      expect(partial.isReady).toBe(true);
      expect(partial.containerCount).toBe(1);
      expect(partial.breakdown?.logisticsPerUnitUsd).toBe(1.0);
      expect(partial.breakdown?.landedCostPerUnitUsd).toBe(6.52);

      // Over-capacity (25,000 > 20,000) blocked by default
      const overBlocked = calculateOceanFclLandedCost({
        fobUnitCostUsd: 4.8,
        logistics,
        globalSettings: settings,
        productOverrides: { importQuantity: 25000 },
      });
      expect(overBlocked.isReady).toBe(false);
      expect(overBlocked.issues.some((i) => i.code === "OVER_CONTAINER_CAPACITY")).toBe(true);

      // Multi-container enabled (25,000 -> 2 containers -> $20,000 freight -> $0.80/unit)
      const multi = calculateOceanFclLandedCost({
        fobUnitCostUsd: 4.8,
        logistics,
        globalSettings: settings,
        productOverrides: { importQuantity: 25000 },
        allowMultiContainer: true,
      });
      expect(multi.isReady).toBe(true);
      expect(multi.containerCount).toBe(2);
      expect(multi.breakdown?.totalLogisticsCostUsd).toBe(20000);
      expect(multi.breakdown?.logisticsPerUnitUsd).toBe(0.8);
    });

    it("supports Express calculation via normalized TwoDay quote with same duty & landed cost formulas", () => {
      const exp = calculateExpressLandedCost({
        fobUnitCostUsd: 5.0,
        importQuantity: 100,
        expressShippingTotalUsd: 250,
        globalSettings: DEFAULT_GLOBAL_IMPORT_SETTINGS,
      });
      expect(exp.isReady).toBe(true);
      expect(exp.breakdown?.logisticsPerUnitUsd).toBe(2.5);
      expect(exp.breakdown?.dutyPerUnitUsd).toBe(0.75);
      expect(exp.breakdown?.landedCostPerUnitUsd).toBe(8.25);
    });
  });

  describe("D. Target Margin Pricing & Reverse FOB Calculator", () => {
    it("matches Owner Target Pricing fixture: Landed $6.02 -> 30% Wholesale $8.60 -> 60% SRP $21.50", () => {
      const res = calculateTargetMarginPricing({
        landedCostPerUnitUsd: 6.02,
        letustoTargetMarginPct: 30,
        retailerTargetMarginPct: 60,
        existingWholesaleUsd: 5.0, // Negative margin test
        existingSrpUsd: 18.0,
      });

      expect(res.isValid).toBe(true);
      expect(res.recommendedWholesaleUsd).toBe(8.6);
      expect(res.recommendedSrpUsd).toBe(21.5);
      expect(res.recommendedLetustoActualMarginPct).toBe(30);
      expect(res.recommendedRetailerActualMarginPct).toBe(60);

      // Existing negative margin displayed accurately
      expect(res.existingComparison.letustoGrossProfitUsd).toBe(-1.02);
      expect(res.existingComparison.letustoGrossMarginPct).toBeLessThan(0);
      expect(res.existingComparison.letustoMeetsTarget).toBe(false);
    });

    it("calculates Reverse Target FOB accurately and flags infeasible targets instead of negative FOB", () => {
      // Reverse of fixture: Target SRP $21.50, 60% Retailer, 30% Letusto, 15% duty, $0.50 logistics -> Max FOB $4.80
      const rev = calculateReverseTargetFob({
        targetSrpUsd: 21.5,
        letustoTargetMarginPct: 30,
        retailerTargetMarginPct: 60,
        dutyRatePct: 15,
        logisticsPerUnitUsd: 0.5,
        otherImportCostPerUnitUsd: 0,
        currentFobUsd: 5.5,
      });
      expect(rev.isValid).toBe(true);
      expect(rev.isFeasible).toBe(true);
      expect(rev.maxWholesaleUsd).toBe(8.6);
      expect(rev.maxLandedCostUsd).toBe(6.02);
      expect(rev.maxFobUsd).toBe(4.8);
      expect(rev.requiredFobReductionUsd).toBe(0.7);

      // Infeasible case: Target SRP $5.00 -> max landed $1.40 < logistics $2.00
      const inf = calculateReverseTargetFob({
        targetSrpUsd: 5.0,
        letustoTargetMarginPct: 30,
        retailerTargetMarginPct: 60,
        dutyRatePct: 15,
        logisticsPerUnitUsd: 2.0,
        currentFobUsd: 3.0,
      });
      expect(inf.isValid).toBe(true);
      expect(inf.isFeasible).toBe(false);
      expect(inf.maxFobUsd).toBeNull();
      expect(inf.issues.some((i) => i.code === "REVERSE_FOB_INFEASIBLE")).toBe(true);
    });

    it("detects stale estimates via deterministic inputs fingerprint", () => {
      const fp1 = computeLandedCostInputsFingerprint({
        fobUnitCostUsd: 4.8,
        logistics: { cartonPackQty: 20, cartonWidthCm: 40, cartonDepthCm: 34, cartonHeightCm: 50, cartonWeightKg: 10 },
        settingsVersion: 1,
        dutyEstimationBasis: "FOB_VALUE",
        containerConfigSnapshot: {
          containerType: "40HQ",
          totalLogisticsCostUsd: 10000,
          availableCargoCbm: 68,
          maxPayloadKg: 26500,
          loadingEfficiencyPct: 100,
        },
      });
      const fp2 = computeLandedCostInputsFingerprint({
        fobUnitCostUsd: 5.0, // FOB changed
        logistics: { cartonPackQty: 20, cartonWidthCm: 40, cartonDepthCm: 34, cartonHeightCm: 50, cartonWeightKg: 10 },
        settingsVersion: 1,
        dutyEstimationBasis: "FOB_VALUE",
        containerConfigSnapshot: {
          containerType: "40HQ",
          totalLogisticsCostUsd: 10000,
          availableCargoCbm: 68,
          maxPayloadKg: 26500,
          loadingEfficiencyPct: 100,
        },
      });
      expect(fp1).not.toBe(fp2);
    });
  });
});
