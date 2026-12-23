/**
 * KSN-LANDED-COST-V1 — Shared Authoritative Technical Contract & Types
 * Task ID: KSN-LC-001 (Shared across Product Catalog, Pricing Simulator, and Trading Products)
 * Contract Version: 1.0.0
 */

export const LANDED_COST_CONTRACT_VERSION = "1.1.0" as const;

export type ShippingMethodId = "OCEAN_FCL" | "EXPRESS_TWODAY";
export type ContainerType = "20FT" | "40FT" | "40HQ";
export type DutyEstimationBasis = "FOB_VALUE" | "CIF_ESTIMATE";
export type EstimationMode = "AUTO" | "MANUAL";
export type LandedCostPurpose = "ESTIMATED_CATALOG" | "SIMULATED_SCENARIO" | "CONFIRMED_OPERATIONAL";

/**
 * Precedence order for effective calculation inputs:
 * 1. MANUAL_ESTIMATE (when estimationMode === 'MANUAL' for catalog planning)
 * 2. SCENARIO_OVERRIDE (Pricing Simulator scenario-specific override)
 * 3. PRODUCT_OVERRIDE (Product Catalog product-level override)
 * 4. GLOBAL_DEFAULT (Scenario Settings global default)
 * Note: LEGACY_MANUAL identifies preserved pre-V1 product_curations.landed_cost values without source metadata.
 */
export type ValueSource =
  | "GLOBAL_DEFAULT"
  | "PRODUCT_OVERRIDE"
  | "SCENARIO_OVERRIDE"
  | "SAVED_SIMULATION"
  | "MANUAL_ESTIMATE"
  | "LEGACY_MANUAL"
  | "PRODUCT_MASTER"
  | "TWODAY_API";

export type ValidationSeverity = "ERROR" | "WARNING";

export type ValidationIssueCode =
  | "MISSING_FOB_PRICE"
  | "INVALID_FOB_PRICE"
  | "MISSING_CARTON_PACK_QTY"
  | "INVALID_CARTON_PACK_QTY"
  | "MISSING_CARTON_DIMENSIONS"
  | "INVALID_CARTON_DIMENSIONS"
  | "MISSING_CARTON_WEIGHT"
  | "INVALID_CARTON_WEIGHT"
  | "CARTON_WEIGHT_LESS_THAN_PACKAGES"
  | "CARTON_CBM_MISMATCH"
  | "INVALID_PACKAGE_WEIGHT"
  | "IMPOSSIBLE_CARTON_FIT"
  | "MISSING_CONTAINER_CONFIG"
  | "INVALID_CONTAINER_CBM"
  | "INVALID_LOADING_EFFICIENCY"
  | "CONTAINER_FREIGHT_NOT_CONFIGURED"
  | "CONTAINER_MAX_PAYLOAD_NOT_CONFIGURED"
  | "INVALID_MAX_PAYLOAD"
  | "ZERO_CONTAINER_CAPACITY"
  | "OVER_CONTAINER_CAPACITY"
  | "INVALID_IMPORT_QUANTITY"
  | "INVALID_DUTY_RATE"
  | "INVALID_OTHER_COST"
  | "INVALID_TARGET_MARGIN"
  | "EXPRESS_QUOTE_MISSING"
  | "INVALID_EXPRESS_QUOTE"
  | "REVERSE_FOB_INFEASIBLE";

export interface ValidationIssue {
  code: ValidationIssueCode;
  severity: ValidationSeverity;
  field: string;
  message: string;
  details?: Record<string, unknown>;
  remediationTarget?: "LOGISTICS_TAB" | "SCENARIO_SETTINGS" | "PRICE_TAB" | "PRODUCT_OVERRIDE";
}

export interface ContainerInternalDimensionsCm {
  length: number;
  width: number;
  height: number;
}

