/**
 * KSN-LANDED-COST-V1 — Pure Logistics Cross-Field Validation & Container Capacity Engine
 * Detects CABW-001 style weight inconsistencies (carton gross weight < combined package weight),
 * validates CBM against canonical dimensions, and enforces both volume & payload weight limits.
 */

import { PHYSICAL_PACKING_DISCLAIMER, roundTo } from "./constants";
import type {
  CapacityLimitingFactor,
  ContainerCapacityResult,
  ContainerSettingConfig,
  ProductLogisticsInput,
  ValidationIssue,
} from "./types";

function isPositiveFinite(val: number | null | undefined): val is number {
  return typeof val === "number" && Number.isFinite(val) && val > 0;
}

/**
 * Computes carton CBM from canonical dimensions in cm:
 * Width(cm) * Depth(cm) * Height(cm) / 1,000,000
 */
export function computeCartonCbmFromDimensions(
  widthCm?: number | null,
  depthCm?: number | null,
  heightCm?: number | null
): number | null {
  if (!isPositiveFinite(widthCm) || !isPositiveFinite(depthCm) || !isPositiveFinite(heightCm)) {
    return null;
  }
  return (widthCm * depthCm * heightCm) / 1_000_000;
}

/**
 * Pure cross-field validation of product logistics specs (Package & Master Carton).
 * Does NOT silently auto-correct inconsistent product data.
 */
export function validateProductLogistics(input: ProductLogisticsInput): {
  isValid: boolean;
  derivedCartonCbm: number | null;
  combinedPackageWeightKg: number | null;
  issues: ValidationIssue[];
} {
  const issues: ValidationIssue[] = [];

  const packQty = input.cartonPackQty;
  const cw = input.cartonWidthCm;
  const cd = input.cartonDepthCm;
  const ch = input.cartonHeightCm;
  const cartonWeightKg = input.cartonWeightKg;
  const packageWeightG = input.packageWeightG;

  // 1. Master Carton Quantity
  if (packQty === null || packQty === undefined) {
    issues.push({
      code: "MISSING_CARTON_PACK_QTY",
      severity: "ERROR",
      field: "cartonPackQty",
      message: "마스터 카톤 입수 수량(Master Carton Quantity)이 입력되지 않았습니다.",
      remediationTarget: "LOGISTICS_TAB",
    });
  } else if (!Number.isFinite(packQty) || packQty <= 0 || !Number.isInteger(packQty)) {
    issues.push({
      code: "INVALID_CARTON_PACK_QTY",
      severity: "ERROR",
      field: "cartonPackQty",
      message: `마스터 카톤 입수 수량(${packQty})은 1 이상의 정수여야 합니다.`,
      remediationTarget: "LOGISTICS_TAB",
    });
  }

  // 2. Master Carton Dimensions & Derived CBM
  const hasAnyDim = cw !== null && cw !== undefined || cd !== null && cd !== undefined || ch !== null && ch !== undefined;
  const derivedCartonCbm = computeCartonCbmFromDimensions(cw, cd, ch);

  if (!hasAnyDim) {
    issues.push({
      code: "MISSING_CARTON_DIMENSIONS",
      severity: "ERROR",
      field: "cartonDimensions",
      message: "마스터 카톤 규격(가로·세로·높이 cm)이 입력되지 않았습니다.",
      remediationTarget: "LOGISTICS_TAB",
    });
  } else if (derivedCartonCbm === null) {
    issues.push({
      code: "INVALID_CARTON_DIMENSIONS",
      severity: "ERROR",
      field: "cartonDimensions",
      message: "마스터 카톤 가로·세로·높이(cm)는 모두 0보다 큰 유효한 숫자여야 합니다.",
      remediationTarget: "LOGISTICS_TAB",
    });
  }

  // Cross-check stored carton_cbm against dimension-derived CBM (>5% relative discrepancy warning)
  if (derivedCartonCbm !== null && isPositiveFinite(input.storedCartonCbm)) {
    const relDiff = Math.abs(input.storedCartonCbm - derivedCartonCbm) / derivedCartonCbm;
    if (relDiff > 0.05) {
      issues.push({
        code: "CARTON_CBM_MISMATCH",
        severity: "WARNING",
        field: "storedCartonCbm",
        message: `저장된 카톤 CBM(${input.storedCartonCbm.toFixed(4)})과 규격 계산 CBM(${derivedCartonCbm.toFixed(4)})이 ${(relDiff * 100).toFixed(1)}% 차이납니다. 자동 계산은 규격 기준 CBM을 사용합니다.`,
        details: {
          storedCartonCbm: input.storedCartonCbm,
          derivedCartonCbm: roundTo(derivedCartonCbm, 6),
        },
        remediationTarget: "LOGISTICS_TAB",
      });
    }
  }

  // 3. Package Weight validation
  if (packageWeightG !== null && packageWeightG !== undefined && (!Number.isFinite(packageWeightG) || packageWeightG < 0)) {
    issues.push({
      code: "INVALID_PACKAGE_WEIGHT",
      severity: "ERROR",
      field: "packageWeightG",
      message: `단품 패키지 무게(${packageWeightG}g)가 유효하지 않습니다.`,
      remediationTarget: "LOGISTICS_TAB",
    });
  }

  // 4. Master Carton Gross Weight
  if (cartonWeightKg === null || cartonWeightKg === undefined) {
    issues.push({
      code: "MISSING_CARTON_WEIGHT",
      severity: "ERROR",
      field: "cartonWeightKg",
      message: "마스터 카톤 총중량(Master Carton Gross Weight, kg)이 입력되지 않았습니다.",
      remediationTarget: "LOGISTICS_TAB",
    });
  } else if (!Number.isFinite(cartonWeightKg) || cartonWeightKg <= 0) {
    issues.push({
      code: "INVALID_CARTON_WEIGHT",
      severity: "ERROR",
      field: "cartonWeightKg",
      message: `마스터 카톤 총중량(${cartonWeightKg}kg)은 0보다 큰 값이어야 합니다.`,
      remediationTarget: "LOGISTICS_TAB",
    });
  }

  // 5. Critical Cross-Field Check: Carton Gross Weight >= Combined Package Weight (CABW-001)
  let combinedPackageWeightKg: number | null = null;
  if (isPositiveFinite(packageWeightG) && isPositiveFinite(packQty)) {
    combinedPackageWeightKg = (packageWeightG * packQty) / 1000;
    if (isPositiveFinite(cartonWeightKg) && cartonWeightKg + 1e-6 < combinedPackageWeightKg) {
      issues.push({
        code: "CARTON_WEIGHT_LESS_THAN_PACKAGES",
        severity: "ERROR",
        field: "cartonWeightKg",
        message: `물류 데이터 불일치: 등록된 마스터 카톤 총중량(${roundTo(cartonWeightKg, 2)}kg)이 단품 패키지 합산 중량(${roundTo(combinedPackageWeightKg, 2)}kg = ${packageWeightG}g × ${packQty}개)보다 가볍습니다. Logistics 탭에서 패키지 무게, 입수 수량, 또는 카톤 총중량을 확인·수정해 주세요.`,
        details: {
          registeredCartonWeightKg: roundTo(cartonWeightKg, 3),
          combinedPackageWeightKg: roundTo(combinedPackageWeightKg, 3),
          packageWeightG,
          cartonPackQty: packQty,
        },
        remediationTarget: "LOGISTICS_TAB",
      });
    }
  }

  const hasErrors = issues.some((i) => i.severity === "ERROR");
  return {
    isValid: !hasErrors,
    derivedCartonCbm,
    combinedPackageWeightKg,
    issues,
  };
}

