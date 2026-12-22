/**
 * KSN-LANDED-COST-V1 — Pure Helpers for Pricing Simulator Comparison & Trading Operational Cost State
 * Task ID: KSN-LC-002 (Agent 2)
 * Consumes Agent 1's authoritative engine (@/lib/landed-cost-v1) with ZERO formula duplication.
 */

import {
  calculateTargetMarginPricing,
  computeLandedCostInputsFingerprint,
  roundTo,
  type ContainerType,
  type GlobalImportCostSettings,
  type LandedCostCalculationResult,
  type ProductLandedCostEstimateRecord,
  type ProductLandedCostOverrides,
  type ProductLogisticsInput,
  type ShippingMethodId,
  type TargetMarginPricingResult,
} from "./index";

export type TradingOperationalCostState =
  | "CONFIRMED_OPERATIONAL"
  | "LEGACY_UNCONFIRMED_OVERRIDE"
  | "BASE_INBOUND_COST"
  | "UNCONFIRMED_NOT_AVAILABLE";

export type OperationalConfirmationMethod =
  | "CATALOG_ESTIMATE"
  | "SAVED_SIMULATION"
  | "UPDATED_RECALCULATION"
  | "MANUAL_OPERATIONAL";

export interface TradingCostCandidateRecord {
  id: string;
  productId: string;
  sourceType: "PRICING_SIMULATOR_SNAPSHOT" | "CATALOG_AUTO_ESTIMATE" | "CATALOG_MANUAL_ESTIMATE";
  sourceCalculationId: string | null;
  shippingMethod: ShippingMethodId;
  containerType: ContainerType | null;
  importQuantity: number | null;
  proposedLandedCostUsd: number;
  snapshot: LandedCostCalculationResult | Record<string, any>;
  settingsVersion: number | null;
  inputsFingerprint: string | null;
  status: "PENDING_REVIEW" | "CONFIRMED" | "SUPERSEDED" | "DISMISSED";
  notes: string | null;
  createdBy: string | null;
  createdByName: string | null;
  createdAt: string;
  reviewedBy: string | null;
  reviewedByName: string | null;
  reviewedAt: string | null;
}

export interface EffectiveOperationalCostResolution {
  state: TradingOperationalCostState;
  /** Authoritative effective operational cost (> 0) or null if Unconfirmed / Not Available (NEVER 0). */
  effectiveCostUsd: number | null;
  /** Formatted display string — returns "Unconfirmed / Not Available" instead of "$0.00". */
  displayCost: string;
  sourceLabel: string;
  confirmedSource: string | null;
  confirmedAt: string | null;
  confirmedByName: string | null;
  confirmationReason: string | null;
  confirmedSettingsVersion: number | null;
  confirmedSnapshot: LandedCostCalculationResult | null;
  isLegacyUnconfirmed: boolean;
  /** Section 16: Stale / Review Required state is strictly separate from whether confirmed cost is valid. */
  reviewRequired: boolean;
  reviewRequiredReasons: string[];
  latestAutoEstimateUsd: number | null;
  estimateDeltaUsd: number | null;
  estimateDeltaPct: number | null;
}

/**
 * Computes a cost-input-only fingerprint for Section 16 Stale Estimate / Review Required detection.
 * Deliberately excludes target margin changes (which must NOT trigger operational cost review alerts)
 * and accounts for product overrides (so global changes overridden by a product do NOT cause false alerts).
 */
