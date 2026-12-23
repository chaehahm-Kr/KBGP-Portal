import { describe, it, expect } from "vitest";
import {
  DEFAULT_GLOBAL_IMPORT_SETTINGS,
  LANDED_COST_CONTRACT_VERSION,
  calculateOceanFclLandedCost,
  computeCartonCbmFromDimensions,
  resolveCanonicalProductLogistics,
  validateProductLogistics,
} from "@/lib/landed-cost-v1";

describe("KSN-LC-001-R2: Canonical Logistics, CBM Auto-Recalc & Warning-Only Weight Policy", () => {
  it("resolves canonical logistics using admin_overrides ?? master precedence and derives CBM without fabricating values", () => {
    const snap = resolveCanonicalProductLogistics({
      id: "d626c9f1-36a9-4c5d-a130-01f67266d9dc",
      item_width: 8,
      item_depth: 8,
      item_height: 19,
      item_weight: 500,
      package_width: 8,
      package_depth: 7.5,
      package_height: 18,
      package_weight: 598,
      carton_pack_qty: 20,
      carton_width: 43.5,
      carton_depth: 33,
      carton_height: 20,
      carton_weight: 10,
      carton_cbm: 0.02871,
      price_additional_info: {
        admin_overrides: {
          carton_weight: 13, // Admin override 13 kg over master 10 kg
          carton_width: 40, // Changed width -> CBM must recalculate to 40*33*20/1e6 = 0.0264
        },
      },
      updated_at: "2026-12-23T19:33:32.82+00:00",
    });

    expect(snap.effective.cartonWeightKg).toBe(13);
    expect(snap.sources.cartonWeightKg).toBe("ADMIN_OVERRIDE");
    expect(snap.master.cartonWeightKg).toBe(10);
    expect(snap.effective.cartonWidthCm).toBe(40);
    expect(snap.effective.derivedCartonCbm).toBeCloseTo(0.0264, 6);

    // Incomplete dimensions -> derivedCartonCbm must be null (never fabricated)
    expect(computeCartonCbmFromDimensions(40, null, 20)).toBeNull();
    expect(computeCartonCbmFromDimensions(40, 0, 20)).toBeNull();
  });

  it("R2 Policy: CABW-001 weight inconsistency (11.96kg > 10kg) is a WARNING, preserves volume-only capacity & assumptions, and does NOT block explicit operational confirmation", () => {
    const val = validateProductLogistics({
      packageWeightG: 598,
      cartonPackQty: 20,
      cartonWidthCm: 43.5,
      cartonDepthCm: 33,
      cartonHeightCm: 20,
      cartonWeightKg: 10,
    });
    expect(val.isValid).toBe(true);
    const warn = val.issues.find((i) => i.code === "CARTON_WEIGHT_LESS_THAN_PACKAGES");
    expect(warn?.severity).toBe("WARNING");

    const res = calculateOceanFclLandedCost({
      fobUnitCostUsd: 4.8,
      logistics: {
        packageWeightG: 598,
        cartonPackQty: 20,
        cartonWidthCm: 43.5,
        cartonDepthCm: 33,
        cartonHeightCm: 20,
        cartonWeightKg: 10,
      },
      globalSettings: DEFAULT_GLOBAL_IMPORT_SETTINGS,
      productOverrides: { logisticsCostUsd: 9000, otherImportCostTotalUsd: 0 },
    });

    expect(res.contractVersion).toBe(LANDED_COST_CONTRACT_VERSION);
    expect(res.isReady).toBe(true);
    expect(res.isProvisional).toBe(true);
    expect(res.eligibleForOperationalConfirmation).toBe(true);
    expect(res.capacity?.capacityStatus).toBe("PROVISIONAL_VOLUME_ONLY");
    expect(res.capacity?.estimatedCartons).toBe(2368);
    expect(res.capacity?.estimatedUnits).toBe(47360);
    expect(res.breakdown?.landedCostPerUnitUsd).toBeCloseTo(5.71, 4);
    expect(res.breakdown?.otherImportCostPerUnitUsd).toBe(0);
    expect(res.issues.some((i) => i.code === "CARTON_WEIGHT_LESS_THAN_PACKAGES" && i.severity === "WARNING")).toBe(true);
  });

  it("still blocks genuinely impossible calculations (missing freight, invalid volume, zero qty)", () => {
    // Missing freight
    const noFreight = calculateOceanFclLandedCost({
      fobUnitCostUsd: 4.8,
      logistics: { cartonPackQty: 20, cartonWidthCm: 43.5, cartonDepthCm: 33, cartonHeightCm: 20, cartonWeightKg: 13 },
      globalSettings: DEFAULT_GLOBAL_IMPORT_SETTINGS,
    });
    expect(noFreight.isReady).toBe(false);
    expect(noFreight.breakdown).toBeNull();
    expect(noFreight.eligibleForOperationalConfirmation).toBe(false);
    expect(noFreight.issues.some((i) => i.code === "CONTAINER_FREIGHT_NOT_CONFIGURED")).toBe(true);

    // Zero quantity override
    const zeroQty = calculateOceanFclLandedCost({
      fobUnitCostUsd: 4.8,
      logistics: { cartonPackQty: 20, cartonWidthCm: 43.5, cartonDepthCm: 33, cartonHeightCm: 20, cartonWeightKg: 13 },
      globalSettings: DEFAULT_GLOBAL_IMPORT_SETTINGS,
      productOverrides: { logisticsCostUsd: 9000, importQuantity: 0 },
    });
    expect(zeroQty.isReady).toBe(false);
    expect(zeroQty.issues.some((i) => i.code === "INVALID_IMPORT_QUANTITY")).toBe(true);
  });
});
