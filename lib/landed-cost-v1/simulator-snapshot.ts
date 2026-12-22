/**
 * KSN-LANDED-COST-V1 (KSN-LC-002-R1) — Independent Pricing Simulator Editable Snapshot Model
 * Owner: Agent 2 (Pricing Simulator UI & Actions)
 *
 * Guarantees:
 * 1. Standalone operation without selecting any Catalog product.
 * 2. Selecting a Catalog product copies FOB, package/carton specs, overrides, target margins,
 *    and current prices into an isolated editable snapshot (NEVER mutates Catalog/Trading/Prices).
 * 3. No silent re-sync after selection; explicit Reload from Catalog requires user confirmation.
 * 4. Separates Max Capacity from Planned Import Quantity and retains manual quantity on recalc.
 * 5. Full restoration of both V1 Ocean/Express snapshots and legacy Express saved calculations.
 */

import type {
  ContainerType,
  GlobalImportCostSettings,
  LandedCostCalculationResult,
  ProductLandedCostEstimateRecord,
  ProductLandedCostOverrides,
  ProductLogisticsInput,
  ShippingMethodId,
} from "./index";

export type SimulationSourceMode = "STANDALONE" | "CATALOG_COPY" | "SAVED_SNAPSHOT";

export interface CatalogProductForSimulator {
  id: string;
  name: string;
  letusto_sku?: string | null;
  manufacture_sku?: string | null;
  price_usd_fob?: number | null;
  package_width?: number | null;
  package_depth?: number | null;
  package_height?: number | null;
  package_weight?: number | null;
  carton_pack_qty?: number | null;
  carton_width?: number | null;
  carton_depth?: number | null;
  carton_height?: number | null;
  carton_weight?: number | null;
  trading_status?: string | null;
  selection_status?: string | null;
  trading_wholesale_price?: number | null;
  trading_srp_price?: number | null;
  trading_map_price?: number | null;
  estimated_retail_price?: number | null;
}

export interface EditableSimulationSnapshot {
  sourceMode: SimulationSourceMode;
  sourceProductId: string | null;
  sourceProductName: string | null;
  sourceProductSku: string | null;
  copiedAt: string | null;
  isDirty: boolean;

  // Shipping & Container
  shippingMethod: ShippingMethodId;
  containerType: ContainerType;

  // Editable Product / Logistics Copy
  fobUnitCostUsdStr: string;
  packageWidthCmStr: string;
  packageDepthCmStr: string;
  packageHeightCmStr: string;
  packageWeightGStr: string;
  cartonPackQtyStr: string;
  cartonWidthCmStr: string;
  cartonDepthCmStr: string;
  cartonHeightCmStr: string;
  cartonWeightKgStr: string;

  // Planned Import Quantity (empty string = auto-propose Max Capacity; non-empty = retained manual override)
  plannedImportQtyStr: string;

  // Editable Import Cost Assumptions (per-simulation)
  containerFreightOverrideStr: string;
  dutyRateOverrideStr: string;
  otherImportCostTotalStr: string;
  loadingEfficiencyOverrideStr: string;
  allowMultiContainer: boolean;

  // Target Margins (per-simulation, default 30% / 60%)
  letustoTargetMarginPct: number;
  retailerTargetMarginPct: number;

  // Read-only Reference Prices from Catalog/Trading (for Current Price Comparison only)
  referenceCurrentWholesaleUsd: number | null;
  referenceCurrentSrpUsd: number | null;
  referenceCurrentMapUsd: number | null;

  // Provenance & Missing Fields Summary
  missingFields: string[];
  copiedOverrideSummary: string[];
}

function numToStr(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return "";
  return String(v);
}