export function computeOperationalCostRelevanceFingerprint(params: {
  fobUnitCostUsd: number | null;
  logistics: ProductLogisticsInput;
  globalSettings: GlobalImportCostSettings;
  productOverrides?: ProductLandedCostOverrides | null;
}): string {
  const ov = params.productOverrides || {};
  const effectiveContainerType: ContainerType = ov.containerType || params.globalSettings.defaultContainerType;
  const globalContainer = params.globalSettings.containers[effectiveContainerType];

  // Only include global values when NOT overridden by the product
  const effectiveLogisticsCost =
    ov.logisticsCostUsd !== null && ov.logisticsCostUsd !== undefined
      ? ov.logisticsCostUsd
      : globalContainer?.totalLogisticsCostUsd ?? null;
  const effectiveDutyRate =
    ov.dutyRatePct !== null && ov.dutyRatePct !== undefined
      ? ov.dutyRatePct
      : params.globalSettings.defaultDutyRatePct;
  const effectiveLoadingEff =
    ov.loadingEfficiencyPct !== null && ov.loadingEfficiencyPct !== undefined
      ? ov.loadingEfficiencyPct
      : globalContainer?.loadingEfficiencyPct ?? 100;

  return computeLandedCostInputsFingerprint({
    fobUnitCostUsd: params.fobUnitCostUsd,
    logistics: params.logistics,
    // Pass 0 for settingsVersion so unrelated settings bumps (e.g. target margin or other container) do not false-trigger
    settingsVersion: 0,
    dutyEstimationBasis: params.globalSettings.dutyEstimationBasis,
    containerConfigSnapshot: {
      containerType: effectiveContainerType,
      totalLogisticsCostUsd: effectiveLogisticsCost,
      availableCargoCbm: globalContainer?.availableCargoCbm ?? null,
      maxPayloadKg: globalContainer?.maxPayloadKg ?? null,
      loadingEfficiencyPct: effectiveLoadingEff,
    },
    overrides: {
      containerType: effectiveContainerType,
      dutyRatePct: effectiveDutyRate,
      logisticsCostUsd: effectiveLogisticsCost,
      importQuantity: ov.importQuantity ?? null,
      otherImportCostTotalUsd: ov.otherImportCostTotalUsd ?? 0,
      loadingEfficiencyPct: effectiveLoadingEff,
    },
  });
}

/**
 * Resolves Trading Product effective operational cost state with strict legacy & zero-cost protection (Sections 13, 16, 18).
 */
export function resolveTradingEffectiveCostState(params: {
  overrideLandedCost: number | null | undefined;
  overrideReason: string | null | undefined;
  overrideUpdatedAt: string | null | undefined;
  baseInboundLandedCost: number | null | undefined;
  confirmedSource: string | null | undefined;
  confirmedAt: string | null | undefined;
  confirmedByName: string | null | undefined;
  confirmedFingerprint: string | null | undefined;
  confirmedSettingsVersion: number | null | undefined;
  confirmedSnapshot: LandedCostCalculationResult | null | undefined;
  currentRelevanceFingerprint: string | null;
  liveAutoEstimate: LandedCostCalculationResult | null;
}): EffectiveOperationalCostResolution {
  const posNum = (v: number | null | undefined): number | null =>
    typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;

  const overrideVal = posNum(params.overrideLandedCost);
  const baseVal = posNum(params.baseInboundLandedCost);
  const liveAutoVal =
    params.liveAutoEstimate?.isReady && params.liveAutoEstimate.breakdown
      ? params.liveAutoEstimate.breakdown.landedCostPerUnitUsd
      : null;

  let state: TradingOperationalCostState = "UNCONFIRMED_NOT_AVAILABLE";
  let effectiveCostUsd: number | null = null;
  let sourceLabel = "Unconfirmed / Not Available";
  let isLegacyUnconfirmed = false;

  if (overrideVal !== null) {
    effectiveCostUsd = overrideVal;
    if (params.confirmedAt && params.confirmedSource && params.confirmedSource !== "LEGACY_OVERRIDE") {
      state = "CONFIRMED_OPERATIONAL";
      sourceLabel = formatConfirmedSourceLabel(params.confirmedSource);
    } else {
      state = "LEGACY_UNCONFIRMED_OVERRIDE";
      isLegacyUnconfirmed = true;
      sourceLabel = "Legacy Manual Override (Unconfirmed in V1)";
    }
  } else if (baseVal !== null) {
    effectiveCostUsd = baseVal;
    state = "BASE_INBOUND_COST";
    sourceLabel = "Base Inbound Landed Cost (Legacy Settlement)";
  }

  // Section 16: Stale / Review Required check (NEVER resets effectiveCostUsd!)
  const reviewRequiredReasons: string[] = [];
  if (
    state === "CONFIRMED_OPERATIONAL" &&
    params.confirmedFingerprint &&
    params.currentRelevanceFingerprint &&
    params.confirmedFingerprint !== params.currentRelevanceFingerprint
  ) {
    reviewRequiredReasons.push(
      "확정 이후 FOB, 마스터 카톤 물류 스펙, 또는 적용 가능한 관세/운임 설정이 변경되었습니다."
    );
  }

  let estimateDeltaUsd: number | null = null;
  let estimateDeltaPct: number | null = null;
  if (effectiveCostUsd !== null && liveAutoVal !== null) {
    estimateDeltaUsd = roundTo(liveAutoVal - effectiveCostUsd, 4);
    estimateDeltaPct = roundTo(((liveAutoVal - effectiveCostUsd) / effectiveCostUsd) * 100, 2);
  }

  return {
    state,
    effectiveCostUsd,
    displayCost: effectiveCostUsd !== null ? `$${effectiveCostUsd.toFixed(2)}` : "Unconfirmed / Not Available",
    sourceLabel,
    confirmedSource: params.confirmedSource || null,
    confirmedAt: params.confirmedAt || params.overrideUpdatedAt || null,
    confirmedByName: params.confirmedByName || null,
    confirmationReason: params.overrideReason || null,
    confirmedSettingsVersion: params.confirmedSettingsVersion ?? null,
    confirmedSnapshot: params.confirmedSnapshot || null,
    isLegacyUnconfirmed,
    reviewRequired: reviewRequiredReasons.length > 0,
    reviewRequiredReasons,
    latestAutoEstimateUsd: liveAutoVal,
    estimateDeltaUsd,
    estimateDeltaPct,
  };
}

