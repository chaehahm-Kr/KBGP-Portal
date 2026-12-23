/**
 * KSN-LANDED-COST-V1 — Authoritative Shared Landed Cost, Target Margin & Reverse FOB Engine
 * Pure deterministic calculation logic — zero DB, UI, or HTTP dependencies.
 * Reused across Product Catalog (Agent 1), Pricing Simulator (Agent 2), and Trading Products (Agent 2).
 */

import {
  ceilToCents,
  DUTY_BASIS_DISCLOSURE,
  floorToCents,
  GROSS_MARGIN_DISCLAIMER,
  MONETARY_PRECISION,
  roundTo,
} from "./constants";
import { calculateContainerCapacity } from "./logistics-validator";
import {
  LANDED_COST_CONTRACT_VERSION,
  type ContainerType,
  type ExpressCalculationInput,
  type GlobalImportCostSettings,
  type LandedCostCalculationResult,
  type OceanFclCalculationInput,
  type ProductLandedCostOverrides,
  type ProductLogisticsInput,
  type ResolvedInputTrace,
  type ReverseTargetFobInput,
  type ReverseTargetFobResult,
  type TargetMarginPricingInput,
  type TargetMarginPricingResult,
  type ValidationIssue,
  type ValueSource,
} from "./types";

function resolveWithPrecedence<T>(
  globalVal: T,
  productVal: T | null | undefined,
  scenarioVal: T | null | undefined
): ResolvedInputTrace<T> {
  if (scenarioVal !== null && scenarioVal !== undefined) {
    return { value: scenarioVal, source: "SCENARIO_OVERRIDE" };
  }
  if (productVal !== null && productVal !== undefined) {
    return { value: productVal, source: "PRODUCT_OVERRIDE" };
  }
  return { value: globalVal, source: "GLOBAL_DEFAULT" };
}

/**
 * Authoritative Ocean FCL Landed Cost calculation.
 * Never silently treats missing FOB, missing freight, or inconsistent logistics as $0.
 */
