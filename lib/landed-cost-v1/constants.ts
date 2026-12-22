/**
 * KSN-LANDED-COST-V1 — Precision Rules & Owner-Approved Default Constants
 * Note: Container freight ($6k/$9k/$10k examples) and payload limits are intentionally NOT hardcoded.
 */

import type { ContainerType, GlobalImportCostSettings } from "./types";

export const MONETARY_PRECISION = {
  /** Internal intermediate calculations retain full IEEE-754 floating-point precision */
  UNIT_COST_DECIMALS: 4,
  DISPLAY_USD_DECIMALS: 2,
  MARGIN_PCT_DECIMALS: 1,
  CBM_DECIMALS: 4,
  WEIGHT_KG_DECIMALS: 2,
} as const;

export const DEFAULT_DUTY_RATE_PCT = 15;
export const DEFAULT_LETUSTO_TARGET_MARGIN_PCT = 30;
export const DEFAULT_RETAILER_TARGET_MARGIN_PCT = 60;
export const DEFAULT_SHIPPING_METHOD = "OCEAN_FCL" as const;
export const DEFAULT_CONTAINER_TYPE: ContainerType = "40HQ";

export const GROSS_MARGIN_DISCLAIMER =
  "Gross Margin reflects (Selling Price - Landed Cost) / Selling Price and does NOT include advertising, fulfillment, payment fees, returns, tax, or operating overhead.";

export const PHYSICAL_PACKING_DISCLAIMER =
  "Capacity is estimated from usable cargo CBM and payload weight limits. It is a planning estimate, not a guaranteed 3D physical pallet/carton packing plan.";

export const DUTY_BASIS_DISCLOSURE =
  "15% default duty is an internal planning estimate (FOB valuation basis by default), not a legally verified statutory HTS tariff rate or customs valuation determination.";

export const DEFAULT_LOGISTICS_COVERAGE_NOTES =
  "Total door-to-door logistics cost may include Korea factory pickup, origin inland transport, export handling, ocean freight, destination port charges, customs brokerage/clearance service fees, and final US warehouse trucking. Import duties are always calculated separately.";

export const DEFAULT_GLOBAL_IMPORT_SETTINGS: GlobalImportCostSettings = {
  id: "default-unpersisted",
  version: 1,
  defaultDutyRatePct: DEFAULT_DUTY_RATE_PCT,
  defaultShippingMethod: DEFAULT_SHIPPING_METHOD,
  defaultContainerType: DEFAULT_CONTAINER_TYPE,
  dutyEstimationBasis: "FOB_VALUE",
  currency: "USD",
  letustoTargetMarginPct: DEFAULT_LETUSTO_TARGET_MARGIN_PCT,
  retailerTargetMarginPct: DEFAULT_RETAILER_TARGET_MARGIN_PCT,
  containers: {
    "20FT": {
      containerType: "20FT",
      totalLogisticsCostUsd: null,
      availableCargoCbm: 28,
      maxPayloadKg: null,
      loadingEfficiencyPct: 100,
      internalDimensionsCm: null,
      notes: "28 CBM reflects usable cargo space. Configure logistics cost and max payload weight in Scenario Settings.",
      updatedAt: null,
      updatedBy: null,
    },
    "40FT": {
      containerType: "40FT",
      totalLogisticsCostUsd: null,
      availableCargoCbm: 58,
      maxPayloadKg: null,
      loadingEfficiencyPct: 100,
      internalDimensionsCm: null,
      notes: "58 CBM reflects usable cargo space. Configure logistics cost and max payload weight in Scenario Settings.",
      updatedAt: null,
      updatedBy: null,
    },
    "40HQ": {
      containerType: "40HQ",
      totalLogisticsCostUsd: null,
      availableCargoCbm: 68,
      maxPayloadKg: null,
      loadingEfficiencyPct: 100,
      internalDimensionsCm: null,
      notes: "68 CBM reflects usable cargo space. Configure logistics cost and max payload weight in Scenario Settings.",
      updatedAt: null,
      updatedBy: null,
    },
  },
  logisticsCostCoverageNotes: DEFAULT_LOGISTICS_COVERAGE_NOTES,
  changeNote: null,
  updatedBy: null,
  updatedByName: null,
  updatedAt: null,
};

/** Round upward to nearest cent ($0.01) with epsilon guard against float drift (e.g., 8.600000000000001 -> 8.60). */
export function ceilToCents(value: number): number {
  const scaled = value * 100;
  const rounded = Math.ceil(scaled - 1e-9) / 100;
  return Number(rounded.toFixed(2));
}

/** Round downward to nearest cent ($0.01) with epsilon guard so max feasible prices never exceed target. */
export function floorToCents(value: number): number {
  const scaled = value * 100;
  const rounded = Math.floor(scaled + 1e-9) / 100;
  return Number(rounded.toFixed(2));
}

/** Standard half-away-from-zero rounding to N decimal places. */
export function roundTo(value: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  return Math.round((value + Number.EPSILON) * factor) / factor;
}