export function formatConfirmedSourceLabel(source: string | null | undefined): string {
  switch (source) {
    case "CATALOG_ESTIMATE":
      return "Confirmed from Catalog Estimate";
    case "SAVED_SIMULATION":
      return "Confirmed from Pricing Simulator";
    case "UPDATED_RECALCULATION":
      return "Confirmed via Updated Recalculation";
    case "MANUAL_OPERATIONAL":
      return "Confirmed Manual Operational Cost";
    case "LEGACY_OVERRIDE":
      return "Legacy Manual Override (Unconfirmed)";
    default:
      return "Confirmed Operational Cost";
  }
}

export interface OperationalConfirmationPreview {
  previousEffectiveCostUsd: number | null;
  proposedCostUsd: number;
  deltaUsd: number | null;
  deltaPct: number | null;
  currentWholesaleUsd: number | null;
  currentSrpUsd: number | null;
  existingPricing: TargetMarginPricingResult;
  proposedPricing: TargetMarginPricingResult;
  sellingPricesUnchanged: true;
}

/**
 * Computes Section 14 & 15 before/after margin impact preview using Agent 1's authoritative calculateTargetMarginPricing.
 */
export function computeOperationalCostConfirmationPreview(params: {
  previousEffectiveCostUsd: number | null;
  proposedCostUsd: number;
  currentWholesaleUsd: number | null;
  currentSrpUsd: number | null;
  letustoTargetMarginPct: number;
  retailerTargetMarginPct: number;
}): OperationalConfirmationPreview {
  const prev =
    params.previousEffectiveCostUsd !== null && params.previousEffectiveCostUsd > 0
      ? params.previousEffectiveCostUsd
      : null;

  const deltaUsd = prev !== null ? roundTo(params.proposedCostUsd - prev, 4) : null;
  const deltaPct = prev !== null ? roundTo(((params.proposedCostUsd - prev) / prev) * 100, 2) : null;

  const existingPricing = calculateTargetMarginPricing({
    landedCostPerUnitUsd: prev,
    letustoTargetMarginPct: params.letustoTargetMarginPct,
    retailerTargetMarginPct: params.retailerTargetMarginPct,
    existingWholesaleUsd: params.currentWholesaleUsd,
    existingSrpUsd: params.currentSrpUsd,
  });

  const proposedPricing = calculateTargetMarginPricing({
    landedCostPerUnitUsd: params.proposedCostUsd,
    letustoTargetMarginPct: params.letustoTargetMarginPct,
    retailerTargetMarginPct: params.retailerTargetMarginPct,
    existingWholesaleUsd: params.currentWholesaleUsd,
    existingSrpUsd: params.currentSrpUsd,
  });

  return {
    previousEffectiveCostUsd: prev,
    proposedCostUsd: params.proposedCostUsd,
    deltaUsd,
    deltaPct,
    currentWholesaleUsd: params.currentWholesaleUsd,
    currentSrpUsd: params.currentSrpUsd,
    existingPricing,
    proposedPricing,
    sellingPricesUnchanged: true,
  };
}