export function calculateOceanFclLandedCost(
  input: OceanFclCalculationInput
): LandedCostCalculationResult {
  const calculatedAt = new Date().toISOString();
  const purpose = input.purpose || "ESTIMATED_CATALOG";
  const settings = input.globalSettings;
  const prodOv = input.productOverrides || {};
  const scenOv = input.scenarioOverrides || {};

  const issues: ValidationIssue[] = [];
  const assumptions: string[] = [
    DUTY_BASIS_DISCLOSURE,
    `Duty estimation basis: ${settings.dutyEstimationBasis === "CIF_ESTIMATE" ? "CIF Estimate (FOB + Logistics)" : "FOB Value (planning basis; not a statutory customs valuation determination)"}.`,
    settings.logisticsCostCoverageNotes,
  ];

  // 1. Validate FOB Unit Cost
  const fobRaw = input.fobUnitCostUsd;
  const fobValid = typeof fobRaw === "number" && Number.isFinite(fobRaw) && fobRaw > 0;
  if (fobRaw === null || fobRaw === undefined) {
    issues.push({
      code: "MISSING_FOB_PRICE",
      severity: "ERROR",
      field: "fobUnitCostUsd",
      message: "FOB 단가(USD)가 입력되지 않아 자동 Landed Cost를 산출할 수 없습니다.",
      remediationTarget: "PRICE_TAB",
    });
  } else if (!fobValid) {
    issues.push({
      code: "INVALID_FOB_PRICE",
      severity: "ERROR",
      field: "fobUnitCostUsd",
      message: `FOB 단가(${fobRaw})는 $0보다 큰 유효한 숫자여야 합니다.`,
      remediationTarget: "PRICE_TAB",
    });
  }

  // 2. Resolve Container Type, Duty Rate, Loading Efficiency, Other Costs
  const resolvedContainerType = resolveWithPrecedence<ContainerType>(
    settings.defaultContainerType,
    prodOv.containerType,
    scenOv.containerType
  );
  const containerConfig = settings.containers[resolvedContainerType.value];

  const resolvedDutyRate = resolveWithPrecedence<number>(
    settings.defaultDutyRatePct,
    prodOv.dutyRatePct,
    scenOv.dutyRatePct
  );
  if (!Number.isFinite(resolvedDutyRate.value) || resolvedDutyRate.value < 0 || resolvedDutyRate.value >= 100) {
    issues.push({
      code: "INVALID_DUTY_RATE",
      severity: "ERROR",
      field: "dutyRatePct",
      message: `예상 관세율(${resolvedDutyRate.value}%)은 0% 이상 100% 미만이어야 합니다.`,
      remediationTarget: resolvedDutyRate.source === "GLOBAL_DEFAULT" ? "SCENARIO_SETTINGS" : "PRODUCT_OVERRIDE",
    });
  }

  const resolvedOtherCost = resolveWithPrecedence<number>(
    0,
    prodOv.otherImportCostTotalUsd,
    scenOv.otherImportCostTotalUsd
  );
  if (!Number.isFinite(resolvedOtherCost.value) || resolvedOtherCost.value < 0) {
    issues.push({
      code: "INVALID_OTHER_COST",
      severity: "ERROR",
      field: "otherImportCostTotalUsd",
      message: `기타 수입 비용(${resolvedOtherCost.value})은 0 이상이어야 합니다.`,
      remediationTarget: "PRODUCT_OVERRIDE",
    });
  }

  if (!containerConfig) {
    issues.push({
      code: "MISSING_CONTAINER_CONFIG",
      severity: "ERROR",
      field: "containerType",
      message: `${resolvedContainerType.value} 컨테이너 설정을 찾을 수 없습니다.`,
      remediationTarget: "SCENARIO_SETTINGS",
    });
  }

  const resolvedEfficiency = containerConfig
    ? resolveWithPrecedence<number>(
        containerConfig.loadingEfficiencyPct,
        prodOv.loadingEfficiencyPct,
        scenOv.loadingEfficiencyPct
      )
    : null;

  const resolvedFreight = containerConfig
    ? resolveWithPrecedence<number | null>(
        containerConfig.totalLogisticsCostUsd,
        prodOv.logisticsCostUsd,
        scenOv.logisticsCostUsd
      )
    : null;

  if (!resolvedFreight || resolvedFreight.value === null || resolvedFreight.value === undefined) {
    issues.push({
      code: "CONTAINER_FREIGHT_NOT_CONFIGURED",
      severity: "ERROR",
      field: "logisticsCostUsd",
      message: `${resolvedContainerType.value} 컨테이너 물류비(Door-to-Door Logistics Cost)가 설정되지 않았습니다(Not Configured). Scenario Settings에서 설정하거나 제품별 오버라이드를 입력해 주세요.`,
      remediationTarget: "SCENARIO_SETTINGS",
    });
  } else if (!Number.isFinite(resolvedFreight.value) || resolvedFreight.value <= 0) {
    issues.push({
      code: "CONTAINER_FREIGHT_NOT_CONFIGURED",
      severity: "ERROR",
      field: "logisticsCostUsd",
      message: `${resolvedContainerType.value} 컨테이너 물류비($${resolvedFreight.value})는 $0보다 큰 유효한 금액이어야 합니다.`,
      remediationTarget: resolvedFreight.source === "GLOBAL_DEFAULT" ? "SCENARIO_SETTINGS" : "PRODUCT_OVERRIDE",
    });
  }

  // 3. Container Capacity & Logistics Cross-Field Validation
  const capacity = containerConfig
    ? calculateContainerCapacity(
        input.logistics,
        containerConfig,
        resolvedEfficiency?.source !== "GLOBAL_DEFAULT" ? resolvedEfficiency?.value : null
      )
    : null;

  if (capacity) {
    issues.push(...capacity.issues);
  }

  // 4. Resolve Import Quantity (Explicit Override vs Auto Container Capacity — including provisional volume-only capacity)
  const explicitQty =
    scenOv.importQuantity !== null && scenOv.importQuantity !== undefined
      ? { value: scenOv.importQuantity, source: "SCENARIO_OVERRIDE" as ValueSource }
      : prodOv.importQuantity !== null && prodOv.importQuantity !== undefined
      ? { value: prodOv.importQuantity, source: "PRODUCT_OVERRIDE" as ValueSource }
      : null;

  const hasUsableCapacityUnits = Boolean(
    capacity && capacity.estimatedUnits !== null && capacity.estimatedUnits > 0
  );

  const resolvedQuantity: ResolvedInputTrace<number | null> = explicitQty
    ? explicitQty
    : {
        value: hasUsableCapacityUnits ? capacity!.estimatedUnits! : null,
        source: "GLOBAL_DEFAULT",
      };

  let containerCount: number | null = null;
  if (resolvedQuantity.value !== null) {
    if (!Number.isFinite(resolvedQuantity.value) || resolvedQuantity.value <= 0 || !Number.isInteger(resolvedQuantity.value)) {
      issues.push({
        code: "INVALID_IMPORT_QUANTITY",
        severity: "ERROR",
        field: "importQuantity",
        message: `수입 수량(${resolvedQuantity.value})은 1 이상의 정수여야 합니다.`,
        remediationTarget: "PRODUCT_OVERRIDE",
      });
    } else if (hasUsableCapacityUnits) {
      const maxSingleUnits = capacity!.estimatedUnits!;
      if (resolvedQuantity.value > maxSingleUnits) {
        if (input.allowMultiContainer) {
          containerCount = Math.ceil(resolvedQuantity.value / maxSingleUnits);
          assumptions.push(
            `Multi-container allocation: ${resolvedQuantity.value.toLocaleString()} units exceeds 1× ${resolvedContainerType.value} (${maxSingleUnits.toLocaleString()} units); allocated ${containerCount} full containers.`
          );
        } else {
          issues.push({
            code: "OVER_CONTAINER_CAPACITY",
            severity: "ERROR",
            field: "importQuantity",
            message: `지정된 수입 수량(${resolvedQuantity.value.toLocaleString()}개)이 ${resolvedContainerType.value} 1대 최대 적재 가능 수량(${maxSingleUnits.toLocaleString()}개)을 초과합니다. 수량을 조정하거나 멀티 컨테이너 시뮬레이션을 사용해 주세요.`,
            details: {
              requestedQuantity: resolvedQuantity.value,
              maxSingleContainerUnits: maxSingleUnits,
              containerType: resolvedContainerType.value,
            },
            remediationTarget: "PRODUCT_OVERRIDE",
          });
        }
      } else {
        containerCount = 1;
        if (resolvedQuantity.value < maxSingleUnits) {
          assumptions.push(
            `Partial FCL load (${resolvedQuantity.value.toLocaleString()} / ${maxSingleUnits.toLocaleString()} max units): full 1× ${resolvedContainerType.value} container logistics cost is allocated to the selected quantity.`
          );
        }
      }
    } else {
      containerCount = null;
    }
  }

  // Helper to compute authoritative arithmetic breakdown
  const computeBreakdown = (qty: number, fob: number, freightPerContainer: number, cCount: number) => {
    const totalProductCostUsd = fob * qty;
    const totalLogisticsCostUsd = freightPerContainer * cCount;
    const estimatedCustomsValueUsd =
      settings.dutyEstimationBasis === "CIF_ESTIMATE"
        ? totalProductCostUsd + totalLogisticsCostUsd
        : totalProductCostUsd;
    const estimatedDutyTotalUsd = estimatedCustomsValueUsd * (resolvedDutyRate.value / 100);
    const otherImportCostTotalUsd = resolvedOtherCost.value;
    const totalImportCostUsd = totalLogisticsCostUsd + estimatedDutyTotalUsd + otherImportCostTotalUsd;

    const logisticsPerUnitUsd = totalLogisticsCostUsd / qty;
    const dutyPerUnitUsd = estimatedDutyTotalUsd / qty;
    const otherImportCostPerUnitUsd = otherImportCostTotalUsd / qty;
    const importCostPerUnitUsd = totalImportCostUsd / qty;
    const landedCostPerUnitUsd = fob + importCostPerUnitUsd;

    return {
      importQuantity: qty,
      fobUnitCostUsd: roundTo(fob, MONETARY_PRECISION.UNIT_COST_DECIMALS),
      totalProductCostUsd: roundTo(totalProductCostUsd, 2),
      estimatedCustomsValueUsd: roundTo(estimatedCustomsValueUsd, 2),
      totalLogisticsCostUsd: roundTo(totalLogisticsCostUsd, 2),
      estimatedDutyTotalUsd: roundTo(estimatedDutyTotalUsd, 2),
      otherImportCostTotalUsd: roundTo(otherImportCostTotalUsd, 2),
      totalImportCostUsd: roundTo(totalImportCostUsd, 2),
      logisticsPerUnitUsd: roundTo(logisticsPerUnitUsd, MONETARY_PRECISION.UNIT_COST_DECIMALS),
      dutyPerUnitUsd: roundTo(dutyPerUnitUsd, MONETARY_PRECISION.UNIT_COST_DECIMALS),
      otherImportCostPerUnitUsd: roundTo(otherImportCostPerUnitUsd, MONETARY_PRECISION.UNIT_COST_DECIMALS),
      importCostPerUnitUsd: roundTo(importCostPerUnitUsd, MONETARY_PRECISION.UNIT_COST_DECIMALS),
      landedCostPerUnitUsd: roundTo(landedCostPerUnitUsd, MONETARY_PRECISION.UNIT_COST_DECIMALS),
    };
  };

  // Distinguish weight-only blocking errors (eligible for provisional volume-only catalog preview)
  // from non-weight blocking errors (missing FOB, missing freight, invalid volume, over-capacity, etc.)
  const WEIGHT_ONLY_ERROR_CODES = new Set([
    "MISSING_CARTON_WEIGHT",
    "INVALID_CARTON_WEIGHT",
    "CARTON_WEIGHT_LESS_THAN_PACKAGES",
    "INVALID_PACKAGE_WEIGHT",
    "INVALID_MAX_PAYLOAD",
  ]);
  const nonWeightBlockingErrors = issues.filter(
    (i) => i.severity === "ERROR" && !WEIGHT_ONLY_ERROR_CODES.has(i.code)
  );
  const hasBlockingError = issues.some((i) => i.severity === "ERROR");

  if (
    hasBlockingError ||
    !fobValid ||
    !resolvedFreight?.value ||
    !resolvedQuantity.value ||
    !containerCount
  ) {
    // Allow provisional volume-only breakdown ONLY when all non-weight inputs (FOB, freight, volume, qty) are valid
    const canComputeProvisional =
      nonWeightBlockingErrors.length === 0 &&
      fobValid &&
      Boolean(resolvedFreight?.value) &&
      Boolean(resolvedQuantity.value) &&
      Boolean(containerCount) &&
      Boolean(capacity?.isProvisional);

    const provisionalBreakdown = canComputeProvisional
      ? computeBreakdown(resolvedQuantity.value!, fobRaw!, resolvedFreight!.value!, containerCount!)
      : null;

    if (canComputeProvisional) {
      assumptions.push(
        "Provisional Volume-Only Estimate: carton/package weight inconsistency or missing weight prevents verified capacity; operational Trading confirmation is blocked until resolved."
      );
    }

    return {
      contractVersion: LANDED_COST_CONTRACT_VERSION,
      purpose,
      shippingMethod: "OCEAN_FCL",
      currency: "USD",
      isReady: false,
      isProvisional: Boolean(capacity?.isProvisional || canComputeProvisional),
      eligibleForOperationalConfirmation: false,
      provisionalReason: capacity?.provisionalReason || null,
      calculatedAt,
      settingsVersion: settings.version,
      dutyEstimationBasis: settings.dutyEstimationBasis,
      assumptions,
      issues,
      resolvedInputs: {
        fobUnitCostUsd: { value: fobValid ? fobRaw! : null, source: "PRODUCT_MASTER" },
        containerType: resolvedContainerType,
        dutyRatePct: resolvedDutyRate,
        logisticsCostPerContainerUsd: resolvedFreight,
        importQuantity: resolvedQuantity,
        otherImportCostTotalUsd: resolvedOtherCost,
        loadingEfficiencyPct: resolvedEfficiency,
      },
      capacity,
      containerCount,
      breakdown: null,
      provisionalBreakdown,
    };
  }

  // 5. Authoritative Ocean FCL Arithmetic (preserve full precision internally)
  // R2 Policy: missing payload or weight warnings do NOT block saving or explicit staff operational confirmation;
  // warnings and provisional volume-only assumptions are preserved in the snapshot and never labeled as verified payload capacity.
  const breakdown = computeBreakdown(resolvedQuantity.value, fobRaw!, resolvedFreight.value, containerCount);
  const isProvisional = Boolean(capacity?.isProvisional);
  if (isProvisional && capacity?.provisionalReason) {
    assumptions.push(`Volume-Only Capacity Notice: ${capacity.provisionalReason}`);
  }

  return {
    contractVersion: LANDED_COST_CONTRACT_VERSION,
    purpose,
    shippingMethod: "OCEAN_FCL",
    currency: "USD",
    isReady: true,
    isProvisional,
    eligibleForOperationalConfirmation: true,
    provisionalReason: capacity?.provisionalReason || null,
    calculatedAt,
    settingsVersion: settings.version,
    dutyEstimationBasis: settings.dutyEstimationBasis,
    assumptions,
    issues,
    resolvedInputs: {
      fobUnitCostUsd: { value: fobRaw!, source: "PRODUCT_MASTER" },
      containerType: resolvedContainerType,
      dutyRatePct: resolvedDutyRate,
      logisticsCostPerContainerUsd: resolvedFreight,
      importQuantity: resolvedQuantity,
      otherImportCostTotalUsd: resolvedOtherCost,
      loadingEfficiencyPct: resolvedEfficiency,
    },
    capacity,
    containerCount,
    breakdown,
    provisionalBreakdown: null,
  };
}