export interface ContainerSettingConfig {
  containerType: ContainerType;
  /** Door-to-door total logistics cost in USD. NULL = Not Configured (never treated as $0). */
  totalLogisticsCostUsd: number | null;
  /** Usable cargo CBM (e.g., 28 / 58 / 68). */
  availableCargoCbm: number;
  /** Maximum payload weight in kg. NULL = Not Configured (never invented). */
  maxPayloadKg: number | null;
  /**
   * Additional loading efficiency percentage (1..100).
   * Default 100 when availableCargoCbm already represents usable cargo space (prevents double-discounting).
   */
  loadingEfficiencyPct: number;
  internalDimensionsCm?: ContainerInternalDimensionsCm | null;
  notes?: string | null;
  updatedAt?: string | null;
  updatedBy?: string | null;
}

export interface GlobalImportCostSettings {
  id: string;
  version: number;
  defaultDutyRatePct: number; // Default 15% (internal estimation default, not statutory tariff)
  defaultShippingMethod: ShippingMethodId; // Default 'OCEAN_FCL'
  defaultContainerType: ContainerType; // Default '40HQ'
  dutyEstimationBasis: DutyEstimationBasis; // Default 'FOB_VALUE'
  currency: "USD";
  letustoTargetMarginPct: number; // Default 30%
  retailerTargetMarginPct: number; // Default 60%
  containers: Record<ContainerType, ContainerSettingConfig>;
  logisticsCostCoverageNotes: string;
  changeNote?: string | null;
  updatedBy?: string | null;
  updatedByName?: string | null;
  updatedAt?: string | null;
}

export interface ProductLogisticsInput {
  packageWidthCm?: number | null;
  packageDepthCm?: number | null;
  packageHeightCm?: number | null;
  /** Package gross weight in grams (g), matching products.package_weight */
  packageWeightG?: number | null;
  cartonPackQty?: number | null;
  cartonWidthCm?: number | null;
  cartonDepthCm?: number | null;
  cartonHeightCm?: number | null;
  /** Master carton gross weight in kilograms (kg), matching products.carton_weight */
  cartonWeightKg?: number | null;
  /** Optional stored carton CBM to cross-check against dimension-derived CBM */
  storedCartonCbm?: number | null;
}

export type CapacityLimitingFactor =
  | "VOLUME"
  | "WEIGHT"
  | "EQUAL"
  | "VOLUME_ONLY_PAYLOAD_UNCONFIGURED"
  | "VOLUME_ONLY_WEIGHT_INVALID"
  | "NONE";

export type CapacityVerificationStatus =
  | "VERIFIED"
  | "PROVISIONAL_VOLUME_ONLY"
  | "UNAVAILABLE";

export interface ContainerCapacityResult {
  isValid: boolean;
  /** True when volume-only capacity is computed despite missing/inconsistent weight or unconfigured payload. */
  isProvisional: boolean;
  capacityStatus: CapacityVerificationStatus;
  provisionalReason: string | null;
  containerType: ContainerType;
  derivedCartonCbm: number | null;
  storedCartonCbm: number | null;
  combinedPackageWeightKg: number | null;
  registeredCartonWeightKg: number | null;
  availableCargoCbm: number;
  loadingEfficiencyPct: number;
  effectiveCargoCbm: number;
  maxPayloadKg: number | null;
  volumeLimitedCartons: number | null;
  weightLimitedCartons: number | null;
  estimatedCartons: number | null;
  estimatedUnits: number | null;
  estimatedTotalWeightKg: number | null;
  estimatedTotalCbm: number | null;
  limitingFactor: CapacityLimitingFactor;
  physicalPackingDisclaimer: string;
  issues: ValidationIssue[];
}

export interface ProductLandedCostOverrides {
  containerType?: ContainerType | null;
  dutyRatePct?: number | null;
  logisticsCostUsd?: number | null;
  importQuantity?: number | null;
  otherImportCostTotalUsd?: number | null;
  otherImportCostNote?: string | null;
  loadingEfficiencyPct?: number | null;
  letustoTargetMarginPct?: number | null;
  retailerTargetMarginPct?: number | null;
}