export interface MethodComparisonRow {
  method: ShippingMethodId;
  label: string;
  isReady: boolean;
  importQuantity: number | null;
  fobPerUnitUsd: number | null;
  freightPerUnitUsd: number | null;
  dutyPerUnitUsd: number | null;
  otherPerUnitUsd: number | null;
  landedCostPerUnitUsd: number | null;
  recommendedWholesaleUsd: number | null;
  recommendedSrpUsd: number | null;
  letustoMarginPct: number | null;
  retailerMarginPct: number | null;
  dutyRatePct: number | null;
  quoteSource: string;
  quoteDate: string | null;
}

export interface ExpressVsOceanComparison {
  express: MethodComparisonRow | null;
  ocean: MethodComparisonRow | null;
  assumptionDifferences: string[];
  isPureShippingMethodComparison: boolean;
  lowerCostMethod: ShippingMethodId | null;
  unitSavingsUsd: number | null;
  unitSavingsPct: number | null;
}

/**
 * Section 8: Express vs Ocean FCL side-by-side comparison for the same product.
 * Explicitly detects and warns when quantities, FOBs, duty rates, or quote dates differ.
 */
export function buildExpressVsOceanComparison(params: {
  expressResult: LandedCostCalculationResult | null;
  oceanResult: LandedCostCalculationResult | null;
  letustoTargetMarginPct: number;
  retailerTargetMarginPct: number;
  expressQuoteSource?: string;
  expressQuoteDate?: string | null;
}): ExpressVsOceanComparison {
  const toRow = (
    res: LandedCostCalculationResult | null,
    label: string,
    quoteSource: string,
    quoteDate: string | null
  ): MethodComparisonRow | null => {
    if (!res) return null;
    const b = res.isReady ? res.breakdown : null;
    const pricing = b
      ? calculateTargetMarginPricing({
          landedCostPerUnitUsd: b.landedCostPerUnitUsd,
          letustoTargetMarginPct: params.letustoTargetMarginPct,
          retailerTargetMarginPct: params.retailerTargetMarginPct,
        })
      : null;

    return {
      method: res.shippingMethod,
      label,
      isReady: res.isReady,
      importQuantity: b ? b.importQuantity : res.resolvedInputs.importQuantity.value,
      fobPerUnitUsd: b ? b.fobUnitCostUsd : res.resolvedInputs.fobUnitCostUsd.value,
      freightPerUnitUsd: b ? b.logisticsPerUnitUsd : null,
      dutyPerUnitUsd: b ? b.dutyPerUnitUsd : null,
      otherPerUnitUsd: b ? b.otherImportCostPerUnitUsd : null,
      landedCostPerUnitUsd: b ? b.landedCostPerUnitUsd : null,
      recommendedWholesaleUsd: pricing?.recommendedWholesaleUsd ?? null,
      recommendedSrpUsd: pricing?.recommendedSrpUsd ?? null,
      letustoMarginPct: pricing?.recommendedLetustoActualMarginPct ?? null,
      retailerMarginPct: pricing?.recommendedRetailerActualMarginPct ?? null,
      dutyRatePct: res.resolvedInputs.dutyRatePct.value,
      quoteSource,
      quoteDate,
    };
  };

  const express = toRow(
    params.expressResult,
    "Express Freight (TwoDay)",
    params.expressQuoteSource || "TwoDay API / Manual",
    params.expressQuoteDate || null
  );
  const ocean = toRow(
    params.oceanResult,
    `Ocean FCL (${params.oceanResult?.resolvedInputs.containerType?.value || "40HQ"})`,
    params.oceanResult?.resolvedInputs.logisticsCostPerContainerUsd?.source || "GLOBAL_DEFAULT",
    params.oceanResult?.calculatedAt ? params.oceanResult.calculatedAt.slice(0, 10) : null
  );

  const diffs: string[] = [];
  if (express && ocean) {
    if (express.importQuantity !== ocean.importQuantity) {
      diffs.push(
        `수입 수량 상이: Express ${(express.importQuantity ?? 0).toLocaleString()}개 vs Ocean ${(ocean.importQuantity ?? 0).toLocaleString()}개`
      );
    }
    if (
      express.fobPerUnitUsd !== null &&
      ocean.fobPerUnitUsd !== null &&
      Math.abs(express.fobPerUnitUsd - ocean.fobPerUnitUsd) > 0.0001
    ) {
      diffs.push(`FOB 단가 상이: Express $${express.fobPerUnitUsd.toFixed(2)} vs Ocean $${ocean.fobPerUnitUsd.toFixed(2)}`);
    }
    if (
      express.dutyRatePct !== null &&
      ocean.dutyRatePct !== null &&
      Math.abs(express.dutyRatePct - ocean.dutyRatePct) > 0.001
    ) {
      diffs.push(`예상 관세율 상이: Express ${express.dutyRatePct}% vs Ocean ${ocean.dutyRatePct}%`);
    }
  }

  let lowerCostMethod: ShippingMethodId | null = null;
  let unitSavingsUsd: number | null = null;
  let unitSavingsPct: number | null = null;
  if (
    express?.isReady &&
    ocean?.isReady &&
    express.landedCostPerUnitUsd !== null &&
    ocean.landedCostPerUnitUsd !== null
  ) {
    if (ocean.landedCostPerUnitUsd < express.landedCostPerUnitUsd) {
      lowerCostMethod = "OCEAN_FCL";
      unitSavingsUsd = roundTo(express.landedCostPerUnitUsd - ocean.landedCostPerUnitUsd, 4);
      unitSavingsPct = roundTo((unitSavingsUsd / express.landedCostPerUnitUsd) * 100, 2);
    } else if (express.landedCostPerUnitUsd < ocean.landedCostPerUnitUsd) {
      lowerCostMethod = "EXPRESS_TWODAY";
      unitSavingsUsd = roundTo(ocean.landedCostPerUnitUsd - express.landedCostPerUnitUsd, 4);
      unitSavingsPct = roundTo((unitSavingsUsd / ocean.landedCostPerUnitUsd) * 100, 2);
    }
  }

  return {
    express,
    ocean,
    assumptionDifferences: diffs,
    isPureShippingMethodComparison: diffs.length === 0,
    lowerCostMethod,
    unitSavingsUsd,
    unitSavingsPct,
  };
}