function positiveOrNull(v: number | null | undefined): number | null {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function parseOptionalNumber(s: string): number | null {
  if (!s || !s.trim()) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/**
 * Builds a clean standalone editable simulation snapshot (no product selected).
 * Never fabricates freight or capacity.
 */
export function buildStandaloneSimulationSnapshot(
  globalSettings: GlobalImportCostSettings
): EditableSimulationSnapshot {
  const ct = globalSettings.defaultContainerType || "40HQ";
  const missingFields: string[] = [
    "FOB Unit Price (USD)",
    "Master Carton Pack Qty / Dimensions / Gross Weight",
  ];
  if (globalSettings.containers[ct]?.totalLogisticsCostUsd == null) {
    missingFields.push(`${ct} Container Freight (Not Configured in Global Settings)`);
  }

  return {
    sourceMode: "STANDALONE",
    sourceProductId: null,
    sourceProductName: null,
    sourceProductSku: null,
    copiedAt: null,
    isDirty: false,
    shippingMethod: globalSettings.defaultShippingMethod || "OCEAN_FCL",
    containerType: ct,
    fobUnitCostUsdStr: "",
    packageWidthCmStr: "",
    packageDepthCmStr: "",
    packageHeightCmStr: "",
    packageWeightGStr: "",
    cartonPackQtyStr: "",
    cartonWidthCmStr: "",
    cartonDepthCmStr: "",
    cartonHeightCmStr: "",
    cartonWeightKgStr: "",
    plannedImportQtyStr: "",
    containerFreightOverrideStr: "",
    dutyRateOverrideStr: "",
    otherImportCostTotalStr: "0",
    loadingEfficiencyOverrideStr: "",
    allowMultiContainer: false,
    letustoTargetMarginPct: globalSettings.letustoTargetMarginPct ?? 30,
    retailerTargetMarginPct: globalSettings.retailerTargetMarginPct ?? 60,
    referenceCurrentWholesaleUsd: null,
    referenceCurrentSrpUsd: null,
    referenceCurrentMapUsd: null,
    missingFields,
    copiedOverrideSummary: [],
  };
}

/**
 * Copies a Catalog product's master specs, overrides, and target margins into an isolated editable snapshot.
 * Does NOT auto-sync after copy.
 */
export function buildSimulationSnapshotFromProduct(
  product: CatalogProductForSimulator,
  estimateRecord: ProductLandedCostEstimateRecord | null,
  globalSettings: GlobalImportCostSettings
): EditableSimulationSnapshot {
  const ov = estimateRecord?.overrides || {};
  const ct: ContainerType = ov.containerType || globalSettings.defaultContainerType || "40HQ";

  const missingFields: string[] = [];
  if (!positiveOrNull(product.price_usd_fob)) missingFields.push("FOB 단가(USD)");
  if (!positiveOrNull(product.carton_pack_qty)) missingFields.push("마스터 카톤 입수 수량(Carton Pack Qty)");
  if (
    !positiveOrNull(product.carton_width) ||
    !positiveOrNull(product.carton_depth) ||
    !positiveOrNull(product.carton_height)
  ) {
    missingFields.push("마스터 카톤 규격(W×D×H cm)");
  }
  if (!positiveOrNull(product.carton_weight)) missingFields.push("마스터 카톤 총중량(kg)");

  // Check CABW-001 style weight inconsistency upfront
  if (
    positiveOrNull(product.package_weight) &&
    positiveOrNull(product.carton_pack_qty) &&
    positiveOrNull(product.carton_weight)
  ) {
    const combinedKg = (Number(product.package_weight) * Number(product.carton_pack_qty)) / 1000;
    if (Number(product.carton_weight) + 1e-6 < combinedKg) {
      missingFields.push(
        `카톤 중량 불일치: 등록 ${Number(product.carton_weight)}kg < 단품 합산 ${combinedKg.toFixed(2)}kg (${Number(product.package_weight)}g × ${Number(product.carton_pack_qty)})`
      );
    }
  }

  const effectiveFreight =
    ov.logisticsCostUsd !== null && ov.logisticsCostUsd !== undefined
      ? ov.logisticsCostUsd
      : globalSettings.containers[ct]?.totalLogisticsCostUsd ?? null;
  if (effectiveFreight === null) {
    missingFields.push(`${ct} 컨테이너 물류비 (Global 미설정 · 시뮬레이션 입력 필요)`);
  }

  const copiedOverrideSummary: string[] = [];
  if (ov.containerType) copiedOverrideSummary.push(`Container: ${ov.containerType}`);
  if (ov.logisticsCostUsd !== null && ov.logisticsCostUsd !== undefined) {
    copiedOverrideSummary.push(`Freight Override: $${Number(ov.logisticsCostUsd).toLocaleString()}`);
  }
  if (ov.dutyRatePct !== null && ov.dutyRatePct !== undefined) {
    copiedOverrideSummary.push(`Duty Override: ${ov.dutyRatePct}%`);
  }
  if (ov.importQuantity !== null && ov.importQuantity !== undefined) {
    copiedOverrideSummary.push(`Planned Qty Override: ${ov.importQuantity.toLocaleString()} EA`);
  }
  if (ov.otherImportCostTotalUsd && ov.otherImportCostTotalUsd > 0) {
    copiedOverrideSummary.push(`Other Cost: $${ov.otherImportCostTotalUsd.toLocaleString()}`);
  }
  if (ov.loadingEfficiencyPct !== null && ov.loadingEfficiencyPct !== undefined) {
    copiedOverrideSummary.push(`Loading Eff: ${ov.loadingEfficiencyPct}%`);
  }

  return {
    sourceMode: "CATALOG_COPY",
    sourceProductId: product.id,
    sourceProductName: product.name,
    sourceProductSku: product.letusto_sku || product.manufacture_sku || null,
    copiedAt: new Date().toISOString(),
    isDirty: false,
    shippingMethod: estimateRecord?.shippingMethod || globalSettings.defaultShippingMethod || "OCEAN_FCL",
    containerType: ct,
    fobUnitCostUsdStr: numToStr(positiveOrNull(product.price_usd_fob)),
    packageWidthCmStr: numToStr(positiveOrNull(product.package_width)),
    packageDepthCmStr: numToStr(positiveOrNull(product.package_depth)),
    packageHeightCmStr: numToStr(positiveOrNull(product.package_height)),
    packageWeightGStr: numToStr(positiveOrNull(product.package_weight)),
    cartonPackQtyStr: numToStr(positiveOrNull(product.carton_pack_qty)),
    cartonWidthCmStr: numToStr(positiveOrNull(product.carton_width)),
    cartonDepthCmStr: numToStr(positiveOrNull(product.carton_depth)),
    cartonHeightCmStr: numToStr(positiveOrNull(product.carton_height)),
    cartonWeightKgStr: numToStr(positiveOrNull(product.carton_weight)),
    plannedImportQtyStr: numToStr(ov.importQuantity),
    containerFreightOverrideStr: numToStr(ov.logisticsCostUsd),
    dutyRateOverrideStr: numToStr(ov.dutyRatePct),
    otherImportCostTotalStr: numToStr(ov.otherImportCostTotalUsd ?? 0),
    loadingEfficiencyOverrideStr: numToStr(ov.loadingEfficiencyPct),
    allowMultiContainer: false,
    letustoTargetMarginPct: ov.letustoTargetMarginPct ?? globalSettings.letustoTargetMarginPct ?? 30,
    retailerTargetMarginPct: ov.retailerTargetMarginPct ?? globalSettings.retailerTargetMarginPct ?? 60,
    referenceCurrentWholesaleUsd: positiveOrNull(product.trading_wholesale_price),
    referenceCurrentSrpUsd: positiveOrNull(product.trading_srp_price ?? product.estimated_retail_price),
    referenceCurrentMapUsd: positiveOrNull(product.trading_map_price),
    missingFields,
    copiedOverrideSummary,
  };
}

/**
 * Extracts ProductLogisticsInput & ProductLandedCostOverrides from an EditableSimulationSnapshot
 * so the Simulator passes clean inputs into Agent 1's shared calculation engine.
 */
export function extractEngineInputsFromSnapshot(snapshot: EditableSimulationSnapshot): {
  fobUnitCostUsd: number | null;
  logistics: ProductLogisticsInput;
  scenarioOverrides: ProductLandedCostOverrides;
} {
  const fob = parseOptionalNumber(snapshot.fobUnitCostUsdStr);
  const logistics: ProductLogisticsInput = {
    packageWidthCm: parseOptionalNumber(snapshot.packageWidthCmStr),
    packageDepthCm: parseOptionalNumber(snapshot.packageDepthCmStr),
    packageHeightCm: parseOptionalNumber(snapshot.packageHeightCmStr),
    packageWeightG: parseOptionalNumber(snapshot.packageWeightGStr),
    cartonPackQty: parseOptionalNumber(snapshot.cartonPackQtyStr),
    cartonWidthCm: parseOptionalNumber(snapshot.cartonWidthCmStr),
    cartonDepthCm: parseOptionalNumber(snapshot.cartonDepthCmStr),
    cartonHeightCm: parseOptionalNumber(snapshot.cartonHeightCmStr),
    cartonWeightKg: parseOptionalNumber(snapshot.cartonWeightKgStr),
  };

  const otherCostParsed = parseOptionalNumber(snapshot.otherImportCostTotalStr);
  const scenarioOverrides: ProductLandedCostOverrides = {
    containerType: snapshot.containerType,
    importQuantity: parseOptionalNumber(snapshot.plannedImportQtyStr),
    logisticsCostUsd: parseOptionalNumber(snapshot.containerFreightOverrideStr),
    dutyRatePct: parseOptionalNumber(snapshot.dutyRateOverrideStr),
    // Zero other cost ($0) is explicitly valid!
    otherImportCostTotalUsd: otherCostParsed !== null && otherCostParsed >= 0 ? otherCostParsed : 0,
    loadingEfficiencyPct: parseOptionalNumber(snapshot.loadingEfficiencyOverrideStr),
    letustoTargetMarginPct: snapshot.letustoTargetMarginPct,
    retailerTargetMarginPct: snapshot.retailerTargetMarginPct,
  };

  return { fobUnitCostUsd: fob, logistics, scenarioOverrides };
}

/**
 * Restores an EditableSimulationSnapshot from a saved `pricing_calculations` row
 * (supports both V1 Ocean/Express snapshots and legacy Express calculations).
 */
export function restoreSimulationSnapshotFromSaved(
  savedCalc: any,
  globalSettings: GlobalImportCostSettings
): EditableSimulationSnapshot {
  const v1Snap = savedCalc?.landed_cost_v1_snapshot;
  if (v1Snap?.editableSnapshot) {
    return {
      ...v1Snap.editableSnapshot,
      sourceMode: "SAVED_SNAPSHOT",
      isDirty: false,
    };
  }

  const base = buildStandaloneSimulationSnapshot(globalSettings);
  const resolved = v1Snap?.resolvedInputs;
  const method: ShippingMethodId =
    savedCalc?.shipping_method === "OCEAN_FCL" ? "OCEAN_FCL" : "EXPRESS_TWODAY";
  const ct: ContainerType =
    savedCalc?.container_type ||
    resolved?.containerType?.value ||
    globalSettings.defaultContainerType ||
    "40HQ";

  return {
    ...base,
    sourceMode: "SAVED_SNAPSHOT",
    sourceProductId: savedCalc?.product_id || null,
    sourceProductName: savedCalc?.products?.name || savedCalc?.name || null,
    copiedAt: savedCalc?.created_at || null,
    isDirty: false,
    shippingMethod: method,
    containerType: ct,
    fobUnitCostUsdStr: numToStr(savedCalc?.supplier_unit_price ?? resolved?.fobUnitCostUsd?.value),
    plannedImportQtyStr: numToStr(savedCalc?.import_quantity ?? resolved?.importQuantity?.value),
    containerFreightOverrideStr:
      method === "OCEAN_FCL" ? numToStr(resolved?.logisticsCostPerContainerUsd?.value) : "",
    dutyRateOverrideStr: numToStr(
      savedCalc?.import_tax_cost_percentage ?? resolved?.dutyRatePct?.value
    ),
    otherImportCostTotalStr: numToStr(resolved?.otherImportCostTotalUsd?.value ?? 0),
    loadingEfficiencyOverrideStr: numToStr(resolved?.loadingEfficiencyPct?.value),
    packageWeightGStr: savedCalc?.package_weight_kg
      ? String(Math.round(Number(savedCalc.package_weight_kg) * 1000))
      : "",
    missingFields: [],
    copiedOverrideSummary: [
      `Restored Saved Snapshot: ${savedCalc?.name || "Unnamed"}`,
      savedCalc?.settings_version_used ? `Settings v${savedCalc.settings_version_used}` : "Legacy Settings",
    ],
  };
}

export interface ProvisionalEvaluation {
  isProvisional: boolean;
  reasons: string[];
  blocksOperationalConfirmation: boolean;
}

/**
 * Evaluates whether a LandedCostCalculationResult is provisional (missing/invalid payload or weight)
 * and whether it must block operational confirmation.
 */
export function evaluateProvisionalStatus(
  result: LandedCostCalculationResult | null
): ProvisionalEvaluation {
  if (!result) {
    return {
      isProvisional: false,
      reasons: [],
      blocksOperationalConfirmation: true,
    };
  }

  const reasons: string[] = [];
  let hasBlockingError = !result.isReady;

  for (const issue of result.issues) {
    if (issue.severity === "ERROR") {
      hasBlockingError = true;
    }
    if (
      issue.code === "CONTAINER_MAX_PAYLOAD_NOT_CONFIGURED" ||
      issue.code === "CARTON_WEIGHT_LESS_THAN_PACKAGES" ||
      issue.code === "MISSING_CARTON_WEIGHT" ||
      issue.code === "INVALID_CARTON_WEIGHT" ||
      issue.code === "CARTON_CBM_MISMATCH"
    ) {
      reasons.push(issue.message);
    }
  }

  // Also respect any future provisional flag added by Agent 1's KSN-LC-001-R1 contract
  const anyResult = result as any;
  if (anyResult.isProvisional === true && reasons.length === 0) {
    reasons.push("Provisional volume-only calculation — verify weight/payload before operational confirmation.");
  }

  const isProvisional = Boolean(anyResult.isProvisional) || reasons.length > 0;
  const hasWeightInconsistency = result.issues.some(
    (i) =>
      i.code === "CARTON_WEIGHT_LESS_THAN_PACKAGES" ||
      i.code === "MISSING_CARTON_WEIGHT" ||
      i.code === "INVALID_CARTON_WEIGHT"
  );

  return {
    isProvisional,
    reasons,
    blocksOperationalConfirmation: hasBlockingError || hasWeightInconsistency,
  };
}
