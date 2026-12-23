import { describe, it, expect } from "vitest";
import {
  DEFAULT_GLOBAL_IMPORT_SETTINGS,
  calculateOceanFclLandedCost,
  calculateTargetMarginPricing,
  type GlobalImportCostSettings,
  type ProductLogisticsInput,
} from "@/lib/landed-cost-v1";
import {
  computeOperationalCostConfirmationPreview,
  computeOperationalCostRelevanceFingerprint,
  resolveTradingEffectiveCostState,
} from "@/lib/landed-cost-v1/trading-simulator-helpers";
import { evaluateProductRegistrationStatus } from "@/lib/product/registration-status";

function makeQaSettings(): GlobalImportCostSettings {
  return {
    ...DEFAULT_GLOBAL_IMPORT_SETTINGS,
    version: 1,
    defaultDutyRatePct: 15,
    defaultContainerType: "40HQ",
    letustoTargetMarginPct: 30,
    retailerTargetMarginPct: 60,
  };
}

// Required CABW-001 QA fixture: 20 units/carton, 43.5 x 33 x 20 cm, 13 kg, $4.80 FOB, $9,000 freight, 15% FOB duty
const CABW_FIXED_LOGISTICS: ProductLogisticsInput = {
  packageWeightG: 598,
  cartonPackQty: 20,
  cartonWidthCm: 43.5,
  cartonDepthCm: 33,
  cartonHeightCm: 20,
  cartonWeightKg: 13,
};

