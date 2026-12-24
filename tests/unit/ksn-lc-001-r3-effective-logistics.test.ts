import { describe, it, expect } from "vitest";
import {
  resolveEffectiveInputString,
  resolveOverridePayloadNumber,
  formatMetricToImperial,
  buildActiveLogisticsOverrideSummary,
  resolveCanonicalProductLogistics,
  computeCartonCbmFromDimensions,
} from "../../lib/landed-cost-v1";

describe("KSN-LC-001-R3: Effective Logistics Values & Source Label UX", () => {
  describe("resolveEffectiveInputString (admin_overrides ?? master)", () => {
    it("displays admin override when present (CABW-001: 13 kg over 10 kg master)", () => {
      expect(resolveEffectiveInputString(13, 10)).toBe("13");
      expect(resolveEffectiveInputString("13", 10)).toBe("13");
    });

    it("falls back to master value when no admin override exists", () => {
      expect(resolveEffectiveInputString(null, 10)).toBe("10");
      expect(resolveEffectiveInputString(undefined, 598)).toBe("598");
      expect(resolveEffectiveInputString("", 43.5)).toBe("43.5");
    });

    it("preserves valid zero values in both override and master positions", () => {
      expect(resolveEffectiveInputString(0, 10)).toBe("0");
      expect(resolveEffectiveInputString("0", 10)).toBe("0");
      expect(resolveEffectiveInputString(null, 0)).toBe("0");
      expect(resolveEffectiveInputString(undefined, "0")).toBe("0");
    });

    it("returns empty string when both override and master are null/undefined/blank", () => {
      expect(resolveEffectiveInputString(null, null)).toBe("");
      expect(resolveEffectiveInputString(undefined, undefined)).toBe("");
      expect(resolveEffectiveInputString("", "")).toBe("");
    });
  });

  describe("resolveOverridePayloadNumber (master protection & explicit reset)", () => {
    it("returns null when input matches master value (avoids redundant override & protects master)", () => {
      expect(resolveOverridePayloadNumber("10", 10)).toBeNull();
      expect(resolveOverridePayloadNumber("10.0", 10)).toBeNull();
      expect(resolveOverridePayloadNumber("0", 0)).toBeNull();
    });

    it("returns numeric override when input differs from master", () => {
      expect(resolveOverridePayloadNumber("13", 10)).toBe(13);
      expect(resolveOverridePayloadNumber("0", 10)).toBe(0);
      expect(resolveOverridePayloadNumber("43.5", null)).toBe(43.5);
    });

    it("returns null on blank or non-numeric input (resets override without deleting master)", () => {
      expect(resolveOverridePayloadNumber("", 10)).toBeNull();
      expect(resolveOverridePayloadNumber("   ", 10)).toBeNull();
      expect(resolveOverridePayloadNumber("abc", 10)).toBeNull();
    });
  });

  describe("formatMetricToImperial (effective US unit conversion)", () => {
    it("converts effective metric values to inches/lb/oz", () => {
      expect(formatMetricToImperial("10", 0.393701, 2)).toBe("3.94");
      expect(formatMetricToImperial("598", 0.00220462, 2)).toBe("1.32");
      expect(formatMetricToImperial("598", 0.035274, 2)).toBe("21.09");
    });

    it("handles zero and empty values cleanly", () => {
      expect(formatMetricToImperial("0", 0.393701, 2)).toBe("0.00");
      expect(formatMetricToImperial("", 0.393701, 2)).toBe("");
    });
  });

  describe("buildActiveLogisticsOverrideSummary (on-demand source popover)", () => {
    it("returns only fields with active admin overrides and never falsely claims 브랜드사 입력", () => {
      const rows = buildActiveLogisticsOverrideSummary([
        { key: "carton_weight", label: "카톤 중량", unit: "kg", masterVal: 10, overrideVal: 13 },
        { key: "carton_pack_qty", label: "카톤 입수량", unit: "개", masterVal: 20, overrideVal: null },
        { key: "palette_weight", label: "팔레트 중량", unit: "kg", masterVal: 200, overrideVal: 0 },
      ]);

      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({
        key: "carton_weight",
        label: "카톤 중량",
        effectiveValue: "13 kg",
        baseValue: "10 kg",
        sourceLabel: "어드민 수정값",
      });
      expect(rows[1]).toMatchObject({
        key: "palette_weight",
        label: "팔레트 중량",
        effectiveValue: "0 kg",
        baseValue: "200 kg",
        sourceLabel: "어드민 수정값",
      });

      for (const row of rows) {
        expect(row.sourceLabel).not.toContain("브랜드사 입력");
      }
    });
  });

  describe("Canonical logistics & dimension-to-CBM consistency (Catalog & Trading)", () => {
    it("resolves CABW-001 effective values identically via canonical resolver and recalculates CBM", () => {
      const masterProduct = {
        id: "cabw-001-fixture",
        package_width: 8,
        package_depth: 8,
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
            carton_weight: 13,
          },
        },
      };

      const canonical = resolveCanonicalProductLogistics(masterProduct);
      expect(canonical.effective.cartonWeightKg).toBe(13);
      expect(canonical.master.cartonWeightKg).toBe(10);
      expect(canonical.sources.cartonWeightKg).toBe("ADMIN_OVERRIDE");
      expect(canonical.effective.packageWeightG).toBe(598);
      expect(canonical.sources.packageWeightG).toBe("PRODUCT_MASTER");
      expect(canonical.effective.cartonPackQty).toBe(20);
      expect(canonical.effective.derivedCartonCbm).toBeCloseTo(0.02871, 5);

      // Recalculating CBM after dimension edit
      const updatedCbm = computeCartonCbmFromDimensions(50, 40, 30);
      expect(updatedCbm).toBeCloseTo(0.06, 6);
    });
  });
});