export interface OceanFclCalculationInput {
  fobUnitCostUsd: number | null | undefined;
  logistics: ProductLogisticsInput;
  globalSettings: GlobalImportCostSettings;
  productOverrides?: ProductLandedCostOverrides | null;
  scenarioOverrides?: ProductLandedCostOverrides | null;
  /** When false (default), quantity > single container capacity is blocked with OVER_CONTAINER_CAPACITY. */
  allowMultiContainer?: boolean;
  purpose?: LandedCostPurpose;
}

export interface ExpressCalculationInput {
  fobUnitCostUsd: number | null | undefined;
  importQuantity: number;
  /** Total express shipping cost in USD (converted from TwoDay KRW rate or explicit USD quote). */
  expressShippingTotalUsd: number | null | undefined;
  shippingQuoteSource?: ValueSource;
  globalSettings: GlobalImportCostSettings;
  dutyRatePctOverride?: number | null;
  otherImportCostTotalUsd?: number | null;
  purpose?: LandedCostPurpose;
}

export interface ResolvedInputTrace<T> {
  value: T;
  source: ValueSource;
}

export interface LandedCostCalculationResult {
  contractVersion: typeof LANDED_COST_CONTRACT_VERSION;
  purpose: LandedCostPurpose;
  shippingMethod: ShippingMethodId;
  currency: "USD";
  isReady: boolean;
  /** True when estimate relies on provisional volume-only capacity (weight missing/inconsistent or payload unconfigured). */
  isProvisional: boolean;
  /** True ONLY when calculation is ready AND free of blocking logistics/weight errors (required for Trading operational confirmation). */
  eligibleForOperationalConfirmation: boolean;
  provisionalReason: string | null;
  calculatedAt: string;
  settingsVersion: number;
  dutyEstimationBasis: DutyEstimationBasis;
  assumptions: string[];
  issues: ValidationIssue[];

  /** Resolved effective inputs and their provenance */
  resolvedInputs: {
    fobUnitCostUsd: ResolvedInputTrace<number | null>;
    containerType: ResolvedInputTrace<ContainerType> | null;
    dutyRatePct: ResolvedInputTrace<number>;
    logisticsCostPerContainerUsd: ResolvedInputTrace<number | null> | null;
    importQuantity: ResolvedInputTrace<number | null>;
    otherImportCostTotalUsd: ResolvedInputTrace<number>;
    loadingEfficiencyPct: ResolvedInputTrace<number> | null;
  };

  /** Ocean FCL capacity breakdown (null for Express) */
  capacity: ContainerCapacityResult | null;
  containerCount: number | null;

  /** Authoritative monetary breakdown (null when isReady === false) */
  breakdown: {
    importQuantity: number;
    fobUnitCostUsd: number;
    totalProductCostUsd: number;
    estimatedCustomsValueUsd: number;
    totalLogisticsCostUsd: number;
    estimatedDutyTotalUsd: number;
    otherImportCostTotalUsd: number;
    totalImportCostUsd: number;
    logisticsPerUnitUsd: number;
    dutyPerUnitUsd: number;
    otherImportCostPerUnitUsd: number;
    importCostPerUnitUsd: number;
    landedCostPerUnitUsd: number;
  } | null;

  /**
   * Provisional volume-only monetary breakdown for Catalog planning preview when weight is missing/inconsistent
   * (e.g., CABW-001) while volume, FOB, and freight are valid.
   * Always null when isReady === true (use breakdown) or when volume/FOB/freight are invalid.
   * NEVER eligible for Trading operational confirmation.
   */
  provisionalBreakdown: {
    importQuantity: number;
    fobUnitCostUsd: number;
    totalProductCostUsd: number;
    estimatedCustomsValueUsd: number;
    totalLogisticsCostUsd: number;
    estimatedDutyTotalUsd: number;
    otherImportCostTotalUsd: number;
    totalImportCostUsd: number;
    logisticsPerUnitUsd: number;
    dutyPerUnitUsd: number;
    otherImportCostPerUnitUsd: number;
    importCostPerUnitUsd: number;
    landedCostPerUnitUsd: number;
  } | null;
}