/**
 * Checks whether a single carton can physically fit inside verified container internal dimensions
 * in at least one orthogonal orientation.
 */
function canCartonFitContainer(
  cartonDims: [number, number, number],
  containerDims: [number, number, number]
): boolean {
  const cSorted = [...cartonDims].sort((a, b) => a - b);
  const boxSorted = [...containerDims].sort((a, b) => a - b);
  return cSorted[0] <= boxSorted[0] && cSorted[1] <= boxSorted[1] && cSorted[2] <= boxSorted[2];
}

/**
 * Calculates container capacity respecting BOTH volume (CBM * efficiency) and payload weight limits.
 */
export function calculateContainerCapacity(
  logistics: ProductLogisticsInput,
  containerConfig: ContainerSettingConfig,
  overrideLoadingEfficiencyPct?: number | null
): ContainerCapacityResult {
  const baseValidation = validateProductLogistics(logistics);
  const issues: ValidationIssue[] = [...baseValidation.issues];

  const availableCargoCbm = containerConfig.availableCargoCbm;
  const loadingEfficiencyPct =
    overrideLoadingEfficiencyPct !== null && overrideLoadingEfficiencyPct !== undefined
      ? overrideLoadingEfficiencyPct
      : containerConfig.loadingEfficiencyPct;

  if (!isPositiveFinite(availableCargoCbm)) {
    issues.push({
      code: "INVALID_CONTAINER_CBM",
      severity: "ERROR",
      field: "availableCargoCbm",
      message: `${containerConfig.containerType} 컨테이너의 가용 용적(CBM)이 유효하지 않습니다.`,
      remediationTarget: "SCENARIO_SETTINGS",
    });
  }

  if (!Number.isFinite(loadingEfficiencyPct) || loadingEfficiencyPct <= 0 || loadingEfficiencyPct > 100) {
    issues.push({
      code: "INVALID_LOADING_EFFICIENCY",
      severity: "ERROR",
      field: "loadingEfficiencyPct",
      message: `적재 효율(${loadingEfficiencyPct}%)은 0% 초과 100% 이하로 설정해야 합니다.`,
      remediationTarget: "SCENARIO_SETTINGS",
    });
  }

  if (
    containerConfig.maxPayloadKg !== null &&
    containerConfig.maxPayloadKg !== undefined &&
    (!Number.isFinite(containerConfig.maxPayloadKg) || containerConfig.maxPayloadKg <= 0)
  ) {
    issues.push({
      code: "INVALID_MAX_PAYLOAD",
      severity: "ERROR",
      field: "maxPayloadKg",
      message: `${containerConfig.containerType} 컨테이너 최대 적재 중량(kg)이 유효하지 않습니다.`,
      remediationTarget: "SCENARIO_SETTINGS",
    });
  }

  // Optional physical internal dimension check
  if (
    containerConfig.internalDimensionsCm &&
    isPositiveFinite(logistics.cartonWidthCm) &&
    isPositiveFinite(logistics.cartonDepthCm) &&
    isPositiveFinite(logistics.cartonHeightCm)
  ) {
    const { length, width, height } = containerConfig.internalDimensionsCm;
    if (isPositiveFinite(length) && isPositiveFinite(width) && isPositiveFinite(height)) {
      const fits = canCartonFitContainer(
        [logistics.cartonWidthCm, logistics.cartonDepthCm, logistics.cartonHeightCm],
        [length, width, height]
      );
      if (!fits) {
        issues.push({
          code: "IMPOSSIBLE_CARTON_FIT",
          severity: "ERROR",
          field: "cartonDimensions",
          message: `마스터 카톤 규격(${logistics.cartonWidthCm}×${logistics.cartonDepthCm}×${logistics.cartonHeightCm}cm)이 ${containerConfig.containerType} 내부 규격(${length}×${width}×${height}cm)을 초과하여 적재할 수 없습니다.`,
          remediationTarget: "LOGISTICS_TAB",
        });
      }
    }
  }

  const effectiveCargoCbm =
    isPositiveFinite(availableCargoCbm) && loadingEfficiencyPct > 0 && loadingEfficiencyPct <= 100
      ? availableCargoCbm * (loadingEfficiencyPct / 100)
      : 0;

  // Volume-critical errors strictly prevent inventing capacity
  const VOLUME_BLOCKING_CODES = new Set([
    "MISSING_CARTON_PACK_QTY",
    "INVALID_CARTON_PACK_QTY",
    "MISSING_CARTON_DIMENSIONS",
    "INVALID_CARTON_DIMENSIONS",
    "IMPOSSIBLE_CARTON_FIT",
    "INVALID_CONTAINER_CBM",
    "INVALID_LOADING_EFFICIENCY",
  ]);
  const WEIGHT_ERROR_CODES = new Set([
    "MISSING_CARTON_WEIGHT",
    "INVALID_CARTON_WEIGHT",
    "CARTON_WEIGHT_LESS_THAN_PACKAGES",
    "INVALID_PACKAGE_WEIGHT",
    "INVALID_MAX_PAYLOAD",
  ]);

  const hasVolumeError = issues.some((i) => i.severity === "ERROR" && VOLUME_BLOCKING_CODES.has(i.code));
  const hasWeightError = issues.some((i) => i.severity === "ERROR" && WEIGHT_ERROR_CODES.has(i.code));

  if (
    hasVolumeError ||
    !baseValidation.derivedCartonCbm ||
    !isPositiveFinite(logistics.cartonPackQty) ||
    effectiveCargoCbm <= 0
  ) {
    return {
      isValid: false,
      isProvisional: false,
      capacityStatus: "UNAVAILABLE",
      provisionalReason: null,
      containerType: containerConfig.containerType,
      derivedCartonCbm: baseValidation.derivedCartonCbm,
      storedCartonCbm: logistics.storedCartonCbm ?? null,
      combinedPackageWeightKg: baseValidation.combinedPackageWeightKg,
      registeredCartonWeightKg: logistics.cartonWeightKg ?? null,
      availableCargoCbm,
      loadingEfficiencyPct,
      effectiveCargoCbm: roundTo(effectiveCargoCbm, 4),
      maxPayloadKg: containerConfig.maxPayloadKg ?? null,
      volumeLimitedCartons: null,
      weightLimitedCartons: null,
      estimatedCartons: null,
      estimatedUnits: null,
      estimatedTotalWeightKg: null,
      estimatedTotalCbm: null,
      limitingFactor: "NONE",
      physicalPackingDisclaimer: PHYSICAL_PACKING_DISCLAIMER,
      issues,
    };
  }

  const volumeLimitedCartons = Math.floor(effectiveCargoCbm / baseValidation.derivedCartonCbm + 1e-9);
  let weightLimitedCartons: number | null = null;
  let estimatedCartons: number;
  let limitingFactor: CapacityLimitingFactor;
  let isProvisional = false;
  let provisionalReason: string | null = null;

  if (hasWeightError) {
    // Provisional volume-only estimate: volume is valid, but carton/package weight is missing or inconsistent.
    // Never labeled as verified capacity and blocks Trading operational confirmation.
    estimatedCartons = volumeLimitedCartons;
    limitingFactor = "VOLUME_ONLY_WEIGHT_INVALID";
    isProvisional = true;
    const weightIssue = issues.find((i) => i.severity === "ERROR" && WEIGHT_ERROR_CODES.has(i.code));
    provisionalReason =
      weightIssue?.message ||
      "카톤/패키지 중량 데이터가 누락되거나 불일치하여 용적(CBM) 기준 임시 추정치로 산출되었습니다.";
  } else if (isPositiveFinite(containerConfig.maxPayloadKg) && isPositiveFinite(logistics.cartonWeightKg)) {
    weightLimitedCartons = Math.floor(containerConfig.maxPayloadKg / logistics.cartonWeightKg + 1e-9);
    estimatedCartons = Math.min(volumeLimitedCartons, weightLimitedCartons);
    if (volumeLimitedCartons < weightLimitedCartons) {
      limitingFactor = "VOLUME";
    } else if (weightLimitedCartons < volumeLimitedCartons) {
      limitingFactor = "WEIGHT";
    } else {
      limitingFactor = "EQUAL";
    }
  } else {
    estimatedCartons = volumeLimitedCartons;
    limitingFactor = "VOLUME_ONLY_PAYLOAD_UNCONFIGURED";
    isProvisional = true;
    provisionalReason = `${containerConfig.containerType} 최대 적재 중량(Max Payload kg)이 미설정되어 용적(CBM) 기준 임시 추정치로 산출되었습니다.`;
    issues.push({
      code: "CONTAINER_MAX_PAYLOAD_NOT_CONFIGURED",
      severity: "WARNING",
      field: "maxPayloadKg",
      message: `${containerConfig.containerType} 최대 적재 중량(Max Payload kg)이 Scenario Settings에 설정되지 않아 용적(CBM) 기준으로만 산출되었습니다. 중량 제한을 반영하려면 Scenario Settings에서 최대 적재 중량을 설정해 주세요.`,
      remediationTarget: "SCENARIO_SETTINGS",
    });
  }

  if (estimatedCartons <= 0) {
    issues.push({
      code: "ZERO_CONTAINER_CAPACITY",
      severity: "ERROR",
      field: "estimatedCartons",
      message: `${containerConfig.containerType} 컨테이너에 적재 가능한 카톤 수가 0입니다. 카톤 규격/중량 또는 컨테이너 설정을 확인해 주세요.`,
      remediationTarget: "LOGISTICS_TAB",
    });
  }

  const estimatedUnits = estimatedCartons * logistics.cartonPackQty;
  const estimatedTotalWeightKg =
    !hasWeightError && isPositiveFinite(logistics.cartonWeightKg)
      ? roundTo(estimatedCartons * logistics.cartonWeightKg, 2)
      : null;
  const estimatedTotalCbm = roundTo(estimatedCartons * baseValidation.derivedCartonCbm, 3);
  const hasAnyError = issues.some((i) => i.severity === "ERROR");

  return {
    isValid: !hasAnyError,
    isProvisional,
    capacityStatus: estimatedCartons <= 0 ? "UNAVAILABLE" : isProvisional ? "PROVISIONAL_VOLUME_ONLY" : "VERIFIED",
    provisionalReason,
    containerType: containerConfig.containerType,
    derivedCartonCbm: roundTo(baseValidation.derivedCartonCbm, 6),
    storedCartonCbm: logistics.storedCartonCbm ?? null,
    combinedPackageWeightKg: baseValidation.combinedPackageWeightKg
      ? roundTo(baseValidation.combinedPackageWeightKg, 3)
      : null,
    registeredCartonWeightKg: isPositiveFinite(logistics.cartonWeightKg)
      ? roundTo(logistics.cartonWeightKg, 3)
      : null,
    availableCargoCbm,
    loadingEfficiencyPct,
    effectiveCargoCbm: roundTo(effectiveCargoCbm, 4),
    maxPayloadKg: containerConfig.maxPayloadKg ?? null,
    volumeLimitedCartons,
    weightLimitedCartons,
    estimatedCartons,
    estimatedUnits,
    estimatedTotalWeightKg,
    estimatedTotalCbm,
    limitingFactor,
    physicalPackingDisclaimer: PHYSICAL_PACKING_DISCLAIMER,
    issues,
  };
}