/**
 * Authoritative Express (TwoDay) Landed Cost calculation using the SAME shared formulas.
 * Consumes normalized USD quote from existing TwoDay rate adapter (or manual express override).
 */
export function calculateExpressLandedCost(
  input: ExpressCalculationInput
): LandedCostCalculationResult {
  const calculatedAt = new Date().toISOString();
  const purpose = input.purpose || "SIMULATED_SCENARIO";
  const settings = input.globalSettings;
  const issues: ValidationIssue[] = [];
  const assumptions: string[] = [
    DUTY_BASIS_DISCLOSURE,
    `Shipping method: Express (TwoDay rate adapter / explicit USD quote).`,
  ];

  const fobValid = typeof input.fobUnitCostUsd === "number" && Number.isFinite(input.fobUnitCostUsd) && input.fobUnitCostUsd > 0;
  if (!fobValid) {
    issues.push({
      code: input.fobUnitCostUsd == null ? "MISSING_FOB_PRICE" : "INVALID_FOB_PRICE",
      severity: "ERROR",
      field: "fobUnitCostUsd",
      message: "유효한 FOB 단가(USD)가 필요합니다.",
      remediationTarget: "PRICE_TAB",
    });
  }

  if (!Number.isFinite(input.importQuantity) || input.importQuantity <= 0 || !Number.isInteger(input.importQuantity)) {
    issues.push({
      code: "INVALID_IMPORT_QUANTITY",
      severity: "ERROR",
      field: "importQuantity",
      message: "수입 수량은 1 이상의 정수여야 합니다.",
      remediationTarget: "PRODUCT_OVERRIDE",
    });
  }

  if (input.expressShippingTotalUsd === null || input.expressShippingTotalUsd === undefined) {
    issues.push({
      code: "EXPRESS_QUOTE_MISSING",
      severity: "ERROR",
      field: "expressShippingTotalUsd",
      message: "Express 배송비(USD) 조회 결과가 없습니다.",
      remediationTarget: "PRODUCT_OVERRIDE",
    });
  } else if (!Number.isFinite(input.expressShippingTotalUsd) || input.expressShippingTotalUsd < 0) {
    issues.push({
      code: "INVALID_EXPRESS_QUOTE",
      severity: "ERROR",
      field: "expressShippingTotalUsd",
      message: "유효한 Express 배송비(USD)를 입력해 주세요.",
      remediationTarget: "PRODUCT_OVERRIDE",
    });
  }

  const resolvedDutyRate = resolveWithPrecedence<number>(
    settings.defaultDutyRatePct,
    null,
    input.dutyRatePctOverride
  );
  if (!Number.isFinite(resolvedDutyRate.value) || resolvedDutyRate.value < 0 || resolvedDutyRate.value >= 100) {
    issues.push({
      code: "INVALID_DUTY_RATE",
      severity: "ERROR",
      field: "dutyRatePct",
      message: "예상 관세율은 0% 이상 100% 미만이어야 합니다.",
      remediationTarget: "SCENARIO_SETTINGS",
    });
  }

  const otherTotal = input.otherImportCostTotalUsd ?? 0;
  if (!Number.isFinite(otherTotal) || otherTotal < 0) {
    issues.push({
      code: "INVALID_OTHER_COST",
      severity: "ERROR",
      field: "otherImportCostTotalUsd",
      message: "기타 수입 비용은 0 이상이어야 합니다.",
      remediationTarget: "PRODUCT_OVERRIDE",
    });
  }

  if (issues.some((i) => i.severity === "ERROR")) {
    return {
      contractVersion: LANDED_COST_CONTRACT_VERSION,
      purpose,
      shippingMethod: "EXPRESS_TWODAY",
      currency: "USD",
      isReady: false,
      isProvisional: false,
      eligibleForOperationalConfirmation: false,
      provisionalReason: null,
      calculatedAt,
      settingsVersion: settings.version,
      dutyEstimationBasis: settings.dutyEstimationBasis,
      assumptions,
      issues,
      resolvedInputs: {
        fobUnitCostUsd: { value: fobValid ? input.fobUnitCostUsd! : null, source: "PRODUCT_MASTER" },
        containerType: null,
        dutyRatePct: resolvedDutyRate,
        logisticsCostPerContainerUsd: null,
        importQuantity: { value: input.importQuantity > 0 ? input.importQuantity : null, source: "SCENARIO_OVERRIDE" },
        otherImportCostTotalUsd: { value: otherTotal, source: otherTotal > 0 ? "SCENARIO_OVERRIDE" : "GLOBAL_DEFAULT" },
        loadingEfficiencyPct: null,
      },
      capacity: null,
      containerCount: null,
      breakdown: null,
      provisionalBreakdown: null,
    };
  }

  const qty = input.importQuantity;
  const fob = input.fobUnitCostUsd!;
  const totalProductCostUsd = fob * qty;
  const totalLogisticsCostUsd = input.expressShippingTotalUsd!;
  const estimatedCustomsValueUsd =
    settings.dutyEstimationBasis === "CIF_ESTIMATE"
      ? totalProductCostUsd + totalLogisticsCostUsd
      : totalProductCostUsd;
  const estimatedDutyTotalUsd = estimatedCustomsValueUsd * (resolvedDutyRate.value / 100);
  const totalImportCostUsd = totalLogisticsCostUsd + estimatedDutyTotalUsd + otherTotal;

  const logisticsPerUnitUsd = totalLogisticsCostUsd / qty;
  const dutyPerUnitUsd = estimatedDutyTotalUsd / qty;
  const otherImportCostPerUnitUsd = otherTotal / qty;
  const importCostPerUnitUsd = totalImportCostUsd / qty;
  const landedCostPerUnitUsd = fob + importCostPerUnitUsd;

  return {
    contractVersion: LANDED_COST_CONTRACT_VERSION,
    purpose,
    shippingMethod: "EXPRESS_TWODAY",
    currency: "USD",
    isReady: true,
    isProvisional: false,
    eligibleForOperationalConfirmation: true,
    provisionalReason: null,
    calculatedAt,
    settingsVersion: settings.version,
    dutyEstimationBasis: settings.dutyEstimationBasis,
    assumptions,
    issues,
    resolvedInputs: {
      fobUnitCostUsd: { value: fob, source: "PRODUCT_MASTER" },
      containerType: null,
      dutyRatePct: resolvedDutyRate,
      logisticsCostPerContainerUsd: {
        value: totalLogisticsCostUsd,
        source: input.shippingQuoteSource || "TWODAY_API",
      },
      importQuantity: { value: qty, source: "SCENARIO_OVERRIDE" },
      otherImportCostTotalUsd: { value: otherTotal, source: otherTotal > 0 ? "SCENARIO_OVERRIDE" : "GLOBAL_DEFAULT" },
      loadingEfficiencyPct: null,
    },
    capacity: null,
    containerCount: null,
    breakdown: {
      importQuantity: qty,
      fobUnitCostUsd: roundTo(fob, MONETARY_PRECISION.UNIT_COST_DECIMALS),
      totalProductCostUsd: roundTo(totalProductCostUsd, 2),
      estimatedCustomsValueUsd: roundTo(estimatedCustomsValueUsd, 2),
      totalLogisticsCostUsd: roundTo(totalLogisticsCostUsd, 2),
      estimatedDutyTotalUsd: roundTo(estimatedDutyTotalUsd, 2),
      otherImportCostTotalUsd: roundTo(otherTotal, 2),
      totalImportCostUsd: roundTo(totalImportCostUsd, 2),
      logisticsPerUnitUsd: roundTo(logisticsPerUnitUsd, MONETARY_PRECISION.UNIT_COST_DECIMALS),
      dutyPerUnitUsd: roundTo(dutyPerUnitUsd, MONETARY_PRECISION.UNIT_COST_DECIMALS),
      otherImportCostPerUnitUsd: roundTo(otherImportCostPerUnitUsd, MONETARY_PRECISION.UNIT_COST_DECIMALS),
      importCostPerUnitUsd: roundTo(importCostPerUnitUsd, MONETARY_PRECISION.UNIT_COST_DECIMALS),
      landedCostPerUnitUsd: roundTo(landedCostPerUnitUsd, MONETARY_PRECISION.UNIT_COST_DECIMALS),
    },
    provisionalBreakdown: null,
  };
}