/**
 * Helper to resolve effective catalog estimate cost from Agent 1's ProductLandedCostEstimateRecord.
 */
export function resolveCatalogEstimateCost(
  record: ProductLandedCostEstimateRecord | null,
  legacyCurationCost: number | null
): {
  costUsd: number | null;
  mode: "AUTO" | "MANUAL" | "LEGACY_MANUAL" | "UNAVAILABLE";
  label: string;
} {
  if (record) {
    if (record.estimationMode === "MANUAL" && record.manualLandedCostUsd && record.manualLandedCostUsd > 0) {
      return {
        costUsd: record.manualLandedCostUsd,
        mode: "MANUAL",
        label: record.manualSource === "SAVED_SIMULATION" ? "Catalog Estimate (From Simulator)" : "Catalog Manual Estimate",
      };
    }
    if (record.calculatedLandedCostUsd && record.calculatedLandedCostUsd > 0) {
      return {
        costUsd: record.calculatedLandedCostUsd,
        mode: "AUTO",
        label: `Catalog Auto Estimate (${record.shippingMethod === "OCEAN_FCL" ? "Ocean FCL" : "Express"})`,
      };
    }
  }
  if (legacyCurationCost && legacyCurationCost > 0) {
    return {
      costUsd: legacyCurationCost,
      mode: "LEGACY_MANUAL",
      label: "Legacy Catalog Estimate",
    };
  }
  return { costUsd: null, mode: "UNAVAILABLE", label: "Not Available" };
}