export interface TargetMarginPricingInput {
  landedCostPerUnitUsd: number | null | undefined;
  letustoTargetMarginPct: number;
  retailerTargetMarginPct: number;
  existingWholesaleUsd?: number | null;
  existingSrpUsd?: number | null;
}

export interface TargetMarginPricingResult {
  isValid: boolean;
  issues: ValidationIssue[];
  letustoTargetMarginPct: number;
  retailerTargetMarginPct: number;
  recommendedWholesaleUsd: number | null;
  recommendedSrpUsd: number | null;
  recommendedLetustoGrossProfitUsd: number | null;
  recommendedLetustoActualMarginPct: number | null;
  recommendedRetailerGrossProfitUsd: number | null;
  recommendedRetailerActualMarginPct: number | null;
  existingComparison: {
    wholesaleUsd: number | null;
    srpUsd: number | null;
    letustoGrossProfitUsd: number | null;
    letustoGrossMarginPct: number | null;
    letustoMeetsTarget: boolean | null;
    retailerGrossProfitUsd: number | null;
    retailerGrossMarginPct: number | null;
    retailerMeetsTarget: boolean | null;
  };
  disclaimer: string;
}

export interface ReverseTargetFobInput {
  targetSrpUsd: number | null | undefined;
  letustoTargetMarginPct: number;
  retailerTargetMarginPct: number;
  dutyRatePct: number;
  logisticsPerUnitUsd: number;
  otherImportCostPerUnitUsd?: number;
  currentFobUsd?: number | null;
  dutyEstimationBasis?: DutyEstimationBasis;
}

export interface ReverseTargetFobResult {
  isValid: boolean;
  isFeasible: boolean;
  issues: ValidationIssue[];
  assumptions: string[];
  maxWholesaleUsd: number | null;
  maxLandedCostUsd: number | null;
  maxFobUsd: number | null;
  currentFobUsd: number | null;
  requiredFobReductionUsd: number | null;
  requiredFobReductionPct: number | null;
}

export interface ProductLandedCostEstimateRecord {
  id?: string;
  productId: string;
  estimationMode: EstimationMode;
  shippingMethod: ShippingMethodId;
  overrides: ProductLandedCostOverrides;
  manualLandedCostUsd: number | null;
  manualReason: string | null;
  manualSource: "MANUAL_ESTIMATE" | "LEGACY_MANUAL" | "SAVED_SIMULATION" | null;
  manualUpdatedBy?: string | null;
  manualUpdatedByName?: string | null;
  manualUpdatedAt?: string | null;
  calculatedLandedCostUsd: number | null;
  calculatedSnapshot: LandedCostCalculationResult | null;
  settingsVersionUsed: number | null;
  inputsFingerprint: string | null;
  sourceSimulationId?: string | null;
  isStale?: boolean;
  staleReasons?: string[];
  updatedBy?: string | null;
  updatedByName?: string | null;
  updatedAt?: string | null;
}

/**
 * Contract payload for Agent 2 (KSN-LC-002):
 * Proposing a Catalog Estimate or Pricing Simulator calculation as a candidate
 * for explicit staff confirmation in Trading Products.
 * NEVER auto-applied to confirmed operational costs without authorized confirmation.
 */
export interface OperationalCostCandidatePayload {
  contractVersion: typeof LANDED_COST_CONTRACT_VERSION;
  productId: string;
  candidateSource: "CATALOG_AUTO_ESTIMATE" | "CATALOG_MANUAL_ESTIMATE" | "PRICING_SIMULATOR_SNAPSHOT";
  candidateLandedCostUsd: number;
  shippingMethod: ShippingMethodId;
  containerType?: ContainerType | null;
  importQuantity?: number | null;
  dutyRatePct?: number | null;
  settingsVersion?: number | null;
  sourceReferenceId?: string | null;
  assumptions: string[];
  proposedAt: string;
  proposedBy?: string | null;
}