/**
 * Target Gross Margin & Recommended Pricing Calculator.
 * Uses GROSS MARGIN (NOT markup), rounds recommended prices upward to cents to preserve target margins,
 * and uses the rounded recommended wholesale when deriving recommended SRP.
 */
export function calculateTargetMarginPricing(
  input: TargetMarginPricingInput
): TargetMarginPricingResult {
  const issues: ValidationIssue[] = [];
  const { letustoTargetMarginPct, retailerTargetMarginPct } = input;

  if (!Number.isFinite(letustoTargetMarginPct) || letustoTargetMarginPct < 0 || letustoTargetMarginPct >= 100) {
    issues.push({
      code: "INVALID_TARGET_MARGIN",
      severity: "ERROR",
      field: "letustoTargetMarginPct",
      message: `Letusto 목표 마진(${letustoTargetMarginPct}%)은 0% 이상 100% 미만이어야 합니다.`,
      remediationTarget: "PRICE_TAB",
    });
  }

  if (!Number.isFinite(retailerTargetMarginPct) || retailerTargetMarginPct < 0 || retailerTargetMarginPct >= 100) {
    issues.push({
      code: "INVALID_TARGET_MARGIN",
      severity: "ERROR",
      field: "retailerTargetMarginPct",
      message: `리테일러 목표 마진(${retailerTargetMarginPct}%)은 0% 이상 100% 미만이어야 합니다.`,
      remediationTarget: "PRICE_TAB",
    });
  }

  const landed = input.landedCostPerUnitUsd;
  const hasValidLanded = typeof landed === "number" && Number.isFinite(landed) && landed > 0;

  let recommendedWholesaleUsd: number | null = null;
  let recommendedSrpUsd: number | null = null;
  let recommendedLetustoGrossProfitUsd: number | null = null;
  let recommendedLetustoActualMarginPct: number | null = null;
  let recommendedRetailerGrossProfitUsd: number | null = null;
  let recommendedRetailerActualMarginPct: number | null = null;

  if (!issues.some((i) => i.severity === "ERROR") && hasValidLanded) {
    const rawWholesale = landed! / (1 - letustoTargetMarginPct / 100);
    recommendedWholesaleUsd = ceilToCents(rawWholesale);

    const rawSrp = recommendedWholesaleUsd / (1 - retailerTargetMarginPct / 100);
    recommendedSrpUsd = ceilToCents(rawSrp);

    recommendedLetustoGrossProfitUsd = roundTo(recommendedWholesaleUsd - landed!, 2);
    recommendedLetustoActualMarginPct = roundTo(
      ((recommendedWholesaleUsd - landed!) / recommendedWholesaleUsd) * 100,
      MONETARY_PRECISION.MARGIN_PCT_DECIMALS
    );

    recommendedRetailerGrossProfitUsd = roundTo(recommendedSrpUsd - recommendedWholesaleUsd, 2);
    recommendedRetailerActualMarginPct = roundTo(
      ((recommendedSrpUsd - recommendedWholesaleUsd) / recommendedSrpUsd) * 100,
      MONETARY_PRECISION.MARGIN_PCT_DECIMALS
    );
  }

  // Existing / selected price comparison (allows negative margins to be displayed clearly!)
  const exWholesale =
    typeof input.existingWholesaleUsd === "number" && Number.isFinite(input.existingWholesaleUsd) && input.existingWholesaleUsd > 0
      ? input.existingWholesaleUsd
      : null;
  const exSrp =
    typeof input.existingSrpUsd === "number" && Number.isFinite(input.existingSrpUsd) && input.existingSrpUsd > 0
      ? input.existingSrpUsd
      : null;

  const letustoGrossProfitUsd =
    exWholesale !== null && hasValidLanded ? roundTo(exWholesale - landed!, 2) : null;
  const letustoGrossMarginPct =
    exWholesale !== null && hasValidLanded
      ? roundTo(((exWholesale - landed!) / exWholesale) * 100, MONETARY_PRECISION.MARGIN_PCT_DECIMALS)
      : null;
  const letustoMeetsTarget =
    letustoGrossMarginPct !== null ? letustoGrossMarginPct >= letustoTargetMarginPct - 0.05 : null;

  const retailerGrossProfitUsd =
    exSrp !== null && exWholesale !== null ? roundTo(exSrp - exWholesale, 2) : null;
  const retailerGrossMarginPct =
    exSrp !== null && exWholesale !== null
      ? roundTo(((exSrp - exWholesale) / exSrp) * 100, MONETARY_PRECISION.MARGIN_PCT_DECIMALS)
      : null;
  const retailerMeetsTarget =
    retailerGrossMarginPct !== null ? retailerGrossMarginPct >= retailerTargetMarginPct - 0.05 : null;

  return {
    isValid: !issues.some((i) => i.severity === "ERROR") && hasValidLanded,
    issues,
    letustoTargetMarginPct,
    retailerTargetMarginPct,
    recommendedWholesaleUsd,
    recommendedSrpUsd,
    recommendedLetustoGrossProfitUsd,
    recommendedLetustoActualMarginPct,
    recommendedRetailerGrossProfitUsd,
    recommendedRetailerActualMarginPct,
    existingComparison: {
      wholesaleUsd: exWholesale,
      srpUsd: exSrp,
      letustoGrossProfitUsd,
      letustoGrossMarginPct,
      letustoMeetsTarget,
      retailerGrossProfitUsd,
      retailerGrossMarginPct,
      retailerMeetsTarget,
    },
    disclaimer: GROSS_MARGIN_DISCLAIMER,
  };
}