describe("KSN-LC-002-R2 Trading Cost Confirmation, History, Overview & Completeness", () => {
  it("computes exact CABW-001 QA fixture (CBM 0.02871, 47,360 units @ 68 CBM, ~$5.71 landed with $0 other cost)", () => {
    const settings = makeQaSettings();
    const res = calculateOceanFclLandedCost({
      fobUnitCostUsd: 4.8,
      logistics: CABW_FIXED_LOGISTICS,
      globalSettings: settings,
      productOverrides: { logisticsCostUsd: 9000, otherImportCostTotalUsd: 0 },
      purpose: "CONFIRMED_OPERATIONAL",
    });

    expect(res.capacity?.derivedCartonCbm).toBeCloseTo(0.02871, 5);
    expect(res.capacity?.estimatedUnits).toBe(47360);
    const b = res.breakdown ?? res.provisionalBreakdown;
    expect(b).not.toBeNull();
    expect(b!.importQuantity).toBe(47360);
    expect(b!.landedCostPerUnitUsd).toBeCloseTo(5.71, 2);
  });

  it("allows CBM-based estimate with weight/payload warnings (provisionalBreakdown) for explicit confirmation", () => {
    const settings = makeQaSettings();
    const resWithWeightWarning = calculateOceanFclLandedCost({
      fobUnitCostUsd: 4.8,
      logistics: { ...CABW_FIXED_LOGISTICS, cartonWeightKg: 10 }, // 10kg < 11.96kg
      globalSettings: settings,
      productOverrides: { logisticsCostUsd: 9000, otherImportCostTotalUsd: 0 },
      purpose: "CONFIRMED_OPERATIONAL",
    });

    const effectiveBreakdown = resWithWeightWarning.breakdown ?? resWithWeightWarning.provisionalBreakdown;
    expect(effectiveBreakdown).not.toBeNull();
    expect(effectiveBreakdown!.importQuantity).toBe(47360);
    expect(effectiveBreakdown!.landedCostPerUnitUsd).toBeCloseTo(5.71, 2);
    expect(resWithWeightWarning.issues.length).toBeGreaterThan(0);
  });

  it("flags confirmed operational cost for review when canonical logistics change without resetting confirmed cost", () => {
    const settings = makeQaSettings();
    const fpBefore = computeOperationalCostRelevanceFingerprint({
      fobUnitCostUsd: 4.8,
      logistics: { ...CABW_FIXED_LOGISTICS, cartonWeightKg: 10 },
      globalSettings: settings,
      productOverrides: { logisticsCostUsd: 9000 },
    });
    const fpAfter = computeOperationalCostRelevanceFingerprint({
      fobUnitCostUsd: 4.8,
      logistics: CABW_FIXED_LOGISTICS, // updated 10kg -> 13kg
      globalSettings: settings,
      productOverrides: { logisticsCostUsd: 9000 },
    });
    expect(fpAfter).not.toBe(fpBefore);

    const state = resolveTradingEffectiveCostState({
      overrideLandedCost: 5.71,
      overrideReason: null, // optional reason!
      overrideUpdatedAt: "2026-12-23T00:00:00Z",
      baseInboundLandedCost: null,
      confirmedSource: "CATALOG_ESTIMATE",
      confirmedAt: "2026-12-23T00:00:00Z",
      confirmedByName: "QA Admin",
      confirmedFingerprint: fpBefore,
      confirmedSettingsVersion: 1,
      confirmedSnapshot: null,
      currentRelevanceFingerprint: fpAfter,
      liveAutoEstimate: null,
    });
    expect(state.state).toBe("CONFIRMED_OPERATIONAL");
    expect(state.effectiveCostUsd).toBe(5.71); // Preserved!
    expect(state.reviewRequired).toBe(true); // Flagged for review!
    expect(state.confirmationReason).toBeNull(); // Optional reason preserved as null!
  });

  it("computes Operations Overview Letusto GM from confirmed cost & current wholesale, and Retailer GM from wholesale & SRP", () => {
    const preview = computeOperationalCostConfirmationPreview({
      previousEffectiveCostUsd: null,
      proposedCostUsd: 5.71,
      currentWholesaleUsd: 9.5,
      currentSrpUsd: 22.0,
      letustoTargetMarginPct: 30,
      retailerTargetMarginPct: 60,
    });
    expect(preview.sellingPricesUnchanged).toBe(true);
    // Letusto GM = (9.50 - 5.71) / 9.50 = 39.89% -> 39.9%
    expect(preview.proposedPricing.existingComparison.letustoGrossMarginPct).toBeCloseTo(39.9, 1);
    // Retailer GM = (22.00 - 9.50) / 22.00 = 56.82% -> 56.8%
    expect(preview.proposedPricing.existingComparison.retailerGrossMarginPct).toBeCloseTo(56.8, 1);
    // Recommended prices separate from current prices
    const rec = calculateTargetMarginPricing({
      landedCostPerUnitUsd: 5.71,
      letustoTargetMarginPct: 30,
      retailerTargetMarginPct: 60,
    });
    expect(rec.recommendedWholesaleUsd).toBe(8.16);
    expect(rec.recommendedSrpUsd).toBe(20.4);
  });

  it("eliminates false missing item/package/carton warnings when canonical logistics fields are passed", () => {
    const evalRes = evaluateProductRegistrationStatus({
      id: "test-prod",
      name: "Test Product",
      name_en: "Test Product EN",
      brand_id: "b1",
      category_code: "SKINCARE",
      manufacture_sku: "SKU-1",
      origin: "KR",
      description: "Desc",
      how_to_use: "Use",
      bullet_points: ["Point 1"],
      price_krw_retail: 20000,
      price_usd_fob: 4.8,
      item_width: 7,
      item_depth: 7,
      item_height: 17,
      item_weight: 500,
      package_width: 8,
      package_depth: 7.5,
      package_height: 18,
      package_weight: 598,
      carton_pack_qty: 20,
      carton_width: 43.5,
      carton_depth: 33,
      carton_height: 20,
      carton_weight: 13,
      upc: "123456789012",
      hasImages: true,
    });
    const missingKeys = evalRes.missingFields.map((f) => f.key);
    expect(missingKeys).not.toContain("item_spec");
    expect(missingKeys).not.toContain("package_spec");
    expect(missingKeys).not.toContain("carton_spec");
  });
});