/**
 * Reverse Target Cost & Maximum Acceptable FOB Calculator for sourcing negotiations.
 * Floors cent-level maximum prices so rounded values never exceed target constraints.
 * Returns isFeasible: false instead of recommending negative supplier FOB.
 */
export function calculateReverseTargetFob(
  input: ReverseTargetFobInput
): ReverseTargetFobResult {
  const issues: ValidationIssue[] = [];
  const basis = input.dutyEstimationBasis || "FOB_VALUE";
  const assumptions = [
    `Duty basis: ${basis === "CIF_ESTIMATE" ? "CIF Estimate (FOB + Logistics)" : "FOB-based ad valorem estimation model"}.`,
    "Cent-level floor rounding applied so rounded maximum Wholesale, Landed Cost, and FOB never breach target margins.",
    GROSS_MARGIN_DISCLAIMER,
  ];

  const srp = input.targetSrpUsd;
  if (typeof srp !== "number" || !Number.isFinite(srp) || srp <= 0) {
    issues.push({
      code: "INVALID_TARGET_MARGIN",
      severity: "ERROR",
      field: "targetSrpUsd",
      message: "목표 미국 소비자가(Target SRP)는 $0보다 큰 값이어야 합니다.",
    });
  }
  if (!Number.isFinite(input.letustoTargetMarginPct) || input.letustoTargetMarginPct < 0 || input.letustoTargetMarginPct >= 100) {
    issues.push({
      code: "INVALID_TARGET_MARGIN",
      severity: "ERROR",
      field: "letustoTargetMarginPct",
      message: "Letusto 목표 마진은 0% 이상 100% 미만이어야 합니다.",
    });
  }
  if (!Number.isFinite(input.retailerTargetMarginPct) || input.retailerTargetMarginPct < 0 || input.retailerTargetMarginPct >= 100) {
    issues.push({
      code: "INVALID_TARGET_MARGIN",
      severity: "ERROR",
      field: "retailerTargetMarginPct",
      message: "리테일러 목표 마진은 0% 이상 100% 미만이어야 합니다.",
    });
  }
  if (!Number.isFinite(input.dutyRatePct) || input.dutyRatePct < 0 || input.dutyRatePct >= 100) {
    issues.push({
      code: "INVALID_DUTY_RATE",
      severity: "ERROR",
      field: "dutyRatePct",
      message: "예상 관세율은 0% 이상 100% 미만이어야 합니다.",
    });
  }

  const logisticsPerUnit = input.logisticsPerUnitUsd;
  const otherPerUnit = input.otherImportCostPerUnitUsd ?? 0;

  if (issues.length > 0) {
    return {
      isValid: false,
      isFeasible: false,
      issues,
      assumptions,
      maxWholesaleUsd: null,
      maxLandedCostUsd: null,
      maxFobUsd: null,
      currentFobUsd: input.currentFobUsd ?? null,
      requiredFobReductionUsd: null,
      requiredFobReductionPct: null,
    };
  }

  const maxWholesaleUsd = floorToCents(srp! * (1 - input.retailerTargetMarginPct / 100));
  const maxLandedCostUsd = floorToCents(maxWholesaleUsd * (1 - input.letustoTargetMarginPct / 100));

  const dutyRate = input.dutyRatePct / 100;
  // FOB_VALUE: Landed = FOB * (1 + dutyRate) + logistics + other => FOB = (Landed - logistics - other) / (1 + dutyRate)
  // CIF_ESTIMATE: Landed = (FOB + logistics) * (1 + dutyRate) + other => FOB = ((Landed - other) / (1 + dutyRate)) - logistics
  const rawMaxFob =
    basis === "CIF_ESTIMATE"
      ? (maxLandedCostUsd - otherPerUnit) / (1 + dutyRate) - logisticsPerUnit
      : (maxLandedCostUsd - logisticsPerUnit - otherPerUnit) / (1 + dutyRate);

  const maxFobUsd = floorToCents(rawMaxFob);
  if (maxFobUsd <= 0) {
    issues.push({
      code: "REVERSE_FOB_INFEASIBLE",
      severity: "ERROR",
      field: "maxFobUsd",
      message: `목표 소비자가($${srp!.toFixed(2)})와 목표 마진 기준 최대 허용 Landed Cost($${maxLandedCostUsd.toFixed(2)})가 단위 물류·기타 비용($${(logisticsPerUnit + otherPerUnit).toFixed(2)})을 충당하지 못해 역산이 불가능합니다(Infeasible).`,
    });
    return {
      isValid: true,
      isFeasible: false,
      issues,
      assumptions,
      maxWholesaleUsd,
      maxLandedCostUsd,
      maxFobUsd: null,
      currentFobUsd: input.currentFobUsd ?? null,
      requiredFobReductionUsd: null,
      requiredFobReductionPct: null,
    };
  }

  const currentFob =
    typeof input.currentFobUsd === "number" && Number.isFinite(input.currentFobUsd) && input.currentFobUsd > 0
      ? input.currentFobUsd
      : null;

  const requiredFobReductionUsd = currentFob !== null ? roundTo(currentFob - maxFobUsd, 2) : null;
  const requiredFobReductionPct =
    currentFob !== null && requiredFobReductionUsd !== null
      ? roundTo((requiredFobReductionUsd / currentFob) * 100, 1)
      : null;

  return {
    isValid: true,
    isFeasible: true,
    issues,
    assumptions,
    maxWholesaleUsd,
    maxLandedCostUsd,
    maxFobUsd,
    currentFobUsd: currentFob,
    requiredFobReductionUsd,
    requiredFobReductionPct,
  };
}

/**
 * Deterministic fingerprint of calculation inputs for stale-estimate detection.
 */
export function computeLandedCostInputsFingerprint(params: {
  fobUnitCostUsd: number | null | undefined;
  logistics: ProductLogisticsInput;
  settingsVersion: number;
  dutyEstimationBasis: string;
  containerConfigSnapshot: {
    containerType: ContainerType;
    totalLogisticsCostUsd: number | null;
    availableCargoCbm: number;
    maxPayloadKg: number | null;
    loadingEfficiencyPct: number;
  } | null;
  overrides?: ProductLandedCostOverrides | null;
}): string {
  return JSON.stringify({
    fob: params.fobUnitCostUsd ?? null,
    log: {
      pw: params.logistics.packageWeightG ?? null,
      qty: params.logistics.cartonPackQty ?? null,
      cw: params.logistics.cartonWidthCm ?? null,
      cd: params.logistics.cartonDepthCm ?? null,
      ch: params.logistics.cartonHeightCm ?? null,
      wt: params.logistics.cartonWeightKg ?? null,
    },
    sv: params.settingsVersion,
    db: params.dutyEstimationBasis,
    cc: params.containerConfigSnapshot,
    ov: params.overrides || {},
  });
}

/**
 * Helper to resolve effective target margins (Product Override > Global Default).
 */
export function resolveEffectiveTargetMargins(
  settings: GlobalImportCostSettings,
  overrides?: ProductLandedCostOverrides | null
): {
  letustoTargetMarginPct: ResolvedInputTrace<number>;
  retailerTargetMarginPct: ResolvedInputTrace<number>;
} {
  return {
    letustoTargetMarginPct: resolveWithPrecedence(
      settings.letustoTargetMarginPct,
      overrides?.letustoTargetMarginPct,
      null
    ),
    retailerTargetMarginPct: resolveWithPrecedence(
      settings.retailerTargetMarginPct,
      overrides?.retailerTargetMarginPct,
      null
    ),
  };
}
